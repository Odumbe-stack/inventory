import { Router } from 'express';
import { and, desc, eq } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import {
  auditLogs,
  branches,
  cashierShifts,
  customers,
  inventoryBalances,
  payments,
  products,
  returnItems,
  returns,
  saleItems,
  sales,
  stockMovements,
  users,
} from '../../db/schema.ts';
import { fromCents, fromMilli, toCents, toMilli } from '../decimal.ts';
import { AuthRequest, requireAuth, requirePermission, requireTenantContext, verifyBranchBelongsToTenant } from '../middleware.ts';
import { executeSaleInTransaction } from '../services/saleExecution.ts';

export const posAndSalesRouter = Router();

// --- CASHIER SHIFTS ---
posAndSalesRouter.get('/shifts', requireAuth, requireTenantContext, async (req: AuthRequest, res) => {
  try {
    const rows = await db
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
      .where(eq(cashierShifts.tenantId, req.tenant!.id))
      .orderBy(desc(cashierShifts.openedAt))
      .limit(100);

    res.json({
      data: rows.map((r) => ({
        ...r.shift,
        branchName: r.branchName,
        branchCode: r.branchCode,
        cashierEmail: r.cashierEmail,
        cashierName: r.cashierName,
      })),
    });
  } catch (err) {
    console.error('Error listing shifts:', err);
    res.status(500).json({ error: 'Failed to load cashier shifts.' });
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
        return res.status(400).json({ error: 'Branch is required to open a shift.' });
      }
      const branch = await verifyBranchBelongsToTenant(tenantId, branchId);
      if (!branch) {
        return res.status(404).json({ error: 'Branch not found.' });
      }

      const existingOpen = await db
        .select()
        .from(cashierShifts)
        .where(
          and(
            eq(cashierShifts.tenantId, tenantId),
            eq(cashierShifts.branchId, branchId),
            eq(cashierShifts.cashierUserId, req.dbUser!.id),
            eq(cashierShifts.status, 'open')
          )
        );

      if (existingOpen.length > 0) {
        return res.status(409).json({ error: 'You already have an open shift for this branch.' });
      }

      const floatCents = Math.max(0, toCents(openingFloat));
      const [shift] = await db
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

      await db.insert(auditLogs).values({
        tenantId,
        branchId,
        actorUserId: req.dbUser!.id,
        actorEmail: req.dbUser!.email,
        action: 'SHIFT_OPENED',
        entityType: 'cashier_shift',
        entityId: shift.id,
        summary: { openingFloat: shift.openingFloat, branchCode: branch.code },
      });

      res.status(201).json({ data: shift });
    } catch (err) {
      console.error('Error opening shift:', err);
      res.status(500).json({ error: 'Failed to open cashier shift.' });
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
      const amtCents = toCents(amount);
      if (amtCents <= 0 || !reason?.trim()) {
        return res.status(400).json({ error: 'Positive amount and reason are required for paid-out.' });
      }

      const [shift] = await db
        .select()
        .from(cashierShifts)
        .where(and(eq(cashierShifts.id, shiftId), eq(cashierShifts.tenantId, tenantId)));

      if (!shift || shift.status !== 'open') {
        return res.status(409).json({ error: 'Shift not found or already closed.' });
      }

      const nextPaidOuts = toCents(shift.paidOutsTotal) + amtCents;
      const nextExpected =
        toCents(shift.openingFloat) +
        toCents(shift.cashSalesTotal) -
        toCents(shift.cashRefundsTotal) -
        nextPaidOuts;

      const [updated] = await db
        .update(cashierShifts)
        .set({
          paidOutsTotal: fromCents(nextPaidOuts),
          expectedCash: fromCents(nextExpected),
        })
        .where(eq(cashierShifts.id, shift.id))
        .returning();

      await db.insert(auditLogs).values({
        tenantId,
        branchId: shift.branchId,
        actorUserId: req.dbUser!.id,
        actorEmail: req.dbUser!.email,
        action: 'SHIFT_PAID_OUT',
        entityType: 'cashier_shift',
        entityId: shift.id,
        summary: { amount: fromCents(amtCents), reason: reason.trim() },
      });

      res.json({ data: updated });
    } catch (err) {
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
      const { countedCash, varianceNotes } = req.body;

      if (countedCash === undefined || countedCash === '') {
        return res.status(400).json({ error: 'Counted cash amount is required to close a shift.' });
      }

      const [shift] = await db
        .select()
        .from(cashierShifts)
        .where(and(eq(cashierShifts.id, shiftId), eq(cashierShifts.tenantId, tenantId)));

      if (!shift) return res.status(404).json({ error: 'Shift not found.' });
      if (shift.status === 'closed') return res.status(409).json({ error: 'Shift is already closed.' });

      const expectedCents =
        toCents(shift.openingFloat) +
        toCents(shift.cashSalesTotal) -
        toCents(shift.cashRefundsTotal) -
        toCents(shift.paidOutsTotal);
      const countedCents = toCents(countedCash);
      const varianceCents = countedCents - expectedCents;

      const [closed] = await db
        .update(cashierShifts)
        .set({
          status: 'closed',
          expectedCash: fromCents(expectedCents),
          countedCash: fromCents(countedCents),
          variance: fromCents(varianceCents),
          varianceNotes: varianceNotes?.trim() || null,
          closedAt: new Date(),
        })
        .where(eq(cashierShifts.id, shift.id))
        .returning();

      await db.insert(auditLogs).values({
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
        },
      });

      res.json({ data: closed });
    } catch (err) {
      console.error('Error closing shift:', err);
      res.status(500).json({ error: 'Failed to close cashier shift.' });
    }
  }
);

