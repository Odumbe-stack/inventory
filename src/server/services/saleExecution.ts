import { and, eq, sql } from 'drizzle-orm';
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
  saleItems,
  sales,
  stockMovements,
  tenants,
  unitsOfMeasure,
} from '../../db/schema.ts';
import { fromCents, fromMilli, isWholeMilli, multiplyQtyByFactor, multiplyQtyByMoney, toCents, toMilli } from '../decimal.ts';
import type { PermissionKey } from '../rbac.ts';

export type DbTransaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

export interface SaleExecutionItemInput {
  productId: string;
  unitId: string;
  quantity: string | number;
  unitPrice?: string | number | null;
  savePriceToCatalogue?: boolean;
  discount?: string | number;
  allowQuotedPrice?: boolean;
}

export interface SaleExecutionPaymentInput {
  method: string;
  amount: string | number;
  providerReference?: string | null;
}

export interface ExecuteSaleParams {
  tenant: typeof tenants.$inferSelect;
  branch: typeof branches.$inferSelect;
  actorUser: { id: number; email: string };
  permissions: PermissionKey[];
  correlationId?: string;
  customerId?: string | null;
  items: SaleExecutionItemInput[];
  payments: SaleExecutionPaymentInput[];
  invoiceDiscount?: string | number;
  notes?: string | null;
  idempotencyKey?: string | null;
  sourceQuoteNumber?: string | null;
  sourceQuotationId?: string | null;
}

export function getTenantInitials(tenant: Pick<typeof tenants.$inferSelect, 'name' | 'receiptHeader'>): string {
  const nameWords = (tenant.name || tenant.receiptHeader || 'Bentos Hardware')
    .trim()
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean);
  return nameWords.length >= 2
    ? `${nameWords[0][0]}${nameWords[1][0]}`.toUpperCase()
    : nameWords.length === 1 && nameWords[0].length >= 2
      ? nameWords[0].slice(0, 2).toUpperCase()
      : 'BH';
}

