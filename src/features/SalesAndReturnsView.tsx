import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  Check,
  ChevronDown,
  ChevronUp,
  Columns,
  Copy,
  DollarSign,
  Edit3,
  Eye,
  FileDown,
  FileSpreadsheet,
  FileText,
  Filter,
  Link2,
  Lock,
  Mail,
  Plus,
  Printer,
  RotateCcw,
  Search,
  Truck,
  X,
} from 'lucide-react';
import { jsPDF } from 'jspdf';
import * as XLSX from 'xlsx';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../components/ui/Toast';
import { Modal } from '../components/ui/Modal';
import { ReceiptModal } from '../components/ui/ReceiptModal';
import { SaleDocumentModal } from '../components/ui/SaleDocumentModal';
import { EditSaleModal } from './EditSaleModal';
import type { NavSectionKey } from '../components/layout/AppShell';
import { downloadCsv, formatDateTime, formatMoney, formatProductQty, formatQty, isWholeNumberQty } from '../utils/formatters';
import { printElementById } from '../utils/printReceipt';
import type { SaleDocumentType } from '../utils/saleDocuments';
import type { Sale } from '../types/hims';

interface ReturnRecord {
  id: string;
  returnNumber: string;
  reason: string;
  refundMethod: string;
  refundAmount: string;
  returnItemsTotal?: string;
  creditSettled?: string;
  createdAt: string;
  originalSale: {
    receiptNumber: string;
    grandTotal?: string;
    paidTotal?: string;
    balanceDue?: string;
  } | null;
  items: Array<{
    id: string;
    quantity: string;
    baseQuantity: string;
    condition: string;
    disposition: string;
    refundLineAmount: string;
    product: { name: string; sku: string } | null;
  }>;
}

type PaymentStatusKey = 'paid' | 'partial' | 'due' | 'returned' | 'voided';
type ColumnKey =
  | 'action'
  | 'date'
  | 'invoiceNo'
  | 'customerName'
  | 'contactNumber'
  | 'location'
  | 'paymentStatus'
  | 'paymentMethod'
  | 'totalAmount'
  | 'totalPaid'
  | 'sellDue'
  | 'sellReturnDue'
  | 'totalItems'
  | 'addedBy'
  | 'sellNote'
  | 'profitMargin';

type SortKey =
  | 'date'
  | 'invoiceNo'
  | 'customerName'
  | 'contactNumber'
  | 'location'
  | 'paymentStatus'
  | 'paymentMethod'
  | 'totalAmount'
  | 'totalPaid'
  | 'sellDue'
  | 'sellReturnDue'
  | 'totalItems'
  | 'addedBy'
  | 'sellNote'
  | 'profitMargin';

interface ColumnDef {
  key: ColumnKey;
  label: string;
  sortKey?: SortKey;
  align?: 'left' | 'right' | 'center';
  financialOnly?: boolean;
}

const ALL_COLUMNS: ColumnDef[] = [
  { key: 'action', label: 'Action', align: 'left' },
  { key: 'date', label: 'Date', sortKey: 'date', align: 'left' },
  { key: 'invoiceNo', label: 'Invoice No.', sortKey: 'invoiceNo', align: 'left' },
  { key: 'customerName', label: 'Customer name', sortKey: 'customerName', align: 'left' },
  { key: 'contactNumber', label: 'Contact Number', sortKey: 'contactNumber', align: 'left' },
  { key: 'location', label: 'Location', sortKey: 'location', align: 'left' },
  { key: 'paymentStatus', label: 'Payment Status', sortKey: 'paymentStatus', align: 'left' },
  { key: 'paymentMethod', label: 'Payment Method', sortKey: 'paymentMethod', align: 'left' },
  { key: 'totalAmount', label: 'Total amount', sortKey: 'totalAmount', align: 'right' },
  { key: 'totalPaid', label: 'Total paid', sortKey: 'totalPaid', align: 'right' },
  { key: 'sellDue', label: 'Sell Due', sortKey: 'sellDue', align: 'right' },
  { key: 'sellReturnDue', label: 'Sell Return Due', sortKey: 'sellReturnDue', align: 'right' },
  { key: 'totalItems', label: 'Total Items', sortKey: 'totalItems', align: 'right' },
  { key: 'addedBy', label: 'Added By', sortKey: 'addedBy', align: 'left' },
  { key: 'sellNote', label: 'Sell note', sortKey: 'sellNote', align: 'left' },
  { key: 'profitMargin', label: 'Profit / Margin', sortKey: 'profitMargin', align: 'right', financialOnly: true },
];

const PAYMENT_METHOD_LABELS: Record<string, string> = {
  cash: 'Cash',
  mpesa: 'M-Pesa',
  card: 'Card',
  bank_transfer: 'Bank Transfer',
  credit: 'Credit',
};

function sanitizeSpreadsheetText(value: string): string {
  const s = String(value ?? '');
  if (/^[=+\-@\t\r]/.test(s)) {
    return `'${s}`;
  }
  return s;
}

function getDateKeyInTimezone(iso: string | Date, timezone: string): string {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(new Date(iso));
    const y = parts.find((p) => p.type === 'year')?.value || '1970';
    const m = parts.find((p) => p.type === 'month')?.value || '01';
    const d = parts.find((p) => p.type === 'day')?.value || '01';
    return `${y}-${m}-${d}`;
  } catch {
    return new Date(iso).toISOString().slice(0, 10);
  }
}

function formatSlashDate(yyyyMmDd: string): string {
  if (!yyyyMmDd || yyyyMmDd.length < 10) return yyyyMmDd;
  const [y, m, d] = yyyyMmDd.split('-');
  return `${m}/${d}/${y}`;
}

function formatTableDateTime(iso: string, timezone: string): { dateStr: string; timeStr: string } {
  try {
    const d = new Date(iso);
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).formatToParts(d);
    const month = parts.find((p) => p.type === 'month')?.value || '01';
    const day = parts.find((p) => p.type === 'day')?.value || '01';
    const year = parts.find((p) => p.type === 'year')?.value || '1970';
    const hourRaw = parts.find((p) => p.type === 'hour')?.value || '00';
    const hour = hourRaw === '24' ? '00' : hourRaw;
    const minute = parts.find((p) => p.type === 'minute')?.value || '00';
    return {
      dateStr: `${month}/${day}/${year}`,
      timeStr: `${hour}:${minute}`,
    };
  } catch {
    const d = new Date(iso);
    return {
      dateStr: d.toLocaleDateString('en-US'),
      timeStr: d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }),
    };
  }
}

function getPaymentStatus(sale: Sale): { key: PaymentStatusKey; label: string; badgeClass: string } {
  if (sale.status === 'returned') {
    return {
      key: 'returned',
      label: 'Returned',
      badgeClass: 'bg-slate-200 text-slate-800 border border-slate-300',
    };
  }
  if (sale.status === 'voided') {
    return {
      key: 'voided',
      label: 'Voided',
      badgeClass: 'bg-red-100 text-red-800 border border-red-200',
    };
  }
  const due = Number(sale.balanceDue || 0);
  const paid = Number(sale.paidTotal || 0);
  if (due <= 0.005) {
    return {
      key: 'paid',
      label: 'Paid',
      badgeClass: 'bg-emerald-100 text-emerald-800 border border-emerald-200',
    };
  }
  if (paid > 0.005) {
    return {
      key: 'partial',
      label: 'Partial',
      badgeClass: 'bg-amber-100 text-amber-800 border border-amber-200',
    };
  }
  return {
    key: 'due',
    label: 'Due',
    badgeClass: 'bg-orange-500 text-white border border-orange-600',
  };
}

function getPaymentMethodSummary(sale: Sale): string {
  const nonCreditMethods = Array.from(
    new Set(
      sale.payments
        .filter((p) => p.method !== 'credit' && Number(p.amount) > 0)
        .map((p) => PAYMENT_METHOD_LABELS[p.method] || p.method.replace('_', ' '))
    )
  );
  if (nonCreditMethods.length > 0) {
    return nonCreditMethods.join(', ');
  }
  const hasCredit = sale.payments.some((p) => p.method === 'credit');
  if (hasCredit || Number(sale.balanceDue || 0) > 0.005) {
    return 'Credit';
  }
  return '-';
}

function getSaleMarginMetrics(sale: Sale): { netRev: number; cogs: number; profit: number; marginPct: number } {
  const totalCogs = sale.items.reduce((acc, item) => {
    const qty = Number(item.quantity || 0);
    const ret = Math.min(qty, Number(item.returnedQty || 0));
    const ratio = qty > 0 ? Math.max(0, (qty - ret) / qty) : 1;
    const netBase = Number(item.baseQuantity || 0) * ratio;
    return acc + netBase * Number(item.costSnapshot || 0);
  }, 0);
  const grossItemsRev = sale.items.reduce((acc, item) => acc + Number(item.lineTotal || 0), 0);
  const returnedRev = sale.items.reduce((acc, item) => {
    const qty = Number(item.quantity || 0);
    const ret = Math.min(qty, Number(item.returnedQty || 0));
    const ratio = qty > 0 ? ret / qty : 0;
    return acc + Number(item.lineTotal || 0) * ratio;
  }, 0);
  const invoiceDisc = Math.max(0, grossItemsRev - Number(sale.grandTotal || 0));
  const netRev = Math.max(0, grossItemsRev - invoiceDisc - returnedRev);
  const profit = netRev - totalCogs;
  const marginPct = netRev > 0 ? (profit / netRev) * 100 : 0;
  return { netRev, cogs: totalCogs, profit, marginPct };
}

function getTotalItemsQty(sale: Sale): number {
  return sale.items.reduce((sum, item) => sum + Number(item.quantity || 0), 0);
}

function getAddedByLabel(sale: Sale): string {
  return sale.addedByName?.trim() || sale.addedByEmail?.trim() || 'Staff';
}

