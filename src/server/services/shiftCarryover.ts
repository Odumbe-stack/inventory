import { and, desc, eq, inArray, ne } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import { auditLogs, cashierShifts, payments, sales } from '../../db/schema.ts';
import { fromCents, toCents } from '../decimal.ts';

export interface NextShiftFloatInfo {
  branchId: string;
  hasPreviousShift: boolean;
  openingFloat: string;
  lastClosedAt: string | null;
  lastCountedCash: string | null;
  lastCashSubmitted: string | null;
  lastSubmittedTo: string | null;
  lastShiftId: string | null;
}

export interface RegisterPaymentBreakdown {
  mpesaCents: number;
  cardCents: number;
  bankTransferCents: number;
  creditCents: number;
}

interface ShiftCloseMeta {
  cashSubmitted: string;
  closingDrawerBalance: string;
  submittedTo: string | null;
}

function extractShiftCloseMeta(
  shift: Pick<typeof cashierShifts.$inferSelect, 'countedCash' | 'expectedCash'>,
  summary: Record<string, unknown> | null | undefined
): ShiftCloseMeta {
  const baseCountedCents = Math.max(0, toCents(shift.countedCash ?? shift.expectedCash));
  const rawSubmitted = summary?.cashSubmitted;
  const rawClosing = summary?.closingDrawerBalance;
  const submittedTo =
    typeof summary?.submittedTo === 'string' && summary.submittedTo.trim()
      ? summary.submittedTo.trim()
      : null;

  const submittedCents =
    rawSubmitted !== undefined && rawSubmitted !== null
      ? Math.min(baseCountedCents, Math.max(0, toCents(rawSubmitted as string | number)))
      : 0;

  const closingCents =
    rawClosing !== undefined && rawClosing !== null
      ? Math.max(0, toCents(rawClosing as string | number))
      : Math.max(0, baseCountedCents - submittedCents);

  return {
    cashSubmitted: fromCents(submittedCents),
    closingDrawerBalance: fromCents(closingCents),
    submittedTo,
  };
}

export async function getShiftCloseAuditMap(tenantId: string): Promise<Map<string, Record<string, unknown>>> {
  const logs = await db
    .select()
    .from(auditLogs)
    .where(and(eq(auditLogs.tenantId, tenantId), eq(auditLogs.action, 'SHIFT_CLOSED')))
    .orderBy(desc(auditLogs.createdAt));

  const map = new Map<string, Record<string, unknown>>();
  for (const log of logs) {
    if (log.entityType === 'cashier_shift' && log.entityId && !map.has(log.entityId)) {
      map.set(log.entityId, (log.summary as Record<string, unknown>) || {});
    }
  }
  return map;
}

export async function getRegisterPaymentBreakdowns(
  tenantId: string,
  shiftIds: string[]
): Promise<Map<string, RegisterPaymentBreakdown>> {
  const map = new Map<string, RegisterPaymentBreakdown>();
  if (shiftIds.length === 0) return map;

  const rows = await db
    .select({
      shiftId: sales.shiftId,
      method: payments.method,
      amount: payments.amount,
    })
    .from(payments)
    .innerJoin(sales, eq(payments.saleId, sales.id))
    .where(
      and(
        eq(payments.tenantId, tenantId),
        eq(sales.tenantId, tenantId),
        inArray(sales.shiftId, shiftIds),
        eq(payments.paymentType, 'sale_payment'),
        eq(payments.status, 'settled'),
        ne(sales.status, 'voided')
      )
    );

  for (const r of rows) {
    if (!r.shiftId) continue;
    let entry = map.get(r.shiftId);
    if (!entry) {
      entry = { mpesaCents: 0, cardCents: 0, bankTransferCents: 0, creditCents: 0 };
      map.set(r.shiftId, entry);
    }
    const amt = Math.max(0, toCents(r.amount));
    if (r.method === 'mpesa') entry.mpesaCents += amt;
    else if (r.method === 'card') entry.cardCents += amt;
    else if (r.method === 'bank_transfer') entry.bankTransferCents += amt;
    else if (r.method === 'credit') entry.creditCents += amt;
  }

  return map;
}

