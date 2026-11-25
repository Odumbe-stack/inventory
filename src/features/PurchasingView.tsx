import React, { useCallback, useEffect, useState } from 'react';
import { Plus, PackageCheck, CreditCard, Trash2, Pencil } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../components/ui/Toast';
import { Modal } from '../components/ui/Modal';
import { formatDateTime, formatMoney, formatQty } from '../utils/formatters';
import type { Product, PurchaseOrder, Supplier } from '../types/hims';

interface PoDraftItem {
  productId: string;
  unitId: string;
  orderedQty: string;
  unitCost: string;
}

export function PurchasingView() {
  const { activeTenant, activeBranchId, branches, hasPermission, apiFetch } = useAuth();
  const { showToast } = useToast();

  const [tab, setTab] = useState<'orders' | 'suppliers'>('orders');
  const [orders, setOrders] = useState<PurchaseOrder[]>([]);
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [loading, setLoading] = useState(true);

  // New PO Modal
  const [poModalOpen, setPoModalOpen] = useState(false);
  const [poSupplierId, setPoSupplierId] = useState('');
  const [poBranchId, setPoBranchId] = useState(activeBranchId);
  const [poInvoice, setPoInvoice] = useState('');
  const [poNotes, setPoNotes] = useState('');
  const [poItems, setPoItems] = useState<PoDraftItem[]>([]);

  // Goods Receipt Modal
  const [receivePo, setReceivePo] = useState<PurchaseOrder | null>(null);
  const [grnInvoice, setGrnInvoice] = useState('');
  const [grnNotes, setGrnNotes] = useState('');
  const [grnLines, setGrnLines] = useState<
    Record<string, { acceptedQty: string; rejectedQty: string }>
  >({});

  // Supplier Create / Edit Modal
  const [supModalOpen, setSupModalOpen] = useState(false);
  const [editingSupplier, setEditingSupplier] = useState<Supplier | null>(null);
  const [supName, setSupName] = useState('');
  const [supContact, setSupContact] = useState('');
  const [supPhone, setSupPhone] = useState('');
  const [supEmail, setSupEmail] = useState('');
  const [supTaxPin, setSupTaxPin] = useState('');
  const [supTerms, setSupTerms] = useState('Net 30');
  const [supAddress, setSupAddress] = useState('');
  const [supNotes, setSupNotes] = useState('');

  // Supplier Payment Modal
  const [payTargetPo, setPayTargetPo] = useState<PurchaseOrder | null>(null);
  const [payAmount, setPayAmount] = useState('');
  const [payMethod, setPayMethod] = useState('bank_transfer');
  const [payRef, setPayRef] = useState('');

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [poRes, supRes, prodRes] = await Promise.all([
        apiFetch<{ data: PurchaseOrder[] }>('/purchase-orders'),
        apiFetch<{ data: Supplier[] }>('/suppliers'),
        apiFetch<{ data: Product[] }>('/products'),
      ]);
      setOrders(poRes.data);
      setSuppliers(supRes.data);
      setProducts(prodRes.data);
    } catch (err: unknown) {
      showToast((err as Error)?.message || 'Failed to load purchasing records.', 'error');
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
  const canManagePO = hasPermission('purchasing:manage');
  const canReceive = hasPermission('purchasing:receive');

  const openNewPoModal = () => {
    const firstProd = products[0];
    setPoSupplierId(suppliers[0]?.id || '');
    setPoBranchId(activeBranchId || branches[0]?.id || '');
    setPoInvoice('');
    setPoNotes('');
    setPoItems(
      firstProd
        ? [
            {
              productId: firstProd.id,
              unitId: firstProd.baseUnitId,
              orderedQty: '10',
              unitCost: firstProd.purchaseCost,
            },
          ]
        : []
    );
    setPoModalOpen(true);
  };

  const handleCreatePo = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiFetch('/purchase-orders', {
        method: 'POST',
        body: JSON.stringify({
          branchId: poBranchId,
          supplierId: poSupplierId,
          invoiceNumber: poInvoice,
          notes: poNotes,
          items: poItems,
        }),
      });
      showToast('Purchase order created.');
      setPoModalOpen(false);
      await loadData();
    } catch (err: unknown) {
      showToast((err as Error)?.message || 'Failed to create purchase order.', 'error');
    }
  };

  const openReceiveModal = (po: PurchaseOrder) => {
    const initial: Record<string, { acceptedQty: string; rejectedQty: string }> = {};
    po.items.forEach((i) => {
      const rem = Math.max(0, Number(i.orderedQty) - Number(i.receivedQty));
      initial[i.id] = { acceptedQty: String(rem), rejectedQty: '0' };
    });
    setGrnLines(initial);
    setGrnInvoice(po.invoiceNumber || '');
    setGrnNotes('');
    setReceivePo(po);
  };

  const handlePostReceipt = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!receivePo) return;
    try {
      const items = Object.entries(grnLines).map(([poItemId, val]) => ({
        poItemId,
        acceptedQty: val.acceptedQty || '0',
        rejectedQty: val.rejectedQty || '0',
      }));
      await apiFetch(`/purchase-orders/${receivePo.id}/receipts`, {
        method: 'POST',
        body: JSON.stringify({
          invoiceNumber: grnInvoice,
          notes: grnNotes,
          items,
        }),
      });
      showToast('Goods receipt posted and accepted stock added.');
      setReceivePo(null);
      await loadData();
    } catch (err: unknown) {
      showToast((err as Error)?.message || 'Failed to record goods receipt.', 'error');
    }
  };

  const openSupplierModal = (supplier?: Supplier) => {
    if (supplier) {
      setEditingSupplier(supplier);
      setSupName(supplier.name || '');
      setSupContact(supplier.contactPerson || '');
      setSupPhone(supplier.phone || '');
      setSupEmail(supplier.email || '');
      setSupTaxPin(supplier.taxPin || '');
      setSupTerms(supplier.paymentTerms || 'Net 30');
      setSupAddress(supplier.address || '');
      setSupNotes(supplier.notes || '');
    } else {
      setEditingSupplier(null);
      setSupName('');
      setSupContact('');
      setSupPhone('');
      setSupEmail('');
      setSupTaxPin('');
      setSupTerms('Net 30');
      setSupAddress('');
      setSupNotes('');
    }
    setSupModalOpen(true);
  };

  const handleSaveSupplier = async (e: React.FormEvent) => {
    e.preventDefault();
    const payload = {
      name: supName,
      contactPerson: supContact,
      phone: supPhone,
      email: supEmail,
      taxPin: supTaxPin.trim().toUpperCase(),
      paymentTerms: supTerms,
      address: supAddress,
      notes: supNotes,
    };

    try {
      if (editingSupplier) {
        await apiFetch<{ data: Supplier }>(`/suppliers/${editingSupplier.id}`, {
          method: 'PATCH',
          body: JSON.stringify(payload),
        });
        showToast('Supplier details updated.');
      } else {
        const res = await apiFetch<{ data: Supplier }>('/suppliers', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        showToast('Supplier created.');
        if (poModalOpen && res.data?.id) {
          setPoSupplierId(res.data.id);
        }
      }
      setSupModalOpen(false);
      setEditingSupplier(null);
      await loadData();
    } catch (err: unknown) {
      showToast((err as Error)?.message || 'Failed to save supplier.', 'error');
    }
  };

  const handleSupplierPayment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!payTargetPo) return;
    try {
      await apiFetch('/supplier-payments', {
        method: 'POST',
        body: JSON.stringify({
          supplierId: payTargetPo.supplierId,
          purchaseOrderId: payTargetPo.id,
          amount: payAmount,
          method: payMethod,
          reference: payRef,
        }),
      });
      showToast('Supplier payment recorded.');
      setPayTargetPo(null);
      setPayAmount('');
      setPayRef('');
      await loadData();
    } catch (err: unknown) {
      showToast((err as Error)?.message || 'Failed to record payment.', 'error');
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="inline-flex items-center gap-1 p-1 bg-slate-200/70 rounded-lg">
          <button
            type="button"
            onClick={() => setTab('orders')}
            className={`px-3.5 py-1.5 text-xs font-semibold rounded-md transition-colors ${
              tab === 'orders' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
            }`}
          >
            Purchase Orders &amp; GRN ({orders.length})
          </button>
          <button
            type="button"
            onClick={() => setTab('suppliers')}
            className={`px-3.5 py-1.5 text-xs font-semibold rounded-md transition-colors ${
              tab === 'suppliers' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
            }`}
          >
            Suppliers &amp; Balances ({suppliers.length})
          </button>
        </div>

        <div className="flex items-center gap-2.5">
          {canManagePO && (
            <>
              <button
                type="button"
                onClick={() => openSupplierModal()}
                className={`inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-lg transition-colors ${
                  tab === 'suppliers'
                    ? 'text-white bg-teal-700 hover:bg-teal-800'
                    : 'text-slate-700 bg-white border border-slate-300 hover:bg-slate-50'
                }`}
              >
                <Plus className="w-4 h-4" />
                New Supplier
              </button>
              {tab === 'orders' && (
                <button
                  type="button"
                  onClick={openNewPoModal}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-teal-700 hover:bg-teal-800 rounded-lg"
                >
                  <Plus className="w-4 h-4" />
                  New Purchase Order
                </button>
              )}
            </>
          )}
        </div>
      </div>

      {tab === 'orders' ? (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          {loading ? (
            <div className="p-8 text-center text-sm text-slate-500">Loading purchase orders...</div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs border-collapse">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-slate-500">
                    <th className="px-4 py-3 font-medium">PO # / Date</th>
                    <th className="px-4 py-3 font-medium">
                      {hasMultipleBranches ? 'Supplier / Branch' : 'Supplier'}
                    </th>
                    <th className="px-4 py-3 font-medium">Line Items</th>
                    <th className="px-4 py-3 font-medium text-right">Ordered</th>
                    <th className="px-4 py-3 font-medium text-right">Received Val</th>
                    <th className="px-4 py-3 font-medium text-right">Paid</th>
                    <th className="px-4 py-3 font-medium">Status</th>
                    <th className="px-4 py-3 font-medium text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {orders.map((po) => {
                    const unpaid = Math.max(0, Number(po.receivedAmount) - Number(po.paidAmount));
                    return (
                      <tr key={po.id} className="hover:bg-slate-50">
                        <td className="px-4 py-3">
                          <div className="font-mono font-semibold text-slate-900">{po.poNumber}</div>
                          <div className="text-[11px] text-slate-500 font-mono">
                            {formatDateTime(po.createdAt, tz)}
                          </div>
                        </td>
                        <td className="px-4 py-3">
                          <div className="font-medium text-slate-900">{po.supplier?.name}</div>
                          <div className="text-slate-500">
                            {hasMultipleBranches ? po.branch?.code : ''}
                            {hasMultipleBranches && po.invoiceNumber ? ' · ' : ''}
                            {po.invoiceNumber ? `Inv: ${po.invoiceNumber}` : ''}
                          </div>
                        </td>
                        <td className="px-4 py-3 space-y-0.5 text-[11px]">
                          {po.items.map((item) => (
                            <div key={item.id}>
                              {item.product?.name}:{' '}
                              <span className="font-mono">
                                {formatQty(item.receivedQty, 1)} / {formatQty(item.orderedQty, 1)} {item.unit?.code}
                              </span>
                            </div>
                          ))}
                        </td>
                        <td className="px-4 py-3 text-right font-mono font-medium">
                          {formatMoney(po.totalAmount, currency)}
                        </td>
                        <td className="px-4 py-3 text-right font-mono">
                          {formatMoney(po.receivedAmount, currency)}
                        </td>
                        <td className="px-4 py-3 text-right font-mono">
                          {formatMoney(po.paidAmount, currency)}
                          {unpaid > 0 && (
                            <div className="text-[11px] text-amber-700">
                              Due: {formatMoney(unpaid, currency)}
                            </div>
                          )}
                        </td>
                        <td className="px-4 py-3 capitalize font-medium">
                          <span
                            className={
                              po.status === 'received'
                                ? 'text-emerald-700'
                                : po.status === 'partial'
                                  ? 'text-amber-700'
                                  : 'text-slate-700'
                            }
                          >
                            {po.status}
                          </span>
                        </td>
                        <td className="px-4 py-3 text-right">
                          <div className="inline-flex items-center gap-2">
                            {canReceive && (po.status === 'open' || po.status === 'partial') && (
                              <button
                                type="button"
                                onClick={() => openReceiveModal(po)}
                                className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-semibold text-white bg-teal-700 hover:bg-teal-800 rounded"
                              >
                                <PackageCheck className="w-3.5 h-3.5" />
                                Receive
                              </button>
                            )}
                            {canManagePO && unpaid > 0 && (
                              <button
                                type="button"
                                onClick={() => {
                                  setPayTargetPo(po);
                                  setPayAmount(String(unpaid.toFixed(2)));
                                }}
                                className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-slate-700 border border-slate-300 rounded hover:bg-slate-100"
                              >
                                <CreditCard className="w-3.5 h-3.5" />
                                Pay
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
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
                  <th className="px-4 py-3 font-medium">Supplier &amp; KRA PIN</th>
                  <th className="px-4 py-3 font-medium">Contact &amp; Terms</th>
                  <th className="px-4 py-3 font-medium text-right">Total Ordered</th>
                  <th className="px-4 py-3 font-medium text-right">Received Value</th>
                  <th className="px-4 py-3 font-medium text-right">Paid</th>
                  <th className="px-4 py-3 font-medium text-right">Outstanding Payable</th>
                  {canManagePO && <th className="px-4 py-3 font-medium text-right">Actions</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {suppliers.map((s) => (
                  <tr key={s.id} className="hover:bg-slate-50">
                    <td className="px-4 py-3">
                      <div className="font-medium text-slate-900">{s.name}</div>
                      <div className="font-mono text-[11px] text-slate-500">
                        {s.taxPin ? `KRA PIN: ${s.taxPin}` : 'KRA PIN: —'}
                        {s.address ? ` · ${s.address}` : ''}
                      </div>
                      {s.notes && (
                        <div className="text-[11px] text-slate-400 truncate max-w-xs">{s.notes}</div>
                      )}
                    </td>
                    <td className="px-4 py-3 text-slate-600">
                      <div>
                        {s.contactPerson || '—'}
                        {s.phone ? ` · ${s.phone}` : ''}
                      </div>
                      <div className="text-[11px] text-slate-500">
                        {s.email || '—'} · {s.paymentTerms || 'Net 30'}
                      </div>
                    </td>
                    <td className="px-4 py-3 text-right font-mono">{formatMoney(s.totalOrdered, currency)}</td>
                    <td className="px-4 py-3 text-right font-mono">{formatMoney(s.totalReceivedValue, currency)}</td>
                    <td className="px-4 py-3 text-right font-mono text-emerald-700">{formatMoney(s.totalPaid, currency)}</td>
                    <td className="px-4 py-3 text-right font-mono font-semibold text-amber-700">
                      {formatMoney(s.outstandingBalance, currency)}
                    </td>
                    {canManagePO && (
                      <td className="px-4 py-3 text-right">
                        <button
                          type="button"
                          onClick={() => openSupplierModal(s)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-slate-700 border border-slate-300 rounded hover:bg-slate-100"
                        >
                          <Pencil className="w-3 h-3" />
                          Edit
                        </button>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* New Purchase Order Modal */}
      <Modal
        open={poModalOpen}
        onClose={() => setPoModalOpen(false)}
        title="Create Purchase Order"
        subtitle={
          hasMultipleBranches
            ? 'Select supplier, receiving branch, and purchase units (conversions apply on receipt).'
            : 'Select supplier and purchase units (conversions apply on receipt).'
        }
        maxWidth="max-w-2xl"
      >
        <form onSubmit={handleCreatePo} className="space-y-4">
          <div className={hasMultipleBranches ? 'grid grid-cols-1 sm:grid-cols-2 gap-4' : ''}>
            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="block text-xs font-medium text-slate-700">Supplier</label>
                {canManagePO && (
                  <button
                    type="button"
                    onClick={() => openSupplierModal()}
                    className="inline-flex items-center gap-1 text-[11px] font-semibold text-teal-700 hover:text-teal-800"
                  >
                    <Plus className="w-3 h-3" />
                    Add New Supplier
                  </button>
                )}
              </div>
              <select
                required
                value={poSupplierId}
                onChange={(e) => setPoSupplierId(e.target.value)}
                className="w-full border border-slate-300 rounded-lg px-3 py-2 text-xs"
              >
                {suppliers.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                    {s.taxPin ? ` (${s.taxPin})` : ''}
                  </option>
                ))}
              </select>
            </div>
            {hasMultipleBranches && (
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Receiving Branch</label>
                <select
                  required
                  value={poBranchId}
                  onChange={(e) => setPoBranchId(e.target.value)}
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
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-slate-800">Order Items</span>
              <button
                type="button"
                onClick={() => {
                  const p = products[0];
                  if (!p) return;
                  setPoItems((prev) => [
                    ...prev,
                    { productId: p.id, unitId: p.baseUnitId, orderedQty: '1', unitCost: p.purchaseCost },
                  ]);
                }}
                className="inline-flex items-center gap-1 text-xs font-medium text-teal-700"
              >
                <Plus className="w-3.5 h-3.5" />
                Add Line
              </button>
            </div>

            {poItems.map((line, idx) => {
              const prod = products.find((p) => p.id === line.productId);
              return (
                <div key={idx} className="grid grid-cols-12 gap-2 items-center bg-slate-50 p-2.5 rounded-lg border border-slate-200">
                  <div className="col-span-5">
                    <select
                      value={line.productId}
                      onChange={(e) => {
                        const nextP = products.find((p) => p.id === e.target.value);
                        setPoItems((prev) =>
                          prev.map((row, i) =>
                            i === idx
                              ? {
                                  ...row,
                                  productId: e.target.value,
                                  unitId: nextP?.baseUnitId || row.unitId,
                                  unitCost: nextP?.purchaseCost || row.unitCost,
                                }
                              : row
                          )
                        );
                      }}
                      className="w-full bg-white border border-slate-300 rounded px-2 py-1.5 text-xs"
                    >
                      {products.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.sku} — {p.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="col-span-3">
                    <select
                      value={line.unitId}
                      onChange={(e) => {
                        const selectedU = prod?.units.find((u) => u.unitId === e.target.value);
                        const factor = Number(selectedU?.baseFactor || 1);
                        const suggestedCost = (Number(prod?.purchaseCost || 0) * factor).toFixed(2);
                        setPoItems((prev) =>
                          prev.map((row, i) =>
                            i === idx
                              ? { ...row, unitId: e.target.value, unitCost: suggestedCost }
                              : row
                          )
                        );
                      }}
                      className="w-full bg-white border border-slate-300 rounded px-2 py-1.5 text-xs"
                    >
                      {prod?.units.map((u) => (
                        <option key={u.unitId} value={u.unitId}>
                          {u.unit?.code} (×{formatQty(u.baseFactor, 1)})
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="col-span-2">
                    <input
                      type="number"
                      step="0.001"
                      min="0.001"
                      placeholder="Qty"
                      value={line.orderedQty}
                      onChange={(e) =>
                        setPoItems((prev) =>
                          prev.map((row, i) =>
                            i === idx ? { ...row, orderedQty: e.target.value } : row
                          )
                        )
                      }
                      className="w-full bg-white border border-slate-300 rounded px-2 py-1.5 text-xs font-mono"
                    />
                  </div>
                  <div className="col-span-1">
                    <input
                      type="number"
                      step="0.01"
                      min="0"
                      placeholder="Cost"
                      value={line.unitCost}
                      onChange={(e) =>
                        setPoItems((prev) =>
                          prev.map((row, i) =>
                            i === idx ? { ...row, unitCost: e.target.value } : row
                          )
                        )
                      }
                      className="w-full bg-white border border-slate-300 rounded px-1.5 py-1.5 text-xs font-mono"
                    />
                  </div>
                  <div className="col-span-1 text-right">
                    {poItems.length > 1 && (
                      <button
                        type="button"
                        onClick={() => setPoItems((prev) => prev.filter((_, i) => i !== idx))}
                        className="text-slate-400 hover:text-red-600 p-1"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <input
              type="text"
              value={poInvoice}
              onChange={(e) => setPoInvoice(e.target.value)}
              placeholder="Supplier Invoice # (optional)"
              className="border border-slate-300 rounded-lg px-3 py-2 text-xs"
            />
            <input
              type="text"
              value={poNotes}
              onChange={(e) => setPoNotes(e.target.value)}
              placeholder="Delivery notes (optional)"
              className="border border-slate-300 rounded-lg px-3 py-2 text-xs"
            />
          </div>

          <div className="flex justify-end gap-3 pt-2">
            <button
              type="button"
              onClick={() => setPoModalOpen(false)}
              className="px-4 py-2 text-xs font-medium text-slate-700 border border-slate-300 rounded-lg"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="px-4 py-2 text-xs font-semibold text-white bg-teal-700 hover:bg-teal-800 rounded-lg"
            >
              Issue Purchase Order
            </button>
          </div>
        </form>
      </Modal>

      {/* Goods Receipt Modal */}
      <Modal
        open={Boolean(receivePo)}
        onClose={() => setReceivePo(null)}
        title={`Record Goods Receipt — ${receivePo?.poNumber}`}
        subtitle="Only accepted quantities increase sellable stock (converted automatically to base units)."
        maxWidth="max-w-2xl"
      >
        {receivePo && (
          <form onSubmit={handlePostReceipt} className="space-y-4">
            <div className="border border-slate-200 rounded-lg overflow-hidden">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 border-b border-slate-200 text-slate-500">
                  <tr>
                    <th className="px-3 py-2 font-medium">Product / Unit</th>
                    <th className="px-3 py-2 font-medium text-right">Remaining</th>
                    <th className="px-3 py-2 font-medium text-right">Accepted Qty</th>
                    <th className="px-3 py-2 font-medium text-right">Rejected Qty</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {receivePo.items.map((item) => {
                    const rem = Math.max(0, Number(item.orderedQty) - Number(item.receivedQty));
                    const state = grnLines[item.id] || { acceptedQty: '0', rejectedQty: '0' };
                    return (
                      <tr key={item.id}>
                        <td className="px-3 py-2.5">
                          <div className="font-medium text-slate-900">{item.product?.name}</div>
                          <div className="text-[11px] font-mono text-slate-500">{item.unit?.code}</div>
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono">{formatQty(rem, 2)}</td>
                        <td className="px-3 py-2.5 text-right">
                          <input
                            type="number"
                            step="0.001"
                            min="0"
                            max={rem}
                            value={state.acceptedQty}
                            onChange={(e) =>
                              setGrnLines((prev) => ({
                                ...prev,
                                [item.id]: { ...state, acceptedQty: e.target.value },
                              }))
                            }
                            className="w-24 border border-slate-300 rounded px-2 py-1 text-right font-mono"
                          />
                        </td>
                        <td className="px-3 py-2.5 text-right">
                          <input
                            type="number"
                            step="0.001"
                            min="0"
                            value={state.rejectedQty}
                            onChange={(e) =>
                              setGrnLines((prev) => ({
                                ...prev,
                                [item.id]: { ...state, rejectedQty: e.target.value },
                              }))
                            }
                            className="w-24 border border-slate-300 rounded px-2 py-1 text-right font-mono"
                          />
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <input
                type="text"
                value={grnInvoice}
                onChange={(e) => setGrnInvoice(e.target.value)}
                placeholder="Supplier Delivery / Invoice #"
                className="border border-slate-300 rounded-lg px-3 py-2 text-xs"
              />
              <input
                type="text"
                value={grnNotes}
                onChange={(e) => setGrnNotes(e.target.value)}
                placeholder="Inspection notes"
                className="border border-slate-300 rounded-lg px-3 py-2 text-xs"
              />
            </div>

            <div className="flex justify-end gap-3 pt-2">
              <button
                type="button"
                onClick={() => setReceivePo(null)}
                className="px-4 py-2 text-xs font-medium text-slate-700 border border-slate-300 rounded-lg"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="px-4 py-2 text-xs font-semibold text-white bg-teal-700 hover:bg-teal-800 rounded-lg"
              >
                Post Goods Receipt
              </button>
            </div>
          </form>
        )}
      </Modal>

      {/* Supplier Create / Edit Modal */}
      <Modal
        open={supModalOpen}
        onClose={() => {
          setSupModalOpen(false);
          setEditingSupplier(null);
        }}
        title={editingSupplier ? `Edit Supplier — ${editingSupplier.name}` : 'Add Hardware Supplier'}
        subtitle="Record supplier legal details, KRA PIN, contact information, and payment terms."
      >
        <form onSubmit={handleSaveSupplier} className="space-y-3">
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Supplier Legal Name *
            </label>
            <input
              type="text"
              required
              placeholder="e.g., Mombasa Steel & Hardware Distributors Ltd"
              value={supName}
              onChange={(e) => setSupName(e.target.value)}
              className="w-full border border-slate-300 rounded-lg px-3 py-2 text-xs"
            />
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                KRA / Tax PIN
              </label>
              <input
                type="text"
                placeholder="e.g., P051234567K"
                value={supTaxPin}
                onChange={(e) => setSupTaxPin(e.target.value.toUpperCase())}
                className="w-full border border-slate-300 rounded-lg px-3 py-2 text-xs font-mono uppercase"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Payment Terms
              </label>
              <input
                type="text"
                placeholder="e.g., Net 30, Cash on Delivery"
                value={supTerms}
                onChange={(e) => setSupTerms(e.target.value)}
                className="w-full border border-slate-300 rounded-lg px-3 py-2 text-xs"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Contact Person
              </label>
              <input
                type="text"
                placeholder="Account manager / rep name"
                value={supContact}
                onChange={(e) => setSupContact(e.target.value)}
                className="w-full border border-slate-300 rounded-lg px-3 py-2 text-xs"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Phone Number
              </label>
              <input
                type="text"
                placeholder="e.g., +254 712 345 678"
                value={supPhone}
                onChange={(e) => setSupPhone(e.target.value)}
                className="w-full border border-slate-300 rounded-lg px-3 py-2 text-xs"
              />
            </div>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Email Address
              </label>
              <input
                type="email"
                placeholder="orders@supplier.co.ke"
                value={supEmail}
                onChange={(e) => setSupEmail(e.target.value)}
                className="w-full border border-slate-300 rounded-lg px-3 py-2 text-xs"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Physical Address
              </label>
              <input
                type="text"
                placeholder="Industrial Area, Enterprise Rd, Nairobi"
                value={supAddress}
                onChange={(e) => setSupAddress(e.target.value)}
                className="w-full border border-slate-300 rounded-lg px-3 py-2 text-xs"
              />
            </div>
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">Notes</label>
            <textarea
              rows={2}
              placeholder="Bank paybill, delivery schedule, or account notes (optional)"
              value={supNotes}
              onChange={(e) => setSupNotes(e.target.value)}
              className="w-full border border-slate-300 rounded-lg px-3 py-2 text-xs"
            />
          </div>
          <div className="flex justify-end gap-3 pt-2">
            <button
              type="button"
              onClick={() => {
                setSupModalOpen(false);
                setEditingSupplier(null);
              }}
              className="px-4 py-2 text-xs font-medium text-slate-700 border border-slate-300 rounded-lg"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="px-4 py-2 text-xs font-semibold text-white bg-teal-700 hover:bg-teal-800 rounded-lg"
            >
              {editingSupplier ? 'Update Supplier' : 'Save Supplier'}
            </button>
          </div>
        </form>
      </Modal>

      {/* Supplier Payment Modal */}
      <Modal
        open={Boolean(payTargetPo)}
        onClose={() => setPayTargetPo(null)}
        title={`Pay Supplier — ${payTargetPo?.poNumber}`}
      >
        <form onSubmit={handleSupplierPayment} className="space-y-4">
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">Amount ({currency})</label>
            <input
              type="number"
              step="0.01"
              min="0.01"
              required
              value={payAmount}
              onChange={(e) => setPayAmount(e.target.value)}
              className="w-full border border-slate-300 rounded-lg px-3 py-2 text-xs font-mono"
            />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Method</label>
              <select
                value={payMethod}
                onChange={(e) => setPayMethod(e.target.value)}
                className="w-full border border-slate-300 rounded-lg px-3 py-2 text-xs"
              >
                <option value="bank_transfer">Bank Transfer</option>
                <option value="mpesa">M-Pesa Paybill</option>
                <option value="cash">Cash</option>
                <option value="cheque">Cheque</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Reference #</label>
              <input
                type="text"
                value={payRef}
                onChange={(e) => setPayRef(e.target.value)}
                placeholder="RTGS / M-Pesa Ref"
                className="w-full border border-slate-300 rounded-lg px-3 py-2 text-xs font-mono"
              />
            </div>
          </div>
          <div className="flex justify-end gap-3 pt-2">
            <button
              type="button"
              onClick={() => setPayTargetPo(null)}
              className="px-4 py-2 text-xs font-medium text-slate-700 border border-slate-300 rounded-lg"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="px-4 py-2 text-xs font-semibold text-white bg-teal-700 hover:bg-teal-800 rounded-lg"
            >
              Record Payment
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
