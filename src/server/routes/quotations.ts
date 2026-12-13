import { Router } from 'express';
import { and, desc, eq, inArray } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import {
  auditLogs,
  branches,
  customers,
  products,
  productUnits,
  quotationItems,
  quotations,
  sales,
  unitsOfMeasure,
  users,
} from '../../db/schema.ts';
import { fromCents, fromMilli, isWholeMilli, multiplyQtyByFactor, multiplyQtyByMoney, toCents, toMilli } from '../decimal.ts';
import { AuthRequest, canAccessBranch, requireAuth, requirePermission, requireTenantContext, verifyBranchBelongsToTenant } from '../middleware.ts';
import { executeSaleInTransaction, getTenantInitials } from '../services/saleExecution.ts';

export const quotationsRouter = Router();

const VALID_MUTABLE_STATUSES = new Set(['draft', 'active', 'cancelled']);

async function prepareQuotationLines(
  tenant: NonNullable<AuthRequest['tenant']>,
  rawItems: Array<{
    productId: string;
    unitId: string;
    quantity: string | number;
    unitPrice?: string | number | null;
    discount?: string | number;
  }>,
  status: string,
  permissions: NonNullable<AuthRequest['permissions']>
) {
  if (!Array.isArray(rawItems) || rawItems.length === 0) {
    throw new Error('ITEMS_REQUIRED');
  }

  const taxRateNum = Number(tenant.taxRate || 0);
  let subtotalCents = 0;
  let lineDiscountsTotalCents = 0;
  let taxTotalCents = 0;

  const prepared: Array<{
    productId: string;
    unitId: string;
    productName: string;
    sku: string;
    unitName: string;
    unitCode: string;
    qtyMilli: number;
    unitPriceCents: number;
    discountCents: number;
    taxAmountCents: number;
    lineTotalCents: number;
  }> = [];

  for (const rawItem of rawItems) {
    const qtyMilli = toMilli(rawItem.quantity);
    if (qtyMilli <= 0) throw new Error('INVALID_QUANTITY');

    const [prod] = await db
      .select()
      .from(products)
      .where(and(eq(products.id, rawItem.productId), eq(products.tenantId, tenant.id)));
    if (!prod || prod.isArchived) throw new Error('PRODUCT_UNAVAILABLE');
    if (!prod.allowDecimalQuantity && !isWholeMilli(qtyMilli)) {
      throw new Error(`DECIMAL_QTY_DISALLOWED:${prod.name}`);
    }

    const [prodUnit] = await db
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
    const baseQtyMilli = multiplyQtyByFactor(qtyMilli, toMilli(prodUnit.baseFactor));
    if (!prod.allowDecimalQuantity && !isWholeMilli(baseQtyMilli)) {
      throw new Error(`DECIMAL_QTY_DISALLOWED:${prod.name}`);
    }

    const [uom] = await db
      .select()
      .from(unitsOfMeasure)
      .where(eq(unitsOfMeasure.id, prodUnit.unitId));

    const catalogUnitPriceCents = toCents(prodUnit.sellingPrice);
    const requestedPriceCents =
      rawItem.unitPrice !== undefined && rawItem.unitPrice !== null && rawItem.unitPrice !== ''
        ? Math.max(0, toCents(rawItem.unitPrice))
        : null;

    let unitPriceCents = catalogUnitPriceCents;
    if (requestedPriceCents !== null) {
      if (
        catalogUnitPriceCents <= 0 ||
        permissions.includes('pos:discount') ||
        permissions.includes('products:manage')
      ) {
        unitPriceCents = requestedPriceCents;
      } else if (requestedPriceCents !== catalogUnitPriceCents) {
        throw new Error('PRICE_OVERRIDE_FORBIDDEN');
      }
    }

    // Active quotes require unitPrice > 0; drafts may hold unpriced lines temporarily
    if (status === 'active' && unitPriceCents <= 0) {
      throw new Error(`MISSING_PRICE:${prod.name}`);
    }

    const grossLineCents = multiplyQtyByMoney(qtyMilli, unitPriceCents);
    const requestedDiscCents = Math.max(0, toCents(rawItem.discount));
    if (requestedDiscCents > 0 && !permissions.includes('pos:discount')) {
      throw new Error('DISCOUNT_FORBIDDEN');
    }
    const lineDiscountCents = Math.min(grossLineCents, requestedDiscCents);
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

    prepared.push({
      productId: prod.id,
      unitId: prodUnit.unitId,
      productName: prod.name,
      sku: prod.sku,
      unitName: uom?.name || 'Unit',
      unitCode: uom?.code || 'PCS',
      qtyMilli,
      unitPriceCents,
      discountCents: lineDiscountCents,
      taxAmountCents: lineTaxCents,
      lineTotalCents: finalLineTotalCents,
    });
  }

  return {
    prepared,
    subtotalCents,
    lineDiscountsTotalCents,
    taxTotalCents,
  };
}

