import React, { useCallback, useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { useAuth } from '../context/AuthContext';

interface PaymentIntentRow {
  id: string;
  branch_id: string;
  branch_name: string | null;
  phone_number: string;
  amount: string | number;
  account_reference: string;
  checkout_request_id: string | null;
  status: string;
  result_code: number | null;
  result_description: string | null;
  mpesa_receipt_number: string | null;
  transaction_date: string | null;
  has_callback: boolean;
  sale_id: string | null;
  created_at: string;
}

const dateLabel = (value: string) => new Date(value).toLocaleString('en-KE', {
  dateStyle: 'medium', timeStyle: 'short', timeZone: 'Africa/Nairobi',
});

const statusClass = (status: string) => {
  if (status === 'succeeded') return 'bg-emerald-50 text-emerald-700';
  if (status === 'failed' || status === 'expired') return 'bg-red-50 text-red-700';
  return 'bg-amber-50 text-amber-800';
};

export function MpesaTransactionHistory() {
  const { apiFetch } = useAuth();
  const [rows, setRows] = useState<PaymentIntentRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [reconcilingId, setReconcilingId] = useState<string | null>(null);
  const [reconcileMessages, setReconcileMessages] = useState<Record<string, string>>({});

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const response = await apiFetch<{ data: PaymentIntentRow[] }>('/mpesa/payment-intents?limit=100');
      setRows(response.data || []);
    } catch (err) {
      setError((err as Error).message || 'Unable to load M-Pesa transaction history.');
    } finally {
      setLoading(false);
    }
  }, [apiFetch]);

  const reconcile = useCallback(async (row: PaymentIntentRow) => {
    if (!row.checkout_request_id || reconcilingId) return;
    setReconcilingId(row.id);
    setReconcileMessages(previous => ({ ...previous, [row.id]: 'Checking Safaricom…' }));
    try {
      const response = await apiFetch<{
        data: {
          status: string;
          resultCode?: number | null;
          resultDescription?: string;
          mpesaReceiptNumber?: string | null;
          hasCallback?: boolean;
          note?: string;
        };
      }>('/mpesa/stk-query', {
        method: 'POST',
        body: JSON.stringify({ checkoutRequestId: row.checkout_request_id }),
      });
      const data = response.data;
      const callbackState = data.hasCallback ? 'Callback received' : 'Callback not received';
      const receiptState = data.mpesaReceiptNumber ? `Receipt ${data.mpesaReceiptNumber}` : 'No M-Pesa receipt stored';
      const detail = data.status === 'succeeded' && !data.hasCallback
        ? 'Safaricom query reports success, but authenticated callback evidence is still missing.'
        : data.status === 'pending'
          ? 'Safaricom still reports processing.'
          : data.status === 'failed' || data.status === 'expired'
            ? 'Safaricom reports this request did not complete.'
            : 'Safaricom status checked.';
      setReconcileMessages(previous => ({
        ...previous,
        [row.id]: `${detail} ${callbackState}. ${receiptState}. No sale was created and no stock was deducted.`,
      }));
      await load();
    } catch (err) {
      setReconcileMessages(previous => ({
        ...previous,
        [row.id]: (err as Error).message || 'Unable to query Safaricom. No sale was created.',
      }));
    } finally {
      setReconcilingId(null);
    }
  }, [apiFetch, load, reconcilingId]);

  useEffect(() => { void load(); }, [load]);

  return (
    <div className="mt-6 border-t border-slate-200 pt-5">
      <div className="flex flex-wrap items-center justify-between gap-3 mb-3">
        <div>
          <h3 className="font-display font-semibold text-sm text-slate-900">M-Pesa Transaction History</h3>
          <p className="text-xs text-slate-500 mt-1">Recent STK Push attempts, including payments awaiting callback or sale reconciliation.</p>
        </div>
        <button type="button" onClick={() => void load()} disabled={loading} className="inline-flex items-center gap-2 rounded-lg border border-slate-300 px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50">
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} /> Refresh
        </button>
      </div>
      {error && <div className="mb-3 rounded-lg border border-red-200 bg-red-50 p-3 text-xs text-red-700">{error}</div>}
      {loading ? (
        <p className="py-5 text-center text-xs text-slate-500">Loading M-Pesa transactions…</p>
      ) : rows.length === 0 ? (
        <p className="py-5 text-center text-xs text-slate-500">No M-Pesa payment attempts found.</p>
      ) : (
        <div className="overflow-x-auto border border-slate-200 rounded-lg">
          <table className="min-w-full text-xs">
            <thead className="bg-slate-50 text-slate-600">
              <tr>
                <th className="px-3 py-2 text-left font-semibold">Date</th>
                <th className="px-3 py-2 text-left font-semibold">Phone</th>
                <th className="px-3 py-2 text-right font-semibold">Amount</th>
                <th className="px-3 py-2 text-left font-semibold">Status</th>
                <th className="px-3 py-2 text-left font-semibold">M-Pesa receipt</th>
                <th className="px-3 py-2 text-left font-semibold">Callback</th>
                <th className="px-3 py-2 text-left font-semibold">Sale</th>
                <th className="px-3 py-2 text-left font-semibold">Checkout request</th>
                <th className="px-3 py-2 text-left font-semibold">Reconciliation</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {rows.map(row => (
                <tr key={row.id} className="text-slate-700">
                  <td className="px-3 py-2 whitespace-nowrap">{dateLabel(row.created_at)}</td>
                  <td className="px-3 py-2 whitespace-nowrap">{row.phone_number}</td>
                  <td className="px-3 py-2 text-right whitespace-nowrap">KSh {Number(row.amount).toLocaleString('en-KE', { minimumFractionDigits: 2 })}</td>
                  <td className="px-3 py-2"><span className={`inline-flex rounded-full px-2 py-1 font-semibold ${statusClass(row.status)}`}>{row.status.replace(/_/g, ' ')}</span>{row.result_description && <p className="mt-1 max-w-xs text-[10px] text-slate-500">{row.result_description}</p>}</td>
                  <td className="px-3 py-2 whitespace-nowrap">{row.mpesa_receipt_number || '—'}</td>
                  <td className="px-3 py-2 whitespace-nowrap">{row.has_callback ? 'Received' : 'Not received'}</td>
                  <td className="px-3 py-2 whitespace-nowrap">{row.sale_id ? 'Created' : 'Not created'}</td>
                  <td className="px-3 py-2"><span className="font-mono text-[10px]">{row.checkout_request_id || 'Not assigned'}</span></td>
                  <td className="px-3 py-2 min-w-56">
                    {row.checkout_request_id && (
                      row.status === 'pending' ||
                      row.status === 'callback_received' ||
                      (row.status === 'succeeded' && !row.has_callback) ||
                      (row.status === 'failed' && row.result_code === 4999)
                    ) ? (
                      <button
                        type="button"
                        onClick={() => void reconcile(row)}
                        disabled={reconcilingId !== null}
                        className="rounded-md border border-slate-300 px-2.5 py-1.5 text-[11px] font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                      >
                        {reconcilingId === row.id ? 'Checking…' : 'Check Safaricom'}
                      </button>
                    ) : (
                      <span className="text-[10px] text-slate-500">{row.checkout_request_id ? 'No query needed' : 'Cannot query without checkout ID'}</span>
                    )}
                    {reconcileMessages[row.id] && (
                      <p className="mt-1 max-w-xs text-[10px] text-slate-500" role="status">{reconcileMessages[row.id]}</p>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="mt-2 text-[10px] text-slate-500">Read-only view. This page does not initiate payments, complete sales, or change stock.</p>
    </div>
  );
}
