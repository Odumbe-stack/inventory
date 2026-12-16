import { Router } from 'express';
import { randomUUID } from 'node:crypto';
import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import {
  auditLogs,
  branches,
  cashierShifts,
  customers,
  inventoryBalances,
  payments,
  products,
  productUnits,
  returnItems,
  returns,
  saleItems,
  sales,
  stockMovements,
  unitsOfMeasure,
  users,
} from '../../db/schema.ts';
import { fromCents, fromMilli, isWholeMilli, multiplyQtyByFactor, multiplyQtyByMoney, toCents, toMilli } from '../decimal.ts';
import { AuthRequest, canAccessBranch, requireAuth, requirePermission, requireTenantContext, verifyBranchBelongsToTenant } from '../middleware.ts';
import { executeSaleInTransaction } from '../services/saleExecution.ts';
import {
  enrichShiftsWithCarryover,
  getNextShiftFloatForBranch,
  getNextShiftFloatsByBranch,
  reconcileNegativeShiftBalances,
} from '../services/shiftCarryover.ts';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const VALID_PAYMENT_METHODS = new Set(['cash', 'mpesa', 'card', 'bank_transfer', 'credit']);

export const posAndSalesRouter = Router();

// --- CASHIER SHIFTS ---
posAndSalesRouter.get('/shifts', requireAuth, requireTenantContext, async (req: AuthRequest, res) => {
  try {
    const tenantId = req.tenant!.id;
    await reconcileNegativeShiftBalances(
      tenantId,
      req.branchAccessAll ? undefined : req.branchIds || []
    );
    const [rows, tenantBranches] = await Promise.all([
      db
        .select({
          shift: cashierShifts,
          branchName: branches.name,
          branchCode: branches.code,
          cashierEmail: users.email,
          cashierName: users.fullName,
        })
        .from(cashierShifts)
        .innerJoin(branches, eq(cashierShifts.branchId, branches.id))
        .innerJoin(users, eq(cashierShifts.cashierUserId, users.id))
        .where(
          and(
            eq(cashierShifts.tenantId, tenantId),
            ...(req.branchAccessAll ? [] : [inArray(cashierShifts.branchId, req.branchIds || [])])
          )
        )
        .orderBy(desc(cashierShifts.openedAt))
        .limit(100),
      db.select({ id: branches.id }).from(branches).where(
        and(
          eq(branches.tenantId, tenantId),
          ...(req.branchAccessAll ? [] : [inArray(branches.id, req.branchIds || [])])
        )
      ),
    ]);

    const flatRows = rows.map((r) => ({
      ...r.shift,
      branchName: r.branchName,
      branchCode: r.branchCode,
      cashierEmail: r.cashierEmail,
      cashierName: r.cashierName,
    }));

    const [enrichedShifts, nextShiftFloats] = await Promise.all([
      enrichShiftsWithCarryover(tenantId, flatRows),
      getNextShiftFloatsByBranch(
        tenantId,
        tenantBranches.map((b) => b.id)
      ),
    ]);

    res.json({
      data: enrichedShifts,
      nextShiftFloats,
    });
  } catch (err) {
    console.error('Error listing registers:', err);
    res.status(500).json({ error: 'Failed to load cash registers.' });
  }
});

posAndSalesRouter.post(
  '/shifts/open',
  requireAuth,
  requireTenantContext,
  requirePermission('shifts:manage'),
  async (req: AuthRequest, res) => {
    try {
      const tenantId = req.tenant!.id;
      const { branchId, openingFloat = '0.00' } = req.body;
      if (!branchId) {
        return res.status(400).json({ error: 'Branch is required to open a register.' });
      }
      const branch = await verifyBranchBelongsToTenant(tenantId, branchId);
      if (!branch) {
        return res.status(404).json({ error: 'Branch not found.' });
      }
      if (!canAccessBranch(req, branchId)) {
        return res.status(403).json({ error: 'You are not assigned to this branch.' });
      }

      const shift = await db.transaction(async (tx) => {
        // Serialize opening attempts for this tenant/branch pair. The lock is
        // transaction-scoped, so it is released automatically on commit/rollback.
        await tx.execute(sql`SELECT pg_advisory_xact_lock(
          hashtextextended(${'cashier-shift:' + tenantId + ':' + branchId}, 0)
        )`);

        const existingOpenRows = await tx
          .select({
            shift: cashierShifts,
            cashierName: users.fullName,
            cashierEmail: users.email,
          })
          .from(cashierShifts)
          .innerJoin(users, eq(cashierShifts.cashierUserId, users.id))
          .where(
            and(
              eq(cashierShifts.tenantId, tenantId),
              eq(cashierShifts.branchId, branchId),
              eq(cashierShifts.status, 'open')
            )
          );

        if (existingOpenRows.length > 0) {
          const activeReg = existingOpenRows[0];
          if (activeReg.shift.cashierUserId === req.dbUser!.id) {
            throw new Error('SHIFT_ALREADY_OPEN_BY_USER');
          }
          const holderLabel = activeReg.cashierName || activeReg.cashierEmail;
          throw new Error(`SHIFT_ALREADY_OPEN_BY_OTHER:${holderLabel}`);
        }

        const nextFloatInfo = await getNextShiftFloatForBranch(tenantId, branchId);
        let floatCents: number;
        if (nextFloatInfo.hasPreviousShift) {
          // Server-authoritative carry-over from previous closed register's remaining drawer balance
          floatCents = Math.max(0, toCents(nextFloatInfo.openingFloat));
        } else {
          const parsedInitial = Number(openingFloat);
          const initialFloatCents = toCents(openingFloat);
          if (
            !Number.isFinite(parsedInitial)
            || parsedInitial < 0
            || !Number.isSafeInteger(initialFloatCents)
            || initialFloatCents < 0
          ) {
            throw new Error('INVALID_OPENING_FLOAT');
          }
          floatCents = initialFloatCents;
        }

        const [createdShift] = await tx
          .insert(cashierShifts)
          .values({
            tenantId,
            branchId,
            cashierUserId: req.dbUser!.id,
            status: 'open',
            openingFloat: fromCents(floatCents),
            expectedCash: fromCents(floatCents),
          })
          .returning();

        await tx.insert(auditLogs).values({
          tenantId,
          branchId,
          actorUserId: req.dbUser!.id,
          actorEmail: req.dbUser!.email,
          action: 'SHIFT_OPENED',
          entityType: 'cashier_shift',
          entityId: createdShift.id,
          summary: {
            openingFloat: createdShift.openingFloat,
            branchCode: branch.code,
            autoCarriedOver: nextFloatInfo.hasPreviousShift,
            carriedOverFromShiftId: nextFloatInfo.lastShiftId,
          },
        });
        return createdShift;
      });

      res.status(201).json({ data: shift });
    } catch (err: unknown) {
      const message = (err as Error)?.message || '';
      if (message === 'SHIFT_ALREADY_OPEN_BY_USER') {
        return res.status(409).json({ error: 'You already have an open register for this branch.' });
      }
      if (message.startsWith('SHIFT_ALREADY_OPEN_BY_OTHER:')) {
        return res.status(409).json({ error: `Register is already open and assigned to ${message.slice('SHIFT_ALREADY_OPEN_BY_OTHER:'.length)}. Another user cannot open a register until that cashier closes it.` });
      }
      if (message === 'INVALID_OPENING_FLOAT') {
        return res.status(422).json({ error: 'Initial opening float must be a non-negative number.' });
      }
      console.error('Error opening register:', err);
      res.status(500).json({ error: 'Failed to open cash register.' });
    }
  }
);

posAndSalesRouter.get(
  '/shifts/:id/paid-outs',
  requireAuth,
  requireTenantContext,
  async (req: AuthRequest, res) => {
    try {
      const tenantId = req.tenant!.id;
      const shiftId = req.params.id;
      const [shift] = await db
        .select({ id: cashierShifts.id, branchId: cashierShifts.branchId })
        .from(cashierShifts)
        .where(and(eq(cashierShifts.id, shiftId), eq(cashierShifts.tenantId, tenantId)));
      if (!shift) return res.status(404).json({ error: 'Cash register shift not found.' });
      if (!canAccessBranch(req, shift.branchId)) {
        return res.status(403).json({ error: 'You are not assigned to this branch.' });
      }

      const rows = await db
        .select({
          id: auditLogs.id,
          amount: sql<string>`COALESCE(audit_logs.summary->>'amount', '0.00')`,
          reason: sql<string>`COALESCE(audit_logs.summary->>'reason', '')`,
          createdAt: auditLogs.createdAt,
          recordedBy: auditLogs.actorEmail,
          recordedByName: users.fullName,
        })
        .from(auditLogs)
        .leftJoin(users, eq(auditLogs.actorUserId, users.id))
        .where(and(
          eq(auditLogs.tenantId, tenantId),
          eq(auditLogs.branchId, shift.branchId),
          eq(auditLogs.entityType, 'cashier_shift'),
          eq(auditLogs.entityId, shiftId),
          eq(auditLogs.action, 'SHIFT_PAID_OUT')
        ))
        .orderBy(desc(auditLogs.createdAt));
      res.json({ data: rows });
    } catch (err) {
      console.error('Error loading paid-out history:', err);
      res.status(500).json({ error: 'Failed to load paid-out history.' });
    }
  }
);