async function enrichQuotations(tenantId: string, rows: Array<typeof quotations.$inferSelect>) {
  if (rows.length === 0) return [];
  const [branchRows, custRows, itemRows, saleRows, userRows] = await Promise.all([
    db.select().from(branches).where(eq(branches.tenantId, tenantId)),
    db.select().from(customers).where(eq(customers.tenantId, tenantId)),
    db.select().from(quotationItems).where(eq(quotationItems.tenantId, tenantId)),
    db
      .select({ id: sales.id, receiptNumber: sales.receiptNumber })
      .from(sales)
      .where(eq(sales.tenantId, tenantId)),
    db.select({ id: users.id, fullName: users.fullName, email: users.email }).from(users),
  ]);

  const bMap = new Map(branchRows.map((b) => [b.id, b]));
  const cMap = new Map(custRows.map((c) => [c.id, c]));
  const sMap = new Map(saleRows.map((s) => [s.id, s.receiptNumber]));
  const uMap = new Map(userRows.map((u) => [u.id, u.fullName || u.email]));

  return rows.map((q) => ({
    ...q,
    branch: bMap.get(q.branchId) || null,
    customer: q.customerId ? cMap.get(q.customerId) || null : null,
    convertedSaleReceiptNumber: q.convertedSaleId ? sMap.get(q.convertedSaleId) || null : null,
    createdByName: q.createdByUserId ? uMap.get(q.createdByUserId) || null : null,
    items: itemRows.filter((i) => i.quotationId === q.id),
  }));
}

// GET /api/v1/quotations - List quotations (supports ?status=draft|active|converted|cancelled&branchId=...)
quotationsRouter.get('/quotations', requireAuth, requireTenantContext, async (req: AuthRequest, res) => {
  try {
    const tenantId = req.tenant!.id;
    const status = typeof req.query.status === 'string' ? req.query.status.trim() : '';
    const branchId = typeof req.query.branchId === 'string' ? req.query.branchId.trim() : '';

    const conditions = [eq(quotations.tenantId, tenantId)];
    if (branchId && !canAccessBranch(req, branchId)) {
      return res.status(403).json({ error: 'You are not assigned to this branch.' });
    }
    if (status && status !== 'all') conditions.push(eq(quotations.status, status));
    if (branchId) conditions.push(eq(quotations.branchId, branchId));
    else if (!req.branchAccessAll) conditions.push(inArray(quotations.branchId, req.branchIds || []));

    const quoteRows = await db
      .select()
      .from(quotations)
      .where(and(...conditions))
      .orderBy(desc(quotations.createdAt))
      .limit(200);

    const enriched = await enrichQuotations(tenantId, quoteRows);
    res.json({ data: enriched });
  } catch (err) {
    console.error('Error listing quotations:', err);
    res.status(500).json({ error: 'Failed to load quotations.' });
  }
});

// GET /api/v1/quotations/:id - Single quotation
quotationsRouter.get('/quotations/:id', requireAuth, requireTenantContext, async (req: AuthRequest, res) => {
  try {
    const tenantId = req.tenant!.id;
    const [quote] = await db
      .select()
      .from(quotations)
      .where(and(eq(quotations.id, req.params.id), eq(quotations.tenantId, tenantId)));

    if (!quote) return res.status(404).json({ error: 'Quotation not found.' });
    if (!canAccessBranch(req, quote.branchId)) {
      return res.status(404).json({ error: 'Quotation not found.' });
    }

    const [enriched] = await enrichQuotations(tenantId, [quote]);
    res.json({ data: enriched });
  } catch (err) {
    console.error('Error loading quotation:', err);
    res.status(500).json({ error: 'Failed to load quotation.' });
  }
});

