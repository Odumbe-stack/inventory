import { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, ArrowRight, ChevronDown, ChevronUp, RefreshCw } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { formatDateTime, formatMoney, formatQty } from '../utils/formatters';
import type { NavSectionKey } from '../components/layout/AppShell';

interface DashboardResponse {
  kpis: {
    netSales: string;
    grossSales: string;
    returnsTotal: string;
    transactionCount: number;
    grossProfit: string | null;
    cogs: string | null;
    operatingExpenses: string | null;
    inventoryValuation: string | null;
    openPurchaseOrdersCount: number;
    lowStockCount: number;
  };
  lowStockAlerts: Array<{
    productId: string;
    sku: string;
    productName: string;
    branchName: string;
    branchCode: string;
    quantity: string;
    reorderThreshold: string;
    unitCode: string;
    status: 'out' | 'low';
  }>;
  topProducts: Array<{
    productId: string;
    name: string;
    revenue: string;
    baseQtySold: string;
  }>;
  paymentMix: Array<{
    method: string;
    amount: string;
  }>;
  recentActivity: Array<{
    id: string;
    action: string;
    entityType: string;
    actorEmail: string | null;
    createdAt: string;
  }>;
  recentSales: Array<{
    id: string;
    receiptNumber: string;
    grandTotal: string;
    status: string;
    createdAt: string;
  }>;
}

