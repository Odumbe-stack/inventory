import React, { useCallback, useEffect, useState } from 'react';
import { Printer, RotateCcw, Search, Eye } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../components/ui/Toast';
import { Modal } from '../components/ui/Modal';
import { ReceiptModal } from '../components/ui/ReceiptModal';
import { formatDateTime, formatMoney, formatQty } from '../utils/formatters';
import type { Sale } from '../types/hims';

interface ReturnRecord {
  id: string;
  returnNumber: string;
  reason: string;
  refundMethod: string;
  refundAmount: string;
  createdAt: string;
  originalSale: { receiptNumber: string } | null;
  items: Array<{
    id: string;
    quantity: string;
    baseQuantity: string;
    condition: string;
    disposition: string;
    refundLineAmount: string;
    product: { name: string; sku: string } | null;
  }>;
}

export function SalesAndReturnsView({ initialTab = 'sales' }: { initialTab?: 'sales' | 'returns' }) {
  const { activeTenant, branches, hasPermission, apiFetch } = useAuth();
  const { showToast } = useToast();
  const hasMultipleBranches = branches.length > 1;

  const [tab, setTab] = useState<'sales' | 'returns'>(initialTab);
  const [sales, setSales] = useState<Sale[]>([]);
  const [returns, setReturns] = useState<ReturnRecord[]>([]);
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);

  const [receiptSale, setReceiptSale] = useState<Sale | null>(null);
  const [isReprint, setIsReprint] = useState(false);

  const [returnTargetSale, setReturnTargetSale] = useState<Sale | null>(null);
  const [returnReason, setReturnReason] = useState('');
  const [refundMethod, setRefundMethod] = useState('cash');
  const [returnLines, setReturnLines] = useState<
    Record<string, { qty: string; condition: 'sellable' | 'damaged' }>
  >({});
  const [submittingReturn, setSubmittingReturn] = useState(false);

  useEffect(() => {
    setTab(initialTab);
  }, [initialTab]);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [salesRes, retRes] = await Promise.all([
        apiFetch<{ data: Sale[] }>('/sales'),
        apiFetch<{ data: ReturnRecord[] }>('/returns'),
      ]);
      setSales(salesRes.data);
      setReturns(retRes.data);
    } catch (err: unknown) {
      showToast((err as Error)?.message || 'Failed to load sales records.', 'error');
    } finally {
      setLoading(false);
    }
  }, [apiFetch, showToast]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const currency = activeTenant?.currency || 'KES';
  const tz = activeTenant?.timezone || 'Africa/Nairobi';
  const canReturn = hasPermission('returns:process');
  const canReprint = hasPermission('pos:reprint');

  const handleReprint = async (sale: Sale) => {
    try {
      const res = await apiFetch<{ data: Sale }>(`/sales/${sale.id}/reprint`, { method: 'POST' });
      setReceiptSale({ ...sale, reprintCount: res.data.reprintCount });
      setIsReprint(true);
      await loadData();
    } catch (err: unknown) {
      showToast((err as Error)?.message || 'Reprint not permitted.', 'error');
    }
  };

  const openReturnModal = (sale: Sale) => {
    const initial: Record<string, { qty: string; condition: 'sellable' | 'damaged' }> = {};
    sale.items.forEach((item) => {
      const rem = Math.max(0, Number(item.quantity) - Number(item.returnedQty));
      initial[item.id] = { qty: rem > 0 ? '0' : '0', condition: 'sellable' };
    });
    setReturnLines(initial);
    setReturnReason('');
    setRefundMethod('cash');
    setReturnTargetSale(sale);
  };

  const handleProcessReturn = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!returnTargetSale) return;
    const selectedItems = Object.entries(returnLines)
      .filter(([, val]) => Number(val.qty) > 0)
      .map(([saleItemId, val]) => ({
        saleItemId,
        quantity: Number(val.qty).toFixed(3),
        condition: val.condition,
      }));

    if (selectedItems.length === 0) {
      showToast('Enter a positive return quantity for at least one item.', 'error');
      return;
    }

    setSubmittingReturn(true);
    try {
      await apiFetch(`/sales/${returnTargetSale.id}/returns`, {
        method: 'POST',
        body: JSON.stringify({
          reason: returnReason,
          refundMethod,
          items: selectedItems,
        }),
      });
      showToast('Return processed and stock disposition updated.');
      setReturnTargetSale(null);
      await loadData();
    } catch (err: unknown) {
      showToast((err as Error)?.message || 'Failed to process return.', 'error');
    } finally {
      setSubmittingReturn(false);
    }
  };

  const filteredSales = sales.filter((s) => {
    const q = search.trim().toLowerCase();
    if (!q) return true;
    return (
      s.receiptNumber.toLowerCase().includes(q) ||
      (s.customer?.name || 'walk-in').toLowerCase().includes(q)
    );
  });

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="inline-flex items-center gap-1 p-1 bg-slate-200/70 rounded-lg">
          <button
            type="button"
            onClick={() => setTab('sales')}
            className={`px-3.5 py-1.5 text-xs font-semibold rounded-md transition-colors ${
              tab === 'sales' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Sales History ({sales.length})
          </button>
          <button
            type="button"
            onClick={() => setTab('returns')}
            className={`px-3.5 py-1.5 text-xs font-semibold rounded-md transition-colors ${
              tab === 'returns' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Returns &amp; Refunds ({returns.length})
          </button>
        </div>

        <div className="relative w-full sm:w-72">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Filter by receipt # or customer..."
            className="w-full pl-9 pr-3 py-2 text-xs bg-white border border-slate-300 rounded-lg"
          />
        </div>
      </div>

      {tab === 'sales' ? (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          {loading ? (
            <div className="p-8 text-center text-sm text-slate-500">Loading sales...</div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs border-collapse">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-slate-500">
                    <th className="px-4 py-3 font-medium">Receipt #</th>
                    <th className="px-4 py-3 font-medium">Timestamp</th>
                    <th className="px-4 py-3 font-medium">
                      {hasMultipleBranches ? 'Branch / Customer' : 'Customer'}
                    </th>
                    <th className="px-4 py-3 font-medium text-right">Total</th>
                    <th className="px-4 py-3 font-medium text-right">Paid</th>
                    <th className="px-4 py-3 font-medium">Status</th>
                    <th className="px-4 py-3 font-medium text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredSales.map((s) => (
                    <tr key={s.id} className="hover:bg-slate-50">
                      <td className="px-4 py-3 font-mono font-semibold text-slate-900">
                        {s.receiptNumber}
                      </td>
                      <td className="px-4 py-3 font-mono text-slate-500 whitespace-nowrap">
                        {formatDateTime(s.createdAt, tz)}
                      </td>
                      <td className="px-4 py-3">
                        <div className="font-medium text-slate-900">
                          {s.customer?.name || 'Walk-in Cash Customer'}
                        </div>
                        <div className="text-slate-500">
                          {hasMultipleBranches ? `${s.branch?.code} · ` : ''}
                          {s.items.length} line(s)
                        </div>
                      </td>
                      <td className="px-4 py-3 text-right font-mono font-semibold text-slate-900">
                        {formatMoney(s.grandTotal, currency)}
                      </td>
                      <td className="px-4 py-3 text-right font-mono text-slate-700">
                        {formatMoney(s.paidTotal, currency)}
                      </td>
                      <td className="px-4 py-3 capitalize font-medium text-slate-700">
                        {s.status.replace('_', ' ')}
                      </td>
                      <td className="px-4 py-3 text-right">
                        <div className="inline-flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => {
                              setReceiptSale(s);
                              setIsReprint(false);
                            }}
                            className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-slate-700 border border-slate-300 rounded hover:bg-slate-100"
                          >
                            <Eye className="w-3.5 h-3.5" />
                            View
                          </button>
                          {canReprint && (
                            <button
                              type="button"
                              onClick={() => handleReprint(s)}
                              className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-slate-700 border border-slate-300 rounded hover:bg-slate-100"
                            >
                              <Printer className="w-3.5 h-3.5" />
                              Reprint
                            </button>
                          )}
                          {canReturn && s.status !== 'returned' && (
                            <button
                              type="button"
                              onClick={() => openReturnModal(s)}
                              className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-amber-800 border border-amber-300 bg-amber-50 rounded hover:bg-amber-100"
                            >
                              <RotateCcw className="w-3.5 h-3.5" />
                              Return
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      ) : (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs border-collapse">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-slate-500">
                  <th className="px-4 py-3 font-medium">Return #</th>
                  <th className="px-4 py-3 font-medium">Original Receipt</th>
                  <th className="px-4 py-3 font-medium">Items &amp; Disposition</th>
                  <th className="px-4 py-3 font-medium">Reason</th>
                  <th className="px-4 py-3 font-medium">Refund Method</th>
                  <th className="px-4 py-3 font-medium text-right">Refund Amount</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {returns.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="px-4 py-8 text-center text-slate-500">
                      No returns recorded yet. Initiate a return from Sales History.
                    </td>
                  </tr>
                ) : (
                  returns.map((r) => (
                    <tr key={r.id} className="hover:bg-slate-50">
                      <td className="px-4 py-3 font-mono font-semibold text-slate-900">
                        {r.returnNumber}
                        <div className="text-[11px] font-normal text-slate-500">
                          {formatDateTime(r.createdAt, tz)}
                        </div>
                      </td>
                      <td className="px-4 py-3 font-mono text-slate-700">
                        {r.originalSale?.receiptNumber || '-'}
                      </td>
                      <td className="px-4 py-3 space-y-1">
                        {r.items.map((i) => (
                          <div key={i.id}>
                            <span className="font-medium text-slate-900">{i.product?.name}</span>{' '}
                            <span className="font-mono text-slate-600">
                              × {formatQty(i.quantity, 2)} ({i.condition} → {i.disposition})
                            </span>
                          </div>
                        ))}
                      </td>
                      <td className="px-4 py-3 text-slate-700">{r.reason}</td>
                      <td className="px-4 py-3 uppercase text-slate-700">{r.refundMethod.replace('_', ' ')}</td>
                      <td className="px-4 py-3 text-right font-mono font-semibold text-red-700">
                        {formatMoney(r.refundAmount, currency)}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Return Processing Modal */}
      <Modal
        open={Boolean(returnTargetSale)}
        onClose={() => setReturnTargetSale(null)}
        title={`Process Return — ${returnTargetSale?.receiptNumber}`}
        subtitle="Specify returned quantities and condition (sellable items restock; damaged items quarantine)."
        maxWidth="max-w-2xl"
      >
        {returnTargetSale && (
          <form onSubmit={handleProcessReturn} className="space-y-4">
            <div className="border border-slate-200 rounded-lg overflow-hidden">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 border-b border-slate-200 text-slate-500">
                  <tr>
                    <th className="px-3 py-2 font-medium">Product</th>
                    <th className="px-3 py-2 font-medium text-right">Sold / Rem</th>
                    <th className="px-3 py-2 font-medium text-right">Return Qty</th>
                    <th className="px-3 py-2 font-medium">Condition &amp; Disposition</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {returnTargetSale.items.map((item) => {
                    const remaining = Math.max(0, Number(item.quantity) - Number(item.returnedQty));
                    const state = returnLines[item.id] || { qty: '0', condition: 'sellable' };
                    return (
                      <tr key={item.id}>
                        <td className="px-3 py-2.5">
                          <div className="font-medium text-slate-900">{item.productName}</div>
                          <div className="text-[11px] text-slate-500">{item.unitName}</div>
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono">
                          {formatQty(item.quantity, 2)} / {formatQty(remaining, 2)}
                        </td>
                        <td className="px-3 py-2.5 text-right">
                          <input
                            type="number"
                            step="0.001"
                            min="0"
                            max={remaining}
                            disabled={remaining <= 0}
                            value={state.qty}
                            onChange={(e) =>
                              setReturnLines((prev) => ({
                                ...prev,
                                [item.id]: { ...state, qty: e.target.value },
                              }))
                            }
                            className="w-24 border border-slate-300 rounded px-2 py-1 text-right font-mono"
                          />
                        </td>
                        <td className="px-3 py-2.5">
                          <select
                            value={state.condition}
                            onChange={(e) =>
                              setReturnLines((prev) => ({
                                ...prev,
                                [item.id]: {
                                  ...state,
                                  condition: e.target.value as 'sellable' | 'damaged',
                                },
                              }))
                            }
                            className="border border-slate-300 rounded px-2 py-1 text-xs"
                          >
                            <option value="sellable">Sellable (Restock)</option>
                            <option value="damaged">Damaged (Quarantine)</option>
                          </select>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Refund Method</label>
                <select
                  value={refundMethod}
                  onChange={(e) => setRefundMethod(e.target.value)}
                  className="w-full border border-slate-300 rounded-lg px-3 py-2 text-xs"
                >
                  <option value="cash">Cash Refund</option>
                  <option value="mpesa">M-Pesa Reversal</option>
                  <option value="bank_transfer">Bank Transfer</option>
                  <option value="credit_note">Credit Note</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Mandatory Return Reason
                </label>
                <input
                  type="text"
                  required
                  value={returnReason}
                  onChange={(e) => setReturnReason(e.target.value)}
                  placeholder="e.g., Customer ordered wrong pipe diameter"
                  className="w-full border border-slate-300 rounded-lg px-3 py-2 text-xs"
                />
              </div>
            </div>

            <div className="flex justify-end gap-3 pt-2">
              <button
                type="button"
                onClick={() => setReturnTargetSale(null)}
                className="px-4 py-2 text-xs font-medium text-slate-700 border border-slate-300 rounded-lg"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={submittingReturn}
                className="px-4 py-2 text-xs font-semibold text-white bg-amber-700 hover:bg-amber-800 rounded-lg"
              >
                {submittingReturn ? 'Processing...' : 'Authorize & Complete Return'}
              </button>
            </div>
          </form>
        )}
      </Modal>

      <ReceiptModal
        sale={receiptSale}
        isReprint={isReprint}
        onClose={() => setReceiptSale(null)}
      />
    </div>
  );
}