// POST /api/v1/quotations - Create Draft or Active Quotation (ZERO inventory reduction)
quotationsRouter.post(
  '/quotations',
  requireAuth,
  requireTenantContext,
  requirePermission('pos:sell'),
  async (req: AuthRequest, res) => {
    try {
      const tenant = req.tenant!;
      const {
        branchId,
        customerId = null,
        status = 'draft',
        validUntil = null,
        invoiceDiscount = '0.00',
        notes = null,
        items = [],
      } = req.body;

      if (!branchId) {
        return res.status(400).json({ error: 'Branch is required.' });
      }
      if (status !== 'draft' && status !== 'active') {
        return res.status(400).json({ error: 'Quotation must start as draft or active.' });
      }

      const branch = await verifyBranchBelongsToTenant(tenant.id, branchId);
      if (!branch) return res.status(404).json({ error: 'Branch not found.' });
      if (!canAccessBranch(req, branchId)) {
        return res.status(403).json({ error: 'You are not assigned to this branch.' });
      }

      if (customerId) {
        const [cust] = await db
          .select({ id: customers.id })
          .from(customers)
          .where(and(eq(customers.id, customerId), eq(customers.tenantId, tenant.id)));
        if (!cust) return res.status(404).json({ error: 'Customer not found.' });
      }

      const invoiceDiscCents = Math.max(0, toCents(invoiceDiscount));
      if (invoiceDiscCents > 0 && !req.permissions!.includes('pos:discount')) {
        return res.status(403).json({ error: 'Your role does not have permission to apply discounts.' });
      }

      const { prepared, subtotalCents, lineDiscountsTotalCents, taxTotalCents } =
        await prepareQuotationLines(tenant, items, status, req.permissions!);

      const linesSumCents = prepared.reduce((acc, l) => acc + l.lineTotalCents, 0);
      const grandTotalCents = Math.max(0, linesSumCents - invoiceDiscCents);
      const discountTotalCents = lineDiscountsTotalCents + invoiceDiscCents;

      const created = await db.transaction(async (tx) => {
        const prefix = `${getTenantInitials(tenant)}Q`;
        const existingQuotes = await tx
          .select({ quoteNumber: quotations.quoteNumber })
          .from(quotations)
          .where(eq(quotations.tenantId, tenant.id));

        const escapedPrefix = prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const seqRegex = new RegExp(`^${escapedPrefix}(\\d+)$`, 'i');
        let maxSeq = 0;
        for (const row of existingQuotes) {
          const m = row.quoteNumber.match(seqRegex);
          if (m) maxSeq = Math.max(maxSeq, Number(m[1]));
        }
        const nextSeq = Math.max(maxSeq, existingQuotes.length) + 1;
        const quoteNumber = `${prefix}${String(nextSeq).padStart(4, '0')}`;

        const [quote] = await tx
          .insert(quotations)
          .values({
            tenantId: tenant.id,
            branchId,
            customerId: customerId || null,
            createdByUserId: req.dbUser!.id,
            quoteNumber,
            status,
            validUntil: typeof validUntil === 'string' && validUntil.trim() ? validUntil.trim() : null,
            subtotal: fromCents(subtotalCents),
            discountTotal: fromCents(discountTotalCents),
            invoiceDiscount: fromCents(invoiceDiscCents),
            taxTotal: fromCents(taxTotalCents),
            grandTotal: fromCents(grandTotalCents),
            notes: typeof notes === 'string' && notes.trim() ? notes.trim() : null,
          })
          .returning();

        for (const line of prepared) {
          await tx.insert(quotationItems).values({
            tenantId: tenant.id,
            quotationId: quote.id,
            productId: line.productId,
            unitId: line.unitId,
            productName: line.productName,
            sku: line.sku,
            unitName: line.unitName,
            unitCode: line.unitCode,
            quantity: fromMilli(line.qtyMilli),
            unitPrice: fromCents(line.unitPriceCents),
            discount: fromCents(line.discountCents),
            taxAmount: fromCents(line.taxAmountCents),
            lineTotal: fromCents(line.lineTotalCents),
          });
        }

        await tx.insert(auditLogs).values({
          tenantId: tenant.id,
          branchId,
          actorUserId: req.dbUser!.id,
          actorEmail: req.dbUser!.email,
          action: status === 'draft' ? 'QUOTATION_DRAFT_CREATED' : 'QUOTATION_CREATED',
          entityType: 'quotation',
          entityId: quote.id,
          correlationId: req.correlationId || null,
          summary: {
            quoteNumber: quote.quoteNumber,
            status: quote.status,
            grandTotal: quote.grandTotal,
            itemCount: prepared.length,
            stockDeducted: false,
          },
        });

        return quote;
      });

      const [enriched] = await enrichQuotations(tenant.id, [created]);
      res.status(201).json({ data: enriched });
    } catch (err: unknown) {
      const msg = (err as Error)?.message || '';
      if (msg === 'ITEMS_REQUIRED') {
        return res.status(400).json({ error: 'Add at least one hardware item to the quotation.' });
      }
      if (msg.startsWith('MISSING_PRICE:')) {
        return res.status(422).json({
          error: `Enter a unit price for "${msg.split(':')[1]}" or save as a Draft quotation.`,
        });
      }
      if (msg === 'DISCOUNT_FORBIDDEN' || msg === 'PRICE_OVERRIDE_FORBIDDEN') {
        return res.status(403).json({ error: 'Your role does not have permission to modify prices or discounts.' });
      }
      if (msg.startsWith('DECIMAL_QTY_DISALLOWED:')) {
        return res.status(422).json({
          error: `"${msg.split(':')[1]}" does not allow decimal quantities. Enter a whole number.`,
        });
      }
      if (msg === 'PRODUCT_UNAVAILABLE' || msg === 'INVALID_UNIT' || msg === 'INVALID_QUANTITY') {
        return res.status(422).json({ error: 'Invalid product, unit, or quantity in quotation.' });
      }
      console.error('Error creating quotation:', err);
      res.status(500).json({ error: 'Failed to create quotation.' });
    }
  }
);

