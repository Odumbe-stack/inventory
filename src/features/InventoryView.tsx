import React, { useCallback, useEffect, useState } from 'react';
import { ArrowLeftRight, CheckCircle2, History, SlidersHorizontal } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../components/ui/Toast';
import { Modal } from '../components/ui/Modal';
import { formatDateTime, formatMoney, formatProductQty, formatQty, isWholeNumberQty } from '../utils/formatters';
import { ProductHistoryModal } from './ProductHistoryModal';
import { ProductStockHistoryPanel } from './ProductStockHistoryPanel';
import type { InventoryBalanceRow, Product } from '../types/hims';

interface StockMovementRow {
  id: string;
  branchId: string;
  branchName: string;
  productId: string;
  productName: string;
  sku: string;
  quantityDelta: string;
  balanceAfter: string;
  movementType: string;
  sourceType: string;
  reason: string | null;
  createdAt: string;
}

interface TransferRow {
  id: string;
  transferNo: string;
  quantity: string;
  status: string;
  notes: string | null;
  dispatchedAt: string;
  receivedAt: string | null;
  fromBranch: { id: string; name: string; code: string } | null;
  toBranch: { id: string; name: string; code: string } | null;
  product: { id: string; name: string; sku: string } | null;
}

export function InventoryView({ initialTab = 'balances' }: { initialTab?: 'balances' | 'movements' | 'transfers' | 'history' }) {
  const { activeTenant, activeBranchId, branches, hasPermission, apiFetch } = useAuth();
  const { showToast } = useToast();

  const [tab, setTab] = useState<'balances' | 'movements' | 'transfers' | 'history'>(initialTab);
  const [balances, setBalances] = useState<InventoryBalanceRow[]>([]);
  const [movements, setMovements] = useState<StockMovementRow[]>([]);
  const [transfers, setTransfers] = useState<TransferRow[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [branchFilter, setBranchFilter] = useState<string>('');
  const [loading, setLoading] = useState(true);
  const [historyProduct, setHistoryProduct] = useState<{ id: string; name: string } | null>(null);

  // Adjustment modal
  const [adjustModalOpen, setAdjustModalOpen] = useState(false);
  const [adjBranchId, setAdjBranchId] = useState(activeBranchId);
  const [adjProductId, setAdjProductId] = useState('');
  const [adjType, setAdjType] = useState<'adjustment' | 'damage' | 'stock_count'>('adjustment');
  const [adjQty, setAdjQty] = useState('');
  const [adjReason, setAdjReason] = useState('');

  // Transfer modal
  const [transferModalOpen, setTransferModalOpen] = useState(false);
  const [trfFromBranchId, setTrfFromBranchId] = useState(activeBranchId);
  const [trfToBranchId, setTrfToBranchId] = useState('');
  const [trfProductId, setTrfProductId] = useState('');
  const [trfQty, setTrfQty] = useState('');
  const [trfNotes, setTrfNotes] = useState('');

  const hasMultipleBranches = branches.length > 1;

  useEffect(() => {
    if (!hasMultipleBranches && initialTab === 'transfers') {
      setTab('balances');
    } else {
      setTab(initialTab);
    }
  }, [hasMultipleBranches, initialTab]);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const qs = branchFilter ? `?branchId=${branchFilter}` : '';
      const [bRes, mRes, tRes, pRes] = await Promise.all([
        apiFetch<{ data: InventoryBalanceRow[] }>(`/inventory/balances${qs}`),
        apiFetch<{ data: StockMovementRow[] }>(`/inventory/movements${qs}`),
        apiFetch<{ data: TransferRow[] }>('/inventory/transfers'),
        apiFetch<{ data: Product[] }>('/products'),
      ]);
      setBalances(bRes.data);
      setMovements(mRes.data);
      setTransfers(tRes.data);
      setProducts(pRes.data);
    } catch (err: unknown) {
      showToast((err as Error)?.message || 'Failed to load inventory data.', 'error');
    } finally {
      setLoading(false);
    }
  }, [apiFetch, branchFilter, showToast]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const currency = activeTenant?.currency || 'KES';
  const tz = activeTenant?.timezone || 'Africa/Nairobi';
  const canAdjust = hasPermission('inventory:adjust');
  const canTransfer = hasPermission('inventory:transfer');

  const selectedAdjProduct = products.find((p) => p.id === adjProductId);
  const allowAdjDecimals = selectedAdjProduct?.allowDecimalQuantity !== false;
  const selectedTrfProduct = products.find((p) => p.id === trfProductId);
  const selectedAdjUnit = selectedAdjProduct?.baseUnit?.code || 'PCS';
  const effectiveAdjBranchId = adjBranchId || activeBranchId;
  const selectedAdjBalance =
    balances.find(
      (b) => b.branchId === effectiveAdjBranchId && b.productId === adjProductId
    ) ||
    selectedAdjProduct?.balances?.find((b) => b.branchId === effectiveAdjBranchId);
  const currentAdjStock = Number(selectedAdjBalance?.quantity || 0);
  const parsedAdjInput = Number(adjQty);
  const hasValidAdjInput = adjQty.trim() !== '' && Number.isFinite(parsedAdjInput);
  const computedAdjNewStock = !hasValidAdjInput
    ? currentAdjStock
    : adjType === 'stock_count'
      ? parsedAdjInput
      : adjType === 'damage'
        ? currentAdjStock - parsedAdjInput
        : currentAdjStock + parsedAdjInput;
  const computedAdjDelta = computedAdjNewStock - currentAdjStock;

  const handleAdjustSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!hasValidAdjInput) {
      showToast('Enter a valid numeric quantity.', 'error');
      return;
    }
    if (selectedAdjProduct?.allowDecimalQuantity === false && !isWholeNumberQty(adjQty)) {
      showToast(`"${selectedAdjProduct.name}" does not allow decimal quantities. Enter a whole number.`, 'error');
      return;
    }
    if (adjType === 'adjustment' && parsedAdjInput === 0) {
      showToast('Enter a non-zero quantity to add or deduct.', 'error');
      return;
    }
    try {
      await apiFetch('/inventory/adjustments', {
        method: 'POST',
        body: JSON.stringify({
          branchId: effectiveAdjBranchId,
          productId: adjProductId,
          adjustmentType: adjType,
          quantity: adjQty,
          reason: adjReason,
        }),
      });
      showToast('Stock adjustment recorded in movement ledger.');
      setAdjustModalOpen(false);
      setAdjQty('');
      setAdjReason('');
      await loadData();
    } catch (err: unknown) {
      showToast((err as Error)?.message || 'Failed to adjust stock.', 'error');
    }
  };

  const handleTransferSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (selectedTrfProduct?.allowDecimalQuantity === false && !isWholeNumberQty(trfQty)) {
      showToast(`"${selectedTrfProduct.name}" does not allow decimal quantities. Enter a whole number.`, 'error');
      return;
    }
    try {
      await apiFetch('/inventory/transfers', {
        method: 'POST',
        body: JSON.stringify({
          fromBranchId: trfFromBranchId,
          toBranchId: trfToBranchId,
          productId: trfProductId,
          quantity: trfQty,
          notes: trfNotes,
        }),
      });
      showToast('Branch transfer dispatched (in transit).');
      setTransferModalOpen(false);
      setTrfQty('');
      setTrfNotes('');
      await loadData();
    } catch (err: unknown) {
      showToast((err as Error)?.message || 'Failed to dispatch transfer.', 'error');
    }
  };

  const handleReceiveTransfer = async (id: string) => {
    try {
      await apiFetch(`/inventory/transfers/${id}/receive`, { method: 'POST' });
      showToast('Transfer received into destination branch stock.');
      await loadData();
    } catch (err: unknown) {
      showToast((err as Error)?.message || 'Failed to receive transfer.', 'error');
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="inline-flex items-center gap-1 p-1 bg-slate-200/70 rounded-lg">
          <button
            type="button"
            onClick={() => setTab('balances')}
            className={`px-3.5 py-1.5 text-xs font-semibold rounded-md transition-colors ${
              tab === 'balances' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
            }`}
          >
            Stock On Hand &amp; Reconciliation
          </button>
          <button
            type="button"
            onClick={() => setTab('movements')}
            className={`px-3.5 py-1.5 text-xs font-semibold rounded-md transition-colors ${
              tab === 'movements' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
            }`}
          >
            Movement Ledger ({movements.length})
          </button>
          {hasMultipleBranches && (
            <button
              type="button"
              onClick={() => setTab('transfers')}
              className={`px-3.5 py-1.5 text-xs font-semibold rounded-md transition-colors ${
                tab === 'transfers' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
              }`}
            >
              Branch Transfers ({transfers.length})
            </button>
          )}
          <button
            type="button"
            onClick={() => setTab('history')}
            className={`px-3.5 py-1.5 text-xs font-semibold rounded-md transition-colors ${
              tab === 'history' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
            }`}
          >
            Product Stock History
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          {hasMultipleBranches && (
            <select
              value={branchFilter}
              onChange={(e) => setBranchFilter(e.target.value)}
              className="bg-white border border-slate-300 rounded-lg px-3 py-2 text-xs font-medium text-slate-700"
            >
              <option value="">All Branches</option>
              {branches.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.code} — {b.name}
                </option>
              ))}
            </select>
          )}

          {canAdjust && (
            <button
              type="button"
              onClick={() => {
                setAdjBranchId(activeBranchId);
                setAdjProductId(products[0]?.id || '');
                setAdjType('adjustment');
                setAdjQty('');
                setAdjReason('');
                setAdjustModalOpen(true);
              }}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-slate-800 bg-white border border-slate-300 rounded-lg hover:bg-slate-50"
            >
              <SlidersHorizontal className="w-3.5 h-3.5" />
              Adjust / Count Stock
            </button>
          )}

          {canTransfer && branches.length > 1 && (
            <button
              type="button"
              onClick={() => {
                setTrfFromBranchId(activeBranchId);
                setTrfToBranchId(branches.find((b) => b.id !== activeBranchId)?.id || '');
                setTrfProductId(products[0]?.id || '');
                setTransferModalOpen(true);
              }}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-teal-700 hover:bg-teal-800 rounded-lg"
            >
              <ArrowLeftRight className="w-3.5 h-3.5" />
              New Transfer
            </button>
          )}
        </div>
      </div>

      {tab === 'balances' && (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          {loading ? (
            <div className="p-8 text-center text-sm text-slate-500">Loading stock balances...</div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs border-collapse">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-slate-500">
                    <th className="px-4 py-3 font-medium">SKU / Product</th>
                    {hasMultipleBranches && <th className="px-4 py-3 font-medium">Branch</th>}
                    <th className="px-4 py-3 font-medium text-right">Available</th>
                    <th className="px-4 py-3 font-medium text-right">Damaged</th>
                    <th className="px-4 py-3 font-medium text-right">In Transit</th>
                    <th className="px-4 py-3 font-medium text-right">Valuation</th>
                    <th className="px-4 py-3 font-medium">Ledger Reconciliation</th>
                    <th className="px-4 py-3 font-medium text-right">History</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {balances.map((b) => {
                    const qty = Number(b.quantity);
                    const thresh = Number(b.reorderThreshold || 0);
                    const val = Math.max(0, qty) * Number(b.purchaseCost || 0);
                    return (
                      <tr key={b.id} className="hover:bg-slate-50">
                        <td className="px-4 py-3">
                          <button
                            type="button"
                            onClick={() =>
                              setHistoryProduct({ id: b.productId, name: b.productName || b.sku || '' })
                            }
                            className="font-medium text-slate-900 hover:text-teal-800 hover:underline text-left"
                          >
                            {b.productName}
                          </button>
                          <div className="font-mono text-[11px] text-slate-500">{b.sku}</div>
                        </td>
                        {hasMultipleBranches && (
                          <td className="px-4 py-3 text-slate-700">
                            {b.branchCode} — {b.branchName}
                          </td>
                        )}
                        <td
                          className={`px-4 py-3 text-right font-mono font-semibold ${
                            qty <= 0
                              ? 'text-red-700'
                              : qty <= thresh
                                ? 'text-amber-700'
                                : 'text-slate-900'
                          }`}
                        >
                          {formatQty(b.quantity, 2)} {b.unitCode}
                        </td>
                        <td className="px-4 py-3 text-right font-mono text-slate-600">
                          {formatQty(b.damagedQuantity, 2)}
                        </td>
                        <td className="px-4 py-3 text-right font-mono text-slate-600">
                          {formatQty(b.inTransitQuantity, 2)}
                        </td>
                        <td className="px-4 py-3 text-right font-mono text-slate-900">
                          {formatMoney(val, currency)}
                        </td>
                        <td className="px-4 py-3">
                          <span
                            className={`inline-flex items-center gap-1 font-mono text-[11px] font-medium ${
                              b.reconciled ? 'text-emerald-700' : 'text-red-700'
                            }`}
                          >
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            {b.reconciled
                              ? `Matched (${formatQty(b.ledgerSum, 2)})`
                              : `Drift: ${formatQty(b.ledgerSum, 2)}`}
                          </span>
                        </td>
                        <td className="px-4 py-3 text-right">
                          <div className="inline-flex items-center justify-end gap-2">
                            {canAdjust && (
                              <button
                                type="button"
                                onClick={() => {
                                  setAdjBranchId(b.branchId);
                                  setAdjProductId(b.productId);
                                  setAdjType('adjustment');
                                  setAdjQty('');
                                  setAdjReason('');
                                  setAdjustModalOpen(true);
                                }}
                                className="inline-flex items-center gap-1 px-2.5 py-1 border border-slate-300 bg-white rounded text-slate-700 hover:bg-slate-50"
                              >
                                <SlidersHorizontal className="w-3 h-3" />
                                Adjust
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() =>
                                setHistoryProduct({ id: b.productId, name: b.productName || b.sku || '' })
                              }
                              className="inline-flex items-center gap-1 px-2.5 py-1 border border-teal-200 bg-teal-50/60 rounded text-teal-800 hover:bg-teal-100/70"
                            >
                              <History className="w-3 h-3" />
                              History
                            </button>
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
      )}

      {tab === 'movements' && (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs border-collapse">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-slate-500">
                  <th className="px-4 py-3 font-medium">Timestamp</th>
                  <th className="px-4 py-3 font-medium">Product</th>
                  {hasMultipleBranches && <th className="px-4 py-3 font-medium">Branch</th>}
                  <th className="px-4 py-3 font-medium">Movement Type</th>
                  <th className="px-4 py-3 font-medium text-right">Delta (Base)</th>
                  <th className="px-4 py-3 font-medium text-right">Balance After</th>
                  <th className="px-4 py-3 font-medium">Reason / Source</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {movements.map((m) => {
                  const delta = Number(m.quantityDelta);
                  return (
                    <tr key={m.id} className="hover:bg-slate-50">
                      <td className="px-4 py-3 font-mono text-slate-500 whitespace-nowrap">
                        {formatDateTime(m.createdAt, tz)}
                      </td>
                      <td className="px-4 py-3">
                        <button
                          type="button"
                          onClick={() => setHistoryProduct({ id: m.productId, name: m.productName })}
                          className="font-medium text-slate-900 hover:text-teal-800 hover:underline text-left"
                        >
                          {m.productName}
                        </button>
                        <div className="font-mono text-[11px] text-slate-500">{m.sku}</div>
                      </td>
                      {hasMultipleBranches && (
                        <td className="px-4 py-3 text-slate-700">{m.branchName}</td>
                      )}
                      <td className="px-4 py-3 font-mono text-[11px] uppercase text-slate-700">
                        {m.movementType.replace('_', ' ')}
                      </td>
                      <td
                        className={`px-4 py-3 text-right font-mono font-semibold ${
                          delta > 0 ? 'text-emerald-700' : delta < 0 ? 'text-red-700' : 'text-slate-500'
                        }`}
                      >
                        {delta > 0 ? `+${formatQty(delta, 2)}` : formatQty(delta, 2)}
                      </td>
                      <td className="px-4 py-3 text-right font-mono text-slate-900">
                        {formatQty(m.balanceAfter, 2)}
                      </td>
                      <td className="px-4 py-3 text-slate-600">{m.reason || m.sourceType}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {tab === 'transfers' && (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs border-collapse">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-slate-500">
                  <th className="px-4 py-3 font-medium">Transfer #</th>
                  <th className="px-4 py-3 font-medium">Product</th>
                  <th className="px-4 py-3 font-medium">Route</th>
                  <th className="px-4 py-3 font-medium text-right">Base Qty</th>
                  <th className="px-4 py-3 font-medium">Status</th>
                  <th className="px-4 py-3 font-medium text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {transfers.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="px-4 py-8 text-center text-slate-500">
                      No branch transfers dispatched yet.
                    </td>
                  </tr>
                ) : (
                  transfers.map((t) => (
                    <tr key={t.id} className="hover:bg-slate-50">
                      <td className="px-4 py-3 font-mono font-semibold text-slate-900">
                        {t.transferNo}
                        <div className="text-[11px] font-normal text-slate-500">
                          {formatDateTime(t.dispatchedAt, tz)}
                        </div>
                      </td>
                      <td className="px-4 py-3">
                        <div className="font-medium text-slate-900">{t.product?.name}</div>
                        <div className="font-mono text-[11px] text-slate-500">{t.product?.sku}</div>
                      </td>
                      <td className="px-4 py-3 text-slate-700">
                        {t.fromBranch?.code} → {t.toBranch?.code}
                      </td>
                      <td className="px-4 py-3 text-right font-mono font-semibold">
                        {formatQty(t.quantity, 2)}
                      </td>
                      <td className="px-4 py-3">
                        <span
                          className={`font-medium capitalize ${
                            t.status === 'received' ? 'text-emerald-700' : 'text-amber-700'
                          }`}
                        >
                          {t.status.replace('_', ' ')}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-right">
                        {t.status === 'in_transit' && canTransfer && (
                          <button
                            type="button"
                            onClick={() => handleReceiveTransfer(t.id)}
                            className="px-3 py-1.5 text-xs font-semibold text-white bg-teal-700 hover:bg-teal-800 rounded"
                          >
                            Confirm Receipt
                          </button>
                        )}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {tab === 'history' && <ProductStockHistoryPanel productsList={products} />}

      {/* Adjustment / Count Modal */}
      <Modal
        open={adjustModalOpen}
        onClose={() => setAdjustModalOpen(false)}
        title="Record Stock Adjustment / Count"
        subtitle="All changes write an immutable stock_movements ledger entry with mandatory reason."
      >
        <form onSubmit={handleAdjustSubmit} className="space-y-4">
          <div className={hasMultipleBranches ? 'grid grid-cols-1 sm:grid-cols-2 gap-4' : ''}>
            {hasMultipleBranches && (
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Branch</label>
                <select
                  value={adjBranchId}
                  onChange={(e) => setAdjBranchId(e.target.value)}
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
              <label className="block text-xs font-medium text-slate-700 mb-1">Operation Type</label>
              <select
                value={adjType}
                onChange={(e) => setAdjType(e.target.value as typeof adjType)}
                className="w-full border border-slate-300 rounded-lg px-3 py-2 text-xs"
              >
                <option value="adjustment">Quantity Adjustment (+/-)</option>
                <option value="damage">Damaged Write-Off (Quarantine)</option>
                <option value="stock_count">Physical Stock Count (Set Exact)</option>
              </select>
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">Product</label>
            <select
              required
              value={adjProductId}
              onChange={(e) => setAdjProductId(e.target.value)}
              className="w-full border border-slate-300 rounded-lg px-3 py-2 text-xs"
            >
              {products.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.sku} — {p.name} ({p.baseUnit?.code})
                </option>
              ))}
            </select>
          </div>

          <div className="p-3 bg-slate-50 border border-slate-200 rounded-lg space-y-1.5 text-xs">
            <div className="flex items-center justify-between">
              <span className="text-slate-600">Current Stock On Hand</span>
              <span className="font-mono font-semibold text-slate-900">
                {formatProductQty(currentAdjStock, allowAdjDecimals)} {selectedAdjUnit}
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-slate-600">New Stock After Adjustment</span>
              <span
                className={`font-mono font-bold ${
                  !activeTenant?.allowNegativeStock && computedAdjNewStock < 0
                    ? 'text-red-700'
                    : computedAdjDelta > 0
                      ? 'text-emerald-700'
                      : computedAdjDelta < 0
                        ? 'text-amber-700'
                        : 'text-slate-800'
                }`}
              >
                {formatProductQty(computedAdjNewStock, allowAdjDecimals)} {selectedAdjUnit}
                {computedAdjDelta !== 0 && (
                  <span className="ml-1.5 font-normal">
                    ({computedAdjDelta > 0 ? '+' : ''}
                    {formatProductQty(computedAdjDelta, allowAdjDecimals)})
                  </span>
                )}
              </span>
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              {adjType === 'stock_count'
                ? `Counted Physical Quantity (${selectedAdjUnit})`
                : adjType === 'damage'
                  ? `Damaged Quantity to Quarantine (${selectedAdjUnit})`
                  : `Quantity to Add / Deduct (${selectedAdjUnit})`}
            </label>
            <input
              type="number"
              step={allowAdjDecimals ? '0.01' : '1'}
              required
              placeholder={adjType === 'adjustment' ? 'e.g. 17 to add, -5 to deduct' : '0'}
              value={adjQty}
              onChange={(e) => setAdjQty(e.target.value)}
              className="w-full border border-slate-300 rounded-lg px-3 py-2 text-xs font-mono"
            />
            {adjType === 'adjustment' && (
              <p className="mt-1 text-[11px] text-slate-500">
                Current stock ({formatProductQty(currentAdjStock, allowAdjDecimals)} {selectedAdjUnit}) is kept intact — enter only the difference.
              </p>
            )}
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">Mandatory Reason</label>
            <input
              type="text"
              required
              value={adjReason}
              onChange={(e) => setAdjReason(e.target.value)}
              placeholder="e.g., Weekly cycle count reconciliation or torn cement bag"
              className="w-full border border-slate-300 rounded-lg px-3 py-2 text-xs"
            />
          </div>

          <div className="flex justify-end gap-3 pt-2">
            <button
              type="button"
              onClick={() => setAdjustModalOpen(false)}
              className="px-4 py-2 text-xs font-medium text-slate-700 border border-slate-300 rounded-lg"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="px-4 py-2 text-xs font-semibold text-white bg-teal-700 hover:bg-teal-800 rounded-lg"
            >
              Commit Ledger Movement
            </button>
          </div>
        </form>
      </Modal>

      {/* Branch Transfer Modal */}
      <Modal
        open={transferModalOpen}
        onClose={() => setTransferModalOpen(false)}
        title="Dispatch Inter-Branch Transfer"
        subtitle="Stock moves to in-transit until received by destination branch."
      >
        <form onSubmit={handleTransferSubmit} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">From Branch</label>
              <select
                value={trfFromBranchId}
                onChange={(e) => setTrfFromBranchId(e.target.value)}
                className="w-full border border-slate-300 rounded-lg px-3 py-2 text-xs"
              >
                {branches.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.code} — {b.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">To Branch</label>
              <select
                value={trfToBranchId}
                onChange={(e) => setTrfToBranchId(e.target.value)}
                className="w-full border border-slate-300 rounded-lg px-3 py-2 text-xs"
              >
                {branches.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.code} — {b.name}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">Product</label>
            <select
              required
              value={trfProductId}
              onChange={(e) => setTrfProductId(e.target.value)}
              className="w-full border border-slate-300 rounded-lg px-3 py-2 text-xs"
            >
              {products.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.sku} — {p.name} ({p.baseUnit?.code})
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">Quantity (Base Units)</label>
            <input
              type="number"
              step={selectedTrfProduct?.allowDecimalQuantity === false ? '1' : '0.01'}
              min={selectedTrfProduct?.allowDecimalQuantity === false ? '1' : '0.01'}
              required
              value={trfQty}
              onChange={(e) => setTrfQty(e.target.value)}
              className="w-full border border-slate-300 rounded-lg px-3 py-2 text-xs font-mono"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">Dispatch Notes</label>
            <input
              type="text"
              value={trfNotes}
              onChange={(e) => setTrfNotes(e.target.value)}
              placeholder="Waybill or driver reference"
              className="w-full border border-slate-300 rounded-lg px-3 py-2 text-xs"
            />
          </div>

          <div className="flex justify-end gap-3 pt-2">
            <button
              type="button"
              onClick={() => setTransferModalOpen(false)}
              className="px-4 py-2 text-xs font-medium text-slate-700 border border-slate-300 rounded-lg"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="px-4 py-2 text-xs font-semibold text-white bg-teal-700 hover:bg-teal-800 rounded-lg"
            >
              Dispatch Stock
            </button>
          </div>
        </form>
      </Modal>
      <ProductHistoryModal
        open={Boolean(historyProduct)}
        productId={historyProduct?.id || null}
        productLabel={historyProduct?.name}
        onClose={() => setHistoryProduct(null)}
      />
    </div>
  );
}
