import { Router } from 'express';
import { and, desc, eq, sql } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import {
  auditLogs,
  branches,
  categories,
  expenses,
  inventoryBalances,
  payments,
  products,
  purchaseOrders,
  returnItems,
  returns,
  saleItems,
  sales,
  unitsOfMeasure,
} from '../../db/schema.ts';
import { fromCents, multiplyQtyByMoney, toCents, toMilli } from '../decimal.ts';
import { AuthRequest, requireAuth, requirePermission, requireTenantContext } from '../middleware.ts';

export const reportsAndAuditRouter = Router();

reportsAndAuditRouter.get('/reports/dashboard', requireAuth, requireTenantContext, async (req: AuthRequest, res) => {
  try {
    const tenantId = req.tenant!.id;
    const branchId = (req.query.branchId as string) || '';
    const startDate = (req.query.startDate as string) || '';
    const endDate = (req.query.endDate as string) || '';

    const allSales = await db
      .select()
      .from(sales)
      .where(eq(sales.tenantId, tenantId))
      .orderBy(desc(sales.createdAt));

    const filteredSales = allSales.filter((s) => {
      if (branchId && s.branchId !== branchId) return false;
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
      if (branchId && r.branchId !== branchId) return false;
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
      if (branchId && e.branchId !== branchId) return false;
      if (startDate && e.expenseDate < startDate) return false;
      if (endDate && e.expenseDate > endDate) return false;
      return true;
    });

    const grossSalesCents = filteredSales.reduce((acc, s) => acc + toCents(s.grandTotal), 0);
    const returnsTotalCents = filteredReturns.reduce((acc, r) => acc + toCents(r.refundAmount), 0);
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

    const scopedBalances = branchId ? balRows.filter((b) => b.branchId === branchId) : balRows;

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
    const salePayments = allPayments.filter((p) => p.saleId && saleIds.has(p.saleId) && p.paymentType === 'sale_payment');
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
    const openPOs = pos.filter((po) => (!branchId || po.branchId === branchId) && (po.status === 'open' || po.status === 'partial'));

    // Recent audit activity
    const recentActivity = await db
      .select()
      .from(auditLogs)
      .where(eq(auditLogs.tenantId, tenantId))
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
      const branchId = (req.query.branchId as string) || '';
      const startDate = (req.query.startDate as string) || '';
      const endDate = (req.query.endDate as string) || '';

      const allSales = await db.select().from(sales).where(eq(sales.tenantId, tenantId));
      const filteredSales = allSales.filter((s) => {
        if (branchId && s.branchId !== branchId) return false;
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
            if (branchId && r.branchId !== branchId) return false;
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
        const cur = byProduct.get(ri.productId);
        if (cur) {
          cur.baseQtyReturnedMilli += toMilli(ri.baseQuantity);
          cur.returnsCents += toCents(ri.refundLineAmount);
          const costSnap = orig ? toCents(orig.costSnapshot) : 0;
          cur.costCents -= multiplyQtyByMoney(toMilli(ri.baseQuantity), costSnap);
        }
      }

      const rows = Array.from(byProduct.values()).map((r) => {
        const netRev = r.grossRevenueCents - r.returnsCents;
        const grossProfit = netRev - r.costCents;
        const marginPct = netRev > 0 ? ((grossProfit / netRev) * 100).toFixed(1) : '0.0';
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
          if (branchId && e.branchId !== branchId) return false;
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
                ? ((totalGrossProfitCents / totalNetRevenueCents) * 100).toFixed(1)
                : '0.0',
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
        .where(and(eq(inventoryBalances.tenantId, tenantId), eq(products.isArchived, false)))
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
        .where(eq(auditLogs.tenantId, tenantId))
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