// PATCH /api/v1/quotations/:id - Edit Draft / Active Quotation (ZERO inventory reduction)
quotationsRouter.patch(
  '/quotations/:id',
  requireAuth,
  requireTenantContext,
  requirePermission('pos:sell'),
  async (req: AuthRequest, res) => {
    try {
      const tenant = req.tenant!;
      const [existing] = await db
        .select()
        .from(quotations)
        .where(and(eq(quotations.id, req.params.id), eq(quotations.tenantId, tenant.id)));

      if (!existing) return res.status(404).json({ error: 'Quotation not found.' });
      if (!canAccessBranch(req, existing.branchId)) {
        return res.status(404).json({ error: 'Quotation not found.' });
      }
      if (!canAccessBranch(req, existing.branchId)) {
        return res.status(404).json({ error: 'Quotation not found.' });
      }
      if (existing.status === 'converted') {
        return res.status(409).json({
          error: 'This quotation has already been finalized to a sale and cannot be modified.',
        });
      }

      const nextStatus =
        typeof req.body.status === 'string' && VALID_MUTABLE_STATUSES.has(req.body.status)
          ? req.body.status
          : existing.status;

      // Status-only transition (e.g. Cancel or Mark Active) when items are omitted
      if (!Array.isArray(req.body.items)) {
        if (nextStatus === 'active') {
          const existingItems = await db
            .select()
            .from(quotationItems)
            .where(eq(quotationItems.quotationId, existing.id));
          const unpriced = existingItems.find((i) => toCents(i.unitPrice) <= 0);
          if (unpriced) {
            return res.status(422).json({
              error: `Edit quotation to add a unit price for "${unpriced.productName}" before issuing.`,
            });
          }
        }

        const [updated] = await db
          .update(quotations)
          .set({
            status: nextStatus,
            notes: req.body.notes !== undefined ? (req.body.notes?.trim() || null) : existing.notes,
            validUntil:
              req.body.validUntil !== undefined
                ? req.body.validUntil?.trim() || null
                : existing.validUntil,
            updatedAt: new Date(),
          })
          .where(eq(quotations.id, existing.id))
          .returning();

        await db.insert(auditLogs).values({
          tenantId: tenant.id,
          branchId: existing.branchId,
          actorUserId: req.dbUser!.id,
          actorEmail: req.dbUser!.email,
          action: 'QUOTATION_UPDATED',
          entityType: 'quotation',
          entityId: existing.id,
          summary: { quoteNumber: existing.quoteNumber, status: updated.status },
        });

        const [enriched] = await enrichQuotations(tenant.id, [updated]);
        return res.json({ data: enriched });
      }

      const customerId = req.body.customerId !== undefined ? req.body.customerId || null : existing.customerId;
      if (customerId) {
        const [cust] = await db
          .select({ id: customers.id })
          .from(customers)
          .where(and(eq(customers.id, customerId), eq(customers.tenantId, tenant.id)));
        if (!cust) return res.status(404).json({ error: 'Customer not found.' });
      }

      const invoiceDiscCents = Math.max(
        0,
        toCents(req.body.invoiceDiscount !== undefined ? req.body.invoiceDiscount : existing.invoiceDiscount)
      );
      if (invoiceDiscCents > 0 && !req.permissions!.includes('pos:discount')) {
        return res.status(403).json({ error: 'Your role does not have permission to apply discounts.' });
      }

      const { prepared, subtotalCents, lineDiscountsTotalCents, taxTotalCents } =
        await prepareQuotationLines(tenant, req.body.items, nextStatus, req.permissions!);

      const linesSumCents = prepared.reduce((acc, l) => acc + l.lineTotalCents, 0);
      const grandTotalCents = Math.max(0, linesSumCents - invoiceDiscCents);
      const discountTotalCents = lineDiscountsTotalCents + invoiceDiscCents;

      const updated = await db.transaction(async (tx) => {
        const [q] = await tx
          .update(quotations)
          .set({
            customerId,
            status: nextStatus,
            validUntil:
              req.body.validUntil !== undefined
                ? req.body.validUntil?.trim() || null
                : existing.validUntil,
            subtotal: fromCents(subtotalCents),
            discountTotal: fromCents(discountTotalCents),
            invoiceDiscount: fromCents(invoiceDiscCents),
            taxTotal: fromCents(taxTotalCents),
            grandTotal: fromCents(grandTotalCents),
            notes: req.body.notes !== undefined ? (req.body.notes?.trim() || null) : existing.notes,
            updatedAt: new Date(),
          })
          .where(eq(quotations.id, existing.id))
          .returning();

        await tx.delete(quotationItems).where(eq(quotationItems.quotationId, existing.id));

        for (const line of prepared) {
          await tx.insert(quotationItems).values({
            tenantId: tenant.id,
            quotationId: existing.id,
            productId: line.productId,
            unitId: line.unitId,
            productName: line.productName,
            sku: line.sku,
            unitName: line.unitName,
            unitCode: line.unitCode,
            quantity: fromMilli(line.qtyMilli),
            unitPrice: fromCents(line.unitPriceCents),
            discount: fromCents(line.discountCents),
            taxAmount: fromCents(line.taxAmountCents),
            lineTotal: fromCents(line.lineTotalCents),
          });
        }

        await tx.insert(auditLogs).values({
          tenantId: tenant.id,
          branchId: existing.branchId,
          actorUserId: req.dbUser!.id,
          actorEmail: req.dbUser!.email,
          action: 'QUOTATION_UPDATED',
          entityType: 'quotation',
          entityId: existing.id,
          correlationId: req.correlationId || null,
          summary: {
            quoteNumber: q.quoteNumber,
            status: q.status,
            grandTotal: q.grandTotal,
            itemCount: prepared.length,
            stockDeducted: false,
          },
        });

        return q;
      });

      const [enriched] = await enrichQuotations(tenant.id, [updated]);
      res.json({ data: enriched });
    } catch (err: unknown) {
      const msg = (err as Error)?.message || '';
      if (msg === 'ITEMS_REQUIRED') {
        return res.status(400).json({ error: 'Quotation must have at least one item.' });
      }
      if (msg.startsWith('MISSING_PRICE:')) {
        return res.status(422).json({
          error: `Enter a unit price for "${msg.split(':')[1]}" before setting status to Active.`,
        });
      }
      if (msg === 'DISCOUNT_FORBIDDEN' || msg === 'PRICE_OVERRIDE_FORBIDDEN') {
        return res.status(403).json({ error: 'Your role does not have permission to modify prices or discounts.' });
      }
      if (msg.startsWith('DECIMAL_QTY_DISALLOWED:')) {
        return res.status(422).json({
          error: `"${msg.split(':')[1]}" does not allow decimal quantities. Enter a whole number.`,
        });
      }
      if (msg === 'PRODUCT_UNAVAILABLE' || msg === 'INVALID_UNIT' || msg === 'INVALID_QUANTITY') {
        return res.status(422).json({ error: 'Invalid product, unit, or quantity in quotation.' });
      }
      console.error('Error updating quotation:', err);
      res.status(500).json({ error: 'Failed to update quotation.' });
    }
  }
);

