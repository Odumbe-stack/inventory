import { useCallback, useEffect, useState } from 'react';
import { Download, RefreshCw } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../components/ui/Toast';
import { downloadCsv, formatMoney, formatQty } from '../utils/formatters';

interface GrossProfitReport {
  summary: {
    netSalesRevenue: string;
    costOfGoodsSold: string;
    grossProfit: string;
    grossMarginPercent: string;
    operatingExpensesSeparate: string;
  };
  rows: Array<{
    productId: string;
    sku: string;
    name: string;
    netBaseQtySold: string;
    grossRevenue: string;
    returnsAmount: string;
    netRevenue: string;
    cogs: string;
    grossProfit: string;
    marginPercent: string;
  }>;
}

interface InventoryReportRow {
  branchName: string;
  branchCode: string;
  sku: string;
  productName: string;
  categoryName: string | null;
  unitCode: string;
  quantity: string;
  damagedQuantity: string;
  inTransitQuantity: string;
  reorderThreshold: string;
  costValuation: string;
  retailValuation: string;
  status: string;
}

export function ReportsView() {
  const { activeTenant, branches, hasPermission, apiFetch } = useAuth();
  const { showToast } = useToast();

  const canFinancial = hasPermission('reports:financial');
  const [tab, setTab] = useState<'gross-profit' | 'inventory'>(
    canFinancial ? 'gross-profit' : 'inventory'
  );
  const [branchId, setBranchId] = useState('');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [gpData, setGpData] = useState<GrossProfitReport | null>(null);
  const [invData, setInvData] = useState<InventoryReportRow[]>([]);
  const [loading, setLoading] = useState(true);

  const loadReports = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (branchId) params.set('branchId', branchId);
      if (startDate) params.set('startDate', startDate);
      if (endDate) params.set('endDate', endDate);

      const invRes = await apiFetch<{ data: InventoryReportRow[] }>('/reports/inventory');
      setInvData(invRes.data);

      if (canFinancial) {
        const gpRes = await apiFetch<{ data: GrossProfitReport }>(
          `/reports/gross-profit?${params.toString()}`
        );
        setGpData(gpRes.data);
      }
    } catch (err: unknown) {
      showToast((err as Error)?.message || 'Failed to generate report.', 'error');
    } finally {
      setLoading(false);
    }
  }, [apiFetch, branchId, startDate, endDate, canFinancial, showToast]);

  useEffect(() => {
    loadReports();
  }, [loadReports]);

  const currency = activeTenant?.currency || 'KES';
  const hasMultipleBranches = branches.length > 1;

  const handleExportCsv = () => {
    if (tab === 'gross-profit' && gpData) {
      downloadCsv(
        'hims-gross-profit-report.csv',
        [
          'SKU',
          'Product',
          'Net Base Qty Sold',
          'Gross Revenue',
          'Returns',
          'Net Revenue',
          'COGS (Snapshot)',
          'Gross Profit',
          'Margin %',
        ],
        gpData.rows.map((r) => [
          r.sku,
          r.name,
          r.netBaseQtySold,
          r.grossRevenue,
          r.returnsAmount,
          r.netRevenue,
          r.cogs,
          r.grossProfit,
          r.marginPercent,
        ])
      );
    } else {
      downloadCsv(
        'hims-inventory-valuation.csv',
        [
          'Branch',
          'SKU',
          'Product',
          'Category',
          'Unit',
          'On Hand',
          'Damaged',
          'In Transit',
          'Cost Valuation',
          'Retail Valuation',
          'Status',
        ],
        invData.map((r) => [
          r.branchCode,
          r.sku,
          r.productName,
          r.categoryName || '-',
          r.unitCode,
          r.quantity,
          r.damagedQuantity,
          r.inTransitQuantity,
          r.costValuation,
          r.retailValuation,
          r.status,
        ])
      );
    }
  };

  return (
    <div className="space-y-6">
      <div className="bg-white border border-slate-200 rounded-xl p-4 flex flex-wrap items-center justify-between gap-4">
        <div className="inline-flex items-center gap-1 p-1 bg-slate-200/70 rounded-lg">
          {canFinancial && (
            <button
              type="button"
              onClick={() => setTab('gross-profit')}
              className={`px-3.5 py-1.5 text-xs font-semibold rounded-md transition-colors ${
                tab === 'gross-profit' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
              }`}
            >
              Gross Profit &amp; Product Margins
            </button>
          )}
          <button
            type="button"
            onClick={() => setTab('inventory')}
            className={`px-3.5 py-1.5 text-xs font-semibold rounded-md transition-colors ${
              tab === 'inventory' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
            }`}
          >
            Inventory On Hand &amp; Valuation
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {hasMultipleBranches && (
            <select
              value={branchId}
              onChange={(e) => setBranchId(e.target.value)}
              className="bg-slate-50 border border-slate-300 rounded-lg px-2.5 py-1.5 text-xs"
            >
              <option value="">All Branches</option>
              {branches.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.code} — {b.name}
                </option>
              ))}
            </select>
          )}
          <input
            type="date"
            value={startDate}
            onChange={(e) => setStartDate(e.target.value)}
            className="bg-slate-50 border border-slate-300 rounded-lg px-2.5 py-1.5 text-xs"
          />
          <input
            type="date"
            value={endDate}
            onChange={(e) => setEndDate(e.target.value)}
            className="bg-slate-50 border border-slate-300 rounded-lg px-2.5 py-1.5 text-xs"
          />
          <button
            type="button"
            onClick={loadReports}
            className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium border border-slate-300 rounded-lg hover:bg-slate-50"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Run
          </button>
          <button
            type="button"
            onClick={handleExportCsv}
            className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-semibold text-white bg-teal-700 hover:bg-teal-800 rounded-lg"
          >
            <Download className="w-3.5 h-3.5" />
            Export CSV
          </button>
        </div>
      </div>

      {loading ? (
        <div className="p-8 text-center text-sm text-slate-500">Generating report...</div>
      ) : tab === 'gross-profit' && gpData ? (
        <div className="space-y-6">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="bg-white border border-slate-200 rounded-xl p-4">
              <div className="text-xs text-slate-500">Net Sales Revenue</div>
              <div className="mt-1 font-mono text-xl font-bold text-slate-900">
                {formatMoney(gpData.summary.netSalesRevenue, currency)}
              </div>
            </div>
            <div className="bg-white border border-slate-200 rounded-xl p-4">
              <div className="text-xs text-slate-500">Cost of Goods Sold (Snapshot)</div>
              <div className="mt-1 font-mono text-xl font-bold text-slate-900">
                {formatMoney(gpData.summary.costOfGoodsSold, currency)}
              </div>
            </div>
            <div className="bg-white border border-slate-200 rounded-xl p-4">
              <div className="text-xs text-slate-500">Gross Profit ({gpData.summary.grossMarginPercent}%)</div>
              <div
                className={`mt-1 font-mono text-xl font-bold ${
                  Number(gpData.summary.grossProfit) < 0 ? 'text-red-700' : 'text-emerald-700'
                }`}
              >
                {formatMoney(gpData.summary.grossProfit, currency)}
              </div>
            </div>
            <div className="bg-white border border-slate-200 rounded-xl p-4">
              <div className="text-xs text-slate-500">Operating Expenses (Separate)</div>
              <div className="mt-1 font-mono text-xl font-bold text-amber-700">
                {formatMoney(gpData.summary.operatingExpensesSeparate, currency)}
              </div>
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs border-collapse">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-slate-500">
                    <th className="px-4 py-3 font-medium">SKU / Product</th>
                    <th className="px-4 py-3 font-medium text-right">Net Base Qty</th>
                    <th className="px-4 py-3 font-medium text-right">Gross Revenue</th>
                    <th className="px-4 py-3 font-medium text-right">Returns</th>
                    <th className="px-4 py-3 font-medium text-right">Net Revenue</th>
                    <th className="px-4 py-3 font-medium text-right">COGS</th>
                    <th className="px-4 py-3 font-medium text-right">Gross Profit</th>
                    <th className="px-4 py-3 font-medium text-right">Margin</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {gpData.rows.map((r) => (
                    <tr key={r.productId} className="hover:bg-slate-50">
                      <td className="px-4 py-3">
                        <div className="font-medium text-slate-900">{r.name}</div>
                        <div className="font-mono text-[11px] text-slate-500">{r.sku}</div>
                      </td>
                      <td className="px-4 py-3 text-right font-mono">{r.netBaseQtySold}</td>
                      <td className="px-4 py-3 text-right font-mono">{formatMoney(r.grossRevenue, currency)}</td>
                      <td className="px-4 py-3 text-right font-mono text-red-700">
                        {formatMoney(r.returnsAmount, currency)}
                      </td>
                      <td className="px-4 py-3 text-right font-mono font-semibold">
                        {formatMoney(r.netRevenue, currency)}
                      </td>
                      <td className="px-4 py-3 text-right font-mono">{formatMoney(r.cogs, currency)}</td>
                      <td
                        className={`px-4 py-3 text-right font-mono font-semibold ${
                          Number(r.grossProfit) < 0 ? 'text-red-700' : 'text-emerald-700'
                        }`}
                      >
                        {formatMoney(r.grossProfit, currency)}
                      </td>
                      <td
                        className={`px-4 py-3 text-right font-mono ${
                          Number(r.marginPercent) < 0 ? 'text-red-700 font-semibold' : ''
                        }`}
                      >
                        {r.marginPercent}%
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      ) : (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs border-collapse">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-slate-500">
                  {hasMultipleBranches && <th className="px-4 py-3 font-medium">Branch</th>}
                  <th className="px-4 py-3 font-medium">SKU / Product</th>
                  <th className="px-4 py-3 font-medium">Category</th>
                  <th className="px-4 py-3 font-medium text-right">Available</th>
                  <th className="px-4 py-3 font-medium text-right">Damaged</th>
                  <th className="px-4 py-3 font-medium text-right">Cost Value</th>
                  <th className="px-4 py-3 font-medium text-right">Retail Value</th>
                  <th className="px-4 py-3 font-medium">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {invData
                  .filter((r) => !branchId || branches.find((b) => b.id === branchId)?.code === r.branchCode)
                  .map((r, idx) => (
                    <tr key={idx} className="hover:bg-slate-50">
                      {hasMultipleBranches && (
                        <td className="px-4 py-3 font-mono text-slate-700">{r.branchCode}</td>
                      )}
                      <td className="px-4 py-3">
                        <div className="font-medium text-slate-900">{r.productName}</div>
                        <div className="font-mono text-[11px] text-slate-500">{r.sku}</div>
                      </td>
                      <td className="px-4 py-3 text-slate-600">{r.categoryName || '-'}</td>
                      <td className="px-4 py-3 text-right font-mono font-semibold">
                        {formatQty(r.quantity, 2)} {r.unitCode}
                      </td>
                      <td className="px-4 py-3 text-right font-mono text-slate-500">
                        {formatQty(r.damagedQuantity, 2)}
                      </td>
                      <td className="px-4 py-3 text-right font-mono">
                        {formatMoney(r.costValuation, currency)}
                      </td>
                      <td className="px-4 py-3 text-right font-mono">
                        {formatMoney(r.retailValuation, currency)}
                      </td>
                      <td className="px-4 py-3 font-medium">
                        <span
                          className={
                            r.status === 'Out of Stock'
                              ? 'text-red-700'
                              : r.status === 'Low Stock'
                                ? 'text-amber-700'
                                : 'text-emerald-700'
                          }
                        >
                          {r.status}
                        </span>
                      </td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