posAndSalesRouter.post(
  '/shifts/:id/paid-out',
  requireAuth,
  requireTenantContext,
  requirePermission('shifts:manage'),
  async (req: AuthRequest, res) => {
    try {
      const tenantId = req.tenant!.id;
      const shiftId = req.params.id;
      const { amount, reason } = req.body;
      const parsedAmount = Number(amount);
      const amtCents = toCents(amount);
      if (
        !Number.isFinite(parsedAmount)
        || !Number.isSafeInteger(amtCents)
        || amtCents <= 0
        || typeof reason !== 'string'
        || !reason.trim()
      ) {
        return res.status(400).json({ error: 'Provide a valid positive paid-out amount and a text reason.' });
      }

      const updated = await db.transaction(async (tx) => {
        const [shift] = await tx
          .select()
          .from(cashierShifts)
          .where(and(eq(cashierShifts.id, shiftId), eq(cashierShifts.tenantId, tenantId)))
          .for('update');

        if (!shift || shift.status !== 'open') {
          throw new Error('SHIFT_NOT_OPEN');
        }
        if (!canAccessBranch(req, shift.branchId)) {
          throw new Error('BRANCH_ACCESS_DENIED');
        }
        if (shift.cashierUserId !== req.dbUser!.id) {
          throw new Error('SHIFT_NOT_OWNER');
        }

        const currentExpectedCents =
          toCents(shift.openingFloat) +
          toCents(shift.cashSalesTotal) -
          toCents(shift.cashRefundsTotal) -
          toCents(shift.paidOutsTotal);
        if (!Number.isSafeInteger(currentExpectedCents) || currentExpectedCents < 0) {
          throw new Error('SHIFT_DRAWER_TOTALS_INVALID');
        }
        if (amtCents > currentExpectedCents) {
          throw new Error(`INSUFFICIENT_DRAWER_CASH:${fromCents(currentExpectedCents)}`);
        }

        const nextPaidOuts = toCents(shift.paidOutsTotal) + amtCents;
        const nextExpected = currentExpectedCents - amtCents;

        const [saved] = await tx
          .update(cashierShifts)
          .set({
            paidOutsTotal: fromCents(nextPaidOuts),
            expectedCash: fromCents(nextExpected),
          })
          .where(eq(cashierShifts.id, shift.id))
          .returning();

        await tx.insert(auditLogs).values({
          tenantId,
          branchId: shift.branchId,
          actorUserId: req.dbUser!.id,
          actorEmail: req.dbUser!.email,
          action: 'SHIFT_PAID_OUT',
          entityType: 'cashier_shift',
          entityId: shift.id,
          summary: { amount: fromCents(amtCents), reason: reason.trim() },
        });

        return saved;
      });

      res.json({ data: updated });
    } catch (err: unknown) {
      const msg = (err as Error)?.message || '';
      if (msg === 'SHIFT_NOT_OPEN') {
        return res.status(409).json({ error: 'Register not found or already closed.' });
      }
      if (msg === 'BRANCH_ACCESS_DENIED') {
        return res.status(403).json({ error: 'You are not assigned to this branch.' });
      }
      if (msg === 'SHIFT_NOT_OWNER') {
        return res.status(403).json({
          error: 'Only the assigned user who opened this register can record a drawer paid-out.',
        });
      }
      if (msg === 'SHIFT_DRAWER_TOTALS_INVALID') {
        return res.status(409).json({ error: 'Cash drawer totals are inconsistent or exceed the supported money range. Reconcile the shift before recording a paid-out.' });
      }
      if (msg.startsWith('INSUFFICIENT_DRAWER_CASH:')) {
        const avail = msg.split(':')[1] || '0.00';
        return res.status(422).json({
          error: `Insufficient cash in the drawer (available: ${avail}). A cash drawer balance cannot be negative.`,
        });
      }
      console.error('Error recording paid out:', err);
      res.status(500).json({ error: 'Failed to record drawer paid-out.' });
    }
  }
);

posAndSalesRouter.post(
  '/shifts/:id/close',
  requireAuth,
  requireTenantContext,
  requirePermission('shifts:manage'),
  async (req: AuthRequest, res) => {
    try {
      const tenantId = req.tenant!.id;
      const shiftId = req.params.id;
      const { countedCash, cashSubmitted = '0.00', submittedTo, varianceNotes } = req.body;

      if (countedCash === undefined || countedCash === null || countedCash === '') {
        return res.status(400).json({ error: 'Counted cash amount is required to close a register.' });
      }

      const parsedCounted = Number(countedCash);
      const parsedSubmitted = cashSubmitted === '' || cashSubmitted === null || cashSubmitted === undefined
        ? 0
        : Number(cashSubmitted);

      if (!Number.isFinite(parsedCounted) || parsedCounted < 0) {
        return res.status(422).json({ error: 'Counted cash must be a non-negative number.' });
      }
      if (!Number.isFinite(parsedSubmitted) || parsedSubmitted < 0) {
        return res.status(422).json({ error: 'Submitted cash must be a non-negative number.' });
      }

      const countedCents = toCents(countedCash);
      const cashSubmittedCents =
        cashSubmitted === '' || cashSubmitted === null || cashSubmitted === undefined
          ? 0
          : toCents(cashSubmitted);

      if (!Number.isSafeInteger(countedCents) || !Number.isSafeInteger(cashSubmittedCents)) {
        return res.status(422).json({ error: 'Counted and submitted cash amounts must be within the supported money range.' });
      }
      if (varianceNotes !== undefined && varianceNotes !== null && typeof varianceNotes !== 'string') {
        return res.status(400).json({ error: 'Variance notes must be text.' });
      }

      if (cashSubmittedCents > countedCents) {
        return res.status(422).json({
          error: 'Cash submitted to authority cannot exceed physical counted cash in the drawer.',
        });
      }

      const result = await db.transaction(async (tx) => {
        // Lock the shift before reading its totals. Sales, refunds and paid-outs
        // update this same row, so closing waits for in-flight drawer activity.
        const [shift] = await tx
          .select()
          .from(cashierShifts)
          .where(and(eq(cashierShifts.id, shiftId), eq(cashierShifts.tenantId, tenantId)))
          .for('update');

        if (!shift || !canAccessBranch(req, shift.branchId)) {
          throw new Error('SHIFT_NOT_FOUND');
        }
        if (shift.status !== 'open') throw new Error('SHIFT_ALREADY_CLOSED');
        if (shift.cashierUserId !== req.dbUser!.id) {
          const [holder] = await tx
            .select({ fullName: users.fullName, email: users.email })
            .from(users)
            .where(eq(users.id, shift.cashierUserId));
          throw new Error(`SHIFT_NOT_OWNER:${holder?.fullName || holder?.email || 'assigned cashier'}`);
        }

        const expectedCents =
          toCents(shift.openingFloat) +
          toCents(shift.cashSalesTotal) -
          toCents(shift.cashRefundsTotal) -
          toCents(shift.paidOutsTotal);
        if (!Number.isSafeInteger(expectedCents) || expectedCents < 0) {
          throw new Error('SHIFT_DRAWER_TOTALS_INVALID');
        }
        const varianceCents = countedCents - expectedCents;
        const closingDrawerBalanceCents = countedCents - cashSubmittedCents;
        const submittedToClean = typeof submittedTo === 'string' && submittedTo.trim() ? submittedTo.trim().slice(0, 120) : null;
        const cashSubmittedFormatted = fromCents(cashSubmittedCents);
        const closingDrawerBalanceFormatted = fromCents(closingDrawerBalanceCents);

        const [closed] = await tx
          .update(cashierShifts)
          .set({
            status: 'closed',
            expectedCash: fromCents(expectedCents),
            countedCash: fromCents(countedCents),
            variance: fromCents(varianceCents),
            varianceNotes: varianceNotes?.trim() || null,
            closedAt: new Date(),
          })
          .where(and(eq(cashierShifts.id, shift.id), eq(cashierShifts.status, 'open')))
          .returning();

        if (!closed) throw new Error('SHIFT_ALREADY_CLOSED');

        await tx.insert(auditLogs).values({
          tenantId,
          branchId: shift.branchId,
          actorUserId: req.dbUser!.id,
          actorEmail: req.dbUser!.email,
          action: 'SHIFT_CLOSED',
          entityType: 'cashier_shift',
          entityId: shift.id,
          summary: {
            expectedCash: closed.expectedCash,
            countedCash: closed.countedCash,
            variance: closed.variance,
            varianceNotes: closed.varianceNotes,
            cashSubmitted: cashSubmittedFormatted,
            submittedTo: submittedToClean,
            closingDrawerBalance: closingDrawerBalanceFormatted,
          },
        });

        return { closed, cashSubmittedFormatted, submittedToClean, closingDrawerBalanceFormatted };
      });

      res.json({
        data: {
          ...result.closed,
          cashSubmitted: result.cashSubmittedFormatted,
          submittedTo: result.submittedToClean,
          closingDrawerBalance: result.closingDrawerBalanceFormatted,
        },
      });
    } catch (err: unknown) {
      const message = (err as Error)?.message || '';
      if (message === 'SHIFT_NOT_FOUND') return res.status(404).json({ error: 'Register not found.' });
      if (message === 'SHIFT_ALREADY_CLOSED') return res.status(409).json({ error: 'Register is already closed.' });
      if (message === 'SHIFT_DRAWER_TOTALS_INVALID') {
        return res.status(409).json({ error: 'Cash drawer totals are inconsistent or exceed the supported money range. Reconcile the shift before closing it.' });
      }
      if (message.startsWith('SHIFT_NOT_OWNER:')) {
        return res.status(403).json({ error: `Only the assigned user who opened this register (${message.slice('SHIFT_NOT_OWNER:'.length)}) can close it.` });
      }
      console.error('Error closing register:', err);
      res.status(500).json({ error: 'Failed to close cash register.' });
    }
  }
);

