import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Banknote,
  Briefcase,
  Calculator,
  Check,
  ChevronLeft,
  CreditCard,
  FileCheck,
  FileText,
  Grid2x2,
  Maximize2,
  Minimize2,
  Minus,
  Package,
  Pause,
  Plus,
  Search,
  ShoppingCart,
  Smartphone,
  Star,
  Tag,
  Trash2,
  Undo2,
  User,
  Wallet,
  X,
  XSquare,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../components/ui/Toast';
import { useWorkspacePanel } from '../components/ui/Modal';
import { ReceiptModal } from '../components/ui/ReceiptModal';
import { formatMoney, formatProductQty, formatQty, isWholeNumberQty } from '../utils/formatters';
import {
  CalculatorModal,
  CheckoutMode,
  IncomingMpesaTransaction,
  MpesaPosCapabilities,
  MpesaStkSession,
  MpesaTransactionPickerModal,
  PosCartLine,
  PosCheckoutModal,
  PosPaymentLine,
  QuickCustomerModal,
  QuickProductModal,
  QuotationModal,
  RecentSalesModal,
  RegisterShiftModal,
  SavedCartsModal,
  SavedPosCart,
} from './PosModals';
import type { Category, Customer, Product, Sale, UnitOfMeasure } from '../types/hims';
import type { NavSectionKey } from '../components/layout/AppShell';

type PickerTab = 'category' | 'unit' | 'featured';

function formatPosClock(d: Date) {
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const yyyy = d.getFullYear();
  const hh = String(d.getHours()).padStart(2, '0');
  const min = String(d.getMinutes()).padStart(2, '0');
  return `${mm}/${dd}/${yyyy} ${hh}:${min}`;
}

