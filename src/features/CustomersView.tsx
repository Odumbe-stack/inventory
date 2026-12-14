import React, { useCallback, useEffect, useState } from 'react';
import { Plus, CreditCard } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../components/ui/Toast';
import { Modal } from '../components/ui/Modal';
import { formatMoney } from '../utils/formatters';
import type { Customer } from '../types/hims';

interface CreditInvoice {
  id: string;
  receiptNumber: string;
  status: string;
  grandTotal: string;
  paidTotal: string;
  balanceDue: string;
  createdAt: string;
}

export function CustomersView() {
  const { activeTenant, hasPermission, apiFetch } = useAuth();
  const { showToast } = useToast();

  const [customers, setCustomers] = useState<Customer[]>([]);
  const [loading, setLoading] = useState(true);
  const [createOpen, setCreateOpen] = useState(false);

  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [address, setAddress] = useState('');
  const [allowCredit, setAllowCredit] = useState(false);
  const [creditLimit, setCreditLimit] = useState('0.00');

  const [repayCustomer, setRepayCustomer] = useState<Customer | null>(null);
  const [repayAmount, setRepayAmount] = useState('');
  const [repayMethod, setRepayMethod] = useState('mpesa');
  const [repayRef, setRepayRef] = useState('');
  const [repayInvoices, setRepayInvoices] = useState<CreditInvoice[]>([]);
  const [repayInvoiceId, setRepayInvoiceId] = useState('');
  const [loadingRepayInvoices, setLoadingRepayInvoices] = useState(false);

  const loadCustomers = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiFetch<{ data: Customer[] }>('/customers');
      setCustomers(res.data);
    } catch (err: unknown) {
      showToast((err as Error)?.message || 'Failed to load customers.', 'error');
    } finally {
      setLoading(false);
    }
  }, [apiFetch, showToast]);

  useEffect(() => {
    loadCustomers();
  }, [loadCustomers]);

  const currency = activeTenant?.currency || 'KES';
  const canManage = hasPermission('customers:manage');
  const canCredit = hasPermission('customers:credit');

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiFetch('/customers', {
        method: 'POST',
        body: JSON.stringify({
          name,
          phone,
          email,
          address,
          allowCredit: canCredit ? allowCredit : false,
          creditLimit: canCredit && allowCredit ? creditLimit : '0.00',
        }),
      });
      showToast('Customer added.');
      setCreateOpen(false);
      setName('');
      setPhone('');
      setEmail('');
      setAddress('');
      setAllowCredit(false);
      setCreditLimit('0.00');
      await loadCustomers();
    } catch (err: unknown) {
      showToast((err as Error)?.message || 'Failed to create customer.', 'error');
    }
  };

  const openRepayment = async (customer: Customer) => {
    setRepayCustomer(customer);
    setRepayInvoices([]);
    setRepayInvoiceId('');
    setRepayAmount('');
    setLoadingRepayInvoices(true);
    try {
      const res = await apiFetch<{ data: CreditInvoice[] }>(`/customers/${customer.id}/credit-invoices`);
      setRepayInvoices(res.data);
      if (res.data.length > 0) {
        setRepayInvoiceId(res.data[0].id);
        setRepayAmount(Number(res.data[0].balanceDue).toFixed(2));
      }
    } catch (err: unknown) {
      showToast((err as Error)?.message || 'Failed to load outstanding invoices.', 'error');
      setRepayCustomer(null);
    } finally {
      setLoadingRepayInvoices(false);
    }
  };
  const handleRepay = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!repayCustomer || !repayInvoiceId) return;
    try {
      await apiFetch(`/customers/${repayCustomer.id}/payments`, {
        method: 'POST',
        body: JSON.stringify({
          amount: repayAmount,
          saleId: repayInvoiceId,
          method: repayMethod,
          providerReference: repayRef,
        }),
      });
      showToast('Customer credit payment recorded.');
      setRepayCustomer(null);
      setRepayAmount('');
      setRepayRef('');
      setRepayInvoiceId('');
      setRepayInvoices([]);
      await loadCustomers();
    } catch (err: unknown) {
      showToast((err as Error)?.message || 'Failed to record payment.', 'error');
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="font-display font-semibold text-base text-slate-900">
            Customers &amp; Credit Accounts
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Balances are derived from credit sales minus recorded customer repayments.
          </p>
        </div>
        {canManage && (
          <button
            type="button"
            onClick={() => setCreateOpen(true)}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-teal-700 hover:bg-teal-800 rounded-lg"
          >
            <Plus className="w-4 h-4" />
            New Customer
          </button>
        )}
      </div>

      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        {loading ? (
          <div className="p-8 text-center text-sm text-slate-500">Loading customers...</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs border-collapse">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-slate-500">
                  <th className="px-4 py-3 font-medium">Customer</th>
                  <th className="px-4 py-3 font-medium">Contact</th>
                  <th className="px-4 py-3 font-medium">Credit Policy</th>
                  <th className="px-4 py-3 font-medium text-right">Total Spend</th>
                  <th className="px-4 py-3 font-medium text-right">Credit Limit</th>
                  <th className="px-4 py-3 font-medium text-right">Outstanding Balance</th>
                  <th className="px-4 py-3 font-medium text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {customers.map((c) => {
                  const bal = Number(c.outstandingBalance || 0);
                  return (
                    <tr key={c.id} className="hover:bg-slate-50">
                      <td className="px-4 py-3">
                        <div className="font-medium text-slate-900">{c.name}</div>
                        <div className="text-[11px] text-slate-500">{c.address || '-'}</div>
                      </td>
                      <td className="px-4 py-3 text-slate-600">
                        <div>{c.phone || '-'}</div>
                        <div className="text-[11px] text-slate-500">{c.email || '-'}</div>
                      </td>
                      <td className="px-4 py-3">
                        <span
                          className={`font-medium ${
                            c.allowCredit ? 'text-teal-700' : 'text-slate-500'
                          }`}
                        >
                          {c.allowCredit ? 'Credit Enabled' : 'Cash Only'}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-right font-mono">
                        {formatMoney(c.totalSpend, currency)}
                      </td>
                      <td className="px-4 py-3 text-right font-mono">
                        {formatMoney(c.creditLimit, currency)}
                      </td>
                      <td
                        className={`px-4 py-3 text-right font-mono font-semibold ${
                          bal > 0 ? 'text-amber-700' : 'text-slate-700'
                        }`}
                      >
                        {formatMoney(bal, currency)}
                      </td>
                      <td className="px-4 py-3 text-right">
                        {canCredit && bal > 0 && (
                          <button
                            type="button"
                            onClick={() => {
                              void openRepayment(c);
                            }}
                            className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-semibold text-white bg-teal-700 hover:bg-teal-800 rounded"
                          >
                            <CreditCard className="w-3.5 h-3.5" />
                            Receive Payment
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <Modal open={createOpen} onClose={() => setCreateOpen(false)} title="Add Customer">
        <form onSubmit={handleCreate} className="space-y-3">
          <input
            type="text"
            required
            placeholder="Customer / Contractor Name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            className="w-full border border-slate-300 rounded-lg px-3 py-2 text-xs"
          />
          <div className="grid grid-cols-2 gap-3">
            <input
              type="text"
              placeholder="Phone"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              className="border border-slate-300 rounded-lg px-3 py-2 text-xs"
            />
            <input
              type="email"
              placeholder="Email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="border border-slate-300 rounded-lg px-3 py-2 text-xs"
            />
          </div>
          <input
            type="text"
            placeholder="Delivery / Site Address"
            value={address}
            onChange={(e) => setAddress(e.target.value)}
            className="w-full border border-slate-300 rounded-lg px-3 py-2 text-xs"
          />
          {canCredit && (
            <div className="p-3 bg-slate-50 border border-slate-200 rounded-lg space-y-2">
              <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-800">
                <input
                  type="checkbox"
                  checked={allowCredit}
                  onChange={(e) => setAllowCredit(e.target.checked)}
                  className="rounded border-slate-300 text-teal-700"
                />
                Authorize Credit Sales
              </label>
              {allowCredit && (
                <div>
                  <label className="block text-xs text-slate-600 mb-1">Credit Limit ({currency})</label>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    value={creditLimit}
                    onChange={(e) => setCreditLimit(e.target.value)}
                    className="w-full bg-white border border-slate-300 rounded px-3 py-1.5 text-xs font-mono"
                  />
                </div>
              )}
            </div>
          )}
            </>
          )}
          <div className="flex justify-end gap-3 pt-2">
            <button
              type="button"
              onClick={() => setCreateOpen(false)}
              className="px-4 py-2 text-xs font-medium text-slate-700 border border-slate-300 rounded-lg"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={loadingRepayInvoices || !repayInvoiceId || repayInvoices.length === 0}
              className="px-4 py-2 text-xs font-semibold text-white bg-teal-700 hover:bg-teal-800 rounded-lg disabled:opacity-50"
            >
              Save Customer
            </button>
          </div>
        </form>
      </Modal>

      <Modal
        open={Boolean(repayCustomer)}
        onClose={() => setRepayCustomer(null)}
        title={`Record Credit Repayment — ${repayCustomer?.name}`}
      >
        <form onSubmit={handleRepay} className="space-y-4">
          {loadingRepayInvoices ? (
            <div className="py-6 text-center text-xs text-slate-500">Loading outstanding invoices...</div>
          ) : repayInvoices.length === 0 ? (
            <div className="rounded-lg bg-amber-50 border border-amber-200 p-3 text-xs text-amber-800">
              No outstanding invoices are available for this customer. Any older unallocated account repayments need reconciliation first.
            </div>
          ) : (
            <>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Invoice receiving payment</label>
                <select
                  required
                  value={repayInvoiceId}
                  onChange={(e) => {
                    const selected = repayInvoices.find((invoice) => invoice.id === e.target.value);
                    setRepayInvoiceId(e.target.value);
                    if (selected) setRepayAmount(Number(selected.balanceDue).toFixed(2));
                  }}
                  className="w-full border border-slate-300 rounded-lg px-3 py-2 text-xs"
                >
                  {repayInvoices.map((invoice) => (
                    <option key={invoice.id} value={invoice.id}>
                      {invoice.receiptNumber} — Outstanding {formatMoney(invoice.balanceDue, currency)}
                    </option>
                  ))}
                </select>
                {repayInvoiceId && (
                  <p className="mt-1 text-[11px] text-slate-500">
                    Invoice total: {formatMoney(repayInvoices.find((invoice) => invoice.id === repayInvoiceId)?.grandTotal || 0, currency)}
                    {' · '}Paid: {formatMoney(repayInvoices.find((invoice) => invoice.id === repayInvoiceId)?.paidTotal || 0, currency)}
                  </p>
                )}
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Amount ({currency})</label>
            <input
              type="number"
              step="0.01"
              min="0.01"
              required
              value={repayAmount}
              onChange={(e) => setRepayAmount(e.target.value)}
              className="w-full border border-slate-300 rounded-lg px-3 py-2 text-xs font-mono"
            />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Method</label>
              <select
                value={repayMethod}
                onChange={(e) => setRepayMethod(e.target.value)}
                className="w-full border border-slate-300 rounded-lg px-3 py-2 text-xs"
              >
                <option value="mpesa">M-Pesa</option>
                <option value="bank_transfer">Bank Transfer</option>
                <option value="cash">Cash</option>
                <option value="card">Card</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Reference</label>
              <input
                type="text"
                value={repayRef}
                onChange={(e) => setRepayRef(e.target.value)}
                placeholder="Transaction ID"
                className="w-full border border-slate-300 rounded-lg px-3 py-2 text-xs font-mono"
              />
            </div>
          </div>
          <div className="flex justify-end gap-3 pt-2">
            <button
              type="button"
              onClick={() => setRepayCustomer(null)}
              className="px-4 py-2 text-xs font-medium text-slate-700 border border-slate-300 rounded-lg"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="px-4 py-2 text-xs font-semibold text-white bg-teal-700 hover:bg-teal-800 rounded-lg"
            >
              Post Repayment
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
