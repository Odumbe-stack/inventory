import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Plus, PackageCheck, CreditCard, Trash2, Pencil, Search, AlertTriangle, X, ShoppingBag } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../components/ui/Toast';
import { Modal } from '../components/ui/Modal';
import { formatDateTime, formatMoney, formatProductQty, formatQty, isWholeNumberQty } from '../utils/formatters';
import type { Product, PurchaseOrder, Supplier } from '../types/hims';

interface PoDraftItem {
  productId: string;
  unitId: string;
  orderedQty: string;
  unitCost: string;
}

interface DirectPurchaseDraftItem {
  productId: string;
  unitId: string;
  quantity: string;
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

  const [listSearch, setListSearch] = useState('');

  // New PO Modal
  const [poModalOpen, setPoModalOpen] = useState(false);
  const [poSupplierId, setPoSupplierId] = useState('');
  const [poSupplierSearch, setPoSupplierSearch] = useState('');
  const [poBranchId, setPoBranchId] = useState(activeBranchId);
  const [poInvoice, setPoInvoice] = useState('');
  const [poNotes, setPoNotes] = useState('');
  const [poItems, setPoItems] = useState<PoDraftItem[]>([]);
  const [poProductSearch, setPoProductSearch] = useState('');
  const [poLowStockOnly, setPoLowStockOnly] = useState(false);

  // Direct Purchase Modal (buy without prior PO and add straight to stock)
  const [dpModalOpen, setDpModalOpen] = useState(false);
  const [dpSupplierId, setDpSupplierId] = useState('walk-in');
  const [dpSupplierSearch, setDpSupplierSearch] = useState('');
  const [dpBranchId, setDpBranchId] = useState(activeBranchId);
  const [dpInvoice, setDpInvoice] = useState('');
  const [dpNotes, setDpNotes] = useState('');
  const [dpItems, setDpItems] = useState<DirectPurchaseDraftItem[]>([]);
  const [dpProductSearch, setDpProductSearch] = useState('');
  const [dpLowStockOnly, setDpLowStockOnly] = useState(false);
  const [dpPaymentStatus, setDpPaymentStatus] = useState<'paid' | 'partial' | 'credit'>('paid');
  const [dpPaidAmount, setDpPaidAmount] = useState('');
  const [dpPaymentMethod, setDpPaymentMethod] = useState<'cash' | 'mpesa' | 'bank_transfer' | 'cheque'>('cash');
  const [dpPaymentRef, setDpPaymentRef] = useState('');
  const [dpUpdateProductCost, setDpUpdateProductCost] = useState(false);
  const [dpSubmitting, setDpSubmitting] = useState(false);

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
  const supplierPaymentIdempotencyKey = useRef<string | null>(null);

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

  const getBranchStock = useCallback(
    (p: Product, branchId: string) => {
      const bal = p.balances.find((b) => b.branchId === branchId);
      return Number(bal?.quantity || 0);
    },
    []
  );

  const filteredSuppliersForPo = useMemo(() => {
    const q = poSupplierSearch.trim().toLowerCase();
    if (!q) return suppliers;
    return suppliers.filter((s) =>
      [s.name, s.taxPin, s.contactPerson, s.phone]
        .filter(Boolean)
        .some((v) => String(v).toLowerCase().includes(q))
    );
  }, [poSupplierSearch, suppliers]);

  const filteredSuppliersForDp = useMemo(() => {
    const q = dpSupplierSearch.trim().toLowerCase();
    const namedSuppliers = suppliers.filter((s) => s.name !== 'Walk-in / Direct Purchase');
    if (!q) return namedSuppliers;
    return namedSuppliers.filter((s) =>
      [s.name, s.taxPin, s.contactPerson, s.phone]
        .filter(Boolean)
        .some((v) => String(v).toLowerCase().includes(q))
    );
  }, [dpSupplierSearch, suppliers]);

  const rankProductsForPicker = useCallback(
    (search: string, lowStockOnly: boolean, targetBranchId: string) => {
      const branchId = targetBranchId || activeBranchId || branches[0]?.id || '';
      const q = search.trim().toLowerCase();
      const tokens = q.split(/\s+/).filter(Boolean);

      if (tokens.length === 0 && !lowStockOnly) {
        return [];
      }

      const scored: Array<{ product: Product; score: number; stock: number }> = [];
      for (const p of products) {
        if (p.isArchived) continue;
        const stock = getBranchStock(p, branchId);
        const thresh = Number(p.reorderThreshold || 0);
        if (lowStockOnly && stock > thresh) continue;

        if (tokens.length === 0) {
          scored.push({ product: p, score: stock <= 0 ? 20 : 10, stock });
          continue;
        }

        const sku = p.sku.toLowerCase();
        const name = p.name.toLowerCase();
        const barcode = (p.barcode || '').toLowerCase();
        const cat = (p.category?.name || '').toLowerCase();
        const unitCodes = p.units.map((u) => (u.barcode || '').toLowerCase()).join(' ');
        const haystack = `${sku} ${name} ${barcode} ${cat} ${unitCodes}`;

        if (!tokens.every((t) => haystack.includes(t))) continue;

        let score = 20;
        if (sku === q || barcode === q) score = 100;
        else if (sku.startsWith(q) || name.startsWith(q)) score = 80;
        else if (name.includes(q) || sku.includes(q)) score = 60;

        scored.push({ product: p, score, stock });
      }

      scored.sort((a, b) => b.score - a.score || a.product.name.localeCompare(b.product.name));
      return scored.slice(0, 24);
    },
    [activeBranchId, branches, getBranchStock, products]
  );

  const rankedPoProducts = useMemo(
    () => rankProductsForPicker(poProductSearch, poLowStockOnly, poBranchId),
    [poBranchId, poLowStockOnly, poProductSearch, rankProductsForPicker]
  );

