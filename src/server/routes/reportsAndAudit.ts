import fs from 'fs';
import path from 'path';
import { Router } from 'express';
import { and, desc, eq, getTableColumns, getTableName, inArray, isNull, or, sql } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import {
  auditLogs,
  branches,
  cashierShifts,
  categories,
  customers,
  expenses,
  goodsReceiptItems,
  goodsReceipts,
  inventoryBalances,
  payments,
  productImages,
  products,
  productUnits,
  purchaseOrderItems,
  purchaseOrders,
  quotationItems,
  quotations,
  returnItems,
  returns,
  saleItems,
  sales,
  stockMovements,
  stockTransfers,
  supplierPayments,
  suppliers,
  tenants,
  tenantUsers,
  unitsOfMeasure,
  users,
} from '../../db/schema.ts';
import { fromCents, multiplyQtyByMoney, toCents, toMilli } from '../decimal.ts';
import { AuthRequest, canAccessBranch, requireAuth, requirePermission, requireTenantContext } from '../middleware.ts';

export const reportsAndAuditRouter = Router();

const isValidReportDate = (value: string): boolean => {
  if (!/^\\d{4}-\\d{2}-\\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
};

const hasValidReportDateRange = (startDate: string, endDate: string): boolean => {
  if (startDate && !isValidReportDate(startDate)) return false;
  if (endDate && !isValidReportDate(endDate)) return false;
  return !(startDate && endDate && startDate > endDate);
};

reportsAndAuditRouter.get('/reports/dashboard', requireAuth, requireTenantContext, requirePermission('reports:view'), async (req: AuthRequest, res) => {
  try {
    const tenantId = req.tenant!.id;
    const hasInvalidQueryValue = ['branchId', 'startDate', 'endDate'].some((key) => {
      const value = req.query[key];
      return value !== undefined && typeof value !== 'string';
    });
    if (hasInvalidQueryValue) {
      return res.status(400).json({ error: 'branchId, startDate and endDate must each be supplied as a single string value.' });
    }
    const branchId = typeof req.query.branchId === 'string' ? req.query.branchId : '';
    if (branchId && !canAccessBranch(req, branchId)) {
      return res.status(403).json({ error: 'You are not assigned to this branch.' });
    }
    const startDate = typeof req.query.startDate === 'string' ? req.query.startDate : '';
    const endDate = typeof req.query.endDate === 'string' ? req.query.endDate : '';
    if (!hasValidReportDateRange(startDate, endDate)) {
      return res.status(400).json({ error: 'Report dates must be valid YYYY-MM-DD values, and startDate cannot be after endDate.' });
    }

    const allSales = await db
      .select()
      .from(sales)
      .where(eq(sales.tenantId, tenantId))
      .orderBy(desc(sales.createdAt));

    const filteredSales = allSales.filter((s) => {
      if (s.status === 'voided') return false;
      if (branchId ? s.branchId !== branchId : !canAccessBranch(req, s.branchId)) return false;
      const d = s.createdAt.toISOString().slice(0, 10);
      if (startDate && d < startDate) return false;
      if (endDate && d > endDate) return false;
      return true;
    });

    const saleIds = new Set(filteredSales.map((s) => s.id));
    const allSaleItems = await db.select().from(saleItems).where(eq(saleItems.tenantId, tenantId));
    const filteredSaleItems = allSaleItems.filter((i) => saleIds.has(i.saleId));

    const allReturns = await db.select().from(returns).where(eq(returns.tenantId, tenantId));
    const filteredReturns = allReturns.filter((r) => {
      if (branchId ? r.branchId !== branchId : !canAccessBranch(req, r.branchId)) return false;
      const d = r.createdAt.toISOString().slice(0, 10);
      if (startDate && d < startDate) return false;
      if (endDate && d > endDate) return false;
      return true;
    });

    const allReturnItems = await db.select().from(returnItems).where(eq(returnItems.tenantId, tenantId));
    const filteredReturnIds = new Set(filteredReturns.map((r) => r.id));
    const filteredReturnItems = allReturnItems.filter((ri) => filteredReturnIds.has(ri.returnId));

    const allExpenses = await db.select().from(expenses).where(eq(expenses.tenantId, tenantId));
    const filteredExpenses = allExpenses.filter((e) => {
      if (branchId ? e.branchId !== branchId : !canAccessBranch(req, e.branchId)) return false;
      if (startDate && e.expenseDate < startDate) return false;
      if (endDate && e.expenseDate > endDate) return false;
      return true;
    });

    const grossSalesCents = filteredSales.reduce((acc, s) => acc + toCents(s.grandTotal), 0);
    const returnsTotalCents = filteredReturnItems.reduce(
      (acc, ri) => acc + toCents(ri.refundLineAmount),
      0
    );
    const netSalesCents = grossSalesCents - returnsTotalCents;

    // COGS = sum(costSnapshot * baseQuantity) - returned COGS
    const sItemMap = new Map(allSaleItems.map((si) => [si.id, si]));
    const soldCogsCents = filteredSaleItems.reduce((acc, si) => {
      return acc + multiplyQtyByMoney(toMilli(si.baseQuantity), toCents(si.costSnapshot));
    }, 0);
    const returnedCogsCents = filteredReturnItems.reduce((acc, ri) => {
      const orig = sItemMap.get(ri.saleItemId);
      const cost = orig ? toCents(orig.costSnapshot) : 0;
      return acc + multiplyQtyByMoney(toMilli(ri.baseQuantity), cost);
    }, 0);
    const netCogsCents = soldCogsCents - returnedCogsCents;
    const grossProfitCents = netSalesCents - netCogsCents;
    const expensesTotalCents = filteredExpenses.reduce((acc, e) => acc + toCents(e.amount), 0);

    // Inventory alerts & valuation
    const balRows = await db
      .select({
        branchId: inventoryBalances.branchId,
        branchName: branches.name,
        branchCode: branches.code,
        productId: products.id,
        sku: products.sku,
        productName: products.name,
        quantity: inventoryBalances.quantity,
        reorderThreshold: products.reorderThreshold,
        purchaseCost: products.purchaseCost,
        unitCode: unitsOfMeasure.code,
      })
      .from(inventoryBalances)
      .innerJoin(products, eq(inventoryBalances.productId, products.id))
      .innerJoin(branches, eq(inventoryBalances.branchId, branches.id))
      .innerJoin(unitsOfMeasure, eq(products.baseUnitId, unitsOfMeasure.id))
      .where(and(eq(inventoryBalances.tenantId, tenantId), eq(products.isArchived, false)));

    const scopedBalances = balRows.filter((b) => branchId ? b.branchId === branchId : canAccessBranch(req, b.branchId));

    let inventoryValuationCents = 0;
    const lowStockAlerts: Array<{
      productId: string;
      sku: string;
      productName: string;
      branchName: string;
      branchCode: string;
      quantity: string;
      reorderThreshold: string;
      unitCode: string;
      status: 'out' | 'low';
    }> = [];

    for (const b of scopedBalances) {
      const qtyMilli = toMilli(b.quantity);
      const thresholdMilli = toMilli(b.reorderThreshold);
      if (qtyMilli > 0) {
        inventoryValuationCents += multiplyQtyByMoney(qtyMilli, toCents(b.purchaseCost));
      }
      if (qtyMilli <= 0) {
        lowStockAlerts.push({ ...b, status: 'out' });
      } else if (qtyMilli <= thresholdMilli) {
        lowStockAlerts.push({ ...b, status: 'low' });
      }
    }

    // Top products by revenue
    const prodAgg = new Map<string, { productId: string; name: string; revenueCents: number; unitsBase: number }>();
    for (const si of filteredSaleItems) {
      const cur = prodAgg.get(si.productId) || {
        productId: si.productId,
        name: si.productName,
        revenueCents: 0,
        unitsBase: 0,
      };
      cur.revenueCents += toCents(si.lineTotal);
      cur.unitsBase += toMilli(si.baseQuantity);
      prodAgg.set(si.productId, cur);
    }
    // Rank products by net revenue after returns in the selected reporting period.
    // Returns may belong to sales made before the selected period, so create a
    // return-only row when the original sale is outside the filtered sales set.
    for (const ri of filteredReturnItems) {
      let product = prodAgg.get(ri.productId);
      if (!product) {
        const originalSaleItem = sItemMap.get(ri.saleItemId);
        product = {
          productId: ri.productId,
          name: originalSaleItem?.productName || 'Unknown product',
          revenueCents: 0,
          unitsBase: 0,
        };
        prodAgg.set(ri.productId, product);
      }
      product.revenueCents -= toCents(ri.refundLineAmount);
      product.unitsBase -= toMilli(ri.baseQuantity);
    }
    const topProducts = Array.from(prodAgg.values())
      .sort((a, b) => b.revenueCents - a.revenueCents)
      .slice(0, 6)
      .map((p) => ({
        productId: p.productId,
        name: p.name,
        revenue: fromCents(p.revenueCents),
        baseQtySold: (p.unitsBase / 1000).toFixed(2),
      }));

    // Payment breakdown
    const allPayments = await db.select().from(payments).where(eq(payments.tenantId, tenantId));
    const salePayments = allPayments.filter((p) => p.saleId && saleIds.has(p.saleId) && p.paymentType === 'sale_payment' && p.status === 'settled');
    const paymentMixMap = new Map<string, number>();
    for (const p of salePayments) {
      paymentMixMap.set(p.method, (paymentMixMap.get(p.method) || 0) + toCents(p.amount));
    }
    const paymentMix = Array.from(paymentMixMap.entries()).map(([method, cents]) => ({
      method,
      amount: fromCents(cents),
    }));

    // Pending POs
    const pos = await db.select().from(purchaseOrders).where(eq(purchaseOrders.tenantId, tenantId));
    const openPOs = pos.filter((po) => (branchId ? po.branchId === branchId : canAccessBranch(req, po.branchId)) && (po.status === 'open' || po.status === 'partial'));

    // Recent audit activity
    const recentActivity = await db
      .select()
      .from(auditLogs)
      .where(and(
        eq(auditLogs.tenantId, tenantId),
        ...(branchId
          ? [or(eq(auditLogs.branchId, branchId), isNull(auditLogs.branchId))!]
          : req.branchAccessAll
            ? []
            : [req.branchIds?.length
                ? or(inArray(auditLogs.branchId, req.branchIds), isNull(auditLogs.branchId))!
                : isNull(auditLogs.branchId)])
      ))
      .orderBy(desc(auditLogs.createdAt))
      .limit(10);

    const canSeeFinancials = req.permissions!.includes('reports:financial');

    res.json({
      data: {
        kpis: {
          netSales: fromCents(netSalesCents),
          grossSales: fromCents(grossSalesCents),
          returnsTotal: fromCents(returnsTotalCents),
          transactionCount: filteredSales.length,
          grossProfit: canSeeFinancials ? fromCents(grossProfitCents) : null,
          cogs: canSeeFinancials ? fromCents(netCogsCents) : null,
          operatingExpenses: canSeeFinancials ? fromCents(expensesTotalCents) : null,
          inventoryValuation: canSeeFinancials ? fromCents(inventoryValuationCents) : null,
          openPurchaseOrdersCount: openPOs.length,
          lowStockCount: lowStockAlerts.length,
        },
        lowStockAlerts: lowStockAlerts.slice(0, 10),
        topProducts,
        paymentMix,
        recentActivity,
        recentSales: filteredSales.slice(0, 8),
      },
    });
  } catch (err) {
    console.error('Error building dashboard report:', err);
    res.status(500).json({ error: 'Failed to generate dashboard summary.' });
  }
});

// Comprehensive Gross Profit & Product Performance Report (T-014)
reportsAndAuditRouter.get(
  '/reports/gross-profit',
  requireAuth,
  requireTenantContext,
  requirePermission('reports:financial'),
  async (req: AuthRequest, res) => {
    try {
      const tenantId = req.tenant!.id;
      const hasInvalidQueryValue = ['branchId', 'startDate', 'endDate'].some((key) => {
        const value = req.query[key];
        return value !== undefined && typeof value !== 'string';
      });
      if (hasInvalidQueryValue) {
        return res.status(400).json({ error: 'branchId, startDate and endDate must each be supplied as a single string value.' });
      }
      const branchId = typeof req.query.branchId === 'string' ? req.query.branchId : '';
      if (branchId && !canAccessBranch(req, branchId)) {
        return res.status(403).json({ error: 'You are not assigned to this branch.' });
      }
      const startDate = typeof req.query.startDate === 'string' ? req.query.startDate : '';
      const endDate = typeof req.query.endDate === 'string' ? req.query.endDate : '';
      if (!hasValidReportDateRange(startDate, endDate)) {
        return res.status(400).json({ error: 'Report dates must be valid YYYY-MM-DD values, and startDate cannot be after endDate.' });
      }

      const allSales = await db.select().from(sales).where(eq(sales.tenantId, tenantId));
      const filteredSales = allSales.filter((s) => {
        if (s.status === 'voided') return false;
        if (branchId ? s.branchId !== branchId : !canAccessBranch(req, s.branchId)) return false;
        const d = s.createdAt.toISOString().slice(0, 10);
        if (startDate && d < startDate) return false;
        if (endDate && d > endDate) return false;
        return true;
      });
      const saleIdSet = new Set(filteredSales.map((s) => s.id));

      const sItems = await db.select().from(saleItems).where(eq(saleItems.tenantId, tenantId));
      const scopedItems = sItems.filter((i) => saleIdSet.has(i.saleId));

      const rItems = await db.select().from(returnItems).where(eq(returnItems.tenantId, tenantId));
      const allRets = await db.select().from(returns).where(eq(returns.tenantId, tenantId));
      const scopedRetIds = new Set(
        allRets
          .filter((r) => {
            if (branchId ? r.branchId !== branchId : !canAccessBranch(req, r.branchId)) return false;
            const d = r.createdAt.toISOString().slice(0, 10);
            if (startDate && d < startDate) return false;
            if (endDate && d > endDate) return false;
            return true;
          })
          .map((r) => r.id)
      );
      const scopedRItems = rItems.filter((ri) => scopedRetIds.has(ri.returnId));

      const prodRows = await db.select().from(products).where(eq(products.tenantId, tenantId));
      const pMap = new Map(prodRows.map((p) => [p.id, p]));
      const sItemMap = new Map(sItems.map((si) => [si.id, si]));

      const byProduct = new Map<
        string,
        {
          productId: string;
          sku: string;
          name: string;
          baseQtySoldMilli: number;
          baseQtyReturnedMilli: number;
          grossRevenueCents: number;
          returnsCents: number;
          costCents: number;
        }
      >();

      for (const si of scopedItems) {
        const prod = pMap.get(si.productId);
        const cur = byProduct.get(si.productId) || {
          productId: si.productId,
          sku: prod?.sku || '-',
          name: si.productName,
          baseQtySoldMilli: 0,
          baseQtyReturnedMilli: 0,
          grossRevenueCents: 0,
          returnsCents: 0,
          costCents: 0,
        };
        cur.baseQtySoldMilli += toMilli(si.baseQuantity);
        cur.grossRevenueCents += toCents(si.lineTotal);
        cur.costCents += multiplyQtyByMoney(toMilli(si.baseQuantity), toCents(si.costSnapshot));
        byProduct.set(si.productId, cur);
      }

      for (const ri of scopedRItems) {
        const orig = sItemMap.get(ri.saleItemId);
        let cur = byProduct.get(ri.productId);

        // A return can occur in this reporting period even when its original
        // sale was in an earlier period. Keep that return visible as a
        // return-only product row instead of silently dropping its value.
        if (!cur) {
          const prod = pMap.get(ri.productId);
          cur = {
            productId: ri.productId,
            sku: prod?.sku || '-',
            name: orig?.productName || prod?.name || 'Unknown product',
            baseQtySoldMilli: 0,
            baseQtyReturnedMilli: 0,
            grossRevenueCents: 0,
            returnsCents: 0,
            costCents: 0,
          };
          byProduct.set(ri.productId, cur);
        }

        cur.baseQtyReturnedMilli += toMilli(ri.baseQuantity);
        cur.returnsCents += toCents(ri.refundLineAmount);
        const costSnap = orig ? toCents(orig.costSnapshot) : 0;
        cur.costCents -= multiplyQtyByMoney(toMilli(ri.baseQuantity), costSnap);
      }

      const rows = Array.from(byProduct.values()).map((r) => {
        const netRev = r.grossRevenueCents - r.returnsCents;
        const grossProfit = netRev - r.costCents;
        const marginPct = netRev > 0 ? ((grossProfit / netRev) * 100).toFixed(2) : '0.00';
        return {
          productId: r.productId,
          sku: r.sku,
          name: r.name,
          netBaseQtySold: ((r.baseQtySoldMilli - r.baseQtyReturnedMilli) / 1000).toFixed(2),
          grossRevenue: fromCents(r.grossRevenueCents),
          returnsAmount: fromCents(r.returnsCents),
          netRevenue: fromCents(netRev),
          cogs: fromCents(r.costCents),
          grossProfit: fromCents(grossProfit),
          marginPercent: marginPct,
        };
      });

      const totalNetRevenueCents = rows.reduce((a, r) => a + toCents(r.netRevenue), 0);
      const totalCogsCents = rows.reduce((a, r) => a + toCents(r.cogs), 0);
      const totalGrossProfitCents = totalNetRevenueCents - totalCogsCents;

      const allExpenses = await db.select().from(expenses).where(eq(expenses.tenantId, tenantId));
      const totalExpensesCents = allExpenses
        .filter((e) => {
          if (branchId ? e.branchId !== branchId : !canAccessBranch(req, e.branchId)) return false;
          if (startDate && e.expenseDate < startDate) return false;
          if (endDate && e.expenseDate > endDate) return false;
          return true;
        })
        .reduce((a, e) => a + toCents(e.amount), 0);

      res.json({
        data: {
          summary: {
            netSalesRevenue: fromCents(totalNetRevenueCents),
            costOfGoodsSold: fromCents(totalCogsCents),
            grossProfit: fromCents(totalGrossProfitCents),
            grossMarginPercent:
              totalNetRevenueCents > 0
                ? ((totalGrossProfitCents / totalNetRevenueCents) * 100).toFixed(2)
                : '0.00',
            operatingExpensesSeparate: fromCents(totalExpensesCents),
          },
          rows,
        },
      });
    } catch (err) {
      console.error('Error generating gross profit report:', err);
      res.status(500).json({ error: 'Failed to generate gross profit report.' });
    }
  }
);

// Inventory Valuation & Status Report
reportsAndAuditRouter.get(
  '/reports/inventory',
  requireAuth,
  requireTenantContext,
  requirePermission('reports:view'),
  async (req: AuthRequest, res) => {
    try {
      const tenantId = req.tenant!.id;
      const rows = await db
        .select({
          branchName: branches.name,
          branchCode: branches.code,
          sku: products.sku,
          productName: products.name,
          categoryName: categories.name,
          unitCode: unitsOfMeasure.code,
          quantity: inventoryBalances.quantity,
          damagedQuantity: inventoryBalances.damagedQuantity,
          inTransitQuantity: inventoryBalances.inTransitQuantity,
          reorderThreshold: products.reorderThreshold,
          purchaseCost: products.purchaseCost,
          sellingPrice: products.sellingPrice,
        })
        .from(inventoryBalances)
        .innerJoin(products, eq(inventoryBalances.productId, products.id))
        .innerJoin(branches, eq(inventoryBalances.branchId, branches.id))
        .innerJoin(unitsOfMeasure, eq(products.baseUnitId, unitsOfMeasure.id))
        .leftJoin(categories, eq(products.categoryId, categories.id))
        .where(and(
          eq(inventoryBalances.tenantId, tenantId),
          eq(products.isArchived, false),
          ...(req.branchAccessAll ? [] : [inArray(inventoryBalances.branchId, req.branchIds || [])])
        ))
        .orderBy(branches.code, products.name);

      const enriched = rows.map((r) => {
        const qtyMilli = toMilli(r.quantity);
        const valCents = qtyMilli > 0 ? multiplyQtyByMoney(qtyMilli, toCents(r.purchaseCost)) : 0;
        const retailValCents = qtyMilli > 0 ? multiplyQtyByMoney(qtyMilli, toCents(r.sellingPrice)) : 0;
        const status =
          qtyMilli <= 0 ? 'Out of Stock' : qtyMilli <= toMilli(r.reorderThreshold) ? 'Low Stock' : 'Nominal';
        return {
          ...r,
          costValuation: fromCents(valCents),
          retailValuation: fromCents(retailValCents),
          status,
        };
      });

      res.json({ data: enriched });
    } catch (err) {
      console.error('Error generating inventory report:', err);
      res.status(500).json({ error: 'Failed to generate inventory report.' });
    }
  }
);

// Audit Logs (Restricted by admin:audit)
reportsAndAuditRouter.get(
  '/audit-logs',
  requireAuth,
  requireTenantContext,
  requirePermission('admin:audit'),
  async (req: AuthRequest, res) => {
    try {
      const tenantId = req.tenant!.id;
      const actionFilter = (req.query.action as string)?.trim() || '';

      const rows = await db
        .select()
        .from(auditLogs)
        .where(and(
          eq(auditLogs.tenantId, tenantId),
          ...(req.branchAccessAll
            ? []
            : [inArray(auditLogs.branchId, req.branchIds || [])])
        ))
        .orderBy(desc(auditLogs.createdAt))
        .limit(250);

      const filtered = actionFilter
        ? rows.filter(
            (r) =>
              r.action.toLowerCase().includes(actionFilter.toLowerCase()) ||
              r.entityType.toLowerCase().includes(actionFilter.toLowerCase()) ||
              (r.actorEmail || '').toLowerCase().includes(actionFilter.toLowerCase())
          )
        : rows;

      res.json({ data: filtered });
    } catch (err) {
      console.error('Error fetching audit logs:', err);
      res.status(500).json({ error: 'Failed to load audit logs.' });
    }
  }
);

// Admin SQL Console
reportsAndAuditRouter.post(
  '/admin/sql-execute',
  requireAuth,
  requireTenantContext,
  async (req: AuthRequest, res) => {
    try {
      // Raw SQL runs against the shared database connection, not a tenant-scoped
      // transaction. Keep this maintenance console unavailable in production
      // unless a separately reviewed, tenant-safe admin interface replaces it.
      if (process.env.NODE_ENV === 'production' || process.env.ENABLE_ADMIN_SQL_CONSOLE !== 'true') {
        return res.status(403).json({ error: 'The SQL console is disabled in this environment.' });
      }

      if (req.membership?.role !== 'owner' && !req.dbUser?.isPlatformAdmin) {
        return res.status(403).json({ error: 'Only business owners can execute raw SQL queries.' });
      }
      const { query } = req.body;
      if (!query || typeof query !== 'string' || !query.trim()) {
        return res.status(400).json({ error: 'SQL query is required.' });
      }

      const trimmed = query.trim();
      const result = await db.execute(sql.raw(trimmed));
      res.json({
        data: {
          rows: result.rows || [],
          rowCount: result.rowCount ?? (result.rows ? result.rows.length : 0),
          fields: result.fields ? result.fields.map((f: any) => f.name) : [],
        },
      });
    } catch (err: unknown) {
      res.status(400).json({ error: (err as Error)?.message || 'SQL execution failed.' });
    }
  }
);

function escapePgString(str: string): string {
  const cleaned = str.replace(/\0/g, '');
  if (/[\n\r\t\\]/.test(cleaned)) {
    const escaped = cleaned
      .replace(/\\/g, '\\\\')
      .replace(/'/g, "''")
      .replace(/\n/g, '\\n')
      .replace(/\r/g, '\\r')
      .replace(/\t/g, '\\t');
    return `E'${escaped}'`;
  }
  return `'${cleaned.replace(/'/g, "''")}'`;
}

function toSqlLiteral(value: unknown, columnType: string): string {
  if (value === null || value === undefined) return 'NULL';
  if (columnType === 'PgJsonb') {
    return `${escapePgString(JSON.stringify(value))}::jsonb`;
  }
  if (value instanceof Date) {
    return `'${value.toISOString()}'::timestamptz`;
  }
  if (typeof value === 'boolean') {
    return value ? 'true' : 'false';
  }
  if (typeof value === 'number') {
    return Number.isFinite(value) ? String(value) : 'NULL';
  }
  return escapePgString(String(value));
}

function buildInsertStatements(table: Parameters<typeof getTableColumns>[0], rows: Record<string, unknown>[]): string[] {
  if (rows.length === 0) return [];
  const tableName = getTableName(table);
  const cols = getTableColumns(table);
  const entries = Object.entries(cols);
  const colNamesSql = entries.map(([, col]) => `"${col.name}"`).join(', ');

  return rows.map((row) => {
    const vals = entries.map(([propKey, col]) => toSqlLiteral(row[propKey], col.columnType)).join(', ');
    return `INSERT INTO "${tableName}" (${colNamesSql}) VALUES (${vals}) ON CONFLICT DO NOTHING;`;
  });
}

// Export full Supabase-ready schema + active tenant data migration SQL
reportsAndAuditRouter.get(
  '/admin/export-sql',
  requireAuth,
  requireTenantContext,
  async (req: AuthRequest, res) => {
    try {
      if (req.membership?.role !== 'owner' && !req.dbUser?.isPlatformAdmin) {
        return res.status(403).json({ error: 'Only business owners can export the migration SQL.' });
      }

      const tenantId = req.tenant!.id;
      const chunks: string[] = [];

      const schemaFilePath = path.resolve(process.cwd(), 'supabase', 'schema.sql');
      if (fs.existsSync(schemaFilePath)) {
        chunks.push(fs.readFileSync(schemaFilePath, 'utf-8').trim());
        chunks.push('');
      }

      const tenantMemberRows = await db
        .select()
        .from(tenantUsers)
        .where(eq(tenantUsers.tenantId, tenantId));

      const userIdSet = new Set<number>();
      if (req.dbUser?.id) userIdSet.add(req.dbUser.id);
      for (const m of tenantMemberRows) {
        if (m.userId) userIdSet.add(m.userId);
      }

      const userRows =
        userIdSet.size > 0
          ? await db.select().from(users).where(inArray(users.id, Array.from(userIdSet)))
          : [];

      const tenantScopedTables = [
        { table: branches, rows: await db.select().from(branches).where(eq(branches.tenantId, tenantId)) },
        { table: tenantUsers, rows: tenantMemberRows },
        { table: categories, rows: await db.select().from(categories).where(eq(categories.tenantId, tenantId)) },
        { table: unitsOfMeasure, rows: await db.select().from(unitsOfMeasure).where(eq(unitsOfMeasure.tenantId, tenantId)) },
        { table: products, rows: await db.select().from(products).where(eq(products.tenantId, tenantId)) },
        { table: productImages, rows: await db.select().from(productImages).where(eq(productImages.tenantId, tenantId)) },
        { table: productUnits, rows: await db.select().from(productUnits).where(eq(productUnits.tenantId, tenantId)) },
        { table: inventoryBalances, rows: await db.select().from(inventoryBalances).where(eq(inventoryBalances.tenantId, tenantId)) },
        { table: stockMovements, rows: await db.select().from(stockMovements).where(eq(stockMovements.tenantId, tenantId)) },
        { table: stockTransfers, rows: await db.select().from(stockTransfers).where(eq(stockTransfers.tenantId, tenantId)) },
        { table: suppliers, rows: await db.select().from(suppliers).where(eq(suppliers.tenantId, tenantId)) },
        { table: customers, rows: await db.select().from(customers).where(eq(customers.tenantId, tenantId)) },
        { table: purchaseOrders, rows: await db.select().from(purchaseOrders).where(eq(purchaseOrders.tenantId, tenantId)) },
        { table: purchaseOrderItems, rows: await db.select().from(purchaseOrderItems).where(eq(purchaseOrderItems.tenantId, tenantId)) },
        { table: goodsReceipts, rows: await db.select().from(goodsReceipts).where(eq(goodsReceipts.tenantId, tenantId)) },
        { table: goodsReceiptItems, rows: await db.select().from(goodsReceiptItems).where(eq(goodsReceiptItems.tenantId, tenantId)) },
        { table: supplierPayments, rows: await db.select().from(supplierPayments).where(eq(supplierPayments.tenantId, tenantId)) },
        { table: cashierShifts, rows: await db.select().from(cashierShifts).where(eq(cashierShifts.tenantId, tenantId)) },
        { table: sales, rows: await db.select().from(sales).where(eq(sales.tenantId, tenantId)) },
        { table: saleItems, rows: await db.select().from(saleItems).where(eq(saleItems.tenantId, tenantId)) },
        { table: quotations, rows: await db.select().from(quotations).where(eq(quotations.tenantId, tenantId)) },
        { table: quotationItems, rows: await db.select().from(quotationItems).where(eq(quotationItems.tenantId, tenantId)) },
        { table: returns, rows: await db.select().from(returns).where(eq(returns.tenantId, tenantId)) },
        { table: returnItems, rows: await db.select().from(returnItems).where(eq(returnItems.tenantId, tenantId)) },
        { table: payments, rows: await db.select().from(payments).where(eq(payments.tenantId, tenantId)) },
        { table: expenses, rows: await db.select().from(expenses).where(eq(expenses.tenantId, tenantId)) },
        { table: auditLogs, rows: await db.select().from(auditLogs).where(eq(auditLogs.tenantId, tenantId)) },
      ];

      const tenantRows = await db.select().from(tenants).where(eq(tenants.id, tenantId));

      chunks.push('-- Tenant Data Export (run in Supabase SQL Editor after schema creation)');
      chunks.push('BEGIN;');
      chunks.push(...buildInsertStatements(users, userRows as Record<string, unknown>[]));
      chunks.push(...buildInsertStatements(tenants, tenantRows as Record<string, unknown>[]));

      let totalRows = userRows.length + tenantRows.length;
      for (const entry of tenantScopedTables) {
        totalRows += entry.rows.length;
        chunks.push(...buildInsertStatements(entry.table, entry.rows as Record<string, unknown>[]));
      }

      chunks.push(
        `SELECT setval(pg_get_serial_sequence('"users"', 'id'), COALESCE((SELECT MAX("id") FROM "users"), 1), true);`
      );
      chunks.push('COMMIT;');

      const safeSlug = (req.tenant!.slug || 'workspace').replace(/[^a-z0-9-_]/gi, '-').toLowerCase();
      res.json({
        data: {
          filename: `${safeSlug}-supabase-migration.sql`,
          totalRows,
          sql: chunks.join('\n') + '\n',
        },
      });
    } catch (err) {
      console.error('Error exporting migration SQL:', err);
      res.status(500).json({ error: 'Failed to export database migration SQL.' });
    }
  }
);