async function reconcileCreditReturnsForTenant(tenantId: string, branchIds?: string[]): Promise<void> {
  const candidateSales = await db
    .select()
    .from(sales)
    .where(
      and(
        eq(sales.tenantId, tenantId),
        inArray(sales.status, ['returned', 'partially_returned']),
        ...(branchIds ? [inArray(sales.branchId, branchIds)] : [])
      )
    );

  const openCreditReturnedSales = candidateSales.filter((s) => toCents(s.balanceDue) > 0);
  if (openCreditReturnedSales.length === 0) return;

  for (const sale of openCreditReturnedSales) {
    try {
      await db.transaction(async (tx) => {
        const [freshSale] = await tx
          .select()
          .from(sales)
.where(and(eq(sales.id, sale.id), eq(sales.tenantId, tenantId)))
          .for('update');
        if (!freshSale) return;

        let remainingSaleBalanceCents = Math.max(0, toCents(freshSale.balanceDue));
        if (remainingSaleBalanceCents <= 0) return;

        const saleReturns = await tx
          .select()
          .from(returns)
          .where(and(eq(returns.tenantId, tenantId), eq(returns.originalSaleId, freshSale.id)))
          .orderBy(desc(returns.createdAt));

        if (saleReturns.length === 0) return;

        const retIds = saleReturns.map((r) => r.id);
        const [allRetItems, existingReconcileLogs] = await Promise.all([
          tx
            .select()
            .from(returnItems)
            .where(and(eq(returnItems.tenantId, tenantId), inArray(returnItems.returnId, retIds))),
          tx
            .select({ entityId: auditLogs.entityId })
            .from(auditLogs)
            .where(
              and(
                eq(auditLogs.tenantId, tenantId),
                eq(auditLogs.entityType, 'return'),
                eq(auditLogs.action, 'RETURN_CREDIT_OFFSET_RECONCILED'),
                inArray(auditLogs.entityId, retIds)
              )
            ),
        ]);

        const alreadyReconciledIds = new Set(existingReconcileLogs.map((l) => l.entityId));

        let customerOutstandingCents = remainingSaleBalanceCents;
        if (freshSale.customerId) {
          // Repayments and new credit sales lock this same customer row. Taking
          // it here keeps the outstanding-credit snapshot consistent.
          const [lockedCustomer] = await tx
            .select({ id: customers.id })
            .from(customers)
            .where(and(eq(customers.id, freshSale.customerId), eq(customers.tenantId, tenantId)))
            .for('update');
          if (!lockedCustomer) return;

          const [custSales, custRepayments] = await Promise.all([
            tx
              .select({ balanceDue: sales.balanceDue })
              .from(sales)
              .where(
                and(eq(sales.tenantId, tenantId), eq(sales.customerId, freshSale.customerId))
              ),
            tx
              .select({ amount: payments.amount })
              .from(payments)
              .where(
                and(
                  eq(payments.tenantId, tenantId),
                  eq(payments.customerId, freshSale.customerId),
                  eq(payments.paymentType, 'credit_repayment'),
                  eq(payments.status, 'settled'),
                  isNull(payments.saleId),
                )
              ),
          ]);
          const totalIncurred = custSales.reduce((acc, s) => acc + toCents(s.balanceDue), 0);
          const totalRepaid = custRepayments.reduce((acc, p) => acc + toCents(p.amount), 0);
          customerOutstandingCents = Math.max(0, totalIncurred - totalRepaid);
        }

        let offsetBudgetCents = Math.min(remainingSaleBalanceCents, customerOutstandingCents);
        if (offsetBudgetCents <= 0) return;

        for (const ret of saleReturns) {
          if (offsetBudgetCents <= 0) break;
          if (alreadyReconciledIds.has(ret.id)) continue;

          const retRefundCents = Math.max(0, toCents(ret.refundAmount));
          if (retRefundCents <= 0) continue;

          const itemsForRet = allRetItems.filter((ri) => ri.returnId === ret.id);
          const retItemsSumCents = itemsForRet.reduce(
            (acc, ri) => acc + toCents(ri.refundLineAmount),
            0
          );

          // Only reconcile returns that refunded full item value without having subtracted credit
          const totalRefundedOnSaleCents = saleReturns.reduce(
            (acc, r) => acc + toCents(r.refundAmount),
            0
          );
          const exceedsGrandTotal =
            totalRefundedOnSaleCents + remainingSaleBalanceCents > toCents(freshSale.grandTotal);
          const matchesRawItemSum = retItemsSumCents > 0 && retRefundCents >= retItemsSumCents;
          const fullReturnStillOwing = freshSale.status === 'returned';

          if (!exceedsGrandTotal && !matchesRawItemSum && !fullReturnStillOwing) {
            continue;
          }

          const fixCents = Math.min(offsetBudgetCents, retRefundCents);
          if (fixCents <= 0) continue;

          const nextRetRefundCents = retRefundCents - fixCents;
          offsetBudgetCents -= fixCents;
          remainingSaleBalanceCents -= fixCents;

          await tx
            .update(returns)
            .set({ refundAmount: fromCents(nextRetRefundCents) })
            .where(eq(returns.id, ret.id));

          await tx
            .update(sales)
            .set({ balanceDue: fromCents(remainingSaleBalanceCents) })
            .where(eq(sales.id, freshSale.id));

          if (nextRetRefundCents > 0) {
            await tx
              .update(payments)
              .set({ amount: fromCents(nextRetRefundCents) })
              .where(
                and(
                  eq(payments.tenantId, tenantId),
                  eq(payments.saleId, freshSale.id),
                  eq(payments.paymentType, 'refund'),
                  eq(payments.providerReference, ret.returnNumber)
                )
              );
          } else {
            await tx
              .delete(payments)
              .where(
                and(
                  eq(payments.tenantId, tenantId),
                  eq(payments.saleId, freshSale.id),
                  eq(payments.paymentType, 'refund'),
                  eq(payments.providerReference, ret.returnNumber)
                )
              );
          }

          // Reconcile linked cash register refund total if this was a cash refund
          if (ret.refundMethod === 'cash') {
            let targetShift = null;
            if (freshSale.shiftId) {
              const [sShift] = await tx
                .select()
                .from(cashierShifts)
                .where(
                  and(eq(cashierShifts.id, freshSale.shiftId), eq(cashierShifts.tenantId, tenantId))
                )
                .for('update');
              if (sShift && toCents(sShift.cashRefundsTotal) >= fixCents) {
                targetShift = sShift;
              }
            }
            if (!targetShift && ret.processedBy) {
              const candidateShifts = await tx
                .select()
                .from(cashierShifts)
                .where(
                  and(
                    eq(cashierShifts.tenantId, tenantId),
                    eq(cashierShifts.branchId, ret.branchId),
                    eq(cashierShifts.cashierUserId, ret.processedBy)
                  )
                )
                .orderBy(desc(cashierShifts.openedAt))
                .for('update');
              targetShift =
                candidateShifts.find(
                  (sh) =>
                    sh.openedAt <= ret.createdAt &&
                    (!sh.closedAt || sh.closedAt >= ret.createdAt) &&
                    toCents(sh.cashRefundsTotal) >= fixCents
                ) || null;
            }
            if (targetShift) {
              const nextRefundsCents = Math.max(
                0,
                toCents(targetShift.cashRefundsTotal) - fixCents
              );
              const nextExpectedCents = Math.max(
                0,
                toCents(targetShift.openingFloat) +
                  toCents(targetShift.cashSalesTotal) -
                  nextRefundsCents -
                  toCents(targetShift.paidOutsTotal)
              );
              const nextVariance =
                targetShift.countedCash !== null
                  ? fromCents(toCents(targetShift.countedCash) - nextExpectedCents)
                  : targetShift.variance;
              await tx
                .update(cashierShifts)
                .set({
                  cashRefundsTotal: fromCents(nextRefundsCents),
                  expectedCash: fromCents(nextExpectedCents),
                  variance: nextVariance,
                })
                .where(eq(cashierShifts.id, targetShift.id));
            }
          }

          await tx.insert(auditLogs).values({
            tenantId,
            branchId: freshSale.branchId,
            action: 'RETURN_CREDIT_OFFSET_RECONCILED',
            entityType: 'return',
            entityId: ret.id,
            summary: {
              receiptNumber: freshSale.receiptNumber,
              returnNumber: ret.returnNumber,
              creditSettled: fromCents(fixCents),
              previousRefundAmount: fromCents(retRefundCents),
              newRefundAmount: fromCents(nextRetRefundCents),
              remainingSaleBalanceDue: fromCents(remainingSaleBalanceCents),
            },
          });
        }
      });
    } catch (reconcileErr) {
      console.error(`Error reconciling credit return for sale ${sale.receiptNumber}:`, reconcileErr);
    }
  }
}

// --- POS SALES ---
posAndSalesRouter.get('/sales', requireAuth, requireTenantContext, requirePermission('sales:view'), async (req: AuthRequest, res) => {
  try {
    const tenantId = req.tenant!.id;
    const branchId = req.query.branchId as string | undefined;

    if (branchId && !canAccessBranch(req, branchId)) {
      return res.status(403).json({ error: 'You are not assigned to this branch.' });
    }
    await reconcileCreditReturnsForTenant(tenantId, req.branchAccessAll ? undefined : req.branchIds || []);
    const conditions = [eq(sales.tenantId, tenantId)];
    if (branchId) conditions.push(eq(sales.branchId, branchId));
    else if (!req.branchAccessAll) {
      if (!req.branchIds?.length) return res.json({ data: [] });
      conditions.push(inArray(sales.branchId, req.branchIds));
    }

    const saleRows = await db
      .select()
      .from(sales)
      .where(and(...conditions))
      .orderBy(desc(sales.createdAt))
      .limit(500);

    const cashierIds = Array.from(
      new Set(saleRows.map((s) => s.cashierUserId).filter((id): id is number => typeof id === 'number'))
    );

    const [branchRows, custRows, itemRows, payRows, returnRows, prodRows, cashierRows] = await Promise.all([
      db.select().from(branches).where(eq(branches.tenantId, tenantId)),
      db.select().from(customers).where(eq(customers.tenantId, tenantId)),
      db.select().from(saleItems).where(eq(saleItems.tenantId, tenantId)),
      db.select().from(payments).where(eq(payments.tenantId, tenantId)),
      db
        .select({
          originalSaleId: returns.originalSaleId,
          refundAmount: returns.refundAmount,
        })
        .from(returns)
        .where(eq(returns.tenantId, tenantId)),
      db
        .select({
          id: products.id,
          allowDecimalQuantity: products.allowDecimalQuantity,
        })
        .from(products)
        .where(eq(products.tenantId, tenantId)),
      cashierIds.length > 0
        ? db
            .select({
              id: users.id,
              fullName: users.fullName,
              email: users.email,
            })
            .from(users)
            .where(inArray(users.id, cashierIds))
        : Promise.resolve([]),
    ]);

    const bMap = new Map(branchRows.map((b) => [b.id, b]));
    const cMap = new Map(custRows.map((c) => [c.id, c]));
    const pDecimalMap = new Map(prodRows.map((p) => [p.id, p.allowDecimalQuantity]));
    const uMap = new Map(cashierRows.map((u) => [u.id, u]));

    const itemsBySaleId = new Map<string, Array<(typeof itemRows)[number] & { allowDecimalQuantity: boolean }>>();
    for (const item of itemRows) {
      const enrichedItem = {
        ...item,
        allowDecimalQuantity: pDecimalMap.get(item.productId) ?? true,
      };
      const list = itemsBySaleId.get(item.saleId);
      if (list) list.push(enrichedItem);
      else itemsBySaleId.set(item.saleId, [enrichedItem]);
    }

    const paymentsBySaleId = new Map<string, typeof payRows>();
    for (const pay of payRows) {
      if (!pay.saleId) continue;
      const list = paymentsBySaleId.get(pay.saleId);
      if (list) list.push(pay);
      else paymentsBySaleId.set(pay.saleId, [pay]);
    }

    const returnCentsBySaleId = new Map<string, number>();
    for (const ret of returnRows) {
      returnCentsBySaleId.set(
        ret.originalSaleId,
        (returnCentsBySaleId.get(ret.originalSaleId) || 0) + toCents(ret.refundAmount)
      );
    }

    const enriched = saleRows.map((s) => {
      const cashier = s.cashierUserId ? uMap.get(s.cashierUserId) : undefined;
      return {
        ...s,
        addedByName: cashier?.fullName || null,
        addedByEmail: cashier?.email || null,
        returnDue: fromCents(returnCentsBySaleId.get(s.id) || 0),
        branch: bMap.get(s.branchId) || null,
        customer: s.customerId ? cMap.get(s.customerId) || null : null,
        items: itemsBySaleId.get(s.id) || [],
        payments: paymentsBySaleId.get(s.id) || [],
      };
    });

    res.json({ data: enriched });
  } catch (err) {
    console.error('Error listing sales:', err);
    res.status(500).json({ error: 'Failed to load sales history.' });
  }
});

