import React, { useEffect, useState } from 'react';
import {
  Check,
  CheckCircle2,
  Copy,
  Delete,
  Download,
  Image as ImageIcon,
  Loader2,
  Lock,
  Plus,
  Printer,
  RefreshCw,
  Search,
  Smartphone,
  Sparkles,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { Modal } from '../components/ui/Modal';
import { useToast } from '../components/ui/Toast';
import { formatDateTime, formatMoney, formatQty, isWholeNumberQty } from '../utils/formatters';
import { fetchProductImageViaAi, uploadProductImage } from '../utils/imageUpload';
import { downloadQuotationPdf, printElementById } from '../utils/printReceipt';
import type { CashierShift, Category, Customer, NextShiftFloatInfo, Product, Sale, UnitOfMeasure } from '../types/hims';


export interface IncomingMpesaTransaction {
  id: string;
  source: 'c2b_paybill' | 'c2b_till';
  receiptNumber: string;
  amount: string | number;
  phoneNumber?: string | null;
  accountReference?: string | null;
  transactionTime?: string | null;
  status: string;
  branchId?: string | null;
}

export interface MpesaPosCapabilities {
  stkPushConfigured: boolean;
  paybillC2bActive: boolean;
  shortcode: string | null;
  accountType: 'paybill' | 'till' | null;
  environment: 'sandbox' | 'production' | null;
  stkMissingReason: string | null;
}

export interface MpesaStkSession {
  checkoutRequestId: string;
  accountReference: string;
  phoneNumber: string;
  amount: number;
  status: 'prompting' | 'pending' | 'callback_received' | 'succeeded' | 'failed';
  mpesaReceiptNumber: string | null;
  statusMessage: string;
  hasCallback: boolean;
  fetching: boolean;
}

interface MpesaTransactionPickerModalProps {
  open: boolean;
  onClose: () => void;
  branchId: string;
  currency: string;
  apiFetch: <T>(path: string, opts?: RequestInit) => Promise<T>;
  onSelect: (transaction: IncomingMpesaTransaction) => void;
}

export function MpesaTransactionPickerModal({
  open, onClose, branchId, currency, apiFetch, onSelect,
}: MpesaTransactionPickerModalProps) {
  const [transactions, setTransactions] = useState<IncomingMpesaTransaction[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [searchTerm, setSearchTerm] = useState('');

  const loadTransactions = async () => {
    if (!branchId) {
      setError('Select a branch before loading incoming payments.');
      return;
    }
    setLoading(true);
    setError('');
    try {
      const result = await apiFetch<{ data: IncomingMpesaTransaction[] }>(
        `/mpesa/incoming-transactions?branchId=${encodeURIComponent(branchId)}&status=available`
      );
      setTransactions(result.data || []);
    } catch (err) {
      setError((err as Error)?.message || 'Unable to load incoming M-Pesa payments.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (open) {
      setSearchTerm('');
      loadTransactions();
    }
  }, [open, branchId]);

  const filteredTransactions = transactions.filter((t) => {
    const q = searchTerm.trim().toLowerCase();
    if (!q) return true;
    return (
      t.receiptNumber.toLowerCase().includes(q) ||
      (t.phoneNumber || '').toLowerCase().includes(q) ||
      (t.accountReference || '').toLowerCase().includes(q) ||
      String(t.amount).includes(q)
    );
  });

  return (
    <Modal open={open} onClose={onClose} title="Select Paybill Receipt" subtitle="Only confirmed, unused payments for this business are shown." maxWidth="max-w-2xl">
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="relative flex-1 min-w-[200px]">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              placeholder="Filter by M-Pesa code, phone, or amount..."
              className="w-full rounded-lg border border-slate-300 bg-white pl-8 pr-3 py-1.5 text-xs"
            />
          </div>
          <button type="button" onClick={loadTransactions} disabled={loading} className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50">
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} /> Fetch Latest
          </button>
        </div>
        {error && <p className="rounded-lg border border-red-200 bg-red-50 p-3 text-xs text-red-700">{error}</p>}
        {loading ? (
          <div className="py-10 text-center text-sm text-slate-500">Fetching confirmed M-Pesa payments...</div>
        ) : filteredTransactions.length === 0 ? (
          <div className="rounded-xl border border-dashed border-slate-300 py-10 text-center">
            <p className="text-sm font-semibold text-slate-700">
              {transactions.length === 0 ? 'No available Paybill receipts' : 'No matching Paybill receipts'}
            </p>
            <p className="mt-1 text-xs text-slate-500">
              {transactions.length === 0
                ? 'A payment will appear here after Safaricom confirms it. Click Fetch Latest to check again.'
                : 'Try a different M-Pesa code or phone filter.'}
            </p>
          </div>
        ) : (
          <div className="max-h-[55vh] overflow-auto rounded-lg border border-slate-200">
            <table className="w-full text-left text-xs">
              <thead className="sticky top-0 bg-slate-50 text-slate-500">
                <tr>
                  <th className="px-3 py-2.5">Receipt</th>
                  <th className="px-3 py-2.5">Account Ref.</th>
                  <th className="px-3 py-2.5">Date / Time</th>
                  <th className="px-3 py-2.5 text-right">Amount</th>
                  <th className="px-3 py-2.5"></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredTransactions.map((transaction) => (
                  <tr key={transaction.id} className="hover:bg-teal-50/50">
                    <td className="px-3 py-3">
                      <div className="font-mono font-bold text-slate-900">{transaction.receiptNumber}</div>
                      <div className="mt-0.5 text-[10px] text-slate-500">{transaction.source === 'c2b_till' ? 'Buy Goods Till' : 'Paybill'}</div>
                    </td>
                    <td className="px-3 py-3">
                      <div className="text-slate-700">{transaction.accountReference || '—'}</div>
                      <div className="mt-0.5 text-[10px] text-slate-500">{transaction.phoneNumber || 'Phone masked by Safaricom'}</div>
                    </td>
                    <td className="px-3 py-3 text-slate-600">{transaction.transactionTime ? new Date(transaction.transactionTime).toLocaleString() : '—'}</td>
                    <td className="px-3 py-3 text-right font-mono font-bold text-slate-900">{formatMoney(Number(transaction.amount), currency)}</td>
                    <td className="px-3 py-3 text-right">
                      <button type="button" onClick={() => onSelect(transaction)} className="rounded-lg bg-teal-700 px-3 py-2 font-semibold text-white hover:bg-teal-800">Select</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </Modal>
  );
}

export interface PosCartLine {
  lineId: string;
  product: Product;
  unitId: string;
  quantity: string;
  discount: string;
  customPrice?: string;
  saveMissingPrice?: boolean;
}

export interface PosPaymentLine {
  id: string;
  method: 'cash' | 'mpesa' | 'card' | 'bank_transfer' | 'credit';
  amount: string;
  providerReference: string;
}

export interface SavedPosCart {
  id: string;
  kind: 'draft' | 'suspended';
  label: string;
  savedAt: string;
  customerId: string;
  invoiceDiscount: string;
  notes: string;
  items: Array<{
    productId: string;
    productName: string;
    sku: string;
    unitId: string;
    quantity: string;
    discount: string;
    customPrice?: string;
    saveMissingPrice?: boolean;
  }>;
  totalPreview: number;
}

export type CheckoutMode = 'cash' | 'mpesa' | 'card' | 'credit' | 'multiple';

interface CheckoutModalProps {
  open: boolean;
  mode: CheckoutMode;
  onClose: () => void;
  currency: string;
  grandTotal: number;
  subtotal: number;
  taxTotal: number;
  taxRate: number;
  taxMode: string;
  customers: Customer[];
  selectedCustomerId: string;
  onSelectCustomerId: (id: string) => void;
  canCredit: boolean;
  canDiscount: boolean;
  invoiceDiscount: string;
  onChangeInvoiceDiscount: (val: string) => void;
  notes: string;
  onChangeNotes: (val: string) => void;
  payments: PosPaymentLine[];
  onChangePayments: React.Dispatch<React.SetStateAction<PosPaymentLine[]>>;
  submitting: boolean;
  onConfirmSale: () => Promise<void>;
  selectedIncomingPayment?: IncomingMpesaTransaction | null;
  onChoosePaybillReceipt: () => void;
  mpesaCapabilities?: MpesaPosCapabilities | null;
  stkSession?: MpesaStkSession | null;
  onSendStkPrompt?: () => Promise<void>;
  onFetchStkStatus?: () => Promise<void>;
  onResetStkSession?: () => void;
}

export function PosCheckoutModal({
  open,
  mode,
  onClose,
  currency,
  grandTotal,
  subtotal,
  taxTotal,
  taxRate,
  taxMode,
  customers,
  selectedCustomerId,
  onSelectCustomerId,
  canCredit,
  canDiscount,
  invoiceDiscount,
  onChangeInvoiceDiscount,
  notes,
  onChangeNotes,
  payments,
  onChangePayments,
  submitting,
  onConfirmSale,
  selectedIncomingPayment,
  onChoosePaybillReceipt,
  mpesaCapabilities,
  stkSession,
  onSendStkPrompt,
  onFetchStkStatus,
  onResetStkSession,
}: CheckoutModalProps) {
  const [copiedCode, setCopiedCode] = useState(false);
  const totalTendered = payments.reduce((acc, p) => acc + Math.max(0, Number(p.amount || 0)), 0);
  const change = Math.max(0, totalTendered - grandTotal);
  const balanceDue = Math.max(0, grandTotal - totalTendered);

  const titleByMode: Record<CheckoutMode, string> = {
    cash: 'Cash Payment',
    mpesa: 'M-Pesa Payment',
    card: 'Card Payment',
    credit: 'Post Credit Sale',
    multiple: 'Split / Multiple Payments',
  };

  const selectedCustomer = customers.find((c) => c.id === selectedCustomerId);
  const hasCreditLine = payments.some((p) => p.method === 'credit' && Number(p.amount) > 0);
  const hasMpesaSelected =
    mode === 'mpesa' || payments.some((p) => p.method === 'mpesa' && Number(p.amount) > 0);
  const showMpesaSetupWarning =
    hasMpesaSelected &&
    !selectedIncomingPayment &&
    mpesaCapabilities != null &&
    !mpesaCapabilities.stkPushConfigured;
  const stkActive = Boolean(stkSession && stkSession.status !== 'failed');
  const stkLocked = Boolean(
    stkSession &&
      (stkSession.status === 'prompting' ||
        stkSession.status === 'pending' ||
        stkSession.status === 'callback_received' ||
        stkSession.status === 'succeeded')
  );

  const copyMpesaCode = (code: string) => {
    void navigator.clipboard?.writeText(code);
    setCopiedCode(true);
    window.setTimeout(() => setCopiedCode(false), 1800);
  };

  const addPaymentRow = () => {
    const remaining = Math.max(0, grandTotal - totalTendered);
    onChangePayments((prev) => [
      ...prev,
      {
        id: crypto.randomUUID(),
        method: 'mpesa',
        amount: remaining > 0 ? remaining.toFixed(2) : '',
        providerReference: '',
      },
    ]);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    await onConfirmSale();
  };

  return (
    <Modal
      open={open}
      onClose={() => !submitting && onClose()}
      title={titleByMode[mode]}
      subtitle="Verify amount, reference, and customer before finalizing receipt"
      maxWidth={mode === 'multiple' ? 'max-w-xl' : 'max-w-md'}
    >
      <form onSubmit={handleSubmit} className="space-y-4">
        <div className="bg-slate-50 border border-slate-200 rounded-lg p-3.5 space-y-1.5 text-xs">
          <div className="flex justify-between text-slate-600">
            <span>Subtotal</span>
            <span className="font-mono tabular-nums">{formatMoney(subtotal, currency)}</span>
          </div>
          {canDiscount && mode === 'multiple' && (
            <div className="flex items-center justify-between text-slate-600">
              <span>Invoice Discount</span>
              <input
                type="number"
                step="0.01"
                min="0"
                value={invoiceDiscount}
                onChange={(e) => onChangeInvoiceDiscount(e.target.value)}
                className="w-28 bg-white border border-slate-300 rounded px-2 py-1 text-right font-mono text-xs"
              />
            </div>
          )}
          <div className="flex justify-between text-slate-600">
            <span>
              Tax ({taxRate}% {taxMode})
            </span>
            <span className="font-mono tabular-nums">{formatMoney(taxTotal, currency)}</span>
          </div>
          <div className="flex justify-between text-base font-bold text-slate-900 pt-2 border-t border-slate-200">
            <span>Total Payable</span>
            <span className="font-mono tabular-nums text-teal-800">{formatMoney(grandTotal, currency)}</span>
          </div>
        </div>

        {(hasCreditLine || mode === 'credit') && (
          <div className="space-y-1.5">
            <label className="block text-xs font-medium text-slate-700">
              Credit Customer (Required)
            </label>
            <select
              value={selectedCustomerId}
              onChange={(e) => onSelectCustomerId(e.target.value)}
              className="w-full bg-white border border-slate-300 rounded-lg px-3 py-2 text-xs text-slate-900"
            >
              <option value="">Select customer...</option>
              {customers
                .filter((c) => c.allowCredit)
                .map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name} (Limit: {formatMoney(c.creditLimit, currency)} · Bal:{' '}
                    {formatMoney(c.outstandingBalance, currency)})
                  </option>
                ))}
            </select>
            {selectedCustomer && !selectedCustomer.allowCredit && (
              <p className="text-[11px] text-red-600">
                Selected customer is Cash Only. Pick a credit-enabled customer.
              </p>
            )}
          </div>
        )}

        {mode === 'cash' && payments[0] && (
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <label className="text-xs font-medium text-slate-700">Cash Tendered ({currency})</label>
              <button
                type="button"
                onClick={() =>
                  onChangePayments([{ ...payments[0], method: 'cash', amount: grandTotal.toFixed(2) }])
                }
                className="text-xs font-semibold text-teal-700 hover:text-teal-800"
              >
                Exact Amount
              </button>
            </div>
            <input
              type="number"
              step="0.01"
              min="0"
              autoFocus
              value={payments[0].amount}
              onChange={(e) =>
                onChangePayments([{ ...payments[0], method: 'cash', amount: e.target.value }])
              }
              className="w-full bg-white border border-slate-300 rounded-lg px-3 py-2.5 text-base font-mono font-bold text-right"
            />
            <div className="flex flex-wrap gap-1.5">
              {[100, 200, 500, 1000, 2000, 5000].map((denom) => (
                <button
                  key={denom}
                  type="button"
                  onClick={() => {
                    const current = Number(payments[0]?.amount || 0);
                    const next = current === grandTotal ? denom : current + denom;
                    onChangePayments([{ ...payments[0], method: 'cash', amount: next.toFixed(2) }]);
                  }}
                  className="px-2.5 py-1 text-xs font-mono font-medium bg-slate-100 hover:bg-slate-200 text-slate-800 rounded border border-slate-200"
                >
                  +{denom.toLocaleString()}
                </button>
              ))}
            </div>
          </div>
        )}

        {(mode === 'mpesa' || mode === 'card') && payments[0] && (
          <div className="space-y-3">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Amount ({currency})
                </label>
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  disabled={mode === 'mpesa' && (stkLocked || Boolean(selectedIncomingPayment))}
                  value={payments[0].amount}
                  onChange={(e) =>
                    onChangePayments([{ ...payments[0], amount: e.target.value }])
                  }
                  className="w-full bg-white border border-slate-300 rounded-lg px-3 py-2 text-sm font-mono font-semibold text-right disabled:bg-slate-100"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  {mode === 'mpesa' ? (selectedIncomingPayment ? 'Selected Paybill Receipt' : 'Safaricom Phone Number') : 'Card Approval Ref'}
                </label>
                {mode === 'mpesa' && selectedIncomingPayment ? (
                  <div className="rounded-lg border border-teal-200 bg-teal-50 px-3 py-2">
                    <div className="font-mono text-sm font-bold text-teal-900">{selectedIncomingPayment.receiptNumber}</div>
                    <div className="mt-0.5 text-[11px] text-teal-800">{formatMoney(Number(selectedIncomingPayment.amount), currency)} · confirmed Paybill payment</div>
                  </div>
                ) : (
                  <input
                    type={mode === 'mpesa' ? 'tel' : 'text'}
                    autoFocus
                    disabled={mode === 'mpesa' && stkLocked}
                    placeholder={mode === 'mpesa' ? '0712345678' : 'e.g. AUTH-4920'}
                    value={payments[0].providerReference}
                    onChange={(e) =>
                      onChangePayments([{ ...payments[0], providerReference: e.target.value }])
                    }
                    className="w-full bg-white border border-slate-300 rounded-lg px-3 py-2 text-sm font-mono disabled:bg-slate-100"
                  />
                )}
              </div>
            </div>

            {mode === 'mpesa' && (
              <div className="flex flex-wrap items-center justify-between gap-2">
                <button
                  type="button"
                  disabled={stkLocked || submitting}
                  onClick={onChoosePaybillReceipt}
                  className="text-xs font-semibold text-teal-700 hover:text-teal-900 disabled:opacity-50"
                >
                  {selectedIncomingPayment ? 'Change Paybill receipt' : 'Or select a confirmed Paybill receipt'}
                </button>
                {!selectedIncomingPayment && !stkActive && onSendStkPrompt && (
                  <button
                    type="button"
                    disabled={
                      submitting ||
                      Boolean(mpesaCapabilities && !mpesaCapabilities.stkPushConfigured) ||
                      !payments[0].providerReference.trim() ||
                      Number(payments[0].amount) < 1
                    }
                    onClick={() => void onSendStkPrompt()}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-teal-700 hover:bg-teal-800 disabled:bg-slate-300 px-3 py-1.5 text-xs font-semibold text-white"
                  >
                    <Smartphone className="w-3.5 h-3.5" />
                    Send STK Prompt &amp; Fetch Code
                  </button>
                )}
              </div>
            )}
          </div>
        )}

        {mode === 'multiple' && (
          <div className="space-y-2.5">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-slate-800">Payment Lines</span>
              <button
                type="button"
                onClick={addPaymentRow}
                className="inline-flex items-center gap-1 text-xs font-medium text-teal-700 hover:text-teal-800"
              >
                <Plus className="w-3.5 h-3.5" />
                Add Payment Method
              </button>
            </div>
            {payments.map((p) => (
              <div key={p.id} className="grid grid-cols-12 gap-2 items-center">
                <div className="col-span-4">
                  <select
                    value={p.method}
                    disabled={p.method === 'mpesa' && stkLocked}
                    onChange={(e) =>
                      onChangePayments((prev) =>
                        prev.map((row) =>
                          row.id === p.id
                            ? { ...row, method: e.target.value as PosPaymentLine['method'] }
                            : row
                        )
                      )
                    }
                    className="w-full bg-slate-50 border border-slate-300 rounded-lg px-2 py-2 text-xs text-slate-900 disabled:opacity-60"
                  >
                    <option value="cash">Cash</option>
                    <option value="mpesa">M-Pesa</option>
                    <option value="card">Card</option>
                    <option value="bank_transfer">Bank Transfer</option>
                    {canCredit && <option value="credit">Customer Credit</option>}
                  </select>
                </div>
                <div className="col-span-4">
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    disabled={p.method === 'mpesa' && (stkLocked || Boolean(selectedIncomingPayment))}
                    placeholder="Amount"
                    value={p.amount}
                    onChange={(e) =>
                      onChangePayments((prev) =>
                        prev.map((row) => (row.id === p.id ? { ...row, amount: e.target.value } : row))
                      )
                    }
                    className="w-full bg-white border border-slate-300 rounded-lg px-2.5 py-2 text-xs font-mono text-right disabled:bg-slate-100"
                  />
                </div>
                <div className="col-span-3">
                  <input
                    type="text"
                    disabled={p.method === 'mpesa' && (stkLocked || Boolean(selectedIncomingPayment))}
                    placeholder={p.method === 'mpesa' ? '07... phone' : 'Ref #'}
                    value={
                      p.method === 'mpesa' && selectedIncomingPayment
                        ? selectedIncomingPayment.receiptNumber
                        : p.providerReference
                    }
                    onChange={(e) =>
                      onChangePayments((prev) =>
                        prev.map((row) =>
                          row.id === p.id ? { ...row, providerReference: e.target.value } : row
                        )
                      )
                    }
                    className="w-full bg-white border border-slate-300 rounded-lg px-2 py-2 text-xs font-mono disabled:bg-slate-100"
                  />
                </div>
                <div className="col-span-1 text-right">
                  {payments.length > 1 && (
                    <button
                      type="button"
                      disabled={p.method === 'mpesa' && stkLocked}
                      onClick={() => onChangePayments((prev) => prev.filter((row) => row.id !== p.id))}
                      className="text-slate-400 hover:text-red-600 p-1 disabled:opacity-40"
                      aria-label="Remove payment"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
                {p.method === 'mpesa' && (
                  <div className="col-span-12 -mt-1 flex flex-wrap items-center justify-between gap-2">
                    <button type="button" disabled={stkLocked} onClick={onChoosePaybillReceipt} className="text-[11px] font-semibold text-teal-700 hover:text-teal-900 disabled:opacity-50">
                      {selectedIncomingPayment ? `Paybill receipt: ${selectedIncomingPayment.receiptNumber} · Change receipt` : 'Select confirmed Paybill receipt (or enter phone for STK Push)'}
                    </button>
                    {!selectedIncomingPayment && !stkActive && onSendStkPrompt && (
                      <button
                        type="button"
                        disabled={
                          submitting ||
                          Boolean(mpesaCapabilities && !mpesaCapabilities.stkPushConfigured) ||
                          !p.providerReference.trim() ||
                          Number(p.amount) < 1
                        }
                        onClick={() => void onSendStkPrompt()}
                        className="inline-flex items-center gap-1 rounded bg-teal-700 hover:bg-teal-800 disabled:bg-slate-300 px-2.5 py-1 text-[11px] font-semibold text-white"
                      >
                        <Smartphone className="w-3 h-3" />
                        Prompt &amp; Fetch Code
                      </button>
                    )}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}

        {hasMpesaSelected && !selectedIncomingPayment && stkSession && (
          <div
            className={`rounded-lg border p-3 text-xs space-y-2 ${
              stkSession.status === 'failed'
                ? 'border-red-200 bg-red-50 text-red-900'
                : stkSession.mpesaReceiptNumber
                  ? 'border-emerald-200 bg-emerald-50 text-emerald-950'
                  : 'border-sky-200 bg-sky-50 text-sky-950'
            }`}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 font-semibold">
                {stkSession.status === 'failed' ? (
                  <span>M-Pesa Prompt Failed</span>
                ) : stkSession.mpesaReceiptNumber ? (
                  <>
                    <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" />
                    <span>M-Pesa Payment Confirmed</span>
                  </>
                ) : (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin text-sky-700 shrink-0" />
                    <span>Waiting for Customer PIN ({stkSession.phoneNumber})</span>
                  </>
                )}
              </div>
              <div className="flex items-center gap-2">
                {stkSession.status !== 'failed' &&
                  !(stkSession.status === 'succeeded' && stkSession.hasCallback && stkSession.mpesaReceiptNumber) &&
                  onFetchStkStatus && (
                    <button
                      type="button"
                      disabled={stkSession.fetching}
                      onClick={() => void onFetchStkStatus()}
                      className="inline-flex items-center gap-1 rounded border border-slate-300 bg-white px-2.5 py-1 text-[11px] font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-50"
                    >
                      <RefreshCw className={`w-3 h-3 ${stkSession.fetching ? 'animate-spin' : ''}`} />
                      {stkSession.fetching ? 'Fetching...' : 'Fetch M-Pesa Code'}
                    </button>
                  )}
                {onResetStkSession && !submitting && (
                  <button
                    type="button"
                    onClick={onResetStkSession}
                    className="text-[11px] font-semibold underline hover:opacity-80"
                  >
                    {stkSession.status === 'failed' ? 'Try Again' : 'Reset'}
                  </button>
                )}
              </div>
            </div>

            {stkSession.mpesaReceiptNumber ? (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-emerald-300 bg-white px-3 py-2">
                <div>
                  <div className="text-[10px] uppercase tracking-wider text-slate-500 font-semibold">
                    Fetched M-Pesa Transaction Code
                  </div>
                  <div className="font-mono text-base font-bold tracking-wider text-emerald-800">
                    {stkSession.mpesaReceiptNumber}
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <span className="font-mono text-xs font-semibold text-slate-700">
                    {formatMoney(stkSession.amount, currency)}
                  </span>
                  <button
                    type="button"
                    onClick={() => copyMpesaCode(stkSession.mpesaReceiptNumber!)}
                    className="inline-flex items-center gap-1 rounded border border-slate-200 bg-slate-50 px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-100"
                  >
                    {copiedCode ? <Check className="w-3 h-3 text-emerald-700" /> : <Copy className="w-3 h-3" />}
                    {copiedCode ? 'Copied' : 'Copy'}
                  </button>
                </div>
              </div>
            ) : null}

            <p className="text-[11px] leading-relaxed opacity-90">{stkSession.statusMessage}</p>
          </div>
        )}

        {showMpesaSetupWarning && (
          <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
            <div className="font-semibold">M-Pesa STK Push Not Configured</div>
            <p className="mt-0.5 text-[11px] leading-relaxed">
              {mpesaCapabilities?.paybillC2bActive
                ? 'STK Push is not configured, but Paybill receipts are active. Select a confirmed Paybill receipt to complete this M-Pesa payment.'
                : mpesaCapabilities?.stkMissingReason ||
                  'This business has not configured its own Daraja credentials yet. Ask an administrator to configure Paybill/Till credentials in Settings → M-Pesa Paybill / Till Integration.'}
            </p>
          </div>
        )}

        <div className="flex items-center justify-between text-xs pt-1 border-t border-slate-100">
          <span className="text-slate-600">
            Tendered:{' '}
            <strong className="font-mono tabular-nums text-slate-900">
              {formatMoney(totalTendered, currency)}
            </strong>
          </span>
          {change > 0 ? (
            <span className="text-emerald-700 font-bold font-mono tabular-nums text-sm">
              Change: {formatMoney(change, currency)}
            </span>
          ) : (
            <span
              className={`font-mono tabular-nums font-semibold ${
                balanceDue > 0 ? 'text-amber-700' : 'text-emerald-700'
              }`}
            >
              {balanceDue > 0 ? `Remaining: ${formatMoney(balanceDue, currency)}` : 'Balanced'}
            </span>
          )}
        </div>

        <input
          type="text"
          value={notes}
          onChange={(e) => onChangeNotes(e.target.value)}
          placeholder="Optional receipt note / LPO / vehicle reg"
          className="w-full bg-slate-50 border border-slate-300 rounded-lg px-3 py-2 text-xs"
        />

        <div className="flex items-center justify-end gap-2 pt-2">
          <button
            type="button"
            disabled={submitting}
            onClick={onClose}
            className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={submitting || totalTendered <= 0 || showMpesaSetupWarning}
            className="inline-flex items-center gap-1.5 px-5 py-2 text-xs font-semibold text-white bg-emerald-700 hover:bg-emerald-800 disabled:bg-slate-300 rounded-lg"
          >
            <CheckCircle2 className="w-4 h-4" />
            {submitting ? 'Finalizing...' : `Complete Sale · ${formatMoney(grandTotal, currency)}`}
          </button>
        </div>
      </form>
    </Modal>
  );
}

interface QuickCustomerModalProps {
  open: boolean;
  onClose: () => void;
  canCredit: boolean;
  apiFetch: <T>(path: string, opts?: RequestInit) => Promise<T>;
  onCreated: (customer: Customer) => void;
  showToast: (msg: string, type?: 'success' | 'error') => void;
}

export function QuickCustomerModal({
  open,
  onClose,
  canCredit,
  apiFetch,
  onCreated,
  showToast,
}: QuickCustomerModalProps) {
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [allowCredit, setAllowCredit] = useState(false);
  const [creditLimit, setCreditLimit] = useState('0');
  const [saving, setSaving] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    setSaving(true);
    try {
      const res = await apiFetch<{ data: Customer }>('/customers', {
        method: 'POST',
        body: JSON.stringify({
          name: name.trim(),
          phone: phone.trim() || null,
          email: email.trim() || null,
          allowCredit: canCredit ? allowCredit : false,
          creditLimit: canCredit && allowCredit ? creditLimit : '0.00',
        }),
      });
      showToast(`Customer "${res.data.name}" added.`);
      setName('');
      setPhone('');
      setEmail('');
      setAllowCredit(false);
      setCreditLimit('0');
      onCreated(res.data);
      onClose();
    } catch (err: unknown) {
      showToast((err as Error)?.message || 'Failed to add customer.', 'error');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal open={open} onClose={onClose} title="Quick Add Customer" maxWidth="max-w-md">
      <form onSubmit={handleSubmit} className="space-y-3.5 text-xs">
        <div>
          <label className="block font-medium text-slate-700 mb-1">Customer / Contractor Name *</label>
          <input
            type="text"
            required
            autoFocus
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="e.g., Kamau Builders Ltd"
            className="w-full bg-white border border-slate-300 rounded-lg px-3 py-2 text-xs"
          />
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="block font-medium text-slate-700 mb-1">Phone Number</label>
            <input
              type="text"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              placeholder="+254 7..."
              className="w-full bg-white border border-slate-300 rounded-lg px-3 py-2 text-xs"
            />
          </div>
          <div>
            <label className="block font-medium text-slate-700 mb-1">Email (Optional)</label>
            <input
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="w-full bg-white border border-slate-300 rounded-lg px-3 py-2 text-xs"
            />
          </div>
        </div>
        {canCredit && (
          <div className="pt-1 space-y-2 border-t border-slate-100">
            <label className="inline-flex items-center gap-2 font-medium text-slate-800 cursor-pointer">
              <input
                type="checkbox"
                checked={allowCredit}
                onChange={(e) => setAllowCredit(e.target.checked)}
                className="rounded border-slate-300 text-teal-700"
              />
              Allow Credit Account
            </label>
            {allowCredit && (
              <div>
                <label className="block font-medium text-slate-700 mb-1">Credit Limit</label>
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  value={creditLimit}
                  onChange={(e) => setCreditLimit(e.target.value)}
                  className="w-full bg-white border border-slate-300 rounded-lg px-3 py-2 text-xs font-mono"
                />
              </div>
            )}
          </div>
        )}
        <div className="flex justify-end gap-2 pt-2">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 font-medium text-slate-700 bg-white border border-slate-300 rounded-lg"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={saving}
            className="px-4 py-2 font-semibold text-white bg-teal-700 hover:bg-teal-800 rounded-lg"
          >
            {saving ? 'Saving...' : 'Save & Select'}
          </button>
        </div>
      </form>
    </Modal>
  );
}

interface QuickProductModalProps {
  open: boolean;
  onClose: () => void;
  activeBranchId: string;
  categories: Category[];
  units: UnitOfMeasure[];
  apiFetch: <T>(path: string, opts?: RequestInit) => Promise<T>;
  onCreated: (product: Product) => Promise<void> | void;
  showToast: (msg: string, type?: 'success' | 'error') => void;
}

export function QuickProductModal({
  open,
  onClose,
  activeBranchId,
  categories,
  units,
  apiFetch,
  onCreated,
  showToast,
}: QuickProductModalProps) {
  const [name, setName] = useState('');
  const [sku, setSku] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [baseUnitId, setBaseUnitId] = useState('');
  const [purchaseCost, setPurchaseCost] = useState('0');
  const [sellingPrice, setSellingPrice] = useState('');
  const [openingQty, setOpeningQty] = useState('10');
  const [allowDecimalQuantity, setAllowDecimalQuantity] = useState(true);
  const [imageUrl, setImageUrl] = useState<string | null>(null);
  const [uploadingImage, setUploadingImage] = useState(false);
  const [fetchingAiImage, setFetchingAiImage] = useState(false);
  const [saving, setSaving] = useState(false);
  const [hasAltUnit, setHasAltUnit] = useState(false);
  const [altUnitId, setAltUnitId] = useState('');
  const [altBaseFactor, setAltBaseFactor] = useState('1');
  const [altSellingPrice, setAltSellingPrice] = useState('');

  useEffect(() => {
    if (open && !baseUnitId && units.length > 0) {
      const pcs = units.find((u) => u.code === 'PCS') || units[0];
      setBaseUnitId(pcs.id);
    }
  }, [open, baseUnitId, units]);

  const handleImagePick = async (file: File | undefined) => {
    if (!file) return;
    setUploadingImage(true);
    try {
      const uploadedUrl = await uploadProductImage(file, apiFetch);
      setImageUrl(uploadedUrl);
      showToast('Reference image uploaded.');
    } catch (err: unknown) {
      showToast((err as Error)?.message || 'Failed to upload image.', 'error');
    } finally {
      setUploadingImage(false);
    }
  };

  const handleFetchAiImage = async () => {
    if (!name.trim()) {
      showToast('Enter a product name first so AI knows what image to find.', 'error');
      return;
    }
    setFetchingAiImage(true);
    try {
      const catName = categories.find((c) => c.id === categoryId)?.name;
      const result = await fetchProductImageViaAi(
        { productName: name.trim(), sku: sku.trim() || undefined, categoryName: catName },
        apiFetch
      );
      setImageUrl(result.imageUrl);
      showToast('Fetched product image with AI.');
    } catch (err: unknown) {
      showToast((err as Error)?.message || 'Failed to fetch image with AI.', 'error');
    } finally {
      setFetchingAiImage(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || !baseUnitId || !sellingPrice) return;
    if (!allowDecimalQuantity && Number(openingQty || 0) > 0 && !isWholeNumberQty(openingQty)) {
      showToast('Opening stock must be a whole number when decimal quantities are disabled.', 'error');
      return;
    }
    setSaving(true);
    try {
      const generatedSku =
        sku.trim().toUpperCase() ||
        `${name
          .trim()
          .toUpperCase()
          .replace(/[^A-Z0-9]+/g, '')
          .slice(0, 6)}-${String(Date.now()).slice(-4)}`;
      const altUnitsPayload =
        hasAltUnit && altUnitId && altUnitId !== baseUnitId && Number(altBaseFactor) > 0
          ? [
              {
                unitId: altUnitId,
                baseFactor: Number(altBaseFactor).toFixed(2),
                sellingPrice: Number(altSellingPrice || Number(sellingPrice) * Number(altBaseFactor)).toFixed(2),
              },
            ]
          : [];
      const res = await apiFetch<{ data: Product }>('/products', {
        method: 'POST',
        body: JSON.stringify({
          sku: generatedSku,
          name: name.trim(),
          categoryId: categoryId || null,
          baseUnitId,
          purchaseCost: Number(purchaseCost || 0).toFixed(2),
          sellingPrice: Number(sellingPrice || 0).toFixed(2),
          reorderThreshold: allowDecimalQuantity ? '5.00' : '5',
          allowDecimalQuantity,
          imageUrl,
          taxable: true,
          altUnits: altUnitsPayload,
          openingStock: activeBranchId
            ? [
                {
                  branchId: activeBranchId,
                  quantity: allowDecimalQuantity
                    ? Number(openingQty || 0).toFixed(2)
                    : String(Math.round(Number(openingQty || 0))),
                },
              ]
            : [],
        }),
      });
      showToast(`Product "${res.data.name}" created.`);
      setName('');
      setSku('');
      setSellingPrice('');
      setAllowDecimalQuantity(true);
      setImageUrl(null);
      setHasAltUnit(false);
      setAltUnitId('');
      setAltBaseFactor('1');
      setAltSellingPrice('');
      await onCreated(res.data);
      onClose();
    } catch (err: unknown) {
      showToast((err as Error)?.message || 'Failed to add product.', 'error');
    } finally {
      setSaving(false);
    }
  };

  const baseUnitCode = units.find((u) => u.id === baseUnitId)?.code || 'BASE';
  const altUnitOptions = units.filter((u) => u.id !== baseUnitId);

  return (
    <Modal open={open} onClose={onClose} title="Quick Add Hardware Product" maxWidth="max-w-md">
      <form onSubmit={handleSubmit} className="space-y-3.5 text-xs">
        <div>
          <label className="block font-medium text-slate-700 mb-1">Product Name *</label>
          <input
            type="text"
            required
            autoFocus
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="e.g., PPR Elbow 25mm"
            className="w-full bg-white border border-slate-300 rounded-lg px-3 py-2 text-xs"
          />
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="block font-medium text-slate-700 mb-1">SKU (Auto if blank)</label>
            <input
              type="text"
              value={sku}
              onChange={(e) => setSku(e.target.value)}
              placeholder="Optional"
              className="w-full bg-white border border-slate-300 rounded-lg px-3 py-2 text-xs font-mono uppercase"
            />
          </div>
          <div>
            <label className="block font-medium text-slate-700 mb-1">Base Unit *</label>
            <select
              required
              value={baseUnitId}
              onChange={(e) => {
                const nextId = e.target.value;
                setBaseUnitId(nextId);
                if (altUnitId === nextId) setAltUnitId('');
              }}
              className="w-full bg-white border border-slate-300 rounded-lg px-3 py-2 text-xs"
            >
              {units.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.code} · {u.name}
                </option>
              ))}
            </select>
          </div>
        </div>
        <div className="grid grid-cols-3 gap-3">
          <div>
            <label className="block font-medium text-slate-700 mb-1">Cost</label>
            <input
              type="number"
              step="0.01"
              min="0"
              value={purchaseCost}
              onChange={(e) => setPurchaseCost(e.target.value)}
              className="w-full bg-white border border-slate-300 rounded-lg px-3 py-2 text-xs font-mono"
            />
          </div>
          <div>
            <label className="block font-medium text-slate-700 mb-1">Selling Price *</label>
            <input
              type="number"
              step="0.01"
              min="0.01"
              required
              value={sellingPrice}
              onChange={(e) => setSellingPrice(e.target.value)}
              className="w-full bg-white border border-slate-300 rounded-lg px-3 py-2 text-xs font-mono"
            />
          </div>
          <div>
            <label className="block font-medium text-slate-700 mb-1">Opening Stock</label>
            <input
              type="number"
              step={allowDecimalQuantity ? '0.01' : '1'}
              min="0"
              value={openingQty}
              onChange={(e) => setOpeningQty(e.target.value)}
              className="w-full bg-white border border-slate-300 rounded-lg px-3 py-2 text-xs font-mono"
            />
          </div>
        </div>
        <div>
          <label className="block font-medium text-slate-700 mb-1">Category</label>
          <select
            value={categoryId}
            onChange={(e) => setCategoryId(e.target.value)}
            className="w-full bg-white border border-slate-300 rounded-lg px-3 py-2 text-xs"
          >
            <option value="">Uncategorized</option>
            {categories.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </div>
        <div className="border border-slate-200 rounded-lg p-2.5 bg-slate-50/70">
          <label className="inline-flex items-start gap-2 font-medium text-slate-700 cursor-pointer">
            <input
              type="checkbox"
              checked={allowDecimalQuantity}
              onChange={(e) => setAllowDecimalQuantity(e.target.checked)}
              className="mt-0.5 rounded border-slate-300 text-teal-700"
            />
            <span>
              <span className="block">Allow decimal quantities</span>
              <span className="block text-[11px] font-normal text-slate-500">
                Uncheck for whole-unit products like tanks, doors, or machines so quantities stay whole numbers.
              </span>
            </span>
          </label>
        </div>
        <div className="border border-slate-200 rounded-lg p-2.5 bg-slate-50/70 space-y-2">
          <div className="flex items-center justify-between">
            <label className="inline-flex items-center gap-2 font-medium text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={hasAltUnit}
                onChange={(e) => {
                  const checked = e.target.checked;
                  setHasAltUnit(checked);
                  if (checked && !altUnitId && altUnitOptions[0]) {
                    setAltUnitId(altUnitOptions[0].id);
                  }
                }}
                className="rounded border-slate-300 text-teal-700"
              />
              Also sell in a convertible unit (e.g. Box, Roll, Pack)
            </label>
          </div>
          {hasAltUnit && (
            <div className="grid grid-cols-3 gap-2 pt-1">
              <div>
                <label className="block text-[11px] text-slate-600 mb-1">Alt Unit</label>
                <select
                  value={altUnitId}
                  onChange={(e) => setAltUnitId(e.target.value)}
                  className="w-full bg-white border border-slate-300 rounded px-2 py-1.5 text-xs"
                >
                  {altUnitOptions.map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.code}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-[11px] text-slate-600 mb-1">Qty in {baseUnitCode}</label>
                <input
                  type="number"
                  step="0.01"
                  min="0.01"
                  value={altBaseFactor}
                  onChange={(e) => setAltBaseFactor(e.target.value)}
                  className="w-full bg-white border border-slate-300 rounded px-2 py-1.5 text-xs font-mono"
                />
              </div>
              <div>
                <label className="block text-[11px] text-slate-600 mb-1">Unit Price</label>
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  placeholder={
                    sellingPrice && Number(altBaseFactor) > 0
                      ? (Number(sellingPrice) * Number(altBaseFactor)).toFixed(2)
                      : '0.00'
                  }
                  value={altSellingPrice}
                  onChange={(e) => setAltSellingPrice(e.target.value)}
                  className="w-full bg-white border border-slate-300 rounded px-2 py-1.5 text-xs font-mono"
                />
              </div>
            </div>
          )}
        </div>
        <div className="flex items-center justify-between gap-3 p-2.5 bg-slate-50 border border-slate-200 rounded-lg">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-10 h-10 rounded border border-slate-200 bg-white overflow-hidden flex items-center justify-center shrink-0">
              {imageUrl ? (
                <img src={imageUrl} alt="Product preview" className="w-full h-full object-cover" />
              ) : (
                <ImageIcon className="w-4 h-4 text-slate-300" />
              )}
            </div>
            <span className="text-[11px] text-slate-600 truncate">
              {imageUrl ? 'Reference image attached' : 'Reference image (optional)'}
            </span>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              disabled={fetchingAiImage || uploadingImage}
              onClick={() => void handleFetchAiImage()}
              className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium text-indigo-700 bg-white border border-indigo-300 hover:bg-indigo-50 disabled:opacity-60 rounded"
            >
              <Sparkles className="w-3 h-3" />
              {fetchingAiImage ? 'Fetching...' : 'Fetch AI'}
            </button>
            <label className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium text-teal-800 bg-white border border-teal-300 hover:bg-teal-50 rounded cursor-pointer">
              <Upload className="w-3 h-3" />
              {uploadingImage ? 'Uploading...' : imageUrl ? 'Change' : 'Upload'}
              <input
                type="file"
                accept="image/jpeg,image/png,image/webp,image/gif"
                disabled={uploadingImage || fetchingAiImage}
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  e.target.value = '';
                  void handleImagePick(file);
                }}
                className="hidden"
              />
            </label>
            {imageUrl && (
              <button
                type="button"
                onClick={() => setImageUrl(null)}
                className="p-1 text-slate-400 hover:text-red-600"
                aria-label="Remove image"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>
        <div className="flex justify-end gap-2 pt-2">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 font-medium text-slate-700 bg-white border border-slate-300 rounded-lg"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={saving}
            className="px-4 py-2 font-semibold text-white bg-teal-700 hover:bg-teal-800 rounded-lg"
          >
            {saving ? 'Saving...' : 'Create & Add to Cart'}
          </button>
        </div>
      </form>
    </Modal>
  );
}

interface RecentSalesModalProps {
  open: boolean;
  filter: 'all' | 'mpesa';
  onClose: () => void;
  sales: Sale[];
  loading: boolean;
  currency: string;
  timezone: string;
  onSelectReceipt: (sale: Sale) => void;
}

export function RecentSalesModal({
  open,
  filter,
  onClose,
  sales,
  loading,
  currency,
  timezone,
  onSelectReceipt,
}: RecentSalesModalProps) {
  const rows =
    filter === 'mpesa'
      ? sales.filter((s) => s.payments?.some((p) => p.method === 'mpesa'))
      : sales;

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={filter === 'mpesa' ? 'Recent M-Pesa Transactions' : 'Recent POS Transactions'}
      subtitle="Click any transaction to preview or reprint its receipt"
      maxWidth="max-w-3xl"
    >
      {loading ? (
        <div className="py-10 text-center text-xs text-slate-500">Loading recent transactions...</div>
      ) : rows.length === 0 ? (
        <div className="py-10 text-center text-xs text-slate-500">
          No {filter === 'mpesa' ? 'M-Pesa ' : ''}sales recorded yet.
        </div>
      ) : (
        <div className="max-h-[420px] overflow-y-auto border border-slate-200 rounded-lg">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 border-b border-slate-200 text-slate-500 sticky top-0">
              <tr>
                <th className="px-3 py-2.5 font-medium">Receipt</th>
                <th className="px-3 py-2.5 font-medium">Date</th>
                <th className="px-3 py-2.5 font-medium">Customer</th>
                <th className="px-3 py-2.5 font-medium">Payment</th>
                <th className="px-3 py-2.5 font-medium text-right">Total</th>
                <th className="px-3 py-2.5 font-medium text-right">Receipt</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {rows.slice(0, 40).map((sale) => (
                <tr key={sale.id} className="hover:bg-slate-50">
                  <td className="px-3 py-2.5 font-mono font-semibold text-slate-900">
                    {sale.receiptNumber}
                  </td>
                  <td className="px-3 py-2.5 font-mono text-slate-600">
                    {formatDateTime(sale.createdAt, timezone)}
                  </td>
                  <td className="px-3 py-2.5 text-slate-800">
                    {sale.customer?.name || 'Walk-In Customer'}
                  </td>
                  <td className="px-3 py-2.5 text-slate-600">
                    {sale.payments
                      ?.map(
                        (p) =>
                          `${p.method.toUpperCase()}${
                            p.providerReference ? ` (${p.providerReference})` : ''
                          }`
                      )
                      .join(', ')}
                  </td>
                  <td className="px-3 py-2.5 text-right font-mono tabular-nums font-semibold text-slate-900">
                    {formatMoney(sale.grandTotal, currency)}
                  </td>
                  <td className="px-3 py-2.5 text-right">
                    <button
                      type="button"
                      onClick={() => onSelectReceipt(sale)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium text-teal-700 border border-teal-200 bg-teal-50 hover:bg-teal-100 rounded"
                    >
                      <Printer className="w-3 h-3" />
                      Receipt
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Modal>
  );
}

interface SavedCartsModalProps {
  open: boolean;
  onClose: () => void;
  savedCarts: SavedPosCart[];
  currency: string;
  onResumeCart: (saved: SavedPosCart) => void;
  onDeleteCart: (id: string) => void;
}

export function SavedCartsModal({
  open,
  onClose,
  savedCarts,
  currency,
  onResumeCart,
  onDeleteCart,
}: SavedCartsModalProps) {
  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Suspended & Draft Sales"
      subtitle="Resume a held counter sale or saved draft back into the POS cart"
      maxWidth="max-w-2xl"
    >
      {savedCarts.length === 0 ? (
        <div className="py-10 text-center text-xs text-slate-500">
          No suspended or draft sales saved right now.
        </div>
      ) : (
        <div className="space-y-2.5 max-h-[420px] overflow-y-auto">
          {savedCarts.map((sc) => (
            <div
              key={sc.id}
              className="flex items-center justify-between gap-3 p-3.5 border border-slate-200 rounded-lg bg-slate-50"
            >
              <div className="min-w-0">
                <div className="flex items-center gap-2 text-xs font-semibold text-slate-900">
                  <span
                    className={`uppercase text-[10px] font-mono px-1.5 py-0.5 rounded ${
                      sc.kind === 'suspended'
                        ? 'bg-amber-100 text-amber-800'
                        : 'bg-sky-100 text-sky-800'
                    }`}
                  >
                    {sc.kind}
                  </span>
                  <span className="truncate">{sc.label}</span>
                </div>
                <div className="text-[11px] text-slate-500 mt-0.5 font-mono">
                  {sc.items.length} line{sc.items.length === 1 ? '' : 's'} ·{' '}
                  {formatMoney(sc.totalPreview, currency)} ·{' '}
                  {new Date(sc.savedAt).toLocaleString()}
                </div>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => onDeleteCart(sc.id)}
                  className="p-2 text-slate-400 hover:text-red-600 rounded-lg hover:bg-white"
                  title="Discard"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => onResumeCart(sc)}
                  className="px-3 py-1.5 text-xs font-semibold text-white bg-teal-700 hover:bg-teal-800 rounded-lg"
                >
                  Resume Cart
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </Modal>
  );
}

interface QuotationModalProps {
  open: boolean;
  onClose: () => void;
  tenantName: string;
  tenantAddress?: string | null;
  tenantPhone?: string | null;
  currency: string;
  customerName: string;
  savedQuoteNumber?: string | null;
  savingStatus?: 'draft' | 'active' | null;
  onSaveToDatabase?: (status: 'draft' | 'active') => Promise<void>;
  lines: Array<{
    lineId: string;
    name: string;
    sku: string;
    unitCode: string;
    quantity: number;
    unitPrice: number;
    discount: number;
    lineTotal: number;
  }>;
  subtotal: number;
  discountTotal: number;
  taxTotal: number;
  grandTotal: number;
}

export function QuotationModal({
  open,
  onClose,
  tenantName,
  tenantAddress,
  tenantPhone,
  currency,
  customerName,
  savedQuoteNumber,
  savingStatus,
  onSaveToDatabase,
  lines,
  subtotal,
  discountTotal,
  taxTotal,
  grandTotal,
}: QuotationModalProps) {
  const { showToast } = useToast();
  const quoteRef =
    savedQuoteNumber ||
    `QT-${new Date().toISOString().slice(2, 10).replace(/-/g, '')}-${String(lines.length).padStart(
      2,
      '0'
    )}`;

  const businessTitle = (tenantName || 'BENTOS HARDWARE').toUpperCase();
  const titleWords = businessTitle.split(/[^A-Za-z0-9]+/).filter(Boolean);
  const monogram =
    titleWords.length >= 2
      ? `${titleWords[0][0]}${titleWords[1][0]}`
      : titleWords.length === 1 && titleWords[0].length >= 2
        ? titleWords[0].slice(0, 2)
        : 'BH';

  const handleDownloadQuotePdf = () => {
    downloadQuotationPdf({
      quoteRef,
      tenantName,
      tenantAddress,
      tenantPhone,
      currency,
      customerName,
      lines,
      subtotal,
      discountTotal,
      taxTotal,
      grandTotal,
    });
    showToast(`Downloaded ${quoteRef}.pdf`);
  };

  const handlePrintQuotation = () => {
    printElementById('printable-quotation', {
      title: `Quotation ${quoteRef}`,
      thermal: false,
      onPrintBlocked: () => {
        handleDownloadQuotePdf();
        showToast(
          'Browser preview blocked the print dialog — downloaded printable Quotation PDF instead.'
        );
      },
    });
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={`Customer Quotation · ${quoteRef}`}
      subtitle="Proforma estimate (does not deduct inventory until finalized to a sale)"
      maxWidth="max-w-xl"
    >
      <div
        id="printable-quotation"
        style={{ WebkitPrintColorAdjust: 'exact', printColorAdjust: 'exact' }}
        className="relative overflow-hidden border border-slate-200 rounded-lg p-5 bg-white text-xs space-y-4"
      >
        <div
          aria-hidden="true"
          className="pointer-events-none select-none absolute inset-0 z-0 flex flex-col items-center justify-center overflow-hidden"
        >
          <div className="-rotate-24 flex flex-col items-center justify-center rounded-full border-2 border-dashed border-slate-900/[0.08] w-36 h-36">
            <div className="rounded-full border border-slate-900/[0.07] w-32 h-32 flex flex-col items-center justify-center text-center px-2">
              <span className="font-mono text-2xl font-black tracking-widest text-slate-900/[0.1] leading-none">
                {monogram}
              </span>
              <span className="mt-1 text-[8px] font-bold tracking-[0.18em] uppercase text-slate-900/[0.09]">
                {businessTitle}
              </span>
              <span className="mt-0.5 font-mono text-[7px] font-semibold tracking-wider text-slate-900/[0.08]">
                {quoteRef}
              </span>
            </div>
          </div>
        </div>

        <div className="relative z-10 space-y-4">
          <div className="flex items-start justify-between border-b border-slate-200 pb-3">
            <div>
              <div className="font-bold text-sm text-slate-900 uppercase">{tenantName}</div>
              {tenantAddress && <div className="text-slate-600">{tenantAddress}</div>}
              {tenantPhone && <div className="text-slate-600">{tenantPhone}</div>}
            </div>
            <div className="text-right">
              <div className="font-bold text-slate-900 uppercase">Quotation</div>
              <div className="font-mono text-slate-600">{quoteRef}</div>
              <div className="text-slate-500">For: {customerName}</div>
            </div>
          </div>

          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 text-slate-500">
                <th className="py-1.5 font-medium">Description</th>
                <th className="py-1.5 text-right font-medium">Qty</th>
                <th className="py-1.5 text-right font-medium">Rate</th>
                <th className="py-1.5 text-right font-medium">Amount</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {lines.map((l) => (
                <tr key={l.lineId}>
                  <td className="py-2 pr-2">
                    <div className="font-medium text-slate-900">{l.name}</div>
                    <div className="text-[11px] font-mono text-slate-500">{l.sku}</div>
                  </td>
                  <td className="py-2 text-right font-mono tabular-nums whitespace-nowrap">
                    {formatQty(l.quantity, 2)} {l.unitCode}
                  </td>
                  <td className="py-2 text-right font-mono tabular-nums whitespace-nowrap">
                    {formatMoney(l.unitPrice, currency)}
                  </td>
                  <td className="py-2 text-right font-mono tabular-nums font-semibold whitespace-nowrap">
                    {formatMoney(l.lineTotal, currency)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>

          <div className="border-t border-slate-200 pt-3 space-y-1">
            <div className="flex justify-between text-slate-600">
              <span>Subtotal</span>
              <span className="font-mono tabular-nums">{formatMoney(subtotal, currency)}</span>
            </div>
            {discountTotal > 0 && (
              <div className="flex justify-between text-slate-600">
                <span>Discounts</span>
                <span className="font-mono tabular-nums">-{formatMoney(discountTotal, currency)}</span>
              </div>
            )}
            <div className="flex justify-between text-slate-600">
              <span>VAT Included / Tax</span>
              <span className="font-mono tabular-nums">{formatMoney(taxTotal, currency)}</span>
            </div>
            <div className="flex justify-between text-sm font-bold text-slate-900 pt-1.5 border-t border-slate-200">
              <span>Quoted Total</span>
              <span className="font-mono tabular-nums">{formatMoney(grandTotal, currency)}</span>
            </div>
          </div>
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 mt-4">
        {onSaveToDatabase && !savedQuoteNumber ? (
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={Boolean(savingStatus)}
              onClick={() => onSaveToDatabase('draft')}
              className="px-3 py-2 text-xs font-semibold text-amber-900 bg-amber-100 border border-amber-300 hover:bg-amber-200 rounded-lg disabled:opacity-50"
            >
              {savingStatus === 'draft' ? 'Saving Draft...' : 'Save Draft Quote'}
            </button>
            <button
              type="button"
              disabled={Boolean(savingStatus)}
              onClick={() => onSaveToDatabase('active')}
              className="px-3 py-2 text-xs font-semibold text-sky-900 bg-sky-100 border border-sky-300 hover:bg-sky-200 rounded-lg disabled:opacity-50"
            >
              {savingStatus === 'active' ? 'Saving...' : 'Save Quotation'}
            </button>
          </div>
        ) : savedQuoteNumber ? (
          <div className="text-xs font-semibold text-emerald-700">
            Saved as {savedQuoteNumber} (no stock deducted)
          </div>
        ) : (
          <div />
        )}

        <div className="flex flex-wrap justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg"
          >
            Close
          </button>
          <button
            type="button"
            onClick={handleDownloadQuotePdf}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50"
          >
            <Download className="w-3.5 h-3.5 text-teal-700" />
            Download PDF
          </button>
          <button
            type="button"
            onClick={handlePrintQuotation}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-teal-700 hover:bg-teal-800 rounded-lg"
          >
            <Printer className="w-3.5 h-3.5" />
            Print Quotation
          </button>
        </div>
      </div>
    </Modal>
  );
}

interface RegisterShiftModalProps {
  open: boolean;
  initialAction: 'details' | 'close';
  onClose: () => void;
  currentShift: CashierShift | undefined;
  branchOpenRegister?: CashierShift;
  currentUserId?: number;
  canManageRegister: boolean;
  activeBranchId: string;
  nextShiftFloat?: NextShiftFloatInfo;
  currency: string;
  timezone: string;
  apiFetch: <T>(path: string, opts?: RequestInit) => Promise<T>;
  onShiftChanged: () => Promise<void>;
  showToast: (msg: string, type?: 'success' | 'error') => void;
}

export function RegisterShiftModal({
  open,
  initialAction,
  onClose,
  currentShift,
  branchOpenRegister,
  currentUserId,
  canManageRegister,
  activeBranchId,
  nextShiftFloat,
  currency,
  timezone,
  apiFetch,
  onShiftChanged,
  showToast,
}: RegisterShiftModalProps) {
  const [openingFloat, setOpeningFloat] = useState('5000.00');
  const [countedCash, setCountedCash] = useState('');
  const [cashSubmitted, setCashSubmitted] = useState('0.00');
  const [submittedTo, setSubmittedTo] = useState('');
  const [varianceNotes, setVarianceNotes] = useState('');
  const [busy, setBusy] = useState(false);

  const hasPreviousRegister = Boolean(nextShiftFloat?.hasPreviousShift);
  const openByOtherUser = Boolean(
    branchOpenRegister && (!currentUserId || branchOpenRegister.cashierUserId !== currentUserId)
  );
  const otherHolderName =
    branchOpenRegister?.cashierName || branchOpenRegister?.cashierEmail || 'another user';

  useEffect(() => {
    if (open && currentShift && initialAction === 'close') {
      setCountedCash(String(currentShift.expectedCash || '0.00'));
      setCashSubmitted('0.00');
      setSubmittedTo('');
      setVarianceNotes('');
    }
  }, [open, currentShift, initialAction]);

  const countedNum = Number(countedCash);
  const submittedNum = cashSubmitted === '' ? 0 : Number(cashSubmitted);
  const isCloseValid =
    countedCash !== '' &&
    Number.isFinite(countedNum) &&
    countedNum >= 0 &&
    Number.isFinite(submittedNum) &&
    submittedNum >= 0 &&
    submittedNum <= countedNum;
  const nextDrawerBalance = isCloseValid ? countedNum - submittedNum : null;

  const handleOpenRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canManageRegister || openByOtherUser) return;
    setBusy(true);
    try {
      await apiFetch('/shifts/open', {
        method: 'POST',
        body: JSON.stringify(
          hasPreviousRegister
            ? { branchId: activeBranchId }
            : {
                branchId: activeBranchId,
                openingFloat: Number(openingFloat || 0).toFixed(2),
              }
        ),
      });
      showToast('Cash register opened and assigned to you.');
      await onShiftChanged();
      onClose();
    } catch (err: unknown) {
      showToast((err as Error)?.message || 'Failed to open register.', 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleCloseRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!currentShift || !isCloseValid || !canManageRegister) return;
    setBusy(true);
    try {
      await apiFetch(`/shifts/${currentShift.id}/close`, {
        method: 'POST',
        body: JSON.stringify({
          countedCash: Number(countedCash || 0).toFixed(2),
          cashSubmitted: Number(cashSubmitted || 0).toFixed(2),
          submittedTo: submittedTo.trim() || null,
          varianceNotes: varianceNotes.trim() || null,
        }),
      });
      showToast('Cash register closed. Remaining cash carried over for next register.');
      await onShiftChanged();
      onClose();
    } catch (err: unknown) {
      showToast((err as Error)?.message || 'Failed to close register.', 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={
        currentShift
          ? 'Close Register & Submit Cash'
          : openByOtherUser
            ? 'Cash Register Locked'
            : 'Open Cash Register'
      }
      maxWidth="max-w-md"
    >
      {openByOtherUser && branchOpenRegister ? (
        <div className="space-y-4 text-xs">
          <div className="p-3.5 bg-amber-50 border border-amber-200 rounded-lg text-amber-950 space-y-1.5">
            <div className="font-semibold flex items-center gap-1.5">
              <Lock className="w-3.5 h-3.5 text-amber-700" />
              Register Currently Open by {otherHolderName}
            </div>
            <p className="text-[11px] text-amber-800">
              Once a register is opened, no other user can open or close it until the assigned user ({otherHolderName}) closes it.
            </p>
          </div>
          <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-lg space-y-2">
            <div className="flex justify-between text-slate-600">
              <span>Assigned User</span>
              <span className="font-semibold text-slate-900">{otherHolderName}</span>
            </div>
            <div className="flex justify-between text-slate-600">
              <span>Opened At</span>
              <span className="font-mono">{formatDateTime(branchOpenRegister.openedAt, timezone)}</span>
            </div>
          </div>
          <div className="flex justify-end">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 font-medium text-slate-700 bg-white border border-slate-300 rounded-lg"
            >
              Close
            </button>
          </div>
        </div>
      ) : !currentShift ? (
        !canManageRegister ? (
          <div className="space-y-4 text-xs">
            <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-lg text-slate-700 flex items-start gap-2">
              <Lock className="w-4 h-4 text-slate-500 mt-0.5 shrink-0" />
              <span>
                Only a cashier or a user granted Register Access permission can open or close the cash register.
              </span>
            </div>
            <div className="flex justify-end">
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2 font-medium text-slate-700 bg-white border border-slate-300 rounded-lg"
              >
                Close
              </button>
            </div>
          </div>
        ) : (
          <form onSubmit={handleOpenRegister} className="space-y-4 text-xs">
            {hasPreviousRegister && nextShiftFloat ? (
              <>
                <div className="p-3 bg-teal-50 border border-teal-200 rounded-lg text-teal-950 space-y-1">
                  <div className="font-semibold flex items-center gap-1.5">
                    <Lock className="w-3.5 h-3.5 text-teal-700" />
                    Automatic Drawer Box Carry-Over
                  </div>
                  <p className="text-[11px] text-teal-800">
                    Opening float is automatically locked to the balance left in the cash drawer after the previous register submission.
                  </p>
                </div>
                <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-lg space-y-2">
                  <div className="flex justify-between text-slate-600">
                    <span>Previous Counted Cash</span>
                    <span className="font-mono">
                      {formatMoney(nextShiftFloat.lastCountedCash || '0', currency)}
                    </span>
                  </div>
                  <div className="flex justify-between text-slate-600">
                    <span>
                      Cash Submitted{nextShiftFloat.lastSubmittedTo ? ` (${nextShiftFloat.lastSubmittedTo})` : ''}
                    </span>
                    <span className="font-mono text-red-700">
                      -{formatMoney(nextShiftFloat.lastCashSubmitted || '0', currency)}
                    </span>
                  </div>
                  <div className="flex justify-between text-sm font-bold text-slate-900 pt-2 border-t border-slate-200">
                    <span>Opening Cash in Drawer Box</span>
                    <span className="font-mono text-teal-800">
                      {formatMoney(nextShiftFloat.openingFloat, currency)}
                    </span>
                  </div>
                </div>
              </>
            ) : (
              <>
                <div className="p-3 bg-amber-50 border border-amber-200 rounded-lg text-amber-900">
                  No prior register recorded for this branch. Enter the initial cash drawer float to start selling.
                </div>
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Initial Opening Float ({currency})</label>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    value={openingFloat}
                    onChange={(e) => setOpeningFloat(e.target.value)}
                    className="w-full bg-white border border-slate-300 rounded-lg px-3 py-2 text-sm font-mono"
                  />
                </div>
              </>
            )}
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2 font-medium text-slate-700 bg-white border border-slate-300 rounded-lg"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={busy}
                className="px-4 py-2 font-semibold text-white bg-teal-700 hover:bg-teal-800 rounded-lg"
              >
                {busy ? 'Opening...' : 'Open Register'}
              </button>
            </div>
          </form>
        )
      ) : (
        <form onSubmit={handleCloseRegister} className="space-y-4 text-xs">
          <div className="bg-slate-50 border border-slate-200 rounded-lg p-3.5 space-y-2">
            <div className="flex justify-between text-slate-600">
              <span>Opened At</span>
              <span className="font-mono">{formatDateTime(currentShift.openedAt, timezone)}</span>
            </div>
            <div className="flex justify-between text-slate-600">
              <span>Opening Float</span>
              <span className="font-mono tabular-nums">
                {formatMoney(currentShift.openingFloat, currency)}
              </span>
            </div>
            <div className="flex justify-between text-slate-600">
              <span>Cash Sales</span>
              <span className="font-mono tabular-nums text-emerald-700">
                +{formatMoney(currentShift.cashSalesTotal, currency)}
              </span>
            </div>
            <div className="flex justify-between text-slate-600">
              <span>Cash Refunds &amp; Paid-Outs</span>
              <span className="font-mono tabular-nums text-red-600">
                -
                {formatMoney(
                  Number(currentShift.cashRefundsTotal) + Number(currentShift.paidOutsTotal),
                  currency
                )}
              </span>
            </div>
            <div className="flex justify-between text-sm font-bold text-slate-900 pt-2 border-t border-slate-200">
              <span>Expected Cash in Drawer</span>
              <span className="font-mono tabular-nums">
                {formatMoney(currentShift.expectedCash, currency)}
              </span>
            </div>
          </div>

          <div className="bg-slate-50 border border-slate-200 rounded-lg p-3.5 space-y-1.5">
            <div className="font-semibold text-slate-800 mb-1">
              Other Payment Forms (Non-Drawer)
            </div>
            <div className="grid grid-cols-2 gap-x-4 gap-y-1 text-slate-600">
              <div className="flex justify-between">
                <span>M-Pesa</span>
                <span className="font-mono text-emerald-700">
                  {formatMoney(currentShift.mpesaSalesTotal ?? '0', currency)}
                </span>
              </div>
              <div className="flex justify-between">
                <span>Card</span>
                <span className="font-mono text-slate-900">
                  {formatMoney(currentShift.cardSalesTotal ?? '0', currency)}
                </span>
              </div>
              <div className="flex justify-between">
                <span>Bank Transfer</span>
                <span className="font-mono text-slate-900">
                  {formatMoney(currentShift.bankTransferSalesTotal ?? '0', currency)}
                </span>
              </div>
              <div className="flex justify-between">
                <span>Credit</span>
                <span className="font-mono text-amber-700">
                  {formatMoney(currentShift.creditSalesTotal ?? '0', currency)}
                </span>
              </div>
            </div>
            <div className="flex justify-between font-semibold text-slate-900 pt-1.5 border-t border-slate-200">
              <span>Total Register Sales (All Methods)</span>
              <span className="font-mono tabular-nums text-teal-800">
                {formatMoney(currentShift.totalSalesAmount ?? currentShift.cashSalesTotal, currency)}
              </span>
            </div>
          </div>

          <div>
            <label className="block font-medium text-slate-700 mb-1">
              Physical Counted Cash ({currency})
            </label>
            <input
              type="number"
              step="0.01"
              min="0"
              required
              value={countedCash}
              onChange={(e) => setCountedCash(e.target.value)}
              placeholder={String(currentShift.expectedCash)}
              className="w-full bg-white border border-slate-300 rounded-lg px-3 py-2 text-sm font-mono"
            />
          </div>
          <div className="grid grid-cols-2 gap-2.5">
            <div>
              <label className="block font-medium text-slate-700 mb-1">
                Cash Submitted ({currency})
              </label>
              <input
                type="number"
                step="0.01"
                min="0"
                max={Number.isFinite(countedNum) && countedNum >= 0 ? countedNum : undefined}
                value={cashSubmitted}
                onChange={(e) => setCashSubmitted(e.target.value)}
                className="w-full bg-white border border-slate-300 rounded-lg px-3 py-2 text-sm font-mono"
              />
            </div>
            <div>
              <label className="block font-medium text-slate-700 mb-1">Submitted To</label>
              <input
                type="text"
                value={submittedTo}
                onChange={(e) => setSubmittedTo(e.target.value)}
                placeholder="Owner / Safe / Bank"
                className="w-full bg-white border border-slate-300 rounded-lg px-3 py-2 text-xs"
              />
            </div>
          </div>
          <div
            className={`p-3 rounded-lg border space-y-1 ${
              !isCloseValid && countedCash !== ''
                ? 'bg-red-50 border-red-200 text-red-800'
                : 'bg-teal-50 border-teal-200 text-teal-950'
            }`}
          >
            <div className="flex justify-between font-semibold">
              <span>Next Day Cash in Drawer Box</span>
              <span className="font-mono text-sm">
                {nextDrawerBalance !== null ? formatMoney(nextDrawerBalance, currency) : 'Invalid'}
              </span>
            </div>
            {!isCloseValid && countedCash !== '' && (
              <p className="text-[11px] text-red-700">
                Cash submitted cannot exceed counted cash or be negative.
              </p>
            )}
          </div>
          <div>
            <label className="block font-medium text-slate-700 mb-1">Variance / Handover Notes</label>
            <input
              type="text"
              value={varianceNotes}
              onChange={(e) => setVarianceNotes(e.target.value)}
              placeholder="Optional handover notes"
              className="w-full bg-white border border-slate-300 rounded-lg px-3 py-2 text-xs"
            />
          </div>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 font-medium text-slate-700 bg-white border border-slate-300 rounded-lg"
            >
              Keep Register Open
            </button>
            <button
              type="submit"
              disabled={busy || !isCloseValid || !canManageRegister}
              className="px-4 py-2 font-semibold text-white bg-red-600 hover:bg-red-700 disabled:bg-slate-300 rounded-lg"
            >
              {busy ? 'Closing...' : 'Close Register'}
            </button>
          </div>
        </form>
      )}
    </Modal>
  );
}

export function CalculatorModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [expr, setExpr] = useState('0');

  const append = (ch: string) => {
    setExpr((prev) => (prev === '0' && !['.', '+', '-', '*', '/'].includes(ch) ? ch : prev + ch));
  };

  const evaluate = () => {
    try {
      if (!/^[0-9+\-*/.() ]+$/.test(expr)) return;
      const fn = new Function(`return (${expr})`);
      const val = Number(fn());
      if (Number.isFinite(val)) {
        setExpr(String(Number(val.toFixed(2))));
      }
    } catch {
      setExpr('Error');
    }
  };

  const keys = [
    '7', '8', '9', '/',
    '4', '5', '6', '*',
    '1', '2', '3', '-',
    '0', '.', 'C', '+',
  ];

  return (
    <Modal open={open} onClose={onClose} title="POS Quick Calculator" maxWidth="max-w-xs">
      <div className="space-y-3">
        <div className="bg-slate-900 text-white font-mono text-xl font-bold text-right px-4 py-3 rounded-lg truncate">
          {expr}
        </div>
        <div className="grid grid-cols-4 gap-2">
          {keys.map((k) => (
            <button
              key={k}
              type="button"
              onClick={() => (k === 'C' ? setExpr('0') : append(k))}
              className={`py-3 rounded-lg font-mono text-sm font-semibold border transition-colors ${
                ['/', '*', '-', '+'].includes(k)
                  ? 'bg-teal-50 border-teal-200 text-teal-800 hover:bg-teal-100'
                  : k === 'C'
                    ? 'bg-red-50 border-red-200 text-red-700 hover:bg-red-100'
                    : 'bg-white border-slate-200 text-slate-900 hover:bg-slate-50'
              }`}
            >
              {k}
            </button>
          ))}
        </div>
        <div className="grid grid-cols-4 gap-2">
          <button
            type="button"
            onClick={() => setExpr((prev) => (prev.length > 1 ? prev.slice(0, -1) : '0'))}
            className="col-span-1 py-2.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 flex items-center justify-center"
            aria-label="Backspace"
          >
            <Delete className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={evaluate}
            className="col-span-3 py-2.5 rounded-lg bg-teal-700 hover:bg-teal-800 text-white font-mono text-base font-bold"
          >
            =
          </button>
        </div>
      </div>
    </Modal>
  );
}
