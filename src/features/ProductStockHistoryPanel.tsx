import React, { useCallback, useEffect, useMemo, useState } from 'react';
import * as XLSX from 'xlsx';
import {
  ChevronLeft,
  ChevronRight,
  Columns3,
  Download,
  FileSpreadsheet,
  History,
  Printer,
  Search,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../components/ui/Toast';
import { formatDateTime, formatMoney, formatQty } from '../utils/formatters';
import type { Product, ProductHistoryResponse } from '../types/hims';

interface ProductStockHistoryPanelProps {
  initialProductId?: string | null;
  productsList?: Product[];
}

type ColumnKey =
  | 'type'
  | 'qtyChange'
  | 'newQty'
  | 'date'
  | 'referenceNo'
  | 'counterparty';

const ALL_COLUMNS: Array<{ key: ColumnKey; label: string }> = [
  { key: 'type', label: 'Type' },
  { key: 'qtyChange', label: 'Quantity change' },
  { key: 'newQty', label: 'New Quantity' },
  { key: 'date', label: 'Date' },
  { key: 'referenceNo', label: 'Reference No' },
  { key: 'counterparty', label: 'Customer/Supplier information' },
];

export function ProductStockHistoryPanel({
  initialProductId,
  productsList,
}: ProductStockHistoryPanelProps) {
  const { activeTenant, activeBranchId, branches, apiFetch } = useAuth();
  const { showToast } = useToast();

  const [products, setProducts] = useState<Product[]>(productsList || []);
  const [selectedProductId, setSelectedProductId] = useState<string>(initialProductId || '');
  const [branchId, setBranchId] = useState<string>(activeBranchId || '');

  const [history, setHistory] = useState<ProductHistoryResponse | null>(null);
  const [loading, setLoading] = useState(false);

  const [pageSize, setPageSize] = useState(25);
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState('');
  const [showAuditLog, setShowAuditLog] = useState(false);
  const [colMenuOpen, setColMenuOpen] = useState(false);
  const [visibleCols, setVisibleCols] = useState<Record<ColumnKey, boolean>>({
    type: true,
    qtyChange: true,
    newQty: true,
    date: true,
    referenceNo: true,
    counterparty: true,
  });

  const tz = activeTenant?.timezone || 'Africa/Nairobi';
  const currency = activeTenant?.currency || 'KES';

  useEffect(() => {
    if (productsList && productsList.length > 0) {
      setProducts(productsList);
      if (!selectedProductId) {
        setSelectedProductId(initialProductId || productsList[0].id);
      }
      return;
    }

    let cancelled = false;
    apiFetch<{ data: Product[] }>('/products?includeArchived=true')
      .then((res) => {
        if (cancelled) return;
        setProducts(res.data);
        setSelectedProductId((prev) => prev || initialProductId || res.data[0]?.id || '');
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          showToast((err as Error)?.message || 'Failed to load product list.', 'error');
        }
      });
    return () => {
      cancelled = true;
    };
  }, [apiFetch, initialProductId, productsList, selectedProductId, showToast]);

  useEffect(() => {
    if (initialProductId) {
      setSelectedProductId(initialProductId);
    }
  }, [initialProductId]);

  const loadHistory = useCallback(async () => {
    if (!selectedProductId) return;
    setLoading(true);
    try {
      const qs = branchId ? `?branchId=${encodeURIComponent(branchId)}` : '';
      const res = await apiFetch<{ data: ProductHistoryResponse }>(
        `/products/${selectedProductId}/history${qs}`
      );
      setHistory(res.data);
      setPage(1);
    } catch (err: unknown) {
      showToast((err as Error)?.message || 'Failed to load product stock history.', 'error');
    } finally {
      setLoading(false);
    }
  }, [apiFetch, branchId, selectedProductId, showToast]);

  useEffect(() => {
    loadHistory();
  }, [loadHistory]);

  const filteredMovements = useMemo(() => {
    if (!history) return [];
    const q = search.trim().toLowerCase();
    if (!q) return history.movements;
    return history.movements.filter((m) => {
      return (
        m.typeLabel.toLowerCase().includes(q) ||
        (m.referenceNo && m.referenceNo.toLowerCase().includes(q)) ||
        (m.counterparty && m.counterparty.toLowerCase().includes(q)) ||
        (m.reason && m.reason.toLowerCase().includes(q)) ||
        m.branchName.toLowerCase().includes(q)
      );
    });
  }, [history, search]);

  const totalEntries = filteredMovements.length;
  const totalPages = Math.max(1, Math.ceil(totalEntries / pageSize));
  const currentPage = Math.min(page, totalPages);
  const startIdx = (currentPage - 1) * pageSize;
  const paginatedRows = filteredMovements.slice(startIdx, startIdx + pageSize);

  const hasMultipleBranches = branches.length > 1;
  const selectedBranchObj = branches.find((b) => b.id === branchId);
  const locationLabel = selectedBranchObj ? selectedBranchObj.name : activeTenant?.name || 'All Locations';
  const unitCode = history?.product.baseUnitCode || 'PCS';

  const exportRowsForFile = () => {
    return filteredMovements.map((m) => {
      const delta = Number(m.quantityDelta);
      return {
        Type: m.typeLabel,
        'Quantity change': delta > 0 ? `+${formatQty(delta, 2)}` : formatQty(delta, 2),
        'New Quantity': formatQty(m.balanceAfter, 2),
        Date: formatDateTime(m.createdAt, tz),
        'Reference No': m.referenceNo || '--',
        'Customer/Supplier information': m.counterparty || m.reason || '--',
      };
    });
  };

  const handleExportCsv = () => {
    if (!history) return;
    const rows = exportRowsForFile();
    const esc = (v: unknown) => {
      const s = String(v ?? '');
      return s.includes(',') || s.includes('"') || s.includes('\n') ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const headers = ALL_COLUMNS.map((c) => c.label);
    const lines = rows.map((r) => headers.map((h) => esc((r as Record<string, string>)[h])).join(','));
    const csv = [headers.join(','), ...lines].join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `stock_history_${history.product.sku}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const handleExportExcel = () => {
    if (!history) return;
    const rows = exportRowsForFile();
    const ws = XLSX.utils.json_to_sheet(rows);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Stock History');
    XLSX.writeFile(wb, `stock_history_${history.product.sku}.xlsx`);
  };

  const toggleColumn = (key: ColumnKey) => {
    setVisibleCols((prev) => {
      const activeCount = Object.values(prev).filter(Boolean).length;
      if (prev[key] && activeCount <= 1) return prev;
      return { ...prev, [key]: !prev[key] };
    });
  };

  return (
    <div className="space-y-4">
      {/* Top Product & Location Filter Card */}
      <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
        <div className="text-base font-semibold text-slate-900">
          {history ? history.product.name : 'Select a Product'}
        </div>

        <div className={hasMultipleBranches ? 'grid grid-cols-1 md:grid-cols-2 gap-4' : ''}>
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1.5">
              Product:
            </label>
            <select
              value={selectedProductId}
              onChange={(e) => setSelectedProductId(e.target.value)}
              className="w-full bg-white border border-slate-300 rounded-lg px-3 py-2 text-xs text-slate-900"
            >
              {products.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} - {p.sku}
                </option>
              ))}
            </select>
          </div>

          {hasMultipleBranches && (
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                Business Location:
              </label>
              <select
                value={branchId}
                onChange={(e) => setBranchId(e.target.value)}
                className="w-full bg-white border border-slate-300 rounded-lg px-3 py-2 text-xs text-slate-900"
              >
                <option value="">All Locations</option>
                {branches.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name} ({b.code})
                  </option>
                ))}
              </select>
            </div>
          )}
        </div>
      </div>

      {/* Summary & Movement History Card */}
      <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-5">
        {loading && !history ? (
          <div className="py-12 text-center text-sm text-slate-500">
            Loading product stock history...
          </div>
        ) : history ? (
          <>
            <div>
              <div className="text-base font-medium text-slate-900">
                {history.product.name} ({history.product.sku})
              </div>
              <div className="text-xs text-slate-500 mt-0.5">
                {hasMultipleBranches ? `Business Location: ${locationLabel}` : activeTenant?.name}
              </div>
            </div>

            {/* 3-Column Quantities In / Quantities Out / Totals Summary */}
            <div className="grid grid-cols-1 md:grid-cols-3 gap-6 pb-5 border-b border-slate-200">
              {/* Quantities In */}
              <div>
                <div className="text-xs font-semibold text-slate-800 pb-2 border-b border-slate-200">
                  Quantities In
                </div>
                <div className="divide-y divide-slate-100 text-xs">
                  <div className="py-2 flex items-center justify-between">
                    <span className="font-semibold text-slate-700">Total Purchase</span>
                    <span className="font-mono text-slate-900">
                      {formatQty(history.stockSummary.totalPurchase, 2)} {unitCode}
                    </span>
                  </div>
                  <div className="py-2 flex items-center justify-between">
                    <span className="font-semibold text-slate-700">Opening Stock</span>
                    <span className="font-mono text-slate-900">
                      {formatQty(history.stockSummary.openingStock, 2)} {unitCode}
                    </span>
                  </div>
                  <div className="py-2 flex items-center justify-between">
                    <span className="font-semibold text-slate-700">Total Sell Return</span>
                    <span className="font-mono text-slate-900">
                      {formatQty(history.stockSummary.totalSellReturn, 2)} {unitCode}
                    </span>
                  </div>
                  <div className="py-2 flex items-center justify-between">
                    <span className="font-semibold text-slate-700">Stock Transfers (In)</span>
                    <span className="font-mono text-slate-900">
                      {formatQty(history.stockSummary.stockTransfersIn, 2)} {unitCode}
                    </span>
                  </div>
                </div>
              </div>

              {/* Quantities Out */}
              <div>
                <div className="text-xs font-semibold text-slate-800 pb-2 border-b border-slate-200">
                  Quantities Out
                </div>
                <div className="divide-y divide-slate-100 text-xs">
                  <div className="py-2 flex items-center justify-between">
                    <span className="font-semibold text-slate-700">Total Sold</span>
                    <span className="font-mono text-slate-900">
                      {formatQty(history.stockSummary.totalSold, 2)} {unitCode}
                    </span>
                  </div>
                  <div className="py-2 flex items-center justify-between">
                    <span className="font-semibold text-slate-700">Total Stock Adjustment</span>
                    <span className="font-mono text-slate-900">
                      {formatQty(history.stockSummary.totalStockAdjustment, 2)} {unitCode}
                    </span>
                  </div>
                  <div className="py-2 flex items-center justify-between">
                    <span className="font-semibold text-slate-700">Damaged / Quarantine</span>
                    <span className="font-mono text-slate-900">
                      {formatQty(history.stockSummary.totalDamagedOrQuarantined, 2)} {unitCode}
                    </span>
                  </div>
                  <div className="py-2 flex items-center justify-between">
                    <span className="font-semibold text-slate-700">Stock Transfers (Out)</span>
                    <span className="font-mono text-slate-900">
                      {formatQty(history.stockSummary.stockTransfersOut, 2)} {unitCode}
                    </span>
                  </div>
                </div>
              </div>

              {/* Totals */}
              <div>
                <div className="text-xs font-semibold text-slate-800 pb-2 border-b border-slate-200">
                  Totals
                </div>
                <div className="divide-y divide-slate-100 text-xs">
                  <div className="py-2 flex items-center justify-between">
                    <span className="font-semibold text-slate-700">Current stock</span>
                    <span className="font-mono font-semibold text-slate-900">
                      {formatQty(history.stockSummary.currentStock, 2)} {unitCode}
                    </span>
                  </div>
                  <div className="py-2 flex items-center justify-between">
                    <span className="font-semibold text-slate-700">Cost / Selling Price</span>
                    <span className="font-mono text-slate-700">
                      {formatMoney(history.product.purchaseCost, currency)} /{' '}
                      {formatMoney(history.product.sellingPrice, currency)}
                    </span>
                  </div>
                </div>
              </div>
            </div>

            {/* Table Toolbar: Show entries | Export CSV / Excel / Print / Column visibility | Search */}
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2 text-xs text-slate-600">
                <span>Show</span>
                <select
                  value={pageSize}
                  onChange={(e) => {
                    setPageSize(Number(e.target.value));
                    setPage(1);
                  }}
                  className="bg-white border border-slate-300 rounded px-2 py-1 text-xs font-mono text-slate-800"
                >
                  <option value={10}>10</option>
                  <option value={25}>25</option>
                  <option value={50}>50</option>
                  <option value={100}>100</option>
                </select>
                <span>entries</span>
              </div>

              <div className="flex flex-wrap items-center gap-1.5 relative">
                <button
                  type="button"
                  onClick={handleExportCsv}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-slate-50 border border-slate-300 hover:bg-slate-100 rounded"
                >
                  <Download className="w-3.5 h-3.5" />
                  Export CSV
                </button>
                <button
                  type="button"
                  onClick={handleExportExcel}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-slate-50 border border-slate-300 hover:bg-slate-100 rounded"
                >
                  <FileSpreadsheet className="w-3.5 h-3.5" />
                  Export Excel
                </button>
                <button
                  type="button"
                  onClick={() => window.print()}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-slate-50 border border-slate-300 hover:bg-slate-100 rounded"
                >
                  <Printer className="w-3.5 h-3.5" />
                  Print
                </button>
                <div className="relative">
                  <button
                    type="button"
                    onClick={() => setColMenuOpen((o) => !o)}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-slate-50 border border-slate-300 hover:bg-slate-100 rounded"
                  >
                    <Columns3 className="w-3.5 h-3.5" />
                    Column visibility
                  </button>
                  {colMenuOpen && (
                    <div className="absolute right-0 mt-1 w-52 bg-white border border-slate-200 rounded-lg shadow-lg p-2 z-20 space-y-1">
                      {ALL_COLUMNS.map((col) => (
                        <label
                          key={col.key}
                          className="flex items-center gap-2 px-2 py-1 text-xs text-slate-700 hover:bg-slate-50 rounded cursor-pointer"
                        >
                          <input
                            type="checkbox"
                            checked={visibleCols[col.key]}
                            onChange={() => toggleColumn(col.key)}
                            className="rounded border-slate-300 text-teal-700"
                          />
                          {col.label}
                        </label>
                      ))}
                    </div>
                  )}
                </div>
                {history.auditHistory.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setShowAuditLog((v) => !v)}
                    className={`inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium border rounded ${
                      showAuditLog
                        ? 'bg-teal-50 text-teal-800 border-teal-300'
                        : 'bg-slate-50 text-slate-700 border-slate-300 hover:bg-slate-100'
                    }`}
                  >
                    <History className="w-3.5 h-3.5" />
                    Price &amp; Edits ({history.auditHistory.length})
                  </button>
                )}
              </div>

              <div className="relative w-full sm:w-56">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={search}
                  onChange={(e) => {
                    setSearch(e.target.value);
                    setPage(1);
                  }}
                  placeholder="Search ..."
                  className="w-full pl-8 pr-3 py-1.5 text-xs bg-white border border-slate-300 rounded"
                />
              </div>
            </div>

            {/* Clean 6-Column Ledger Table */}
            <div className="overflow-x-auto border-t border-slate-200">
              <table className="w-full text-left text-xs border-collapse">
                <thead>
                  <tr className="border-b border-slate-300 text-slate-800">
                    {visibleCols.type && <th className="py-2.5 px-3 font-semibold">Type</th>}
                    {visibleCols.qtyChange && (
                      <th className="py-2.5 px-3 font-semibold">Quantity change</th>
                    )}
                    {visibleCols.newQty && (
                      <th className="py-2.5 px-3 font-semibold">New Quantity</th>
                    )}
                    {visibleCols.date && <th className="py-2.5 px-3 font-semibold">Date</th>}
                    {visibleCols.referenceNo && (
                      <th className="py-2.5 px-3 font-semibold">Reference No</th>
                    )}
                    {visibleCols.counterparty && (
                      <th className="py-2.5 px-3 font-semibold">
                        Customer/Supplier information
                      </th>
                    )}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {paginatedRows.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="py-8 px-3 text-center text-slate-500">
                        No stock movements recorded for this product and location yet.
                      </td>
                    </tr>
                  ) : (
                    paginatedRows.map((m) => {
                      const delta = Number(m.quantityDelta);
                      return (
                        <tr key={m.id} className="hover:bg-slate-50">
                          {visibleCols.type && (
                            <td className="py-2.5 px-3 text-slate-800 whitespace-nowrap">
                              {m.typeLabel}
                            </td>
                          )}
                          {visibleCols.qtyChange && (
                            <td
                              className={`py-2.5 px-3 font-mono font-medium whitespace-nowrap ${
                                delta > 0
                                  ? 'text-emerald-600'
                                  : delta < 0
                                    ? 'text-red-600'
                                    : 'text-slate-500'
                              }`}
                            >
                              {delta > 0 ? `+${formatQty(delta, 2)}` : formatQty(delta, 2)}
                            </td>
                          )}
                          {visibleCols.newQty && (
                            <td className="py-2.5 px-3 font-mono text-slate-900 whitespace-nowrap">
                              {formatQty(m.balanceAfter, 2)}
                            </td>
                          )}
                          {visibleCols.date && (
                            <td className="py-2.5 px-3 font-mono text-slate-700 whitespace-nowrap">
                              {formatDateTime(m.createdAt, tz)}
                            </td>
                          )}
                          {visibleCols.referenceNo && (
                            <td className="py-2.5 px-3 font-mono text-slate-800 whitespace-nowrap">
                              {m.referenceNo || '--'}
                            </td>
                          )}
                          {visibleCols.counterparty && (
                            <td className="py-2.5 px-3 text-slate-700">
                              {m.counterparty || m.reason || '--'}
                            </td>
                          )}
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>

            {/* Pagination Footer */}
            <div className="flex flex-wrap items-center justify-between gap-3 pt-2 text-xs text-slate-600">
              <div>
                Showing {totalEntries === 0 ? 0 : startIdx + 1} to{' '}
                {Math.min(startIdx + pageSize, totalEntries)} of {totalEntries} entries
              </div>
              {totalPages > 1 && (
                <div className="inline-flex items-center gap-1">
                  <button
                    type="button"
                    disabled={currentPage <= 1}
                    onClick={() => setPage((p) => Math.max(1, p - 1))}
                    className="inline-flex items-center gap-1 px-2.5 py-1 border border-slate-300 rounded disabled:opacity-40 hover:bg-slate-50"
                  >
                    <ChevronLeft className="w-3.5 h-3.5" />
                    Prev
                  </button>
                  <span className="px-2 font-mono">
                    {currentPage} / {totalPages}
                  </span>
                  <button
                    type="button"
                    disabled={currentPage >= totalPages}
                    onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                    className="inline-flex items-center gap-1 px-2.5 py-1 border border-slate-300 rounded disabled:opacity-40 hover:bg-slate-50"
                  >
                    Next
                    <ChevronRight className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}
            </div>

            {/* Optional Price & Catalogue Edits Collapsible Drawer */}
            {showAuditLog && history.auditHistory.length > 0 && (
              <div className="border border-slate-200 rounded-lg overflow-hidden">
                <div className="px-3.5 py-2 bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-800">
                  Price, Cost &amp; Catalogue Change Log
                </div>
                <table className="w-full text-left text-xs border-collapse">
                  <thead className="bg-slate-50/70 border-b border-slate-200 text-slate-500">
                    <tr>
                      <th className="px-3.5 py-2 font-medium">Date</th>
                      <th className="px-3.5 py-2 font-medium">Event</th>
                      <th className="px-3.5 py-2 font-medium">User</th>
                      <th className="px-3.5 py-2 font-medium">Change</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {history.auditHistory.map((a) => {
                      const s = a.summary || {};
                      const details: string[] = [];
                      if (s.previousPrice !== undefined && s.newPrice !== undefined && s.previousPrice !== s.newPrice) {
                        details.push(
                          `Price: ${formatMoney(Number(s.previousPrice), currency)} -> ${formatMoney(Number(s.newPrice), currency)}`
                        );
                      }
                      if (s.previousCost !== undefined && s.newCost !== undefined && s.previousCost !== s.newCost) {
                        details.push(
                          `Cost: ${formatMoney(Number(s.previousCost), currency)} -> ${formatMoney(Number(s.newCost), currency)}`
                        );
                      }
                      if (s.reason) details.push(String(s.reason));
                      if (details.length === 0) details.push(a.action.replace(/_/g, ' '));

                      return (
                        <tr key={a.id}>
                          <td className="px-3.5 py-2 font-mono text-slate-600 whitespace-nowrap">
                            {formatDateTime(a.createdAt, tz)}
                          </td>
                          <td className="px-3.5 py-2 font-medium text-slate-800">
                            {a.action.replace(/_/g, ' ')}
                          </td>
                          <td className="px-3.5 py-2 text-slate-600">{a.actorEmail || '--'}</td>
                          <td className="px-3.5 py-2 text-slate-700">{details.join(' · ')}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </>
        ) : (
          <div className="py-10 text-center text-sm text-slate-500">
            Select a product above to view its complete stock history.
          </div>
        )}
      </div>
    </div>
  );
}
