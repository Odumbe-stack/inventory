import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  Edit3,
  Eye,
  FileCheck,
  FileText,
  Plus,
  Printer,
  Receipt,
  Search,
  Send,
  ShoppingBag,
  Trash2,
  XCircle,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../components/ui/Toast';
import { Modal } from '../components/ui/Modal';
import { ReceiptModal } from '../components/ui/ReceiptModal';
import { formatDateTime, formatMoney, formatProductQty, formatQty, isWholeNumberQty } from '../utils/formatters';
import { downloadQuotationPdf, printElementById } from '../utils/printReceipt';
import type {
  Customer,
  Product,
  Quotation,
  QuotationStatus,
  Sale,
} from '../types/hims';

type FilterTab = 'all' | QuotationStatus;

interface DraftLine {
  lineId: string;
  product: Product;
  unitId: string;
  quantity: string;
  unitPrice: string;
  discount: string;
}

interface PaymentDraftRow {
  id: string;
  method: 'cash' | 'mpesa' | 'card' | 'bank_transfer' | 'credit';
  amount: string;
  providerReference: string;
}

function defaultValidUntilDate(): string {
  const d = new Date();
  d.setDate(d.getDate() + 14);
  return d.toISOString().slice(0, 10);
}

export function QuotationsView() {
  const { dbUser, activeTenant, activeBranchId, branches, hasPermission, apiFetch, refreshSession } = useAuth();
  const { showToast } = useToast();

  const [quotations, setQuotations] = useState<Quotation[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [loading, setLoading] = useState(true);

  const [filterTab, setFilterTab] = useState<FilterTab>('all');
  const [searchQuery, setSearchQuery] = useState('');

  // Add / Edit Quotation Modal State
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingQuote, setEditingQuote] = useState<Quotation | null>(null);
  const [customerId, setCustomerId] = useState('');
  const [validUntil, setValidUntil] = useState(defaultValidUntilDate);
  const [invoiceDiscount, setInvoiceDiscount] = useState('0.00');
  const [notes, setNotes] = useState('');
  const [lines, setLines] = useState<DraftLine[]>([]);
  const quotationDraftRestored = useRef<string | null>(null);
  const [quotationDraftReadyKey, setQuotationDraftReadyKey] = useState<string | null>(null);
  const quotationDraftKey = dbUser?.id && activeTenant?.id
    ? `hims:quotation-editor:${dbUser.id}:${activeTenant.id}:${activeBranchId || 'default'}`
    : null;
  const [productSearch, setProductSearch] = useState('');
  const [savingQuote, setSavingQuote] = useState(false);

  // Preview / Print Modal State
  const [previewQuote, setPreviewQuote] = useState<Quotation | null>(null);

  // Finalize to Sale Modal State
  const [finalizeQuote, setFinalizeQuote] = useState<Quotation | null>(null);
  const [finalizeCustomerId, setFinalizeCustomerId] = useState('');
  const [finalizeNotes, setFinalizeNotes] = useState('');
  const [finalizePayments, setFinalizePayments] = useState<PaymentDraftRow[]>([
    { id: crypto.randomUUID(), method: 'cash', amount: '', providerReference: '' },
  ]);
  const [finalizing, setFinalizing] = useState(false);

  // Receipt Modal after Finalization or Viewing Linked Sale
  const [activeSaleReceipt, setActiveSaleReceipt] = useState<Sale | null>(null);

  const currency = activeTenant?.currency || 'KES';
  const timezone = activeTenant?.timezone || 'Africa/Nairobi';
  const taxRate = Number(activeTenant?.taxRate || 0);
  const taxMode = activeTenant?.taxMode || 'inclusive';
  const canCreateOrEdit = hasPermission('pos:sell');
  const canDiscount = hasPermission('pos:discount');
  const canOverridePrice = hasPermission('pos:discount') || hasPermission('products:manage');
  const canCredit = hasPermission('customers:credit');
  const hasMultipleBranches = branches.length > 1;
  const targetBranchId = activeBranchId || branches[0]?.id || '';

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [qRes, pRes, cRes] = await Promise.all([
        apiFetch<{ data: Quotation[] }>('/quotations'),
        apiFetch<{ data: Product[] }>('/products'),
        apiFetch<{ data: Customer[] }>('/customers'),
      ]);
      setQuotations(qRes.data);
      setProducts(pRes.data);
      setCustomers(cRes.data);
    } catch (err: unknown) {
      showToast((err as Error)?.message || 'Failed to load quotations.', 'error');
    } finally {
      setLoading(false);
    }
  }, [apiFetch, showToast]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  // Recover an unfinished quotation editor after refresh or navigation away.
  // Persist only editable quote fields and product IDs; never persist finalize/payment state.
  useEffect(() => {
    if (!quotationDraftKey || loading || products.length === 0 || quotationDraftRestored.current === quotationDraftKey) return;
    quotationDraftRestored.current = quotationDraftKey;
    try {
      setEditorOpen(false);
      setEditingQuote(null);
      setCustomerId('');
      setValidUntil(defaultValidUntilDate());
      setInvoiceDiscount('0.00');
      setNotes('');
      setLines([]);
      const raw = window.sessionStorage.getItem(quotationDraftKey);
      if (!raw) { setQuotationDraftReadyKey(quotationDraftKey); return; }
      const saved = JSON.parse(raw) as {
        customerId?: string; validUntil?: string; invoiceDiscount?: string; notes?: string;
        lines?: Array<{ lineId?: string; productId: string; unitId: string; quantity: string; unitPrice: string; discount: string }>;
        editingQuoteId?: string | null;
      };
      const productById = new Map(products.map((product) => [product.id, product]));
      const restoredLines: DraftLine[] = (saved.lines || []).flatMap((line) => {
        const product = productById.get(line.productId);
        return product ? [{
          lineId: line.lineId || crypto.randomUUID(), product, unitId: line.unitId,
          quantity: line.quantity, unitPrice: line.unitPrice, discount: line.discount,
        }] : [];
      });
      if (restoredLines.length > 0 || saved.customerId || saved.notes || saved.editingQuoteId) {
        setEditingQuote(saved.editingQuoteId ? quotations.find((quote) => quote.id === saved.editingQuoteId) || null : null);
        setCustomerId(saved.customerId || '');
        setValidUntil(saved.validUntil || defaultValidUntilDate());
        setInvoiceDiscount(saved.invoiceDiscount || '0.00');
        setNotes(saved.notes || '');
        setLines(restoredLines);
        setEditorOpen(true);
        showToast('Your unfinished quotation has been restored.');
      }
      setQuotationDraftReadyKey(quotationDraftKey);
    } catch {
      window.sessionStorage.removeItem(quotationDraftKey);
      setQuotationDraftReadyKey(quotationDraftKey);
    }
  }, [quotationDraftKey, loading, products, quotations, showToast]);

  useEffect(() => {
    if (!quotationDraftKey || quotationDraftReadyKey !== quotationDraftKey || !editorOpen) return;
    try {
      window.sessionStorage.setItem(quotationDraftKey, JSON.stringify({
        customerId, validUntil, invoiceDiscount, notes,
        lines: lines.map((line) => ({
          lineId: line.lineId, productId: line.product.id, unitId: line.unitId,
          quantity: line.quantity, unitPrice: line.unitPrice, discount: line.discount,
        })),
        editingQuoteId: editingQuote?.id || null,
      }));
    } catch {
      // Keep the editor usable if browser storage is unavailable or full.
    }
  }, [quotationDraftKey, quotationDraftReadyKey, editorOpen, customerId, validUntil, invoiceDiscount, notes, lines, editingQuote]);

  const getBranchStock = useCallback(
    (product: Product, branchIdOverride?: string) => {
      const bId = branchIdOverride || targetBranchId;
      const bal = product.balances.find((b) => b.branchId === bId);
      return Number(bal?.quantity ?? 0);
    },
    [targetBranchId]
  );

  const counts = useMemo(() => {
    const map = { all: quotations.length, draft: 0, active: 0, converted: 0, cancelled: 0 };
    for (const q of quotations) {
      if (q.status === 'draft') map.draft += 1;
      else if (q.status === 'active') map.active += 1;
      else if (q.status === 'converted') map.converted += 1;
      else if (q.status === 'cancelled') map.cancelled += 1;
    }
    return map;
  }, [quotations]);

  const filteredQuotations = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return quotations.filter((row) => {
      if (filterTab !== 'all' && row.status !== filterTab) return false;
      if (!q) return true;
      return (
        row.quoteNumber.toLowerCase().includes(q) ||
        (row.customer?.name && row.customer.name.toLowerCase().includes(q)) ||
        (row.convertedSaleReceiptNumber && row.convertedSaleReceiptNumber.toLowerCase().includes(q)) ||
        (row.notes && row.notes.toLowerCase().includes(q))
      );
    });
  }, [quotations, filterTab, searchQuery]);

  const openCreateModal = () => {
    setEditingQuote(null);
    setCustomerId('');
    setValidUntil(defaultValidUntilDate());
    setInvoiceDiscount('0.00');
    setNotes('');
    setLines([]);
    setProductSearch('');
    setEditorOpen(true);
  };

  const openEditModal = (quote: Quotation) => {
    const prodMap = new Map(products.map((p) => [p.id, p]));
    const mappedLines: DraftLine[] = [];
    for (const qi of quote.items) {
      const prod = prodMap.get(qi.productId);
      if (prod) {
        mappedLines.push({
          lineId: crypto.randomUUID(),
          product: prod,
          unitId: qi.unitId,
          quantity: String(Number(qi.quantity)),
          unitPrice: Number(qi.unitPrice).toFixed(2),
          discount: Number(qi.discount).toFixed(2),
        });
      }
    }
    setEditingQuote(quote);
    setCustomerId(quote.customerId || '');
    setValidUntil(quote.validUntil || defaultValidUntilDate());
    setInvoiceDiscount(Number(quote.invoiceDiscount || 0).toFixed(2));
    setNotes(quote.notes || '');
    setLines(mappedLines);
    setProductSearch('');
    setEditorOpen(true);
  };

  const addProductToQuote = (product: Product) => {
    const defaultUnit =
      product.units.find((u) => u.isDefaultSaleUnit) ||
      product.units.find((u) => u.unitId === product.baseUnitId) ||
      product.units[0];
    const unitId = defaultUnit?.unitId || product.baseUnitId;
    const priceNum = Number(defaultUnit?.sellingPrice ?? product.sellingPrice ?? 0);

    setLines((prev) => {
      const existingIdx = prev.findIndex((l) => l.product.id === product.id && l.unitId === unitId);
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
          product,
          unitId,
          quantity: '1',
          unitPrice: priceNum > 0 ? priceNum.toFixed(2) : '',
          discount: '0.00',
        },
      ];
    });
    setProductSearch('');
  };

  const filteredPickerProducts = useMemo(() => {
    const q = productSearch.trim().toLowerCase();
    const list = q
      ? products.filter(
          (p) =>
            p.name.toLowerCase().includes(q) ||
            p.sku.toLowerCase().includes(q) ||
            (p.barcode && p.barcode.toLowerCase().includes(q))
        )
      : products;
    return list.slice(0, 12);
  }, [products, productSearch]);

  const editorSummary = useMemo(() => {
    let subtotal = 0;
    let lineDiscounts = 0;
    let taxTotal = 0;
    let linesSum = 0;

    const computed = lines.map((line) => {
      const unitObj = line.product.units.find((u) => u.unitId === line.unitId) || line.product.units[0];
      const qty = Math.max(0, Number(line.quantity || 0));
      const unitPrice = Math.max(0, Number(line.unitPrice || 0));
      const disc = Math.max(0, Number(line.discount || 0));
      const gross = qty * unitPrice;
      const clampedDisc = Math.min(gross, disc);
      const net = gross - clampedDisc;

      let lineTax = 0;
      let lineTotal = net;
      if (line.product.taxable && taxRate > 0) {
        if (taxMode === 'inclusive') {
          lineTax = net - net / (1 + taxRate / 100);
          lineTotal = net;
        } else {
          lineTax = (net * taxRate) / 100;
          lineTotal = net + lineTax;
        }
      }

      subtotal += gross;
      lineDiscounts += clampedDisc;
      taxTotal += lineTax;
      linesSum += lineTotal;

      return {
        ...line,
        unitObj,
        unitCode: unitObj?.unit?.code || line.product.baseUnit?.code || 'PCS',
        catalogPrice: Number(unitObj?.sellingPrice ?? line.product.sellingPrice ?? 0),
        lineTotal,
      };
    });

    const invDisc = Math.max(0, Number(invoiceDiscount || 0));
    const grandTotal = Math.max(0, linesSum - invDisc);

    return {
      computed,
      subtotal,
      discountTotal: lineDiscounts + invDisc,
      taxTotal,
      grandTotal,
    };
  }, [lines, invoiceDiscount, taxRate, taxMode]);

  const handleSaveQuotation = async (targetStatus: 'draft' | 'active') => {
    if (lines.length === 0) {
      showToast('Add at least one hardware item to the quotation.', 'error');
      return;
    }
    const invalidWholeLine = lines.find(
      (l) => l.product.allowDecimalQuantity === false && !isWholeNumberQty(l.quantity)
    );
    if (invalidWholeLine) {
      showToast(`"${invalidWholeLine.product.name}" does not allow decimal quantities. Enter a whole number.`, 'error');
      return;
    }
    if (!targetBranchId) {
      showToast('No store branch selected.', 'error');
      return;
    }
    if (targetStatus === 'active') {
      const missingPrice = lines.find((l) => Number(l.unitPrice || 0) <= 0);
      if (missingPrice) {
        showToast(
          `Enter a unit price for "${missingPrice.product.name}" or save as a Draft quotation.`,
          'error'
        );
        return;
      }
    }

    setSavingQuote(true);
    try {
      const payload = {
        branchId: editingQuote?.branchId || targetBranchId,
        customerId: customerId || null,
        status: targetStatus,
        validUntil: validUntil || null,
        invoiceDiscount: canDiscount ? Number(invoiceDiscount || 0).toFixed(2) : '0.00',
        notes: notes.trim() || null,
        items: lines.map((l) => ({
          productId: l.product.id,
          unitId: l.unitId,
          quantity:
            l.product.allowDecimalQuantity === false
              ? String(Math.round(Number(l.quantity || 0)))
              : Number(l.quantity || 0).toFixed(2),
          unitPrice: l.unitPrice !== '' ? Number(l.unitPrice || 0).toFixed(2) : '0.00',
          discount: canDiscount ? Number(l.discount || 0).toFixed(2) : '0.00',
        })),
      };

      if (editingQuote) {
        const res = await apiFetch<{ data: Quotation }>(`/quotations/${editingQuote.id}`, {
          method: 'PATCH',
          body: JSON.stringify(payload),
        });
        showToast(
          targetStatus === 'draft'
            ? `Saved draft ${res.data.quoteNumber} (no stock reduced).`
            : `Updated quotation ${res.data.quoteNumber} (no stock reduced).`
        );
      } else {
        const res = await apiFetch<{ data: Quotation }>('/quotations', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        showToast(
          targetStatus === 'draft'
            ? `Draft quotation ${res.data.quoteNumber} created (no stock reduced).`
            : `Quotation ${res.data.quoteNumber} created (no stock reduced).`
        );
      }

      setEditorOpen(false);
      await loadData();
    } catch (err: unknown) {
      showToast((err as Error)?.message || 'Failed to save quotation.', 'error');
    } finally {
      setSavingQuote(false);
    }
  };

  const handleStatusChange = async (quote: Quotation, status: 'active' | 'cancelled' | 'draft') => {
    try {
      await apiFetch(`/quotations/${quote.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ status }),
      });
      showToast(`Quotation ${quote.quoteNumber} marked as ${status}.`);
      await loadData();
    } catch (err: unknown) {
      showToast((err as Error)?.message || 'Failed to update quotation status.', 'error');
    }
  };

  const handleDeleteQuote = async (quote: Quotation) => {
    try {
      await apiFetch(`/quotations/${quote.id}`, { method: 'DELETE' });
      showToast(`Deleted quotation ${quote.quoteNumber}.`);
      await loadData();
    } catch (err: unknown) {
      showToast((err as Error)?.message || 'Failed to delete quotation.', 'error');
    }
  };

  const openFinalizeModal = (quote: Quotation) => {
    const unpriced = quote.items.find((i) => Number(i.unitPrice) <= 0);
    if (unpriced) {
      showToast(
        `Add a unit price for "${unpriced.productName}" before finalizing to a sale.`,
        'error'
      );
      openEditModal(quote);
      return;
    }
    setFinalizeQuote(quote);
    setFinalizeCustomerId(quote.customerId || '');
    setFinalizeNotes(quote.notes || '');
    setFinalizePayments([
      {
        id: crypto.randomUUID(),
        method: 'cash',
        amount: Number(quote.grandTotal).toFixed(2),
        providerReference: '',
      },
    ]);
  };

  const finalizeStockWarnings = useMemo(() => {
    if (!finalizeQuote || activeTenant?.allowNegativeStock) return [];
    const prodMap = new Map(products.map((p) => [p.id, p]));
    const warnings: Array<{ name: string; neededBase: number; availableBase: number; unitCode: string }> = [];
    for (const item of finalizeQuote.items) {
      const prod = prodMap.get(item.productId);
      if (!prod) continue;
      const unit = prod.units.find((u) => u.unitId === item.unitId);
      const factor = Number(unit?.baseFactor ?? 1);
      const neededBase = Number(item.quantity) * factor;
      const availableBase = getBranchStock(prod, finalizeQuote.branchId);
      if (availableBase < neededBase) {
        warnings.push({
          name: item.productName,
          neededBase,
          availableBase,
          unitCode: prod.baseUnit?.code || 'PCS',
        });
      }
    }
    return warnings;
  }, [finalizeQuote, products, getBranchStock, activeTenant?.allowNegativeStock]);

  const handleConfirmFinalize = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!finalizeQuote) return;
    const validPayments = finalizePayments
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

    setFinalizing(true);
    try {
      const res = await apiFetch<{ data: { quotation: Quotation; sale: Sale } }>(
        `/quotations/${finalizeQuote.id}/finalize`,
        {
          method: 'POST',
          body: JSON.stringify({
            customerId: finalizeCustomerId || null,
            notes: finalizeNotes.trim() || null,
            payments: validPayments,
          }),
        }
      );

      setFinalizeQuote(null);
      setActiveSaleReceipt(res.data.sale);
      showToast(
        `Quotation ${res.data.quotation.quoteNumber} finalized as Sale ${res.data.sale.receiptNumber}. Stock updated.`
      );
      await Promise.all([loadData(), refreshSession()]);
    } catch (err: unknown) {
      showToast((err as Error)?.message || 'Failed to finalize quotation to sale.', 'error');
    } finally {
      setFinalizing(false);
    }
  };

  const handleViewLinkedSale = async (saleId: string) => {
    try {
      const res = await apiFetch<{ data: Sale }>(`/sales/${saleId}`);
      setActiveSaleReceipt(res.data);
    } catch (err: unknown) {
      showToast((err as Error)?.message || 'Failed to load linked receipt.', 'error');
    }
  };

  const handleDownloadQuotePdf = (q: Quotation) => {
    downloadQuotationPdf({
      quoteRef: q.quoteNumber,
      tenantName: activeTenant?.receiptHeader || activeTenant?.name || 'Bentos Hardware',
      tenantAddress: activeTenant?.address,
      tenantPhone: activeTenant?.phone,
      currency,
      customerName: q.customer?.name || 'Walk-In Customer',
      validUntil: q.validUntil,
      notes: q.notes,
      statusLabel: q.status === 'draft' ? 'DRAFT' : q.status === 'converted' ? 'FINALIZED' : undefined,
      lines: q.items.map((i) => ({
        name: i.productName,
        sku: i.sku,
        unitCode: i.unitCode,
        quantity: Number(i.quantity),
        unitPrice: Number(i.unitPrice),
        lineTotal: Number(i.lineTotal),
      })),
      subtotal: Number(q.subtotal),
      discountTotal: Number(q.discountTotal),
      taxTotal: Number(q.taxTotal),
      grandTotal: Number(q.grandTotal),
    });
    showToast(`Downloaded ${q.quoteNumber}.pdf`);
  };

  const handlePrintQuote = (q: Quotation) => {
    printElementById('printable-quotation-doc', {
      title: `Quotation ${q.quoteNumber}`,
      thermal: false,
      onPrintBlocked: () => {
        handleDownloadQuotePdf(q);
        showToast('Print dialog blocked by preview — downloaded Quotation PDF instead.');
      },
    });
  };

  const statusBadge = (q: Quotation) => {
    switch (q.status) {
      case 'draft':
        return (
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold bg-amber-100 text-amber-800">
            <FileText className="w-3 h-3" />
            Draft
          </span>
        );
      case 'active':
        return (
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold bg-sky-100 text-sky-800">
            <Send className="w-3 h-3" />
            Active Quote
          </span>
        );
      case 'converted':
        return (
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-100 text-emerald-800">
            <CheckCircle2 className="w-3 h-3" />
            Finalized · {q.convertedSaleReceiptNumber || 'Sale'}
          </span>
        );
      case 'cancelled':
        return (
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold bg-slate-200 text-slate-700">
            <XCircle className="w-3 h-3" />
            Cancelled
          </span>
        );
    }
  };

  const businessTitle = (activeTenant?.receiptHeader || activeTenant?.name || 'BENTOS HARDWARE').toUpperCase();
  const titleWords = businessTitle.split(/[^A-Za-z0-9]+/).filter(Boolean);
  const monogram =
    titleWords.length >= 2
      ? `${titleWords[0][0]}${titleWords[1][0]}`
      : titleWords.length === 1 && titleWords[0].length >= 2
        ? titleWords[0].slice(0, 2)
        : 'BH';

  const finalizeTotalPaid = finalizePayments.reduce(
    (sum, p) => sum + Math.max(0, Number(p.amount || 0)),
    0
  );
  const finalizeGrandTotal = Number(finalizeQuote?.grandTotal || 0);
  const finalizeChange = Math.max(0, finalizeTotalPaid - finalizeGrandTotal);

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="font-display text-xl font-bold text-slate-900">Quotations</h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Create active or draft customer quotes. Stock is only reduced when finalized to a sale.
          </p>
        </div>
        {canCreateOrEdit && (
          <button
            type="button"
            onClick={openCreateModal}
            className="inline-flex items-center gap-2 px-4 py-2.5 text-xs font-semibold text-white bg-teal-700 hover:bg-teal-800 rounded-lg shadow-sm"
          >
            <Plus className="w-4 h-4" />
            Add Quotation
          </button>
        )}
      </div>

      {/* Filter Tabs & Search */}
      <div className="bg-white border border-slate-200 rounded-xl p-3 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1.5">
          {(
            [
              { key: 'all', label: `All (${counts.all})` },
              { key: 'draft', label: `Drafts (${counts.draft})` },
              { key: 'active', label: `Active (${counts.active})` },
              { key: 'converted', label: `Finalized (${counts.converted})` },
              { key: 'cancelled', label: `Cancelled (${counts.cancelled})` },
            ] as Array<{ key: FilterTab; label: string }>
          ).map((tab) => (
            <button
              key={tab.key}
              type="button"
              onClick={() => setFilterTab(tab.key)}
              className={`px-3 py-1.5 text-xs font-semibold rounded-lg transition-colors ${
                filterTab === tab.key
                  ? 'bg-teal-700 text-white'
                  : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <div className="relative w-full sm:w-72">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search quote #, customer, receipt..."
            className="w-full pl-9 pr-3 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600"
          />
        </div>
      </div>

      {/* Quotations List Table */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        {loading ? (
          <div className="p-8 text-center text-xs text-slate-500">Loading quotations...</div>
        ) : filteredQuotations.length === 0 ? (
          <div className="p-10 text-center space-y-2">
            <FileCheck className="w-8 h-8 text-slate-300 mx-auto" />
            <div className="text-sm font-semibold text-slate-800">No quotations found</div>
            <p className="text-xs text-slate-500 max-w-md mx-auto">
              {filterTab === 'draft'
                ? 'Save an unfinished quote as a Draft to revisit and edit it anytime without reducing inventory.'
                : 'Create your first quotation to share pricing with a customer before finalizing a sale.'}
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-slate-500 uppercase text-[11px]">
                  <th className="py-3 px-4 font-semibold">Quote #</th>
                  <th className="py-3 px-4 font-semibold">Customer</th>
                  <th className="py-3 px-4 font-semibold">Created / Valid Until</th>
                  {hasMultipleBranches && <th className="py-3 px-4 font-semibold">Branch</th>}
                  <th className="py-3 px-4 font-semibold text-right">Items</th>
                  <th className="py-3 px-4 font-semibold text-right">Quoted Total</th>
                  <th className="py-3 px-4 font-semibold">Status</th>
                  <th className="py-3 px-4 font-semibold text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredQuotations.map((q) => (
                  <tr key={q.id} className="hover:bg-slate-50/70">
                    <td className="py-3 px-4 font-mono font-bold text-slate-900 whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => setPreviewQuote(q)}
                        className="text-teal-700 hover:text-teal-900 hover:underline text-left font-mono"
                        title="Click to view quotation"
                      >
                        {q.quoteNumber}
                      </button>
                    </td>
                    <td className="py-3 px-4">
                      <div className="font-medium text-slate-900">
                        {q.customer?.name || 'Walk-In Customer'}
                      </div>
                      {q.notes && (
                        <div className="text-[11px] text-slate-500 truncate max-w-[220px]">
                          {q.notes}
                        </div>
                      )}
                    </td>
                    <td className="py-3 px-4 text-slate-600 whitespace-nowrap">
                      <div>{formatDateTime(q.createdAt, timezone)}</div>
                      {q.validUntil && (
                        <div className="text-[11px] text-slate-400">Valid until: {q.validUntil}</div>
                      )}
                    </td>
                    {hasMultipleBranches && (
                      <td className="py-3 px-4 text-slate-600 whitespace-nowrap">
                        {q.branch?.code || 'MAIN'}
                      </td>
                    )}
                    <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-700">
                      {q.items.length}
                    </td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums font-semibold text-slate-900 whitespace-nowrap">
                      {formatMoney(q.grandTotal, currency)}
                    </td>
                    <td className="py-3 px-4 whitespace-nowrap">{statusBadge(q)}</td>
                    <td className="py-3 px-4 text-right whitespace-nowrap">
                      <div className="inline-flex items-center justify-end gap-1.5">
                        <button
                          type="button"
                          onClick={() => setPreviewQuote(q)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md"
                          title="View quotation details, print or download PDF"
                        >
                          <Eye className="w-3 h-3 text-teal-700" />
                          View
                        </button>

                        {canCreateOrEdit && (q.status === 'draft' || q.status === 'active') && (
                          <>
                            <button
                              type="button"
                              onClick={() => openEditModal(q)}
                              className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md"
                            >
                              <Edit3 className="w-3 h-3" />
                              Edit
                            </button>

                            {q.status === 'draft' && (
                              <button
                                type="button"
                                onClick={() => handleStatusChange(q, 'active')}
                                className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold text-sky-700 bg-sky-50 border border-sky-200 hover:bg-sky-100 rounded-md"
                                title="Mark as Active Quotation"
                              >
                                <Send className="w-3 h-3" />
                                Issue
                              </button>
                            )}

                            <button
                              type="button"
                              onClick={() => openFinalizeModal(q)}
                              className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold text-white bg-emerald-600 hover:bg-emerald-700 rounded-md"
                            >
                              <ShoppingBag className="w-3 h-3" />
                              Finalize to Sale
                            </button>

                            {q.status === 'active' ? (
                              <button
                                type="button"
                                onClick={() => handleStatusChange(q, 'cancelled')}
                                className="p-1.5 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-md"
                                title="Cancel Quotation"
                              >
                                <XCircle className="w-3.5 h-3.5" />
                              </button>
                            ) : (
                              <button
                                type="button"
                                onClick={() => handleDeleteQuote(q)}
                                className="p-1.5 text-slate-400 hover:text-red-600 hover:bg-red-50 rounded-md"
                                title="Delete Draft"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </>
                        )}

                        {canCreateOrEdit && q.status === 'cancelled' && (
                          <>
                            <button
                              type="button"
                              onClick={() => handleStatusChange(q, 'draft')}
                              className="px-2.5 py-1 text-[11px] font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-md"
                            >
                              Restore Draft
                            </button>
                            <button
                              type="button"
                              onClick={() => handleDeleteQuote(q)}
                              className="p-1.5 text-slate-400 hover:text-red-600 hover:bg-red-50 rounded-md"
                              title="Delete Quotation"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </>
                        )}

                        {q.status === 'converted' && q.convertedSaleId && (
                          <button
                            type="button"
                            onClick={() => handleViewLinkedSale(q.convertedSaleId!)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold text-teal-800 bg-teal-50 border border-teal-200 hover:bg-teal-100 rounded-md"
                          >
                            <Receipt className="w-3 h-3" />
                            Receipt {q.convertedSaleReceiptNumber}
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

      {/* Add / Edit Quotation Modal */}
      <Modal
        open={editorOpen}
        onClose={() => !savingQuote && setEditorOpen(false)}
        title={editingQuote ? `Edit Quotation · ${editingQuote.quoteNumber}` : 'Add Quotation'}
        subtitle="Build a draft or customer quotation — stock is NOT reduced until finalized to a sale"
        maxWidth="max-w-4xl"
      >
        <div className="space-y-4">
          <div className="flex items-center gap-2 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2 text-xs text-amber-900">
            <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
            <span>
              Creating or saving a Draft/Active quotation does not reserve or reduce inventory.
              Stock is deducted only when you click <strong>Finalize to Sale</strong>.
            </span>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Customer</label>
              <select
                value={customerId}
                onChange={(e) => setCustomerId(e.target.value)}
                className="w-full bg-white border border-slate-300 rounded-lg px-3 py-2 text-xs text-slate-900"
              >
                <option value="">Walk-In Customer</option>
                {customers.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name} {c.phone ? `(${c.phone})` : ''}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Valid Until</label>
              <input
                type="date"
                value={validUntil}
                onChange={(e) => setValidUntil(e.target.value)}
                className="w-full bg-white border border-slate-300 rounded-lg px-3 py-2 text-xs text-slate-900"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Notes / Project Ref</label>
              <input
                type="text"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="e.g. Site A roofing quote"
                className="w-full bg-white border border-slate-300 rounded-lg px-3 py-2 text-xs text-slate-900"
              />
            </div>
          </div>

          {/* Product Picker */}
          <div className="space-y-2">
            <label className="block text-xs font-medium text-slate-700">
              Add Hardware Products to Quotation
            </label>
            <div className="relative">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={productSearch}
                onChange={(e) => setProductSearch(e.target.value)}
                placeholder="Search by product name, SKU, or barcode to add..."
                className="w-full pl-9 pr-3 py-2 text-xs bg-slate-50 border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-600"
              />
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-2 max-h-40 overflow-y-auto p-1">
              {filteredPickerProducts.map((p) => {
                const stock = getBranchStock(p);
                return (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => addProductToQuote(p)}
                    className="text-left bg-white hover:bg-teal-50 border border-slate-200 hover:border-teal-300 rounded-lg p-2 transition-colors"
                  >
                    <div className="font-medium text-xs text-slate-900 truncate">{p.name}</div>
                    <div className="flex items-center justify-between gap-1 mt-1 text-[11px] text-slate-500 font-mono">
                      <span>{p.sku}</span>
                      <span className="font-semibold text-teal-800">
                        {Number(p.sellingPrice) > 0 ? formatMoney(p.sellingPrice, currency) : 'Unpriced'}
                      </span>
                    </div>
                    <div className="text-[10px] text-slate-400 mt-0.5">
                      In stock: {formatProductQty(stock, p.allowDecimalQuantity !== false)} {p.baseUnit?.code || 'PCS'}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Quote Items Table */}
          <div className="border border-slate-200 rounded-lg overflow-hidden">
            {lines.length === 0 ? (
              <div className="p-6 text-center text-xs text-slate-500">
                Click any product above to add lines to this quotation.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="bg-slate-50 border-b border-slate-200 text-slate-500 text-[11px] uppercase">
                      <th className="py-2 px-3">Product</th>
                      <th className="py-2 px-2">Unit</th>
                      <th className="py-2 px-2 text-right">Qty</th>
                      <th className="py-2 px-2 text-right">Unit Price</th>
                      {canDiscount && <th className="py-2 px-2 text-right">Disc</th>}
                      <th className="py-2 px-3 text-right">Line Total</th>
                      <th className="py-2 px-2" />
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {editorSummary.computed.map((line) => {
                      const canEditLinePrice = canOverridePrice || line.catalogPrice <= 0;
                      return (
                        <tr key={line.lineId}>
                          <td className="py-2 px-3">
                            <div className="font-medium text-slate-900">{line.product.name}</div>
                            <div className="text-[11px] font-mono text-slate-400">{line.product.sku}</div>
                          </td>
                          <td className="py-2 px-2">
                            <select
                              value={line.unitId}
                              onChange={(e) => {
                                const newUnitId = e.target.value;
                                const u = line.product.units.find((x) => x.unitId === newUnitId);
                                const nextPrice = Number(u?.sellingPrice ?? line.product.sellingPrice ?? 0);
                                setLines((prev) =>
                                  prev.map((row) =>
                                    row.lineId === line.lineId
                                      ? {
                                          ...row,
                                          unitId: newUnitId,
                                          unitPrice: nextPrice > 0 ? nextPrice.toFixed(2) : row.unitPrice,
                                        }
                                      : row
                                  )
                                );
                              }}
                              className="bg-white border border-slate-300 rounded px-2 py-1 text-xs"
                            >
                              {line.product.units.map((u) => {
                                const factor = Number(u.baseFactor);
                                const baseCode = line.product.baseUnit?.code || '';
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
                          </td>
                          <td className="py-2 px-2 text-right">
                            <input
                              type="number"
                              step={line.product.allowDecimalQuantity === false ? '1' : '0.01'}
                              min={line.product.allowDecimalQuantity === false ? '1' : '0.01'}
                              value={line.quantity}
                              onChange={(e) =>
                                setLines((prev) =>
                                  prev.map((row) =>
                                    row.lineId === line.lineId ? { ...row, quantity: e.target.value } : row
                                  )
                                )
                              }
                              className="w-20 bg-white border border-slate-300 rounded px-2 py-1 text-right font-mono text-xs"
                            />
                          </td>
                          <td className="py-2 px-2 text-right">
                            <input
                              type="number"
                              step="0.01"
                              min="0"
                              disabled={!canEditLinePrice}
                              value={line.unitPrice}
                              placeholder="0.00"
                              onChange={(e) =>
                                setLines((prev) =>
                                  prev.map((row) =>
                                    row.lineId === line.lineId ? { ...row, unitPrice: e.target.value } : row
                                  )
                                )
                              }
                              className="w-24 bg-white border border-slate-300 rounded px-2 py-1 text-right font-mono text-xs disabled:bg-slate-100"
                            />
                          </td>
                          {canDiscount && (
                            <td className="py-2 px-2 text-right">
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
                                className="w-20 bg-white border border-slate-300 rounded px-2 py-1 text-right font-mono text-xs"
                              />
                            </td>
                          )}
                          <td className="py-2 px-3 text-right font-mono font-semibold text-slate-900 whitespace-nowrap">
                            {formatMoney(line.lineTotal, currency)}
                          </td>
                          <td className="py-2 px-2 text-right">
                            <button
                              type="button"
                              onClick={() =>
                                setLines((prev) => prev.filter((row) => row.lineId !== line.lineId))
                              }
                              className="p-1 text-slate-400 hover:text-red-600 rounded"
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
          </div>

          {/* Totals */}
          <div className="bg-slate-50 border border-slate-200 rounded-lg p-3.5 space-y-1.5 text-xs">
            <div className="flex justify-between text-slate-600">
              <span>Subtotal</span>
              <span className="font-mono">{formatMoney(editorSummary.subtotal, currency)}</span>
            </div>
            {canDiscount && (
              <div className="flex items-center justify-between text-slate-600">
                <span>Extra Invoice Discount</span>
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  value={invoiceDiscount}
                  onChange={(e) => setInvoiceDiscount(e.target.value)}
                  className="w-28 bg-white border border-slate-300 rounded px-2 py-1 text-right font-mono text-xs"
                />
              </div>
            )}
            <div className="flex justify-between text-slate-600">
              <span>
                VAT ({taxRate}% {taxMode})
              </span>
              <span className="font-mono">{formatMoney(editorSummary.taxTotal, currency)}</span>
            </div>
            <div className="flex justify-between text-sm font-bold text-slate-900 pt-2 border-t border-slate-200">
              <span>Quoted Total</span>
              <span className="font-mono text-teal-800">{formatMoney(editorSummary.grandTotal, currency)}</span>
            </div>
          </div>

          {/* Actions */}
          <div className="flex flex-wrap justify-end gap-2.5 pt-1">
            <button
              type="button"
              disabled={savingQuote}
              onClick={() => setEditorOpen(false)}
              className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={savingQuote}
              onClick={() => handleSaveQuotation('draft')}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-amber-900 bg-amber-100 border border-amber-300 hover:bg-amber-200 rounded-lg disabled:opacity-50"
            >
              <FileText className="w-3.5 h-3.5" />
              Save as Draft
            </button>
            <button
              type="button"
              disabled={savingQuote}
              onClick={() => handleSaveQuotation('active')}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-teal-700 hover:bg-teal-800 rounded-lg disabled:opacity-50"
            >
              <FileCheck className="w-3.5 h-3.5" />
              {editingQuote ? 'Save Quotation' : 'Create Quotation'}
            </button>
          </div>
        </div>
      </Modal>

      {/* Preview / Print Quotation Modal */}
      {previewQuote && (
        <Modal
          open={Boolean(previewQuote)}
          onClose={() => setPreviewQuote(null)}
          title={`Quotation · ${previewQuote.quoteNumber}`}
          subtitle={
            previewQuote.status === 'converted'
              ? `Finalized to Sale ${previewQuote.convertedSaleReceiptNumber || ''}`
              : 'Proforma quotation (inventory is not deducted until finalized)'
          }
          maxWidth="max-w-lg"
        >
          <div
            id="printable-quotation-doc"
            style={{ WebkitPrintColorAdjust: 'exact', printColorAdjust: 'exact' }}
            className="relative overflow-hidden border border-slate-200 rounded-lg p-5 bg-white text-xs space-y-4"
          >
            {/* Identity watermark */}
            <div
              aria-hidden="true"
              className="pointer-events-none select-none absolute inset-0 z-0 flex flex-col items-center justify-center overflow-hidden"
            >
              <div className="-rotate-24 flex flex-col items-center justify-center rounded-full border-2 border-dashed border-slate-900/[0.08] w-40 h-40">
                <div className="rounded-full border border-slate-900/[0.07] w-36 h-36 flex flex-col items-center justify-center text-center px-2">
                  <span className="font-mono text-3xl font-black tracking-widest text-slate-900/[0.1] leading-none">
                    {monogram}
                  </span>
                  <span className="mt-1 text-[8px] font-bold tracking-[0.18em] uppercase text-slate-900/[0.09]">
                    {businessTitle}
                  </span>
                  <span className="mt-0.5 font-mono text-[7px] font-semibold tracking-wider text-slate-900/[0.08]">
                    {previewQuote.quoteNumber}
                  </span>
                </div>
              </div>
            </div>

            <div className="relative z-10 space-y-4">
              <div className="flex items-start justify-between border-b border-slate-200 pb-3">
                <div>
                  <div className="font-bold text-sm text-slate-900 uppercase">
                    {activeTenant?.receiptHeader || activeTenant?.name || 'Bentos Hardware'}
                  </div>
                  {activeTenant?.address && <div className="text-slate-600">{activeTenant.address}</div>}
                  {activeTenant?.phone && <div className="text-slate-600">{activeTenant.phone}</div>}
                </div>
                <div className="text-right">
                  <div className="font-bold text-slate-900 uppercase">
                    {previewQuote.status === 'draft' ? 'Draft Quotation' : 'Quotation'}
                  </div>
                  <div className="font-mono font-semibold text-slate-700">{previewQuote.quoteNumber}</div>
                  <div className="text-slate-500">
                    For: {previewQuote.customer?.name || 'Walk-In Customer'}
                  </div>
                  {previewQuote.validUntil && (
                    <div className="text-slate-500">Valid until: {previewQuote.validUntil}</div>
                  )}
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
                  {previewQuote.items.map((l) => (
                    <tr key={l.id}>
                      <td className="py-2 pr-2">
                        <div className="font-medium text-slate-900">{l.productName}</div>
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
                  <span className="font-mono tabular-nums">{formatMoney(previewQuote.subtotal, currency)}</span>
                </div>
                {Number(previewQuote.discountTotal) > 0 && (
                  <div className="flex justify-between text-slate-600">
                    <span>Discounts</span>
                    <span className="font-mono tabular-nums">
                      -{formatMoney(previewQuote.discountTotal, currency)}
                    </span>
                  </div>
                )}
                <div className="flex justify-between text-slate-600">
                  <span>VAT ({taxRate}% {taxMode})</span>
                  <span className="font-mono tabular-nums">{formatMoney(previewQuote.taxTotal, currency)}</span>
                </div>
                <div className="flex justify-between text-sm font-bold text-slate-900 pt-1.5 border-t border-slate-200">
                  <span>Quoted Total</span>
                  <span className="font-mono tabular-nums">{formatMoney(previewQuote.grandTotal, currency)}</span>
                </div>
              </div>

              {previewQuote.notes && (
                <div className="text-[11px] text-slate-600 border-t border-dashed border-slate-200 pt-2">
                  <span className="font-semibold">Notes:</span> {previewQuote.notes}
                </div>
              )}
            </div>
          </div>

          <div className="flex flex-wrap justify-end gap-2 mt-4">
            <button
              type="button"
              onClick={() => setPreviewQuote(null)}
              className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg"
            >
              Close
            </button>
            <button
              type="button"
              onClick={() => handleDownloadQuotePdf(previewQuote)}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50"
            >
              <Download className="w-3.5 h-3.5 text-teal-700" />
              Download PDF
            </button>
            <button
              type="button"
              onClick={() => handlePrintQuote(previewQuote)}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-teal-700 hover:bg-teal-800 rounded-lg"
            >
              <Printer className="w-3.5 h-3.5" />
              Print Quotation
            </button>
          </div>
        </Modal>
      )}

      {/* Finalize Quotation to Sale Modal */}
      {finalizeQuote && (
        <Modal
          open={Boolean(finalizeQuote)}
          onClose={() => !finalizing && setFinalizeQuote(null)}
          title={`Finalize Quotation ${finalizeQuote.quoteNumber} to Sale`}
          subtitle="Completing this sale deducts stock and generates a customer receipt"
          maxWidth="max-w-lg"
        >
          <form onSubmit={handleConfirmFinalize} className="space-y-4">
            <div className="bg-slate-50 border border-slate-200 rounded-lg p-3.5 space-y-1.5 text-xs">
              <div className="flex justify-between text-slate-600">
                <span>Items Quoted</span>
                <span className="font-mono font-semibold">{finalizeQuote.items.length}</span>
              </div>
              <div className="flex justify-between text-slate-600">
                <span>Subtotal</span>
                <span className="font-mono">{formatMoney(finalizeQuote.subtotal, currency)}</span>
              </div>
              {Number(finalizeQuote.discountTotal) > 0 && (
                <div className="flex justify-between text-slate-600">
                  <span>Discounts</span>
                  <span className="font-mono">-{formatMoney(finalizeQuote.discountTotal, currency)}</span>
                </div>
              )}
              <div className="flex justify-between text-base font-bold text-slate-900 pt-2 border-t border-slate-200">
                <span>Total Payable</span>
                <span className="font-mono text-teal-800">{formatMoney(finalizeQuote.grandTotal, currency)}</span>
              </div>
            </div>

            {finalizeStockWarnings.length > 0 && (
              <div className="bg-red-50 border border-red-200 rounded-lg p-3 text-xs text-red-800 space-y-1">
                <div className="font-semibold flex items-center gap-1.5">
                  <AlertTriangle className="w-4 h-4 shrink-0" />
                  Insufficient stock for finalization:
                </div>
                {finalizeStockWarnings.map((w) => (
                  <div key={w.name} className="font-mono text-[11px]">
                    • {w.name}: needs {formatQty(w.neededBase, 2)} {w.unitCode}, available{' '}
                    {formatQty(w.availableBase, 2)} {w.unitCode}
                  </div>
                ))}
              </div>
            )}

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Customer</label>
              <select
                value={finalizeCustomerId}
                onChange={(e) => setFinalizeCustomerId(e.target.value)}
                className="w-full bg-white border border-slate-300 rounded-lg px-3 py-2 text-xs text-slate-900"
              >
                <option value="">Walk-In Cash Customer</option>
                {customers.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                    {c.allowCredit
                      ? ` (Credit Limit: ${formatMoney(c.creditLimit, currency)})`
                      : ' (Cash Only)'}
                  </option>
                ))}
              </select>
            </div>

            {/* Payment Lines */}
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <label className="text-xs font-semibold text-slate-800">Payment Details</label>
                <button
                  type="button"
                  onClick={() => {
                    const remaining = Math.max(0, finalizeGrandTotal - finalizeTotalPaid);
                    setFinalizePayments((prev) => [
                      ...prev,
                      {
                        id: crypto.randomUUID(),
                        method: 'mpesa',
                        amount: remaining > 0 ? remaining.toFixed(2) : '',
                        providerReference: '',
                      },
                    ]);
                  }}
                  className="inline-flex items-center gap-1 text-xs font-medium text-teal-700 hover:text-teal-800"
                >
                  <Plus className="w-3.5 h-3.5" />
                  Split Payment
                </button>
              </div>

              {finalizePayments.map((p) => (
                <div key={p.id} className="grid grid-cols-12 gap-2 items-center">
                  <div className="col-span-4">
                    <select
                      value={p.method}
                      onChange={(e) =>
                        setFinalizePayments((prev) =>
                          prev.map((row) =>
                            row.id === p.id
                              ? { ...row, method: e.target.value as PaymentDraftRow['method'] }
                              : row
                          )
                        )
                      }
                      className="w-full bg-slate-50 border border-slate-300 rounded-lg px-2 py-2 text-xs text-slate-900"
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
                      value={p.amount}
                      onChange={(e) =>
                        setFinalizePayments((prev) =>
                          prev.map((row) =>
                            row.id === p.id ? { ...row, amount: e.target.value } : row
                          )
                        )
                      }
                      placeholder="Amount"
                      className="w-full bg-white border border-slate-300 rounded-lg px-2.5 py-2 text-xs font-mono text-right"
                    />
                  </div>
                  <div className="col-span-3">
                    <input
                      type="text"
                      value={p.providerReference}
                      onChange={(e) =>
                        setFinalizePayments((prev) =>
                          prev.map((row) =>
                            row.id === p.id ? { ...row, providerReference: e.target.value } : row
                          )
                        )
                      }
                      placeholder="Ref / Code"
                      className="w-full bg-white border border-slate-300 rounded-lg px-2 py-2 text-xs font-mono"
                    />
                  </div>
                  <div className="col-span-1 text-right">
                    {finalizePayments.length > 1 && (
                      <button
                        type="button"
                        onClick={() =>
                          setFinalizePayments((prev) => prev.filter((row) => row.id !== p.id))
                        }
                        className="p-1 text-slate-400 hover:text-red-600"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </div>
              ))}

              {finalizeChange > 0 && (
                <div className="flex justify-between text-xs font-semibold text-emerald-700 pt-1">
                  <span>Change Due</span>
                  <span className="font-mono">{formatMoney(finalizeChange, currency)}</span>
                </div>
              )}
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Sale Notes (Optional)</label>
              <input
                type="text"
                value={finalizeNotes}
                onChange={(e) => setFinalizeNotes(e.target.value)}
                className="w-full bg-white border border-slate-300 rounded-lg px-3 py-2 text-xs text-slate-900"
              />
            </div>

            <div className="flex justify-end gap-2.5 pt-2">
              <button
                type="button"
                disabled={finalizing}
                onClick={() => setFinalizeQuote(null)}
                className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={finalizing || finalizeStockWarnings.length > 0}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-emerald-600 hover:bg-emerald-700 rounded-lg disabled:opacity-50"
              >
                <CheckCircle2 className="w-4 h-4" />
                {finalizing ? 'Finalizing Sale...' : 'Confirm & Deduct Stock'}
              </button>
            </div>
          </form>
        </Modal>
      )}

      {/* Receipt Modal when Finalized or Viewing Linked Sale */}
      <ReceiptModal sale={activeSaleReceipt} onClose={() => setActiveSaleReceipt(null)} />
    </div>
  );
}