posAndSalesRouter.get('/sales/:id', requireAuth, requireTenantContext, requirePermission('sales:view'), async (req: AuthRequest, res) => {
  try {
    const tenantId = req.tenant!.id;
    const [sale] = await db
      .select()
      .from(sales)
      .where(and(eq(sales.id, req.params.id), eq(sales.tenantId, tenantId)));

    if (!sale) return res.status(404).json({ error: 'Sale not found.' });
    if (!canAccessBranch(req, sale.branchId)) {
      return res.status(404).json({ error: 'Sale not found.' });
    }

    const [items, payList, [branch], [customer], returnRows, [cashier], prodRows] = await Promise.all([
      db.select().from(saleItems).where(eq(saleItems.saleId, sale.id)),
      db.select().from(payments).where(eq(payments.saleId, sale.id)),
      db.select().from(branches).where(eq(branches.id, sale.branchId)),
      sale.customerId
        ? db.select().from(customers).where(eq(customers.id, sale.customerId))
        : Promise.resolve([null]),
      db
        .select({ refundAmount: returns.refundAmount })
        .from(returns)
        .where(and(eq(returns.tenantId, tenantId), eq(returns.originalSaleId, sale.id))),
      sale.cashierUserId
        ? db
            .select({ fullName: users.fullName, email: users.email })
            .from(users)
            .where(eq(users.id, sale.cashierUserId))
        : Promise.resolve([null]),
      db
        .select({ id: products.id, allowDecimalQuantity: products.allowDecimalQuantity })
        .from(products)
        .where(eq(products.tenantId, tenantId)),
    ]);

    const pDecimalMap = new Map(prodRows.map((p) => [p.id, p.allowDecimalQuantity]));
    const returnCents = returnRows.reduce((sum, r) => sum + toCents(r.refundAmount), 0);

    res.json({
      data: {
        ...sale,
        addedByName: cashier?.fullName || null,
        addedByEmail: cashier?.email || null,
        returnDue: fromCents(returnCents),
        branch,
        customer,
        items: items.map((item) => ({
          ...item,
          allowDecimalQuantity: pDecimalMap.get(item.productId) ?? true,
        })),
        payments: payList,
      },
    });
  } catch (err) {
    console.error('Error reading sale:', err);
    res.status(500).json({ error: 'Failed to load sale receipt.' });
  }
});

// POST /api/v1/sales - Transactional POS Checkout with Idempotency & Authoritative Server Calculations
posAndSalesRouter.post(
  '/sales',
  requireAuth,
  requireTenantContext,
  requirePermission('pos:sell'),
  async (req: AuthRequest, res) => {
    const idempotencyKey =
      (req.headers['idempotency-key'] as string)?.trim() || req.body.idempotencyKey?.trim() || null;
    try {
      const tenant = req.tenant!;

      // Idempotency check (T-007)
      if (idempotencyKey) {
        const [existingSale] = await db
          .select()
          .from(sales)
          .where(and(eq(sales.tenantId, tenant.id), eq(sales.idempotencyKey, idempotencyKey)));
        if (existingSale) {
          const items = await db.select().from(saleItems).where(eq(saleItems.saleId, existingSale.id));
          const payList = await db.select().from(payments).where(eq(payments.saleId, existingSale.id));
          return res.status(200).json({
            data: { ...existingSale, items, payments: payList, deduplicated: true },
          });
        }
      }

      const { branchId, customerId, items, payments: paymentInputs, notes, invoiceDiscount = '0.00' } = req.body;

      if (!branchId || !Array.isArray(items) || items.length === 0) {
        return res.status(400).json({ error: 'Branch and at least one sale item are required.' });
      }
      if (!Array.isArray(paymentInputs) || paymentInputs.length === 0) {
        return res.status(400).json({ error: 'At least one payment entry is required.' });
      }
      if (paymentInputs.some((payment: { method?: string }) => payment.method === 'mpesa')) {
        return res.status(400).json({
          error: 'M-Pesa payments must be confirmed through STK Push or selected from incoming Paybill receipts. Manual receipt references are not accepted.',
        });
      }

      const branch = await verifyBranchBelongsToTenant(tenant.id, branchId);
      if (!branch) return res.status(404).json({ error: 'Branch not found.' });
      if (!canAccessBranch(req, branchId)) {
        return res.status(403).json({ error: 'You are not assigned to this branch.' });
      }

      const invoiceDiscCents = Math.max(0, toCents(invoiceDiscount));
      const hasAnyLineDiscount = items.some((i: { discount?: string | number }) => toCents(i.discount) > 0);
      if ((invoiceDiscCents > 0 || hasAnyLineDiscount) && !req.permissions!.includes('pos:discount')) {
        return res.status(403).json({ error: 'Your role does not have permission to apply discounts.' });
      }

      const hasCreditPayment = paymentInputs.some((p: { method: string }) => p.method === 'credit');
      if (hasCreditPayment && !req.permissions!.includes('customers:credit')) {
        return res.status(403).json({ error: 'Your role does not have permission to authorize credit sales.' });
      }

      const completedSale = await db.transaction(async (tx) =>
        executeSaleInTransaction(tx, {
          tenant,
          branch,
          actorUser: req.dbUser!,
          permissions: req.permissions!,
          correlationId: req.correlationId,
          customerId,
          items,
          payments: paymentInputs,
          invoiceDiscount,
          notes,
          idempotencyKey,
        })
      );

      res.status(201).json({ data: completedSale });
    } catch (err: unknown) {
      const dbError = err as { code?: string; constraint?: string; message?: string };
      const msg = dbError?.message || '';

      // A simultaneous request may pass the initial lookup; the unique index
      // arbitrates the race. Return the already-created sale instead of a 500.
      if (
        idempotencyKey &&
        dbError?.code === '23505' &&
        dbError?.constraint === 'sales_tenant_idempotency_idx'
      ) {
        const [existingSale] = await db
          .select()
          .from(sales)
          .where(and(eq(sales.tenantId, req.tenant!.id), eq(sales.idempotencyKey, idempotencyKey)));
        if (existingSale) {
          const items = await db.select().from(saleItems).where(eq(saleItems.saleId, existingSale.id));
          const payList = await db.select().from(payments).where(eq(payments.saleId, existingSale.id));
          return res.status(200).json({
            data: { ...existingSale, items, payments: payList, deduplicated: true },
          });
        }
      }

      if (msg === 'NO_OPEN_SHIFT') {
        return res.status(409).json({ error: 'Please open your cash register before completing sales.' });
      }
      if (msg.startsWith('INSUFFICIENT_STOCK:')) {
        return res.status(409).json({
          error: `Insufficient stock for ${msg.split(':')[1]}. Negative stock is disabled.`,
        });
      }
      if (msg === 'UNDERPAID') {
        return res.status(422).json({ error: 'Payment total is less than the sale grand total.' });
      }
      if (msg === 'CREDIT_NOT_ALLOWED') {
        return res.status(422).json({ error: 'Select a customer with credit enabled to post a credit sale.' });
      }
      if (msg === 'CREDIT_LIMIT_EXCEEDED') {
        return res.status(422).json({ error: 'Sale exceeds the customer’s authorized credit limit.' });
      }
      if (msg.startsWith('MISSING_PRICE:')) {
        return res.status(422).json({
          error: `Please enter a unit selling price for ${msg.split(':')[1]} in the cart.`,
        });
      }
      if (msg === 'PRICE_OVERRIDE_FORBIDDEN') {
        return res.status(403).json({
          error: 'Your role cannot override prices for already-priced products.',
        });
      }
      if (msg.startsWith('DECIMAL_QTY_DISALLOWED:')) {
        return res.status(422).json({
          error: `"${msg.split(':')[1]}" does not allow decimal quantities. Enter a whole number.`,
        });
      }
      if (msg === 'PRODUCT_UNAVAILABLE' || msg === 'INVALID_UNIT' || msg === 'INVALID_QUANTITY') {
        return res.status(422).json({ error: 'Invalid product, unit, or quantity in cart.' });
      }
      console.error('Error completing sale:', err);
      res.status(500).json({ error: 'Failed to complete sale transaction.' });
    }
  }
);