export function SalesAndReturnsView({
  initialTab = 'sales',
  onNavigate,
}: {
  initialTab?: 'sales' | 'returns';
  onNavigate?: (nav: NavSectionKey) => void;
}) {
  const { activeTenant, branches, openShifts, hasPermission, apiFetch, refreshSession } = useAuth();
  const { showToast } = useToast();

  const [tab, setTab] = useState<'sales' | 'returns'>(initialTab);
  const [sales, setSales] = useState<Sale[]>([]);
  const [returns, setReturns] = useState<ReturnRecord[]>([]);
  const [loading, setLoading] = useState(true);

  // Filters
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [branchFilter, setBranchFilter] = useState('');
  const [customerFilter, setCustomerFilter] = useState('');
  const [paymentStatusFilter, setPaymentStatusFilter] = useState<'' | PaymentStatusKey>('');
  const [paymentMethodFilter, setPaymentMethodFilter] = useState('');
  const [addedByFilter, setAddedByFilter] = useState('');
  const [search, setSearch] = useState('');

  // Table controls
  const [pageSize, setPageSize] = useState<number>(25);
  const [currentPage, setCurrentPage] = useState<number>(1);
  const [sortKey, setSortKey] = useState<SortKey>('date');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');
  const [columnMenuOpen, setColumnMenuOpen] = useState(false);
  const [visibleColumns, setVisibleColumns] = useState<Record<ColumnKey, boolean>>({
    action: true,
    date: true,
    invoiceNo: true,
    customerName: true,
    contactNumber: true,
    location: true,
    paymentStatus: true,
    paymentMethod: true,
    totalAmount: true,
    totalPaid: true,
    sellDue: true,
    sellReturnDue: true,
    totalItems: true,
    addedBy: true,
    sellNote: true,
    profitMargin: false,
  });

  // Row Actions Popover
  const [openActionMenu, setOpenActionMenu] = useState<{
    sale: Sale;
    top: number;
    left: number;
    openUpward: boolean;
  } | null>(null);

  const columnMenuRef = useRef<HTMLDivElement>(null);
  const actionMenuRef = useRef<HTMLDivElement>(null);

  // Modals
  const [receiptSale, setReceiptSale] = useState<Sale | null>(null);
  const [isReprint, setIsReprint] = useState(false);
  const [editTargetSale, setEditTargetSale] = useState<Sale | null>(null);
  const [docModal, setDocModal] = useState<{
    sale: Sale;
    docType: SaleDocumentType;
    autoPrint: boolean;
  } | null>(null);
  const [invoiceUrlSale, setInvoiceUrlSale] = useState<Sale | null>(null);
  const [copiedUrl, setCopiedUrl] = useState(false);
  const [notificationSale, setNotificationSale] = useState<Sale | null>(null);
  const [notificationSubject, setNotificationSubject] = useState('');
  const [notificationMessage, setNotificationMessage] = useState('');
  const [copiedNotification, setCopiedNotification] = useState(false);
  const handledInvoiceQueryRef = useRef(false);

  const [returnTargetSale, setReturnTargetSale] = useState<Sale | null>(null);
  const [returnReason, setReturnReason] = useState('');
  const [refundMethod, setRefundMethod] = useState('cash');
  const [returnLines, setReturnLines] = useState<
    Record<string, { qty: string; condition: 'sellable' | 'damaged' }>
  >({});
  const [submittingReturn, setSubmittingReturn] = useState(false);
  const [paymentTargetSale, setPaymentTargetSale] = useState<Sale | null>(null);
  const [salePaymentAmount, setSalePaymentAmount] = useState('');
  const [salePaymentMethod, setSalePaymentMethod] = useState('cash');
  const [salePaymentReference, setSalePaymentReference] = useState('');
  const [submittingSalePayment, setSubmittingSalePayment] = useState(false);

  useEffect(() => {
    setTab(initialTab);
  }, [initialTab]);

  useEffect(() => {
    const handleOutsideClick = (e: MouseEvent) => {
      const target = e.target as Node;
      if (columnMenuRef.current && !columnMenuRef.current.contains(target)) {
        setColumnMenuOpen(false);
      }
      if (actionMenuRef.current && !actionMenuRef.current.contains(target)) {
        const clickedTrigger = (target as HTMLElement)?.closest?.('[data-action-trigger="true"]');
        if (!clickedTrigger) {
          setOpenActionMenu(null);
        }
      }
    };
    const handleKeyOrScroll = (e: Event) => {
      if (e.type === 'keydown' && (e as KeyboardEvent).key !== 'Escape') return;
      setOpenActionMenu(null);
      if (e.type === 'keydown') setColumnMenuOpen(false);
    };

    document.addEventListener('mousedown', handleOutsideClick);
    document.addEventListener('keydown', handleKeyOrScroll);
    window.addEventListener('scroll', handleKeyOrScroll, true);
    return () => {
      document.removeEventListener('mousedown', handleOutsideClick);
      document.removeEventListener('keydown', handleKeyOrScroll);
      window.removeEventListener('scroll', handleKeyOrScroll, true);
    };
  }, []);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [salesRes, retRes] = await Promise.all([
        apiFetch<{ data: Sale[] }>('/sales'),
        apiFetch<{ data: ReturnRecord[] }>('/returns'),
      ]);
      setSales(salesRes.data);
      setReturns(retRes.data);
    } catch (err: unknown) {
      showToast((err as Error)?.message || 'Failed to load sales records.', 'error');
    } finally {
      setLoading(false);
    }
  }, [apiFetch, showToast]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const currency = activeTenant?.currency || 'KES';
  const tz = activeTenant?.timezone || 'Africa/Nairobi';
  const canReturn = hasPermission('returns:process');
  const canReprint = hasPermission('pos:reprint');
  const canEditSale = hasPermission('sales:edit');
  const canSell = hasPermission('pos:sell');
  const canSeeFinancials = hasPermission('reports:financial');

  // Enable Profit / Margin column by default for financial viewers unless explicitly toggled
  useEffect(() => {
    setVisibleColumns((prev) => ({
      ...prev,
      profitMargin: canSeeFinancials,
    }));
  }, [canSeeFinancials]);

  // Open target invoice automatically when visited with ?invoice=RECEIPT_NUMBER
  useEffect(() => {
    if (handledInvoiceQueryRef.current || sales.length === 0) return;
    const params = new URLSearchParams(window.location.search);
    const invoiceParam = params.get('invoice')?.trim();
    if (!invoiceParam) return;
    handledInvoiceQueryRef.current = true;
    const match = sales.find(
      (s) => s.receiptNumber.toLowerCase() === invoiceParam.toLowerCase()
    );
    if (match) {
      setSearch(match.receiptNumber);
      setDocModal({ sale: match, docType: 'invoice', autoPrint: false });
    } else {
      setSearch(invoiceParam);
    }
  }, [sales]);

  const activeFilterCount = useMemo(() => {
    return [
      dateFrom,
      dateTo,
      branchFilter,
      customerFilter,
      paymentStatusFilter,
      paymentMethodFilter,
      addedByFilter,
    ].filter(Boolean).length;
  }, [
    dateFrom,
    dateTo,
    branchFilter,
    customerFilter,
    paymentStatusFilter,
    paymentMethodFilter,
    addedByFilter,
  ]);

  const filterOptions = useMemo(() => {
    const custSet = new Map<string, string>();
    const staffSet = new Set<string>();
    for (const s of sales) {
      if (s.customer?.id && s.customer?.name) {
        custSet.set(s.customer.id, s.customer.name);
      }
      staffSet.add(getAddedByLabel(s));
    }
    return {
      customers: Array.from(custSet.entries())
        .map(([id, name]) => ({ id, name }))
        .sort((a, b) => a.name.localeCompare(b.name)),
      staff: Array.from(staffSet).sort((a, b) => a.localeCompare(b)),
    };
  }, [sales]);

  const filteredSales = useMemo(() => {
    const q = search.trim().toLowerCase();
    return sales.filter((s) => {
      const dateKey = getDateKeyInTimezone(s.createdAt, tz);
      if (dateFrom && dateKey < dateFrom) return false;
      if (dateTo && dateKey > dateTo) return false;
      if (branchFilter && s.branchId !== branchFilter) return false;
      if (customerFilter === '__walkin__' && s.customerId) return false;
      if (customerFilter && customerFilter !== '__walkin__' && s.customerId !== customerFilter) {
        return false;
      }

      const status = getPaymentStatus(s);
      if (paymentStatusFilter && status.key !== paymentStatusFilter) return false;

      if (paymentMethodFilter) {
        const hasMethod = s.payments.some((p) => p.method === paymentMethodFilter);
        if (!hasMethod) return false;
      }

      if (addedByFilter && getAddedByLabel(s) !== addedByFilter) return false;

      if (q) {
        const haystack = [
          s.receiptNumber,
          s.customer?.name || 'Walk-in Customer',
          s.customer?.phone || '',
          s.branch?.name || '',
          s.branch?.code || '',
          status.label,
          getPaymentMethodSummary(s),
          getAddedByLabel(s),
          s.notes || '',
        ]
          .join(' ')
          .toLowerCase();
        if (!haystack.includes(q)) return false;
      }

      return true;
    });
  }, [
    sales,
    tz,
    dateFrom,
    dateTo,
    branchFilter,
    customerFilter,
    paymentStatusFilter,
    paymentMethodFilter,
    addedByFilter,
    search,
  ]);

  const sortedSales = useMemo(() => {
    const copy = [...filteredSales];
    const dir = sortDir === 'asc' ? 1 : -1;
    copy.sort((a, b) => {
      switch (sortKey) {
        case 'date':
          return (new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime()) * dir;
        case 'invoiceNo':
          return a.receiptNumber.localeCompare(b.receiptNumber) * dir;
        case 'customerName':
          return (
            (a.customer?.name || 'Walk-in Customer').localeCompare(
              b.customer?.name || 'Walk-in Customer'
            ) * dir
          );
        case 'contactNumber':
          return (a.customer?.phone || '').localeCompare(b.customer?.phone || '') * dir;
        case 'location':
          return (a.branch?.name || '').localeCompare(b.branch?.name || '') * dir;
        case 'paymentStatus':
          return getPaymentStatus(a).label.localeCompare(getPaymentStatus(b).label) * dir;
        case 'paymentMethod':
          return getPaymentMethodSummary(a).localeCompare(getPaymentMethodSummary(b)) * dir;
        case 'totalAmount':
          return (Number(a.grandTotal) - Number(b.grandTotal)) * dir;
        case 'totalPaid':
          return (Number(a.paidTotal) - Number(b.paidTotal)) * dir;
        case 'sellDue':
          return (Number(a.balanceDue) - Number(b.balanceDue)) * dir;
        case 'sellReturnDue':
          return (Number(a.returnDue || 0) - Number(b.returnDue || 0)) * dir;
        case 'totalItems':
          return (getTotalItemsQty(a) - getTotalItemsQty(b)) * dir;
        case 'addedBy':
          return getAddedByLabel(a).localeCompare(getAddedByLabel(b)) * dir;
        case 'sellNote':
          return (a.notes || '').localeCompare(b.notes || '') * dir;
        case 'profitMargin':
          return (getSaleMarginMetrics(a).profit - getSaleMarginMetrics(b).profit) * dir;
        default:
          return 0;
      }
    });
    return copy;
  }, [filteredSales, sortKey, sortDir]);

  // Reset page when filters/search/pageSize change
  useEffect(() => {
    setCurrentPage(1);
  }, [
    dateFrom,
    dateTo,
    branchFilter,
    customerFilter,
    paymentStatusFilter,
    paymentMethodFilter,
    addedByFilter,
    search,
    pageSize,
  ]);

  const totalEntries = sortedSales.length;
  const totalPages = Math.max(1, Math.ceil(totalEntries / pageSize));
  const safePage = Math.min(currentPage, totalPages);
  const startIndex = totalEntries === 0 ? 0 : (safePage - 1) * pageSize;
  const endIndex = Math.min(totalEntries, startIndex + pageSize);
  const paginatedSales = useMemo(
    () => sortedSales.slice(startIndex, endIndex),
    [sortedSales, startIndex, endIndex]
  );

  // Totals across all filtered entries
  const filteredTotals = useMemo(() => {
    let totalAmount = 0;
    let totalPaid = 0;
    let totalDue = 0;
    let totalReturnDue = 0;
    let totalItems = 0;
    let totalProfit = 0;
    const statusCounts: Record<PaymentStatusKey, number> = {
      paid: 0,
      partial: 0,
      due: 0,
      returned: 0,
      voided: 0,
    };

    for (const s of sortedSales) {
      totalAmount += Number(s.grandTotal || 0);
      totalPaid += Number(s.paidTotal || 0);
      totalDue += Number(s.balanceDue || 0);
      totalReturnDue += Number(s.returnDue || 0);
      totalItems += getTotalItemsQty(s);
      if (canSeeFinancials) {
        totalProfit += getSaleMarginMetrics(s).profit;
      }
      const st = getPaymentStatus(s).key;
      statusCounts[st] += 1;
    }

    const statusBreakdown = (
      [
        ['Paid', statusCounts.paid],
        ['Partial', statusCounts.partial],
        ['Due', statusCounts.due],
        ['Returned', statusCounts.returned],
        ['Voided', statusCounts.voided],
      ] as Array<[string, number]>
    )
      .filter(([, count]) => count > 0)
      .map(([label, count]) => `${label} - ${count}`)
      .join(', ');

    return {
      totalAmount,
      totalPaid,
      totalDue,
      totalReturnDue,
      totalItems,
      totalProfit,
      statusBreakdown,
    };
  }, [sortedSales, canSeeFinancials]);

  const headerDateRangeLabel = useMemo(() => {
    if (dateFrom && dateTo) {
      return `${formatSlashDate(dateFrom)} ~ ${formatSlashDate(dateTo)}`;
    }
    if (dateFrom) {
      return `From ${formatSlashDate(dateFrom)}`;
    }
    if (dateTo) {
      return `Up to ${formatSlashDate(dateTo)}`;
    }
    if (sales.length > 0) {
      const keys = sales.map((s) => getDateKeyInTimezone(s.createdAt, tz)).sort();
      return `${formatSlashDate(keys[0])} ~ ${formatSlashDate(keys[keys.length - 1])}`;
    }
    const today = getDateKeyInTimezone(new Date(), tz);
    return `${formatSlashDate(today)} ~ ${formatSlashDate(today)}`;
  }, [dateFrom, dateTo, sales, tz]);

  const activeColumns = useMemo(() => {
    return ALL_COLUMNS.filter((col) => {
      if (col.financialOnly && !canSeeFinancials) return false;
      return visibleColumns[col.key];
    });
  }, [canSeeFinancials, visibleColumns]);

  const dataColumnsForExport = useMemo(() => {
    return activeColumns.filter((c) => c.key !== 'action');
  }, [activeColumns]);

  const getCellTextForExport = useCallback(
    (s: Sale, key: ColumnKey): string => {
      switch (key) {
        case 'date': {
          const { dateStr, timeStr } = formatTableDateTime(s.createdAt, tz);
          return `${dateStr} ${timeStr}`;
        }
        case 'invoiceNo':
          return s.receiptNumber;
        case 'customerName':
          return s.customer?.name || 'Walk-in Customer';
        case 'contactNumber':
          return s.customer?.phone || '-';
        case 'location':
          return s.branch?.name || s.branch?.code || '-';
        case 'paymentStatus':
          return getPaymentStatus(s).label;
        case 'paymentMethod':
          return getPaymentMethodSummary(s);
        case 'totalAmount':
          return formatMoney(s.grandTotal, currency);
        case 'totalPaid':
          return formatMoney(s.paidTotal, currency);
        case 'sellDue':
          return formatMoney(s.balanceDue, currency);
        case 'sellReturnDue':
          return formatMoney(s.returnDue || '0.00', currency);
        case 'totalItems':
          return formatQty(getTotalItemsQty(s), 2);
        case 'addedBy':
          return getAddedByLabel(s);
        case 'sellNote':
          return s.notes || '';
        case 'profitMargin': {
          const { profit, marginPct } = getSaleMarginMetrics(s);
          return `${marginPct.toFixed(2)}% (${formatMoney(profit, currency)})`;
        }
        default:
          return '';
      }
    },
    [currency, tz]
  );

  const handleSort = (key?: SortKey) => {
    if (!key) return;
    if (sortKey === key) {
      setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortKey(key);
      setSortDir(key === 'date' ? 'desc' : 'asc');
    }
  };

  const handleResetFilters = () => {
    setDateFrom('');
    setDateTo('');
    setBranchFilter('');
    setCustomerFilter('');
    setPaymentStatusFilter('');
    setPaymentMethodFilter('');
    setAddedByFilter('');
    setSearch('');
  };

  const applyDatePreset = (preset: 'all' | 'today' | 'last30') => {
    if (preset === 'all') {
      setDateFrom('');
      setDateTo('');
      return;
    }
    const now = new Date();
    const todayKey = getDateKeyInTimezone(now, tz);
    if (preset === 'today') {
      setDateFrom(todayKey);
      setDateTo(todayKey);
      return;
    }
    const past = new Date(now.getTime() - 29 * 24 * 60 * 60 * 1000);
    setDateFrom(getDateKeyInTimezone(past, tz));
    setDateTo(todayKey);
  };

  const handleExportCsv = () => {
    if (sortedSales.length === 0) {
      showToast('No matching sales to export.', 'error');
      return;
    }
    const headers = dataColumnsForExport.map((c) => c.label);
    const rows = sortedSales.map((s) =>
      dataColumnsForExport.map((c) => sanitizeSpreadsheetText(getCellTextForExport(s, c.key)))
    );
    downloadCsv(`sales-history-${getDateKeyInTimezone(new Date(), tz)}.csv`, headers, rows);
    showToast('Sales exported to CSV.');
  };

  const handleExportExcel = () => {
    if (sortedSales.length === 0) {
      showToast('No matching sales to export.', 'error');
      return;
    }
    const rows = sortedSales.map((s) => {
      const record: Record<string, string | number> = {};
      for (const col of dataColumnsForExport) {
        switch (col.key) {
          case 'totalAmount':
            record[col.label] = Number(s.grandTotal || 0);
            break;
          case 'totalPaid':
            record[col.label] = Number(s.paidTotal || 0);
            break;
          case 'sellDue':
            record[col.label] = Number(s.balanceDue || 0);
            break;
          case 'sellReturnDue':
            record[col.label] = Number(s.returnDue || 0);
            break;
          case 'totalItems':
            record[col.label] = Number(getTotalItemsQty(s).toFixed(2));
            break;
          default:
            record[col.label] = sanitizeSpreadsheetText(getCellTextForExport(s, col.key));
        }
      }
      return record;
    });
    const ws = XLSX.utils.json_to_sheet(rows);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'All Sales');
    XLSX.writeFile(wb, `sales-history-${getDateKeyInTimezone(new Date(), tz)}.xlsx`);
    showToast('Sales exported to Excel.');
  };

  const handleExportPdf = () => {
    if (sortedSales.length === 0) {
      showToast('No matching sales to export.', 'error');
      return;
    }
    const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
    const pageW = 297;
    const marginX = 10;
    const usableW = pageW - marginX * 2;
    let y = 14;

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(13);
    doc.text(`${activeTenant?.name || 'Sales'} — All Sales`, marginX, y);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9);
    doc.text(`Range: ${headerDateRangeLabel}  |  Entries: ${sortedSales.length}`, pageW - marginX, y, {
      align: 'right',
    });
    y += 7;

    const cols = dataColumnsForExport;
    const colW = usableW / Math.max(1, cols.length);

    const drawHeader = () => {
      doc.setFillColor(241, 245, 249);
      doc.rect(marginX, y - 4, usableW, 6.5, 'F');
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(7.2);
      doc.setTextColor(51, 65, 85);
      cols.forEach((col, idx) => {
        const text = doc.splitTextToSize(col.label, colW - 2)[0] || '';
        const x = col.align === 'right' ? marginX + (idx + 1) * colW - 1.5 : marginX + idx * colW + 1.5;
        doc.text(text, x, y, { align: col.align === 'right' ? 'right' : 'left' });
      });
      y += 5;
    };

    drawHeader();
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(6.8);
    doc.setTextColor(15, 23, 42);

    for (const sale of sortedSales) {
      if (y > 192) {
        doc.addPage();
        y = 14;
        drawHeader();
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(6.8);
        doc.setTextColor(15, 23, 42);
      }
      cols.forEach((col, idx) => {
        const val = getCellTextForExport(sale, col.key);
        const clipped = doc.splitTextToSize(val, colW - 2)[0] || '';
        const x = col.align === 'right' ? marginX + (idx + 1) * colW - 1.5 : marginX + idx * colW + 1.5;
        doc.text(clipped, x, y, { align: col.align === 'right' ? 'right' : 'left' });
      });
      doc.setDrawColor(226, 232, 240);
      doc.line(marginX, y + 1.5, pageW - marginX, y + 1.5);
      y += 5.2;
    }

    if (y > 190) {
      doc.addPage();
      y = 14;
    }
    doc.setFillColor(226, 232, 240);
    doc.rect(marginX, y - 3.5, usableW, 6.5, 'F');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.2);
    doc.text(
      `Total:  Amount ${formatMoney(filteredTotals.totalAmount, currency)}  |  Paid ${formatMoney(
        filteredTotals.totalPaid,
        currency
      )}  |  Due ${formatMoney(filteredTotals.totalDue, currency)}  |  Return Due ${formatMoney(
        filteredTotals.totalReturnDue,
        currency
      )}`,
      marginX + 2,
      y + 0.5
    );

    doc.save(`sales-history-${getDateKeyInTimezone(new Date(), tz)}.pdf`);
    showToast('Sales exported to PDF.');
  };

  const handlePrintTable = () => {
    if (sortedSales.length === 0) {
      showToast('No matching sales to print.', 'error');
      return;
    }
    printElementById('sales-history-printable-table', {
      title: `All Sales - ${headerDateRangeLabel}`,
      onPrintBlocked: () => {
        handleExportPdf();
        showToast('Print preview blocked in sandbox; downloaded PDF instead.');
      },
    });
  };

  const getInvoiceShareUrl = (sale: Sale): string => {
    if (typeof window === 'undefined') return '';
    const url = new URL(window.location.href);
    url.search = `?invoice=${encodeURIComponent(sale.receiptNumber)}`;
    url.hash = '';
    return url.toString();
  };

  const handleCopyText = async (text: string, onSuccess: () => void) => {
    try {
      await navigator.clipboard.writeText(text);
      onSuccess();
    } catch {
      showToast('Copy from the text box directly if clipboard access is blocked.', 'error');
    }
  };

  const openInvoiceUrlModal = (sale: Sale) => {
    setCopiedUrl(false);
    setInvoiceUrlSale(sale);
    const link = getInvoiceShareUrl(sale);
    if (link && navigator.clipboard?.writeText) {
      navigator.clipboard
        .writeText(link)
        .then(() => {
          setCopiedUrl(true);
          showToast('Invoice URL copied to clipboard.');
        })
        .catch(() => {
          // Modal remains open with selectable URL
        });
    }
  };

  const openNotificationModal = (sale: Sale) => {
    const businessName = activeTenant?.name || 'Our Store';
    const customerName = sale.customer?.name || 'Customer';
    const statusLabel = getPaymentStatus(sale).label;
    const itemLines = sale.items
      .map(
        (i) =>
          `- ${i.productName}: ${formatQty(i.quantity, 2)} ${i.unitName} (${formatMoney(
            i.lineTotal,
            currency
          )})`
      )
      .join('\n');
    const invoiceLink = getInvoiceShareUrl(sale);
    setCopiedNotification(false);
    setNotificationSubject(`Invoice ${sale.receiptNumber} from ${businessName}`);
    setNotificationMessage(
      `Hello ${customerName},\n\n` +
        `Thank you for your business with ${businessName}.\n` +
        `Invoice No.: ${sale.receiptNumber}\n` +
        `Date: ${formatDateTime(sale.createdAt, tz)}\n` +
        `Payment Status: ${statusLabel}\n\n` +
        `Items:\n${itemLines}\n\n` +
        `Total Amount: ${formatMoney(sale.grandTotal, currency)}\n` +
        `Total Paid: ${formatMoney(sale.paidTotal, currency)}\n` +
        `Balance Due: ${formatMoney(sale.balanceDue, currency)}\n` +
        (invoiceLink ? `\nView Invoice: ${invoiceLink}\n` : '')
    );
    setNotificationSale(sale);
  };

  const handlePrintInvoiceAction = async (sale: Sale) => {
    let targetSale = sale;
    if (canReprint) {
      try {
        const res = await apiFetch<{ data: Sale }>(`/sales/${sale.id}/reprint`, { method: 'POST' });
        targetSale = { ...sale, reprintCount: res.data.reprintCount };
        await loadData();
      } catch {
        // Still allow printing invoice view cleanly
      }
    }
    setDocModal({ sale: targetSale, docType: 'invoice', autoPrint: true });
  };

  const openReturnModal = (sale: Sale) => {
    const initial: Record<string, { qty: string; condition: 'sellable' | 'damaged' }> = {};
    sale.items.forEach((item) => {
      const rem = Math.max(0, Number(item.quantity) - Number(item.returnedQty));
      initial[item.id] = { qty: rem > 0 ? '0' : '0', condition: 'sellable' };
    });
    setReturnLines(initial);
    setReturnReason('');
    setRefundMethod('cash');
    setReturnTargetSale(sale);
  };

  const handleProcessReturn = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!returnTargetSale) return;
    const positiveEntries = Object.entries(returnLines).filter(([, val]) => Number(val.qty) > 0);
    for (const [saleItemId, val] of positiveEntries) {
      const item = returnTargetSale.items.find((i) => i.id === saleItemId);
      if (item?.allowDecimalQuantity === false && !isWholeNumberQty(val.qty)) {
        showToast(`"${item.productName}" does not allow decimal quantities. Enter a whole number.`, 'error');
        return;
      }
    }
    const selectedItems = positiveEntries.map(([saleItemId, val]) => {
      const item = returnTargetSale.items.find((i) => i.id === saleItemId);
      const allowDec = item?.allowDecimalQuantity !== false;
      return {
        saleItemId,
        quantity: allowDec ? Number(val.qty).toFixed(2) : String(Math.round(Number(val.qty))),
        condition: val.condition,
      };
    });

    if (selectedItems.length === 0) {
      showToast('Enter a positive return quantity for at least one item.', 'error');
      return;
    }

    setSubmittingReturn(true);
    try {
      const res = await apiFetch<{
        data: { refundAmount: string; creditSettled?: string };
      }>(`/sales/${returnTargetSale.id}/returns`, {
        method: 'POST',
        body: JSON.stringify({
          reason: returnReason,
          refundMethod,
          items: selectedItems,
        }),
      });
      const creditCleared = Number(res.data?.creditSettled || 0);
      const netRefund = Number(res.data?.refundAmount || 0);
      showToast(
        creditCleared > 0.005
          ? `Return processed: ${formatMoney(creditCleared, currency)} settled credit, ${formatMoney(
              netRefund,
              currency
            )} refunded.`
          : 'Return processed and stock disposition updated.'
      );
      setReturnTargetSale(null);
      await Promise.all([loadData(), refreshSession()]);
    } catch (err: unknown) {
      showToast((err as Error)?.message || 'Failed to process return.', 'error');
    } finally {
      setSubmittingReturn(false);
    }
  };

  const handleAddSalePayment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!paymentTargetSale) return;
    const amount = Number(salePaymentAmount);
    const outstanding = Number(paymentTargetSale.balanceDue || 0);
    if (!Number.isFinite(amount) || amount <= 0 || amount > outstanding + 0.005) {
      showToast(`Enter an amount above zero and not more than ${formatMoney(outstanding, currency)}.`, 'error');
      return;
    }
    setSubmittingSalePayment(true);
    try {
      await apiFetch(`/sales/${paymentTargetSale.id}/payments`, {
        method: 'POST',
        body: JSON.stringify({ amount, method: salePaymentMethod, providerReference: salePaymentReference.trim() || null }),
      });
      showToast('Payment added to the invoice successfully.');
      setPaymentTargetSale(null);
      setSalePaymentAmount('');
      setSalePaymentReference('');
      setSalePaymentMethod('cash');
      await loadData();
    } catch (err: unknown) {
      showToast((err as Error)?.message || 'Failed to add payment.', 'error');
    } finally {
      setSubmittingSalePayment(false);
    }
  };
  const handleActionTriggerClick = (e: React.MouseEvent<HTMLButtonElement>, sale: Sale) => {
    e.stopPropagation();
    if (openActionMenu?.sale.id === sale.id) {
      setOpenActionMenu(null);
      return;
    }
    const rect = e.currentTarget.getBoundingClientRect();
    const spaceBelow = window.innerHeight - rect.bottom;
    const openUpward = spaceBelow < 430 && rect.top > 430;
    setOpenActionMenu({
      sale,
      top: openUpward ? rect.top - 4 : rect.bottom + 4,
      left: Math.min(rect.left, window.innerWidth - 235),
      openUpward,
    });
  };

  const paginationItems = useMemo(() => {
    if (totalPages <= 7) {
      return Array.from({ length: totalPages }, (_, i) => i + 1);
    }
    const pages: Array<number | 'ellipsis-left' | 'ellipsis-right'> = [1];
    const windowStart = Math.max(2, safePage - 1);
    const windowEnd = Math.min(totalPages - 1, safePage + 1);
    if (windowStart > 2) pages.push('ellipsis-left');
    for (let p = windowStart; p <= windowEnd; p++) pages.push(p);
    if (windowEnd < totalPages - 1) pages.push('ellipsis-right');
    pages.push(totalPages);
    return pages;
  }, [totalPages, safePage]);

  // Footer alignment computation so Total row lines up cleanly under visible columns
  const footerCells = useMemo(() => {
    const summaryKeys = new Set<ColumnKey>([
      'paymentStatus',
      'totalAmount',
      'totalPaid',
      'sellDue',
      'sellReturnDue',
      'totalItems',
      'profitMargin',
    ]);
    const firstSummaryIdx = activeColumns.findIndex((c) => summaryKeys.has(c.key));
    if (firstSummaryIdx <= 0) {
      return {
        labelSpan: 0,
        trailingCols: activeColumns,
      };
    }
    return {
      labelSpan: firstSummaryIdx,
      trailingCols: activeColumns.slice(firstSummaryIdx),
    };
  }, [activeColumns]);

  return (
    <div className="space-y-4">
      {/* Page Header */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex flex-wrap items-baseline gap-3">
          <h2 className="text-xl font-display font-bold text-slate-900">
            {tab === 'sales' ? 'Sales' : 'Returns & Refunds'}
          </h2>
          {tab === 'sales' && (
            <span className="text-sm font-normal text-slate-500 tabular-nums">
              {headerDateRangeLabel}
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-3">
          {tab === 'sales' && !canEditSale && (
            <span
              className="inline-flex items-center gap-1.5 text-xs text-slate-500"
              title="Ask the business owner to grant Sale Editing permission in Users & Roles"
            >
              <Lock className="w-3.5 h-3.5 text-slate-400" />
              Sale editing requires Owner authorization
            </span>
          )}
          <div className="inline-flex items-center gap-1 p-1 bg-slate-200/70 rounded-lg">
            <button
              type="button"
              onClick={() => setTab('sales')}
              className={`px-3.5 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 ${
                tab === 'sales'
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Sales History ({sales.length})
            </button>
            <button
              type="button"
              onClick={() => setTab('returns')}
              className={`px-3.5 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 ${
                tab === 'returns'
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Returns &amp; Refunds ({returns.length})
            </button>
          </div>
        </div>
      </div>

      {tab === 'sales' ? (
        <>
          {/* Collapsible Filters Card */}
          <div className="bg-white border border-slate-200 rounded-xl shadow-xs">
            <button
              type="button"
              onClick={() => setFiltersOpen((o) => !o)}
              className="w-full flex items-center justify-between px-4 py-3 text-left hover:bg-slate-50/70 rounded-xl transition-colors"
            >
              <span className="inline-flex items-center gap-2.5">
                <span className="inline-flex items-center justify-center w-7 h-7 rounded-md bg-emerald-50 text-emerald-700 border border-emerald-200/70">
                  <Filter className="w-3.5 h-3.5" />
                </span>
                <span className="text-sm font-semibold text-slate-800">Filters</span>
                {activeFilterCount > 0 && (
                  <span className="text-xs font-medium text-emerald-700">
                    · {activeFilterCount} active
                  </span>
                )}
              </span>
              {filtersOpen ? (
                <ChevronUp className="w-4 h-4 text-emerald-700" />
              ) : (
                <ChevronDown className="w-4 h-4 text-emerald-700" />
              )}
            </button>

            {filtersOpen && (
              <div className="px-4 pb-4 pt-2 border-t border-slate-100 space-y-3">
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                  <div>
                    <label className="block text-[11px] font-medium text-slate-600 mb-1">
                      Date From
                    </label>
                    <input
                      type="date"
                      value={dateFrom}
                      onChange={(e) => setDateFrom(e.target.value)}
                      className="w-full px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-md"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-medium text-slate-600 mb-1">
                      Date To
                    </label>
                    <input
                      type="date"
                      value={dateTo}
                      onChange={(e) => setDateTo(e.target.value)}
                      className="w-full px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-md"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-medium text-slate-600 mb-1">
                      Location
                    </label>
                    <select
                      value={branchFilter}
                      onChange={(e) => setBranchFilter(e.target.value)}
                      className="w-full px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-md"
                    >
                      <option value="">All Locations</option>
                      {branches.map((b) => (
                        <option key={b.id} value={b.id}>
                          {b.name} ({b.code})
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-[11px] font-medium text-slate-600 mb-1">
                      Customer
                    </label>
                    <select
                      value={customerFilter}
                      onChange={(e) => setCustomerFilter(e.target.value)}
                      className="w-full px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-md"
                    >
                      <option value="">All Customers</option>
                      <option value="__walkin__">Walk-in Customer</option>
                      {filterOptions.customers.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-[11px] font-medium text-slate-600 mb-1">
                      Payment Status
                    </label>
                    <select
                      value={paymentStatusFilter}
                      onChange={(e) =>
                        setPaymentStatusFilter(e.target.value as '' | PaymentStatusKey)
                      }
                      className="w-full px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-md"
                    >
                      <option value="">All Statuses</option>
                      <option value="paid">Paid</option>
                      <option value="partial">Partial</option>
                      <option value="due">Due</option>
                      <option value="returned">Returned</option>
                      <option value="voided">Voided</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-[11px] font-medium text-slate-600 mb-1">
                      Payment Method
                    </label>
                    <select
                      value={paymentMethodFilter}
                      onChange={(e) => setPaymentMethodFilter(e.target.value)}
                      className="w-full px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-md"
                    >
                      <option value="">All Methods</option>
                      <option value="cash">Cash</option>
                            <option value="card">Card</option>
                      <option value="bank_transfer">Bank Transfer</option>
                      <option value="credit">Credit</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-[11px] font-medium text-slate-600 mb-1">
                      Added By
                    </label>
                    <select
                      value={addedByFilter}
                      onChange={(e) => setAddedByFilter(e.target.value)}
                      className="w-full px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-md"
                    >
                      <option value="">All Staff</option>
                      {filterOptions.staff.map((name) => (
                        <option key={name} value={name}>
                          {name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="flex items-end gap-2 flex-wrap">
                    <button
                      type="button"
                      onClick={() => applyDatePreset('today')}
                      className="px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-md whitespace-nowrap"
                    >
                      Today
                    </button>
                    <button
                      type="button"
                      onClick={() => applyDatePreset('last30')}
                      className="px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-md whitespace-nowrap"
                    >
                      Last 30 Days
                    </button>
                    <button
                      type="button"
                      onClick={handleResetFilters}
                      className="px-2.5 py-1.5 text-xs font-medium text-slate-700 border border-slate-300 hover:bg-slate-50 rounded-md whitespace-nowrap"
                    >
                      Reset
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* All Sales DataTable Card */}
          <div className="bg-white border border-slate-200 rounded-xl shadow-xs">
            {/* Card Title Row */}
            <div className="flex items-center justify-between px-4 pt-4 pb-3">
              <h3 className="text-base font-semibold text-slate-800">All sales</h3>
              {canSell && onNavigate && (
                <button
                  type="button"
                  onClick={() => onNavigate('pos')}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-emerald-700 hover:bg-emerald-800 rounded-lg transition-colors whitespace-nowrap shrink-0"
                >
                  <Plus className="w-4 h-4" />
                  Add
                </button>
              )}
            </div>

            {/* Table Controls Row */}
            <div className="px-4 pb-3 flex flex-wrap items-center justify-between gap-3">
              {/* Show N entries */}
              <div className="flex items-center gap-2 text-xs text-slate-600">
                <span>Show</span>
                <select
                  value={pageSize}
                  onChange={(e) => setPageSize(Number(e.target.value))}
                  className="px-2 py-1 text-xs bg-white border border-slate-300 rounded-md text-slate-800"
                >
                  <option value={10}>10</option>
                  <option value={25}>25</option>
                  <option value={50}>50</option>
                  <option value={100}>100</option>
                </select>
                <span>entries</span>
              </div>

              {/* Export & Column Visibility Buttons */}
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={handleExportCsv}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 whitespace-nowrap"
                >
                  <FileText className="w-3.5 h-3.5 text-slate-500" />
                  Export CSV
                </button>
                <button
                  type="button"
                  onClick={handleExportExcel}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 whitespace-nowrap"
                >
                  <FileSpreadsheet className="w-3.5 h-3.5 text-slate-500" />
                  Export Excel
                </button>
                <button
                  type="button"
                  onClick={handlePrintTable}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 whitespace-nowrap"
                >
                  <Printer className="w-3.5 h-3.5 text-slate-500" />
                  Print
                </button>

                {/* Column Visibility Popover */}
                <div className="relative" ref={columnMenuRef}>
                  <button
                    type="button"
                    onClick={() => setColumnMenuOpen((o) => !o)}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 whitespace-nowrap"
                  >
                    <Columns className="w-3.5 h-3.5 text-slate-500" />
                    Column visibility
                  </button>
                  {columnMenuOpen && (
                    <div className="absolute left-0 mt-1.5 z-30 w-52 bg-white border border-slate-200 rounded-lg shadow-lg py-1.5">
                      <div className="px-3 py-1 flex items-center justify-between border-b border-slate-100">
                        <span className="text-[11px] font-semibold text-slate-700">
                          Visible Columns
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            setVisibleColumns({
                              action: true,
                              date: true,
                              invoiceNo: true,
                              customerName: true,
                              contactNumber: true,
                              location: true,
                              paymentStatus: true,
                              paymentMethod: true,
                              totalAmount: true,
                              totalPaid: true,
                              sellDue: true,
                              sellReturnDue: true,
                              totalItems: true,
                              addedBy: true,
                              sellNote: true,
                              profitMargin: canSeeFinancials,
                            })
                          }
                          className="text-[11px] font-medium text-sky-700 hover:underline"
                        >
                          Show all
                        </button>
                      </div>
                      <div className="max-h-72 overflow-y-auto py-1">
                        {ALL_COLUMNS.filter((c) => !c.financialOnly || canSeeFinancials).map(
                          (col) => (
                            <label
                              key={col.key}
                              className="flex items-center gap-2 px-3 py-1.5 text-xs text-slate-700 hover:bg-slate-50 cursor-pointer"
                            >
                              <input
                                type="checkbox"
                                checked={visibleColumns[col.key]}
                                onChange={(e) => {
                                  const checked = e.target.checked;
                                  setVisibleColumns((prev) => ({ ...prev, [col.key]: checked }));
                                }}
                                className="rounded border-slate-300 text-emerald-700"
                              />
                              <span>{col.label}</span>
                            </label>
                          )
                        )}
                      </div>
                    </div>
                  )}
                </div>

                <button
                  type="button"
                  onClick={handleExportPdf}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 whitespace-nowrap"
                >
                  <FileDown className="w-3.5 h-3.5 text-slate-500" />
                  Export PDF
                </button>
              </div>

              {/* Search Input */}
              <div className="relative w-full sm:w-64">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search invoice, customer, phone..."
                  className="w-full pl-8 pr-7 py-1.5 text-xs bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-emerald-600/20 focus:border-emerald-600"
                />
                {search && (
                  <button
                    type="button"
                    onClick={() => setSearch('')}
                    aria-label="Clear search"
                    className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            </div>

            {/* Table Area */}
            {loading ? (
              <div className="p-10 text-center text-sm text-slate-500 border-t border-slate-200">
                Loading sales records...
              </div>
            ) : (
              <div className="overflow-x-auto border-t border-slate-200">
                <table className="w-full text-left text-xs border-collapse">
                  <thead>
                    <tr className="bg-slate-50 border-b border-slate-200 text-slate-700">
                      {activeColumns.map((col) => {
                        const isSorted = col.sortKey && sortKey === col.sortKey;
                        return (
                          <th
                            key={col.key}
                            className={`px-3 py-2.5 font-semibold whitespace-nowrap border-r border-slate-200/70 last:border-r-0 ${
                              col.align === 'right' ? 'text-right' : 'text-left'
                            }`}
                          >
                            {col.sortKey ? (
                              <button
                                type="button"
                                onClick={() => handleSort(col.sortKey)}
                                className={`inline-flex items-center gap-1 hover:text-slate-900 ${
                                  col.align === 'right' ? 'flex-row-reverse' : ''
                                }`}
                              >
                                <span>{col.label}</span>
                                {isSorted ? (
                                  sortDir === 'asc' ? (
                                    <ArrowUp className="w-3 h-3 text-emerald-700" />
                                  ) : (
                                    <ArrowDown className="w-3 h-3 text-emerald-700" />
                                  )
                                ) : (
                                  <ArrowUpDown className="w-3 h-3 text-slate-300" />
                                )}
                              </button>
                            ) : (
                              <span>{col.label}</span>
                            )}
                          </th>
                        );
                      })}
                    </tr>
                  </thead>

                  <tbody className="divide-y divide-slate-200/80">
                    {paginatedSales.length === 0 ? (
                      <tr>
                        <td
                          colSpan={Math.max(1, activeColumns.length)}
                          className="px-4 py-10 text-center text-slate-500"
                        >
                          <div className="space-y-2">
                            <p className="text-sm font-medium text-slate-700">
                              No sales match your current filters.
                            </p>
                            {activeFilterCount > 0 || search ? (
                              <button
                                type="button"
                                onClick={handleResetFilters}
                                className="px-3 py-1.5 text-xs font-medium text-emerald-700 border border-emerald-300 rounded-md hover:bg-emerald-50"
                              >
                                Clear all filters
                              </button>
                            ) : null}
                          </div>
                        </td>
                      </tr>
                    ) : (
                      paginatedSales.map((s) => {
                        const { dateStr, timeStr } = formatTableDateTime(s.createdAt, tz);
                        const paymentStatus = getPaymentStatus(s);
                        const paymentMethod = getPaymentMethodSummary(s);
                        const totalQty = getTotalItemsQty(s);
                        const margin = canSeeFinancials ? getSaleMarginMetrics(s) : null;

                        return (
                          <tr key={s.id} className="hover:bg-slate-50/90 align-top">
                            {activeColumns.map((col) => {
                              switch (col.key) {
                                case 'action':
                                  return (
                                    <td
                                      key={col.key}
                                      className="px-3 py-2.5 whitespace-nowrap border-r border-slate-100"
                                    >
                                      <button
                                        type="button"
                                        data-action-trigger="true"
                                        onClick={(e) => handleActionTriggerClick(e, s)}
                                        className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-sky-700 bg-white border border-sky-400 rounded hover:bg-sky-50 transition-colors"
                                      >
                                        Actions
                                        <ChevronDown className="w-3 h-3" />
                                      </button>
                                    </td>
                                  );
                                case 'date':
                                  return (
                                    <td
                                      key={col.key}
                                      className="px-3 py-2.5 whitespace-nowrap tabular-nums text-slate-700 border-r border-slate-100"
                                    >
                                      <div>{dateStr}</div>
                                      <div className="text-[11px] text-slate-500">{timeStr}</div>
                                    </td>
                                  );
                                case 'invoiceNo':
                                  return (
                                    <td
                                      key={col.key}
                                      className="px-3 py-2.5 whitespace-nowrap font-mono font-semibold text-slate-900 border-r border-slate-100"
                                    >
                                      {s.receiptNumber}
                                    </td>
                                  );
                                case 'customerName':
                                  return (
                                    <td
                                      key={col.key}
                                      className="px-3 py-2.5 min-w-[150px] text-slate-900 font-medium border-r border-slate-100"
                                    >
                                      {s.customer?.name || 'Walk-in Customer'}
                                    </td>
                                  );
                                case 'contactNumber':
                                  return (
                                    <td
                                      key={col.key}
                                      className="px-3 py-2.5 whitespace-nowrap tabular-nums text-slate-600 border-r border-slate-100"
                                    >
                                      {s.customer?.phone || '-'}
                                    </td>
                                  );
                                case 'location':
                                  return (
                                    <td
                                      key={col.key}
                                      className="px-3 py-2.5 whitespace-nowrap text-slate-700 border-r border-slate-100"
                                    >
                                      {s.branch?.name || s.branch?.code || '-'}
                                    </td>
                                  );
                                case 'paymentStatus':
                                  return (
                                    <td
                                      key={col.key}
                                      className="px-3 py-2.5 whitespace-nowrap border-r border-slate-100"
                                    >
                                      <span
                                        className={`inline-block px-2 py-0.5 text-[11px] font-semibold rounded ${paymentStatus.badgeClass}`}
                                      >
                                        {paymentStatus.label}
                                      </span>
                                    </td>
                                  );
                                case 'paymentMethod':
                                  return (
                                    <td
                                      key={col.key}
                                      className="px-3 py-2.5 whitespace-nowrap text-slate-700 border-r border-slate-100"
                                    >
                                      {paymentMethod}
                                    </td>
                                  );
                                case 'totalAmount':
                                  return (
                                    <td
                                      key={col.key}
                                      className="px-3 py-2.5 whitespace-nowrap text-right font-mono tabular-nums font-semibold text-slate-900 border-r border-slate-100"
                                    >
                                      {formatMoney(s.grandTotal, currency)}
                                    </td>
                                  );
                                case 'totalPaid':
                                  return (
                                    <td
                                      key={col.key}
                                      className="px-3 py-2.5 whitespace-nowrap text-right font-mono tabular-nums text-slate-800 border-r border-slate-100"
                                    >
                                      {formatMoney(s.paidTotal, currency)}
                                    </td>
                                  );
                                case 'sellDue':
                                  return (
                                    <td
                                      key={col.key}
                                      className={`px-3 py-2.5 whitespace-nowrap text-right font-mono tabular-nums border-r border-slate-100 ${
                                        Number(s.balanceDue) > 0.005
                                          ? 'text-orange-700 font-semibold'
                                          : 'text-slate-600'
                                      }`}
                                    >
                                      {formatMoney(s.balanceDue, currency)}
                                    </td>
                                  );
                                case 'sellReturnDue':
                                  return (
                                    <td
                                      key={col.key}
                                      className={`px-3 py-2.5 whitespace-nowrap text-right font-mono tabular-nums border-r border-slate-100 ${
                                        Number(s.returnDue || 0) > 0.005
                                          ? 'text-red-700 font-semibold'
                                          : 'text-slate-500'
                                      }`}
                                    >
                                      {Number(s.returnDue || 0) > 0.005
                                        ? formatMoney(s.returnDue, currency)
                                        : ''}
                                    </td>
                                  );
                                case 'totalItems':
                                  return (
                                    <td
                                      key={col.key}
                                      className="px-3 py-2.5 whitespace-nowrap text-right font-mono tabular-nums text-slate-800 border-r border-slate-100"
                                    >
                                      {formatQty(totalQty, 2)}
                                    </td>
                                  );
                                case 'addedBy':
                                  return (
                                    <td
                                      key={col.key}
                                      className="px-3 py-2.5 whitespace-nowrap text-slate-700 border-r border-slate-100"
                                    >
                                      {getAddedByLabel(s)}
                                    </td>
                                  );
                                case 'sellNote':
                                  return (
                                    <td
                                      key={col.key}
                                      className="px-3 py-2.5 min-w-[140px] max-w-[240px] text-slate-600 border-r border-slate-100 truncate"
                                      title={s.notes || ''}
                                    >
                                      {s.notes || ''}
                                    </td>
                                  );
                                case 'profitMargin': {
                                  if (!margin) return <td key={col.key} />;
                                  const isNeg = margin.profit < -0.005;
                                  return (
                                    <td
                                      key={col.key}
                                      className={`px-3 py-2.5 whitespace-nowrap text-right font-mono tabular-nums text-[11px] font-semibold ${
                                        isNeg ? 'text-red-700' : 'text-emerald-700'
                                      }`}
                                      title={`Net COGS: ${formatMoney(margin.cogs, currency)}`}
                                    >
                                      {margin.marginPct.toFixed(2)}% ({formatMoney(margin.profit, currency)})
                                    </td>
                                  );
                                }
                                default:
                                  return <td key={col.key} />;
                              }
                            })}
                          </tr>
                        );
                      })
                    )}
                  </tbody>

                  {sortedSales.length > 0 && (
                    <tfoot>
                      <tr className="bg-slate-200/80 border-t border-slate-300 text-slate-900 font-semibold">
                        {footerCells.labelSpan > 0 && (
                          <td
                            colSpan={footerCells.labelSpan}
                            className="px-3 py-3 text-center text-xs font-bold border-r border-slate-300/70"
                          >
                            Total:
                          </td>
                        )}
                        {footerCells.trailingCols.map((col, idx) => {
                          const showLabelInline = footerCells.labelSpan === 0 && idx === 0;
                          switch (col.key) {
                            case 'paymentStatus':
                              return (
                                <td
                                  key={col.key}
                                  className="px-3 py-3 whitespace-nowrap text-xs border-r border-slate-300/70"
                                >
                                  {showLabelInline ? 'Total: ' : ''}
                                  {filteredTotals.statusBreakdown || '-'}
                                </td>
                              );
                            case 'totalAmount':
                              return (
                                <td
                                  key={col.key}
                                  className="px-3 py-3 whitespace-nowrap text-right font-mono tabular-nums text-xs border-r border-slate-300/70"
                                >
                                  {formatMoney(filteredTotals.totalAmount, currency)}
                                </td>
                              );
                            case 'totalPaid':
                              return (
                                <td
                                  key={col.key}
                                  className="px-3 py-3 whitespace-nowrap text-right font-mono tabular-nums text-xs border-r border-slate-300/70"
                                >
                                  {formatMoney(filteredTotals.totalPaid, currency)}
                                </td>
                              );
                            case 'sellDue':
                              return (
                                <td
                                  key={col.key}
                                  className="px-3 py-3 whitespace-nowrap text-right font-mono tabular-nums text-xs border-r border-slate-300/70"
                                >
                                  {formatMoney(filteredTotals.totalDue, currency)}
                                </td>
                              );
                            case 'sellReturnDue':
                              return (
                                <td
                                  key={col.key}
                                  className="px-3 py-3 whitespace-nowrap text-right font-mono tabular-nums text-xs border-r border-slate-300/70"
                                >
                                  {formatMoney(filteredTotals.totalReturnDue, currency)}
                                </td>
                              );
                            case 'totalItems':
                              return (
                                <td
                                  key={col.key}
                                  className="px-3 py-3 whitespace-nowrap text-right font-mono tabular-nums text-xs border-r border-slate-300/70"
                                >
                                  {formatQty(filteredTotals.totalItems, 2)}
                                </td>
                              );
                            case 'profitMargin':
                              return (
                                <td
                                  key={col.key}
                                  className={`px-3 py-3 whitespace-nowrap text-right font-mono tabular-nums text-xs ${
                                    filteredTotals.totalProfit < -0.005
                                      ? 'text-red-700'
                                      : 'text-emerald-800'
                                  }`}
                                >
                                  {formatMoney(filteredTotals.totalProfit, currency)}
                                </td>
                              );
                            default:
                              return (
                                <td
                                  key={col.key}
                                  className="px-3 py-3 border-r border-slate-300/70 last:border-r-0"
                                >
                                  {showLabelInline ? 'Total:' : ''}
                                </td>
                              );
                          }
                        })}
                      </tr>
                    </tfoot>
                  )}
                </table>
              </div>
            )}

            {/* Pagination Footer */}
            <div className="px-4 py-3 border-t border-slate-200 flex flex-wrap items-center justify-between gap-3 text-xs text-slate-600">
              <div className="tabular-nums">
                Showing {totalEntries === 0 ? 0 : startIndex + 1} to {endIndex} of {totalEntries}{' '}
                entries
              </div>
              <div className="inline-flex items-center border border-slate-300 rounded-md overflow-hidden bg-white">
                <button
                  type="button"
                  disabled={safePage <= 1}
                  onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                  className="px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40 disabled:cursor-not-allowed border-r border-slate-300"
                >
                  Previous
                </button>
                {paginationItems.map((item) =>
                  typeof item === 'string' ? (
                    <span
                      key={item}
                      className="px-2.5 py-1.5 text-xs text-slate-400 border-r border-slate-300"
                    >
                      ...
                    </span>
                  ) : (
                    <button
                      key={item}
                      type="button"
                      onClick={() => setCurrentPage(item)}
                      className={`px-3 py-1.5 text-xs font-medium tabular-nums border-r border-slate-300 transition-colors ${
                        item === safePage
                          ? 'bg-sky-600 text-white font-semibold'
                          : 'text-slate-700 hover:bg-slate-50'
                      }`}
                    >
                      {item}
                    </button>
                  )
                )}
                <button
                  type="button"
                  disabled={safePage >= totalPages}
                  onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
                  className="px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  Next
                </button>
              </div>
            </div>
          </div>

          {/* Offscreen Printable Table for Print Button */}
          <div className="fixed -left-[99999px] top-0 pointer-events-none" aria-hidden="true">
            <div id="sales-history-printable-table" className="p-4 bg-white text-slate-900">
              <div className="flex items-baseline justify-between mb-3 border-b border-slate-300 pb-2">
                <div>
                  <h1 className="text-base font-bold">{activeTenant?.name || 'All Sales'}</h1>
                  <p className="text-xs text-slate-600">Sales History · {headerDateRangeLabel}</p>
                </div>
                <p className="text-xs text-slate-600">Total Entries: {sortedSales.length}</p>
              </div>
              <table className="w-full text-left text-[10px] border-collapse border border-slate-300">
                <thead>
                  <tr className="bg-slate-100 border-b border-slate-300">
                    {dataColumnsForExport.map((col) => (
                      <th
                        key={col.key}
                        className={`px-2 py-1.5 font-semibold border border-slate-300 ${
                          col.align === 'right' ? 'text-right' : 'text-left'
                        }`}
                      >
                        {col.label}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {sortedSales.map((s) => (
                    <tr key={s.id} className="border-b border-slate-200">
                      {dataColumnsForExport.map((col) => (
                        <td
                          key={col.key}
                          className={`px-2 py-1 border border-slate-200 ${
                            col.align === 'right' ? 'text-right font-mono' : 'text-left'
                          }`}
                        >
                          {getCellTextForExport(s, col.key)}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
              <div className="mt-3 text-xs font-semibold flex flex-wrap gap-6">
                <span>Total Amount: {formatMoney(filteredTotals.totalAmount, currency)}</span>
                <span>Total Paid: {formatMoney(filteredTotals.totalPaid, currency)}</span>
                <span>Sell Due: {formatMoney(filteredTotals.totalDue, currency)}</span>
                <span>Sell Return Due: {formatMoney(filteredTotals.totalReturnDue, currency)}</span>
              </div>
            </div>
          </div>
        </>
      ) : (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs border-collapse">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-slate-500">
                  <th className="px-4 py-3 font-medium">Return #</th>
                  <th className="px-4 py-3 font-medium">Original Receipt</th>
                  <th className="px-4 py-3 font-medium">Items &amp; Disposition</th>
                  <th className="px-4 py-3 font-medium">Reason</th>
                  <th className="px-4 py-3 font-medium">Refund Method</th>
                  <th className="px-4 py-3 font-medium text-right">Refund Amount</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {returns.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="px-4 py-8 text-center text-slate-500">
                      No returns recorded yet. Initiate a return from Sales History.
                    </td>
                  </tr>
                ) : (
                  returns.map((r) => (
                    <tr key={r.id} className="hover:bg-slate-50">
                      <td className="px-4 py-3 font-mono font-semibold text-slate-900">
                        {r.returnNumber}
                        <div className="text-[11px] font-normal text-slate-500">
                          {formatDateTime(r.createdAt, tz)}
                        </div>
                      </td>
                      <td className="px-4 py-3 font-mono text-slate-700">
                        {r.originalSale?.receiptNumber || '-'}
                      </td>
                      <td className="px-4 py-3 space-y-1">
                        {r.items.map((i) => (
                          <div key={i.id}>
                            <span className="font-medium text-slate-900">{i.product?.name}</span>{' '}
                            <span className="font-mono text-slate-600">
                              × {formatQty(i.quantity, 2)} ({i.condition} → {i.disposition})
                            </span>
                          </div>
                        ))}
                      </td>
                      <td className="px-4 py-3 text-slate-700">{r.reason}</td>
                      <td className="px-4 py-3 uppercase text-slate-700">
                        {r.refundMethod.replace('_', ' ')}
                      </td>
                      <td className="px-4 py-3 text-right font-mono font-semibold text-red-700">
                        <div>{formatMoney(r.refundAmount, currency)}</div>
                        {Number(r.creditSettled || 0) > 0.005 && (
                          <div className="text-[11px] font-normal text-slate-500">
                            Value: {formatMoney(r.returnItemsTotal || r.refundAmount, currency)} · Credit
                            cleared: {formatMoney(r.creditSettled, currency)}
                          </div>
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

      {/* Fixed Row Actions Popover Menu */}
      {openActionMenu && (
        <div
          ref={actionMenuRef}
          style={{
            position: 'fixed',
            left: `${openActionMenu.left}px`,
            ...(openActionMenu.openUpward
              ? { bottom: `${window.innerHeight - openActionMenu.top}px` }
              : { top: `${openActionMenu.top}px` }),
          }}
          className="z-50 w-56 bg-white border border-slate-200 rounded-lg shadow-xl py-1.5"
        >
          <button
            type="button"
            onClick={async () => {
              const sale = openActionMenu.sale;
              setOpenActionMenu(null);
              try {
                // Load the authoritative sale record before opening the receipt so
                // item and payment details are never dependent on the list payload.
                const response = await apiFetch<{ data: Sale }>(`/sales/${sale.id}`);
                setReceiptSale(response.data);
                setIsReprint(false);
              } catch (err: unknown) {
                showToast((err as Error)?.message || 'Failed to load receipt details.', 'error');
              }
            }}
            className="w-full px-3.5 py-2 text-left text-xs font-medium text-slate-700 hover:bg-slate-50 flex items-center gap-2.5"
          >
            <Eye className="w-3.5 h-3.5 text-slate-500 shrink-0" />
            <span>View</span>
          </button>

          <button
            type="button"
            onClick={() => {
              const sale = openActionMenu.sale;
              setOpenActionMenu(null);
              setDocModal({ sale, docType: 'delivery_and_packing', autoPrint: true });
            }}
            className="w-full px-3.5 py-2 text-left text-xs font-medium text-slate-700 hover:bg-slate-50 flex items-center gap-2.5"
          >
            <Truck className="w-3.5 h-3.5 text-slate-500 shrink-0" />
            <span>Print Delivery + Packing Slip</span>
          </button>

          <button
            type="button"
            onClick={() => {
              const sale = openActionMenu.sale;
              setOpenActionMenu(null);
              void handlePrintInvoiceAction(sale);
            }}
            className="w-full px-3.5 py-2 text-left text-xs font-medium text-slate-700 hover:bg-slate-50 flex items-center gap-2.5"
          >
            <Printer className="w-3.5 h-3.5 text-slate-500 shrink-0" />
            <span>Print Invoice</span>
          </button>

          <button
            type="button"
            onClick={() => {
              const sale = openActionMenu.sale;
              setOpenActionMenu(null);
              setDocModal({ sale, docType: 'packing_slip', autoPrint: false });
            }}
            className="w-full px-3.5 py-2 text-left text-xs font-medium text-slate-700 hover:bg-slate-50 flex items-center gap-2.5"
          >
            <FileText className="w-3.5 h-3.5 text-slate-500 shrink-0" />
            <span>Packing Slip</span>
          </button>

          <button
            type="button"
            onClick={() => {
              const sale = openActionMenu.sale;
              setOpenActionMenu(null);
              setDocModal({ sale, docType: 'delivery_note', autoPrint: false });
            }}
            className="w-full px-3.5 py-2 text-left text-xs font-medium text-slate-700 hover:bg-slate-50 flex items-center gap-2.5"
          >
            <FileText className="w-3.5 h-3.5 text-slate-500 shrink-0" />
            <span>Delivery Note</span>
          </button>

          {canSell && ['completed', 'partially_returned'].includes(openActionMenu.sale.status) && Number(openActionMenu.sale.balanceDue || 0) > 0.005 && (
            <button
              type="button"
              onClick={() => {
                const sale = openActionMenu.sale;
                setOpenActionMenu(null);
                setPaymentTargetSale(sale);
                setSalePaymentAmount(Number(sale.balanceDue).toFixed(2));
                setSalePaymentMethod('cash');
                setSalePaymentReference('');
              }}
              className="w-full px-3.5 py-2 text-left text-xs font-semibold text-emerald-800 hover:bg-emerald-50 flex items-center gap-2.5"
            >
              <DollarSign className="w-3.5 h-3.5 text-emerald-700 shrink-0" />
              <span>Add Payment</span>
              <span className="ml-auto font-mono text-[10px]">{formatMoney(openActionMenu.sale.balanceDue, currency)}</span>
            </button>
          )}
          <div className="my-1 border-t border-slate-200" />

          {canEditSale && openActionMenu.sale.status === 'completed' && (
            <button
              type="button"
              onClick={() => {
                const sale = openActionMenu.sale;
                setOpenActionMenu(null);
                setEditTargetSale(sale);
              }}
              className="w-full px-3.5 py-2 text-left text-xs font-medium text-teal-800 hover:bg-teal-50 flex items-center gap-2.5"
            >
              <Edit3 className="w-3.5 h-3.5 text-teal-700 shrink-0" />
              <span>Edit Sale</span>
            </button>
          )}

          {canReturn &&
            openActionMenu.sale.status !== 'returned' &&
            openActionMenu.sale.status !== 'voided' && (
              <button
                type="button"
                onClick={() => {
                  const sale = openActionMenu.sale;
                  setOpenActionMenu(null);
                  openReturnModal(sale);
                }}
                className="w-full px-3.5 py-2 text-left text-xs font-medium text-slate-700 hover:bg-slate-50 flex items-center gap-2.5"
              >
                <RotateCcw className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                <span>Sell Return</span>
              </button>
            )}

          <button
            type="button"
            onClick={() => {
              const sale = openActionMenu.sale;
              setOpenActionMenu(null);
              openInvoiceUrlModal(sale);
            }}
            className="w-full px-3.5 py-2 text-left text-xs font-medium text-slate-700 hover:bg-slate-50 flex items-center gap-2.5"
          >
            <Link2 className="w-3.5 h-3.5 text-slate-500 shrink-0" />
            <span>Invoice URL</span>
          </button>

          <button
            type="button"
            onClick={() => {
              const sale = openActionMenu.sale;
              setOpenActionMenu(null);
              openNotificationModal(sale);
            }}
            className="w-full px-3.5 py-2 text-left text-xs font-medium text-slate-700 hover:bg-slate-50 flex items-center gap-2.5"
          >
            <Mail className="w-3.5 h-3.5 text-slate-500 shrink-0" />
            <span>New Sale Notification</span>
          </button>
        </div>
      )}

      {/* Return Processing Modal */}
      <Modal
        open={Boolean(returnTargetSale)}
        onClose={() => setReturnTargetSale(null)}
        title={`Process Return — ${returnTargetSale?.receiptNumber}`}
        subtitle="Specify returned quantities and condition (sellable items restock; damaged items quarantine)."
        maxWidth="max-w-2xl"
      >
        {returnTargetSale && (
          <form onSubmit={handleProcessReturn} className="space-y-4">
            <div className="border border-slate-200 rounded-lg overflow-hidden">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 border-b border-slate-200 text-slate-500">
                  <tr>
                    <th className="px-3 py-2 font-medium">Product</th>
                    <th className="px-3 py-2 font-medium text-right">Sold / Rem</th>
                    <th className="px-3 py-2 font-medium text-right">Return Qty</th>
                    <th className="px-3 py-2 font-medium">Condition &amp; Disposition</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {returnTargetSale.items.map((item) => {
                    const remaining = Math.max(0, Number(item.quantity) - Number(item.returnedQty));
                    const state = returnLines[item.id] || { qty: '0', condition: 'sellable' };
                    const allowDec = item.allowDecimalQuantity !== false;
                    return (
                      <tr key={item.id}>
                        <td className="px-3 py-2.5">
                          <div className="font-medium text-slate-900">{item.productName}</div>
                          <div className="text-[11px] text-slate-500">{item.unitName}</div>
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono">
                          {formatProductQty(item.quantity, allowDec)} / {formatProductQty(remaining, allowDec)}
                        </td>
                        <td className="px-3 py-2.5 text-right">
                          <input
                            type="number"
                            step={allowDec ? '0.01' : '1'}
                            min="0"
                            max={remaining}
                            disabled={remaining <= 0}
                            value={state.qty}
                            onChange={(e) =>
                              setReturnLines((prev) => ({
                                ...prev,
                                [item.id]: { ...state, qty: e.target.value },
                              }))
                            }
                            className="w-24 border border-slate-300 rounded px-2 py-1 text-right font-mono"
                          />
                        </td>
                        <td className="px-3 py-2.5">
                          <select
                            value={state.condition}
                            onChange={(e) =>
                              setReturnLines((prev) => ({
                                ...prev,
                                [item.id]: {
                                  ...state,
                                  condition: e.target.value as 'sellable' | 'damaged',
                                },
                              }))
                            }
                            className="border border-slate-300 rounded px-2 py-1 text-xs"
                          >
                            <option value="sellable">Sellable (Restock)</option>
                            <option value="damaged">Damaged (Quarantine)</option>
                          </select>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Refund Method
                </label>
                <select
                  value={refundMethod}
                  onChange={(e) => setRefundMethod(e.target.value)}
                  className="w-full border border-slate-300 rounded-lg px-3 py-2 text-xs"
                >
                  <option value="cash">Cash Refund</option>
                  <option value="mpesa">M-Pesa Reversal</option>
                  <option value="bank_transfer">Bank Transfer</option>
                  <option value="credit_note">Credit Note</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Mandatory Return Reason
                </label>
                <input
                  type="text"
                  required
                  value={returnReason}
                  onChange={(e) => setReturnReason(e.target.value)}
                  placeholder="e.g., Customer ordered wrong pipe diameter"
                  className="w-full border border-slate-300 rounded-lg px-3 py-2 text-xs"
                />
              </div>
            </div>

            {(() => {
              const grossLinesSum = returnTargetSale.items.reduce(
                (acc, i) => acc + Number(i.lineTotal || 0),
                0
              );
              const saleGrandTotal = Number(returnTargetSale.grandTotal || 0);
              const discountFactor =
                grossLinesSum > 0 && saleGrandTotal < grossLinesSum
                  ? saleGrandTotal / grossLinesSum
                  : 1;
              const selectedGrossReturn = returnTargetSale.items.reduce((acc, item) => {
                const qty = Math.max(0, Number(returnLines[item.id]?.qty || 0));
                const soldQty = Number(item.quantity || 0);
                if (qty <= 0 || soldQty <= 0) return acc;
                return acc + Number(item.lineTotal || 0) * (qty / soldQty) * discountFactor;
              }, 0);
              const saleBalanceDue = Math.max(0, Number(returnTargetSale.balanceDue || 0));
              const creditOffset = Math.min(saleBalanceDue, selectedGrossReturn);
              const netRefund = Math.max(0, selectedGrossReturn - creditOffset);
              const activeDrawerForSale = openShifts.find(
                (s) => s.branchId === returnTargetSale.branchId
              );
              const availableDrawerCash = activeDrawerForSale
                ? Math.max(0, Number(activeDrawerForSale.expectedCash || 0))
                : null;
              const exceedsDrawerCash =
                refundMethod === 'cash' &&
                availableDrawerCash !== null &&
                netRefund > availableDrawerCash + 0.005;

              return (
                <>
                  {(selectedGrossReturn > 0 || saleBalanceDue > 0) && (
                    <div className="bg-slate-50 border border-slate-200 rounded-lg p-3 text-xs space-y-1">
                      <div className="flex justify-between text-slate-600">
                        <span>Returned Items Value</span>
                        <span className="font-mono tabular-nums">
                          {formatMoney(selectedGrossReturn, currency)}
                        </span>
                      </div>
                      {saleBalanceDue > 0.005 && (
                        <div className="flex justify-between text-amber-800">
                          <span>
                            Applied to Unpaid Credit (Sale Due: {formatMoney(saleBalanceDue, currency)})
                          </span>
                          <span className="font-mono tabular-nums font-semibold">
                            -{formatMoney(creditOffset, currency)}
                          </span>
                        </div>
                      )}
                      <div className="flex justify-between text-slate-900 font-semibold border-t border-slate-200 pt-1">
                        <span>Net Refund Payable to Customer</span>
                        <span className="font-mono tabular-nums text-red-700">
                          {formatMoney(netRefund, currency)}
                        </span>
                      </div>
                      {refundMethod === 'cash' && availableDrawerCash !== null && (
                        <div className="flex justify-between text-[11px] text-slate-600 pt-1 border-t border-slate-200">
                          <span>Available Cash in Active Drawer</span>
                          <span className="font-mono font-semibold text-slate-900">
                            {formatMoney(availableDrawerCash, currency)}
                          </span>
                        </div>
                      )}
                    </div>
                  )}

                  {exceedsDrawerCash && (
                    <div className="p-3 bg-red-50 border border-red-200 rounded-lg text-xs text-red-800">
                      Insufficient cash in the active drawer ({formatMoney(availableDrawerCash!, currency)}) for a{' '}
                      {formatMoney(netRefund, currency)} cash refund. A cash drawer cannot go negative — switch Refund
                      Method to M-Pesa, Bank Transfer, or Credit Note.
                    </div>
                  )}

                  <div className="flex justify-end gap-3 pt-2">
                    <button
                      type="button"
                      onClick={() => setReturnTargetSale(null)}
                      className="px-4 py-2 text-xs font-medium text-slate-700 border border-slate-300 rounded-lg"
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      disabled={submittingReturn || exceedsDrawerCash}
                      className="px-4 py-2 text-xs font-semibold text-white bg-amber-700 hover:bg-amber-800 disabled:bg-slate-300 rounded-lg"
                    >
                      {submittingReturn ? 'Processing...' : 'Authorize & Complete Return'}
                    </button>
                  </div>
                </>
              );
            })()}
          </form>
        )}
      </Modal>

      <SaleDocumentModal
        sale={docModal?.sale || null}
        docType={docModal?.docType || null}
        autoPrint={docModal?.autoPrint || false}
        onClose={() => setDocModal(null)}
      />

      {/* Invoice URL Modal */}
      <Modal
        open={Boolean(invoiceUrlSale)}
        onClose={() => setInvoiceUrlSale(null)}
        title={`Invoice URL — ${invoiceUrlSale?.receiptNumber}`}
        subtitle="Share or open the direct link to this invoice."
        maxWidth="max-w-lg"
      >
        {invoiceUrlSale && (
          <div className="space-y-4">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Direct Invoice Link
              </label>
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  readOnly
                  value={getInvoiceShareUrl(invoiceUrlSale)}
                  onFocus={(e) => e.currentTarget.select()}
                  className="flex-1 px-3 py-2 text-xs font-mono bg-slate-50 border border-slate-300 rounded-lg text-slate-800"
                />
                <button
                  type="button"
                  onClick={() =>
                    handleCopyText(getInvoiceShareUrl(invoiceUrlSale), () => {
                      setCopiedUrl(true);
                      showToast('Invoice URL copied to clipboard.');
                    })
                  }
                  className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-white bg-emerald-700 hover:bg-emerald-800 rounded-lg whitespace-nowrap"
                >
                  {copiedUrl ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                  {copiedUrl ? 'Copied' : 'Copy URL'}
                </button>
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setInvoiceUrlSale(null)}
                className="px-4 py-2 text-xs font-medium text-slate-700 border border-slate-300 rounded-lg hover:bg-slate-50"
              >
                Close
              </button>
              <button
                type="button"
                onClick={() => {
                  const sale = invoiceUrlSale;
                  setInvoiceUrlSale(null);
                  setDocModal({ sale, docType: 'invoice', autoPrint: false });
                }}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-teal-700 hover:bg-teal-800 rounded-lg"
              >
                <Eye className="w-3.5 h-3.5" />
                View Invoice
              </button>
            </div>
          </div>
        )}
      </Modal>

      {/* New Sale Notification Modal */}
      <Modal
        open={Boolean(notificationSale)}
        onClose={() => setNotificationSale(null)}
        title={`New Sale Notification — ${notificationSale?.receiptNumber}`}
        subtitle={`Customer: ${notificationSale?.customer?.name || 'Walk-in Customer'}${
          notificationSale?.customer?.phone ? ` · ${notificationSale.customer.phone}` : ''
        }${notificationSale?.customer?.email ? ` · ${notificationSale.customer.email}` : ''}`}
        maxWidth="max-w-xl"
      >
        {notificationSale && (
          <div className="space-y-4">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Notification Subject
              </label>
              <input
                type="text"
                value={notificationSubject}
                onChange={(e) => setNotificationSubject(e.target.value)}
                className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-lg"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Message Content
              </label>
              <textarea
                rows={9}
                value={notificationMessage}
                onChange={(e) => setNotificationMessage(e.target.value)}
                className="w-full px-3 py-2 text-xs font-mono bg-white border border-slate-300 rounded-lg"
              />
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
              <button
                type="button"
                onClick={() =>
                  handleCopyText(`${notificationSubject}\n\n${notificationMessage}`, () => {
                    setCopiedNotification(true);
                    showToast('Sale notification copied to clipboard.');
                  })
                }
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 border border-slate-300 rounded-lg hover:bg-slate-50"
              >
                {copiedNotification ? (
                  <Check className="w-3.5 h-3.5 text-emerald-700" />
                ) : (
                  <Copy className="w-3.5 h-3.5 text-slate-500" />
                )}
                {copiedNotification ? 'Copied Message' : 'Copy Message'}
              </button>

              <div className="flex flex-wrap items-center gap-2">
                <a
                  href={`https://wa.me/${(notificationSale.customer?.phone || '').replace(
                    /[^\d]/g,
                    ''
                  )}?text=${encodeURIComponent(`${notificationSubject}\n\n${notificationMessage}`)}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-emerald-700 hover:bg-emerald-800 rounded-lg"
                >
                  Send via WhatsApp
                </a>
                <a
                  href={`mailto:${encodeURIComponent(
                    notificationSale.customer?.email || ''
                  )}?subject=${encodeURIComponent(notificationSubject)}&body=${encodeURIComponent(
                    notificationMessage
                  )}`}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-sky-700 hover:bg-sky-800 rounded-lg"
                >
                  <Mail className="w-3.5 h-3.5" />
                  Send via Email
                </a>
              </div>
            </div>
          </div>
        )}
      </Modal>

      {/* Quick invoice payment modal */}
      <Modal
        open={Boolean(paymentTargetSale)}
        onClose={() => { if (!submittingSalePayment) setPaymentTargetSale(null); }}
        title={`Add Payment — ${paymentTargetSale?.receiptNumber || ''}`}
        subtitle={`Customer: ${paymentTargetSale?.customer?.name || 'Walk-in Customer'}`}
        maxWidth="max-w-md"
      >
        {paymentTargetSale && (
          <form onSubmit={handleAddSalePayment} className="space-y-4">
            <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 space-y-2 text-xs">
              <div className="flex justify-between text-slate-600"><span>Invoice total</span><span className="font-mono">{formatMoney(paymentTargetSale.grandTotal, currency)}</span></div>
              <div className="flex justify-between text-slate-600"><span>Already paid</span><span className="font-mono">{formatMoney(paymentTargetSale.paidTotal, currency)}</span></div>
              <div className="flex justify-between border-t border-slate-200 pt-2 font-semibold text-amber-800"><span>Outstanding balance</span><span className="font-mono">{formatMoney(paymentTargetSale.balanceDue, currency)}</span></div>
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">Payment amount ({currency})</label>
              <input type="number" min="0.01" max={Number(paymentTargetSale.balanceDue)} step="0.01" required autoFocus value={salePaymentAmount} onChange={(e) => setSalePaymentAmount(e.target.value)} className="w-full rounded-lg border border-slate-300 px-3 py-2.5 text-sm font-mono" />
              <div className="mt-1 flex justify-between text-[11px] text-slate-500"><span>Partial or full payment accepted</span><button type="button" onClick={() => setSalePaymentAmount(Number(paymentTargetSale.balanceDue).toFixed(2))} className="font-semibold text-emerald-700 hover:underline">Pay full balance</button></div>
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">Payment method</label>
              <select value={salePaymentMethod} onChange={(e) => setSalePaymentMethod(e.target.value)} className="w-full rounded-lg border border-slate-300 px-3 py-2.5 text-xs">
                <option value="cash">Cash</option>
                <option value="card">Card</option>
                <option value="bank_transfer">Bank Transfer</option>
              </select>
              <p className="mt-1 text-[11px] text-slate-500">For M-Pesa, use the verified STK Push or incoming Paybill receipt workflow.</p>
            </div>
            {salePaymentMethod === 'bank_transfer' && (
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">Bank reference (optional)</label>
                <input type="text" value={salePaymentReference} onChange={(e) => setSalePaymentReference(e.target.value)} placeholder="Enter bank reference" className="w-full rounded-lg border border-slate-300 px-3 py-2.5 text-xs uppercase" />
              </div>
            )}
            <div className="flex justify-end gap-2 pt-1">
              <button type="button" disabled={submittingSalePayment} onClick={() => setPaymentTargetSale(null)} className="rounded-lg border border-slate-300 px-4 py-2 text-xs font-medium text-slate-700 disabled:opacity-50">Cancel</button>
              <button type="submit" disabled={submittingSalePayment || !salePaymentAmount || Number(salePaymentAmount) <= 0 || Number(salePaymentAmount) > Number(paymentTargetSale.balanceDue) + 0.005} className="rounded-lg bg-emerald-700 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-800 disabled:cursor-not-allowed disabled:bg-slate-300">{submittingSalePayment ? 'Saving...' : 'Save Payment'}</button>
            </div>
          </form>
        )}
      </Modal>

      <EditSaleModal
        sale={editTargetSale}
        onClose={() => setEditTargetSale(null)}
        onSaved={async () => {
          await loadData();
        }}
      />

      <ReceiptModal
        sale={receiptSale}
        isReprint={isReprint}
        onClose={() => setReceiptSale(null)}
      />
    </div>
  );
}