// DELETE /api/v1/quotations/:id - Delete a non-finalized quotation
quotationsRouter.delete(
  '/quotations/:id',
  requireAuth,
  requireTenantContext,
  requirePermission('pos:sell'),
  async (req: AuthRequest, res) => {
    try {
      const tenant = req.tenant!;
      const [existing] = await db
        .select()
        .from(quotations)
        .where(and(eq(quotations.id, req.params.id), eq(quotations.tenantId, tenant.id)));

      if (!existing) return res.status(404).json({ error: 'Quotation not found.' });
      if (existing.status === 'converted') {
        return res.status(409).json({
          error: 'Cannot delete a quotation that was already finalized to a sale.',
        });
      }

      await db.transaction(async (tx) => {
        await tx.delete(quotations).where(eq(quotations.id, existing.id));
        await tx.insert(auditLogs).values({
          tenantId: tenant.id,
          branchId: existing.branchId,
          actorUserId: req.dbUser!.id,
          actorEmail: req.dbUser!.email,
          action: 'QUOTATION_DELETED',
          entityType: 'quotation',
          entityId: existing.id,
          summary: { quoteNumber: existing.quoteNumber, previousStatus: existing.status },
        });
      });

      res.json({ data: { deleted: true, id: existing.id } });
    } catch (err) {
      console.error('Error deleting quotation:', err);
      res.status(500).json({ error: 'Failed to delete quotation.' });
    }
  }
);