// --- POS SALES ---
posAndSalesRouter.get('/sales', requireAuth, requireTenantContext, async (req: AuthRequest, res) => {
  try {
    const tenantId = req.tenant!.id;
    const branchId = req.query.branchId as string | undefined;

    const conditions = [eq(sales.tenantId, tenantId)];
    if (branchId) conditions.push(eq(sales.branchId, branchId));

    const saleRows = await db
      .select()
      .from(sales)
      .where(and(...conditions))
      .orderBy(desc(sales.createdAt))
      .limit(150);

    const branchRows = await db.select().from(branches).where(eq(branches.tenantId, tenantId));
    const custRows = await db.select().from(customers).where(eq(customers.tenantId, tenantId));
    const itemRows = await db.select().from(saleItems).where(eq(saleItems.tenantId, tenantId));
    const payRows = await db.select().from(payments).where(eq(payments.tenantId, tenantId));

    const bMap = new Map(branchRows.map((b) => [b.id, b]));
    const cMap = new Map(custRows.map((c) => [c.id, c]));

    const enriched = saleRows.map((s) => ({
      ...s,
      branch: bMap.get(s.branchId) || null,
      customer: s.customerId ? cMap.get(s.customerId) || null : null,
      items: itemRows.filter((i) => i.saleId === s.id),
      payments: payRows.filter((p) => p.saleId === s.id),
    }));

    res.json({ data: enriched });
  } catch (err) {
    console.error('Error listing sales:', err);
    res.status(500).json({ error: 'Failed to load sales history.' });
  }
});