export function PosView({ onNavigate }: { onNavigate: (k: NavSectionKey) => void }) {
  const {
    activeTenant,
    dbUser,
    activeBranchId,
    setActiveBranchId,
    branches,
    openShifts,
    openBranchRegisters,
    nextShiftFloats,
    hasPermission,
    apiFetch,
    refreshSession,
  } = useAuth();
  const { showToast } = useToast();
  const workspacePanel = useWorkspacePanel();
  const hasActivePanel = Boolean(workspacePanel?.hasActivePanel);
  const setHostEl = workspacePanel?.setHostEl;

  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const restoredPosDraftKey = useRef<string | null>(null);
  const [posDraftReadyKey, setPosDraftReadyKey] = useState<string | null>(null);

  const [products, setProducts] = useState<Product[]>([]);
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [categoriesList, setCategoriesList] = useState<Category[]>([]);
  const [unitsList, setUnitsList] = useState<UnitOfMeasure[]>([]);
  const [loading, setLoading] = useState(true);

  const [search, setSearch] = useState('');
  const [pickerTab, setPickerTab] = useState<PickerTab>('category');
  const [selectedCategory, setSelectedCategory] = useState('');
  const [selectedUnitCode, setSelectedUnitCode] = useState('');
  const [visibleLimit, setVisibleLimit] = useState(80);
  const [now, setNow] = useState(() => new Date());
  const [isFullscreen, setIsFullscreen] = useState(false);

  // Cart State
  const [cart, setCart] = useState<PosCartLine[]>([]);
  const [selectedCustomerId, setSelectedCustomerId] = useState('');
  const [invoiceDiscount, setInvoiceDiscount] = useState('0.00');
  const [notes, setNotes] = useState('');
  const [payments, setPayments] = useState<PosPaymentLine[]>([
    { id: crypto.randomUUID(), method: 'cash', amount: '', providerReference: '' },
  ]);
  const [idempotencyKey, setIdempotencyKey] = useState(() => crypto.randomUUID());
  const [submitting, setSubmitting] = useState(false);
  const activePosDraftKey = dbUser?.id && activeTenant?.id
    ? `hims:pos-active-cart:${dbUser.id}:${activeTenant.id}:${activeBranchId || 'default'}`
    : null;


  // Saved Drafts & Suspended Carts
  const storageKey = `hims_pos_saved_${activeTenant?.id || 'default'}`;
  const [savedCarts, setSavedCarts] = useState<SavedPosCart[]>(() => {
    try {
      const raw = localStorage.getItem(storageKey);
      return raw ? JSON.parse(raw) : [];
    } catch {
      return [];
    }
  });

  useEffect(() => {
    try {
      localStorage.setItem(storageKey, JSON.stringify(savedCarts));
    } catch {
      // Ignore storage quota issues
    }
  }, [savedCarts, storageKey]);

  // Modals State
  const [checkoutModal, setCheckoutModal] = useState<{ open: boolean; mode: CheckoutMode }>({
    open: false,
    mode: 'cash',
  });
  const [paybillPickerOpen, setPaybillPickerOpen] = useState(false);
  const [selectedIncomingPayment, setSelectedIncomingPayment] = useState<IncomingMpesaTransaction | null>(null);
  const [mpesaCapabilities, setMpesaCapabilities] = useState<MpesaPosCapabilities | null>(null);
  const [stkSession, setStkSession] = useState<MpesaStkSession | null>(null);
  const [quickCustomerOpen, setQuickCustomerOpen] = useState(false);
  const [quickProductOpen, setQuickProductOpen] = useState(false);
  const [savedCartsOpen, setSavedCartsOpen] = useState(false);
  const [quotationOpen, setQuotationOpen] = useState(false);
  const [savedPosQuoteNumber, setSavedPosQuoteNumber] = useState<string | null>(null);
  const [savingPosQuote, setSavingPosQuote] = useState<'draft' | 'active' | null>(null);
  const [recentModal, setRecentModal] = useState<{ open: boolean; filter: 'all' | 'mpesa' }>({
    open: false,
    filter: 'all',
  });
  const [recentSales, setRecentSales] = useState<Sale[]>([]);
  const [loadingRecent, setLoadingRecent] = useState(false);
  const [shiftModal, setShiftModal] = useState<{ open: boolean; action: 'details' | 'close' }>({
    open: false,
    action: 'details',
  });
  const [calcOpen, setCalcOpen] = useState(false);
  const [completedSale, setCompletedSale] = useState<Sale | null>(null);

  // Restore the unsent POS cart for this user, business and branch after refresh.
  // Payment inputs, M-Pesa sessions, checkout dialogs and idempotency keys are never restored.
  useEffect(() => {
    if (!activePosDraftKey || loading || products.length === 0 || restoredPosDraftKey.current === activePosDraftKey) return;
    restoredPosDraftKey.current = activePosDraftKey;
    try {
      const raw = window.sessionStorage.getItem(activePosDraftKey);
      if (!raw) {
        setCart([]);
        setSelectedCustomerId('');
        setInvoiceDiscount('0.00');
        setNotes('');
        setPosDraftReadyKey(activePosDraftKey);
        return;
      }
      const saved = JSON.parse(raw) as {
        items?: Array<{ productId: string; unitId: string; quantity: string; discount: string; customPrice?: string; saveMissingPrice?: boolean }>;
        customerId?: string; invoiceDiscount?: string; notes?: string;
        search?: string; selectedCategory?: string; selectedUnitCode?: string;
      };
      const productById = new Map(products.map((product) => [product.id, product]));
      const restored: PosCartLine[] = (saved.items || []).flatMap((item) => {
        const product = productById.get(item.productId);
        return product ? [{
          lineId: crypto.randomUUID(), product, unitId: item.unitId,
          quantity: item.quantity, discount: item.discount,
          customPrice: item.customPrice || '', saveMissingPrice: item.saveMissingPrice ?? false,
        }] : [];
      });
      setCart(restored);
      setSelectedCustomerId(saved.customerId || '');
      setInvoiceDiscount(saved.invoiceDiscount || '0.00');
      setNotes(saved.notes || '');
      setSearch(saved.search || '');
      setSelectedCategory(saved.selectedCategory || '');
      setSelectedUnitCode(saved.selectedUnitCode || '');
      if (restored.length > 0) showToast(`Restored your unsent POS cart (${restored.length} item types).`);
      setPosDraftReadyKey(activePosDraftKey);
    } catch {
      window.sessionStorage.removeItem(activePosDraftKey);
      setPosDraftReadyKey(activePosDraftKey);
    }
  }, [activePosDraftKey, loading, products, showToast]);

  useEffect(() => {
    if (!activePosDraftKey || posDraftReadyKey !== activePosDraftKey || restoredPosDraftKey.current !== activePosDraftKey) return;
    try {
      if (cart.length === 0) {
        window.sessionStorage.removeItem(activePosDraftKey);
        return;
      }
      window.sessionStorage.setItem(activePosDraftKey, JSON.stringify({
        items: cart.map((line) => ({
          productId: line.product.id, unitId: line.unitId, quantity: line.quantity,
          discount: line.discount, customPrice: line.customPrice,
          saveMissingPrice: line.saveMissingPrice,
        })),
        customerId: selectedCustomerId, invoiceDiscount, notes,
        search, selectedCategory, selectedUnitCode,
      }));
    } catch {
      // Keep POS usable if browser storage is unavailable or full.
    }
  }, [activePosDraftKey, posDraftReadyKey, cart, selectedCustomerId, invoiceDiscount, notes, search, selectedCategory, selectedUnitCode]);

  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 15000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    const onFsChange = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  const loadPosData = useCallback(async (): Promise<Product[]> => {
    setLoading(true);

    // Render the product catalogue as soon as its own request completes.
    // Customer, category, unit and M-Pesa setup must not block the POS grid.
    const productsPromise = apiFetch<{ data: Product[] }>('/products')
      .then((prodRes) => {
        setProducts(prodRes.data);
        return prodRes.data;
      })
      .catch((err: unknown) => {
        showToast((err as Error)?.message || 'Failed to load POS catalogue.', 'error');
        return [];
      })
      .finally(() => setLoading(false));

    // Load supporting POS data independently so a slow optional endpoint
    // cannot keep the catalogue hidden behind its loading state.
    void apiFetch<{ data: Customer[] }>('/customers')
      .then((res) => setCustomers(res.data))
      .catch(() => showToast('Customers could not be loaded.', 'error'));

    void apiFetch<{ data: Category[] }>('/categories')
      .then((res) => setCategoriesList(res.data))
      .catch(() => showToast('Categories could not be loaded.', 'error'));

    void apiFetch<{ data: UnitOfMeasure[] }>('/units')
      .then((res) => setUnitsList(res.data))
      .catch(() => showToast('Units of measure could not be loaded.', 'error'));

    void apiFetch<{ data: MpesaPosCapabilities }>('/mpesa/pos-capabilities')
      .then((res) => setMpesaCapabilities(res.data))
      .catch(() => {
        // M-Pesa capability discovery is optional and must never block POS.
      });

    return productsPromise;
  }, [apiFetch, showToast]);

  useEffect(() => {
    loadPosData();
  }, [loadPosData]);

  const currency = activeTenant?.currency || 'KES';
  const timezone = activeTenant?.timezone || 'Africa/Nairobi';
  const hasMultipleBranches = branches.length > 1;
  const activeBranch = branches.find((b) => b.id === activeBranchId) || branches[0];
  const resolvedBranchId = activeBranchId || activeBranch?.id || '';
  const currentShift = openShifts.find((s) => s.branchId === resolvedBranchId);
  const branchOpenRegister = openBranchRegisters[resolvedBranchId] || currentShift;
  const openByOtherUser = Boolean(
    branchOpenRegister && (!dbUser || branchOpenRegister.cashierUserId !== dbUser.id)
  );
  const otherRegisterHolder =
    branchOpenRegister?.cashierName || branchOpenRegister?.cashierEmail || 'another user';
  const shiftRequiredButClosed = Boolean(activeTenant?.enableShifts && !currentShift);
  const canManageRegister = hasPermission('shifts:manage');
  const canDiscount = hasPermission('pos:discount');
  const canCredit = hasPermission('customers:credit');
  const canManageCustomers = hasPermission('customers:manage');
  const canManageProducts = hasPermission('products:manage');

  const getBranchStock = useCallback(
    (product: Product) => {
      const bal = product.balances.find((b) => b.branchId === activeBranchId);
      return Number(bal?.quantity ?? 0);
    },
    [activeBranchId]
  );

  const categoryCounts = useMemo(() => {
    const counts = new Map<string, number>();
    products.forEach((p) => {
      const cName = p.category?.name;
      if (cName) counts.set(cName, (counts.get(cName) || 0) + 1);
    });
    return Array.from(counts.entries()).sort((a, b) => a[0].localeCompare(b[0]));
  }, [products]);

  const unitCounts = useMemo(() => {
    const counts = new Map<string, number>();
    products.forEach((p) => {
      const codes = new Set<string>();
      if (p.baseUnit?.code) codes.add(p.baseUnit.code);
      p.units.forEach((u) => {
        if (u.unit?.code) codes.add(u.unit.code);
      });
      codes.forEach((code) => {
        counts.set(code, (counts.get(code) || 0) + 1);
      });
    });
    return Array.from(counts.entries()).sort((a, b) => b[1] - a[1]);
  }, [products]);

  const inStockCount = useMemo(
    () => products.filter((p) => getBranchStock(p) > 0).length,
    [products, getBranchStock]
  );

  const filteredProducts = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = products.filter((p) => {
      if (pickerTab === 'category' && selectedCategory && p.category?.name !== selectedCategory) {
        return false;
      }
      if (
        pickerTab === 'unit' &&
        selectedUnitCode &&
        p.baseUnit?.code !== selectedUnitCode &&
        !p.units.some((u) => u.unit?.code === selectedUnitCode)
      ) {
        return false;
      }
      if (pickerTab === 'featured' && getBranchStock(p) <= 0) {
        return false;
      }
      if (!q) return true;
      const matchesBasic =
        p.name.toLowerCase().includes(q) ||
        p.sku.toLowerCase().includes(q) ||
        (p.barcode && p.barcode.toLowerCase().includes(q));
      const matchesUnitBarcode = p.units.some(
        (u) => u.barcode && u.barcode.toLowerCase().includes(q)
      );
      return matchesBasic || matchesUnitBarcode;
    });

    // Put in-stock items first so cashiers immediately see available hardware items
    return list.sort((a, b) => {
      const sa = getBranchStock(a) > 0 ? 1 : 0;
      const sb = getBranchStock(b) > 0 ? 1 : 0;
      if (sa !== sb) return sb - sa;
      return a.name.localeCompare(b.name);
    });
  }, [products, search, pickerTab, selectedCategory, selectedUnitCode, getBranchStock]);

  const displayedProducts = filteredProducts.slice(0, visibleLimit);

  const addProductToCart = (product: Product, preferredUnitId?: string) => {
    const stock = getBranchStock(product);
    if (!activeTenant?.allowNegativeStock && stock <= 0) {
      showToast(`"${product.name}" is out of stock.`, 'error');
      return;
    }

    const unitId =
      preferredUnitId ||
      product.units.find((u) => u.isDefaultSaleUnit)?.unitId ||
      product.baseUnitId;

    setCart((prev) => {
      const existingIdx = prev.findIndex(
        (l) => l.product.id === product.id && l.unitId === unitId
      );
      if (existingIdx >= 0) {
        const copy = [...prev];
        const nextQty = Number(copy[existingIdx].quantity || 0) + 1;
        copy[existingIdx] = { ...copy[existingIdx], quantity: String(nextQty) };
        return copy;
      }
      return [
        ...prev,
        {
          lineId: crypto.randomUUID(),
          product,
          unitId,
          quantity: '1',
          discount: '0.00',
          customPrice: '',
          saveMissingPrice: canManageProducts,
        },
      ];
    });
  };

  // Barcode Enter-key fast scan
  const handleSearchKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter' && search.trim()) {
      e.preventDefault();
      const q = search.trim().toLowerCase();
      for (const p of products) {
        if (p.sku.toLowerCase() === q || (p.barcode && p.barcode.toLowerCase() === q)) {
          addProductToCart(p);
          setSearch('');
          return;
        }
        const matchedUnit = p.units.find((u) => u.barcode && u.barcode.toLowerCase() === q);
        if (matchedUnit) {
          addProductToCart(p, matchedUnit.unitId);
          setSearch('');
          return;
        }
      }
      if (filteredProducts.length === 1) {
        addProductToCart(filteredProducts[0]);
        setSearch('');
      }
    }
  };

  const taxRate = Number(activeTenant?.taxRate || 0);
  const taxMode = activeTenant?.taxMode || 'inclusive';

  const cartSummary = useMemo(() => {
    let subtotal = 0;
    let lineDiscounts = 0;
    let taxTotal = 0;
    let linesNetTotal = 0;

    const computedLines = cart.map((line) => {
      const unitObj =
        line.product.units.find((u) => u.unitId === line.unitId) || line.product.units[0];
      const catalogPrice = Number(unitObj?.sellingPrice ?? line.product.sellingPrice ?? 0);
      const isMissingCatalogPrice = catalogPrice <= 0;
      const unitPrice = isMissingCatalogPrice
        ? Math.max(0, Number(line.customPrice || 0))
        : catalogPrice;
      const baseFactor = Number(unitObj?.baseFactor ?? 1);
      const qty = Math.max(0, Number(line.quantity || 0));
      const disc = Math.max(0, Number(line.discount || 0));
      const gross = qty * unitPrice;
      const net = Math.max(0, gross - disc);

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
      lineDiscounts += Math.min(gross, disc);
      taxTotal += lineTax;
      linesNetTotal += lineTotal;

      const baseRequired = qty * baseFactor;
      const availableBase = getBranchStock(line.product);
      const stockShortage = !activeTenant?.allowNegativeStock && baseRequired > availableBase;

      return {
        ...line,
        unitObj,
        unitCode: unitObj?.unit?.code || line.product.baseUnit?.code || 'PCS',
        catalogPrice,
        isMissingCatalogPrice,
        unitPrice,
        baseFactor,
        baseRequired,
        availableBase,
        stockShortage,
        lineTotal,
      };
    });

    const invDisc = Math.max(0, Number(invoiceDiscount || 0));
    const grandTotal = Math.max(0, linesNetTotal - invDisc);

    return {
      computedLines,
      subtotal,
      discountTotal: lineDiscounts + invDisc,
      taxTotal,
      grandTotal,
    };
  }, [cart, invoiceDiscount, taxRate, taxMode, activeTenant, getBranchStock]);

  const clearCart = () => {
    setCart([]);
    setInvoiceDiscount('0.00');
    setNotes('');
    setSelectedCustomerId('');
    setPayments([{ id: crypto.randomUUID(), method: 'cash', amount: '', providerReference: '' }]);
    setSelectedIncomingPayment(null);
    setStkSession(null);
  };

  const openCheckout = (mode: CheckoutMode) => {
    if (cart.length === 0) {
      showToast('Add at least one item to the cart first.', 'error');
      return;
    }
    const unpricedLine = cartSummary.computedLines.find((l) => l.unitPrice <= 0);
    if (unpricedLine) {
      showToast(`Enter a selling price for "${unpricedLine.product.name}" in the cart table.`, 'error');
      return;
    }
    const invalidWholeLine = cartSummary.computedLines.find(
      (l) => l.product.allowDecimalQuantity === false && !isWholeNumberQty(l.quantity)
    );
    if (invalidWholeLine) {
      showToast(`"${invalidWholeLine.product.name}" does not allow decimal quantities. Enter a whole number.`, 'error');
      return;
    }
    if (shiftRequiredButClosed) {
      showToast(
        openByOtherUser
          ? `Register is currently open by ${otherRegisterHolder}. Only ${otherRegisterHolder} can close it.`
          : 'Open a cash register before completing sales.',
        'error'
      );
      setShiftModal({ open: true, action: 'details' });
      return;
    }
    if (mode === 'credit' && !canCredit) {
      showToast('Your role does not have permission for credit sales.', 'error');
      return;
    }

    const totalStr = cartSummary.grandTotal.toFixed(2);
    if (mode === 'multiple') {
      setPayments([
        { id: crypto.randomUUID(), method: 'cash', amount: totalStr, providerReference: '' },
      ]);
    } else {
      setPayments([
        { id: crypto.randomUUID(), method: mode, amount: totalStr, providerReference: '' },
      ]);
    }
    setCheckoutModal({ open: true, mode });
  };

  const fetchStkStatus = useCallback(
    async (overrideCheckoutRequestId?: string) => {
      const targetId = overrideCheckoutRequestId || stkSession?.checkoutRequestId;
      if (!targetId) return null;

      setStkSession((prev) => (prev ? { ...prev, fetching: true } : prev));
      try {
        let queryResult: {
          data?: {
            status?: string;
            resultDescription?: string;
            mpesaReceiptNumber?: string | null;
            hasCallback?: boolean;
          };
        } | null = null;
        try {
          queryResult = await apiFetch('/mpesa/stk-query', {
            method: 'POST',
            body: JSON.stringify({ checkoutRequestId: targetId }),
          });
        } catch {
          // Fallback to reading stored intent status if Daraja query is still pending
        }

        const intentRes = await apiFetch<{
          data: {
            status: string;
            result_description?: string;
            mpesa_receipt_number?: string | null;
            has_callback?: boolean;
          };
        }>(`/mpesa/intents/${encodeURIComponent(targetId)}`);

        const rawStatus = intentRes.data.status || queryResult?.data?.status || 'pending';
        const receiptCode =
          intentRes.data.mpesa_receipt_number || queryResult?.data?.mpesaReceiptNumber || null;
        const hasCallback = Boolean(intentRes.data.has_callback ?? queryResult?.data?.hasCallback);
        const desc =
          intentRes.data.result_description ||
          queryResult?.data?.resultDescription ||
          'Waiting for customer to enter M-Pesa PIN...';

        const mappedStatus: MpesaStkSession['status'] =
          rawStatus === 'failed' || rawStatus === 'expired'
            ? 'failed'
            : rawStatus === 'succeeded'
              ? 'succeeded'
              : rawStatus === 'callback_received'
                ? 'callback_received'
                : 'pending';

        let newlyFetchedCode: string | null = null;
        setStkSession((prev) => {
          if (!prev || prev.checkoutRequestId !== targetId) return prev;
          if (!prev.mpesaReceiptNumber && receiptCode) {
            newlyFetchedCode = receiptCode;
          }
          return {
            ...prev,
            status: mappedStatus,
            mpesaReceiptNumber: receiptCode,
            hasCallback,
            fetching: false,
            statusMessage:
              mappedStatus === 'failed'
                ? desc || 'M-Pesa payment was not completed.'
                : receiptCode && mappedStatus === 'succeeded' && hasCallback
                  ? 'Payment confirmed by Safaricom. Click Complete Sale to issue the receipt.'
                  : receiptCode
                    ? `M-Pesa code ${receiptCode} received — verifying final confirmation...`
                    : desc,
          };
        });

        if (newlyFetchedCode) {
          showToast(`Fetched M-Pesa Code: ${newlyFetchedCode}`);
        }
        return { status: mappedStatus, receiptCode, hasCallback, desc };
      } catch (err) {
        setStkSession((prev) => (prev ? { ...prev, fetching: false } : prev));
        return null;
      }
    },
    [apiFetch, showToast, stkSession?.checkoutRequestId]
  );

  useEffect(() => {
    if (!checkoutModal.open || !stkSession) return;
    const isWaiting =
      stkSession.status === 'pending' ||
      stkSession.status === 'callback_received' ||
      (stkSession.status === 'succeeded' && !stkSession.hasCallback);
    const checkoutRequestId = stkSession.checkoutRequestId;
    if (!isWaiting || !checkoutRequestId || submitting) return;

    // Give Safaricom time to deliver the STK prompt before the first status query.
    // Back off progressively to avoid repeatedly querying while the customer responds.
    const pollDelays = [10_000, 15_000, 20_000];
    let timeout: number | undefined;
    let cancelled = false;

    const scheduleNextPoll = (attempt: number) => {
      const delay = pollDelays[Math.min(attempt, pollDelays.length - 1)];
      timeout = window.setTimeout(async () => {
        if (cancelled) return;
        await fetchStkStatus(checkoutRequestId);
        if (!cancelled) scheduleNextPoll(attempt + 1);
      }, delay);
    };

    scheduleNextPoll(0);
    return () => {
      cancelled = true;
      if (timeout !== undefined) window.clearTimeout(timeout);
    };
  }, [
    checkoutModal.open,
    stkSession?.status,
    stkSession?.checkoutRequestId,
    stkSession?.hasCallback,
    submitting,
    fetchStkStatus,
  ]);

  const buildCheckoutPayload = () => {
    if (cart.length === 0) return null;
    if (!resolvedBranchId) {
      throw new Error('No store location selected.');
    }
    const invalidWholeLine = cartSummary.computedLines.find(
      (l) => l.product.allowDecimalQuantity === false && !isWholeNumberQty(l.quantity)
    );
    if (invalidWholeLine) {
      throw new Error(
        `"${invalidWholeLine.product.name}" does not allow decimal quantities. Enter a whole number.`
      );
    }
    const activePayments = payments
      .filter((p) => Number(p.amount) > 0)
      .map((p) => ({
        method: p.method,
        amount: Number(p.amount).toFixed(2),
        providerReference: p.providerReference.trim() || undefined,
      }));
    if (activePayments.length === 0) {
      throw new Error('Enter payment amount before completing sale.');
    }

    return {
      activePayments,
      checkoutPayload: {
        branchId: resolvedBranchId,
        customerId: selectedCustomerId || null,
        invoiceDiscount: canDiscount ? Number(invoiceDiscount || 0).toFixed(2) : '0.00',
        notes: notes.trim() || null,
        items: cartSummary.computedLines.map((l) => ({
          productId: l.product.id,
          unitId: l.unitId,
          quantity:
            l.product.allowDecimalQuantity === false
              ? String(Math.round(Number(l.quantity || 0)))
              : Number(l.quantity || 0).toFixed(2),
          unitPrice: l.isMissingCatalogPrice ? l.unitPrice.toFixed(2) : undefined,
          savePriceToCatalogue: Boolean(l.isMissingCatalogPrice && l.saveMissingPrice),
          discount: canDiscount ? Number(l.discount || 0).toFixed(2) : '0.00',
        })),
        payments: activePayments,
      },
    };
  };

  const handleSendStkPrompt = async () => {
    try {
      const built = buildCheckoutPayload();
      if (!built) return;
      const { activePayments, checkoutPayload } = built;
      const mpesaPayments = activePayments.filter((p) => p.method === 'mpesa');
      if (mpesaPayments.length !== 1) {
        throw new Error('Keep exactly one M-Pesa payment line before sending an STK prompt.');
      }
      if (mpesaCapabilities && !mpesaCapabilities.stkPushConfigured) {
        throw new Error(
          mpesaCapabilities.paybillC2bActive
            ? 'STK Push is not configured. Select a confirmed Paybill receipt instead.'
            : mpesaCapabilities.stkMissingReason ||
                'This business has not configured its own Daraja credentials. Configure M-Pesa in Settings → M-Pesa Paybill / Till Integration.'
        );
      }
      const phoneNumber = payments
        .find((payment) => payment.method === 'mpesa' && Number(payment.amount) > 0)
        ?.providerReference.trim();
      const mpesaAmount = Number(mpesaPayments[0].amount);
      if (!phoneNumber) {
        throw new Error('Enter the customer Safaricom phone number first (e.g. 0712345678).');
      }
      if (!Number.isSafeInteger(mpesaAmount) || mpesaAmount < 1) {
        throw new Error('M-Pesa STK Push requires a whole KSh amount of at least 1.');
      }

      setStkSession({
        checkoutRequestId: '',
        accountReference: '',
        phoneNumber,
        amount: mpesaAmount,
        status: 'prompting',
        mpesaReceiptNumber: null,
        statusMessage: 'Sending M-Pesa prompt to customer phone...',
        hasCallback: false,
        fetching: true,
      });

      const stk = await apiFetch<{
        checkoutRequestId: string;
        accountReference?: string;
        customerMessage?: string;
      }>('/mpesa/stk-push', {
        method: 'POST',
        body: JSON.stringify({
          branchId: resolvedBranchId,
          phoneNumber,
          amount: mpesaAmount,
          checkout: checkoutPayload,
        }),
      });

      setStkSession({
        checkoutRequestId: stk.checkoutRequestId,
        accountReference: stk.accountReference || '',
        phoneNumber,
        amount: mpesaAmount,
        status: 'pending',
        mpesaReceiptNumber: null,
        statusMessage:
          stk.customerMessage ||
          'Prompt sent! Ask customer to enter their M-Pesa PIN. Fetching M-Pesa code automatically...',
        hasCallback: false,
        fetching: false,
      });
      showToast(stk.customerMessage || 'STK Push sent. Ask customer to enter their M-Pesa PIN.');
    } catch (err: unknown) {
      setStkSession(null);
      showToast((err as Error)?.message || 'Failed to send M-Pesa STK prompt.', 'error');
    }
  };

  const handleConfirmSale = async () => {
    if (cart.length === 0) return;
    setSubmitting(true);
    try {
      const built = buildCheckoutPayload();
      if (!built) return;
      const { activePayments, checkoutPayload } = built;

      const mpesaPayments = activePayments.filter((payment) => payment.method === 'mpesa');
      if (mpesaPayments.length > 1) {
        throw new Error('Use only one M-Pesa payment line per checkout.');
      }
      const mpesaPayment = mpesaPayments[0];
      let res: { data: Sale };
      if (mpesaPayment && selectedIncomingPayment) {
        if (mpesaPayment.providerReference?.trim()) {
          throw new Error('Remove the manually entered M-Pesa reference and select the Paybill receipt again.');
        }
        const allocation = await apiFetch<{ data: Sale }>('/mpesa/complete-paybill-sale', {
          method: 'POST',
          body: JSON.stringify({
            incomingTransactionId: selectedIncomingPayment.id,
            allocationKey: idempotencyKey,
            checkout: checkoutPayload,
          }),
        });
        res = allocation;
      } else if (mpesaPayment) {
        if (mpesaCapabilities && !mpesaCapabilities.stkPushConfigured) {
          throw new Error(
            mpesaCapabilities.paybillC2bActive
              ? 'STK Push is not configured. Select a confirmed Paybill receipt instead.'
              : mpesaCapabilities.stkMissingReason ||
                  'This business has not configured its own Daraja credentials. Configure M-Pesa in Settings → M-Pesa Paybill / Till Integration.'
          );
        }
        const phoneNumber = payments.find((payment) => payment.method === 'mpesa' && Number(payment.amount) > 0)?.providerReference.trim();
        const mpesaAmount = Number(mpesaPayment.amount);
        if (!phoneNumber) throw new Error('Enter the Safaricom phone number for STK Push, or select a confirmed Paybill receipt.');
        if (!Number.isSafeInteger(mpesaAmount) || mpesaAmount < 1) {
          throw new Error('M-Pesa STK Push requires a whole KSh amount. Adjust the M-Pesa payment amount.');
        }

        let activeCheckoutRequestId =
          stkSession && stkSession.status !== 'failed' && stkSession.checkoutRequestId
            ? stkSession.checkoutRequestId
            : '';

        if (!activeCheckoutRequestId) {
          const stk = await apiFetch<{
            checkoutRequestId: string;
            accountReference?: string;
            customerMessage?: string;
          }>('/mpesa/stk-push', {
            method: 'POST',
            body: JSON.stringify({
              branchId: resolvedBranchId,
              phoneNumber,
              amount: mpesaAmount,
              checkout: checkoutPayload,
            }),
          });
          activeCheckoutRequestId = stk.checkoutRequestId;
          setStkSession({
            checkoutRequestId: activeCheckoutRequestId,
            accountReference: stk.accountReference || '',
            phoneNumber,
            amount: mpesaAmount,
            status: 'pending',
            mpesaReceiptNumber: null,
            statusMessage: stk.customerMessage || 'STK Push sent. Waiting for customer M-Pesa PIN...',
            hasCallback: false,
            fetching: false,
          });
          showToast(stk.customerMessage || 'STK Push sent. Ask the customer to enter their M-Pesa PIN.');
        }

        let finalized: { data: Sale } | null = null;
        if (stkSession?.status === 'succeeded' && stkSession.hasCallback && stkSession.mpesaReceiptNumber) {
          finalized = await apiFetch<{ data: Sale }>('/mpesa/complete-sale', {
            method: 'POST',
            body: JSON.stringify({
              checkoutRequestId: activeCheckoutRequestId,
              notes: notes.trim() || null,
            }),
          });
        } else {
          const wait = (ms: number) => new Promise((resolve) => window.setTimeout(resolve, ms));
          for (let attempt = 0; attempt < 45; attempt += 1) {
            if (attempt > 0) await wait(3500);
            const polled = await fetchStkStatus(activeCheckoutRequestId);
            if (polled?.status === 'failed') {
              throw new Error(polled.desc || 'M-Pesa payment was not completed.');
            }
            if (polled?.status === 'succeeded' && polled.hasCallback) {
              try {
                finalized = await apiFetch<{ data: Sale }>('/mpesa/complete-sale', {
                  method: 'POST',
                  body: JSON.stringify({
                    checkoutRequestId: activeCheckoutRequestId,
                    notes: notes.trim() || null,
                  }),
                });
                break;
              } catch (error) {
                const message = (error as Error)?.message || '';
                if (!message.toLowerCase().includes('callback')) throw error;
              }
            }
          }
        }
        if (!finalized) {
          throw new Error('Payment is not yet fully confirmed. Click "Fetch M-Pesa Code" to check again; do not take another payment.');
        }
        res = finalized;
      } else {
        res = await apiFetch<{ data: Sale }>('/sales', {
          method: 'POST',
          headers: { 'Idempotency-Key': idempotencyKey },
          body: JSON.stringify(checkoutPayload),
        });
      }

      setCheckoutModal({ open: false, mode: 'cash' });
      setCompletedSale(res.data);
      clearCart();
      setIdempotencyKey(crypto.randomUUID());
      showToast(`Sale ${res.data.receiptNumber} completed.`);
      await Promise.all([loadPosData(), refreshSession()]);
    } catch (err: unknown) {
      showToast((err as Error)?.message || 'Checkout failed.', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const handleSaveCart = (kind: 'draft' | 'suspended') => {
    if (cart.length === 0) {
      if (savedCarts.length > 0) {
        setSavedCartsOpen(true);
      } else {
        showToast('Cart is empty. Add items to save or suspend.', 'error');
      }
      return;
    }
    const selectedCustomer = customers.find((c) => c.id === selectedCustomerId);
    const label =
      selectedCustomer?.name ||
      notes.trim() ||
      `${cart[0].product.name}${cart.length > 1 ? ` + ${cart.length - 1} more` : ''}`;

    const entry: SavedPosCart = {
      id: crypto.randomUUID(),
      kind,
      label,
      savedAt: new Date().toISOString(),
      customerId: selectedCustomerId,
      invoiceDiscount,
      notes,
      items: cart.map((l) => ({
        productId: l.product.id,
        productName: l.product.name,
        sku: l.product.sku,
        unitId: l.unitId,
        quantity: l.quantity,
        discount: l.discount,
        customPrice: l.customPrice,
        saveMissingPrice: l.saveMissingPrice,
      })),
      totalPreview: cartSummary.grandTotal,
    };

    setSavedCarts((prev) => [entry, ...prev]);
    clearCart();
    showToast(kind === 'suspended' ? 'Sale suspended to hold list.' : 'Sale saved as draft.');
  };

  const handleResumeCart = (saved: SavedPosCart) => {
    const productById = new Map(products.map((p) => [p.id, p]));
    const restored: PosCartLine[] = [];
    for (const item of saved.items) {
      const prod = productById.get(item.productId);
      if (prod) {
        restored.push({
          lineId: crypto.randomUUID(),
          product: prod,
          unitId: item.unitId,
          quantity: item.quantity,
          discount: item.discount,
          customPrice: item.customPrice || '',
          saveMissingPrice: item.saveMissingPrice ?? canManageProducts,
        });
      }
    }
    if (restored.length === 0) {
      showToast('Products in saved cart could not be matched.', 'error');
      return;
    }
    setCart(restored);
    setSelectedCustomerId(saved.customerId || '');
    setInvoiceDiscount(saved.invoiceDiscount || '0.00');
    setNotes(saved.notes || '');
    setSavedCarts((prev) => prev.filter((c) => c.id !== saved.id));
    setSavedCartsOpen(false);
    showToast(`Resumed "${saved.label}".`);
  };

  const handleSavePosQuotation = async (status: 'draft' | 'active') => {
    if (cart.length === 0 || !activeBranchId) return;
    const invalidWholeLine = cartSummary.computedLines.find(
      (l) => l.product.allowDecimalQuantity === false && !isWholeNumberQty(l.quantity)
    );
    if (invalidWholeLine) {
      showToast(`"${invalidWholeLine.product.name}" does not allow decimal quantities. Enter a whole number.`, 'error');
      return;
    }
    if (status === 'active') {
      const unpriced = cartSummary.computedLines.find((l) => l.unitPrice <= 0);
      if (unpriced) {
        showToast(
          `Enter a unit price for "${unpriced.product.name}" or save as a Draft Quote.`,
          'error'
        );
        return;
      }
    }

    setSavingPosQuote(status);
    try {
      const res = await apiFetch<{ data: { quoteNumber: string } }>('/quotations', {
        method: 'POST',
        body: JSON.stringify({
          branchId: activeBranchId,
          customerId: selectedCustomerId || null,
          status,
          invoiceDiscount: canDiscount ? Number(invoiceDiscount || 0).toFixed(2) : '0.00',
          notes: notes.trim() || null,
          items: cartSummary.computedLines.map((l) => ({
            productId: l.product.id,
            unitId: l.unitId,
            quantity:
              l.product.allowDecimalQuantity === false
                ? String(Math.round(Number(l.quantity || 0)))
                : Number(l.quantity || 0).toFixed(2),
            unitPrice: l.unitPrice.toFixed(2),
            discount: canDiscount ? Number(l.discount || 0).toFixed(2) : '0.00',
          })),
        }),
      });
      setSavedPosQuoteNumber(res.data.quoteNumber);
      showToast(
        status === 'draft'
          ? `Draft quotation ${res.data.quoteNumber} saved (no stock reduced).`
          : `Quotation ${res.data.quoteNumber} saved (no stock reduced).`
      );
    } catch (err: unknown) {
      showToast((err as Error)?.message || 'Failed to save quotation.', 'error');
    } finally {
      setSavingPosQuote(null);
    }
  };

  const openRecentSalesModal = async (filter: 'all' | 'mpesa') => {
    setRecentModal({ open: true, filter });
    setLoadingRecent(true);
    try {
      const query = activeBranchId ? `?branchId=${encodeURIComponent(activeBranchId)}` : '';
      const res = await apiFetch<{ data: Sale[] }>(`/sales${query}`);
      setRecentSales(res.data);
    } catch (err: unknown) {
      showToast((err as Error)?.message || 'Failed to load recent transactions.', 'error');
    } finally {
      setLoadingRecent(false);
    }
  };

  const toggleFullscreen = async () => {
    try {
      if (!document.fullscreenElement) {
        await document.documentElement.requestFullscreen();
      } else {
        await document.exitFullscreen();
      }
    } catch {
      // Ignore fullscreen denial in restricted iframes
    }
  };

  const selectedCustomer = customers.find((c) => c.id === selectedCustomerId);

  return (
    <div
      className={
        hasActivePanel
          ? 'min-h-screen flex flex-col bg-slate-100 text-slate-900'
          : 'h-screen flex flex-col bg-slate-100 text-slate-900 overflow-hidden select-none'
      }
    >
      {/* POS Top Bar */}
      <header className="h-14 bg-white border-b border-slate-200 px-3 lg:px-4 flex items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-3 min-w-0">
          {hasMultipleBranches ? (
            <div className="flex items-center gap-2">
              <span className="text-xs font-semibold text-slate-700 whitespace-nowrap">
                Location:
              </span>
              <select
                value={activeBranchId}
                onChange={(e) => setActiveBranchId(e.target.value)}
                className="bg-white border border-slate-300 rounded-md px-2.5 py-1.5 text-xs font-medium text-slate-900"
              >
                {branches.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name} ({b.code})
                  </option>
                ))}
              </select>
            </div>
          ) : (
            <div className="text-sm font-display font-bold text-slate-900 whitespace-nowrap truncate">
              {activeTenant?.name || 'Bentos Hardware'}
            </div>
          )}

          <div className="hidden sm:inline-flex items-center gap-2 bg-indigo-600 text-white font-mono tabular-nums text-xs font-medium px-3 py-1.5 rounded-md whitespace-nowrap">
            {formatPosClock(now)}
          </div>

          {shiftRequiredButClosed && (
            <button
              type="button"
              onClick={() => setShiftModal({ open: true, action: 'details' })}
              className="px-2.5 py-1 text-xs font-semibold bg-amber-100 text-amber-900 border border-amber-300 rounded-md hover:bg-amber-200 whitespace-nowrap"
            >
              {openByOtherUser
                ? `Register Locked · ${otherRegisterHolder}`
                : 'Register Closed · Open Register'}
            </button>
          )}
        </div>

        {/* Top-Right Utility Toolbar */}
        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={() => onNavigate('dashboard')}
            title="Back to Dashboard"
            aria-label="Back to Dashboard"
            className="w-9 h-9 rounded-md border border-slate-200 bg-white hover:bg-slate-50 text-sky-700 flex items-center justify-center transition-colors"
          >
            <ChevronLeft className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => onNavigate('returns')}
            title="Returns & Refunds"
            aria-label="Returns & Refunds"
            className="w-9 h-9 rounded-md border border-slate-200 bg-white hover:bg-slate-50 text-rose-600 flex items-center justify-center transition-colors"
          >
            <Undo2 className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => setSavedCartsOpen(true)}
            title="Suspended & Draft Sales"
            aria-label="Suspended & Draft Sales"
            className="relative w-9 h-9 rounded-md border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 flex items-center justify-center transition-colors"
          >
            <Pause className="w-4 h-4" />
            {savedCarts.length > 0 && (
              <span className="absolute -top-1 -right-1 min-w-[16px] h-4 px-1 rounded-full bg-amber-600 text-white text-[10px] font-mono font-bold flex items-center justify-center">
                {savedCarts.length}
              </span>
            )}
          </button>
          <button
            type="button"
            onClick={() => setShiftModal({ open: true, action: 'details' })}
            title="Cash Register Drawer Details"
            aria-label="Cash Register Drawer Details"
            className="w-9 h-9 rounded-md border border-slate-200 bg-white hover:bg-slate-50 text-emerald-700 flex items-center justify-center transition-colors"
          >
            <Briefcase className="w-4 h-4" />
          </button>
          {currentShift && canManageRegister && (
            <button
              type="button"
              onClick={() => setShiftModal({ open: true, action: 'close' })}
              title="Close Cash Register"
              aria-label="Close Cash Register"
              className="w-9 h-9 rounded-md border border-slate-200 bg-white hover:bg-red-50 text-red-600 flex items-center justify-center transition-colors"
            >
              <XSquare className="w-4 h-4" />
            </button>
          )}
          <button
            type="button"
            onClick={() => setCalcOpen(true)}
            title="Quick Calculator"
            aria-label="Quick Calculator"
            className="w-9 h-9 rounded-md border border-slate-200 bg-white hover:bg-slate-50 text-emerald-700 flex items-center justify-center transition-colors"
          >
            <Calculator className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={toggleFullscreen}
            title="Toggle Fullscreen"
            aria-label="Toggle Fullscreen"
            className="w-9 h-9 rounded-md border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 flex items-center justify-center transition-colors"
          >
            {isFullscreen ? <Minimize2 className="w-4 h-4" /> : <Maximize2 className="w-4 h-4" />}
          </button>
        </div>
      </header>

      {/* Inline Workspace Panel Host (Checkout, Receipt, Recent Sales, Register, Calculator, etc.) */}
      <div
        ref={setHostEl}
        className={hasActivePanel ? 'flex-1 overflow-y-auto p-4 lg:p-6 max-w-6xl w-full mx-auto' : 'hidden'}
      />

      {/* Main Split Terminal */}
      <div
        className={
          hasActivePanel
            ? 'hidden'
            : 'flex-1 min-h-0 grid grid-cols-1 lg:grid-cols-12 gap-3 p-3 overflow-hidden'
        }
      >
        {/* LEFT: Customer, Search/Barcode, Cart Table & Totals */}
        <section className="lg:col-span-7 bg-white border border-slate-200 rounded-xl flex flex-col min-h-0 overflow-hidden">
          {/* Customer & Barcode Search Toolbar */}
          <div className="p-3 border-b border-slate-200 grid grid-cols-1 sm:grid-cols-12 gap-2.5 shrink-0">
            <div className="sm:col-span-5 flex items-center border border-slate-300 rounded-md overflow-hidden bg-white">
              <span className="px-2.5 text-slate-500 border-r border-slate-200 h-9 flex items-center">
                <User className="w-4 h-4" />
              </span>
              <select
                value={selectedCustomerId}
                onChange={(e) => setSelectedCustomerId(e.target.value)}
                aria-label="Customer"
                className="flex-1 min-w-0 h-9 px-2.5 text-xs text-slate-900 bg-white focus:outline-none"
              >
                <option value="">Walk-In Customer</option>
                {customers.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                    {c.allowCredit ? ` (Limit: ${formatMoney(c.creditLimit, currency)})` : ''}
                  </option>
                ))}
              </select>
              {canManageCustomers && (
                <button
                  type="button"
                  onClick={() => setQuickCustomerOpen(true)}
                  title="Add New Customer"
                  aria-label="Add New Customer"
                  className="h-9 px-2.5 border-l border-slate-200 text-emerald-700 hover:bg-emerald-50 flex items-center justify-center"
                >
                  <Plus className="w-4 h-4" />
                </button>
              )}
            </div>

            <div className="sm:col-span-7 flex items-center border border-slate-300 rounded-md overflow-hidden bg-white">
              <span className="px-2.5 text-slate-500 border-r border-slate-200 h-9 flex items-center">
                <Search className="w-4 h-4" />
              </span>
              <input
                ref={searchInputRef}
                type="text"
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value);
                  setVisibleLimit(80);
                }}
                onKeyDown={handleSearchKeyDown}
                placeholder="Enter Product name / SKU / Scan bar code"
                className="flex-1 min-w-0 h-9 px-3 text-xs text-slate-900 bg-white focus:outline-none"
              />
              {search && (
                <button
                  type="button"
                  onClick={() => setSearch('')}
                  className="px-2 text-slate-400 hover:text-slate-600"
                  aria-label="Clear search"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
              {canManageProducts && (
                <button
                  type="button"
                  onClick={() => setQuickProductOpen(true)}
                  title="Quick Add Product"
                  aria-label="Quick Add Product"
                  className="h-9 px-2.5 border-l border-slate-200 text-emerald-700 hover:bg-emerald-50 flex items-center justify-center"
                >
                  <Plus className="w-4 h-4" />
                </button>
              )}
            </div>
          </div>

          {/* Selected Customer Status Line */}
          {selectedCustomer && (
            <div className="px-4 py-1.5 bg-slate-50 border-b border-slate-200 flex items-center justify-between text-[11px] text-slate-600 shrink-0">
              <span>
                Customer: <strong className="text-slate-900">{selectedCustomer.name}</strong>
                {selectedCustomer.phone ? ` · ${selectedCustomer.phone}` : ''}
              </span>
              <span className="font-mono tabular-nums">
                Bal: {formatMoney(selectedCustomer.outstandingBalance, currency)} ·{' '}
                {selectedCustomer.allowCredit
                  ? `Credit Limit: ${formatMoney(selectedCustomer.creditLimit, currency)}`
                  : 'Cash Only'}
              </span>
            </div>
          )}

          {/* Cart Items Area */}
          <div className="flex-1 min-h-0 overflow-y-auto select-text">
            {cartSummary.computedLines.length === 0 ? (
              <div className="h-full flex flex-col items-center justify-center p-8 text-center">
                <div className="w-16 h-16 rounded-full bg-slate-100 flex items-center justify-center text-slate-400 mb-3">
                  <ShoppingCart className="w-7 h-7" />
                </div>
                <div className="text-sm font-medium text-slate-700">Your cart is empty</div>
                <div className="text-xs text-slate-400 mt-1">
                  Scan a barcode, tap a product tile, or type to search.
                </div>
              </div>
            ) : (
              <table className="w-full text-left text-xs border-collapse">
                <thead className="bg-slate-50 border-b border-slate-200 text-slate-500 sticky top-0 z-10">
                  <tr>
                    <th className="py-2.5 px-3 font-medium">Product</th>
                    <th className="py-2.5 px-2 font-medium w-28">Unit</th>
                    <th className="py-2.5 px-2 font-medium text-center w-28">Quantity</th>
                    <th className="py-2.5 px-2 font-medium text-right w-28">Price</th>
                    <th className="py-2.5 px-2 font-medium text-right w-16">Disc</th>
                    <th className="py-2.5 px-3 font-medium text-right w-24">Subtotal</th>
                    <th className="py-2.5 px-2 w-8" />
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {cartSummary.computedLines.map((line) => (
                    <tr key={line.lineId} className="hover:bg-slate-50/70">
                      <td className="py-2.5 px-3">
                        <div className="font-semibold text-slate-900 leading-snug">
                          {line.product.name}
                        </div>
                        <div className="text-[11px] font-mono text-slate-500 mt-0.5">
                          {line.product.sku}
                          {line.baseFactor !== 1 && (
                            <span className="text-teal-700 ml-1.5">
                              = {formatProductQty(line.baseRequired, line.product.allowDecimalQuantity !== false)} {line.product.baseUnit?.code || 'PCS'}
                            </span>
                          )}
                          {line.stockShortage && (
                            <span className="text-red-600 font-semibold ml-1.5">
                              (Stock: {formatProductQty(line.availableBase, line.product.allowDecimalQuantity !== false)} {line.product.baseUnit?.code})
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="py-2.5 px-2">
                        <select
                          value={line.unitId}
                          onChange={(e) =>
                            setCart((prev) =>
                              prev.map((c) =>
                                c.lineId === line.lineId
                                  ? { ...c, unitId: e.target.value, customPrice: '' }
                                  : c
                              )
                            )
                          }
                          className="w-full bg-white border border-slate-300 rounded px-1.5 py-1.5 text-xs text-slate-900"
                        >
                          {line.product.units.map((u) => {
                            const factor = Number(u.baseFactor);
                            const baseCode = line.product.baseUnit?.code || '';
                            const label =
                              factor !== 1 && baseCode
                                ? `${u.unit?.code || 'PCS'} (×${formatQty(factor, 2)} ${baseCode})`
                                : u.unit?.code || 'PCS';
                            return (
                              <option key={u.unitId} value={u.unitId}>
                                {label}
                              </option>
                            );
                          })}
                        </select>
                      </td>
                      <td className="py-2.5 px-2">
                        <div className="flex items-center border border-slate-300 rounded overflow-hidden bg-white">
                          <button
                            type="button"
                            onClick={() =>
                              setCart((prev) =>
                                prev
                                  .map((c) =>
                                    c.lineId === line.lineId
                                      ? {
                                          ...c,
                                          quantity: String(
                                            Math.max(0, Number(c.quantity || 1) - 1)
                                          ),
                                        }
                                      : c
                                  )
                                  .filter((c) => Number(c.quantity) > 0)
                              )
                            }
                            className="px-1.5 py-1.5 text-slate-600 hover:bg-slate-100"
                            aria-label="Decrease quantity"
                          >
                            <Minus className="w-3 h-3" />
                          </button>
                          <input
                            type="number"
                            step={line.product.allowDecimalQuantity === false ? '1' : '0.01'}
                            min={line.product.allowDecimalQuantity === false ? '1' : '0.01'}
                            value={line.quantity}
                            onChange={(e) =>
                              setCart((prev) =>
                                prev.map((c) =>
                                  c.lineId === line.lineId ? { ...c, quantity: e.target.value } : c
                                )
                              )
                            }
                            className="w-full min-w-[38px] py-1 text-center font-mono tabular-nums text-xs focus:outline-none"
                            aria-label="Quantity"
                          />
                          <button
                            type="button"
                            onClick={() =>
                              setCart((prev) =>
                                prev.map((c) =>
                                  c.lineId === line.lineId
                                    ? { ...c, quantity: String(Number(c.quantity || 0) + 1) }
                                    : c
                                )
                              )
                            }
                            className="px-1.5 py-1.5 text-slate-600 hover:bg-slate-100"
                            aria-label="Increase quantity"
                          >
                            <Plus className="w-3 h-3" />
                          </button>
                        </div>
                      </td>
                      <td className="py-2.5 px-2 align-top">
                        {line.isMissingCatalogPrice ? (
                          <div className="space-y-1">
                            <input
                              type="number"
                              step="0.01"
                              min="0.01"
                              value={line.customPrice ?? ''}
                              onChange={(e) =>
                                setCart((prev) =>
                                  prev.map((c) =>
                                    c.lineId === line.lineId
                                      ? { ...c, customPrice: e.target.value }
                                      : c
                                  )
                                )
                              }
                              placeholder="Enter price"
                              aria-label={`Price for ${line.product.name}`}
                              className={`w-full rounded px-2 py-1.5 text-xs font-mono tabular-nums text-right border focus:outline-none focus:ring-2 ${
                                line.unitPrice <= 0
                                  ? 'border-amber-400 bg-amber-50/70 text-slate-900 placeholder:text-amber-700 focus:ring-amber-500'
                                  : 'border-teal-500 bg-white text-slate-900 focus:ring-teal-600'
                              }`}
                            />
                            {canManageProducts && (
                              <label className="flex items-center justify-end gap-1 text-[10px] text-slate-600 cursor-pointer">
                                <input
                                  type="checkbox"
                                  checked={Boolean(line.saveMissingPrice)}
                                  onChange={(e) =>
                                    setCart((prev) =>
                                      prev.map((c) =>
                                        c.lineId === line.lineId
                                          ? { ...c, saveMissingPrice: e.target.checked }
                                          : c
                                      )
                                    )
                                  }
                                  className="rounded border-slate-300 text-teal-700 w-3 h-3"
                                />
                                <span>Save price</span>
                              </label>
                            )}
                          </div>
                        ) : (
                          <div className="py-1.5 text-right font-mono tabular-nums text-slate-700">
                            {formatMoney(line.unitPrice, currency)}
                          </div>
                        )}
                      </td>
                      <td className="py-2.5 px-2">
                        <input
                          type="number"
                          step="0.01"
                          min="0"
                          disabled={!canDiscount}
                          value={line.discount}
                          onChange={(e) =>
                            setCart((prev) =>
                              prev.map((c) =>
                                c.lineId === line.lineId ? { ...c, discount: e.target.value } : c
                              )
                            )
                          }
                          className="w-full bg-white border border-slate-300 rounded px-1.5 py-1.5 text-xs font-mono tabular-nums text-right disabled:bg-slate-100"
                          aria-label="Discount"
                        />
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums font-semibold text-slate-900">
                        {formatMoney(line.lineTotal, currency)}
                      </td>
                      <td className="py-2.5 px-2 text-right">
                        <button
                          type="button"
                          onClick={() =>
                            setCart((prev) => prev.filter((c) => c.lineId !== line.lineId))
                          }
                          className="text-slate-400 hover:text-red-600 p-1"
                          aria-label="Remove item"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>

          {/* Pinned Totals Summary Strip */}
          <div className="border-t border-slate-200 bg-slate-50 px-4 py-2.5 flex flex-wrap items-center justify-between gap-3 text-xs shrink-0">
            <div className="flex flex-wrap items-center gap-4 text-slate-600">
              <span>
                Items: <strong className="font-mono tabular-nums text-slate-900">{cart.length}</strong>
              </span>
              <span>
                Subtotal:{' '}
                <strong className="font-mono tabular-nums text-slate-900">
                  {formatMoney(cartSummary.subtotal, currency)}
                </strong>
              </span>
              {canDiscount && (
                <label className="inline-flex items-center gap-1.5">
                  <span>Discount:</span>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    value={invoiceDiscount}
                    onChange={(e) => setInvoiceDiscount(e.target.value)}
                    className="w-20 bg-white border border-slate-300 rounded px-2 py-0.5 text-right font-mono tabular-nums text-xs"
                  />
                </label>
              )}
              <span>
                Tax ({activeTenant?.taxRate}%):{' '}
                <strong className="font-mono tabular-nums text-slate-900">
                  {formatMoney(cartSummary.taxTotal, currency)}
                </strong>
              </span>
            </div>

            <div className="flex items-center gap-2">
              <span className="text-slate-500 font-medium">Total Payable</span>
              <span className="text-lg font-mono tabular-nums font-bold text-slate-900">
                {formatMoney(cartSummary.grandTotal, currency)}
              </span>
            </div>
          </div>
        </section>

        {/* RIGHT: Category / Unit / In-Stock Tabs & Dense Product Tile Grid */}
        <section className="lg:col-span-5 bg-white border border-slate-200 rounded-xl flex flex-col min-h-0 overflow-hidden">
          {/* Segmented Top Filter Tabs */}
          <div className="p-3 border-b border-slate-200 shrink-0 space-y-2.5">
            <div className="grid grid-cols-3 gap-2">
              <button
                type="button"
                onClick={() => {
                  setPickerTab('category');
                  setVisibleLimit(80);
                }}
                className={`flex items-center justify-between px-3 py-2 rounded-full border text-xs font-medium transition-colors whitespace-nowrap ${
                  pickerTab === 'category'
                    ? 'border-indigo-500 bg-indigo-50/60 text-slate-900'
                    : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                }`}
              >
                <span className="inline-flex items-center gap-1.5 truncate">
                  <Grid2x2 className="w-3.5 h-3.5 text-indigo-600 shrink-0" />
                  Category
                </span>
                <span className="font-mono tabular-nums text-[11px] font-semibold text-indigo-700 ml-1">
                  {categoryCounts.length}
                </span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setPickerTab('unit');
                  setVisibleLimit(80);
                }}
                className={`flex items-center justify-between px-3 py-2 rounded-full border text-xs font-medium transition-colors whitespace-nowrap ${
                  pickerTab === 'unit'
                    ? 'border-purple-500 bg-purple-50/60 text-slate-900'
                    : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                }`}
              >
                <span className="inline-flex items-center gap-1.5 truncate">
                  <Tag className="w-3.5 h-3.5 text-purple-600 shrink-0" />
                  Units
                </span>
                <span className="font-mono tabular-nums text-[11px] font-semibold text-purple-700 ml-1">
                  {unitCounts.length}
                </span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setPickerTab('featured');
                  setVisibleLimit(80);
                }}
                className={`flex items-center justify-between px-3 py-2 rounded-full border text-xs font-medium transition-colors whitespace-nowrap ${
                  pickerTab === 'featured'
                    ? 'border-amber-500 bg-amber-50/70 text-slate-900'
                    : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                }`}
              >
                <span className="inline-flex items-center gap-1.5 truncate">
                  <Star className="w-3.5 h-3.5 text-amber-500 shrink-0" />
                  In Stock
                </span>
                <span className="font-mono tabular-nums text-[11px] font-semibold text-amber-700 ml-1">
                  {inStockCount}
                </span>
              </button>
            </div>

            {pickerTab === 'category' && categoryCounts.length > 0 && (
              <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5">
                <button
                  type="button"
                  onClick={() => {
                    setSelectedCategory('');
                    setVisibleLimit(80);
                  }}
                  className={`px-2.5 py-1 rounded-md text-[11px] font-medium whitespace-nowrap shrink-0 transition-colors ${
                    selectedCategory === ''
                      ? 'bg-slate-900 text-white'
                      : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                  }`}
                >
                  All ({products.length})
                </button>
                {categoryCounts.map(([catName, count]) => (
                  <button
                    key={catName}
                    type="button"
                    onClick={() => {
                      setSelectedCategory(catName === selectedCategory ? '' : catName);
                      setVisibleLimit(80);
                    }}
                    className={`px-2.5 py-1 rounded-md text-[11px] font-medium whitespace-nowrap shrink-0 transition-colors ${
                      selectedCategory === catName
                        ? 'bg-teal-700 text-white'
                        : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                    }`}
                  >
                    {catName} ({count})
                  </button>
                ))}
              </div>
            )}

            {pickerTab === 'unit' && unitCounts.length > 0 && (
              <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5">
                <button
                  type="button"
                  onClick={() => {
                    setSelectedUnitCode('');
                    setVisibleLimit(80);
                  }}
                  className={`px-2.5 py-1 rounded-md text-[11px] font-medium whitespace-nowrap shrink-0 transition-colors ${
                    selectedUnitCode === ''
                      ? 'bg-slate-900 text-white'
                      : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                  }`}
                >
                  All Units
                </button>
                {unitCounts.map(([code, count]) => (
                  <button
                    key={code}
                    type="button"
                    onClick={() => {
                      setSelectedUnitCode(code === selectedUnitCode ? '' : code);
                      setVisibleLimit(80);
                    }}
                    className={`px-2.5 py-1 rounded-md text-[11px] font-mono font-medium whitespace-nowrap shrink-0 transition-colors ${
                      selectedUnitCode === code
                        ? 'bg-teal-700 text-white'
                        : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                    }`}
                  >
                    {code} ({count})
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Product Grid */}
          <div className="flex-1 min-h-0 overflow-y-auto p-3">
            {loading ? (
              <div className="py-12 text-center text-xs text-slate-500">
                Loading Bentos Hardware catalogue...
              </div>
            ) : filteredProducts.length === 0 ? (
              <div className="py-12 text-center text-xs text-slate-500">
                No matching products found.
              </div>
            ) : (
              <>
                <div className="grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-4 gap-2.5">
                  {displayedProducts.map((p) => {
                    const stock = getBranchStock(p);
                    const outOfStock = !activeTenant?.allowNegativeStock && stock <= 0;
                    const unitCode = p.baseUnit?.code || 'PCS';
                    const defaultUnit =
                      p.units.find((u) => u.isDefaultSaleUnit) ||
                      p.units.find((u) => u.unitId === p.baseUnitId) ||
                      p.units[0];
                    const defaultPrice = Number(defaultUnit?.sellingPrice ?? p.sellingPrice ?? 0);
                    const hasConvertibleUnits = p.units.length > 1;

                    if (!hasConvertibleUnits) {
                      return (
                        <button
                          key={p.id}
                          type="button"
                          onClick={() => addProductToCart(p)}
                          className={`p-2.5 rounded-lg border text-center transition-colors flex flex-col items-center justify-between gap-1.5 ${
                            outOfStock
                              ? 'border-slate-200 bg-slate-50/70 opacity-55 hover:opacity-80'
                              : 'border-slate-200 bg-white hover:border-teal-600 hover:bg-teal-50/30'
                          }`}
                        >
                          <div className="w-14 h-12 rounded-md bg-slate-100 overflow-hidden flex items-center justify-center text-slate-400 shrink-0">
                            {p.imageUrl ? (
                              <img
                                src={p.imageUrl}
                                alt={p.name}
                                className="w-full h-full object-cover"
                              />
                            ) : (
                              <Package className="w-5 h-5" />
                            )}
                          </div>
                          <div className="w-full space-y-0.5">
                            <div className="text-[11px] font-semibold text-slate-900 leading-tight line-clamp-2">
                              {p.name}
                            </div>
                            <div className="text-[10px] font-mono text-slate-500 truncate">
                              ({p.sku})
                            </div>
                          </div>
                          <div className="w-full pt-1 border-t border-slate-100 space-y-0.5">
                            <div className="text-[10px] font-mono tabular-nums font-medium text-slate-700 truncate">
                              {formatProductQty(stock, p.allowDecimalQuantity !== false)} {unitCode} in stock
                            </div>
                            <div className="text-[11px] font-mono tabular-nums font-bold text-teal-800">
                              {formatMoney(defaultPrice, currency)}
                            </div>
                          </div>
                        </button>
                      );
                    }

                    return (
                      <div
                        key={p.id}
                        className={`p-2.5 rounded-lg border text-center transition-colors flex flex-col items-center justify-between gap-1.5 ${
                          outOfStock
                            ? 'border-slate-200 bg-slate-50/70 opacity-55 hover:opacity-80'
                            : 'border-slate-200 bg-white hover:border-teal-600'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => addProductToCart(p)}
                          className="w-full flex flex-col items-center gap-1.5 focus:outline-none"
                        >
                          <div className="w-14 h-12 rounded-md bg-slate-100 overflow-hidden flex items-center justify-center text-slate-400 shrink-0">
                            {p.imageUrl ? (
                              <img
                                src={p.imageUrl}
                                alt={p.name}
                                className="w-full h-full object-cover"
                              />
                            ) : (
                              <Package className="w-5 h-5" />
                            )}
                          </div>
                          <div className="w-full space-y-0.5">
                            <div className="text-[11px] font-semibold text-slate-900 leading-tight line-clamp-2">
                              {p.name}
                            </div>
                            <div className="text-[10px] font-mono text-slate-500 truncate">
                              ({p.sku}) · {formatProductQty(stock, p.allowDecimalQuantity !== false)} {unitCode}
                            </div>
                          </div>
                        </button>
                        <div className="w-full pt-1 border-t border-slate-100 flex flex-wrap items-center justify-center gap-1">
                          {p.units.map((u) => {
                            const uCode = u.unit?.code || unitCode;
                            const uPrice = Number(u.sellingPrice ?? p.sellingPrice ?? 0);
                            const isDefault = u.unitId === defaultUnit?.unitId;
                            return (
                              <button
                                key={u.unitId}
                                type="button"
                                onClick={() => addProductToCart(p, u.unitId)}
                                title={`Sell in ${uCode} (${formatQty(u.baseFactor, 2)} ${unitCode}) · ${formatMoney(uPrice, currency)}`}
                                className={`px-1.5 py-0.5 rounded border text-[10px] font-mono tabular-nums transition-colors ${
                                  isDefault
                                    ? 'border-teal-600 bg-teal-50 text-teal-900 font-bold hover:bg-teal-100'
                                    : 'border-slate-200 bg-slate-50 text-slate-700 hover:border-teal-500 hover:bg-teal-50'
                                }`}
                              >
                                {uCode} · {uPrice > 0 ? formatQty(uPrice, 2) : '—'}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })}
                </div>
                {filteredProducts.length > visibleLimit && (
                  <div className="mt-3 text-center">
                    <button
                      type="button"
                      onClick={() => setVisibleLimit((v) => v + 80)}
                      className="px-4 py-2 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg"
                    >
                      Show more products ({filteredProducts.length - visibleLimit} remaining)
                    </button>
                  </div>
                )}
              </>
            )}
          </div>
        </section>
      </div>

      {/* Bottom POS Action & Payment Bar */}
      <footer
        className={
          hasActivePanel
            ? 'hidden'
            : 'bg-white border-t border-slate-200 px-3 py-2 flex flex-wrap items-center justify-between gap-2 shrink-0'
        }
      >
        {/* Left Sale Lifecycle Buttons */}
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={clearCart}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-red-600 bg-white border border-red-300 hover:bg-red-50 rounded-md whitespace-nowrap"
          >
            <X className="w-3.5 h-3.5" />
            Cancel
          </button>

          <button
            type="button"
            onClick={() => handleSaveCart('draft')}
            className="inline-flex items-center gap-1.5 px-2.5 py-2 text-xs font-medium text-sky-700 hover:bg-sky-50 rounded-md whitespace-nowrap"
          >
            <FileText className="w-3.5 h-3.5" />
            Draft
          </button>

          <button
            type="button"
            onClick={() => {
              if (cart.length === 0) {
                showToast('Add items to cart to generate a quotation.', 'error');
                return;
              }
              setSavedPosQuoteNumber(null);
              setQuotationOpen(true);
            }}
            className="inline-flex items-center gap-1.5 px-2.5 py-2 text-xs font-medium text-amber-700 hover:bg-amber-50 rounded-md whitespace-nowrap"
          >
            <FileCheck className="w-3.5 h-3.5" />
            Quotation
          </button>

          <button
            type="button"
            onClick={() => handleSaveCart('suspended')}
            className="inline-flex items-center gap-1.5 px-2.5 py-2 text-xs font-medium text-rose-700 hover:bg-rose-50 rounded-md whitespace-nowrap"
          >
            <Pause className="w-3.5 h-3.5" />
            Suspend
          </button>

          <button
            type="button"
            onClick={() => openCheckout('credit')}
            className="inline-flex items-center gap-1.5 px-2.5 py-2 text-xs font-medium text-indigo-700 hover:bg-indigo-50 rounded-md whitespace-nowrap"
          >
            <Check className="w-3.5 h-3.5" />
            Credit Sale
          </button>

          <button
            type="button"
            onClick={() => openCheckout('card')}
            className="inline-flex items-center gap-1.5 px-2.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-100 rounded-md whitespace-nowrap"
          >
            <CreditCard className="w-3.5 h-3.5 text-rose-600" />
            Card
          </button>
        </div>

        {/* Center Primary Payment Buttons */}
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => openCheckout('multiple')}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-slate-800 hover:bg-slate-900 rounded-md whitespace-nowrap"
          >
            <Wallet className="w-3.5 h-3.5" />
            Multiple Pay
          </button>

          <button
            type="button"
            onClick={() => openCheckout('mpesa')}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-emerald-700 hover:bg-emerald-800 rounded-md whitespace-nowrap"
          >
            <Smartphone className="w-3.5 h-3.5" />
            M-PESA
          </button>

          <button
            type="button"
            onClick={() => openCheckout('cash')}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-emerald-500 hover:bg-emerald-600 rounded-md whitespace-nowrap"
          >
            <Banknote className="w-3.5 h-3.5" />
            Cash
          </button>
        </div>

        {/* Right Recent Transaction Buttons */}
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => openRecentSalesModal('mpesa')}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-emerald-700 hover:bg-emerald-800 rounded-full whitespace-nowrap"
          >
            <Smartphone className="w-3.5 h-3.5" />
            Recent M-PESA
          </button>

          <button
            type="button"
            onClick={() => openRecentSalesModal('all')}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-indigo-600 hover:bg-indigo-700 rounded-full whitespace-nowrap"
          >
            <ShoppingCart className="w-3.5 h-3.5" />
            Recent Transactions
          </button>
        </div>
      </footer>

      {/* Modals */}
      <PosCheckoutModal
        open={checkoutModal.open}
        mode={checkoutModal.mode}
        onClose={() => {
          setCheckoutModal((prev) => ({ ...prev, open: false }));
          setSelectedIncomingPayment(null);
          setStkSession(null);
        }}
        currency={currency}
        grandTotal={cartSummary.grandTotal}
        subtotal={cartSummary.subtotal}
        taxTotal={cartSummary.taxTotal}
        taxRate={taxRate}
        taxMode={taxMode}
        customers={customers}
        selectedCustomerId={selectedCustomerId}
        onSelectCustomerId={setSelectedCustomerId}
        canCredit={canCredit}
        canDiscount={canDiscount}
        invoiceDiscount={invoiceDiscount}
        onChangeInvoiceDiscount={setInvoiceDiscount}
        notes={notes}
        onChangeNotes={setNotes}
        payments={payments}
        onChangePayments={(action) => {
          const nextPayments = typeof action === 'function' ? action(payments) : action;
          const previousMpesaLines = payments.filter((payment) => payment.method === 'mpesa');
          const nextMpesaLines = nextPayments.filter((payment) => payment.method === 'mpesa');
          if (JSON.stringify(previousMpesaLines) !== JSON.stringify(nextMpesaLines)) {
            setSelectedIncomingPayment(null);
            setStkSession(null);
          }
          setPayments(nextPayments);
        }}
        submitting={submitting}
        onConfirmSale={handleConfirmSale}
        selectedIncomingPayment={selectedIncomingPayment}
        onChoosePaybillReceipt={() => setPaybillPickerOpen(true)}
        mpesaCapabilities={mpesaCapabilities}
        stkSession={stkSession}
        onSendStkPrompt={handleSendStkPrompt}
        onFetchStkStatus={async () => {
          await fetchStkStatus();
        }}
        onResetStkSession={() => setStkSession(null)}
      />

      <MpesaTransactionPickerModal
        open={paybillPickerOpen}
        onClose={() => setPaybillPickerOpen(false)}
        branchId={resolvedBranchId}
        currency={currency}
        apiFetch={apiFetch}
        onSelect={(transaction) => {
          const mpesaLineCount = payments.filter((payment) => payment.method === 'mpesa').length;
          if (mpesaLineCount !== 1) {
            showToast('Keep exactly one M-Pesa payment line before selecting a Paybill receipt.', 'error');
            return;
          }
          setSelectedIncomingPayment(transaction);
          setPayments((prev) => {
            let assigned = false;
            return prev.map((payment) => {
              if (payment.method !== 'mpesa' || assigned) return payment;
              assigned = true;
              return { ...payment, amount: Number(transaction.amount).toFixed(2), providerReference: '' };
            });
          });
          setPaybillPickerOpen(false);
          showToast(`Paybill receipt ${transaction.receiptNumber} selected.`);
        }}
      />

      <QuickCustomerModal
        open={quickCustomerOpen}
        onClose={() => setQuickCustomerOpen(false)}
        canCredit={canCredit}
        apiFetch={apiFetch}
        showToast={showToast}
        onCreated={(cust) => {
          setCustomers((prev) => [...prev, cust]);
          setSelectedCustomerId(cust.id);
        }}
      />

      <QuickProductModal
        open={quickProductOpen}
        onClose={() => setQuickProductOpen(false)}
        activeBranchId={activeBranchId || activeBranch?.id || ''}
        categories={categoriesList}
        units={unitsList}
        apiFetch={apiFetch}
        showToast={showToast}
        onCreated={async (prod) => {
          const latest = await loadPosData();
          const enriched = latest.find((p) => p.id === prod.id);
          if (enriched) addProductToCart(enriched);
        }}
      />

      <SavedCartsModal
        open={savedCartsOpen}
        onClose={() => setSavedCartsOpen(false)}
        savedCarts={savedCarts}
        currency={currency}
        onResumeCart={handleResumeCart}
        onDeleteCart={(id) => setSavedCarts((prev) => prev.filter((c) => c.id !== id))}
      />

      <QuotationModal
        open={quotationOpen}
        onClose={() => {
          setQuotationOpen(false);
          setSavedPosQuoteNumber(null);
        }}
        tenantName={activeTenant?.name || 'Bentos Hardware'}
        tenantAddress={activeTenant?.address}
        tenantPhone={activeTenant?.phone}
        currency={currency}
        customerName={selectedCustomer?.name || 'Walk-In Customer'}
        savedQuoteNumber={savedPosQuoteNumber}
        savingStatus={savingPosQuote}
        onSaveToDatabase={handleSavePosQuotation}
        lines={cartSummary.computedLines.map((l) => ({
          lineId: l.lineId,
          name: l.product.name,
          sku: l.product.sku,
          unitCode: l.unitCode,
          quantity: Number(l.quantity || 0),
          unitPrice: l.unitPrice,
          discount: Number(l.discount || 0),
          lineTotal: l.lineTotal,
        }))}
        subtotal={cartSummary.subtotal}
        discountTotal={cartSummary.discountTotal}
        taxTotal={cartSummary.taxTotal}
        grandTotal={cartSummary.grandTotal}
      />

      <RecentSalesModal
        open={recentModal.open}
        filter={recentModal.filter}
        onClose={() => setRecentModal((prev) => ({ ...prev, open: false }))}
        sales={recentSales}
        loading={loadingRecent}
        currency={currency}
        timezone={timezone}
        onSelectReceipt={(sale) => {
          setRecentModal((prev) => ({ ...prev, open: false }));
          setCompletedSale(sale);
        }}
      />

      <RegisterShiftModal
        open={shiftModal.open}
        initialAction={shiftModal.action}
        onClose={() => setShiftModal((prev) => ({ ...prev, open: false }))}
        currentShift={currentShift}
        branchOpenRegister={branchOpenRegister}
        currentUserId={dbUser?.id}
        canManageRegister={canManageRegister}
        activeBranchId={resolvedBranchId}
        nextShiftFloat={nextShiftFloats[resolvedBranchId]}
        currency={currency}
        timezone={timezone}
        apiFetch={apiFetch}
        onShiftChanged={refreshSession}
        showToast={showToast}
      />

      <CalculatorModal open={calcOpen} onClose={() => setCalcOpen(false)} />

      <ReceiptModal sale={completedSale} onClose={() => setCompletedSale(null)} />
    </div>
  );
}