export async function executeSaleInTransaction(tx: DbTransaction, params: ExecuteSaleParams) {
  const {
    tenant,
    branch,
    actorUser,
    permissions,
    correlationId,
    customerId,
    items,
    payments: paymentInputs,
    invoiceDiscount = '0.00',
    notes,
    idempotencyKey = null,
    sourceQuoteNumber = null,
    sourceQuotationId = null,
  } = params;

  const branchId = branch.id;
  const invoiceDiscCents = Math.max(0, toCents(invoiceDiscount));
  const taxRateNum = Number(tenant.taxRate || 0);

  // Optional open shift lookup
  const [openShift] = await tx
    .select()
    .from(cashierShifts)
    .where(
      and(
        eq(cashierShifts.tenantId, tenant.id),
        eq(cashierShifts.branchId, branchId),
        eq(cashierShifts.cashierUserId, actorUser.id),
        eq(cashierShifts.status, 'open')
      )
    );

  if (tenant.enableShifts && !openShift) {
    throw new Error('NO_OPEN_SHIFT');
  }

  let customerRecord: typeof customers.$inferSelect | null = null;
  if (customerId) {
    const [c] = await tx
      .select()
      .from(customers)
      .where(and(eq(customers.id, customerId), eq(customers.tenantId, tenant.id)))
      .for('update');
    if (!c) throw new Error('CUSTOMER_NOT_FOUND');
    customerRecord = c;
  }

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
    const qtyMilli = toMilli(rawItem.quantity);
    if (qtyMilli <= 0) throw new Error('INVALID_QUANTITY');

    const [prod] = await tx
      .select()
      .from(products)
      .where(and(eq(products.id, rawItem.productId), eq(products.tenantId, tenant.id)));
    if (!prod || prod.isArchived) throw new Error('PRODUCT_UNAVAILABLE');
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

    // Ensure the balance row exists without racing another checkout creating it.
    // The unique tenant/branch/product index makes this safe across concurrent transactions.
    await tx
      .insert(inventoryBalances)
      .values({ tenantId: tenant.id, branchId, productId: prod.id, quantity: '0.000' })
      .onConflictDoNothing({
        target: [inventoryBalances.tenantId, inventoryBalances.branchId, inventoryBalances.productId],
      });

    const [bal] = await tx
      .select()
      .from(inventoryBalances)
      .where(
        and(
          eq(inventoryBalances.tenantId, tenant.id),
          eq(inventoryBalances.branchId, branchId),
          eq(inventoryBalances.productId, prod.id)
        )
      );
    if (!bal) throw new Error('INVENTORY_BALANCE_UNAVAILABLE');

    const currentBalMilli = toMilli(bal.quantity);
    if (!tenant.allowNegativeStock && currentBalMilli < baseQtyMilli) {
      throw new Error(`INSUFFICIENT_STOCK:${prod.name}`);
    }

    const catalogUnitPriceCents = toCents(prodUnit.sellingPrice);
    const requestedUnitPriceCents =
      rawItem.unitPrice !== undefined && rawItem.unitPrice !== null && rawItem.unitPrice !== ''
        ? toCents(rawItem.unitPrice)
        : null;

    let unitPriceCents = catalogUnitPriceCents;
    if (requestedUnitPriceCents !== null && requestedUnitPriceCents >= 0) {
      if (
        rawItem.allowQuotedPrice ||
        catalogUnitPriceCents <= 0 ||
        permissions.includes('pos:discount') ||
        permissions.includes('products:manage')
      ) {
        unitPriceCents = requestedUnitPriceCents;
      } else if (requestedUnitPriceCents !== catalogUnitPriceCents) {
        throw new Error('PRICE_OVERRIDE_FORBIDDEN');
      }
    }

    if (unitPriceCents <= 0) {
      throw new Error(`MISSING_PRICE:${prod.name}`);
    }

    if (
      rawItem.savePriceToCatalogue &&
      catalogUnitPriceCents <= 0 &&
      unitPriceCents > 0 &&
      permissions.includes('products:manage')
    ) {
      const savedPriceStr = fromCents(unitPriceCents);
      await tx
        .update(productUnits)
        .set({ sellingPrice: savedPriceStr })
        .where(eq(productUnits.id, prodUnit.id));
      if (prodUnit.unitId === prod.baseUnitId && toCents(prod.sellingPrice) <= 0) {
        await tx
          .update(products)
          .set({ sellingPrice: savedPriceStr })
          .where(eq(products.id, prod.id));
      }
    }

    const grossLineCents = multiplyQtyByMoney(qtyMilli, unitPriceCents);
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

    preparedLines.push({
      productId: prod.id,
      unitId: prodUnit.unitId,
      productName: prod.name,
      unitName: uom?.name || 'Unit',
      qtyMilli,
      baseQtyMilli,
      unitPriceCents,
      costSnapshotCents: toCents(prod.purchaseCost),
      discountCents: lineDiscountCents,
      taxAmountCents: lineTaxCents,
      lineTotalCents: finalLineTotalCents,
    });
  }

  const discountTotalCents = lineDiscountsTotalCents + invoiceDiscCents;
  const linesSumCents = preparedLines.reduce((acc, l) => acc + l.lineTotalCents, 0);
  const grandTotalCents = Math.max(0, linesSumCents - invoiceDiscCents);

  let nonCreditPaidCents = 0;
  let creditUsedCents = 0;
  let cashTenderedCents = 0;

  for (const p of paymentInputs) {
    const amtCents = toCents(p.amount);
    if (amtCents <= 0) throw new Error('INVALID_PAYMENT_AMOUNT');
    if (p.method === 'credit') {
      creditUsedCents += amtCents;
    } else {
      nonCreditPaidCents += amtCents;
      if (p.method === 'cash') cashTenderedCents += amtCents;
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
          eq(payments.paymentType, 'credit_repayment')
        )
      );

    const existingBalCents =
      toCents(custCreditSales[0]?.totalCredit) - toCents(custRepayments[0]?.totalRepaid);
    const limitCents = toCents(customerRecord.creditLimit);
    if (existingBalCents + creditUsedCents > limitCents) {
      throw new Error('CREDIT_LIMIT_EXCEEDED');
    }
  }

  const changeGivenCents = Math.max(0, nonCreditPaidCents + creditUsedCents - grandTotalCents);
  const effectivePaidNonCredit = Math.min(grandTotalCents - creditUsedCents, nonCreditPaidCents);
  const balanceDueCents = creditUsedCents;

  // Serialize receipt allocation per tenant for the lifetime of this transaction.
  // The unique index remains the final database-level safeguard.
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${tenant.id}))`);

  // Generate unique sequential receipt number per tenant (e.g. BH0001 for Bentos Hardware)
  const receiptPrefix = getTenantInitials(tenant);
  const existingReceipts = await tx
    .select({ receiptNumber: sales.receiptNumber })
    .from(sales)
    .where(eq(sales.tenantId, tenant.id));

  const escapedPrefix = receiptPrefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const seqRegex = new RegExp(`^${escapedPrefix}(\\d+)$`, 'i');
  let maxSeq = 0;
  for (const row of existingReceipts) {
    const match = row.receiptNumber.match(seqRegex);
    if (match) {
      maxSeq = Math.max(maxSeq, Number(match[1]));
    }
  }
  const nextSeq = Math.max(maxSeq, existingReceipts.length) + 1;
  const receiptNumber = `${receiptPrefix}${String(nextSeq).padStart(4, '0')}`;

  const [sale] = await tx
    .insert(sales)
    .values({
      tenantId: tenant.id,
      branchId,
      shiftId: openShift?.id || null,
      customerId: customerRecord?.id || null,
      cashierUserId: actorUser.id,
      receiptNumber,
      idempotencyKey,
      status: 'completed',
      subtotal: fromCents(subtotalCents),
      discountTotal: fromCents(discountTotalCents),
      taxTotal: fromCents(taxTotalCents),
      grandTotal: fromCents(grandTotalCents),
      paidTotal: fromCents(effectivePaidNonCredit),
      balanceDue: fromCents(balanceDueCents),
      changeGiven: fromCents(changeGivenCents),
      notes: notes?.trim() || null,
    })
    .returning();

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

    // PostgreSQL performs this decrement atomically while holding the balance row lock.
    // The quantity predicate is re-evaluated after any concurrent checkout commits.
    const balanceConditions = [
      eq(inventoryBalances.tenantId, tenant.id),
      eq(inventoryBalances.branchId, branchId),
      eq(inventoryBalances.productId, line.productId),
      ...(tenant.allowNegativeStock
        ? []
        : [sql`${inventoryBalances.quantity} >= ${fromMilli(line.baseQtyMilli)}`]),
    ];
    const [updatedBalance] = await tx
      .update(inventoryBalances)
      .set({
        quantity: sql`${inventoryBalances.quantity} - ${fromMilli(line.baseQtyMilli)}`,
        updatedAt: new Date(),
      })
      .where(and(...balanceConditions))
      .returning({ quantity: inventoryBalances.quantity });

    if (!updatedBalance) {
      throw new Error(`INSUFFICIENT_STOCK:${line.productName}`);
    }
    const newQtyMilli = toMilli(updatedBalance.quantity);

    await tx.insert(stockMovements).values({
      tenantId: tenant.id,
      branchId,
      productId: line.productId,
      quantityDelta: fromMilli(-line.baseQtyMilli),
      balanceAfter: fromMilli(newQtyMilli),
      movementType: 'sale',
      sourceType: 'sale',
      sourceId: sale.id,
      reason: sourceQuoteNumber
        ? `Sale ${receiptNumber} (from Quote ${sourceQuoteNumber})`
        : `POS Sale ${receiptNumber}`,
      actorUserId: actorUser.id,
    });
  }

  const insertedPayments = [];
  for (const p of paymentInputs) {
    const amtCents = toCents(p.amount);
    const [pay] = await tx
      .insert(payments)
      .values({
        tenantId: tenant.id,
        saleId: sale.id,
        customerId: customerRecord?.id || null,
        method: p.method,
        amount: fromCents(amtCents),
        status: 'settled',
        paymentType: 'sale_payment',
        providerReference: p.providerReference?.trim() || null,
        createdBy: actorUser.id,
      })
      .returning();
    insertedPayments.push(pay);
  }

  if (openShift && cashTenderedCents > 0) {
    // Lock the shift only after stock rows have been updated. Returns and sale
    // edits use the same inventory-then-shift lock order, avoiding lock cycles.
    const [lockedShift] = await tx
      .select()
      .from(cashierShifts)
      .where(and(
        eq(cashierShifts.id, openShift.id),
        eq(cashierShifts.tenantId, tenant.id),
        eq(cashierShifts.status, 'open'),
      ))
      .for('update');

    if (!lockedShift) throw new Error('NO_OPEN_SHIFT');

    const netCashCents = Math.max(0, cashTenderedCents - changeGivenCents);
    const nextCashSales = toCents(lockedShift.cashSalesTotal) + netCashCents;
    const nextExpected = Math.max(
      0,
      toCents(lockedShift.openingFloat) +
        nextCashSales -
        toCents(lockedShift.cashRefundsTotal) -
        toCents(lockedShift.paidOutsTotal)
    );
    await tx
      .update(cashierShifts)
      .set({
        cashSalesTotal: fromCents(nextCashSales),
        expectedCash: fromCents(nextExpected),
      })
      .where(eq(cashierShifts.id, lockedShift.id));
  }

  await tx.insert(auditLogs).values({
    tenantId: tenant.id,
    branchId,
    actorUserId: actorUser.id,
    actorEmail: actorUser.email,
    action: 'SALE_COMPLETED',
    entityType: 'sale',
    entityId: sale.id,
    correlationId: correlationId || null,
    summary: {
      receiptNumber: sale.receiptNumber,
      grandTotal: sale.grandTotal,
      paidTotal: sale.paidTotal,
      balanceDue: sale.balanceDue,
      itemCount: insertedItems.length,
      ...(sourceQuotationId ? { sourceQuotationId, sourceQuoteNumber } : {}),
    },
  });

  return {
    ...sale,
    branch,
    customer: customerRecord,
    items: insertedItems,
    payments: insertedPayments,
  };
}