// POST /api/v1/sales/:id/payments - Record a partial or full invoice payment from All Sales.
posAndSalesRouter.post(
  '/sales/:id/payments',
  requireAuth,
  requireTenantContext,
  requirePermission('pos:sell'),
  async (req: AuthRequest, res) => {
    try {
      const tenantId = req.tenant!.id;
      const saleId = req.params.id;
      if (!UUID_REGEX.test(saleId)) return res.status(400).json({ error: 'Invalid sale ID.' });
      const { amount, method = 'cash', providerReference } = req.body;
      const amountCents = toCents(amount);
      if (!Number.isSafeInteger(amountCents) || amountCents <= 0) return res.status(400).json({ error: 'Enter a valid payment amount greater than zero.' });
      if (!['cash', 'card', 'bank_transfer'].includes(method)) return res.status(400).json({ error: 'Select a valid payment method.' });
      if (providerReference !== undefined && providerReference !== null && typeof providerReference !== 'string') return res.status(400).json({ error: 'Payment reference must be text.' });
      const cleanReference = typeof providerReference === 'string' ? providerReference.trim() || null : null;

      const result = await db.transaction(async (tx) => {
        const [sale] = await tx.select().from(sales).where(and(eq(sales.id, saleId), eq(sales.tenantId, tenantId))).for('update');
        if (!sale || !canAccessBranch(req, sale.branchId)) throw new Error('SALE_NOT_FOUND');
        if (!['completed', 'partially_returned'].includes(sale.status)) throw new Error('SALE_NOT_PAYABLE');
        const outstandingCents = Math.max(0, toCents(sale.balanceDue));
        if (outstandingCents <= 0) throw new Error('SALE_ALREADY_PAID');
        if (amountCents > outstandingCents) throw new Error('PAYMENT_EXCEEDS_BALANCE');

        if (cleanReference) {
          const [existing] = await tx.select().from(payments).where(and(eq(payments.tenantId, tenantId), eq(payments.providerReference, cleanReference), eq(payments.method, method)));
          if (existing) {
            if (existing.saleId === sale.id && toCents(existing.amount) === amountCents && existing.paymentType === 'sale_payment') {
              return { payment: existing, sale, duplicate: true };
            }
            throw new Error('PAYMENT_REFERENCE_ALREADY_USED');
          }
        }

        // Cash collected at the counter must be reflected in the active cashier's drawer.
        if (method === 'cash') {
          const [shift] = await tx.select().from(cashierShifts).where(and(
            eq(cashierShifts.tenantId, tenantId),
            eq(cashierShifts.branchId, sale.branchId),
            eq(cashierShifts.cashierUserId, req.dbUser!.id),
            eq(cashierShifts.status, 'open'),
          )).orderBy(desc(cashierShifts.openedAt)).limit(1).for('update');
          if (!shift) throw new Error('NO_OPEN_SHIFT');
          const nextCashSalesCents = toCents(shift.cashSalesTotal) + amountCents;
          const nextExpectedCents = toCents(shift.openingFloat) + nextCashSalesCents - toCents(shift.cashRefundsTotal) - toCents(shift.paidOutsTotal);
          if (!Number.isSafeInteger(nextExpectedCents) || nextExpectedCents < 0) throw new Error('SHIFT_DRAWER_TOTALS_INVALID');
          const nextVariance = shift.countedCash !== null ? fromCents(toCents(shift.countedCash) - nextExpectedCents) : shift.variance;
          await tx.update(cashierShifts).set({ cashSalesTotal: fromCents(nextCashSalesCents), expectedCash: fromCents(nextExpectedCents), variance: nextVariance }).where(eq(cashierShifts.id, shift.id));
        }

        const [payment] = await tx.insert(payments).values({
          tenantId, saleId: sale.id, customerId: sale.customerId, method,
          amount: fromCents(amountCents), status: 'settled', paymentType: 'sale_payment',
          providerReference: cleanReference, createdBy: req.dbUser!.id,
        }).returning();
        const [updatedSale] = await tx.update(sales).set({
          paidTotal: fromCents(toCents(sale.paidTotal) + amountCents),
          balanceDue: fromCents(outstandingCents - amountCents),
        }).where(and(eq(sales.id, sale.id), eq(sales.tenantId, tenantId))).returning();
        await tx.insert(auditLogs).values({
          tenantId, branchId: sale.branchId, actorUserId: req.dbUser!.id, actorEmail: req.dbUser!.email,
          action: 'SALE_PAYMENT_ADDED', entityType: 'sale', entityId: sale.id,
          summary: { receiptNumber: sale.receiptNumber, amount: fromCents(amountCents), method, providerReference: cleanReference, paidTotalAfter: updatedSale.paidTotal, balanceDueAfter: updatedSale.balanceDue },
        });
        return { payment, sale: updatedSale, duplicate: false };
      });
      return res.status(result.duplicate ? 200 : 201).json({ data: result.payment, sale: result.sale, deduplicated: result.duplicate });
    } catch (err: unknown) {
      const message = (err as Error)?.message || '';
      if (message === 'SALE_NOT_FOUND') return res.status(404).json({ error: 'Sale not found.' });
      if (message === 'SALE_NOT_PAYABLE') return res.status(422).json({ error: 'Only completed sales can receive additional payments.' });
      if (message === 'SALE_ALREADY_PAID') return res.status(422).json({ error: 'This invoice is already fully paid.' });
      if (message === 'PAYMENT_EXCEEDS_BALANCE') return res.status(422).json({ error: 'Payment cannot exceed the invoice outstanding balance.' });
      if (message === 'PAYMENT_REFERENCE_ALREADY_USED') return res.status(409).json({ error: 'This payment reference has already been used.' });
      if (message === 'NO_OPEN_SHIFT') return res.status(409).json({ error: 'Open your cash register for this branch before recording a cash payment.' });
      if (message === 'SHIFT_DRAWER_TOTALS_INVALID') return res.status(409).json({ error: 'The active cash drawer totals are invalid. Contact your supervisor.' });
      const dbError = err as { code?: string } | null;
      if (dbError?.code === '23505') return res.status(409).json({ error: 'This payment reference has already been recorded.' });
      console.error('Error adding sale payment:', err);
      return res.status(500).json({ error: 'Failed to add payment to invoice.' });
    }
  }
);
// PATCH /api/v1/sales/:id - Owner-authorized sale edit with inventory, payment, shift & credit reconciliation
posAndSalesRouter.patch(
  '/sales/:id',
  requireAuth,
  requireTenantContext,
  requirePermission('sales:edit'),
  async (req: AuthRequest, res) => {
    try {
      const tenant = req.tenant!;
      const saleId = req.params.id;
      if (!UUID_REGEX.test(saleId)) {
        return res.status(400).json({ error: 'Invalid sale ID.' });
      }

      const {
        customerId = null,
        items,
        payments: paymentInputs,
        invoiceDiscount = '0.00',
        notes,
        editReason,
        refreshCostFromProduct = false,
      } = req.body;
      const shouldRefreshCost = refreshCostFromProduct === true;

      const cleanReason = typeof editReason === 'string' ? editReason.trim() : '';
      if (!cleanReason) {
        return res.status(400).json({ error: 'An edit reason is required for audit compliance.' });
      }
      if (!Array.isArray(items) || items.length === 0) {
        return res.status(400).json({ error: 'At least one sale item is required.' });
      }
      if (!Array.isArray(paymentInputs) || paymentInputs.length === 0) {
        return res.status(400).json({ error: 'At least one payment entry is required.' });
      }
      for (const p of paymentInputs) {
        if (!p || typeof p.method !== 'string' || !VALID_PAYMENT_METHODS.has(p.method)) {
          return res.status(400).json({ error: 'Invalid payment method supplied.' });
        }
        if (toCents(p.amount) <= 0) {
          return res.status(400).json({ error: 'All payment amounts must be greater than zero.' });
        }
      }

      const updatedSale = await db.transaction(async (tx) => {
        const [sale] = await tx
          .select()
          .from(sales)
          .where(and(eq(sales.id, saleId), eq(sales.tenantId, tenant.id)))
          .for('update');

        if (!sale || !canAccessBranch(req, sale.branchId)) throw new Error('SALE_NOT_FOUND');
        if (sale.status !== 'completed') {
          throw new Error('SALE_HAS_RETURNS');
        }

        const existingItems = await tx
          .select()
          .from(saleItems)
          .where(and(eq(saleItems.saleId, sale.id), eq(saleItems.tenantId, tenant.id)));

        if (existingItems.some((item) => toMilli(item.returnedQty) > 0)) {
          throw new Error('SALE_HAS_RETURNS');
        }

        const existingPayments = await tx
          .select()
          .from(payments)
          .where(
            and(
              eq(payments.saleId, sale.id),
              eq(payments.tenantId, tenant.id),
              eq(payments.paymentType, 'sale_payment')
            )
          );

        let customerRecord: typeof customers.$inferSelect | null = null;
        if (customerId) {
          if (typeof customerId !== 'string' || !UUID_REGEX.test(customerId)) {
            throw new Error('CUSTOMER_NOT_FOUND');
          }
          const [c] = await tx
            .select()
            .from(customers)
            .where(and(eq(customers.id, customerId), eq(customers.tenantId, tenant.id)));
          if (!c) throw new Error('CUSTOMER_NOT_FOUND');
          customerRecord = c;
        }

        const existingProductIds = new Set(existingItems.map((i) => i.productId));
        const existingCostByProduct = new Map<string, number>();
        for (const oldItem of existingItems) {
          if (!existingCostByProduct.has(oldItem.productId)) {
            existingCostByProduct.set(oldItem.productId, toCents(oldItem.costSnapshot));
          }
        }

        // 1. Reverse previous stock deductions for the original sale lines
        for (const oldItem of existingItems) {
          const oldBaseMilli = toMilli(oldItem.baseQuantity);
          if (oldBaseMilli <= 0) continue;

          await tx
            .insert(inventoryBalances)
            .values({
              tenantId: tenant.id,
              branchId: sale.branchId,
              productId: oldItem.productId,
              quantity: '0.00',
            })
            .onConflictDoNothing({
              target: [inventoryBalances.tenantId, inventoryBalances.branchId, inventoryBalances.productId],
            });

          const [updatedBalance] = await tx
            .update(inventoryBalances)
            .set({
              quantity: sql`${inventoryBalances.quantity} + ${fromMilli(oldBaseMilli)}`,
              updatedAt: new Date(),
            })
            .where(and(
              eq(inventoryBalances.tenantId, tenant.id),
              eq(inventoryBalances.branchId, sale.branchId),
              eq(inventoryBalances.productId, oldItem.productId),
            ))
            .returning({ quantity: inventoryBalances.quantity });

          if (!updatedBalance) throw new Error('INVENTORY_BALANCE_NOT_FOUND');
          const restoredQtyMilli = toMilli(updatedBalance.quantity);

          await tx.insert(stockMovements).values({
            tenantId: tenant.id,
            branchId: sale.branchId,
            productId: oldItem.productId,
            quantityDelta: fromMilli(oldBaseMilli),
            balanceAfter: fromMilli(restoredQtyMilli),
            movementType: 'sale_edit_reversal',
            sourceType: 'sale',
            sourceId: sale.id,
            reason: `Sale ${sale.receiptNumber} edited (stock reversed): ${cleanReason}`,
            actorUserId: req.dbUser!.id,
          });
        }

        // 2. Validate and apply new sale items + stock deductions
        const taxRateNum = Number(tenant.taxRate || 0);
        const invoiceDiscCents = Math.max(0, toCents(invoiceDiscount));
        let subtotalCents = 0;
        let lineDiscountsTotalCents = 0;
        let taxTotalCents = 0;

        const preparedLines: Array<{
          productId: string;
          unitId: string;
          productName: string;
          unitName: string;
          qtyMilli: number;
          baseQtyMilli: number;
          unitPriceCents: number;
          costSnapshotCents: number;
          discountCents: number;
          taxAmountCents: number;
          lineTotalCents: number;
        }> = [];

        for (const rawItem of items) {
          if (!rawItem?.productId || !rawItem?.unitId) {
            throw new Error('PRODUCT_UNAVAILABLE');
          }
          const qtyMilli = toMilli(rawItem.quantity);
          if (qtyMilli <= 0) throw new Error('INVALID_QUANTITY');

          const [prod] = await tx
            .select()
            .from(products)
            .where(and(eq(products.id, rawItem.productId), eq(products.tenantId, tenant.id)));

          if (!prod || (prod.isArchived && !existingProductIds.has(prod.id))) {
            throw new Error('PRODUCT_UNAVAILABLE');
          }
          if (!prod.allowDecimalQuantity && !isWholeMilli(qtyMilli)) {
            throw new Error(`DECIMAL_QTY_DISALLOWED:${prod.name}`);
          }

          const [prodUnit] = await tx
            .select()
            .from(productUnits)
            .where(
              and(
                eq(productUnits.tenantId, tenant.id),
                eq(productUnits.productId, prod.id),
                eq(productUnits.unitId, rawItem.unitId)
              )
            );
          if (!prodUnit) throw new Error('INVALID_UNIT');

          const [uom] = await tx
            .select()
            .from(unitsOfMeasure)
            .where(eq(unitsOfMeasure.id, prodUnit.unitId));

          const factorMilli = toMilli(prodUnit.baseFactor);
          const baseQtyMilli = multiplyQtyByFactor(qtyMilli, factorMilli);
          if (!prod.allowDecimalQuantity && !isWholeMilli(baseQtyMilli)) {
            throw new Error(`DECIMAL_QTY_DISALLOWED:${prod.name}`);
          }

          await tx
            .insert(inventoryBalances)
            .values({
              tenantId: tenant.id,
              branchId: sale.branchId,
              productId: prod.id,
              quantity: '0.00',
            })
            .onConflictDoNothing({
              target: [inventoryBalances.tenantId, inventoryBalances.branchId, inventoryBalances.productId],
            });

          const requestedPriceCents =
            rawItem.unitPrice !== undefined && rawItem.unitPrice !== null && rawItem.unitPrice !== ''
              ? toCents(rawItem.unitPrice)
              : toCents(prodUnit.sellingPrice);

          if (requestedPriceCents <= 0) {
            throw new Error(`MISSING_PRICE:${prod.name}`);
          }

          const grossLineCents = multiplyQtyByMoney(qtyMilli, requestedPriceCents);
          const lineDiscountCents = Math.min(grossLineCents, Math.max(0, toCents(rawItem.discount)));
          const netLineCents = grossLineCents - lineDiscountCents;

          let lineTaxCents = 0;
          let finalLineTotalCents = netLineCents;
          if (prod.taxable && taxRateNum > 0) {
            if (tenant.taxMode === 'inclusive') {
              lineTaxCents = Math.round(netLineCents - netLineCents / (1 + taxRateNum / 100));
              finalLineTotalCents = netLineCents;
            } else {
              lineTaxCents = Math.round((netLineCents * taxRateNum) / 100);
              finalLineTotalCents = netLineCents + lineTaxCents;
            }
          }

          subtotalCents += grossLineCents;
          lineDiscountsTotalCents += lineDiscountCents;
          taxTotalCents += lineTaxCents;

          const deductionConditions = [
            eq(inventoryBalances.tenantId, tenant.id),
            eq(inventoryBalances.branchId, sale.branchId),
            eq(inventoryBalances.productId, prod.id),
          ];
          if (!tenant.allowNegativeStock) {
            deductionConditions.push(sql`${inventoryBalances.quantity} >= ${fromMilli(baseQtyMilli)}`);
          }
          const [updatedBalance] = await tx
            .update(inventoryBalances)
            .set({
              quantity: sql`${inventoryBalances.quantity} - ${fromMilli(baseQtyMilli)}`,
              updatedAt: new Date(),
            })
            .where(and(...deductionConditions))
            .returning({ quantity: inventoryBalances.quantity });

          if (!updatedBalance) throw new Error(`INSUFFICIENT_STOCK:${prod.name}`);
          const nextBalMilli = toMilli(updatedBalance.quantity);

          await tx.insert(stockMovements).values({
            tenantId: tenant.id,
            branchId: sale.branchId,
            productId: prod.id,
            quantityDelta: fromMilli(-baseQtyMilli),
            balanceAfter: fromMilli(nextBalMilli),
            movementType: 'sale',
            sourceType: 'sale',
            sourceId: sale.id,
            reason: `Sale ${sale.receiptNumber} edited: ${cleanReason}`,
            actorUserId: req.dbUser!.id,
          });

          preparedLines.push({
            productId: prod.id,
            unitId: prodUnit.unitId,
            productName: prod.name,
            unitName: uom?.name || 'Unit',
            qtyMilli,
            baseQtyMilli,
            unitPriceCents: requestedPriceCents,
            costSnapshotCents: shouldRefreshCost
              ? toCents(prod.purchaseCost)
              : (existingCostByProduct.get(prod.id) ?? toCents(prod.purchaseCost)),
            discountCents: lineDiscountCents,
            taxAmountCents: lineTaxCents,
            lineTotalCents: finalLineTotalCents,
          });
        }

        const discountTotalCents = lineDiscountsTotalCents + invoiceDiscCents;
        const linesSumCents = preparedLines.reduce((acc, l) => acc + l.lineTotalCents, 0);
        const grandTotalCents = Math.max(0, linesSumCents - invoiceDiscCents);

        // 3. Reconcile payments & customer credit
        let nonCreditPaidCents = 0;
        let creditUsedCents = 0;
        let newCashTenderedCents = 0;

        for (const p of paymentInputs) {
          const amtCents = toCents(p.amount);
          if (p.method === 'credit') {
            creditUsedCents += amtCents;
          } else {
            nonCreditPaidCents += amtCents;
            if (p.method === 'cash') newCashTenderedCents += amtCents;
          }
        }

        if (nonCreditPaidCents + creditUsedCents < grandTotalCents) {
          throw new Error('UNDERPAID');
        }

        if (creditUsedCents > 0) {
          if (!customerRecord || !customerRecord.allowCredit) {
            throw new Error('CREDIT_NOT_ALLOWED');
          }
          const custCreditSales = await tx
            .select({
              totalCredit: sql<string>`COALESCE(SUM(${sales.balanceDue}), 0)`,
            })
            .from(sales)
            .where(and(eq(sales.tenantId, tenant.id), eq(sales.customerId, customerRecord.id)));

          const custRepayments = await tx
            .select({
              totalRepaid: sql<string>`COALESCE(SUM(${payments.amount}), 0)`,
            })
            .from(payments)
            .where(
              and(
                eq(payments.tenantId, tenant.id),
                eq(payments.customerId, customerRecord.id),
                eq(payments.paymentType, 'credit_repayment'),
                eq(payments.status, 'settled'),
                isNull(payments.saleId),
              )
            );

          const currentSaleOldCreditCents =
            sale.customerId === customerRecord.id ? toCents(sale.balanceDue) : 0;
          const existingBalCents =
            toCents(custCreditSales[0]?.totalCredit) -
            currentSaleOldCreditCents -
            toCents(custRepayments[0]?.totalRepaid);
          const limitCents = toCents(customerRecord.creditLimit);
          if (existingBalCents + creditUsedCents > limitCents) {
            throw new Error('CREDIT_LIMIT_EXCEEDED');
          }
        }

        const changeGivenCents = Math.max(0, nonCreditPaidCents + creditUsedCents - grandTotalCents);
        const effectivePaidNonCredit = Math.min(grandTotalCents - creditUsedCents, nonCreditPaidCents);
        const balanceDueCents = creditUsedCents;

        // 4. Replace sale items & payments
        await tx
          .delete(saleItems)
          .where(and(eq(saleItems.saleId, sale.id), eq(saleItems.tenantId, tenant.id)));

        const insertedItems = [];
        for (const line of preparedLines) {
          const [sItem] = await tx
            .insert(saleItems)
            .values({
              tenantId: tenant.id,
              saleId: sale.id,
              productId: line.productId,
              unitId: line.unitId,
              productName: line.productName,
              unitName: line.unitName,
              quantity: fromMilli(line.qtyMilli),
              baseQuantity: fromMilli(line.baseQtyMilli),
              unitPrice: fromCents(line.unitPriceCents),
              costSnapshot: fromCents(line.costSnapshotCents),
              discount: fromCents(line.discountCents),
              taxAmount: fromCents(line.taxAmountCents),
              lineTotal: fromCents(line.lineTotalCents),
            })
            .returning();
          insertedItems.push(sItem);
        }

        await tx
          .delete(payments)
          .where(
            and(
              eq(payments.saleId, sale.id),
              eq(payments.tenantId, tenant.id),
              eq(payments.paymentType, 'sale_payment')
            )
          );

        const insertedPayments = [];
        for (const p of paymentInputs) {
          const [pay] = await tx
            .insert(payments)
            .values({
              tenantId: tenant.id,
              saleId: sale.id,
              customerId: customerRecord?.id || null,
              method: p.method,
              amount: fromCents(toCents(p.amount)),
              status: 'settled',
              paymentType: 'sale_payment',
              providerReference:
                typeof p.providerReference === 'string' && p.providerReference.trim()
                  ? p.providerReference.trim()
                  : null,
              createdBy: req.dbUser!.id,
            })
            .returning();
          insertedPayments.push(pay);
        }

        // 5. Reconcile linked cashier shift net cash totals if applicable
        if (sale.shiftId) {
          const oldCashTenderedCents = existingPayments
            .filter((p) => p.method === 'cash')
            .reduce((acc, p) => acc + toCents(p.amount), 0);
          const oldNetCashCents = Math.max(0, oldCashTenderedCents - toCents(sale.changeGiven));
          const newNetCashCents = Math.max(0, newCashTenderedCents - changeGivenCents);
          const cashDeltaCents = newNetCashCents - oldNetCashCents;

          if (cashDeltaCents !== 0) {
            const [linkedShift] = await tx
              .select()
              .from(cashierShifts)
              .where(and(eq(cashierShifts.id, sale.shiftId), eq(cashierShifts.tenantId, tenant.id)))
              .for('update');

            if (linkedShift) {
              const nextCashSalesCents = Math.max(
                0,
                toCents(linkedShift.cashSalesTotal) + cashDeltaCents
              );
              const rawNextExpectedCents =
                toCents(linkedShift.openingFloat) +
                nextCashSalesCents -
                toCents(linkedShift.cashRefundsTotal) -
                toCents(linkedShift.paidOutsTotal);
              if (cashDeltaCents < 0 && rawNextExpectedCents < 0) {
                throw new Error('INSUFFICIENT_DRAWER_CASH');
              }
              const nextExpectedCents = Math.max(0, rawNextExpectedCents);
              const nextVariance =
                linkedShift.countedCash !== null
                  ? fromCents(toCents(linkedShift.countedCash) - nextExpectedCents)
                  : linkedShift.variance;

              await tx
                .update(cashierShifts)
                .set({
                  cashSalesTotal: fromCents(nextCashSalesCents),
                  expectedCash: fromCents(nextExpectedCents),
                  variance: nextVariance,
                })
                .where(eq(cashierShifts.id, linkedShift.id));
            }
          }
        }

        // 6. Update sale header
        const [savedSale] = await tx
          .update(sales)
          .set({
            customerId: customerRecord?.id || null,
            subtotal: fromCents(subtotalCents),
            discountTotal: fromCents(discountTotalCents),
            taxTotal: fromCents(taxTotalCents),
            grandTotal: fromCents(grandTotalCents),
            paidTotal: fromCents(effectivePaidNonCredit),
            balanceDue: fromCents(balanceDueCents),
            changeGiven: fromCents(changeGivenCents),
            notes: typeof notes === 'string' && notes.trim() ? notes.trim() : null,
          })
          .where(and(eq(sales.id, sale.id), eq(sales.tenantId, tenant.id)))
          .returning();

        const [branch] = await tx.select().from(branches).where(eq(branches.id, sale.branchId));

        await tx.insert(auditLogs).values({
          tenantId: tenant.id,
          branchId: sale.branchId,
          actorUserId: req.dbUser!.id,
          actorEmail: req.dbUser!.email,
          action: 'SALE_EDITED',
          entityType: 'sale',
          entityId: sale.id,
          correlationId: req.correlationId || null,
          summary: {
            receiptNumber: sale.receiptNumber,
            reason: cleanReason,
            actorRole: req.effectiveRole,
            previousGrandTotal: sale.grandTotal,
            newGrandTotal: savedSale.grandTotal,
            previousPaidTotal: sale.paidTotal,
            newPaidTotal: savedSale.paidTotal,
            previousBalanceDue: sale.balanceDue,
            newBalanceDue: savedSale.balanceDue,
            previousItemCount: existingItems.length,
            newItemCount: insertedItems.length,
            refreshedCostFromProduct: shouldRefreshCost,
          },
        });

        return {
          ...savedSale,
          branch: branch || null,
          customer: customerRecord,
          items: insertedItems,
          payments: insertedPayments,
        };
      });

      res.json({ data: updatedSale });
    } catch (err: unknown) {
      const msg = (err as Error)?.message || '';
      if (msg === 'SALE_NOT_FOUND') {
        return res.status(404).json({ error: 'Sale not found.' });
      }
      if (msg === 'CUSTOMER_NOT_FOUND') {
        return res.status(404).json({ error: 'Selected customer was not found.' });
      }
      if (msg === 'SALE_HAS_RETURNS') {
        return res.status(409).json({
          error: 'Sales with processed returns cannot be edited. Issue an additional return instead.',
        });
      }
      if (msg.startsWith('INSUFFICIENT_STOCK:')) {
        return res.status(409).json({
          error: `Insufficient stock for ${msg.split(':')[1]}. Negative stock is disabled.`,
        });
      }
      if (msg === 'UNDERPAID') {
        return res.status(422).json({ error: 'Payment total is less than the updated sale total.' });
      }
      if (msg === 'CREDIT_NOT_ALLOWED') {
        return res.status(422).json({ error: 'Select a customer with credit enabled for credit balance.' });
      }
      if (msg === 'CREDIT_LIMIT_EXCEEDED') {
        return res.status(422).json({ error: 'Updated sale exceeds the customer’s credit limit.' });
      }
      if (msg.startsWith('MISSING_PRICE:')) {
        return res.status(422).json({
          error: `Unit price must be greater than zero for ${msg.split(':')[1]}.`,
        });
      }
      if (msg === 'INSUFFICIENT_DRAWER_CASH') {
        return res.status(422).json({
          error:
            'Cannot reduce cash payment on this sale because part of that cash was already refunded or paid out from the register drawer. A cash drawer cannot go negative.',
        });
      }
      if (msg.startsWith('DECIMAL_QTY_DISALLOWED:')) {
        return res.status(422).json({
          error: `"${msg.split(':')[1]}" does not allow decimal quantities. Enter a whole number.`,
        });
      }
      if (msg === 'PRODUCT_UNAVAILABLE' || msg === 'INVALID_UNIT' || msg === 'INVALID_QUANTITY') {
        return res.status(422).json({ error: 'Invalid product, unit, or quantity in edited sale.' });
      }
      console.error('Error editing sale:', err);
      res.status(500).json({ error: 'Failed to update sale transaction.' });
    }
  }
);