export async function reconcileNegativeShiftBalances(
  tenantId: string,
  branchIds?: string[]
): Promise<void> {
  // An empty branch allow-list must fail closed; callers without branch scope
  // (such as owners and managers) retain tenant-wide reconciliation.
  if (branchIds && branchIds.length === 0) return;

  const rows = await db
    .select()
    .from(cashierShifts)
    .where(
      branchIds
        ? and(eq(cashierShifts.tenantId, tenantId), inArray(cashierShifts.branchId, branchIds))
        : eq(cashierShifts.tenantId, tenantId)
    );

  for (const row of rows) {
    const openingCents = Math.max(0, toCents(row.openingFloat));
    const salesCents = Math.max(0, toCents(row.cashSalesTotal));
    const refundsCents = Math.max(0, toCents(row.cashRefundsTotal));
    const paidOutsCents = Math.max(0, toCents(row.paidOutsTotal));
    const availableBeforeDeductions = openingCents + salesCents;
    const rawExpectedCents = availableBeforeDeductions - refundsCents - paidOutsCents;
    const storedExpectedCents = toCents(row.expectedCash);

    if (storedExpectedCents >= 0 && rawExpectedCents >= 0) continue;

    await db.transaction(async (tx) => {
      const [fresh] = await tx
        .select()
        .from(cashierShifts)
        .where(
          and(
            eq(cashierShifts.id, row.id),
            eq(cashierShifts.tenantId, tenantId),
            ...(branchIds ? [inArray(cashierShifts.branchId, branchIds)] : [])
          )
        );
      if (!fresh) return;

      const fOpening = Math.max(0, toCents(fresh.openingFloat));
      const fSales = Math.max(0, toCents(fresh.cashSalesTotal));
      const fRefunds = Math.max(0, toCents(fresh.cashRefundsTotal));
      const fPaidOuts = Math.max(0, toCents(fresh.paidOutsTotal));
      const fAvail = fOpening + fSales;
      const fRawExpected = fAvail - fRefunds - fPaidOuts;
      const fStoredExpected = toCents(fresh.expectedCash);

      if (fStoredExpected >= 0 && fRawExpected >= 0) return;

      const excessCents = Math.max(0, fRefunds + fPaidOuts - fAvail);
      const paidOutTrim = Math.min(fPaidOuts, excessCents);
      const refundTrim = Math.min(fRefunds, excessCents - paidOutTrim);
      const nextPaidOuts = fPaidOuts - paidOutTrim;
      const nextRefunds = fRefunds - refundTrim;
      const nextExpected = Math.max(0, fAvail - nextRefunds - nextPaidOuts);
      const nextVariance =
        fresh.countedCash !== null
          ? fromCents(Math.max(0, toCents(fresh.countedCash)) - nextExpected)
          : fresh.variance;

      await tx
        .update(cashierShifts)
        .set({
          paidOutsTotal: fromCents(nextPaidOuts),
          cashRefundsTotal: fromCents(nextRefunds),
          expectedCash: fromCents(nextExpected),
          variance: nextVariance,
        })
        .where(eq(cashierShifts.id, fresh.id));

      await tx.insert(auditLogs).values({
        tenantId,
        branchId: fresh.branchId,
        action: 'SHIFT_NEGATIVE_BALANCE_RECONCILED',
        entityType: 'cashier_shift',
        entityId: fresh.id,
        summary: {
          previousExpectedCash: fresh.expectedCash,
          previousPaidOutsTotal: fresh.paidOutsTotal,
          previousCashRefundsTotal: fresh.cashRefundsTotal,
          reconciledExpectedCash: fromCents(nextExpected),
          reconciledPaidOutsTotal: fromCents(nextPaidOuts),
          reconciledCashRefundsTotal: fromCents(nextRefunds),
        },
      });
    });
  }
}

export async function enrichShiftsWithCarryover<
  T extends Pick<
    typeof cashierShifts.$inferSelect,
    'id' | 'status' | 'countedCash' | 'expectedCash' | 'cashSalesTotal'
  >,
