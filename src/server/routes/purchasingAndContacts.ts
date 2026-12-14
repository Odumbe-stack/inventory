import { Router } from 'express';
import { and, desc, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import {
  auditLogs,
  branches,
  cashierShifts,
  customers,
  expenses,
  goodsReceiptItems,
  goodsReceipts,
  inventoryBalances,
  payments,
  products,
  productUnits,
  purchaseOrderItems,
  purchaseOrders,
  sales,
  stockMovements,
  supplierPayments,
  suppliers,
  unitsOfMeasure,
} from '../../db/schema.ts';
import { fromCents, fromMilli, isWholeMilli, multiplyQtyByFactor, multiplyQtyByMoney, toCents, toMilli } from '../decimal.ts';
import { calculateOutstandingCreditCents, isMatchingCreditRepayment } from '../services/customerCreditRepayment.ts';
import { AuthRequest, canAccessBranch, requireAuth, requirePermission, requireTenantContext, verifyBranchBelongsToTenant } from '../middleware.ts';

export const purchasingAndContactsRouter = Router();

// --- SUPPLIERS ---
purchasingAndContactsRouter.get('/suppliers', requireAuth, requireTenantContext, requirePermission('purchasing:receive'), async (req: AuthRequest, res) => {
  try {
    const tenantId = req.tenant!.id;
    const rows = await db
      .select()
      .from(suppliers)
      .where(eq(suppliers.tenantId, tenantId))
      .orderBy(suppliers.name);

    const pos = await db.select().from(purchaseOrders).where(and(
      eq(purchaseOrders.tenantId, tenantId),
      ...(req.branchAccessAll ? [] : [inArray(purchaseOrders.branchId, req.branchIds || [])])
    ));
    const visiblePoIds = pos.map((po) => po.id);
    const spays = req.branchAccessAll
      ? await db.select().from(supplierPayments).where(eq(supplierPayments.tenantId, tenantId))
      : visiblePoIds.length
        ? await db.select().from(supplierPayments).where(and(
            eq(supplierPayments.tenantId, tenantId),
            inArray(supplierPayments.purchaseOrderId, visiblePoIds)
          ))
        : [];

    const enriched = rows.map((sup) => {
      const supPOs = pos.filter((p) => p.supplierId === sup.id);
      const totalReceivedCents = supPOs.reduce((acc, p) => acc + toCents(p.receivedAmount), 0);
      const totalPaidCents = spays
        .filter((sp) => sp.supplierId === sup.id)
        .reduce((acc, sp) => acc + toCents(sp.amount), 0);
      const initialPaidFromSeed = supPOs.reduce((acc, p) => acc + toCents(p.paidAmount), 0);
      const effectivePaid = Math.max(totalPaidCents, initialPaidFromSeed);
      return {
        ...sup,
        totalOrdered: fromCents(supPOs.reduce((acc, p) => acc + toCents(p.totalAmount), 0)),
        totalReceivedValue: fromCents(totalReceivedCents),
        totalPaid: fromCents(effectivePaid),
        outstandingBalance: fromCents(Math.max(0, totalReceivedCents - effectivePaid)),
      };
    });

    res.json({ data: enriched });
  } catch (err) {
    console.error('Error listing suppliers:', err);
    res.status(500).json({ error: 'Failed to load suppliers.' });
  }
});

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const cleanOptionalStr = (val: unknown): string | null =>
  typeof val === 'string' && val.trim() ? val.trim() : null;

purchasingAndContactsRouter.post(
  '/suppliers',
  requireAuth,
  requireTenantContext,
  requirePermission('purchasing:manage'),
  async (req: AuthRequest, res) => {
    try {
      const { name, contactPerson, phone, email, taxPin, paymentTerms, address, notes } = req.body;
      const cleanName = typeof name === 'string' ? name.trim() : '';
      if (!cleanName) return res.status(400).json({ error: 'Supplier name is required.' });

      const cleanTaxPin = cleanOptionalStr(taxPin)?.toUpperCase() || null;

      const [created] = await db
        .insert(suppliers)
        .values({
          tenantId: req.tenant!.id,
          name: cleanName,
          contactPerson: cleanOptionalStr(contactPerson),
          phone: cleanOptionalStr(phone),
          email: cleanOptionalStr(email),
          taxPin: cleanTaxPin,
          paymentTerms: cleanOptionalStr(paymentTerms) || 'Net 30',
          address: cleanOptionalStr(address),
          notes: cleanOptionalStr(notes),
        })
        .returning();

      await db.insert(auditLogs).values({
        tenantId: req.tenant!.id,
        actorUserId: req.dbUser!.id,
        actorEmail: req.dbUser!.email,
        action: 'SUPPLIER_CREATED',
        entityType: 'supplier',
        entityId: created.id,
        summary: { name: created.name, taxPin: created.taxPin },
      });

      res.status(201).json({ data: created });
    } catch (err) {
      console.error('Error creating supplier:', err);
      res.status(500).json({ error: 'Failed to create supplier.' });
    }
  }
);

purchasingAndContactsRouter.patch(
  '/suppliers/:id',
  requireAuth,
  requireTenantContext,
  requirePermission('purchasing:manage'),
  async (req: AuthRequest, res) => {
    try {
      const tenantId = req.tenant!.id;
      const supplierId = req.params.id;
      if (!UUID_REGEX.test(supplierId)) {
        return res.status(400).json({ error: 'Invalid supplier ID.' });
      }

      const [existing] = await db
        .select()
        .from(suppliers)
        .where(and(eq(suppliers.id, supplierId), eq(suppliers.tenantId, tenantId)));
      if (!existing) {
        return res.status(404).json({ error: 'Supplier not found.' });
      }

      const { name, contactPerson, phone, email, taxPin, paymentTerms, address, notes } = req.body;
      const cleanName = typeof name === 'string' ? name.trim() : existing.name;
      if (!cleanName) return res.status(400).json({ error: 'Supplier name is required.' });

      const cleanTaxPin =
        taxPin !== undefined ? cleanOptionalStr(taxPin)?.toUpperCase() || null : existing.taxPin;

      const [updated] = await db
        .update(suppliers)
        .set({
          name: cleanName,
          contactPerson:
            contactPerson !== undefined ? cleanOptionalStr(contactPerson) : existing.contactPerson,
          phone: phone !== undefined ? cleanOptionalStr(phone) : existing.phone,
          email: email !== undefined ? cleanOptionalStr(email) : existing.email,
          taxPin: cleanTaxPin,
          paymentTerms:
            paymentTerms !== undefined
              ? cleanOptionalStr(paymentTerms) || 'Net 30'
              : existing.paymentTerms,
          address: address !== undefined ? cleanOptionalStr(address) : existing.address,
          notes: notes !== undefined ? cleanOptionalStr(notes) : existing.notes,
        })
        .where(and(eq(suppliers.id, supplierId), eq(suppliers.tenantId, tenantId)))
        .returning();

      await db.insert(auditLogs).values({
        tenantId,
        actorUserId: req.dbUser!.id,
        actorEmail: req.dbUser!.email,
        action: 'SUPPLIER_UPDATED',
        entityType: 'supplier',
        entityId: updated.id,
        summary: { name: updated.name, taxPin: updated.taxPin },
      });

      res.json({ data: updated });
    } catch (err) {
      console.error('Error updating supplier:', err);
      res.status(500).json({ error: 'Failed to update supplier.' });
    }
  }
);

// --- PURCHASE ORDERS & GOODS RECEIVING ---
purchasingAndContactsRouter.get('/purchase-orders', requireAuth, requireTenantContext, requirePermission('purchasing:receive'), async (req: AuthRequest, res) => {
  try {
    const tenantId = req.tenant!.id;
    const poRows = await db
      .select()
      .from(purchaseOrders)
      .where(and(
        eq(purchaseOrders.tenantId, tenantId),
        ...(req.branchAccessAll ? [] : [inArray(purchaseOrders.branchId, req.branchIds || [])])
      ))
      .orderBy(desc(purchaseOrders.createdAt));

    const poItems = await db.select().from(purchaseOrderItems).where(eq(purchaseOrderItems.tenantId, tenantId));
    const receipts = await db.select().from(goodsReceipts).where(eq(goodsReceipts.tenantId, tenantId));
    const supRows = await db.select().from(suppliers).where(eq(suppliers.tenantId, tenantId));
    const brRows = await db.select().from(branches).where(eq(branches.tenantId, tenantId));
    const prodRows = await db.select().from(products).where(eq(products.tenantId, tenantId));
    const uomRows = await db.select().from(unitsOfMeasure).where(eq(unitsOfMeasure.tenantId, tenantId));

    const supMap = new Map(supRows.map((s) => [s.id, s]));
    const brMap = new Map(brRows.map((b) => [b.id, b]));
    const pMap = new Map(prodRows.map((p) => [p.id, p]));
    const uMap = new Map(uomRows.map((u) => [u.id, u]));

    const enriched = poRows.map((po) => ({
      ...po,
      supplier: supMap.get(po.supplierId) || null,
      branch: brMap.get(po.branchId) || null,
      items: poItems
        .filter((i) => i.purchaseOrderId === po.id)
        .map((i) => ({
          ...i,
          product: pMap.get(i.productId) || null,
          unit: uMap.get(i.unitId) || null,
        })),
      receipts: receipts.filter((r) => r.purchaseOrderId === po.id),
    }));

    res.json({ data: enriched });
  } catch (err) {
    console.error('Error listing POs:', err);
    res.status(500).json({ error: 'Failed to load purchase orders.' });
  }
});

purchasingAndContactsRouter.post(
  '/purchase-orders',
  requireAuth,
  requireTenantContext,
  requirePermission('purchasing:manage'),
  async (req: AuthRequest, res) => {
    try {
      const tenantId = req.tenant!.id;
      const { branchId, supplierId, invoiceNumber, notes, items } = req.body;

      if (!branchId || !supplierId || !Array.isArray(items) || items.length === 0) {
        return res.status(400).json({ error: 'Branch, supplier, and at least one order item are required.' });
      }

      const branch = await verifyBranchBelongsToTenant(tenantId, branchId);
      if (!branch) return res.status(404).json({ error: 'Branch not found.' });
      if (!canAccessBranch(req, branchId)) {
        return res.status(403).json({ error: 'You are not assigned to this branch.' });
      }

      const [sup] = await db
        .select()
        .from(suppliers)
        .where(and(eq(suppliers.id, supplierId), eq(suppliers.tenantId, tenantId)));
      if (!sup) return res.status(404).json({ error: 'Supplier not found.' });

      const created = await db.transaction(async (tx) => {
        await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('purchasing'), hashtext(${tenantId}))`);
        let totalAmountCents = 0;
        const prepared = [];

        for (const item of items) {
          const qtyMilli = toMilli(item.orderedQty);
          const unitCostCents = toCents(item.unitCost);
          if (qtyMilli <= 0 || unitCostCents < 0) {
            throw new Error('INVALID_PO_LINE');
          }

          const [prod] = await tx
            .select()
            .from(products)
            .where(and(eq(products.id, item.productId), eq(products.tenantId, tenantId)));
          if (!prod) throw new Error('PRODUCT_NOT_FOUND');

          const [prodUnit] = await tx
            .select()
            .from(productUnits)
            .where(
              and(
                eq(productUnits.tenantId, tenantId),
                eq(productUnits.productId, prod.id),
                eq(productUnits.unitId, item.unitId)
              )
            );
          const factorMilli = prodUnit ? toMilli(prodUnit.baseFactor) : 1000;
          const baseQtyMilli = multiplyQtyByFactor(qtyMilli, factorMilli);
          if (!prod.allowDecimalQuantity && (!isWholeMilli(qtyMilli) || !isWholeMilli(baseQtyMilli))) {
            throw new Error(`DECIMAL_QTY_DISALLOWED:${prod.name}`);
          }

          const lineTotalCents = multiplyQtyByMoney(qtyMilli, unitCostCents);
          totalAmountCents += lineTotalCents;
          prepared.push({
            productId: item.productId,
            unitId: item.unitId,
            orderedQty: fromMilli(qtyMilli),
            unitCost: fromCents(unitCostCents),
            lineTotal: fromCents(lineTotalCents),
          });
        }

        const countRes = await tx
          .select({ count: sql<number>`COUNT(*)` })
          .from(purchaseOrders)
          .where(eq(purchaseOrders.tenantId, tenantId));
        const seq = Number(countRes[0]?.count || 0) + 1;
        const poNumber = `PO-2026-${String(seq).padStart(4, '0')}`;

        const [po] = await tx
          .insert(purchaseOrders)
          .values({
            tenantId,
            branchId,
            supplierId,
            poNumber,
            status: 'open',
            totalAmount: fromCents(totalAmountCents),
            invoiceNumber: invoiceNumber?.trim() || null,
            notes: notes?.trim() || null,
            createdBy: req.dbUser!.id,
          })
          .returning();

        for (const line of prepared) {
          await tx.insert(purchaseOrderItems).values({
            tenantId,
            purchaseOrderId: po.id,
            ...line,
          });
        }

        await tx.insert(auditLogs).values({
          tenantId,
          branchId,
          actorUserId: req.dbUser!.id,
          actorEmail: req.dbUser!.email,
          action: 'PURCHASE_ORDER_CREATED',
          entityType: 'purchase_order',
          entityId: po.id,
          summary: { poNumber, supplier: sup.name, totalAmount: po.totalAmount },
        });

        return po;
      });

      res.status(201).json({ data: created });
    } catch (err: unknown) {
      const msg = (err as Error)?.message || '';
      if (msg === 'PRODUCT_NOT_FOUND') {
        return res.status(404).json({ error: 'Selected product was not found.' });
      }
      if (msg.startsWith('DECIMAL_QTY_DISALLOWED:')) {
        return res.status(422).json({
          error: `"${msg.split(':')[1]}" does not allow decimal quantities. Enter a whole number.`,
        });
      }
      if (msg === 'INVALID_PO_LINE') {
        return res.status(422).json({ error: 'Ordered quantity must be positive and unit cost non-negative.' });
      }
      console.error('Error creating PO:', err);
      res.status(500).json({ error: 'Failed to create purchase order.' });
    }
  }
);

// POST /api/v1/purchase-orders/:id/receipts - Record Goods Receipt (supports partial receipts & unit conversions)
purchasingAndContactsRouter.post(
  '/purchase-orders/:id/receipts',
  requireAuth,
  requireTenantContext,
  requirePermission('purchasing:receive'),
  async (req: AuthRequest, res) => {
    try {
      const tenantId = req.tenant!.id;
      const poId = req.params.id;
      const { notes, invoiceNumber, items } = req.body;

      if (!Array.isArray(items) || items.length === 0) {
        return res.status(400).json({ error: 'At least one received item line is required.' });
      }

      const result = await db.transaction(async (tx) => {
        const [po] = await tx
          .select()
          .from(purchaseOrders)
          .where(and(eq(purchaseOrders.id, poId), eq(purchaseOrders.tenantId, tenantId)))
          .for('update');
        await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('purchasing'), hashtext(${tenantId}))`);
        if (!po || !canAccessBranch(req, po.branchId)) throw new Error('PO_NOT_FOUND');
        if (po.status === 'received' || po.status === 'cancelled') {
          throw new Error('PO_CLOSED');
        }

        const poItems = await tx
          .select()
          .from(purchaseOrderItems)
          .where(eq(purchaseOrderItems.purchaseOrderId, po.id));
        const poItemMap = new Map(poItems.map((i) => [i.id, i]));
        const tenantProds = await tx
          .select({
            id: products.id,
            name: products.name,
            allowDecimalQuantity: products.allowDecimalQuantity,
          })
          .from(products)
          .where(eq(products.tenantId, tenantId));
        const prodMap = new Map(tenantProds.map((p) => [p.id, p]));

        const countRes = await tx
          .select({ count: sql<number>`COUNT(*)` })
          .from(goodsReceipts)
          .where(eq(goodsReceipts.tenantId, tenantId));
        const seq = Number(countRes[0]?.count || 0) + 1;
        const receiptNo = `GRN-2026-${String(seq).padStart(4, '0')}`;

        const [grn] = await tx
          .insert(goodsReceipts)
          .values({
            tenantId,
            branchId: po.branchId,
            purchaseOrderId: po.id,
            receiptNo,
            notes: notes?.trim() || null,
            receivedBy: req.dbUser!.id,
          })
          .returning();

        let addedValueCents = 0;

        for (const line of items) {
          const poItem = poItemMap.get(line.poItemId);
          if (!poItem) throw new Error('PO_ITEM_NOT_FOUND');

          const acceptedMilli = Math.max(0, toMilli(line.acceptedQty));
          const rejectedMilli = Math.max(0, toMilli(line.rejectedQty || 0));
          const remainingMilli = toMilli(poItem.orderedQty) - toMilli(poItem.receivedQty);

          if (acceptedMilli === 0 && rejectedMilli === 0) continue;
          if (acceptedMilli > remainingMilli) {
            throw new Error('RECEIPT_EXCEEDS_ORDERED');
          }

          // Lookup product_unit factor (e.g. 1 roll = 100 metres -> T-009!)
          const [prodUnit] = await tx
            .select()
            .from(productUnits)
            .where(
              and(
                eq(productUnits.tenantId, tenantId),
                eq(productUnits.productId, poItem.productId),
                eq(productUnits.unitId, poItem.unitId)
              )
            );
          const factorMilli = prodUnit ? toMilli(prodUnit.baseFactor) : 1000;
          const baseQtyAddedMilli = multiplyQtyByFactor(acceptedMilli, factorMilli);
          const prod = prodMap.get(poItem.productId);
          if (
            prod &&
            !prod.allowDecimalQuantity &&
            (!isWholeMilli(acceptedMilli) || !isWholeMilli(rejectedMilli) || !isWholeMilli(baseQtyAddedMilli))
          ) {
            throw new Error(`DECIMAL_QTY_DISALLOWED:${prod.name}`);
          }

          await tx.insert(goodsReceiptItems).values({
            tenantId,
            goodsReceiptId: grn.id,
            poItemId: poItem.id,
            productId: poItem.productId,
            unitId: poItem.unitId,
            acceptedQty: fromMilli(acceptedMilli),
            rejectedQty: fromMilli(rejectedMilli),
            baseQtyAdded: fromMilli(baseQtyAddedMilli),
          });

          // Only accepted quantities increase sellable stock
          if (baseQtyAddedMilli > 0) {
            await tx
              .insert(inventoryBalances)
              .values({ tenantId, branchId: po.branchId, productId: poItem.productId, quantity: '0.00' })
              .onConflictDoNothing({
                target: [inventoryBalances.tenantId, inventoryBalances.branchId, inventoryBalances.productId],
              });

            const [updatedBalance] = await tx
              .update(inventoryBalances)
              .set({
                quantity: sql`${inventoryBalances.quantity} + ${fromMilli(baseQtyAddedMilli)}`,
                updatedAt: new Date(),
              })
              .where(and(
                eq(inventoryBalances.tenantId, tenantId),
                eq(inventoryBalances.branchId, po.branchId),
                eq(inventoryBalances.productId, poItem.productId),
              ))
              .returning({ quantity: inventoryBalances.quantity });

            if (!updatedBalance) throw new Error('INVENTORY_BALANCE_NOT_FOUND');
            const newQtyMilli = toMilli(updatedBalance.quantity);

            await tx.insert(stockMovements).values({
              tenantId,
              branchId: po.branchId,
              productId: poItem.productId,
              quantityDelta: fromMilli(baseQtyAddedMilli),
              balanceAfter: fromMilli(newQtyMilli),
              movementType: 'purchase_receipt',
              sourceType: 'goods_receipt',
              sourceId: grn.id,
              reason: `Goods Receipt ${receiptNo} for ${po.poNumber}`,
              actorUserId: req.dbUser!.id,
            });

            // Update purchase_order_item receivedQty
            const nextReceivedMilli = toMilli(poItem.receivedQty) + acceptedMilli;
            await tx
              .update(purchaseOrderItems)
              .set({ receivedQty: fromMilli(nextReceivedMilli) })
              .where(eq(purchaseOrderItems.id, poItem.id));

            addedValueCents += multiplyQtyByMoney(acceptedMilli, toCents(poItem.unitCost));
          }
        }

        // Recompute PO status
        const updatedItems = await tx
          .select()
          .from(purchaseOrderItems)
          .where(eq(purchaseOrderItems.purchaseOrderId, po.id));

        const allReceived = updatedItems.every(
          (i) => toMilli(i.receivedQty) >= toMilli(i.orderedQty)
        );
        const anyReceived = updatedItems.some((i) => toMilli(i.receivedQty) > 0);
        const nextStatus = allReceived ? 'received' : anyReceived ? 'partial' : 'open';

        await tx
          .update(purchaseOrders)
          .set({
            status: nextStatus,
            receivedAmount: fromCents(toCents(po.receivedAmount) + addedValueCents),
            invoiceNumber: invoiceNumber?.trim() || po.invoiceNumber,
          })
          .where(eq(purchaseOrders.id, po.id));

        await tx.insert(auditLogs).values({
          tenantId,
          branchId: po.branchId,
          actorUserId: req.dbUser!.id,
          actorEmail: req.dbUser!.email,
          action: 'GOODS_RECEIPT_POSTED',
          entityType: 'goods_receipt',
          entityId: grn.id,
          summary: {
            receiptNo,
            poNumber: po.poNumber,
            newPoStatus: nextStatus,
            receivedValueAdded: fromCents(addedValueCents),
          },
        });

        return grn;
      });

      res.status(201).json({ data: result });
    } catch (err: unknown) {
      const msg = (err as Error)?.message;
      if (msg === 'PO_NOT_FOUND' || msg === 'PO_ITEM_NOT_FOUND') {
        return res.status(404).json({ error: 'Purchase order or line item not found.' });
      }
      if (msg === 'PO_CLOSED') {
        return res.status(409).json({ error: 'Purchase order is already fully received or cancelled.' });
      }
      if (msg === 'RECEIPT_EXCEEDS_ORDERED') {
        return res.status(422).json({ error: 'Accepted quantity cannot exceed remaining ordered quantity.' });
      }
      if (msg?.startsWith('DECIMAL_QTY_DISALLOWED:')) {
        return res.status(422).json({
          error: `"${msg.split(':')[1]}" does not allow decimal quantities. Received quantities must be whole numbers.`,
        });
      }
      console.error('Error recording goods receipt:', err);
      res.status(500).json({ error: 'Failed to record goods receipt.' });
    }
  }
);