// Policy-controlled receipt reprint
posAndSalesRouter.post(
  '/sales/:id/reprint',
  requireAuth,
  requireTenantContext,
  requirePermission('pos:reprint'),
  async (req: AuthRequest, res) => {
    try {
      const tenantId = req.tenant!.id;
      const [sale] = await db
        .select()
        .from(sales)
        .where(and(eq(sales.id, req.params.id), eq(sales.tenantId, tenantId)));
      if (!sale || !canAccessBranch(req, sale.branchId)) {
        return res.status(404).json({ error: 'Sale not found.' });
      }

      const [updated] = await db
        .update(sales)
        .set({ reprintCount: sale.reprintCount + 1 })
        .where(eq(sales.id, sale.id))
        .returning();

      await db.insert(auditLogs).values({
        tenantId,
        branchId: sale.branchId,
        actorUserId: req.dbUser!.id,
        actorEmail: req.dbUser!.email,
        action: 'RECEIPT_REPRINTED',
        entityType: 'sale',
        entityId: sale.id,
        summary: { receiptNumber: sale.receiptNumber, copyNumber: updated.reprintCount },
      });

      res.json({ data: updated });
    } catch (err) {
      console.error('Error reprinting receipt:', err);
      res.status(500).json({ error: 'Failed to log receipt reprint.' });
    }
  }
);