>(tenantId: string, shiftRows: T[]) {
  const shiftIds = shiftRows.map((s) => s.id);
  const [auditMap, paymentMap] = await Promise.all([
    getShiftCloseAuditMap(tenantId),
    getRegisterPaymentBreakdowns(tenantId, shiftIds),
  ]);

  return shiftRows.map((s) => {
    const breakdown = paymentMap.get(s.id) || {
      mpesaCents: 0,
      cardCents: 0,
      bankTransferCents: 0,
      creditCents: 0,
    };
    const otherCents =
      breakdown.mpesaCents +
      breakdown.cardCents +
      breakdown.bankTransferCents +
      breakdown.creditCents;
    const totalSalesCents = Math.max(0, toCents(s.cashSalesTotal)) + otherCents;

    const paymentFields = {
      mpesaSalesTotal: fromCents(breakdown.mpesaCents),
      cardSalesTotal: fromCents(breakdown.cardCents),
      bankTransferSalesTotal: fromCents(breakdown.bankTransferCents),
      creditSalesTotal: fromCents(breakdown.creditCents),
      otherPaymentsTotal: fromCents(otherCents),
      totalSalesAmount: fromCents(totalSalesCents),
    };

    const safeExpectedCash = fromCents(Math.max(0, toCents(s.expectedCash)));

    if (s.status !== 'closed') {
      return {
        ...s,
        expectedCash: safeExpectedCash,
        ...paymentFields,
        cashSubmitted: null,
        closingDrawerBalance: null,
        submittedTo: null,
      };
    }
    const meta = extractShiftCloseMeta(s, auditMap.get(s.id));
    return {
      ...s,
      expectedCash: safeExpectedCash,
      ...paymentFields,
      cashSubmitted: meta.cashSubmitted,
      closingDrawerBalance: meta.closingDrawerBalance,
      submittedTo: meta.submittedTo,
    };
  });
}

export async function getNextShiftFloatsByBranch(
  tenantId: string,
  branchIds: string[]
): Promise<Record<string, NextShiftFloatInfo>> {
  const closedShifts = await db
    .select()
    .from(cashierShifts)
    .where(and(eq(cashierShifts.tenantId, tenantId), eq(cashierShifts.status, 'closed')))
    .orderBy(desc(cashierShifts.closedAt), desc(cashierShifts.openedAt));

  const auditMap = await getShiftCloseAuditMap(tenantId);
  const latestByBranch = new Map<string, typeof cashierShifts.$inferSelect>();
  for (const s of closedShifts) {
    if (!latestByBranch.has(s.branchId)) {
      latestByBranch.set(s.branchId, s);
    }
  }

  const result: Record<string, NextShiftFloatInfo> = {};
  for (const branchId of branchIds) {
    const last = latestByBranch.get(branchId);
    if (!last) {
      result[branchId] = {
        branchId,
        hasPreviousShift: false,
        openingFloat: '0.00',
        lastClosedAt: null,
        lastCountedCash: null,
        lastCashSubmitted: null,
        lastSubmittedTo: null,
        lastShiftId: null,
      };
      continue;
    }

    const meta = extractShiftCloseMeta(last, auditMap.get(last.id));
    result[branchId] = {
      branchId,
      hasPreviousShift: true,
      openingFloat: meta.closingDrawerBalance,
      lastClosedAt: last.closedAt ? last.closedAt.toISOString() : null,
      lastCountedCash: last.countedCash ?? last.expectedCash,
      lastCashSubmitted: meta.cashSubmitted,
      lastSubmittedTo: meta.submittedTo,
      lastShiftId: last.id,
    };
  }

  return result;
}

export async function getNextShiftFloatForBranch(
  tenantId: string,
  branchId: string
): Promise<NextShiftFloatInfo> {
  const map = await getNextShiftFloatsByBranch(tenantId, [branchId]);
  return (
    map[branchId] || {
      branchId,
      hasPreviousShift: false,
      openingFloat: '0.00',
      lastClosedAt: null,
      lastCountedCash: null,
      lastCashSubmitted: null,
      lastSubmittedTo: null,
      lastShiftId: null,
    }
  );
}