  const rankedDpProducts = useMemo(
    () => rankProductsForPicker(dpProductSearch, dpLowStockOnly, dpBranchId),
    [dpBranchId, dpLowStockOnly, dpProductSearch, rankProductsForPicker]
  );

  const filteredOrders = useMemo(() => {
    const q = listSearch.trim().toLowerCase();
    if (!q) return orders;
    return orders.filter((po) => {
      const base = [
        po.poNumber,
        po.supplier?.name,
        po.invoiceNumber,
        po.branch?.name,
        po.branch?.code,
        po.status,
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      if (base.includes(q)) return true;
      return po.items.some((i) => i.product?.name?.toLowerCase().includes(q));
    });
  }, [listSearch, orders]);

  const filteredSuppliers = useMemo(() => {
    const q = listSearch.trim().toLowerCase();
    if (!q) return suppliers;
    return suppliers.filter((s) =>
      [s.name, s.taxPin, s.contactPerson, s.phone, s.email, s.address]
        .filter(Boolean)
        .some((v) => String(v).toLowerCase().includes(q))
    );
  }, [listSearch, suppliers]);

  const poDraftTotal = useMemo(
    () =>
      poItems.reduce(
        (sum, line) => sum + (Number(line.orderedQty) || 0) * (Number(line.unitCost) || 0),
        0
      ),
    [poItems]
  );

  const dpDraftTotal = useMemo(
    () =>
      dpItems.reduce(
        (sum, line) => sum + (Number(line.quantity) || 0) * (Number(line.unitCost) || 0),
        0
      ),
    [dpItems]
  );

  const addProductToPo = (p: Product) => {
    setPoItems((prev) => {
      const existingIdx = prev.findIndex((row) => row.productId === p.id);
      if (existingIdx >= 0) {
        return prev.map((row, i) => {
          if (i !== existingIdx) return row;
          const nextQty = (Number(row.orderedQty) || 0) + 1;
          return { ...row, orderedQty: String(Number(nextQty.toFixed(2))) };
        });
      }
      return [
        ...prev,
        {
          productId: p.id,
          unitId: p.baseUnitId,
          orderedQty: '1',
          unitCost: Number(p.purchaseCost || 0).toFixed(2),
        },
      ];
    });
  };

  const addAllLowStockToPo = () => {
    const branchId = poBranchId || activeBranchId || branches[0]?.id || '';
    const lowItems = products.filter(
      (p) => !p.isArchived && getBranchStock(p, branchId) <= Number(p.reorderThreshold || 0)
    );
    if (lowItems.length === 0) {
      showToast('No low-stock items found for this branch.');
      return;
    }

    const existingIds = new Set(poItems.map((row) => row.productId));
    const additions: PoDraftItem[] = [];
    for (const p of lowItems) {
      if (existingIds.has(p.id)) continue;
      const stock = getBranchStock(p, branchId);
      const thresh = Number(p.reorderThreshold || 0);
      const suggested = Math.max(1, Math.ceil(thresh - stock + Math.max(5, thresh)));
      additions.push({
        productId: p.id,
        unitId: p.baseUnitId,
        orderedQty: String(suggested),
        unitCost: Number(p.purchaseCost || 0).toFixed(2),
      });
    }

    if (additions.length === 0) {
      showToast('All low-stock items are already in the order.');
      return;
    }

    setPoItems((prev) => {
      const prevIds = new Set(prev.map((row) => row.productId));
      const uniqueAdditions = additions.filter((item) => !prevIds.has(item.productId));
      return uniqueAdditions.length > 0 ? [...prev, ...uniqueAdditions] : prev;
    });
    showToast(`Added ${additions.length} low-stock item${additions.length === 1 ? '' : 's'} to order.`);
  };

  const addProductToDirectPurchase = (p: Product) => {
    const defaultUnit =
      p.units.find((u) => u.isDefaultPurchaseUnit) ||
      p.units.find((u) => u.unitId === p.baseUnitId) ||
      p.units[0];
    const unitId = defaultUnit?.unitId || p.baseUnitId;
    const factor = Number(defaultUnit?.baseFactor || 1);
    const defaultCost = (Number(p.purchaseCost || 0) * factor).toFixed(2);

    setDpItems((prev) => {
      const existingIdx = prev.findIndex((row) => row.productId === p.id);
      if (existingIdx >= 0) {
        return prev.map((row, i) => {
          if (i !== existingIdx) return row;
          const nextQty = (Number(row.quantity) || 0) + 1;
          return { ...row, quantity: String(Number(nextQty.toFixed(2))) };
        });
      }
      return [
        ...prev,
        {
          productId: p.id,
          unitId,
          quantity: '1',
          unitCost: defaultCost,
        },
      ];
    });
  };

  const openDirectPurchaseModal = () => {
    setDpSupplierId('walk-in');
    setDpSupplierSearch('');
    setDpBranchId(activeBranchId || branches[0]?.id || '');
    setDpInvoice('');
    setDpNotes('');
    setDpProductSearch('');
    setDpLowStockOnly(false);
    setDpItems([]);
    setDpPaymentStatus('paid');
    setDpPaidAmount('');
    setDpPaymentMethod('cash');
    setDpPaymentRef('');
    setDpUpdateProductCost(false);
    setDpModalOpen(true);
  };

  const handleRecordDirectPurchase = async (e: React.FormEvent) => {
    e.preventDefault();
    if (dpItems.length === 0) {
      showToast('Search and add at least one product to record this purchase.', 'error');
      return;
    }
    const invalidWholeDp = dpItems.find((line) => {
      const prod = products.find((p) => p.id === line.productId);
      return prod?.allowDecimalQuantity === false && !isWholeNumberQty(line.quantity);
    });
    if (invalidWholeDp) {
      const prod = products.find((p) => p.id === invalidWholeDp.productId);
      showToast(`"${prod?.name || 'Product'}" does not allow decimal quantities. Enter a whole number.`, 'error');
      return;
    }
    if (dpPaymentStatus === 'partial') {
      const partialVal = Number(dpPaidAmount);
      if (!Number.isFinite(partialVal) || partialVal < 0 || partialVal > Number(dpDraftTotal.toFixed(2))) {
        showToast('Partial payment must be between 0.00 and the purchase total.', 'error');
        return;
      }
    }

    setDpSubmitting(true);
    try {
      const normalizedItems = dpItems.map((line) => {
        const prod = products.find((p) => p.id === line.productId);
        return prod?.allowDecimalQuantity === false
          ? { ...line, quantity: String(Math.round(Number(line.quantity))) }
          : line;
      });
      await apiFetch('/purchases', {
        method: 'POST',
        body: JSON.stringify({
          branchId: dpBranchId,
          supplierId: dpSupplierId === 'walk-in' ? null : dpSupplierId,
          invoiceNumber: dpInvoice,
          notes: dpNotes,
          paymentStatus: dpPaymentStatus,
          paidAmount: dpPaymentStatus === 'partial' ? dpPaidAmount : undefined,
          paymentMethod: dpPaymentMethod,
          paymentReference: dpPaymentRef,
          updateProductCost: dpUpdateProductCost,
          items: normalizedItems,
        }),
      });
      showToast('Purchase recorded and stock added immediately.');
      setDpModalOpen(false);
      await loadData();
    } catch (err: unknown) {
      showToast((err as Error)?.message || 'Failed to record purchase.', 'error');
    } finally {
      setDpSubmitting(false);
    }
  };

  const openNewPoModal = () => {
    setPoSupplierId(suppliers[0]?.id || '');
    setPoSupplierSearch('');
    setPoBranchId(activeBranchId || branches[0]?.id || '');
    setPoInvoice('');
    setPoNotes('');
    setPoProductSearch('');
    setPoLowStockOnly(false);
    setPoItems([]);
    setPoModalOpen(true);
  };

  const handleCreatePo = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!poSupplierId) {
      showToast('Please select a supplier.', 'error');
      return;
    }
    if (poItems.length === 0) {
      showToast('Search and add at least one product to the purchase order.', 'error');
      return;
    }
    const invalidWholePo = poItems.find((line) => {
      const prod = products.find((p) => p.id === line.productId);
      return prod?.allowDecimalQuantity === false && !isWholeNumberQty(line.orderedQty);
    });
    if (invalidWholePo) {
      const prod = products.find((p) => p.id === invalidWholePo.productId);
      showToast(`"${prod?.name || 'Product'}" does not allow decimal quantities. Enter a whole number.`, 'error');
      return;
    }
    try {
      const normalizedPoItems = poItems.map((line) => {
        const prod = products.find((p) => p.id === line.productId);
        return prod?.allowDecimalQuantity === false
          ? { ...line, orderedQty: String(Math.round(Number(line.orderedQty))) }
          : line;
      });
      await apiFetch('/purchase-orders', {
        method: 'POST',
        body: JSON.stringify({
          branchId: poBranchId,
          supplierId: poSupplierId,
          invoiceNumber: poInvoice,
          notes: poNotes,
          items: normalizedPoItems,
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
    for (const [poItemId, val] of Object.entries(grnLines)) {
      const poItem = receivePo.items.find((i) => i.id === poItemId);
      const prod = products.find((p) => p.id === poItem?.productId);
      if (prod?.allowDecimalQuantity === false) {
        if (
          (Number(val.acceptedQty || 0) > 0 && !isWholeNumberQty(val.acceptedQty)) ||
          (Number(val.rejectedQty || 0) > 0 && !isWholeNumberQty(val.rejectedQty))
        ) {
          showToast(`"${prod.name}" does not allow decimal quantities. Enter a whole number.`, 'error');
          return;
        }
      }
    }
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
        if (dpModalOpen && res.data?.id) {
          setDpSupplierId(res.data.id);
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
      supplierPaymentIdempotencyKey.current ??= crypto.randomUUID();
      await apiFetch('/supplier-payments', {
        method: 'POST',
        body: JSON.stringify({
          supplierId: payTargetPo.supplierId,
          purchaseOrderId: payTargetPo.id,
          amount: payAmount,
          method: payMethod,
          reference: payRef,
          idempotencyKey: supplierPaymentIdempotencyKey.current,
        }),
      });
      supplierPaymentIdempotencyKey.current = null;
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
            Purchases &amp; Orders ({orders.length})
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

        <div className="flex flex-wrap items-center gap-2.5">
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={listSearch}
              onChange={(e) => setListSearch(e.target.value)}
              placeholder={
                tab === 'orders'
                  ? 'Search PO / PUR #, supplier, item...'
                  : 'Search supplier, PIN, contact...'
              }
              className="w-56 sm:w-64 pl-8 pr-7 py-2 text-xs bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600"
            />
            {listSearch && (
              <button
                type="button"
                onClick={() => setListSearch('')}
                className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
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
                <>
                  <button
                    type="button"
                    onClick={openNewPoModal}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-teal-800 bg-teal-50 border border-teal-200 hover:bg-teal-100 rounded-lg transition-colors"
                  >
                    <Plus className="w-4 h-4" />
                    New Purchase Order
                  </button>
                  <button
                    type="button"
                    onClick={openDirectPurchaseModal}
                    className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-teal-700 hover:bg-teal-800 rounded-lg transition-colors"
                  >
                    <ShoppingBag className="w-4 h-4" />
                    Add Purchase
                  </button>
                </>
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
                  {filteredOrders.map((po) => {
                    const unpaid = Math.max(0, Number(po.receivedAmount) - Number(po.paidAmount));
                    return (
                      <tr key={po.id} className="hover:bg-slate-50">
                        <td className="px-4 py-3">
                          <div className="flex items-center gap-1.5">
                            <span className="font-mono font-semibold text-slate-900">{po.poNumber}</span>
                            {po.poNumber.startsWith('PUR-') && (
                              <span className="px-1.5 py-0.5 text-[10px] font-semibold bg-teal-50 text-teal-800 border border-teal-200 rounded">
                                Direct
                              </span>
                            )}
                          </div>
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
                                {formatQty(item.receivedQty, 2)} / {formatQty(item.orderedQty, 2)} {item.unit?.code}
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
                                  supplierPaymentIdempotencyKey.current = null;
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
                {filteredSuppliers.map((s) => (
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
            ? 'Search products by name, SKU, or barcode to add lines quickly.'
            : 'Search products by name, SKU, or barcode to add lines quickly.'
        }
        maxWidth="max-w-4xl"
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
              {suppliers.length > 6 && (
                <div className="relative mb-1.5">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={poSupplierSearch}
                    onChange={(e) => {
                      const q = e.target.value;
                      setPoSupplierSearch(q);
                      const lower = q.trim().toLowerCase();
                      const firstMatch = suppliers.find((s) =>
                        [s.name, s.taxPin, s.contactPerson, s.phone]
                          .filter(Boolean)
                          .some((v) => String(v).toLowerCase().includes(lower))
                      );
                      if (firstMatch) setPoSupplierId(firstMatch.id);
                    }}
                    placeholder="Filter suppliers..."
                    className="w-full pl-8 pr-2.5 py-1.5 text-xs bg-slate-50 border border-slate-300 rounded-lg"
                  />
                </div>
              )}
              <select
                required
                value={poSupplierId}
                onChange={(e) => setPoSupplierId(e.target.value)}
                className="w-full border border-slate-300 rounded-lg px-3 py-2 text-xs bg-white"
              >
                {filteredSuppliersForPo.length === 0 ? (
                  <option value="">No matching suppliers</option>
                ) : (
                  filteredSuppliersForPo.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                      {s.taxPin ? ` (${s.taxPin})` : ''}
                    </option>
                  ))
                )}
              </select>
            </div>
            {hasMultipleBranches && (
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Receiving Branch</label>
                <select
                  required
                  value={poBranchId}
                  onChange={(e) => setPoBranchId(e.target.value)}
                  className="w-full border border-slate-300 rounded-lg px-3 py-2 text-xs bg-white"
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

          {/* Fast Product Search Picker */}
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label className="text-xs font-semibold text-slate-800">
                Search &amp; Add Products
              </label>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setPoLowStockOnly((prev) => !prev)}
                  className={`inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium rounded-md border transition-colors ${
                    poLowStockOnly
                      ? 'bg-amber-50 border-amber-300 text-amber-800'
                      : 'bg-white border-slate-300 text-slate-600 hover:bg-slate-50'
                  }`}
                >
                  <AlertTriangle className="w-3 h-3" />
                  {poLowStockOnly ? 'Hide Low Stock' : 'Show Low Stock'}
                </button>
                {poLowStockOnly && (
                  <button
                    type="button"
                    onClick={addAllLowStockToPo}
                    className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold text-teal-800 bg-teal-50 border border-teal-200 hover:bg-teal-100 rounded-md"
                  >
                    <Plus className="w-3 h-3" />
                    Add All Low Stock
                  </button>
                )}
              </div>
            </div>

            <div className="relative">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                autoFocus
                value={poProductSearch}
                onChange={(e) => setPoProductSearch(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    const top = rankedPoProducts[0]?.product;
                    if (top) {
                      addProductToPo(top);
                      setPoProductSearch('');
                    }
                  }
                }}
                placeholder="Type product name, SKU, barcode, or category (press Enter to add top match)..."
                className="w-full pl-9 pr-8 py-2 text-xs bg-slate-50 border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600"
              />
              {poProductSearch && (
                <button
                  type="button"
                  onClick={() => setPoProductSearch('')}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            {(poProductSearch.trim() !== '' || poLowStockOnly) &&
              (rankedPoProducts.length === 0 ? (
                <div className="p-4 text-center text-xs text-slate-500 bg-slate-50 border border-dashed border-slate-200 rounded-lg">
                  {poLowStockOnly && poProductSearch.trim() === ''
                    ? 'No low-stock products found for this branch.'
                    : 'No matching products found.'}
                </div>
              ) : (
                <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-2 max-h-44 overflow-y-auto p-1">
                  {rankedPoProducts.map(({ product: p, stock }) => {
                    const thresh = Number(p.reorderThreshold || 0);
                    const inOrder = poItems.find((row) => row.productId === p.id);
                    const isOut = stock <= 0;
                    const isLow = stock > 0 && stock <= thresh;
                    return (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => addProductToPo(p)}
                        className={`text-left rounded-lg p-2 border transition-colors ${
                          inOrder
                            ? 'bg-teal-50/70 border-teal-400 hover:bg-teal-100/70'
                            : 'bg-white hover:bg-teal-50 border-slate-200 hover:border-teal-300'
                        }`}
                      >
                        <div className="flex items-start justify-between gap-1">
                          <div className="font-medium text-xs text-slate-900 truncate" title={p.name}>
                            {p.name}
                          </div>
                          {inOrder && (
                            <span className="shrink-0 text-[10px] font-mono font-bold text-teal-800 bg-teal-100 px-1.5 rounded">
                              {formatProductQty(inOrder.orderedQty, p.allowDecimalQuantity !== false)}
                            </span>
                          )}
                        </div>
                        <div className="flex items-center justify-between gap-1 mt-1 text-[11px] font-mono text-slate-500">
                          <span className="truncate">{p.sku}</span>
                          <span className="font-semibold text-slate-800">
                            {formatMoney(p.purchaseCost, currency)}
                          </span>
                        </div>
                        <div
                          className={`text-[10px] mt-0.5 font-mono ${
                            isOut
                              ? 'text-red-700 font-semibold'
                              : isLow
                                ? 'text-amber-700 font-semibold'
                                : 'text-slate-400'
                          }`}
                        >
                          Stock: {formatProductQty(stock, p.allowDecimalQuantity !== false)} {p.baseUnit?.code || 'PCS'}
                          {isOut ? ' · Out' : isLow ? ' · Low' : ''}
                        </div>
                      </button>
                    );
                  })}
                </div>
              ))}
          </div>

          {/* Order Items Table */}
          <div className="border border-slate-200 rounded-lg overflow-hidden">
            {poItems.length === 0 ? (
              <div className="p-6 text-center text-xs text-slate-500">
                Type in the search box above to find and add products to this purchase order.
              </div>
            ) : (
              <div className="overflow-x-auto max-h-60 overflow-y-auto">
                <table className="w-full text-left text-xs border-collapse">
                  <thead className="bg-slate-50 border-b border-slate-200 text-slate-500 sticky top-0">
                    <tr>
                      <th className="px-3 py-2 font-medium">Product</th>
                      <th className="px-2 py-2 font-medium">Purchase Unit</th>
                      <th className="px-2 py-2 font-medium text-right">Order Qty</th>
                      <th className="px-2 py-2 font-medium text-right">Unit Cost ({currency})</th>
                      <th className="px-2 py-2 font-medium text-right">Line Total</th>
                      <th className="px-2 py-2 font-medium text-right"></th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 bg-white">
                    {poItems.map((line, idx) => {
                      const prod = products.find((p) => p.id === line.productId);
                      const branchId = poBranchId || activeBranchId || branches[0]?.id || '';
                      const stock = prod ? getBranchStock(prod, branchId) : 0;
                      const lineTotal =
                        (Number(line.orderedQty) || 0) * (Number(line.unitCost) || 0);
                      return (
                        <tr key={line.productId + '-' + idx} className="hover:bg-slate-50">
                          <td className="px-3 py-2">
                            <div className="font-medium text-slate-900">{prod?.name}</div>
                            <div className="text-[11px] font-mono text-slate-500">
                              {prod?.sku} · In stock: {formatProductQty(stock, prod?.allowDecimalQuantity !== false)} {prod?.baseUnit?.code}
                            </div>
                          </td>
                          <td className="px-2 py-2">
                            <select
                              value={line.unitId}
                              onChange={(e) => {
                                const selectedU = prod?.units.find(
                                  (u) => u.unitId === e.target.value
                                );
                                const factor = Number(selectedU?.baseFactor || 1);
                                const suggestedCost = (
                                  Number(prod?.purchaseCost || 0) * factor
                                ).toFixed(2);
                                setPoItems((prev) =>
                                  prev.map((row, i) =>
                                    i === idx
                                      ? { ...row, unitId: e.target.value, unitCost: suggestedCost }
                                      : row
                                  )
                                );
                              }}
                              className="w-full min-w-[130px] bg-white border border-slate-300 rounded px-2 py-1.5 text-xs"
                            >
                              {prod?.units.map((u) => (
                                <option key={u.unitId} value={u.unitId}>
                                  {u.unit?.code} (×{formatQty(u.baseFactor, 2)})
                                </option>
                              ))}
                            </select>
                          </td>
                          <td className="px-2 py-2 text-right">
                            <input
                              type="number"
                              step={prod?.allowDecimalQuantity === false ? '1' : '0.01'}
                              min={prod?.allowDecimalQuantity === false ? '1' : '0.01'}
                              required
                              value={line.orderedQty}
                              onChange={(e) =>
                                setPoItems((prev) =>
                                  prev.map((row, i) =>
                                    i === idx ? { ...row, orderedQty: e.target.value } : row
                                  )
                                )
                              }
                              className="w-24 ml-auto bg-white border border-slate-300 rounded px-2 py-1.5 text-xs font-mono text-right"
                            />
                          </td>
                          <td className="px-2 py-2 text-right">
                            <input
                              type="number"
                              step="0.01"
                              min="0"
                              required
                              value={line.unitCost}
                              onChange={(e) =>
                                setPoItems((prev) =>
                                  prev.map((row, i) =>
                                    i === idx ? { ...row, unitCost: e.target.value } : row
                                  )
                                )
                              }
                              className="w-28 ml-auto bg-white border border-slate-300 rounded px-2 py-1.5 text-xs font-mono text-right"
                            />
                          </td>
                          <td className="px-2 py-2 text-right font-mono font-semibold text-slate-900 whitespace-nowrap">
                            {formatMoney(lineTotal, currency)}
                          </td>
                          <td className="px-2 py-2 text-right">
                            <button
                              type="button"
                              onClick={() =>
                                setPoItems((prev) => prev.filter((_, i) => i !== idx))
                              }
                              className="text-slate-400 hover:text-red-600 p-1"
                              title="Remove line"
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
            )}
            {poItems.length > 0 && (
              <div className="px-4 py-2.5 bg-slate-50 border-t border-slate-200 flex items-center justify-between text-xs">
                <span className="text-slate-600">
                  {poItems.length} product line{poItems.length === 1 ? '' : 's'}
                </span>
                <span className="font-mono font-bold text-slate-900">
                  Estimated Total: {formatMoney(poDraftTotal, currency)}
                </span>
              </div>
            )}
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
              disabled={poItems.length === 0}
              className="px-4 py-2 text-xs font-semibold text-white bg-teal-700 hover:bg-teal-800 rounded-lg disabled:opacity-50"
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
                    const prod = products.find((p) => p.id === item.productId);
                    const allowDec = prod?.allowDecimalQuantity !== false;
                    return (
                      <tr key={item.id}>
                        <td className="px-3 py-2.5">
                          <div className="font-medium text-slate-900">{item.product?.name}</div>
                          <div className="text-[11px] font-mono text-slate-500">{item.unit?.code}</div>
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono">{formatProductQty(rem, allowDec)}</td>
                        <td className="px-3 py-2.5 text-right">
                          <input
                            type="number"
                            step={allowDec ? '0.01' : '1'}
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
                            step={allowDec ? '0.01' : '1'}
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
        onClose={() => {
          supplierPaymentIdempotencyKey.current = null;
          setPayTargetPo(null);
        }}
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
              onClick={() => {
                supplierPaymentIdempotencyKey.current = null;
                setPayTargetPo(null);
              }}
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

      {/* Add Direct Purchase Modal */}
      <Modal
        open={dpModalOpen}
        onClose={() => setDpModalOpen(false)}
        title="Add Direct Purchase"
        subtitle="Record products bought without a prior purchase order and add them straight to stock."
        maxWidth="max-w-4xl"
      >
        <form onSubmit={handleRecordDirectPurchase} className="space-y-4">
          <div className={hasMultipleBranches ? 'grid grid-cols-1 sm:grid-cols-2 gap-4' : ''}>
            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="block text-xs font-medium text-slate-700">
                  Supplier / Vendor
                </label>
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
              {suppliers.length > 6 && (
                <div className="relative mb-1.5">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={dpSupplierSearch}
                    onChange={(e) => {
                      const q = e.target.value;
                      setDpSupplierSearch(q);
                      const lower = q.trim().toLowerCase();
                      if (!lower) return;
                      const firstMatch = suppliers.find((s) =>
                        [s.name, s.taxPin, s.contactPerson, s.phone]
                          .filter(Boolean)
                          .some((v) => String(v).toLowerCase().includes(lower))
                      );
                      if (firstMatch) setDpSupplierId(firstMatch.id);
                    }}
                    placeholder="Filter suppliers..."
                    className="w-full pl-8 pr-2.5 py-1.5 text-xs bg-slate-50 border border-slate-300 rounded-lg"
                  />
                </div>
              )}
              <select
                value={dpSupplierId}
                onChange={(e) => setDpSupplierId(e.target.value)}
                className="w-full border border-slate-300 rounded-lg px-3 py-2 text-xs bg-white"
              >
                <option value="walk-in">Walk-in / Cash Supplier (No account)</option>
                {filteredSuppliersForDp.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                    {s.taxPin ? ` (${s.taxPin})` : ''}
                  </option>
                ))}
              </select>
            </div>
            {hasMultipleBranches && (
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Receiving Branch
                </label>
                <select
                  required
                  value={dpBranchId}
                  onChange={(e) => setDpBranchId(e.target.value)}
                  className="w-full border border-slate-300 rounded-lg px-3 py-2 text-xs bg-white"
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

          {/* Search & Add Purchased Products */}
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label className="text-xs font-semibold text-slate-800">
                Search &amp; Add Purchased Products
              </label>
              <button
                type="button"
                onClick={() => setDpLowStockOnly((prev) => !prev)}
                className={`inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium rounded-md border transition-colors ${
                  dpLowStockOnly
                    ? 'bg-amber-50 border-amber-300 text-amber-800'
                    : 'bg-white border-slate-300 text-slate-600 hover:bg-slate-50'
                }`}
              >
                <AlertTriangle className="w-3 h-3" />
                {dpLowStockOnly ? 'Hide Low Stock' : 'Show Low Stock'}
              </button>
            </div>

            <div className="relative">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                autoFocus
                value={dpProductSearch}
                onChange={(e) => setDpProductSearch(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    const top = rankedDpProducts[0]?.product;
                    if (top) {
                      addProductToDirectPurchase(top);
                      setDpProductSearch('');
                    }
                  }
                }}
                placeholder="Type product name, SKU, barcode, or category (press Enter to add top match)..."
                className="w-full pl-9 pr-8 py-2 text-xs bg-slate-50 border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600"
              />
              {dpProductSearch && (
                <button
                  type="button"
                  onClick={() => setDpProductSearch('')}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            {(dpProductSearch.trim() !== '' || dpLowStockOnly) &&
              (rankedDpProducts.length === 0 ? (
                <div className="p-4 text-center text-xs text-slate-500 bg-slate-50 border border-dashed border-slate-200 rounded-lg">
                  {dpLowStockOnly && dpProductSearch.trim() === ''
                    ? 'No low-stock products found for this branch.'
                    : 'No matching products found.'}
                </div>
              ) : (
                <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-2 max-h-44 overflow-y-auto p-1">
                  {rankedDpProducts.map(({ product: p, stock }) => {
                    const thresh = Number(p.reorderThreshold || 0);
                    const inPurchase = dpItems.find((row) => row.productId === p.id);
                    const isOut = stock <= 0;
                    const isLow = stock > 0 && stock <= thresh;
                    return (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => addProductToDirectPurchase(p)}
                        className={`text-left rounded-lg p-2 border transition-colors ${
                          inPurchase
                            ? 'bg-teal-50/70 border-teal-400 hover:bg-teal-100/70'
                            : 'bg-white hover:bg-teal-50 border-slate-200 hover:border-teal-300'
                        }`}
                      >
                        <div className="flex items-start justify-between gap-1">
                          <div className="font-medium text-xs text-slate-900 truncate" title={p.name}>
                            {p.name}
                          </div>
                          {inPurchase && (
                            <span className="shrink-0 text-[10px] font-mono font-bold text-teal-800 bg-teal-100 px-1.5 rounded">
                              {formatProductQty(inPurchase.quantity, p.allowDecimalQuantity !== false)}
                            </span>
                          )}
                        </div>
                        <div className="flex items-center justify-between gap-1 mt-1 text-[11px] font-mono text-slate-500">
                          <span className="truncate">{p.sku}</span>
                          <span className="font-semibold text-slate-800">
                            {formatMoney(p.purchaseCost, currency)}
                          </span>
                        </div>
                        <div
                          className={`text-[10px] mt-0.5 font-mono ${
                            isOut
                              ? 'text-red-700 font-semibold'
                              : isLow
                                ? 'text-amber-700 font-semibold'
                                : 'text-slate-400'
                          }`}
                        >
                          Stock: {formatProductQty(stock, p.allowDecimalQuantity !== false)} {p.baseUnit?.code || 'PCS'}
                          {isOut ? ' · Out' : isLow ? ' · Low' : ''}
                        </div>
                      </button>
                    );
                  })}
                </div>
              ))}
          </div>

          {/* Purchased Items Table */}
          <div className="border border-slate-200 rounded-lg overflow-hidden">
            {dpItems.length === 0 ? (
              <div className="p-6 text-center text-xs text-slate-500">
                Search above to add the products you purchased. Stock increases immediately on save.
              </div>
            ) : (
              <div className="overflow-x-auto max-h-60 overflow-y-auto">
                <table className="w-full text-left text-xs border-collapse">
                  <thead className="bg-slate-50 border-b border-slate-200 text-slate-500 sticky top-0">
                    <tr>
                      <th className="px-3 py-2 font-medium">Product</th>
                      <th className="px-2 py-2 font-medium">Purchase Unit</th>
                      <th className="px-2 py-2 font-medium text-right">Qty Bought</th>
                      <th className="px-2 py-2 font-medium text-right">Unit Cost ({currency})</th>
                      <th className="px-2 py-2 font-medium text-right">Line Total</th>
                      <th className="px-2 py-2 font-medium text-right"></th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 bg-white">
                    {dpItems.map((line, idx) => {
                      const prod = products.find((p) => p.id === line.productId);
                      const branchId = dpBranchId || activeBranchId || branches[0]?.id || '';
                      const stock = prod ? getBranchStock(prod, branchId) : 0;
                      const selectedUnit = prod?.units.find((u) => u.unitId === line.unitId);
                      const factor = Number(selectedUnit?.baseFactor || 1);
                      const qtyNum = Number(line.quantity) || 0;
                      const baseAdded = qtyNum * factor;
                      const lineTotal = qtyNum * (Number(line.unitCost) || 0);
                      return (
                        <tr key={line.productId + '-' + idx} className="hover:bg-slate-50">
                          <td className="px-3 py-2">
                            <div className="font-medium text-slate-900">{prod?.name}</div>
                            <div className="text-[11px] font-mono text-slate-500">
                              {prod?.sku} · {formatProductQty(stock, prod?.allowDecimalQuantity !== false)} →{' '}
                              <span className="text-emerald-700 font-semibold">
                                {formatProductQty(stock + baseAdded, prod?.allowDecimalQuantity !== false)} {prod?.baseUnit?.code}
                              </span>
                            </div>
                          </td>
                          <td className="px-2 py-2">
                            <select
                              value={line.unitId}
                              onChange={(e) => {
                                const selectedU = prod?.units.find(
                                  (u) => u.unitId === e.target.value
                                );
                                const nextFactor = Number(selectedU?.baseFactor || 1);
                                const suggestedCost = (
                                  Number(prod?.purchaseCost || 0) * nextFactor
                                ).toFixed(2);
                                setDpItems((prev) =>
                                  prev.map((row, i) =>
                                    i === idx
                                      ? { ...row, unitId: e.target.value, unitCost: suggestedCost }
                                      : row
                                  )
                                );
                              }}
                              className="w-full min-w-[130px] bg-white border border-slate-300 rounded px-2 py-1.5 text-xs"
                            >
                              {prod?.units.map((u) => (
                                <option key={u.unitId} value={u.unitId}>
                                  {u.unit?.code} (×{formatQty(u.baseFactor, 2)})
                                </option>
                              ))}
                            </select>
                          </td>
                          <td className="px-2 py-2 text-right">
                            <input
                              type="number"
                              step={prod?.allowDecimalQuantity === false ? '1' : '0.01'}
                              min={prod?.allowDecimalQuantity === false ? '1' : '0.01'}
                              required
                              value={line.quantity}
                              onChange={(e) =>
                                setDpItems((prev) =>
                                  prev.map((row, i) =>
                                    i === idx ? { ...row, quantity: e.target.value } : row
                                  )
                                )
                              }
                              className="w-24 ml-auto bg-white border border-slate-300 rounded px-2 py-1.5 text-xs font-mono text-right"
                            />
                            {factor !== 1 && (
                              <div className="text-[10px] font-mono text-teal-700 mt-0.5">
                                +{formatProductQty(baseAdded, prod?.allowDecimalQuantity !== false)} {prod?.baseUnit?.code}
                              </div>
                            )}
                          </td>
                          <td className="px-2 py-2 text-right">
                            <input
                              type="number"
                              step="0.01"
                              min="0"
                              required
                              value={line.unitCost}
                              onChange={(e) =>
                                setDpItems((prev) =>
                                  prev.map((row, i) =>
                                    i === idx ? { ...row, unitCost: e.target.value } : row
                                  )
                                )
                              }
                              className="w-28 ml-auto bg-white border border-slate-300 rounded px-2 py-1.5 text-xs font-mono text-right"
                            />
                          </td>
                          <td className="px-2 py-2 text-right font-mono font-semibold text-slate-900 whitespace-nowrap">
                            {formatMoney(lineTotal, currency)}
                          </td>
                          <td className="px-2 py-2 text-right">
                            <button
                              type="button"
                              onClick={() =>
                                setDpItems((prev) => prev.filter((_, i) => i !== idx))
                              }
                              className="text-slate-400 hover:text-red-600 p-1"
                              title="Remove line"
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
            )}
            {dpItems.length > 0 && (
              <div className="px-4 py-2.5 bg-slate-50 border-t border-slate-200 flex items-center justify-between text-xs">
                <span className="text-slate-600">
                  {dpItems.length} product line{dpItems.length === 1 ? '' : 's'}
                </span>
                <span className="font-mono font-bold text-slate-900">
                  Purchase Total: {formatMoney(dpDraftTotal, currency)}
                </span>
              </div>
            )}
          </div>

          {/* Payment & Details */}
          <div className="p-3 bg-slate-50 border border-slate-200 rounded-lg space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-semibold text-slate-800">Payment Status</span>
              <div className="inline-flex items-center gap-1 p-0.5 bg-white border border-slate-300 rounded-lg">
                {(
                  [
                    { key: 'paid', label: 'Paid in Full' },
                    { key: 'partial', label: 'Partial Payment' },
                    { key: 'credit', label: 'On Credit (Pay Later)' },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.key}
                    type="button"
                    onClick={() => {
                      setDpPaymentStatus(opt.key);
                      if (opt.key === 'partial' && !dpPaidAmount && dpDraftTotal > 0) {
                        setDpPaidAmount(dpDraftTotal.toFixed(2));
                      }
                    }}
                    className={`px-2.5 py-1 text-[11px] font-semibold rounded-md transition-colors ${
                      dpPaymentStatus === opt.key
                        ? 'bg-teal-700 text-white'
                        : 'text-slate-600 hover:bg-slate-100'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            {dpPaymentStatus !== 'credit' && (
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                {dpPaymentStatus === 'partial' && (
                  <div>
                    <label className="block text-[11px] font-medium text-slate-700 mb-1">
                      Amount Paid Now ({currency})
                    </label>
                    <input
                      type="number"
                      step="0.01"
                      min="0"
                      max={dpDraftTotal > 0 ? dpDraftTotal.toFixed(2) : undefined}
                      required
                      value={dpPaidAmount}
                      onChange={(e) => setDpPaidAmount(e.target.value)}
                      placeholder="0.00"
                      className="w-full bg-white border border-slate-300 rounded-lg px-2.5 py-1.5 text-xs font-mono"
                    />
                  </div>
                )}
                <div>
                  <label className="block text-[11px] font-medium text-slate-700 mb-1">
                    Payment Method
                  </label>
                  <select
                    value={dpPaymentMethod}
                    onChange={(e) =>
                      setDpPaymentMethod(
                        e.target.value as 'cash' | 'mpesa' | 'bank_transfer' | 'cheque'
                      )
                    }
                    className="w-full bg-white border border-slate-300 rounded-lg px-2.5 py-1.5 text-xs"
                  >
                    <option value="cash">Cash</option>
                    <option value="mpesa">M-Pesa Paybill / Till</option>
                    <option value="bank_transfer">Bank Transfer</option>
                    <option value="cheque">Cheque</option>
                  </select>
                </div>
                <div className={dpPaymentStatus === 'paid' ? 'sm:col-span-2' : ''}>
                  <label className="block text-[11px] font-medium text-slate-700 mb-1">
                    Payment Reference # (optional)
                  </label>
                  <input
                    type="text"
                    value={dpPaymentRef}
                    onChange={(e) => setDpPaymentRef(e.target.value)}
                    placeholder="M-Pesa code, RTGS, or receipt ref"
                    className="w-full bg-white border border-slate-300 rounded-lg px-2.5 py-1.5 text-xs font-mono"
                  />
                </div>
              </div>
            )}

            {dpPaymentStatus === 'partial' && dpDraftTotal > 0 && (
              <div className="text-[11px] font-mono text-amber-800">
                Remaining Balance Due:{' '}
                {formatMoney(Math.max(0, dpDraftTotal - (Number(dpPaidAmount) || 0)), currency)}
              </div>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <input
              type="text"
              value={dpInvoice}
              onChange={(e) => setDpInvoice(e.target.value)}
              placeholder="Receipt / Supplier Invoice # (optional)"
              className="border border-slate-300 rounded-lg px-3 py-2 text-xs"
            />
            <input
              type="text"
              value={dpNotes}
              onChange={(e) => setDpNotes(e.target.value)}
              placeholder="Purchase notes (optional)"
              className="border border-slate-300 rounded-lg px-3 py-2 text-xs"
            />
          </div>

          <label className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={dpUpdateProductCost}
              onChange={(e) => setDpUpdateProductCost(e.target.checked)}
              className="rounded border-slate-300 text-teal-700 focus:ring-teal-600"
            />
            Update product catalogue buying cost from these unit prices
          </label>

          <div className="flex justify-end gap-3 pt-2">
            <button
              type="button"
              onClick={() => setDpModalOpen(false)}
              className="px-4 py-2 text-xs font-medium text-slate-700 border border-slate-300 rounded-lg"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={dpItems.length === 0 || dpSubmitting}
              className="px-4 py-2 text-xs font-semibold text-white bg-teal-700 hover:bg-teal-800 rounded-lg disabled:opacity-50"
            >
              {dpSubmitting ? 'Saving...' : 'Record Purchase & Add Stock'}
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