// POST /api/v1/purchases - Direct Purchase (record items bought without a prior PO and immediately add to stock)
purchasingAndContactsRouter.post(
  '/purchases',
  requireAuth,
  requireTenantContext,
  requirePermission('purchasing:manage'),
  async (req: AuthRequest, res) => {
    try {
      const tenantId = req.tenant!.id;
      const {
        branchId,
        supplierId,
        invoiceNumber,
        notes,
        paymentStatus = 'paid',
        paidAmount,
        paymentMethod = 'cash',
        paymentReference,
        updateProductCost = false,
        items,
      } = req.body;

      if (!branchId || !UUID_REGEX.test(String(branchId))) {
        return res.status(400).json({ error: 'Valid receiving branch is required.' });
      }
      if (!Array.isArray(items) || items.length === 0) {
        return res.status(400).json({ error: 'At least one purchased item is required.' });
      }

      const branch = await verifyBranchBelongsToTenant(tenantId, branchId);
      if (!branch) return res.status(404).json({ error: 'Branch not found.' });
      if (!canAccessBranch(req, branchId)) {
        return res.status(403).json({ error: 'You are not assigned to this branch.' });
      }

      const cleanSupplierId =
        typeof supplierId === 'string' && supplierId.trim() && supplierId.trim() !== 'walk-in'
          ? supplierId.trim()
          : null;
      if (cleanSupplierId && !UUID_REGEX.test(cleanSupplierId)) {
        return res.status(400).json({ error: 'Invalid supplier ID.' });
      }

      const allowedPaymentMethods = new Set(['cash', 'mpesa', 'bank_transfer', 'cheque']);
      const normalizedMethod = allowedPaymentMethods.has(String(paymentMethod))
        ? String(paymentMethod)
        : 'cash';

      const result = await db.transaction(async (tx) => {
        await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('purchasing'), hashtext(${tenantId}))`);
        let resolvedSupplier;
        if (cleanSupplierId) {
          const [sup] = await tx
            .select()
            .from(suppliers)
            .where(and(eq(suppliers.id, cleanSupplierId), eq(suppliers.tenantId, tenantId)));
          if (!sup) throw new Error('SUPPLIER_NOT_FOUND');
          resolvedSupplier = sup;
        } else {
          const [walkIn] = await tx
            .select()
            .from(suppliers)
            .where(and(eq(suppliers.tenantId, tenantId), eq(suppliers.name, 'Walk-in / Direct Purchase')));
          if (walkIn) {
            resolvedSupplier = walkIn;
          } else {
            const [createdWalkIn] = await tx
              .insert(suppliers)
              .values({
                tenantId,
                name: 'Walk-in / Direct Purchase',
                paymentTerms: 'Cash on Delivery',
                notes: 'Auto-created for direct cash/walk-in stock purchases',
              })
              .returning();
            resolvedSupplier = createdWalkIn;
          }
        }

        let totalAmountCents = 0;
        const prepared: Array<{
          productId: string;
          unitId: string;
          qtyMilli: number;
          baseQtyAddedMilli: number;
          factorMilli: number;
          unitCostCents: number;
          lineTotalCents: number;
        }> = [];

        for (const item of items) {
          if (!item?.productId || !UUID_REGEX.test(String(item.productId))) {
            throw new Error('INVALID_PURCHASE_LINE');
          }
          const [prod] = await tx
            .select()
            .from(products)
            .where(and(eq(products.id, item.productId), eq(products.tenantId, tenantId)));
          if (!prod) throw new Error('PRODUCT_NOT_FOUND');

          const targetUnitId =
            item.unitId && UUID_REGEX.test(String(item.unitId)) ? String(item.unitId) : prod.baseUnitId;

          const [prodUnit] = await tx
            .select()
            .from(productUnits)
            .where(
              and(
                eq(productUnits.tenantId, tenantId),
                eq(productUnits.productId, prod.id),
                eq(productUnits.unitId, targetUnitId)
              )
            );

          if (!prodUnit && targetUnitId !== prod.baseUnitId) {
            throw new Error('INVALID_PURCHASE_UNIT');
          }

          const rawQtyMilli = toMilli(item.quantity ?? item.orderedQty);
          const qtyMilli = toMilli(fromMilli(rawQtyMilli));
          const unitCostCents = toCents(item.unitCost);
          if (qtyMilli <= 0 || unitCostCents < 0) {
            throw new Error('INVALID_PURCHASE_LINE');
          }

          const factorMilli = prodUnit ? toMilli(prodUnit.baseFactor) : 1000;
          const baseQtyAddedMilli = multiplyQtyByFactor(qtyMilli, factorMilli);
          if (baseQtyAddedMilli <= 0) {
            throw new Error('INVALID_PURCHASE_LINE');
          }
          if (!prod.allowDecimalQuantity && (!isWholeMilli(qtyMilli) || !isWholeMilli(baseQtyAddedMilli))) {
            throw new Error(`DECIMAL_QTY_DISALLOWED:${prod.name}`);
          }

          const lineTotalCents = multiplyQtyByMoney(qtyMilli, unitCostCents);
          totalAmountCents += lineTotalCents;

          prepared.push({
            productId: prod.id,
            unitId: targetUnitId,
            qtyMilli,
            baseQtyAddedMilli,
            factorMilli,
            unitCostCents,
            lineTotalCents,
          });
        }

        let paidCents = 0;
        if (paymentStatus === 'paid') {
          paidCents = totalAmountCents;
        } else if (paymentStatus === 'credit') {
          paidCents = 0;
        } else if (paymentStatus === 'partial') {
          paidCents = toCents(paidAmount);
          if (paidCents < 0 || paidCents > totalAmountCents) {
            throw new Error('INVALID_PAID_AMOUNT');
          }
        } else {
          throw new Error('INVALID_PAYMENT_STATUS');
        }

        const poCountRes = await tx
          .select({ count: sql<number>`COUNT(*)` })
          .from(purchaseOrders)
          .where(eq(purchaseOrders.tenantId, tenantId));
        let poSeq = Number(poCountRes[0]?.count || 0) + 1;
        let purNumber = `PUR-2026-${String(poSeq).padStart(4, '0')}`;
        while (true) {
          const [dup] = await tx
            .select({ id: purchaseOrders.id })
            .from(purchaseOrders)
            .where(and(eq(purchaseOrders.tenantId, tenantId), eq(purchaseOrders.poNumber, purNumber)));
          if (!dup) break;
          poSeq += 1;
          purNumber = `PUR-2026-${String(poSeq).padStart(4, '0')}`;
        }

        const grnCountRes = await tx
          .select({ count: sql<number>`COUNT(*)` })
          .from(goodsReceipts)
          .where(eq(goodsReceipts.tenantId, tenantId));
        let grnSeq = Number(grnCountRes[0]?.count || 0) + 1;
        let receiptNo = `GRN-2026-${String(grnSeq).padStart(4, '0')}`;
        while (true) {
          const [dupGrn] = await tx
            .select({ id: goodsReceipts.id })
            .from(goodsReceipts)
            .where(and(eq(goodsReceipts.tenantId, tenantId), eq(goodsReceipts.receiptNo, receiptNo)));
          if (!dupGrn) break;
          grnSeq += 1;
          receiptNo = `GRN-2026-${String(grnSeq).padStart(4, '0')}`;
        }

        const cleanInvoice = cleanOptionalStr(invoiceNumber);
        const cleanNotes = cleanOptionalStr(notes);

        const [po] = await tx
          .insert(purchaseOrders)
          .values({
            tenantId,
            branchId,
            supplierId: resolvedSupplier.id,
            poNumber: purNumber,
            status: 'received',
            totalAmount: fromCents(totalAmountCents),
            receivedAmount: fromCents(totalAmountCents),
            paidAmount: fromCents(paidCents),
            invoiceNumber: cleanInvoice,
            notes: cleanNotes || 'Direct purchase (no prior PO)',
            createdBy: req.dbUser!.id,
          })
          .returning();

        const [grn] = await tx
          .insert(goodsReceipts)
          .values({
            tenantId,
            branchId,
            purchaseOrderId: po.id,
            receiptNo,
            notes: cleanNotes || `Direct purchase ${purNumber}`,
            receivedBy: req.dbUser!.id,
          })
          .returning();

        for (const line of prepared) {
          const [poItem] = await tx
            .insert(purchaseOrderItems)
            .values({
              tenantId,
              purchaseOrderId: po.id,
              productId: line.productId,
              unitId: line.unitId,
              orderedQty: fromMilli(line.qtyMilli),
              receivedQty: fromMilli(line.qtyMilli),
              unitCost: fromCents(line.unitCostCents),
              lineTotal: fromCents(line.lineTotalCents),
            })
            .returning();

          await tx.insert(goodsReceiptItems).values({
            tenantId,
            goodsReceiptId: grn.id,
            poItemId: poItem.id,
            productId: line.productId,
            unitId: line.unitId,
            acceptedQty: fromMilli(line.qtyMilli),
            rejectedQty: '0.00',
            baseQtyAdded: fromMilli(line.baseQtyAddedMilli),
          });

          await tx
            .insert(inventoryBalances)
            .values({ tenantId, branchId, productId: line.productId, quantity: '0.00' })
            .onConflictDoNothing({
              target: [inventoryBalances.tenantId, inventoryBalances.branchId, inventoryBalances.productId],
            });

          const [updatedBalance] = await tx
            .update(inventoryBalances)
            .set({
              quantity: sql`${inventoryBalances.quantity} + ${fromMilli(line.baseQtyAddedMilli)}`,
              updatedAt: new Date(),
            })
            .where(and(
              eq(inventoryBalances.tenantId, tenantId),
              eq(inventoryBalances.branchId, branchId),
              eq(inventoryBalances.productId, line.productId),
            ))
            .returning({ quantity: inventoryBalances.quantity });

          if (!updatedBalance) throw new Error('INVENTORY_BALANCE_NOT_FOUND');
          const newQtyMilli = toMilli(updatedBalance.quantity);

          await tx.insert(stockMovements).values({
            tenantId,
            branchId,
            productId: line.productId,
            quantityDelta: fromMilli(line.baseQtyAddedMilli),
            balanceAfter: fromMilli(newQtyMilli),
            movementType: 'purchase_receipt',
            sourceType: 'goods_receipt',
            sourceId: grn.id,
            reason: `Direct Purchase ${purNumber}${cleanInvoice ? ` (Inv: ${cleanInvoice})` : ''}`,
            actorUserId: req.dbUser!.id,
          });

          if (Boolean(updateProductCost) && line.unitCostCents > 0 && line.factorMilli > 0) {
            const baseCostCents = Math.round((line.unitCostCents * 1000) / line.factorMilli);
            await tx
              .update(products)
              .set({ purchaseCost: fromCents(baseCostCents) })
              .where(and(eq(products.id, line.productId), eq(products.tenantId, tenantId)));
          }
        }

        if (paidCents > 0) {
          await tx.insert(supplierPayments).values({
            tenantId,
            supplierId: resolvedSupplier.id,
            purchaseOrderId: po.id,
            amount: fromCents(paidCents),
            method: normalizedMethod,
            reference: cleanOptionalStr(paymentReference),
            notes: cleanNotes || `Direct purchase ${purNumber}`,
            paidBy: req.dbUser!.id,
          });
        }

        await tx.insert(auditLogs).values({
          tenantId,
          branchId,
          actorUserId: req.dbUser!.id,
          actorEmail: req.dbUser!.email,
          action: 'DIRECT_PURCHASE_RECORDED',
          entityType: 'purchase_order',
          entityId: po.id,
          summary: {
            poNumber: purNumber,
            receiptNo,
            supplier: resolvedSupplier.name,
            totalAmount: po.totalAmount,
            paidAmount: po.paidAmount,
            itemCount: prepared.length,
          },
        });

        return { purchase: po, receipt: grn };
      });

      res.status(201).json({ data: result });
    } catch (err: unknown) {
      const msg = (err as Error)?.message;
      if (msg === 'SUPPLIER_NOT_FOUND' || msg === 'PRODUCT_NOT_FOUND') {
        return res.status(404).json({ error: 'Supplier or product not found.' });
      }
      if (msg?.startsWith('DECIMAL_QTY_DISALLOWED:')) {
        return res.status(422).json({
          error: `"${msg.split(':')[1]}" does not allow decimal quantities. Enter a whole number.`,
        });
      }
      if (msg === 'INVALID_PURCHASE_UNIT' || msg === 'INVALID_PURCHASE_LINE') {
        return res.status(422).json({ error: 'Purchased quantity must be positive and unit cost non-negative.' });
      }
      if (msg === 'INVALID_PAID_AMOUNT') {
        return res.status(422).json({ error: 'Paid amount must be between 0.00 and the purchase total.' });
      }
      if (msg === 'INVALID_PAYMENT_STATUS') {
        return res.status(422).json({ error: 'Invalid payment status.' });
      }
      console.error('Error recording direct purchase:', err);
      res.status(500).json({ error: 'Failed to record direct purchase.' });
    }
  }
);

// POST /api/v1/supplier-payments
purchasingAndContactsRouter.post(
  '/supplier-payments',
  requireAuth,
  requireTenantContext,
  requirePermission('purchasing:manage'),
  async (req: AuthRequest, res) => {
    try {
      const tenantId = req.tenant!.id;
      const { supplierId, purchaseOrderId, amount, method = 'bank_transfer', reference, notes, idempotencyKey } = req.body;
      const parsedAmount = Number(amount);
      const amtCents = toCents(amount);
      const allowedPaymentMethods = new Set(['cash', 'mpesa', 'bank_transfer', 'cheque']);
      const normalizedReference = cleanOptionalStr(reference);
      const normalizedNotes = cleanOptionalStr(notes);

      if (
        typeof supplierId !== 'string' || !UUID_REGEX.test(supplierId)
        || (purchaseOrderId !== undefined && purchaseOrderId !== null && (typeof purchaseOrderId !== 'string' || !UUID_REGEX.test(purchaseOrderId)))
        || typeof idempotencyKey !== 'string' || !UUID_REGEX.test(idempotencyKey)
        || !Number.isFinite(parsedAmount) || !Number.isSafeInteger(amtCents) || amtCents <= 0
        || typeof method !== 'string' || !allowedPaymentMethods.has(method)
        || (reference !== undefined && reference !== null && typeof reference !== 'string')
        || (notes !== undefined && notes !== null && typeof notes !== 'string')
      ) {
        return res.status(400).json({ error: 'Provide a valid supplier, positive payment amount, supported payment method, optional reference/notes, and a valid idempotency key.' });
      }

      const [sup] = await db
        .select()
        .from(suppliers)
        .where(and(eq(suppliers.id, supplierId), eq(suppliers.tenantId, tenantId)));
      if (!sup) return res.status(404).json({ error: 'Supplier not found.' });

      if (!purchaseOrderId && !req.branchAccessAll) {
        return res.status(403).json({ error: 'Select a purchase order from one of your assigned branches.' });
      }

      const result = await db.transaction(async (tx) => {
        let linkedPoId: string | null = null;
        let linkedPoBranchId: string | null = null;
        if (purchaseOrderId) {
          const [po] = await tx
            .select()
            .from(purchaseOrders)
            .where(and(eq(purchaseOrders.id, purchaseOrderId), eq(purchaseOrders.tenantId, tenantId)))
            .for('update');
          if (!po) throw new Error('PO_NOT_FOUND');
          if (!canAccessBranch(req, po.branchId)) throw new Error('BRANCH_ACCESS_DENIED');
          if (po.supplierId !== supplierId) throw new Error('PO_SUPPLIER_MISMATCH');
          linkedPoId = po.id;
          linkedPoBranchId = po.branchId;
        }

        const matchesRequest = (existing: typeof supplierPayments.$inferSelect) =>
          existing.supplierId === supplierId
          && existing.purchaseOrderId === linkedPoId
          && toCents(existing.amount) === amtCents
          && existing.method === method
          && (existing.reference || null) === normalizedReference
          && (existing.notes || null) === normalizedNotes;

        const [prior] = await tx
          .select()
          .from(supplierPayments)
          .where(and(
            eq(supplierPayments.tenantId, tenantId),
            eq(supplierPayments.idempotencyKey, idempotencyKey)
          ));
        if (prior) {
          if (!matchesRequest(prior)) throw new Error('IDEMPOTENCY_KEY_REUSED');
          return { payment: prior, duplicate: true };
        }

        if (linkedPoId) {
          const [po] = await tx
            .select()
            .from(purchaseOrders)
            .where(and(eq(purchaseOrders.id, linkedPoId), eq(purchaseOrders.tenantId, tenantId)));
          if (!po) throw new Error('PO_NOT_FOUND');
          const outstandingCents = Math.max(0, toCents(po.receivedAmount) - toCents(po.paidAmount));
          if (amtCents > outstandingCents) throw new Error('PAYMENT_EXCEEDS_OUTSTANDING');
        }

        const [sp] = await tx
          .insert(supplierPayments)
          .values({
            tenantId,
            supplierId,
            purchaseOrderId: linkedPoId,
            amount: fromCents(amtCents),
            method,
            reference: normalizedReference,
            notes: normalizedNotes,
            idempotencyKey,
            paidBy: req.dbUser!.id,
          })
          .onConflictDoNothing({
            target: [supplierPayments.tenantId, supplierPayments.idempotencyKey],
          })
          .returning();

        if (!sp) {
          const [concurrentPrior] = await tx
            .select()
            .from(supplierPayments)
            .where(and(
              eq(supplierPayments.tenantId, tenantId),
              eq(supplierPayments.idempotencyKey, idempotencyKey)
            ));
          if (!concurrentPrior) throw new Error('IDEMPOTENCY_CONFLICT_RETRY');
          if (!matchesRequest(concurrentPrior)) throw new Error('IDEMPOTENCY_KEY_REUSED');
          return { payment: concurrentPrior, duplicate: true };
        }

        if (linkedPoId) {
          await tx
            .update(purchaseOrders)
            .set({
              paidAmount: sql`${purchaseOrders.paidAmount} + ${fromCents(amtCents)}`,
            })
            .where(and(eq(purchaseOrders.id, linkedPoId), eq(purchaseOrders.tenantId, tenantId)));
        }

        await tx.insert(auditLogs).values({
          tenantId,
          branchId: linkedPoBranchId,
          actorUserId: req.dbUser!.id,
          actorEmail: req.dbUser!.email,
          action: 'SUPPLIER_PAYMENT_RECORDED',
          entityType: 'supplier_payment',
          entityId: sp.id,
          summary: { supplier: sup.name, amount: sp.amount, method },
        });

        return { payment: sp, duplicate: false };
      });

      res.status(result.duplicate ? 200 : 201).json({ data: result.payment, duplicate: result.duplicate });
    } catch (err) {
      const message = (err as Error)?.message;
      if (message === 'PO_NOT_FOUND') return res.status(404).json({ error: 'Purchase order not found.' });
      if (message === 'BRANCH_ACCESS_DENIED') return res.status(403).json({ error: 'You are not assigned to this branch.' });
      if (message === 'PO_SUPPLIER_MISMATCH') return res.status(422).json({ error: 'The selected purchase order belongs to a different supplier.' });
      if (message === 'PAYMENT_EXCEEDS_OUTSTANDING') return res.status(422).json({ error: 'Payment exceeds the remaining received value on this purchase order.' });
      if (message === 'IDEMPOTENCY_KEY_REUSED') return res.status(409).json({ error: 'This idempotency key was already used for a different payment. Start a new payment attempt.' });
      if (message === 'IDEMPOTENCY_CONFLICT_RETRY') return res.status(409).json({ error: 'A payment with this key is being processed. Retry the same request.' });
      console.error('Error recording supplier payment:', err);
      res.status(500).json({ error: 'Failed to record supplier payment.' });
    }
  }
);

// --- CUSTOMERS & CREDIT ---
purchasingAndContactsRouter.get('/customers', requireAuth, requireTenantContext, requirePermission('customers:manage'), async (req: AuthRequest, res) => {
  try {
    const tenantId = req.tenant!.id;
    const custRows = await db
      .select()
      .from(customers)
      .where(eq(customers.tenantId, tenantId))
      .orderBy(customers.name);

    const allSales = await db.select().from(sales).where(eq(sales.tenantId, tenantId));
    // Invoice-linked repayments already reduce sales.balance_due; only legacy unallocated rows reduce the account balance.
    const allRepayments = await db
      .select()
      .from(payments)
      .where(and(eq(payments.tenantId, tenantId), eq(payments.paymentType, 'credit_repayment'), eq(payments.status, 'settled'), isNull(payments.saleId)));

    const enriched = custRows.map((c) => {
      const custSales = allSales.filter((s) => s.customerId === c.id);
      const totalSpendCents = custSales.reduce((acc, s) => acc + toCents(s.grandTotal), 0);
      const totalCreditIncurredCents = custSales.reduce((acc, s) => acc + toCents(s.balanceDue), 0);
      const totalRepaidCents = allRepayments
        .filter((p) => p.customerId === c.id)
        .reduce((acc, p) => acc + toCents(p.amount), 0);
      const outstandingCents = Math.max(0, totalCreditIncurredCents - totalRepaidCents);

      return {
        ...c,
        salesCount: custSales.length,
        totalSpend: fromCents(totalSpendCents),
        outstandingBalance: fromCents(outstandingCents),
      };
    });

    res.json({ data: enriched });
  } catch (err) {
    console.error('Error listing customers:', err);
    res.status(500).json({ error: 'Failed to load customers.' });
  }
});

purchasingAndContactsRouter.post(
  '/customers',
  requireAuth,
  requireTenantContext,
  requirePermission('customers:manage'),
  async (req: AuthRequest, res) => {
    try {
      const { name, phone, email, address, creditLimit = '0.00', allowCredit = false } = req.body;
      if (!name?.trim()) return res.status(400).json({ error: 'Customer name is required.' });

      if (allowCredit && !req.permissions!.includes('customers:credit')) {
        return res.status(403).json({ error: 'Your role cannot authorize customer credit settings.' });
      }

      const [created] = await db
        .insert(customers)
        .values({
          tenantId: req.tenant!.id,
          name: name.trim(),
          phone: phone?.trim() || null,
          email: email?.trim() || null,
          address: address?.trim() || null,
          creditLimit: fromCents(Math.max(0, toCents(creditLimit))),
          allowCredit: Boolean(allowCredit),
        })
        .returning();

      res.status(201).json({ data: created });
    } catch (err) {
      console.error('Error creating customer:', err);
      res.status(500).json({ error: 'Failed to create customer.' });
    }
  }
);

purchasingAndContactsRouter.get(
  '/customers/:id/credit-invoices',
  requireAuth, requireTenantContext, requirePermission('customers:credit'),
  async (req: AuthRequest, res) => {
    try {
      const tenantId = req.tenant!.id;
      const customerId = req.params.id;
      const [customer] = await db.select({ id: customers.id }).from(customers).where(and(eq(customers.id, customerId), eq(customers.tenantId, tenantId)));
      if (!customer) return res.status(404).json({ error: 'Customer not found.' });
      const rows = await db.select({ id: sales.id, receiptNumber: sales.receiptNumber, status: sales.status, grandTotal: sales.grandTotal, paidTotal: sales.paidTotal, balanceDue: sales.balanceDue, createdAt: sales.createdAt, branchId: sales.branchId }).from(sales).where(and(eq(sales.tenantId, tenantId), eq(sales.customerId, customerId))).orderBy(desc(sales.createdAt));
      res.json({ data: rows.filter((row) => toCents(row.balanceDue) > 0 && canAccessBranch(req, row.branchId)).map(({ branchId: _branchId, ...row }) => row) });
    } catch (err) {
      console.error('Error listing customer credit invoices:', err);
      res.status(500).json({ error: 'Failed to load customer credit invoices.' });
    }
  }
);
purchasingAndContactsRouter.post(
  '/customers/:id/payments',
  requireAuth, requireTenantContext, requirePermission('customers:credit'),
  async (req: AuthRequest, res) => {
    try {
      const tenantId = req.tenant!.id;
      const customerId = req.params.id;
      const { amount, method = 'mpesa', providerReference, saleId } = req.body;
      const amtCents = toCents(amount);
      if (!Number.isSafeInteger(amtCents) || amtCents <= 0) return res.status(400).json({ error: 'Payment amount must be a positive valid amount.' });
      if (typeof saleId !== 'string' || !saleId.trim()) return res.status(400).json({ error: 'Select the invoice receiving this repayment.' });
      if (typeof method !== 'string' || !['cash', 'mpesa', 'card', 'bank_transfer'].includes(method)) return res.status(400).json({ error: 'Select a valid repayment method.' });
      if (providerReference !== undefined && providerReference !== null && typeof providerReference !== 'string') return res.status(400).json({ error: 'Payment reference must be text.' });
      const cleanReference = typeof providerReference === 'string' ? providerReference.trim() || null : null;
      const result = await db.transaction(async (tx) => {
        // Lock invoice first, then customer, matching the sale-return flow.
        const [invoice] = await tx.select().from(sales).where(and(eq(sales.id, saleId), eq(sales.tenantId, tenantId), eq(sales.customerId, customerId))).for('update');
        if (!invoice || !canAccessBranch(req, invoice.branchId)) throw new Error('CREDIT_INVOICE_NOT_FOUND');
        const [cust] = await tx.select().from(customers).where(and(eq(customers.id, customerId), eq(customers.tenantId, tenantId))).for('update');
        if (!cust) throw new Error('CUSTOMER_NOT_FOUND');
        if (cleanReference) {
          const [existingPayment] = await tx.select().from(payments).where(and(eq(payments.tenantId, tenantId), eq(payments.customerId, cust.id), eq(payments.paymentType, 'credit_repayment'), eq(payments.providerReference, cleanReference)));
          if (existingPayment) {
            if (!isMatchingCreditRepayment(existingPayment, { amountCents: amtCents, method }) || existingPayment.saleId !== invoice.id) throw new Error('IDEMPOTENCY_REFERENCE_REUSED');
            return { payment: existingPayment, deduplicated: true, invoice: null };
          }
        }
        const invoiceDueCents = Math.max(0, toCents(invoice.balanceDue));
        if (amtCents > invoiceDueCents) throw new Error('REPAYMENT_EXCEEDS_INVOICE_BALANCE');
        const [customerSales, unallocatedRepayments] = await Promise.all([
          tx.select({ balanceDue: sales.balanceDue }).from(sales).where(and(eq(sales.tenantId, tenantId), eq(sales.customerId, cust.id))),
          tx.select({ amount: payments.amount }).from(payments).where(and(eq(payments.tenantId, tenantId), eq(payments.customerId, cust.id), eq(payments.paymentType, 'credit_repayment'), eq(payments.status, 'settled'), isNull(payments.saleId))),
        ]);
        const outstandingCents = calculateOutstandingCreditCents(customerSales.map((row) => row.balanceDue), unallocatedRepayments.map((row) => row.amount));
        if (amtCents > outstandingCents) throw new Error('REPAYMENT_EXCEEDS_OUTSTANDING');

        // Cash repayments are cash received at the counter, so post them to
        // the active cashier's drawer in the same transaction as the payment.
        if (method === 'cash') {
          const [shift] = await tx
            .select()
            .from(cashierShifts)
            .where(and(
              eq(cashierShifts.tenantId, tenantId),
              eq(cashierShifts.branchId, invoice.branchId),
              eq(cashierShifts.cashierUserId, req.dbUser!.id),
              eq(cashierShifts.status, 'open'),
            ))
            .orderBy(desc(cashierShifts.openedAt))
            .limit(1)
            .for('update');
          if (!shift) throw new Error('NO_OPEN_SHIFT');

          const nextCashSalesCents = toCents(shift.cashSalesTotal) + amtCents;
          const nextExpectedCents =
            toCents(shift.openingFloat) +
            nextCashSalesCents -
            toCents(shift.cashRefundsTotal) -
            toCents(shift.paidOutsTotal);
          if (!Number.isSafeInteger(nextExpectedCents) || nextExpectedCents < 0) {
            throw new Error('SHIFT_DRAWER_TOTALS_INVALID');
          }
          const nextVariance =
            shift.countedCash !== null
              ? fromCents(toCents(shift.countedCash) - nextExpectedCents)
              : shift.variance;
          await tx
            .update(cashierShifts)
            .set({
              cashSalesTotal: fromCents(nextCashSalesCents),
              expectedCash: fromCents(nextExpectedCents),
              variance: nextVariance,
            })
            .where(eq(cashierShifts.id, shift.id));
        }

        const [pay] = await tx.insert(payments).values({ tenantId, customerId: cust.id, saleId: invoice.id, method, amount: fromCents(amtCents), status: 'settled', paymentType: 'credit_repayment', providerReference: cleanReference, createdBy: req.dbUser!.id }).returning();
        const [updatedInvoice] = await tx.update(sales).set({ paidTotal: fromCents(toCents(invoice.paidTotal) + amtCents), balanceDue: fromCents(invoiceDueCents - amtCents) }).where(and(eq(sales.id, invoice.id), eq(sales.tenantId, tenantId))).returning({ paidTotal: sales.paidTotal, balanceDue: sales.balanceDue });
        await tx.insert(auditLogs).values({ tenantId, actorUserId: req.dbUser!.id, actorEmail: req.dbUser!.email, action: 'CUSTOMER_CREDIT_REPAYMENT', entityType: 'sale', entityId: invoice.id, summary: { customer: cust.name, receiptNumber: invoice.receiptNumber, amount: pay.amount, method, providerReference: cleanReference, paidTotalAfter: updatedInvoice?.paidTotal, balanceDueAfter: updatedInvoice?.balanceDue } });
        return { payment: pay, deduplicated: false, invoice: updatedInvoice };
      });
      res.status(result.deduplicated ? 200 : 201).json({ data: result.payment, invoice: result.invoice, deduplicated: result.deduplicated });
    } catch (err: unknown) {
      const message = (err as Error)?.message || '';
      if (message === 'CUSTOMER_NOT_FOUND') return res.status(404).json({ error: 'Customer not found.' });
      if (message === 'CREDIT_INVOICE_NOT_FOUND') return res.status(404).json({ error: 'Credit invoice not found.' });
      if (message === 'REPAYMENT_EXCEEDS_INVOICE_BALANCE') return res.status(422).json({ error: 'Repayment exceeds this invoice’s outstanding balance.' });
      if (message === 'REPAYMENT_EXCEEDS_OUTSTANDING') return res.status(422).json({ error: 'Repayment exceeds the customer’s outstanding credit balance.' });
      if (message === 'NO_OPEN_SHIFT') return res.status(409).json({ error: 'Open your cash register for this branch before recording a cash repayment.' });
      if (message === 'SHIFT_DRAWER_TOTALS_INVALID') return res.status(409).json({ error: 'The active cash drawer totals are invalid. Contact your supervisor.' });
      if (message === 'IDEMPOTENCY_REFERENCE_REUSED') return res.status(409).json({ error: 'This payment reference was already used with a different invoice, amount or payment method.' });
      console.error('Error recording customer payment:', err);
      res.status(500).json({ error: 'Failed to record payment against invoice.' });
    }
  }
);

// --- EXPENSES ---
purchasingAndContactsRouter.get('/expenses', requireAuth, requireTenantContext, requirePermission('expenses:manage'), async (req: AuthRequest, res) => {
  try {
    const tenantId = req.tenant!.id;
    const rows = await db
      .select({
        expense: expenses,
        branchName: branches.name,
        branchCode: branches.code,
      })
      .from(expenses)
      .innerJoin(branches, eq(expenses.branchId, branches.id))
      .where(and(
        eq(expenses.tenantId, tenantId),
        ...(req.branchAccessAll ? [] : [inArray(expenses.branchId, req.branchIds || [])])
      ))
      .orderBy(desc(expenses.expenseDate), desc(expenses.createdAt));

    res.json({
      data: rows.map((r) => ({ ...r.expense, branchName: r.branchName, branchCode: r.branchCode })),
    });
  } catch (err) {
    console.error('Error listing expenses:', err);
    res.status(500).json({ error: 'Failed to load expenses.' });
  }
});

purchasingAndContactsRouter.post(
  '/expenses',
  requireAuth,
  requireTenantContext,
  requirePermission('expenses:manage'),
  async (req: AuthRequest, res) => {
    try {
      const tenantId = req.tenant!.id;
      const { branchId, category, payee, amount, paymentMethod = 'cash', expenseDate, description, attachmentRef } = req.body;
      const amtCents = toCents(amount);
      const validPaymentMethods = ['cash', 'mpesa', 'bank_transfer'];
      const parsedExpenseDate = typeof expenseDate === 'string' ? new Date(`${expenseDate}T00:00:00.000Z`) : null;
      const validExpenseDate = !!parsedExpenseDate
        && !Number.isNaN(parsedExpenseDate.getTime())
        && parsedExpenseDate.toISOString().slice(0, 10) === expenseDate;

      if (
        typeof branchId !== 'string' || !branchId
        || typeof category !== 'string' || !category.trim()
        || typeof payee !== 'string' || !payee.trim()
        || !Number.isSafeInteger(amtCents) || amtCents <= 0
        || !validExpenseDate
        || typeof paymentMethod !== 'string' || !validPaymentMethods.includes(paymentMethod)
        || (description !== undefined && description !== null && typeof description !== 'string')
        || (attachmentRef !== undefined && attachmentRef !== null && typeof attachmentRef !== 'string')
      ) {
        return res.status(400).json({ error: 'Provide a branch, category, payee, positive valid amount, supported payment method, and valid expense date.' });
      }

      const branch = await verifyBranchBelongsToTenant(tenantId, branchId);
      if (!branch) return res.status(404).json({ error: 'Branch not found.' });
      if (!canAccessBranch(req, branchId)) {
        return res.status(403).json({ error: 'You are not assigned to this branch.' });
      }

      const created = await db.transaction(async (tx) => {
        // Cash expenses are paid out of the active cashier drawer. Keep the
        // expense record and drawer totals in one transaction.
        if (paymentMethod === 'cash') {
          const [shift] = await tx
            .select()
            .from(cashierShifts)
            .where(and(
              eq(cashierShifts.tenantId, tenantId),
              eq(cashierShifts.branchId, branchId),
              eq(cashierShifts.cashierUserId, req.dbUser!.id),
              eq(cashierShifts.status, 'open'),
            ))
            .orderBy(desc(cashierShifts.openedAt))
            .limit(1)
            .for('update');
          if (!shift) throw new Error('NO_OPEN_SHIFT');

          const nextPaidOutsCents = toCents(shift.paidOutsTotal) + amtCents;
          const nextExpectedCents =
            toCents(shift.openingFloat) +
            toCents(shift.cashSalesTotal) -
            toCents(shift.cashRefundsTotal) -
            nextPaidOutsCents;
          if (!Number.isSafeInteger(nextExpectedCents) || nextExpectedCents < 0) {
            throw new Error('SHIFT_DRAWER_TOTALS_INVALID');
          }
          const nextVariance =
            shift.countedCash !== null
              ? fromCents(toCents(shift.countedCash) - nextExpectedCents)
              : shift.variance;
          await tx
            .update(cashierShifts)
            .set({
              paidOutsTotal: fromCents(nextPaidOutsCents),
              expectedCash: fromCents(nextExpectedCents),
              variance: nextVariance,
            })
            .where(eq(cashierShifts.id, shift.id));
        }

        const [expense] = await tx
          .insert(expenses)
          .values({
            tenantId,
            branchId,
            category: category.trim(),
            payee: payee.trim(),
            amount: fromCents(amtCents),
            paymentMethod,
            expenseDate,
            description: description?.trim() || null,
            attachmentRef: attachmentRef?.trim() || null,
            recordedBy: req.dbUser!.id,
          })
          .returning();

        await tx.insert(auditLogs).values({
          tenantId,
          branchId,
          actorUserId: req.dbUser!.id,
          actorEmail: req.dbUser!.email,
          action: 'EXPENSE_RECORDED',
          entityType: 'expense',
          entityId: expense.id,
          summary: { category: expense.category, payee: expense.payee, amount: expense.amount },
        });

        return expense;
      });

      res.status(201).json({ data: created });
    } catch (err) {
      const message = (err as Error)?.message || '';
      if (message === 'NO_OPEN_SHIFT') return res.status(409).json({ error: 'Open your cash register for this branch before recording a cash expense.' });
      if (message === 'SHIFT_DRAWER_TOTALS_INVALID') return res.status(409).json({ error: 'The active cash drawer totals are invalid. Contact your supervisor.' });
      console.error('Error creating expense:', err);
      res.status(500).json({ error: 'Failed to record expense.' });
    }
  }
);

// --- PAYMENTS LEDGER ---
purchasingAndContactsRouter.get('/payments', requireAuth, requireTenantContext, requirePermission('reports:financial'), async (req: AuthRequest, res) => {
  try {
    const tenantId = req.tenant!.id;
    const rows = await db
      .select()
      .from(payments)
      .where(
        and(
          eq(payments.tenantId, tenantId),
          ...(req.branchAccessAll
            ? []
            : [
                or(
                  inArray(
                    payments.saleId,
                    db.select({ id: sales.id }).from(sales).where(and(
                      eq(sales.tenantId, tenantId),
                      inArray(sales.branchId, req.branchIds || [])
                    ))
                  ),
                  and(isNull(payments.saleId), eq(payments.paymentType, 'credit_repayment'))
                )!,
              ])
        )
      )
      .orderBy(desc(payments.createdAt))
      .limit(200);
    res.json({ data: rows });
  } catch (err) {
    console.error('Error listing payments:', err);
    res.status(500).json({ error: 'Failed to load payment records.' });
  }
});
