import React, { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, Plus, Search, Trash2 } from 'lucide-react';
import { Modal } from '../components/ui/Modal';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../components/ui/Toast';
import { formatMoney, formatQty, isWholeNumberQty } from '../utils/formatters';
import type { Customer, Product, Sale } from '../types/hims';

interface EditSaleLine {
  lineId: string;
  productId: string;
  unitId: string;
  fallbackProductName: string;
  fallbackUnitName: string;
  quantity: string;
  unitPrice: string;
  discount: string;
  originalCostSnapshot: number | null;
}

interface EditSalePayment {
  id: string;
  method: string;
  amount: string;
  providerReference: string;
}

interface EditSaleModalProps {
  sale: Sale | null;
  onClose: () => void;
  onSaved: (updated: Sale) => Promise<void> | void;
}

export function EditSaleModal({ sale, onClose, onSaved }: EditSaleModalProps) {
  const { activeTenant, hasPermission, apiFetch, refreshSession } = useAuth();
  const { showToast } = useToast();
  const canSeeFinancials = hasPermission('reports:financial');

  const [products, setProducts] = useState<Product[]>([]);
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [loadingRefs, setLoadingRefs] = useState(false);

  const [customerId, setCustomerId] = useState('');
  const [notes, setNotes] = useState('');
  const [invoiceDiscount, setInvoiceDiscount] = useState('0.00');
  const [editReason, setEditReason] = useState('');
  const [refreshCostFromProduct, setRefreshCostFromProduct] = useState(false);
  const [lines, setLines] = useState<EditSaleLine[]>([]);
  const [payments, setPayments] = useState<EditSalePayment[]>([]);
  const [productQuery, setProductQuery] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!sale) return;
    let active = true;

    const lineDiscSum = sale.items.reduce((acc, i) => acc + Number(i.discount || 0), 0);
    const derivedInvoiceDisc = Math.max(0, Number(sale.discountTotal || 0) - lineDiscSum);

    setCustomerId(sale.customerId || '');
    setNotes(sale.notes || '');
    setInvoiceDiscount(derivedInvoiceDisc.toFixed(2));
    setEditReason('');
    setRefreshCostFromProduct(false);
    setProductQuery('');
    setLines(
      sale.items.map((item) => ({
        lineId: item.id || crypto.randomUUID(),
        productId: item.productId,
        unitId: item.unitId,
        fallbackProductName: item.productName,
        fallbackUnitName: item.unitName,
        quantity: Number(item.quantity).toString(),
        unitPrice: Number(item.unitPrice).toFixed(2),
        discount: Number(item.discount || 0).toFixed(2),
        originalCostSnapshot:
          item.costSnapshot !== undefined && item.costSnapshot !== null
            ? Number(item.costSnapshot)
            : null,
      }))
    );

    const salePayments = (sale.payments || []).filter(
      (p) => !p.paymentType || p.paymentType === 'sale_payment'
    );
    setPayments(
      salePayments.length > 0
        ? salePayments.map((p) => ({
            id: p.id || crypto.randomUUID(),
            method: p.method,
            amount: Number(p.amount).toFixed(2),
            providerReference: p.providerReference || '',
          }))
        : [
            {
              id: crypto.randomUUID(),
              method: 'cash',
              amount: Number(sale.grandTotal).toFixed(2),
              providerReference: '',
            },
          ]
    );

    setLoadingRefs(true);
    Promise.all([
      apiFetch<{ data: Product[] }>('/products?includeArchived=true'),
      apiFetch<{ data: Customer[] }>('/customers'),
    ])
      .then(([prodRes, custRes]) => {
        if (!active) return;
        setProducts(prodRes.data);
        setCustomers(custRes.data);
      })
      .catch((err: unknown) => {
        if (!active) return;
        showToast((err as Error)?.message || 'Failed to load products and customers.', 'error');
      })
      .finally(() => {
        if (active) setLoadingRefs(false);
      });

    return () => {
      active = false;
    };
  }, [sale, apiFetch, showToast]);

  const productMap = useMemo(() => new Map(products.map((p) => [p.id, p])), [products]);
  const currency = activeTenant?.currency || 'KES';
  const taxRate = Number(activeTenant?.taxRate || 0);
  const taxMode = activeTenant?.taxMode || 'inclusive';

  const summary = useMemo(() => {
    let subtotal = 0;
    let lineDiscounts = 0;
    let taxTotal = 0;
    let linesNetSum = 0;

    let totalCostCents = 0;

    const computedLines = lines.map((line) => {
      const product = productMap.get(line.productId) || null;
      const unitObj = product?.units.find((u) => u.unitId === line.unitId) || null;
      const baseFactor = unitObj ? Number(unitObj.baseFactor || 1) : 1;
      const qty = Math.max(0, Number(line.quantity || 0));
      const baseQty = qty * baseFactor;
      const price = Math.max(0, Number(line.unitPrice || 0));
      const disc = Math.max(0, Number(line.discount || 0));
      const gross = qty * price;
      const appliedDisc = Math.min(gross, disc);
      const net = Math.max(0, gross - appliedDisc);

      let lineTax = 0;
      let lineTotal = net;
      const isTaxable = product ? product.taxable : true;
      if (isTaxable && taxRate > 0) {
        if (taxMode === 'inclusive') {
          lineTax = net - net / (1 + taxRate / 100);
          lineTotal = net;
        } else {
          lineTax = (net * taxRate) / 100;
          lineTotal = net + lineTax;
        }
      }

      const currentProdCost = product ? Number(product.purchaseCost || 0) : 0;
      const effectiveBaseCost = refreshCostFromProduct
        ? currentProdCost
        : line.originalCostSnapshot ?? currentProdCost;
      const lineCost = baseQty * effectiveBaseCost;
      const lineProfit = lineTotal - lineCost;

      subtotal += gross;
      lineDiscounts += appliedDisc;
      taxTotal += lineTax;
      linesNetSum += lineTotal;
      totalCostCents += Math.round(lineCost * 100);

      return {
        ...line,
        product,
        unitObj,
        baseFactor,
        baseQty,
        effectiveBaseCost,
        lineCost,
        lineProfit,
        lineTotal,
      };
    });

    const invDisc = Math.max(0, Number(invoiceDiscount || 0));
    const grandTotal = Math.max(0, linesNetSum - invDisc);
    const estimatedCogs = totalCostCents / 100;
    const estimatedProfit = grandTotal - estimatedCogs;
    const estimatedMarginPct = grandTotal > 0 ? (estimatedProfit / grandTotal) * 100 : 0;
    const totalTendered = payments.reduce((acc, p) => acc + Math.max(0, Number(p.amount || 0)), 0);
    const creditUsed = payments
      .filter((p) => p.method === 'credit')
      .reduce((acc, p) => acc + Math.max(0, Number(p.amount || 0)), 0);
    const changeGiven = Math.max(0, totalTendered - grandTotal);
    const shortfall = Math.max(0, grandTotal - totalTendered);

    return {
      computedLines,
      subtotal,
      discountTotal: lineDiscounts + invDisc,
      taxTotal,
      grandTotal,
      estimatedCogs,
      estimatedProfit,
      estimatedMarginPct,
      totalTendered,
      creditUsed,
      changeGiven,
      shortfall,
    };
  }, [lines, productMap, taxRate, taxMode, invoiceDiscount, payments, refreshCostFromProduct]);

  const matchingProducts = useMemo(() => {
    const q = productQuery.trim().toLowerCase();
    const active = products.filter((p) => !p.isArchived);
    if (!q) return active.slice(0, 8);
    return active
      .filter(
        (p) =>
          p.name.toLowerCase().includes(q) ||
          p.sku.toLowerCase().includes(q) ||
          (p.barcode && p.barcode.toLowerCase().includes(q))
      )
      .slice(0, 8);
  }, [products, productQuery]);

  if (!sale) return null;

  const handleAddProduct = (prod: Product) => {
    const defaultUnit =
      prod.units.find((u) => u.isDefaultSaleUnit) ||
      prod.units.find((u) => u.unitId === prod.baseUnitId) ||
      prod.units[0];
    const unitId = defaultUnit?.unitId || prod.baseUnitId;
    const price = Number(defaultUnit?.sellingPrice ?? prod.sellingPrice ?? 0);

    setLines((prev) => {
      const existingIdx = prev.findIndex((l) => l.productId === prod.id && l.unitId === unitId);
      if (existingIdx >= 0) {
        const copy = [...prev];
        copy[existingIdx] = {
          ...copy[existingIdx],
          quantity: String(Number(copy[existingIdx].quantity || 0) + 1),
        };
        return copy;
      }
      return [
        ...prev,
        {
          lineId: crypto.randomUUID(),
          productId: prod.id,
          unitId,
          fallbackProductName: prod.name,
          fallbackUnitName: defaultUnit?.unit?.name || prod.baseUnit?.name || 'Unit',
          quantity: '1',
          unitPrice: price > 0 ? price.toFixed(2) : '',
          discount: '0.00',
          originalCostSnapshot: Number(prod.purchaseCost || 0),
        },
      ];
    });
    setProductQuery('');
  };

  const handleMatchPaymentTotal = () => {
    const totalStr = summary.grandTotal.toFixed(2);
    if (payments.length === 0) {
      setPayments([{ id: crypto.randomUUID(), method: 'cash', amount: totalStr, providerReference: '' }]);
      return;
    }
    const otherSum = payments
      .slice(1)
      .reduce((acc, p) => acc + Math.max(0, Number(p.amount || 0)), 0);
    const firstAmount = Math.max(0, summary.grandTotal - otherSum);
    setPayments((prev) =>
      prev.map((p, idx) => (idx === 0 ? { ...p, amount: firstAmount.toFixed(2) } : p))
    );
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editReason.trim()) {
      showToast('Enter a reason for editing this sale.', 'error');
      return;
    }
    if (lines.length === 0) {
      showToast('A sale must include at least one line item.', 'error');
      return;
    }
    if (lines.some((l) => Number(l.quantity) <= 0 || Number(l.unitPrice) <= 0)) {
      showToast('All line items require a positive quantity and selling price.', 'error');
      return;
    }
    const invalidWholeLine = lines.find((l) => {
      const prod = productMap.get(l.productId);
      return prod?.allowDecimalQuantity === false && !isWholeNumberQty(l.quantity);
    });
    if (invalidWholeLine) {
      const prod = productMap.get(invalidWholeLine.productId);
      showToast(
        `"${prod?.name || invalidWholeLine.fallbackProductName}" does not allow decimal quantities. Enter a whole number.`,
        'error'
      );
      return;
    }
    const validPayments = payments
      .filter((p) => Number(p.amount) > 0)
      .map((p) => ({
        method: p.method,
        amount: Number(p.amount).toFixed(2),
        providerReference: p.providerReference.trim() || undefined,
      }));
    if (validPayments.length === 0) {
      showToast('Enter at least one payment amount.', 'error');
      return;
    }
    if (summary.shortfall > 0.009) {
      showToast('Payment total cannot be less than the updated grand total.', 'error');
      return;
    }

    setSaving(true);
    try {
      const res = await apiFetch<{ data: Sale }>(`/sales/${sale.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          customerId: customerId || null,
          invoiceDiscount: Number(invoiceDiscount || 0).toFixed(2),
          notes: notes.trim() || null,
          editReason: editReason.trim(),
          refreshCostFromProduct,
          items: lines.map((l) => {
            const prod = productMap.get(l.productId);
            const allowDec = prod?.allowDecimalQuantity !== false;
            return {
              productId: l.productId,
              unitId: l.unitId,
              quantity: allowDec ? Number(l.quantity).toFixed(2) : String(Math.round(Number(l.quantity))),
              unitPrice: Number(l.unitPrice).toFixed(2),
              discount: Number(l.discount || 0).toFixed(2),
            };
          }),
          payments: validPayments,
        }),
      });
      showToast(`Sale ${res.data.receiptNumber} updated and reconciled.`);
      await refreshSession();
      await onSaved(res.data);
      onClose();
    } catch (err: unknown) {
      showToast((err as Error)?.message || 'Failed to save sale changes.', 'error');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={Boolean(sale)}
      onClose={() => !saving && onClose()}
      title={`Edit Sale — ${sale.receiptNumber}`}
      subtitle="Authorized changes automatically recalculate stock, customer credit, register totals, and audit logs."
      maxWidth="max-w-4xl"
    >
      <form onSubmit={handleSubmit} className="space-y-4 text-xs">
        <div className="bg-amber-50 border border-amber-200 rounded-lg px-3.5 py-2.5 flex items-start gap-2.5 text-amber-900">
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-700" />
          <div>
            Editing a completed receipt reverses original stock deductions and posts updated ledger entries for{' '}
            <span className="font-mono font-semibold">{sale.branch?.name || 'Main Store'}</span>.
          </div>
        </div>

        {/* Customer & Add Product */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label className="block font-medium text-slate-700 mb-1">Customer</label>
            <select
              value={customerId}
              onChange={(e) => setCustomerId(e.target.value)}
              className="w-full bg-white border border-slate-300 rounded-lg px-3 py-2 text-xs"
            >
              <option value="">Walk-in Cash Customer</option>
              {customers.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                  {c.allowCredit ? ` (Credit Limit: ${formatMoney(c.creditLimit, currency)})` : ''}
                </option>
              ))}
            </select>
          </div>

          <div className="relative">
            <label className="block font-medium text-slate-700 mb-1">Add Product to Sale</label>
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={productQuery}
                onChange={(e) => setProductQuery(e.target.value)}
                placeholder={loadingRefs ? 'Loading products...' : 'Search by name, SKU, or barcode...'}
                className="w-full bg-white border border-slate-300 rounded-lg pl-8 pr-3 py-2 text-xs"
              />
            </div>
            {productQuery.trim() && matchingProducts.length > 0 && (
              <div className="absolute z-20 left-0 right-0 mt-1 bg-white border border-slate-200 rounded-lg shadow-lg max-h-48 overflow-y-auto divide-y divide-slate-100">
                {matchingProducts.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => handleAddProduct(p)}
                    className="w-full px-3 py-2 text-left hover:bg-teal-50 flex items-center justify-between gap-2"
                  >
                    <span className="truncate font-medium text-slate-900">
                      {p.name}{' '}
                      <span className="font-mono text-[11px] text-slate-500">({p.sku})</span>
                    </span>
                    <span className="font-mono font-semibold text-teal-800 shrink-0">
                      {formatMoney(p.sellingPrice, currency)}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* Sale Items Table */}
        <div className="border border-slate-200 rounded-lg overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-slate-500">
                  <th className="px-3 py-2 font-medium">Product</th>
                  <th className="px-2 py-2 font-medium w-36">Unit</th>
                  <th className="px-2 py-2 font-medium text-right w-24">Qty</th>
                  <th className="px-2 py-2 font-medium text-right w-28">Unit Price</th>
                  <th className="px-2 py-2 font-medium text-right w-24">Discount</th>
                  <th className="px-3 py-2 font-medium text-right w-28">Line Total</th>
                  <th className="px-2 py-2 w-8" />
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {summary.computedLines.map((line) => {
                  const units = line.product?.units || [];
                  const baseCode = line.product?.baseUnit?.code || '';
                  return (
                    <tr key={line.lineId}>
                      <td className="px-3 py-2">
                        <div className="font-medium text-slate-900">
                          {line.product?.name || line.fallbackProductName}
                        </div>
                        {line.product && (
                          <div className="text-[11px] font-mono text-slate-500">{line.product.sku}</div>
                        )}
                        {canSeeFinancials && (
                          <div className="text-[11px] font-mono mt-0.5 text-slate-500">
                            Cost: {formatMoney(line.effectiveBaseCost, currency)}/{baseCode || 'base'} · COGS{' '}
                            {formatMoney(line.lineCost, currency)} ·{' '}
                            <span
                              className={
                                line.lineProfit < 0 ? 'font-semibold text-red-700' : 'text-emerald-700'
                              }
                            >
                              {line.lineProfit < 0 ? 'Loss ' : 'Profit '}
                              {formatMoney(line.lineProfit, currency)}
                            </span>
                          </div>
                        )}
                      </td>
                      <td className="px-2 py-2">
                        {units.length > 0 ? (
                          <select
                            value={line.unitId}
                            onChange={(e) => {
                              const nextUnitId = e.target.value;
                              const nextUnit = units.find((u) => u.unitId === nextUnitId);
                              const nextPrice = Number(nextUnit?.sellingPrice ?? 0);
                              setLines((prev) =>
                                prev.map((row) =>
                                  row.lineId === line.lineId
                                    ? {
                                        ...row,
                                        unitId: nextUnitId,
                                        unitPrice:
                                          nextPrice > 0 ? nextPrice.toFixed(2) : row.unitPrice,
                                      }
                                    : row
                                )
                              );
                            }}
                            className="w-full bg-white border border-slate-300 rounded px-2 py-1 text-xs"
                          >
                            {units.map((u) => {
                              const factor = Number(u.baseFactor);
                              const label =
                                factor !== 1 && baseCode
                                  ? `${u.unit?.code || 'UNIT'} (×${formatQty(factor, 2)} ${baseCode})`
                                  : u.unit?.code || 'UNIT';
                              return (
                                <option key={u.unitId} value={u.unitId}>
                                  {label}
                                </option>
                              );
                            })}
                          </select>
                        ) : (
                          <span className="font-mono text-slate-600">{line.fallbackUnitName}</span>
                        )}
                      </td>
                      <td className="px-2 py-2 text-right">
                        <input
                          type="number"
                          step={line.product?.allowDecimalQuantity === false ? '1' : '0.01'}
                          min={line.product?.allowDecimalQuantity === false ? '1' : '0.01'}
                          required
                          value={line.quantity}
                          onChange={(e) =>
                            setLines((prev) =>
                              prev.map((row) =>
                                row.lineId === line.lineId ? { ...row, quantity: e.target.value } : row
                              )
                            )
                          }
                          className="w-full bg-white border border-slate-300 rounded px-2 py-1 text-right font-mono"
                        />
                      </td>
                      <td className="px-2 py-2 text-right">
                        <input
                          type="number"
                          step="0.01"
                          min="0.01"
                          required
                          value={line.unitPrice}
                          onChange={(e) =>
                            setLines((prev) =>
                              prev.map((row) =>
                                row.lineId === line.lineId ? { ...row, unitPrice: e.target.value } : row
                              )
                            )
                          }
                          className="w-full bg-white border border-slate-300 rounded px-2 py-1 text-right font-mono"
                        />
                      </td>
                      <td className="px-2 py-2 text-right">
                        <input
                          type="number"
                          step="0.01"
                          min="0"
                          value={line.discount}
                          onChange={(e) =>
                            setLines((prev) =>
                              prev.map((row) =>
                                row.lineId === line.lineId ? { ...row, discount: e.target.value } : row
                              )
                            )
                          }
                          className="w-full bg-white border border-slate-300 rounded px-2 py-1 text-right font-mono"
                        />
                      </td>
                      <td className="px-3 py-2 text-right font-mono font-semibold text-slate-900">
                        {formatMoney(line.lineTotal, currency)}
                      </td>
                      <td className="px-2 py-2 text-right">
                        <button
                          type="button"
                          disabled={lines.length <= 1}
                          onClick={() =>
                            setLines((prev) => prev.filter((row) => row.lineId !== line.lineId))
                          }
                          className="p-1 text-slate-400 hover:text-red-600 disabled:opacity-30"
                          title={lines.length <= 1 ? 'At least one item is required' : 'Remove line'}
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>

        {/* Totals & Payments */}
        <div className="grid grid-cols-1 md:grid-cols-12 gap-4">
          <div className="md:col-span-7 border border-slate-200 rounded-lg p-3.5 space-y-2.5 bg-slate-50/70">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-slate-800">Payments Breakdown</span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleMatchPaymentTotal}
                  className="px-2 py-1 text-[11px] font-medium text-teal-800 bg-white border border-teal-300 hover:bg-teal-50 rounded"
                >
                  Match Total
                </button>
                <button
                  type="button"
                  onClick={() =>
                    setPayments((prev) => [
                      ...prev,
                      {
                        id: crypto.randomUUID(),
                        method: 'mpesa',
                        amount: summary.shortfall > 0 ? summary.shortfall.toFixed(2) : '',
                        providerReference: '',
                      },
                    ])
                  }
                  className="inline-flex items-center gap-1 text-[11px] font-medium text-teal-700 hover:text-teal-900"
                >
                  <Plus className="w-3 h-3" />
                  Split
                </button>
              </div>
            </div>

            {payments.map((p) => (
              <div key={p.id} className="grid grid-cols-12 gap-2 items-center">
                <div className="col-span-4">
                  <select
                    value={p.method}
                    onChange={(e) =>
                      setPayments((prev) =>
                        prev.map((row) => (row.id === p.id ? { ...row, method: e.target.value } : row))
                      )
                    }
                    className="w-full bg-white border border-slate-300 rounded px-2 py-1.5 text-xs"
                  >
                    <option value="cash">Cash</option>
                    <option value="mpesa">M-Pesa</option>
                    <option value="card">Card</option>
                    <option value="bank_transfer">Bank Transfer</option>
                    <option value="credit">Customer Credit</option>
                  </select>
                </div>
                <div className="col-span-4">
                  <input
                    type="text"
                    placeholder="Reference"
                    value={p.providerReference}
                    onChange={(e) =>
                      setPayments((prev) =>
                        prev.map((row) =>
                          row.id === p.id ? { ...row, providerReference: e.target.value } : row
                        )
                      )
                    }
                    className="w-full bg-white border border-slate-300 rounded px-2 py-1.5 text-xs font-mono"
                  />
                </div>
                <div className="col-span-3">
                  <input
                    type="number"
                    step="0.01"
                    min="0.01"
                    required
                    value={p.amount}
                    onChange={(e) =>
                      setPayments((prev) =>
                        prev.map((row) => (row.id === p.id ? { ...row, amount: e.target.value } : row))
                      )
                    }
                    className="w-full bg-white border border-slate-300 rounded px-2 py-1.5 text-right font-mono text-xs"
                  />
                </div>
                <div className="col-span-1 text-right">
                  {payments.length > 1 && (
                    <button
                      type="button"
                      onClick={() => setPayments((prev) => prev.filter((row) => row.id !== p.id))}
                      className="p-1 text-slate-400 hover:text-red-600"
                      aria-label="Remove payment"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>

          <div className="md:col-span-5 border border-slate-200 rounded-lg p-3.5 space-y-1.5 bg-slate-50">
            <div className="flex justify-between text-slate-600">
              <span>Subtotal</span>
              <span className="font-mono">{formatMoney(summary.subtotal, currency)}</span>
            </div>
            <div className="flex items-center justify-between text-slate-600">
              <span>Invoice Discount</span>
              <input
                type="number"
                step="0.01"
                min="0"
                value={invoiceDiscount}
                onChange={(e) => setInvoiceDiscount(e.target.value)}
                className="w-24 bg-white border border-slate-300 rounded px-2 py-0.5 text-right font-mono text-xs"
              />
            </div>
            <div className="flex justify-between text-slate-600">
              <span>VAT ({taxRate}% {taxMode})</span>
              <span className="font-mono">{formatMoney(summary.taxTotal, currency)}</span>
            </div>
            <div className="flex justify-between text-sm font-bold text-slate-900 pt-1.5 border-t border-slate-200">
              <span>Updated Total</span>
              <span className="font-mono text-teal-800">{formatMoney(summary.grandTotal, currency)}</span>
            </div>
            <div className="flex justify-between text-slate-600 pt-1">
              <span>Total Tendered</span>
              <span className="font-mono font-semibold">{formatMoney(summary.totalTendered, currency)}</span>
            </div>
            {summary.shortfall > 0.009 ? (
              <div className="flex justify-between text-red-700 font-semibold">
                <span>Shortfall</span>
                <span className="font-mono">{formatMoney(summary.shortfall, currency)}</span>
              </div>
            ) : (
              <div className="flex justify-between text-emerald-700 font-semibold">
                <span>Change / Credit</span>
                <span className="font-mono">
                  {formatMoney(summary.changeGiven, currency)}
                  {summary.creditUsed > 0 ? ` (Credit: ${formatMoney(summary.creditUsed, currency)})` : ''}
                </span>
              </div>
            )}
            {canSeeFinancials && (
              <div className="pt-2 mt-1 border-t border-slate-200 space-y-1">
                <div className="flex justify-between text-slate-600">
                  <span>Est. Cost (COGS)</span>
                  <span className="font-mono">{formatMoney(summary.estimatedCogs, currency)}</span>
                </div>
                <div
                  className={`flex justify-between font-semibold ${
                    summary.estimatedProfit < 0 ? 'text-red-700' : 'text-emerald-700'
                  }`}
                >
                  <span>Est. Gross Profit ({summary.estimatedMarginPct.toFixed(2)}%)</span>
                  <span className="font-mono">{formatMoney(summary.estimatedProfit, currency)}</span>
                </div>
                <label className="flex items-start gap-2 pt-1 text-[11px] text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={refreshCostFromProduct}
                    onChange={(e) => setRefreshCostFromProduct(e.target.checked)}
                    className="mt-0.5 rounded border-slate-300 text-teal-700"
                  />
                  <span>
                    Sync cost snapshot from each product’s current Purchase Cost per Base Unit
                  </span>
                </label>
              </div>
            )}
          </div>
        </div>

        {/* Notes & Mandatory Edit Reason */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label className="block font-medium text-slate-700 mb-1">Receipt Notes (Optional)</label>
            <input
              type="text"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Optional delivery or customer notes"
              className="w-full bg-white border border-slate-300 rounded-lg px-3 py-2 text-xs"
            />
          </div>
          <div>
            <label className="block font-medium text-slate-700 mb-1">
              Mandatory Edit Reason (Audit Trail) *
            </label>
            <input
              type="text"
              required
              value={editReason}
              onChange={(e) => setEditReason(e.target.value)}
              placeholder="e.g., Corrected item unit / quantity per owner approval"
              className="w-full bg-white border border-slate-300 rounded-lg px-3 py-2 text-xs"
            />
          </div>
        </div>

        <div className="flex justify-end gap-3 pt-2 border-t border-slate-200">
          <button
            type="button"
            disabled={saving}
            onClick={onClose}
            className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={saving || summary.shortfall > 0.009}
            className="px-4 py-2 text-xs font-semibold text-white bg-teal-700 hover:bg-teal-800 rounded-lg disabled:opacity-50"
          >
            {saving ? 'Saving & Reconciling...' : 'Save Sale Changes'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