// --- RETURNS & REFUNDS ---
posAndSalesRouter.get('/returns', requireAuth, requireTenantContext, requirePermission('returns:view'), async (req: AuthRequest, res) => {
  try {
    const tenantId = req.tenant!.id;
    await reconcileCreditReturnsForTenant(tenantId, req.branchAccessAll ? undefined : req.branchIds || []);

    const rows = await db
      .select()
      .from(returns)
      .where(
        and(
          eq(returns.tenantId, tenantId),
          ...(req.branchAccessAll ? [] : [inArray(returns.branchId, req.branchIds || [])])
        )
      )
      .orderBy(desc(returns.createdAt))
      .limit(100);

    const itemRows = await db.select().from(returnItems).where(eq(returnItems.tenantId, tenantId));
    const saleRows = await db.select().from(sales).where(
      and(
        eq(sales.tenantId, tenantId),
        ...(req.branchAccessAll ? [] : [inArray(sales.branchId, req.branchIds || [])])
      )
    );
    const prodRows = await db.select().from(products).where(eq(products.tenantId, tenantId));
    const sMap = new Map(saleRows.map((s) => [s.id, s]));
    const pMap = new Map(prodRows.map((p) => [p.id, p]));

    const enriched = rows.map((r) => {
      const rItems = itemRows
        .filter((i) => i.returnId === r.id)
        .map((i) => ({ ...i, product: pMap.get(i.productId) || null }));
      const itemsTotalCents = rItems.reduce((acc, i) => acc + toCents(i.refundLineAmount), 0);
      const refundCents = toCents(r.refundAmount);
      const creditSettledCents = Math.max(0, itemsTotalCents - refundCents);
      return {
        ...r,
        returnItemsTotal: fromCents(itemsTotalCents),
        creditSettled: fromCents(creditSettledCents),
        originalSale: sMap.get(r.originalSaleId) || null,
        items: rItems,
      };
    });

    res.json({ data: enriched });
  } catch (err) {
    console.error('Error listing returns:', err);
    res.status(500).json({ error: 'Failed to load returns.' });
  }
});