posAndSalesRouter.get('/sales/:id', requireAuth, requireTenantContext, async (req: AuthRequest, res) => {
  try {
    const tenantId = req.tenant!.id;
    const [sale] = await db
      .select()
      .from(sales)
      .where(and(eq(sales.id, req.params.id), eq(sales.tenantId, tenantId)));

    if (!sale) return res.status(404).json({ error: 'Sale not found.' });

    const items = await db.select().from(saleItems).where(eq(saleItems.saleId, sale.id));
    const payList = await db.select().from(payments).where(eq(payments.saleId, sale.id));
    const [branch] = await db.select().from(branches).where(eq(branches.id, sale.branchId));
    const [customer] = sale.customerId
      ? await db.select().from(customers).where(eq(customers.id, sale.customerId))
      : [null];

    res.json({ data: { ...sale, branch, customer, items, payments: payList } });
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
    try {
      const tenant = req.tenant!;
      const idempotencyKey =
        (req.headers['idempotency-key'] as string)?.trim() || req.body.idempotencyKey?.trim() || null;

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

      const branch = await verifyBranchBelongsToTenant(tenant.id, branchId);
      if (!branch) return res.status(404).json({ error: 'Branch not found.' });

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
      const msg = (err as Error)?.message || '';
      if (msg === 'NO_OPEN_SHIFT') {
        return res.status(409).json({ error: 'Please open a cashier shift before completing sales.' });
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
      if (msg === 'PRODUCT_UNAVAILABLE' || msg === 'INVALID_UNIT' || msg === 'INVALID_QUANTITY') {
        return res.status(422).json({ error: 'Invalid product, unit, or quantity in cart.' });
      }
      console.error('Error completing sale:', err);
      res.status(500).json({ error: 'Failed to complete sale transaction.' });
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
      if (!sale) return res.status(404).json({ error: 'Sale not found.' });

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
posAndSalesRouter.get('/returns', requireAuth, requireTenantContext, async (req: AuthRequest, res) => {
  try {
    const tenantId = req.tenant!.id;
    const rows = await db
      .select()
      .from(returns)
      .where(eq(returns.tenantId, tenantId))
      .orderBy(desc(returns.createdAt))
      .limit(100);

    const itemRows = await db.select().from(returnItems).where(eq(returnItems.tenantId, tenantId));
    const saleRows = await db.select().from(sales).where(eq(sales.tenantId, tenantId));
    const prodRows = await db.select().from(products).where(eq(products.tenantId, tenantId));
    const sMap = new Map(saleRows.map((s) => [s.id, s]));
    const pMap = new Map(prodRows.map((p) => [p.id, p]));

    const enriched = rows.map((r) => ({
      ...r,
      originalSale: sMap.get(r.originalSaleId) || null,
      items: itemRows
        .filter((i) => i.returnId === r.id)
        .map((i) => ({ ...i, product: pMap.get(i.productId) || null })),
    }));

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

      const createdReturn = await db.transaction(async (tx) => {
        const [sale] = await tx
          .select()
          .from(sales)
          .where(and(eq(sales.id, saleId), eq(sales.tenantId, tenantId)));
        if (!sale) throw new Error('SALE_NOT_FOUND');

        const sItems = await tx.select().from(saleItems).where(eq(saleItems.saleId, sale.id));
        const sItemMap = new Map(sItems.map((si) => [si.id, si]));

        let totalRefundCents = 0;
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

          // Proportional base quantity & refund amount
          const ratio = qtyMilli / toMilli(sItem.quantity);
          const baseQtyMilli = Math.round(toMilli(sItem.baseQuantity) * ratio);
          const refundLineCents = Math.round(toCents(sItem.lineTotal) * ratio);
          const condition: 'sellable' | 'damaged' = reqItem.condition === 'damaged' ? 'damaged' : 'sellable';
          const disposition: 'restocked' | 'quarantined' =
            condition === 'sellable' ? 'restocked' : 'quarantined';

          totalRefundCents += refundLineCents;
          preparedReturnLines.push({
            saleItem: sItem,
            qtyMilli,
            baseQtyMilli,
            condition,
            disposition,
            refundLineCents,
          });
        }

        const returnNumber = `RET-${Date.now().toString().slice(-6)}`;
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

          const [bal] = await tx
            .select()
            .from(inventoryBalances)
            .where(
              and(
                eq(inventoryBalances.tenantId, tenantId),
                eq(inventoryBalances.branchId, sale.branchId),
                eq(inventoryBalances.productId, line.saleItem.productId)
              )
            );

          if (line.condition === 'sellable') {
            // Return sellable goods to available stock (T-010)
            const nextQtyMilli = toMilli(bal.quantity) + line.baseQtyMilli;
            await tx
              .update(inventoryBalances)
              .set({ quantity: fromMilli(nextQtyMilli), updatedAt: new Date() })
              .where(eq(inventoryBalances.id, bal.id));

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
            const nextDamagedMilli = toMilli(bal.damagedQuantity) + line.baseQtyMilli;
            await tx
              .update(inventoryBalances)
              .set({ damagedQuantity: fromMilli(nextDamagedMilli), updatedAt: new Date() })
              .where(eq(inventoryBalances.id, bal.id));

            await tx.insert(stockMovements).values({
              tenantId,
              branchId: sale.branchId,
              productId: line.saleItem.productId,
              quantityDelta: '0.000',
              balanceAfter: bal.quantity,
              movementType: 'return_damaged',
              sourceType: 'return',
              sourceId: ret.id,
              reason: `Return ${returnNumber} (Damaged/Quarantined ${fromMilli(line.baseQtyMilli)}): ${reason.trim()}`,
              actorUserId: req.dbUser!.id,
            });
          }
        }

        // Update sale status
        const refreshedItems = await tx.select().from(saleItems).where(eq(saleItems.saleId, sale.id));
        const allReturned = refreshedItems.every(
          (i) => toMilli(i.returnedQty) >= toMilli(i.quantity)
        );
        await tx
          .update(sales)
          .set({ status: allReturned ? 'returned' : 'partially_returned' })
          .where(eq(sales.id, sale.id));

        // Record refund payment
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
            );
          if (openShift) {
            const nextRefunds = toCents(openShift.cashRefundsTotal) + totalRefundCents;
            const nextExpected =
              toCents(openShift.openingFloat) +
              toCents(openShift.cashSalesTotal) -
              nextRefunds -
              toCents(openShift.paidOutsTotal);
            await tx
              .update(cashierShifts)
              .set({
                cashRefundsTotal: fromCents(nextRefunds),
                expectedCash: fromCents(nextExpected),
              })
              .where(eq(cashierShifts.id, openShift.id));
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
            refundAmount: ret.refundAmount,
            refundMethod,
          },
        });

        return ret;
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
      console.error('Error processing return:', err);
      res.status(500).json({ error: 'Failed to process return.' });
    }
  }
);