// POST /api/v1/quotations/:id/finalize - Finalize Quotation to Sale (DEDUCTS INVENTORY NOW)
quotationsRouter.post(
  '/quotations/:id/finalize',
  requireAuth,
  requireTenantContext,
  requirePermission('pos:sell'),
  async (req: AuthRequest, res) => {
    try {
      const tenant = req.tenant!;
      const { payments: paymentInputs, customerId, branchId: overrideBranchId, notes } = req.body;
      const idempotencyKey =
        (req.headers['idempotency-key'] as string)?.trim() || req.body.idempotencyKey?.trim() || null;

      if (!Array.isArray(paymentInputs) || paymentInputs.length === 0) {
        return res.status(400).json({ error: 'At least one payment entry is required to finalize.' });
      }

      const hasCreditPayment = paymentInputs.some((p: { method: string }) => p.method === 'credit');
      if (hasCreditPayment && !req.permissions!.includes('customers:credit')) {
        return res.status(403).json({ error: 'Your role does not have permission to authorize credit sales.' });
      }

      const result = await db.transaction(async (tx) => {
        const [quote] = await tx
          .select()
          .from(quotations)
          .where(and(eq(quotations.id, req.params.id), eq(quotations.tenantId, tenant.id)));

        if (!quote) throw new Error('QUOTATION_NOT_FOUND');
        if (quote.status === 'converted') throw new Error('ALREADY_CONVERTED');
        if (quote.status === 'cancelled') throw new Error('QUOTATION_CANCELLED');

        const targetBranchId = overrideBranchId || quote.branchId;
        if (!canAccessBranch(req, quote.branchId) || !canAccessBranch(req, targetBranchId)) {
          throw new Error('BRANCH_ACCESS_DENIED');
        }
        const branch = await verifyBranchBelongsToTenant(tenant.id, targetBranchId);
        if (!branch) throw new Error('BRANCH_NOT_FOUND');

        const quoteItems = await tx
          .select()
          .from(quotationItems)
          .where(eq(quotationItems.quotationId, quote.id));

        if (quoteItems.length === 0) throw new Error('ITEMS_REQUIRED');

        const unpriced = quoteItems.find((i) => toCents(i.unitPrice) <= 0);
        if (unpriced) throw new Error(`MISSING_PRICE:${unpriced.productName}`);

        const completedSale = await executeSaleInTransaction(tx, {
          tenant,
          branch,
          actorUser: req.dbUser!,
          permissions: req.permissions!,
          correlationId: req.correlationId,
          customerId: customerId !== undefined ? customerId || null : quote.customerId,
          items: quoteItems.map((qi) => ({
            productId: qi.productId,
            unitId: qi.unitId,
            quantity: qi.quantity,
            unitPrice: qi.unitPrice,
            discount: qi.discount,
            allowQuotedPrice: true,
          })),
          payments: paymentInputs,
          invoiceDiscount: quote.invoiceDiscount,
          notes:
            notes !== undefined
              ? notes?.trim() || null
              : quote.notes
                ? `${quote.notes} (From Quote ${quote.quoteNumber})`
                : `Finalized from Quote ${quote.quoteNumber}`,
          idempotencyKey,
          sourceQuoteNumber: quote.quoteNumber,
          sourceQuotationId: quote.id,
        });

        const [updatedQuote] = await tx
          .update(quotations)
          .set({
            status: 'converted',
            convertedSaleId: completedSale.id,
            convertedAt: new Date(),
            updatedAt: new Date(),
          })
          .where(eq(quotations.id, quote.id))
          .returning();

        await tx.insert(auditLogs).values({
          tenantId: tenant.id,
          branchId: targetBranchId,
          actorUserId: req.dbUser!.id,
          actorEmail: req.dbUser!.email,
          action: 'QUOTATION_FINALIZED_TO_SALE',
          entityType: 'quotation',
          entityId: quote.id,
          correlationId: req.correlationId || null,
          summary: {
            quoteNumber: quote.quoteNumber,
            saleId: completedSale.id,
            receiptNumber: completedSale.receiptNumber,
            grandTotal: completedSale.grandTotal,
          },
        });

        return { updatedQuote, completedSale };
      });

      const [enrichedQuote] = await enrichQuotations(tenant.id, [result.updatedQuote]);
      res.status(201).json({
        data: {
          quotation: enrichedQuote,
          sale: result.completedSale,
        },
      });
    } catch (err: unknown) {
      const msg = (err as Error)?.message || '';
      if (msg === 'QUOTATION_NOT_FOUND') {
        return res.status(404).json({ error: 'Quotation not found.' });
      }
      if (msg === 'ALREADY_CONVERTED') {
        return res.status(409).json({ error: 'This quotation has already been finalized to a sale.' });
      }
      if (msg === 'QUOTATION_CANCELLED') {
        return res.status(409).json({ error: 'Cancelled quotations cannot be finalized. Re-activate or duplicate first.' });
      }
      if (msg === 'BRANCH_ACCESS_DENIED') {
        return res.status(403).json({ error: 'You are not assigned to the selected branch.' });
      }
      if (msg === 'BRANCH_NOT_FOUND') {
        return res.status(404).json({ error: 'Branch not found.' });
      }
      if (msg === 'NO_OPEN_SHIFT') {
        return res.status(409).json({ error: 'Please open your cash register before finalizing to a sale.' });
      }
      if (msg.startsWith('INSUFFICIENT_STOCK:')) {
        return res.status(409).json({
          error: `Insufficient stock for ${msg.split(':')[1]}. Restock before finalizing this quotation.`,
        });
      }
      if (msg === 'UNDERPAID') {
        return res.status(422).json({ error: 'Payment total is less than the quotation grand total.' });
      }
      if (msg === 'CREDIT_NOT_ALLOWED') {
        return res.status(422).json({ error: 'Select a customer with credit enabled to post a credit sale.' });
      }
      if (msg === 'CREDIT_LIMIT_EXCEEDED') {
        return res.status(422).json({ error: 'Sale exceeds the customer’s authorized credit limit.' });
      }
      if (msg.startsWith('MISSING_PRICE:')) {
        return res.status(422).json({
          error: `Add a selling price for "${msg.split(':')[1]}" before finalizing this quotation.`,
        });
      }
      if (msg.startsWith('DECIMAL_QTY_DISALLOWED:')) {
        return res.status(422).json({
          error: `"${msg.split(':')[1]}" does not allow decimal quantities. Enter a whole number.`,
        });
      }
      if (msg === 'PRODUCT_UNAVAILABLE' || msg === 'INVALID_UNIT' || msg === 'INVALID_QUANTITY') {
        return res.status(422).json({ error: 'One or more quoted products or units are no longer available.' });
      }
      console.error('Error finalizing quotation:', err);
      res.status(500).json({ error: 'Failed to finalize quotation to sale.' });
    }
  }
);