posAndSalesRouter.post(
  '/sales/:id/returns',
  requireAuth,
  requireTenantContext,
  requirePermission('returns:process'),
  async (req: AuthRequest, res) => {
    try {
      const tenantId = req.tenant!.id;
      const saleId = req.params.id;
      const { reason, refundMethod = 'cash', items } = req.body;

      if (!reason?.trim() || !Array.isArray(items) || items.length === 0) {
        return res.status(400).json({ error: 'Return reason and at least one item are required.' });
      }
      if (!['cash', 'mpesa', 'bank_transfer', 'credit_note'].includes(refundMethod)) {
        return res.status(400).json({ error: 'Select a valid refund method.' });
      }

      const createdReturn = await db.transaction(async (tx) => {
        const [sale] = await tx
          .select()
          .from(sales)
          .where(and(eq(sales.id, saleId), eq(sales.tenantId, tenantId)))
          .for('update');
        if (!sale || !canAccessBranch(req, sale.branchId)) {
          throw new Error('SALE_NOT_FOUND');
        }

        const sItems = await tx.select().from(saleItems).where(eq(saleItems.saleId, sale.id));
        const sItemMap = new Map(sItems.map((si) => [si.id, si]));
        const tenantProds = await tx
          .select({
            id: products.id,
            name: products.name,
            allowDecimalQuantity: products.allowDecimalQuantity,
          })
          .from(products)
          .where(eq(products.tenantId, tenantId));
        const prodMap = new Map(tenantProds.map((p) => [p.id, p]));

        const grossLinesSumCents = sItems.reduce((acc, si) => acc + toCents(si.lineTotal), 0);
        const saleGrandTotalCents = toCents(sale.grandTotal);
        const discountRatio =
          grossLinesSumCents > 0 && saleGrandTotalCents < grossLinesSumCents
            ? saleGrandTotalCents / grossLinesSumCents
            : 1;

        let grossReturnValueCents = 0;
        const preparedReturnLines: Array<{
          saleItem: typeof saleItems.$inferSelect;
          qtyMilli: number;
          baseQtyMilli: number;
          condition: 'sellable' | 'damaged';
          disposition: 'restocked' | 'quarantined';
          refundLineCents: number;
        }> = [];

        for (const reqItem of items) {
          const sItem = sItemMap.get(reqItem.saleItemId);
          if (!sItem) throw new Error('SALE_ITEM_NOT_FOUND');

          const qtyMilli = toMilli(reqItem.quantity);
          const remainingMilli = toMilli(sItem.quantity) - toMilli(sItem.returnedQty);
          if (qtyMilli <= 0 || qtyMilli > remainingMilli) {
            throw new Error('RETURN_QTY_EXCEEDED');
          }

          // Proportional base quantity & prorated net return value
          const ratio = qtyMilli / toMilli(sItem.quantity);
          const baseQtyMilli = Math.round(toMilli(sItem.baseQuantity) * ratio);
          const prod = prodMap.get(sItem.productId);
          if (prod && !prod.allowDecimalQuantity && (!isWholeMilli(qtyMilli) || !isWholeMilli(baseQtyMilli))) {
            throw new Error(`DECIMAL_QTY_DISALLOWED:${prod.name}`);
          }
          const refundLineCents = Math.round(toCents(sItem.lineTotal) * ratio * discountRatio);
          const condition: 'sellable' | 'damaged' =
            reqItem.condition === 'damaged' ? 'damaged' : 'sellable';
          const disposition: 'restocked' | 'quarantined' =
            condition === 'sellable' ? 'restocked' : 'quarantined';

          grossReturnValueCents += refundLineCents;
          preparedReturnLines.push({
            saleItem: sItem,
            qtyMilli,
            baseQtyMilli,
            condition,
            disposition,
            refundLineCents,
          });
        }

        // Offset unpaid customer credit on this sale BEFORE issuing cash/M-Pesa refund
        const saleBalanceDueCents = Math.max(0, toCents(sale.balanceDue));
        let customerOutstandingCents = saleBalanceDueCents;
        if (saleBalanceDueCents > 0 && sale.customerId) {
          // Serialize this credit-offset decision with concurrent credit sales
          // and customer repayments for the same customer.
          const [lockedCustomer] = await tx
            .select({ id: customers.id })
            .from(customers)
            .where(and(eq(customers.id, sale.customerId), eq(customers.tenantId, tenantId)))
            .for('update');
          if (!lockedCustomer) throw new Error('CUSTOMER_NOT_FOUND');

          const [custSales, custRepayments] = await Promise.all([
            tx
              .select({ balanceDue: sales.balanceDue })
              .from(sales)
              .where(and(eq(sales.tenantId, tenantId), eq(sales.customerId, sale.customerId))),
            tx
              .select({ amount: payments.amount })
              .from(payments)
              .where(
                and(
                  eq(payments.tenantId, tenantId),
                  eq(payments.customerId, sale.customerId),
                  eq(payments.paymentType, 'credit_repayment'),
                  eq(payments.status, 'settled'),
                  isNull(payments.saleId),
                )
              ),
          ]);
          const totalCredIncurred = custSales.reduce((acc, s) => acc + toCents(s.balanceDue), 0);
          const totalCredRepaid = custRepayments.reduce((acc, p) => acc + toCents(p.amount), 0);
          customerOutstandingCents = Math.max(0, totalCredIncurred - totalCredRepaid);
        }

        const creditSettledCents = Math.min(
          saleBalanceDueCents,
          customerOutstandingCents,
          grossReturnValueCents
        );
        const totalRefundCents = Math.max(0, grossReturnValueCents - creditSettledCents);
        const nextBalanceDueCents = Math.max(0, saleBalanceDueCents - creditSettledCents);

        const returnNumber = `RET-${Date.now()}-${randomUUID().slice(0, 8).toUpperCase()}`;
        const [ret] = await tx
          .insert(returns)
          .values({
            tenantId,
            branchId: sale.branchId,
            originalSaleId: sale.id,
            returnNumber,
            reason: reason.trim(),
            refundMethod,
            refundAmount: fromCents(totalRefundCents),
            status: 'completed',
            processedBy: req.dbUser!.id,
          })
          .returning();

        for (const line of preparedReturnLines) {
          await tx.insert(returnItems).values({
            tenantId,
            returnId: ret.id,
            saleItemId: line.saleItem.id,
            productId: line.saleItem.productId,
            quantity: fromMilli(line.qtyMilli),
            baseQuantity: fromMilli(line.baseQtyMilli),
            condition: line.condition,
            disposition: line.disposition,
            refundLineAmount: fromCents(line.refundLineCents),
          });

          // Update returnedQty on saleItem
          const newReturnedMilli = toMilli(line.saleItem.returnedQty) + line.qtyMilli;
          await tx
            .update(saleItems)
            .set({ returnedQty: fromMilli(newReturnedMilli) })
            .where(eq(saleItems.id, line.saleItem.id));

          await tx
            .insert(inventoryBalances)
            .values({
              tenantId,
              branchId: sale.branchId,
              productId: line.saleItem.productId,
              quantity: '0.00',
            })
            .onConflictDoNothing({
              target: [inventoryBalances.tenantId, inventoryBalances.branchId, inventoryBalances.productId],
            });

          if (line.condition === 'sellable') {
            // Return sellable goods to available stock (T-010)
            const [updatedBalance] = await tx
              .update(inventoryBalances)
              .set({
                quantity: sql`${inventoryBalances.quantity} + ${fromMilli(line.baseQtyMilli)}`,
                updatedAt: new Date(),
              })
              .where(and(
                eq(inventoryBalances.tenantId, tenantId),
                eq(inventoryBalances.branchId, sale.branchId),
                eq(inventoryBalances.productId, line.saleItem.productId),
              ))
              .returning({ quantity: inventoryBalances.quantity });

            if (!updatedBalance) throw new Error('INVENTORY_BALANCE_NOT_FOUND');
            const nextQtyMilli = toMilli(updatedBalance.quantity);

            await tx.insert(stockMovements).values({
              tenantId,
              branchId: sale.branchId,
              productId: line.saleItem.productId,
              quantityDelta: fromMilli(line.baseQtyMilli),
              balanceAfter: fromMilli(nextQtyMilli),
              movementType: 'return_sellable',
              sourceType: 'return',
              sourceId: ret.id,
              reason: `Return ${returnNumber} (Sellable restocked): ${reason.trim()}`,
              actorUserId: req.dbUser!.id,
            });
          } else {
            // Damaged item moves to damaged/quarantine, NOT added to sellable stock (T-011)
            const [updatedBalance] = await tx
              .update(inventoryBalances)
              .set({
                damagedQuantity: sql`${inventoryBalances.damagedQuantity} + ${fromMilli(line.baseQtyMilli)}`,
                updatedAt: new Date(),
              })
              .where(and(
                eq(inventoryBalances.tenantId, tenantId),
                eq(inventoryBalances.branchId, sale.branchId),
                eq(inventoryBalances.productId, line.saleItem.productId),
              ))
              .returning({
                quantity: inventoryBalances.quantity,
                damagedQuantity: inventoryBalances.damagedQuantity,
              });

            if (!updatedBalance) throw new Error('INVENTORY_BALANCE_NOT_FOUND');
            const nextDamagedMilli = toMilli(updatedBalance.damagedQuantity);

            await tx.insert(stockMovements).values({
              tenantId,
              branchId: sale.branchId,
              productId: line.saleItem.productId,
              quantityDelta: '0.00',
              balanceAfter: updatedBalance.quantity,
              movementType: 'return_damaged',
              sourceType: 'return',
              sourceId: ret.id,
              reason: `Return ${returnNumber} (Damaged/Quarantined ${fromMilli(line.baseQtyMilli)}): ${reason.trim()}`,
              actorUserId: req.dbUser!.id,
            });
          }
        }

        // Update sale status and reduced balanceDue after credit offset
        const refreshedItems = await tx.select().from(saleItems).where(eq(saleItems.saleId, sale.id));
        const allReturned = refreshedItems.every(
          (i) => toMilli(i.returnedQty) >= toMilli(i.quantity)
        );
        await tx
          .update(sales)
          .set({
            status: allReturned ? 'returned' : 'partially_returned',
            balanceDue: fromCents(nextBalanceDueCents),
          })
          .where(eq(sales.id, sale.id));

        // Record refund payment only for the net cash/M-Pesa/bank amount refunded
        if (totalRefundCents > 0) {
          await tx.insert(payments).values({
            tenantId,
            saleId: sale.id,
            customerId: sale.customerId,
            method: refundMethod,
            amount: fromCents(totalRefundCents),
            status: 'refunded',
            paymentType: 'refund',
            providerReference: returnNumber,
            createdBy: req.dbUser!.id,
          });

          // Update open cashier shift if cash refund
          if (refundMethod === 'cash') {
            const [openShift] = await tx
              .select()
              .from(cashierShifts)
              .where(
                and(
                  eq(cashierShifts.tenantId, tenantId),
                  eq(cashierShifts.branchId, sale.branchId),
                  eq(cashierShifts.cashierUserId, req.dbUser!.id),
                  eq(cashierShifts.status, 'open')
                )
              )
              .for('update');
            if (openShift) {
              const currentExpected =
                toCents(openShift.openingFloat) +
                toCents(openShift.cashSalesTotal) -
                toCents(openShift.cashRefundsTotal) -
                toCents(openShift.paidOutsTotal);
              if (!Number.isSafeInteger(currentExpected) || currentExpected < 0) {
                throw new Error('SHIFT_DRAWER_TOTALS_INVALID');
              }
              if (totalRefundCents > currentExpected) {
                throw new Error(
                  `INSUFFICIENT_DRAWER_CASH:${fromCents(currentExpected)}:${fromCents(totalRefundCents)}`
                );
              }
              const nextRefunds = toCents(openShift.cashRefundsTotal) + totalRefundCents;
              const nextExpected = currentExpected - totalRefundCents;
              await tx
                .update(cashierShifts)
                .set({
                  cashRefundsTotal: fromCents(nextRefunds),
                  expectedCash: fromCents(nextExpected),
                })
                .where(eq(cashierShifts.id, openShift.id));
            }
          }
        }

        await tx.insert(auditLogs).values({
          tenantId,
          branchId: sale.branchId,
          actorUserId: req.dbUser!.id,
          actorEmail: req.dbUser!.email,
          action: 'RETURN_PROCESSED',
          entityType: 'return',
          entityId: ret.id,
          summary: {
            returnNumber,
            originalReceipt: sale.receiptNumber,
            grossReturnValue: fromCents(grossReturnValueCents),
            creditSettled: fromCents(creditSettledCents),
            refundAmount: ret.refundAmount,
            remainingBalanceDue: fromCents(nextBalanceDueCents),
            refundMethod,
          },
        });

        return {
          ...ret,
          returnItemsTotal: fromCents(grossReturnValueCents),
          creditSettled: fromCents(creditSettledCents),
        };
      });

      res.status(201).json({ data: createdReturn });
    } catch (err: unknown) {
      const msg = (err as Error)?.message;
      if (msg === 'SALE_NOT_FOUND' || msg === 'SALE_ITEM_NOT_FOUND') {
        return res.status(404).json({ error: 'Original sale or line item not found.' });
      }
      if (msg === 'RETURN_QTY_EXCEEDED') {
        return res.status(422).json({ error: 'Return quantity exceeds remaining returnable quantity.' });
      }
      if (msg?.startsWith('DECIMAL_QTY_DISALLOWED:')) {
        return res.status(422).json({
          error: `"${msg.split(':')[1]}" does not allow decimal quantities. Return quantity must be a whole number.`,
        });
      }
      if (msg?.startsWith('INSUFFICIENT_DRAWER_CASH:')) {
        const [, avail, needed] = msg.split(':');
        return res.status(422).json({
          error: `Insufficient cash in the active drawer (available: ${avail}) for a ${needed} cash refund. A cash drawer cannot go negative — use M-Pesa, Bank Transfer, or Credit Note instead.`,
        });
      }
      if (msg === 'SHIFT_DRAWER_TOTALS_INVALID') {
        return res.status(409).json({ error: 'Cash drawer totals are inconsistent or exceed the supported money range. Reconcile the shift before processing a cash refund.' });
      }
      console.error('Error processing return:', err);
      res.status(500).json({ error: 'Failed to process return.' });
    }
  }
);
