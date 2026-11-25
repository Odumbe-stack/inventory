import React, { useCallback, useEffect, useState } from 'react';
import { Plus } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../components/ui/Toast';
import { Modal } from '../components/ui/Modal';
import { formatDateTime, formatMoney } from '../utils/formatters';
import type { Expense, PaymentRecord } from '../types/hims';

export function ExpensesView() {
  const { activeTenant, activeBranchId, branches, hasPermission, apiFetch } = useAuth();
  const { showToast } = useToast();

  const [tab, setTab] = useState<'expenses' | 'payments'>('expenses');
  const [expenses, setExpenses] = useState<Expense[]>([]);
  const [payments, setPayments] = useState<PaymentRecord[]>([]);
  const [loading, setLoading] = useState(true);

  const [modalOpen, setModalOpen] = useState(false);
  const [branchId, setBranchId] = useState(activeBranchId);
  const [category, setCategory] = useState('Transport & Delivery');
  const [payee, setPayee] = useState('');
  const [amount, setAmount] = useState('');
  const [paymentMethod, setPaymentMethod] = useState('mpesa');
  const [expenseDate, setExpenseDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [description, setDescription] = useState('');
  const [attachmentRef, setAttachmentRef] = useState('');

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [expRes, payRes] = await Promise.all([
        apiFetch<{ data: Expense[] }>('/expenses'),
        apiFetch<{ data: PaymentRecord[] }>('/payments'),
      ]);
      setExpenses(expRes.data);
      setPayments(payRes.data);
    } catch (err: unknown) {
      showToast((err as Error)?.message || 'Failed to load financial records.', 'error');
    } finally {
      setLoading(false);
    }
  }, [apiFetch, showToast]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const currency = activeTenant?.currency || 'KES';
  const tz = activeTenant?.timezone || 'Africa/Nairobi';
  const hasMultipleBranches = branches.length > 1;
  const canManage = hasPermission('expenses:manage');

  const handleCreateExpense = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiFetch('/expenses', {
        method: 'POST',
        body: JSON.stringify({
          branchId: branchId || activeBranchId,
          category,
          payee,
          amount,
          paymentMethod,
          expenseDate,
          description,
          attachmentRef,
        }),
      });
      showToast('Operating expense recorded.');
      setModalOpen(false);
      setPayee('');
      setAmount('');
      setDescription('');
      setAttachmentRef('');
      await loadData();
    } catch (err: unknown) {
      showToast((err as Error)?.message || 'Failed to record expense.', 'error');
    }
  };

  const totalExpenses = expenses.reduce((acc, e) => acc + Number(e.amount), 0);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="inline-flex items-center gap-1 p-1 bg-slate-200/70 rounded-lg">
          <button
            type="button"
            onClick={() => setTab('expenses')}
            className={`px-3.5 py-1.5 text-xs font-semibold rounded-md transition-colors ${
              tab === 'expenses' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
            }`}
          >
            Operating Expenses ({expenses.length})
          </button>
          <button
            type="button"
            onClick={() => setTab('payments')}
            className={`px-3.5 py-1.5 text-xs font-semibold rounded-md transition-colors ${
              tab === 'payments' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
            }`}
          >
            Payment Ledger ({payments.length})
          </button>
        </div>

        <div className="flex items-center gap-4">
          <div className="text-xs text-slate-600">
            Total OpEx:{' '}
            <strong className="font-mono text-slate-900">{formatMoney(totalExpenses, currency)}</strong>
          </div>
          {canManage && tab === 'expenses' && (
            <button
              type="button"
              onClick={() => {
                setBranchId(activeBranchId);
                setModalOpen(true);
              }}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-teal-700 hover:bg-teal-800 rounded-lg"
            >
              <Plus className="w-4 h-4" />
              Record Expense
            </button>
          )}
        </div>
      </div>

      {tab === 'expenses' ? (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          {loading ? (
            <div className="p-8 text-center text-sm text-slate-500">Loading expenses...</div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs border-collapse">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-slate-500">
                    <th className="px-4 py-3 font-medium">Date</th>
                    <th className="px-4 py-3 font-medium">
                      {hasMultipleBranches ? 'Category & Branch' : 'Category'}
                    </th>
                    <th className="px-4 py-3 font-medium">Payee &amp; Description</th>
                    <th className="px-4 py-3 font-medium">Method / Attachment</th>
                    <th className="px-4 py-3 font-medium text-right">Amount</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {expenses.map((ex) => (
                    <tr key={ex.id} className="hover:bg-slate-50">
                      <td className="px-4 py-3 font-mono text-slate-700 whitespace-nowrap">
                        {ex.expenseDate}
                      </td>
                      <td className="px-4 py-3">
                        <div className="font-medium text-slate-900">{ex.category}</div>
                        {hasMultipleBranches && (
                          <div className="text-slate-500">{ex.branchCode} — {ex.branchName}</div>
                        )}
                      </td>
                      <td className="px-4 py-3">
                        <div className="font-medium text-slate-900">{ex.payee}</div>
                        <div className="text-slate-500">{ex.description || '-'}</div>
                      </td>
                      <td className="px-4 py-3 font-mono text-[11px] uppercase text-slate-600">
                        {ex.paymentMethod.replace('_', ' ')}
                        {ex.attachmentRef ? ` · ${ex.attachmentRef}` : ''}
                      </td>
                      <td className="px-4 py-3 text-right font-mono font-semibold text-slate-900">
                        {formatMoney(ex.amount, currency)}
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
                  <th className="px-4 py-3 font-medium">Timestamp</th>
                  <th className="px-4 py-3 font-medium">Payment Type</th>
                  <th className="px-4 py-3 font-medium">Method</th>
                  <th className="px-4 py-3 font-medium">Provider Reference</th>
                  <th className="px-4 py-3 font-medium">Status</th>
                  <th className="px-4 py-3 font-medium text-right">Amount</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {payments.map((p) => (
                  <tr key={p.id} className="hover:bg-slate-50">
                    <td className="px-4 py-3 font-mono text-slate-500 whitespace-nowrap">
                      {formatDateTime(p.createdAt, tz)}
                    </td>
                    <td className="px-4 py-3 capitalize font-medium text-slate-800">
                      {p.paymentType.replace('_', ' ')}
                    </td>
                    <td className="px-4 py-3 uppercase font-mono text-slate-700">
                      {p.method.replace('_', ' ')}
                    </td>
                    <td className="px-4 py-3 font-mono text-slate-600">
                      {p.providerReference || '-'}
                    </td>
                    <td className="px-4 py-3 capitalize font-medium">
                      <span className={p.status === 'refunded' ? 'text-red-700' : 'text-emerald-700'}>
                        {p.status}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-right font-mono font-semibold text-slate-900">
                      {formatMoney(p.amount, currency)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      <Modal open={modalOpen} onClose={() => setModalOpen(false)} title="Record Operating Expense">
        <form onSubmit={handleCreateExpense} className="space-y-3">
          <div className={hasMultipleBranches ? 'grid grid-cols-2 gap-3' : ''}>
            {hasMultipleBranches && (
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Branch</label>
                <select
                  value={branchId}
                  onChange={(e) => setBranchId(e.target.value)}
                  className="w-full border border-slate-300 rounded-lg px-3 py-2 text-xs"
                >
                  {branches.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.code} — {b.name}
                    </option>
                  ))}
                </select>
              </div>
            )}
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Expense Date</label>
              <input
                type="date"
                required
                value={expenseDate}
                onChange={(e) => setExpenseDate(e.target.value)}
                className="w-full border border-slate-300 rounded-lg px-3 py-2 text-xs"
              />
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Category</label>
              <select
                value={category}
                onChange={(e) => setCategory(e.target.value)}
                className="w-full border border-slate-300 rounded-lg px-3 py-2 text-xs"
              >
                <option value="Transport & Delivery">Transport &amp; Delivery</option>
                <option value="Utilities">Utilities</option>
                <option value="Rent & Yard Lease">Rent &amp; Yard Lease</option>
                <option value="Equipment Maintenance">Equipment Maintenance</option>
                <option value="Security & Cleaning">Security &amp; Cleaning</option>
                <option value="Office & Stationery">Office &amp; Stationery</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Payment Method</label>
              <select
                value={paymentMethod}
                onChange={(e) => setPaymentMethod(e.target.value)}
                className="w-full border border-slate-300 rounded-lg px-3 py-2 text-xs"
              >
                <option value="cash">Cash</option>
                <option value="mpesa">M-Pesa</option>
                <option value="bank_transfer">Bank Transfer</option>
              </select>
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <input
              type="text"
              required
              placeholder="Payee Name"
              value={payee}
              onChange={(e) => setPayee(e.target.value)}
              className="border border-slate-300 rounded-lg px-3 py-2 text-xs"
            />
            <input
              type="number"
              step="0.01"
              min="0.01"
              required
              placeholder={`Amount (${currency})`}
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              className="border border-slate-300 rounded-lg px-3 py-2 text-xs font-mono"
            />
          </div>
          <input
            type="text"
            placeholder="Description"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            className="w-full border border-slate-300 rounded-lg px-3 py-2 text-xs"
          />
          <input
            type="text"
            placeholder="Voucher / Attachment Reference (optional)"
            value={attachmentRef}
            onChange={(e) => setAttachmentRef(e.target.value)}
            className="w-full border border-slate-300 rounded-lg px-3 py-2 text-xs font-mono"
          />
          <div className="flex justify-end gap-3 pt-2">
            <button
              type="button"
              onClick={() => setModalOpen(false)}
              className="px-4 py-2 text-xs font-medium text-slate-700 border border-slate-300 rounded-lg"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="px-4 py-2 text-xs font-semibold text-white bg-teal-700 hover:bg-teal-800 rounded-lg"
            >
              Save Expense
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