export function DashboardView({ onNavigate }: { onNavigate: (k: NavSectionKey) => void }) {
  const { activeTenant, activeBranchId, branches, apiFetch } = useAuth();
  const [branchFilter, setBranchFilter] = useState<string>('');
  const [startDate, setStartDate] = useState<string>('');
  const [endDate, setEndDate] = useState<string>('');
  const [data, setData] = useState<DashboardResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [showLowStockAlerts, setShowLowStockAlerts] = useState(false);

  const loadDashboard = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams();
      if (branchFilter) params.set('branchId', branchFilter);
      if (startDate) params.set('startDate', startDate);
      if (endDate) params.set('endDate', endDate);
      const res = await apiFetch<{ data: DashboardResponse }>(
        `/reports/dashboard?${params.toString()}`
      );
      setData(res.data);
    } catch (err: unknown) {
      setError((err as Error)?.message || 'Failed to load dashboard.');
    } finally {
      setLoading(false);
    }
  }, [apiFetch, branchFilter, startDate, endDate]);

  useEffect(() => {
    loadDashboard();
  }, [loadDashboard, activeBranchId]);

  const currency = activeTenant?.currency || 'KES';
  const tz = activeTenant?.timezone || 'Africa/Nairobi';
  const hasMultipleBranches = branches.length > 1;

  return (
    <div className="space-y-6">
      {/* Filter Toolbar */}
      <div className="bg-white border border-slate-200 rounded-xl p-4 flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="font-display font-semibold text-base text-slate-900">
            {activeTenant?.name}
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Operational overview · {hasMultipleBranches ? `${branches.length} branches` : 'Single store'} · Currency {currency}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          {hasMultipleBranches && (
            <select
              value={branchFilter}
              onChange={(e) => setBranchFilter(e.target.value)}
              className="bg-slate-50 border border-slate-300 rounded-lg px-3 py-1.5 text-xs font-medium text-slate-800"
            >
              <option value="">All Branches</option>
              {branches.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.code} — {b.name}
                </option>
              ))}
            </select>
          )}
          <div className="flex flex-wrap items-end gap-2.5 rounded-lg border border-slate-200 bg-slate-50/80 p-2.5">
            <div className="flex flex-col gap-1">
              <label htmlFor="dashboard-start-date" className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                From
              </label>
              <input
                id="dashboard-start-date"
                type="date"
                value={startDate}
                max={endDate || undefined}
                onChange={(e) => setStartDate(e.target.value)}
                className="min-w-[150px] rounded-md border border-slate-300 bg-white px-2.5 py-2 text-xs text-slate-800 shadow-sm outline-none transition focus:border-teal-500 focus:ring-2 focus:ring-teal-500/20"
                aria-label="Start date"
              />
            </div>
            <div className="flex flex-col gap-1">
              <label htmlFor="dashboard-end-date" className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                To
              </label>
              <input
                id="dashboard-end-date"
                type="date"
                value={endDate}
                min={startDate || undefined}
                onChange={(e) => setEndDate(e.target.value)}
                className="min-w-[150px] rounded-md border border-slate-300 bg-white px-2.5 py-2 text-xs text-slate-800 shadow-sm outline-none transition focus:border-teal-500 focus:ring-2 focus:ring-teal-500/20"
                aria-label="End date"
              />
            </div>
            {(startDate || endDate) && (
              <button
                type="button"
                onClick={() => {
                  setStartDate('');
                  setEndDate('');
                }}
                className="px-2.5 py-2 text-xs font-medium text-slate-600 hover:text-slate-900"
                aria-label="Clear date range"
              >
                Clear dates
              </button>
            )}
          </div>
          <button
            type="button"
            onClick={loadDashboard}
            disabled={loading}
            className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 shadow-sm transition hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-60"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            {loading ? 'Refreshing' : 'Refresh'}
          </button>
        </div>
      </div>

      {error && (
        <div className="p-4 rounded-xl border border-red-200 bg-red-50 text-sm text-red-700">
          {error}
        </div>
      )}

      {/* KPI Strip */}
      {loading && !data ? (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {[1, 2, 3, 4].map((i) => (
            <div key={i} className="bg-white border border-slate-200 rounded-xl p-5 h-28 animate-pulse" />
          ))}
        </div>
      ) : data ? (
        <>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="bg-white border border-slate-200 rounded-xl p-5">
              <div className="text-xs font-medium text-slate-500">Net Sales</div>
              <div className="mt-2 text-2xl font-bold font-mono text-slate-900">
                {formatMoney(data.kpis.netSales, currency)}
              </div>
              <div className="mt-2 text-xs text-slate-500 flex items-center gap-2">
                <span>{data.kpis.transactionCount} sales</span>
                <span>·</span>
                <span>Returns {formatMoney(data.kpis.returnsTotal, currency)}</span>
              </div>
            </div>

            <div className="bg-white border border-slate-200 rounded-xl p-5">
              <div className="text-xs font-medium text-slate-500">
                Gross Profit (Excl. OpEx)
              </div>
              <div className="mt-2 text-2xl font-bold font-mono text-slate-900">
                {data.kpis.grossProfit !== null
                  ? formatMoney(data.kpis.grossProfit, currency)
                  : 'Restricted'}
              </div>
              <div className="mt-2 text-xs text-slate-500">
                {data.kpis.cogs !== null
                  ? `Sale COGS ${formatMoney(data.kpis.cogs, currency)}`
                  : 'Requires financial report permission'}
              </div>
            </div>

            <div className="bg-white border border-slate-200 rounded-xl p-5">
              <div className="text-xs font-medium text-slate-500">Inventory Valuation (Cost)</div>
              <div className="mt-2 text-2xl font-bold font-mono text-slate-900">
                {data.kpis.inventoryValuation !== null
                  ? formatMoney(data.kpis.inventoryValuation, currency)
                  : 'Restricted'}
              </div>
              <div className="mt-2 text-xs text-slate-500 flex items-center gap-2">
                <span>{data.kpis.openPurchaseOrdersCount} open/partial POs</span>
              </div>
            </div>

            <div className="bg-white border border-slate-200 rounded-xl p-5">
              <div className="text-xs font-medium text-slate-500">Operating Expenses &amp; Alerts</div>
              <div className="mt-2 text-2xl font-bold font-mono text-slate-900">
                {data.kpis.operatingExpenses !== null
                  ? formatMoney(data.kpis.operatingExpenses, currency)
                  : `${data.kpis.lowStockCount} Alerts`}
              </div>
              <div className="mt-2 text-xs text-amber-700 font-medium">
                {data.kpis.lowStockCount} low or out-of-stock SKUs
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            {/* Low Stock Alerts */}
            <div className="lg:col-span-7 bg-white border border-slate-200 rounded-xl overflow-hidden">
              <div className="px-5 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h3 className="font-display font-semibold text-sm text-slate-900">
                    Reorder &amp; Stock Alerts
                  </h3>
                  <p className="text-xs text-slate-500 mt-0.5">
                    {hasMultipleBranches
                      ? 'Products at or below configured branch reorder threshold'
                      : 'Products at or below configured reorder threshold'}
                  </p>
                </div>
                <div className="flex items-center gap-3">
                  {data.lowStockAlerts.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setShowLowStockAlerts((prev) => !prev)}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-amber-800 bg-amber-50 border border-amber-200 hover:bg-amber-100 rounded-lg"
                    >
                      {showLowStockAlerts ? (
                        <>
                          <ChevronUp className="w-3.5 h-3.5" />
                          Hide Low Stock
                        </>
                      ) : (
                        <>
                          <ChevronDown className="w-3.5 h-3.5" />
                          Show Low Stock ({data.lowStockAlerts.length})
                        </>
                      )}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => onNavigate('inventory')}
                    className="inline-flex items-center gap-1 text-xs font-medium text-teal-700 hover:text-teal-800"
                  >
                    Open Stock Ledger
                    <ArrowRight className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
              {data.lowStockAlerts.length === 0 ? (
                <div className="p-8 text-center text-sm text-slate-500">
                  All products are currently above reorder thresholds.
                </div>
              ) : !showLowStockAlerts ? (
                <div className="p-6 text-center text-xs text-slate-500">
                  {data.lowStockAlerts.length} low or out-of-stock SKU
                  {data.lowStockAlerts.length === 1 ? '' : 's'} hidden by default to keep the
                  dashboard uncluttered. Click <span className="font-semibold text-amber-800">Show Low Stock</span> above to inspect.
                </div>
              ) : (
                <div className="overflow-x-auto max-h-80 overflow-y-auto">
                  <table className="w-full text-left text-xs border-collapse">
                    <thead className="sticky top-0 bg-slate-50">
                      <tr className="bg-slate-50 border-b border-slate-200 text-slate-500">
                        <th className="px-4 py-2.5 font-medium">SKU / Product</th>
                        {hasMultipleBranches && <th className="px-4 py-2.5 font-medium">Branch</th>}
                        <th className="px-4 py-2.5 font-medium text-right">On Hand</th>
                        <th className="px-4 py-2.5 font-medium text-right">Threshold</th>
                        <th className="px-4 py-2.5 font-medium">Status</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {data.lowStockAlerts.map((alert) => (
                        <tr key={`${alert.branchCode}-${alert.sku}`} className="hover:bg-slate-50">
                          <td className="px-4 py-2.5">
                            <div className="font-medium text-slate-900">{alert.productName}</div>
                            <div className="font-mono text-[11px] text-slate-500">{alert.sku}</div>
                          </td>
                          {hasMultipleBranches && (
                            <td className="px-4 py-2.5 text-slate-600">{alert.branchCode}</td>
                          )}
                          <td className="px-4 py-2.5 text-right font-mono font-medium text-slate-900">
                            {formatQty(alert.quantity, 2)} {alert.unitCode}
                          </td>
                          <td className="px-4 py-2.5 text-right font-mono text-slate-500">
                            {formatQty(alert.reorderThreshold, 2)} {alert.unitCode}
                          </td>
                          <td className="px-4 py-2.5">
                            <span
                              className={`inline-flex items-center gap-1 font-medium ${
                                alert.status === 'out' ? 'text-red-700' : 'text-amber-700'
                              }`}
                            >
                              <AlertTriangle className="w-3.5 h-3.5" />
                              {alert.status === 'out' ? 'Out of Stock' : 'Low Stock'}
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            {/* Top Products & Payment Mix */}
            <div className="lg:col-span-5 space-y-6">
              <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
                <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
                  <h3 className="font-display font-semibold text-sm text-slate-900">
                    Top Selling Hardware Items
                  </h3>
                  <button
                    type="button"
                    onClick={() => onNavigate('reports')}
                    className="text-xs font-medium text-teal-700 hover:text-teal-800"
                  >
                    Full Reports
                  </button>
                </div>
                <div className="divide-y divide-slate-100">
                  {data.topProducts.length === 0 ? (
                    <div className="p-6 text-center text-xs text-slate-500">
                      No sales recorded in this period.
                    </div>
                  ) : (
                    data.topProducts.map((tp) => (
                      <div key={tp.productId} className="px-5 py-3 flex items-center justify-between gap-3 text-xs">
                        <div className="min-w-0">
                          <div className="font-medium text-slate-900 truncate">{tp.name}</div>
                          <div className="text-slate-500 font-mono">Base qty sold: {tp.baseQtySold}</div>
                        </div>
                        <div className="font-mono font-semibold text-slate-900 whitespace-nowrap">
                          {formatMoney(tp.revenue, currency)}
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </div>

              <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
                <div className="px-5 py-4 border-b border-slate-200">
                  <h3 className="font-display font-semibold text-sm text-slate-900">
                    Payment Methods Breakdown
                  </h3>
                </div>
                <div className="divide-y divide-slate-100">
                  {data.paymentMix.length === 0 ? (
                    <div className="p-6 text-center text-xs text-slate-500">No payments recorded.</div>
                  ) : (
                    data.paymentMix.map((pm) => (
                      <div key={pm.method} className="px-5 py-3 flex items-center justify-between text-xs">
                        <span className="uppercase font-medium text-slate-700">
                          {pm.method.replace('_', ' ')}
                        </span>
                        <span className="font-mono font-semibold text-slate-900">
                          {formatMoney(pm.amount, currency)}
                        </span>
                      </div>
                    ))
                  )}
                </div>
              </div>
            </div>
          </div>

          {/* Recent Sales & Recent Activity */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
              <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
                <h3 className="font-display font-semibold text-sm text-slate-900">Recent Sales</h3>
                <button
                  type="button"
                  onClick={() => onNavigate('sales')}
                  className="text-xs font-medium text-teal-700 hover:text-teal-800"
                >
                  View All
                </button>
              </div>
              <div className="divide-y divide-slate-100">
                {data.recentSales.map((s) => (
                  <div key={s.id} className="px-5 py-3 flex items-center justify-between text-xs">
                    <div>
                      <div className="font-mono font-semibold text-slate-900">{s.receiptNumber}</div>
                      <div className="text-slate-500">{formatDateTime(s.createdAt, tz)}</div>
                    </div>
                    <div className="text-right">
                      <div className="font-mono font-semibold text-slate-900">
                        {formatMoney(s.grandTotal, currency)}
                      </div>
                      <div className="text-[11px] uppercase text-slate-500">{s.status}</div>
                    </div>
                  </div>
                ))}
              </div>
            </div>

            <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
              <div className="px-5 py-4 border-b border-slate-200">
                <h3 className="font-display font-semibold text-sm text-slate-900">Recent Audit Events</h3>
              </div>
              <div className="divide-y divide-slate-100">
                {data.recentActivity.map((act) => (
                  <div key={act.id} className="px-5 py-3 flex items-center justify-between gap-3 text-xs">
                    <div className="min-w-0">
                      <div className="font-mono font-medium text-slate-900 truncate">{act.action}</div>
                      <div className="text-slate-500 truncate">
                        {act.entityType} · {act.actorEmail || 'system'}
                      </div>
                    </div>
                    <div className="text-slate-500 font-mono whitespace-nowrap">
                      {formatDateTime(act.createdAt, tz)}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </>
      ) : null}
    </div>
  );
}
