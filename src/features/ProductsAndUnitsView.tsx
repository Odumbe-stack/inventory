import React, { useCallback, useEffect, useMemo, useState } from 'react';
import * as XLSX from 'xlsx';
import {
  ArrowUpDown,
  Boxes,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Columns3,
  Copy,
  Database,
  Download,
  Edit3,
  Eye,
  FileSpreadsheet,
  Filter,
  History,
  Hourglass,
  Image as ImageIcon,
  Info,
  Plus,
  Printer,
  Ruler,
  ScanBarcode,
  Search,
  Sparkles,
  Tags,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../components/ui/Toast';
import { Modal } from '../components/ui/Modal';
import { formatMoney, formatProductQty, formatQty, isWholeNumberQty } from '../utils/formatters';
import { fetchProductImageViaAi, uploadProductImage } from '../utils/imageUpload';
import { ProductImportModal } from './ProductImportModal';
import { ProductHistoryModal } from './ProductHistoryModal';
import {
  ProductLabelsModal,
  ProductOpeningStockModal,
  ProductViewModal,
} from './ProductActionModals';
import type { Category, Product, UnitOfMeasure } from '../types/hims';

interface AltUnitDraft {
  unitId: string;
  baseFactor: string;
  sellingPrice: string;
  barcode: string;
}

type MainTab = 'products' | 'stock-report' | 'units' | 'categories';

type ColumnKey =
  | 'action'
  | 'product'
  | 'location'
  | 'purchasePrice'
  | 'sellingPrice'
  | 'currentStock'
  | 'productType'
  | 'category'
  | 'tax'
  | 'sku';

type SortKey =
  | 'name'
  | 'location'
  | 'purchaseCost'
  | 'sellingPrice'
  | 'stock'
  | 'type'
  | 'category'
  | 'tax'
  | 'sku';

const ALL_PRODUCT_COLUMNS: Array<{ key: ColumnKey; label: string }> = [
  { key: 'action', label: 'Action' },
  { key: 'product', label: 'Product' },
  { key: 'location', label: 'Business Location' },
  { key: 'purchasePrice', label: 'Unit Purchase Price' },
  { key: 'sellingPrice', label: 'Selling Price' },
  { key: 'currentStock', label: 'Current stock' },
  { key: 'productType', label: 'Product Type' },
  { key: 'category', label: 'Category' },
  { key: 'tax', label: 'Tax' },
  { key: 'sku', label: 'SKU' },
];

export function ProductsAndUnitsView() {
  const { activeTenant, activeBranchId, branches, hasPermission, apiFetch } = useAuth();
  const { showToast } = useToast();

  const [tab, setTab] = useState<MainTab>('products');
  const [products, setProducts] = useState<Product[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [units, setUnits] = useState<UnitOfMeasure[]>([]);
  const [loading, setLoading] = useState(true);

  // Filter bar state
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [filterType, setFilterType] = useState<'all' | 'single' | 'multi'>('all');
  const [filterCategoryId, setFilterCategoryId] = useState<string>('all');
  const [filterUnitId, setFilterUnitId] = useState<string>('all');
  const [filterTax, setFilterTax] = useState<'all' | 'taxable' | 'exempt'>('all');
  const [filterLocationId, setFilterLocationId] = useState<string>('all');
  const [filterStockStatus, setFilterStockStatus] = useState<'all' | 'in_stock' | 'low' | 'out'>('all');
  const [notForSellingOnly, setNotForSellingOnly] = useState(false);

  // Table controls
  const [search, setSearch] = useState('');
  const [pageSize, setPageSize] = useState(25);
  const [page, setPage] = useState(1);
  const [sortKey, setSortKey] = useState<SortKey>('name');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc');
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [actionMenu, setActionMenu] = useState<{
    product: Product;
    top: number;
    left: number;
  } | null>(null);
  const [colMenuOpen, setColMenuOpen] = useState(false);
  const [visibleCols, setVisibleCols] = useState<Record<ColumnKey, boolean>>({
    action: true,
    product: true,
    location: true,
    purchasePrice: true,
    sellingPrice: true,
    currentStock: true,
    productType: true,
    category: true,
    tax: true,
    sku: true,
  });

  // Modals
  const [productModalOpen, setProductModalOpen] = useState(false);
  const [importModalOpen, setImportModalOpen] = useState(false);
  const [historyProduct, setHistoryProduct] = useState<{ id: string; name: string } | null>(null);
  const [labelsProduct, setLabelsProduct] = useState<Product | null>(null);
  const [viewProduct, setViewProduct] = useState<Product | null>(null);
  const [openingStockProduct, setOpeningStockProduct] = useState<Product | null>(null);
  const [imageModalProduct, setImageModalProduct] = useState<Product | null>(null);
  const [aiImageQuery, setAiImageQuery] = useState('');
  const [aiImageSource, setAiImageSource] = useState<{ url?: string; title?: string } | null>(null);
  const [fetchingAiImage, setFetchingAiImage] = useState(false);
  const [editingProduct, setEditingProduct] = useState<Product | null>(null);
  const [duplicatingFromSku, setDuplicatingFromSku] = useState<string | null>(null);

  // Product Form State
  const [sku, setSku] = useState('');
  const [barcode, setBarcode] = useState('');
  const [name, setName] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [baseUnitId, setBaseUnitId] = useState('');
  const [defaultSaleUnitId, setDefaultSaleUnitId] = useState('');
  const [convertStockOnUnitChange, setConvertStockOnUnitChange] = useState(false);
  const [stockConversionFactor, setStockConversionFactor] = useState('1');
  const [purchaseCost, setPurchaseCost] = useState('');
  const [sellingPrice, setSellingPrice] = useState('');
  const [reorderThreshold, setReorderThreshold] = useState('10');
  const [imageUrl, setImageUrl] = useState<string | null>(null);
  const [uploadingImage, setUploadingImage] = useState(false);
  const [taxable, setTaxable] = useState(true);
  const [allowDecimalQuantity, setAllowDecimalQuantity] = useState(true);
  const [isArchivedEdit, setIsArchivedEdit] = useState(false);
  const [openingQty, setOpeningQty] = useState('0');
  const [altUnits, setAltUnits] = useState<AltUnitDraft[]>([]);
  const [saving, setSaving] = useState(false);

  // New / Edit Category & Unit forms
  const [editingCategory, setEditingCategory] = useState<Category | null>(null);
  const [newCatName, setNewCatName] = useState('');
  const [newCatDesc, setNewCatDesc] = useState('');
  const [editingUnit, setEditingUnit] = useState<UnitOfMeasure | null>(null);
  const [newUnitCode, setNewUnitCode] = useState('');
  const [newUnitName, setNewUnitName] = useState('');
  const [newUnitPrecision, setNewUnitPrecision] = useState('2');

  const canManage = hasPermission('products:manage');
  const currency = activeTenant?.currency || 'KES';
  const taxRateLabel = activeTenant?.taxRate ? `${Number(activeTenant.taxRate)}%` : '16%';
  const hasMultipleBranches = branches.length > 1;

  const branchNameById = useMemo(
    () => new Map(branches.map((b) => [b.id, b.name])),
    [branches]
  );

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [pRes, cRes, uRes] = await Promise.all([
        apiFetch<{ data: Product[] }>('/products?includeArchived=true'),
        apiFetch<{ data: Category[] }>('/categories'),
        apiFetch<{ data: UnitOfMeasure[] }>('/units'),
      ]);
      setProducts(pRes.data);
      setCategories(cRes.data);
      setUnits(uRes.data);
    } catch (err: unknown) {
      showToast((err as Error)?.message || 'Failed to load catalogue.', 'error');
    } finally {
      setLoading(false);
    }
  }, [apiFetch, showToast]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  // Close row dropdown or column menu on outside click / scroll
  useEffect(() => {
    if (!actionMenu && !colMenuOpen) return;
    const close = () => {
      setActionMenu(null);
      setColMenuOpen(false);
    };
    window.addEventListener('click', close);
    return () => window.removeEventListener('click', close);
  }, [actionMenu, colMenuOpen]);

  const getProductLocationLabel = useCallback(
    (p: Product) => {
      if (filterLocationId !== 'all') {
        return branchNameById.get(filterLocationId) || '-';
      }
      const stockedBranches = p.balances
        .filter((b) => Number(b.quantity) !== 0)
        .map((b) => branchNameById.get(b.branchId))
        .filter(Boolean) as string[];
      if (stockedBranches.length > 0) {
        return stockedBranches.join(', ');
      }
      return branches.map((b) => b.name).join(', ') || '-';
    },
    [branchNameById, branches, filterLocationId]
  );

  const getProductStockQty = useCallback(
    (p: Product) => {
      if (filterLocationId !== 'all') {
        const bal = p.balances.find((b) => b.branchId === filterLocationId);
        return Number(bal?.quantity || 0);
      }
      return p.balances.reduce((acc, b) => acc + Number(b.quantity || 0), 0);
    },
    [filterLocationId]
  );

  const getProductTypeLabel = (p: Product) =>
    p.units.filter((u) => u.unitId !== p.baseUnitId).length > 0 ? 'Multi-Unit' : 'Single';

  const filteredProducts = useMemo(() => {
    const q = search.trim().toLowerCase();

    const list = products.filter((p) => {
      if (notForSellingOnly) {
        if (!p.isArchived) return false;
      } else if (p.isArchived) {
        return false;
      }

      const isMulti = p.units.filter((u) => u.unitId !== p.baseUnitId).length > 0;
      if (filterType === 'single' && isMulti) return false;
      if (filterType === 'multi' && !isMulti) return false;

      if (filterCategoryId === 'uncategorized') {
        if (p.categoryId) return false;
      } else if (filterCategoryId !== 'all' && p.categoryId !== filterCategoryId) {
        return false;
      }

      if (filterUnitId !== 'all' && p.baseUnitId !== filterUnitId) {
        return false;
      }

      if (filterTax === 'taxable' && !p.taxable) return false;
      if (filterTax === 'exempt' && p.taxable) return false;

      const stock = getProductStockQty(p);
      const thresh = Number(p.reorderThreshold || 0);
      if (filterStockStatus === 'in_stock' && stock <= thresh) return false;
      if (filterStockStatus === 'low' && (stock <= 0 || stock > thresh)) return false;
      if (filterStockStatus === 'out' && stock > 0) return false;

      if (q) {
        const matches =
          p.name.toLowerCase().includes(q) ||
          p.sku.toLowerCase().includes(q) ||
          (p.barcode && p.barcode.toLowerCase().includes(q)) ||
          (p.category?.name && p.category.name.toLowerCase().includes(q));
        if (!matches) return false;
      }

      return true;
    });

    list.sort((a, b) => {
      let cmp = 0;
      switch (sortKey) {
        case 'name':
          cmp = a.name.localeCompare(b.name);
          break;
        case 'location':
          cmp = getProductLocationLabel(a).localeCompare(getProductLocationLabel(b));
          break;
        case 'purchaseCost':
          cmp = Number(a.purchaseCost) - Number(b.purchaseCost);
          break;
        case 'sellingPrice':
          cmp = Number(a.sellingPrice) - Number(b.sellingPrice);
          break;
        case 'stock':
          cmp = getProductStockQty(a) - getProductStockQty(b);
          break;
        case 'type':
          cmp = getProductTypeLabel(a).localeCompare(getProductTypeLabel(b));
          break;
        case 'category':
          cmp = (a.category?.name || '').localeCompare(b.category?.name || '');
          break;
        case 'tax':
          cmp = Number(a.taxable) - Number(b.taxable);
          break;
        case 'sku':
          cmp = a.sku.localeCompare(b.sku);
          break;
      }
      return sortDir === 'asc' ? cmp : -cmp;
    });

    return list;
  }, [
    filterCategoryId,
    filterStockStatus,
    filterTax,
    filterType,
    filterUnitId,
    getProductLocationLabel,
    getProductStockQty,
    notForSellingOnly,
    products,
    search,
    sortDir,
    sortKey,
  ]);

  const totalEntries = filteredProducts.length;
  const totalPages = Math.max(1, Math.ceil(totalEntries / pageSize));
  const currentPage = Math.min(page, totalPages);
  const startIdx = (currentPage - 1) * pageSize;
  const paginatedProducts = filteredProducts.slice(startIdx, startIdx + pageSize);

  const toggleSort = (key: SortKey) => {
    if (sortKey === key) {
      setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortKey(key);
      setSortDir('asc');
    }
  };

  const toggleColumn = (col: ColumnKey) => {
    setVisibleCols((prev) => {
      const enabledCount = Object.values(prev).filter(Boolean).length;
      if (prev[col] && enabledCount <= 1) return prev;
      return { ...prev, [col]: !prev[col] };
    });
  };

  const allPageSelected =
    paginatedProducts.length > 0 && paginatedProducts.every((p) => selectedIds.has(p.id));

  const toggleSelectAllPage = (checked: boolean) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      paginatedProducts.forEach((p) => {
        if (checked) next.add(p.id);
        else next.delete(p.id);
      });
      return next;
    });
  };

  const toggleSelectRow = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const buildExportRows = (rowsToExport: Product[]) =>
    rowsToExport.map((p) => ({
      SKU: p.sku,
      Barcode: p.barcode || '',
      Product: p.name,
      'Business Location': getProductLocationLabel(p),
      'Unit Purchase Price': Number(p.purchaseCost).toFixed(2),
      'Selling Price': Number(p.sellingPrice).toFixed(2),
      'Current Stock': `${formatProductQty(getProductStockQty(p), p.allowDecimalQuantity !== false)} ${p.baseUnit?.name || p.baseUnit?.code || ''}`.trim(),
      'Product Type': getProductTypeLabel(p),
      Category: p.category?.name || '',
      Tax: p.taxable ? `VAT ${taxRateLabel}` : 'Exempt',
      Status: p.isArchived ? 'Not for selling' : 'Active',
    }));

  const handleExportCsv = (onlySelected = false) => {
    const source = onlySelected
      ? filteredProducts.filter((p) => selectedIds.has(p.id))
      : filteredProducts;
    if (source.length === 0) {
      showToast('No products available to export.', 'error');
      return;
    }
    const rows = buildExportRows(source);
    const headers = Object.keys(rows[0]);
    const esc = (v: unknown) => {
      const s = String(v ?? '');
      return s.includes(',') || s.includes('"') || s.includes('\n')
        ? `"${s.replace(/"/g, '""')}"`
        : s;
    };
    const csv = [
      headers.join(','),
      ...rows.map((r) => headers.map((h) => esc((r as Record<string, string>)[h])).join(',')),
    ].join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'hims_products.csv';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  const handleExportExcel = () => {
    if (filteredProducts.length === 0) {
      showToast('No products available to export.', 'error');
      return;
    }
    const rows = buildExportRows(filteredProducts);
    const ws = XLSX.utils.json_to_sheet(rows);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Products');
    XLSX.writeFile(wb, 'hims_products.xlsx');
  };

  const openCreateProduct = () => {
    const initialBaseId = units[0]?.id || '';
    setEditingProduct(null);
    setDuplicatingFromSku(null);
    setSku('');
    setBarcode('');
    setName('');
    setCategoryId(categories[0]?.id || '');
    setBaseUnitId(initialBaseId);
    setDefaultSaleUnitId(initialBaseId);
    setConvertStockOnUnitChange(false);
    setStockConversionFactor('1');
    setPurchaseCost('');
    setSellingPrice('');
    setReorderThreshold('10');
    setImageUrl(null);
    setTaxable(true);
    setAllowDecimalQuantity(true);
    setIsArchivedEdit(false);
    setOpeningQty('0');
    setAltUnits([]);
    setProductModalOpen(true);
  };

  const openEditProduct = (p: Product) => {
    const currentDefaultSale = p.units.find((u) => u.isDefaultSaleUnit)?.unitId || p.baseUnitId;
    const allowDec = p.allowDecimalQuantity !== false;
    const rtNum = Number(p.reorderThreshold || 0);
    setEditingProduct(p);
    setDuplicatingFromSku(null);
    setSku(p.sku);
    setBarcode(p.barcode || '');
    setName(p.name);
    setCategoryId(p.categoryId || '');
    setBaseUnitId(p.baseUnitId);
    setDefaultSaleUnitId(currentDefaultSale);
    setConvertStockOnUnitChange(false);
    setStockConversionFactor('1');
    setPurchaseCost(Number(p.purchaseCost || 0).toFixed(2));
    setSellingPrice(Number(p.sellingPrice || 0).toFixed(2));
    setReorderThreshold(
      allowDec ? rtNum.toFixed(2) : Number.isInteger(rtNum) ? String(rtNum) : rtNum.toFixed(2)
    );
    setImageUrl(p.imageUrl || null);
    setTaxable(p.taxable);
    setAllowDecimalQuantity(allowDec);
    setIsArchivedEdit(p.isArchived);
    setAltUnits(
      p.units
        .filter((u) => u.unitId !== p.baseUnitId)
        .map((u) => ({
          unitId: u.unitId,
          baseFactor: Number(u.baseFactor || 1).toFixed(2),
          sellingPrice: Number(u.sellingPrice || 0).toFixed(2),
          barcode: u.barcode || '',
        }))
    );
    setProductModalOpen(true);
  };

  const openDuplicateProduct = (p: Product) => {
    const existingSkus = new Set(products.map((item) => item.sku.toUpperCase()));
    let copySku = `${p.sku.toUpperCase()}-COPY`;
    let n = 2;
    while (existingSkus.has(copySku)) {
      copySku = `${p.sku.toUpperCase()}-COPY-${n}`;
      n += 1;
    }

    const currentDefaultSale = p.units.find((u) => u.isDefaultSaleUnit)?.unitId || p.baseUnitId;
    const allowDec = p.allowDecimalQuantity !== false;
    const rtNum = Number(p.reorderThreshold || 0);
    setEditingProduct(null);
    setDuplicatingFromSku(p.sku);
    setSku(copySku);
    setBarcode('');
    setName(`${p.name} (Copy)`);
    setCategoryId(p.categoryId || '');
    setBaseUnitId(p.baseUnitId);
    setDefaultSaleUnitId(currentDefaultSale);
    setConvertStockOnUnitChange(false);
    setStockConversionFactor('1');
    setPurchaseCost(Number(p.purchaseCost || 0).toFixed(2));
    setSellingPrice(Number(p.sellingPrice || 0).toFixed(2));
    setReorderThreshold(
      allowDec ? rtNum.toFixed(2) : Number.isInteger(rtNum) ? String(rtNum) : rtNum.toFixed(2)
    );
    setImageUrl(p.imageUrl || null);
    setTaxable(p.taxable);
    setAllowDecimalQuantity(allowDec);
    setIsArchivedEdit(false);
    setOpeningQty('0');
    setAltUnits(
      p.units
        .filter((u) => u.unitId !== p.baseUnitId)
        .map((u) => ({
          unitId: u.unitId,
          baseFactor: Number(u.baseFactor || 1).toFixed(2),
          sellingPrice: Number(u.sellingPrice || 0).toFixed(2),
          barcode: '',
        }))
    );
    setProductModalOpen(true);
  };

  const handleFormImageUpload = async (file: File | undefined) => {
    if (!file) return;
    setUploadingImage(true);
    try {
      const uploadedUrl = await uploadProductImage(file, apiFetch);
      setImageUrl(uploadedUrl);
      showToast('Product reference image uploaded.');
    } catch (err: unknown) {
      showToast((err as Error)?.message || 'Failed to upload image.', 'error');
    } finally {
      setUploadingImage(false);
    }
  };

  const handleQuickProductImageChange = async (product: Product, file: File | null) => {
    setUploadingImage(true);
    try {
      const nextUrl = file ? await uploadProductImage(file, apiFetch) : null;
      await apiFetch(`/products/${product.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ imageUrl: nextUrl }),
      });
      setImageModalProduct((prev) =>
        prev && prev.id === product.id ? { ...prev, imageUrl: nextUrl } : prev
      );
      setViewProduct((prev) =>
        prev && prev.id === product.id ? { ...prev, imageUrl: nextUrl } : prev
      );
      setAiImageSource(null);
      showToast(nextUrl ? `Updated image for ${product.name}.` : `Removed image for ${product.name}.`);
      await loadAll();
    } catch (err: unknown) {
      showToast((err as Error)?.message || 'Failed to update product image.', 'error');
    } finally {
      setUploadingImage(false);
    }
  };

  const handleFormFetchImageAi = async () => {
    const targetName = name.trim();
    if (!targetName) {
      showToast('Enter a product name first so AI knows what to look up.', 'error');
      return;
    }
    setFetchingAiImage(true);
    try {
      const catName = categories.find((c) => c.id === categoryId)?.name;
      const result = await fetchProductImageViaAi(
        { productName: targetName, sku: sku.trim() || undefined, categoryName: catName },
        apiFetch
      );
      setImageUrl(result.imageUrl);
      showToast('Fetched product image from the web using AI.');
    } catch (err: unknown) {
      showToast((err as Error)?.message || 'Failed to fetch image via AI.', 'error');
    } finally {
      setFetchingAiImage(false);
    }
  };

  const handleQuickFetchImageAi = async (product: Product, customQuery?: string) => {
    setFetchingAiImage(true);
    try {
      const result = await fetchProductImageViaAi(
        {
          productId: product.id,
          productName: product.name,
          sku: product.sku,
          categoryName: product.category?.name,
          customQuery: customQuery?.trim() || undefined,
          saveToProduct: true,
        },
        apiFetch
      );
      setImageModalProduct((prev) =>
        prev && prev.id === product.id ? { ...prev, imageUrl: result.imageUrl } : prev
      );
      setViewProduct((prev) =>
        prev && prev.id === product.id ? { ...prev, imageUrl: result.imageUrl } : prev
      );
      setAiImageSource({ url: result.sourceUrl, title: result.sourceTitle });
      showToast(`Fetched & saved image for ${product.name}.`);
      await loadAll();
    } catch (err: unknown) {
      showToast((err as Error)?.message || 'Failed to fetch image via AI.', 'error');
    } finally {
      setFetchingAiImage(false);
    }
  };

  const openImageModalFor = (p: Product) => {
    setImageModalProduct(p);
    setAiImageQuery(p.name);
    setAiImageSource(null);
  };

  const handleSaveProduct = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!allowDecimalQuantity) {
      if (reorderThreshold.trim() !== '' && !isWholeNumberQty(reorderThreshold)) {
        showToast(
          `"${name.trim() || 'This product'}" has decimal quantities disabled. Reorder threshold must be a whole number.`,
          'error'
        );
        return;
      }
      if (!editingProduct && openingQty.trim() !== '' && Number(openingQty) > 0 && !isWholeNumberQty(openingQty)) {
        showToast(
          `"${name.trim() || 'This product'}" has decimal quantities disabled. Opening stock must be a whole number.`,
          'error'
        );
        return;
      }
    }

    const cleanedAlts = altUnits.filter((a) => a.unitId && a.unitId !== baseUnitId);
    const resolvedDefaultSaleUnitId =
      defaultSaleUnitId === baseUnitId || cleanedAlts.some((a) => a.unitId === defaultSaleUnitId)
        ? defaultSaleUnitId
        : baseUnitId;

    setSaving(true);
    try {
      if (editingProduct) {
        const shouldConvertStock =
          baseUnitId !== editingProduct.baseUnitId &&
          convertStockOnUnitChange &&
          Number(stockConversionFactor) > 0;
        await apiFetch(`/products/${editingProduct.id}`, {
          method: 'PATCH',
          body: JSON.stringify({
            name,
            barcode,
            categoryId: categoryId || null,
            baseUnitId,
            defaultSaleUnitId: resolvedDefaultSaleUnitId,
            stockConversionFactor: shouldConvertStock ? stockConversionFactor : undefined,
            purchaseCost,
            sellingPrice,
            reorderThreshold,
            imageUrl,
            taxable,
            allowDecimalQuantity,
            isArchived: isArchivedEdit,
            altUnits: cleanedAlts,
          }),
        });
        showToast('Product and unit conversions updated.');
      } else {
        await apiFetch('/products', {
          method: 'POST',
          body: JSON.stringify({
            sku,
            barcode,
            name,
            categoryId: categoryId || null,
            baseUnitId,
            defaultSaleUnitId: resolvedDefaultSaleUnitId,
            purchaseCost,
            sellingPrice,
            reorderThreshold,
            imageUrl,
            taxable,
            allowDecimalQuantity,
            altUnits: cleanedAlts,
            openingStock:
              Number(openingQty) > 0 && activeBranchId
                ? [{ branchId: activeBranchId, quantity: openingQty }]
                : [],
          }),
        });
        showToast(duplicatingFromSku ? 'Duplicate product created.' : 'Product created with unit conversions.');
      }
      setProductModalOpen(false);
      setDuplicatingFromSku(null);
      await loadAll();
    } catch (err: unknown) {
      showToast((err as Error)?.message || 'Failed to save product.', 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleBulkToggleArchive = async (archive: boolean) => {
    const targets = filteredProducts.filter((p) => selectedIds.has(p.id));
    if (targets.length === 0) return;
    try {
      await Promise.all(
        targets.map((p) =>
          apiFetch(`/products/${p.id}`, {
            method: 'PATCH',
            body: JSON.stringify({ isArchived: archive }),
          })
        )
      );
      showToast(
        archive
          ? `${targets.length} product(s) marked not for selling.`
          : `${targets.length} product(s) restored.`
      );
      setSelectedIds(new Set());
      await loadAll();
    } catch (err: unknown) {
      showToast((err as Error)?.message || 'Bulk action failed.', 'error');
    }
  };

  const handleSaveCategory = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      if (editingCategory) {
        await apiFetch(`/categories/${editingCategory.id}`, {
          method: 'PATCH',
          body: JSON.stringify({ name: newCatName, description: newCatDesc }),
        });
        showToast('Category updated.');
        setEditingCategory(null);
      } else {
        await apiFetch('/categories', {
          method: 'POST',
          body: JSON.stringify({ name: newCatName, description: newCatDesc }),
        });
        showToast('Category added.');
      }
      setNewCatName('');
      setNewCatDesc('');
      await loadAll();
    } catch (err: unknown) {
      showToast((err as Error)?.message || 'Failed to save category.', 'error');
    }
  };

  const startEditCategory = (cat: Category) => {
    setEditingCategory(cat);
    setNewCatName(cat.name);
    setNewCatDesc(cat.description || '');
  };

  const cancelEditCategory = () => {
    setEditingCategory(null);
    setNewCatName('');
    setNewCatDesc('');
  };

  const handleSaveUnit = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      if (editingUnit) {
        await apiFetch(`/units/${editingUnit.id}`, {
          method: 'PATCH',
          body: JSON.stringify({
            code: newUnitCode,
            name: newUnitName,
            precision: Number(newUnitPrecision),
          }),
        });
        showToast('Unit of measure updated.');
        setEditingUnit(null);
      } else {
        await apiFetch('/units', {
          method: 'POST',
          body: JSON.stringify({
            code: newUnitCode,
            name: newUnitName,
            precision: Number(newUnitPrecision),
          }),
        });
        showToast('Unit of measure added.');
      }
      setNewUnitCode('');
      setNewUnitName('');
      setNewUnitPrecision('2');
      await loadAll();
    } catch (err: unknown) {
      showToast((err as Error)?.message || 'Failed to save unit.', 'error');
    }
  };

  const startEditUnit = (u: UnitOfMeasure) => {
    setEditingUnit(u);
    setNewUnitCode(u.code);
    setNewUnitName(u.name);
    setNewUnitPrecision(String(u.precision));
  };

  const cancelEditUnit = () => {
    setEditingUnit(null);
    setNewUnitCode('');
    setNewUnitName('');
    setNewUnitPrecision('2');
  };

  const resetFilters = () => {
    setFilterType('all');
    setFilterCategoryId('all');
    setFilterUnitId('all');
    setFilterTax('all');
    setFilterLocationId('all');
    setFilterStockStatus('all');
    setNotForSellingOnly(false);
    setSearch('');
    setPage(1);
  };

  const activeBranch = branches.find((b) => b.id === activeBranchId);

  // Stock report summary calculations across filtered products
  const stockReportSummary = useMemo(() => {
    let totalUnits = 0;
    let totalCostValue = 0;
    let totalRetailValue = 0;
    let lowCount = 0;
    let outCount = 0;

    for (const p of filteredProducts) {
      const qty = getProductStockQty(p);
      const thresh = Number(p.reorderThreshold || 0);
      if (qty > 0) {
        totalUnits += qty;
        totalCostValue += qty * Number(p.purchaseCost || 0);
        totalRetailValue += qty * Number(p.sellingPrice || 0);
      }
      if (qty <= 0) outCount += 1;
      else if (qty <= thresh) lowCount += 1;
    }

    return {
      totalUnits,
      totalCostValue,
      totalRetailValue,
      potentialMargin: totalRetailValue - totalCostValue,
      lowCount,
      outCount,
    };
  }, [filteredProducts, getProductStockQty]);

  return (
    <div className="space-y-5">
      {/* Page Title */}
      <div className="flex flex-wrap items-baseline justify-between gap-3">
        <div className="flex flex-wrap items-baseline gap-2.5">
          <h2 className="font-display text-xl font-bold text-slate-900">Products</h2>
          <span className="text-xs text-slate-500">Manage your products</span>
        </div>
        {canManage && (
          <button
            type="button"
            onClick={() => setImportModalOpen(true)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg"
          >
            <Upload className="w-3.5 h-3.5 text-teal-700" />
            Import PDF / Excel / CSV
          </button>
        )}
      </div>

      {/* Collapsible Filters Card */}
      <div className="bg-white border border-slate-200 rounded-xl shadow-xs">
        <button
          type="button"
          onClick={() => setFiltersOpen((o) => !o)}
          className="w-full px-5 py-3 flex items-center justify-between text-left"
        >
          <span className="inline-flex items-center gap-2 text-xs font-semibold text-slate-800">
            <span className="w-6 h-6 rounded-md bg-emerald-50 border border-emerald-200 flex items-center justify-center text-emerald-700">
              <Filter className="w-3.5 h-3.5" />
            </span>
            Filters
          </span>
          {filtersOpen ? (
            <ChevronUp className="w-4 h-4 text-slate-500" />
          ) : (
            <ChevronDown className="w-4 h-4 text-slate-500" />
          )}
        </button>

        {filtersOpen && (
          <div className="px-5 pb-5 pt-1 border-t border-slate-100">
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 mt-3">
              <div>
                <label className="block text-xs font-semibold text-slate-800 mb-1">
                  Product Type:
                </label>
                <select
                  value={filterType}
                  onChange={(e) => {
                    setFilterType(e.target.value as typeof filterType);
                    setPage(1);
                  }}
                  className="w-full bg-white border border-slate-300 rounded px-3 py-2 text-xs text-slate-800"
                >
                  <option value="all">All</option>
                  <option value="single">Single</option>
                  <option value="multi">Multi-Unit</option>
                </select>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-800 mb-1">
                  Category:
                </label>
                <select
                  value={filterCategoryId}
                  onChange={(e) => {
                    setFilterCategoryId(e.target.value);
                    setPage(1);
                  }}
                  className="w-full bg-white border border-slate-300 rounded px-3 py-2 text-xs text-slate-800"
                >
                  <option value="all">All</option>
                  <option value="uncategorized">Uncategorized</option>
                  {categories.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-800 mb-1">
                  Unit:
                </label>
                <select
                  value={filterUnitId}
                  onChange={(e) => {
                    setFilterUnitId(e.target.value);
                    setPage(1);
                  }}
                  className="w-full bg-white border border-slate-300 rounded px-3 py-2 text-xs text-slate-800"
                >
                  <option value="all">All</option>
                  {units.map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.name} ({u.code})
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-800 mb-1">
                  Tax:
                </label>
                <select
                  value={filterTax}
                  onChange={(e) => {
                    setFilterTax(e.target.value as typeof filterTax);
                    setPage(1);
                  }}
                  className="w-full bg-white border border-slate-300 rounded px-3 py-2 text-xs text-slate-800"
                >
                  <option value="all">All</option>
                  <option value="taxable">VAT {taxRateLabel}</option>
                  <option value="exempt">Tax Exempt</option>
                </select>
              </div>

              {hasMultipleBranches && (
                <div>
                  <label className="block text-xs font-semibold text-slate-800 mb-1">
                    Business Location:
                  </label>
                  <select
                    value={filterLocationId}
                    onChange={(e) => {
                      setFilterLocationId(e.target.value);
                      setPage(1);
                    }}
                    className="w-full bg-white border border-slate-300 rounded px-3 py-2 text-xs text-slate-800"
                  >
                    <option value="all">All</option>
                    {branches.map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.name} ({b.code})
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div>
                <label className="block text-xs font-semibold text-slate-800 mb-1">
                  Stock Level:
                </label>
                <select
                  value={filterStockStatus}
                  onChange={(e) => {
                    setFilterStockStatus(e.target.value as typeof filterStockStatus);
                    setPage(1);
                  }}
                  className="w-full bg-white border border-slate-300 rounded px-3 py-2 text-xs text-slate-800"
                >
                  <option value="all">All</option>
                  <option value="in_stock">In Stock</option>
                  <option value="low">Low Stock</option>
                  <option value="out">Out of Stock</option>
                </select>
              </div>

              <div className="flex items-end pb-2">
                <label className="inline-flex items-center gap-2 text-xs font-semibold text-slate-800 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={notForSellingOnly}
                    onChange={(e) => {
                      setNotForSellingOnly(e.target.checked);
                      setPage(1);
                    }}
                    className="rounded border-slate-300 text-teal-700"
                  />
                  Not for selling
                </label>
              </div>

              <div className="flex items-end justify-end pb-1">
                <button
                  type="button"
                  onClick={resetFilters}
                  className="text-xs font-medium text-teal-700 hover:text-teal-800 hover:underline"
                >
                  Reset filters
                </button>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Tabbed Products & Stock Report Container */}
      <div className="bg-white border border-slate-200 rounded-xl shadow-xs overflow-hidden">
        {/* Top Tab Strip */}
        <div className="flex flex-wrap items-center border-b border-slate-200 px-3 bg-white">
          <button
            type="button"
            onClick={() => setTab('products')}
            className={`inline-flex items-center gap-2 px-4 py-3 text-xs font-semibold border-b-2 transition-colors ${
              tab === 'products'
                ? 'border-teal-700 text-slate-900'
                : 'border-transparent text-slate-500 hover:text-slate-800'
            }`}
          >
            <Boxes className="w-4 h-4" />
            All Products
          </button>
          <button
            type="button"
            onClick={() => setTab('stock-report')}
            className={`inline-flex items-center gap-2 px-4 py-3 text-xs font-semibold border-b-2 transition-colors ${
              tab === 'stock-report'
                ? 'border-teal-700 text-slate-900'
                : 'border-transparent text-slate-500 hover:text-slate-800'
            }`}
          >
            <Hourglass className="w-4 h-4" />
            Stock Report
          </button>
          <button
            type="button"
            onClick={() => setTab('units')}
            className={`inline-flex items-center gap-2 px-4 py-3 text-xs font-semibold border-b-2 transition-colors ${
              tab === 'units'
                ? 'border-teal-700 text-slate-900'
                : 'border-transparent text-slate-500 hover:text-slate-800'
            }`}
          >
            <Ruler className="w-4 h-4" />
            Units ({units.length})
          </button>
          <button
            type="button"
            onClick={() => setTab('categories')}
            className={`inline-flex items-center gap-2 px-4 py-3 text-xs font-semibold border-b-2 transition-colors ${
              tab === 'categories'
                ? 'border-teal-700 text-slate-900'
                : 'border-transparent text-slate-500 hover:text-slate-800'
            }`}
          >
            <Tags className="w-4 h-4" />
            Categories ({categories.length})
          </button>
        </div>

        {/* TAB 1: All Products */}
        {tab === 'products' && (
          <div className="p-5 space-y-4">
            {/* + Add button row + Search */}
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2 text-xs text-slate-600">
                <span>Show</span>
                <select
                  value={pageSize}
                  onChange={(e) => {
                    setPageSize(Number(e.target.value));
                    setPage(1);
                  }}
                  className="bg-white border border-slate-300 rounded px-2 py-1 text-xs font-mono text-slate-800"
                >
                  <option value={10}>10</option>
                  <option value={25}>25</option>
                  <option value={50}>50</option>
                  <option value={100}>100</option>
                </select>
                <span>entries</span>
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => handleExportCsv(false)}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-slate-50 border border-slate-300 hover:bg-slate-100 rounded-md"
                >
                  <Download className="w-3.5 h-3.5" />
                  Export CSV
                </button>
                <button
                  type="button"
                  onClick={handleExportExcel}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-slate-50 border border-slate-300 hover:bg-slate-100 rounded-md"
                >
                  <FileSpreadsheet className="w-3.5 h-3.5" />
                  Export Excel
                </button>
                <button
                  type="button"
                  onClick={() => window.print()}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-slate-50 border border-slate-300 hover:bg-slate-100 rounded-md"
                >
                  <Printer className="w-3.5 h-3.5" />
                  Print
                </button>
                <div
                  className="relative"
                  onClick={(e) => {
                    e.stopPropagation();
                  }}
                >
                  <button
                    type="button"
                    onClick={() => setColMenuOpen((o) => !o)}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-slate-50 border border-slate-300 hover:bg-slate-100 rounded-md"
                  >
                    <Columns3 className="w-3.5 h-3.5" />
                    Column visibility
                  </button>
                  {colMenuOpen && (
                    <div className="absolute right-0 mt-1 w-48 bg-white border border-slate-200 rounded-lg shadow-lg p-2 z-30 space-y-1">
                      {ALL_PRODUCT_COLUMNS.filter(
                        (col) => col.key !== 'location' || hasMultipleBranches
                      ).map((col) => (
                        <label
                          key={col.key}
                          className="flex items-center gap-2 px-2 py-1 text-xs text-slate-700 hover:bg-slate-50 rounded cursor-pointer"
                        >
                          <input
                            type="checkbox"
                            checked={visibleCols[col.key]}
                            onChange={() => toggleColumn(col.key)}
                            className="rounded border-slate-300 text-teal-700"
                          />
                          {col.label}
                        </label>
                      ))}
                    </div>
                  )}
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2.5">
                <div className="relative w-56">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={search}
                    onChange={(e) => {
                      setSearch(e.target.value);
                      setPage(1);
                    }}
                    placeholder="Search ..."
                    className="w-full pl-8 pr-3 py-1.5 text-xs bg-white border border-slate-300 rounded"
                  />
                </div>
                {canManage && (
                  <button
                    type="button"
                    onClick={openCreateProduct}
                    className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-emerald-700 hover:bg-emerald-800 rounded-full shadow-xs"
                  >
                    <Plus className="w-4 h-4" />
                    Add
                  </button>
                )}
              </div>
            </div>

            {/* Bulk Selection Bar */}
            {selectedIds.size > 0 && (
              <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2 bg-slate-50 border border-slate-200 rounded-lg text-xs">
                <span className="font-medium text-slate-800">
                  {selectedIds.size} product{selectedIds.size === 1 ? '' : 's'} selected
                </span>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => handleExportCsv(true)}
                    className="px-2.5 py-1 border border-slate-300 bg-white rounded text-slate-700 hover:bg-slate-100"
                  >
                    Export Selected CSV
                  </button>
                  {canManage && (
                    <button
                      type="button"
                      onClick={() => handleBulkToggleArchive(!notForSellingOnly)}
                      className="px-2.5 py-1 border border-slate-300 bg-white rounded text-slate-700 hover:bg-slate-100"
                    >
                      {notForSellingOnly ? 'Restore Selected' : 'Mark Not For Selling'}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setSelectedIds(new Set())}
                    className="px-2 py-1 text-slate-500 hover:text-slate-800"
                  >
                    Clear
                  </button>
                </div>
              </div>
            )}

            {loading ? (
              <div className="py-12 text-center text-sm text-slate-500">Loading products...</div>
            ) : (
              <>
                <div className="overflow-x-auto border-t border-slate-200">
                  <table className="w-full text-left text-xs border-collapse">
                    <thead>
                      <tr className="border-b border-slate-300 text-slate-800 bg-white">
                        <th className="py-3 px-3 w-9">
                          <input
                            type="checkbox"
                            checked={allPageSelected}
                            onChange={(e) => toggleSelectAllPage(e.target.checked)}
                            aria-label="Select all visible products"
                            className="rounded border-slate-400 text-teal-700"
                          />
                        </th>
                        {visibleCols.action && <th className="py-3 px-3 font-semibold w-28">Action</th>}
                        {visibleCols.product && (
                          <th className="py-3 px-3 font-semibold">
                            <button
                              type="button"
                              onClick={() => toggleSort('name')}
                              className="inline-flex items-center gap-1 hover:text-teal-700"
                            >
                              Product
                              <ArrowUpDown className="w-3 h-3 text-slate-400" />
                            </button>
                          </th>
                        )}
                        {hasMultipleBranches && visibleCols.location && (
                          <th className="py-3 px-3 font-semibold">
                            <button
                              type="button"
                              onClick={() => toggleSort('location')}
                              className="inline-flex items-center gap-1 hover:text-teal-700"
                              title="Branches holding or configured for this product"
                            >
                              Business Location
                              <Info className="w-3.5 h-3.5 text-sky-600" />
                              <ArrowUpDown className="w-3 h-3 text-slate-400" />
                            </button>
                          </th>
                        )}
                        {visibleCols.purchasePrice && (
                          <th className="py-3 px-3 font-semibold">
                            <button
                              type="button"
                              onClick={() => toggleSort('purchaseCost')}
                              className="inline-flex items-center gap-1 hover:text-teal-700"
                            >
                              Unit Purchase Price
                              <ArrowUpDown className="w-3 h-3 text-slate-400" />
                            </button>
                          </th>
                        )}
                        {visibleCols.sellingPrice && (
                          <th className="py-3 px-3 font-semibold">
                            <button
                              type="button"
                              onClick={() => toggleSort('sellingPrice')}
                              className="inline-flex items-center gap-1 hover:text-teal-700"
                            >
                              Selling Price
                              <ArrowUpDown className="w-3 h-3 text-slate-400" />
                            </button>
                          </th>
                        )}
                        {visibleCols.currentStock && (
                          <th className="py-3 px-3 font-semibold">
                            <button
                              type="button"
                              onClick={() => toggleSort('stock')}
                              className="inline-flex items-center gap-1 hover:text-teal-700"
                            >
                              Current stock
                              <ArrowUpDown className="w-3 h-3 text-slate-400" />
                            </button>
                          </th>
                        )}
                        {visibleCols.productType && (
                          <th className="py-3 px-3 font-semibold">
                            <button
                              type="button"
                              onClick={() => toggleSort('type')}
                              className="inline-flex items-center gap-1 hover:text-teal-700"
                            >
                              Product Type
                              <ArrowUpDown className="w-3 h-3 text-slate-400" />
                            </button>
                          </th>
                        )}
                        {visibleCols.category && (
                          <th className="py-3 px-3 font-semibold">
                            <button
                              type="button"
                              onClick={() => toggleSort('category')}
                              className="inline-flex items-center gap-1 hover:text-teal-700"
                            >
                              Category
                              <ArrowUpDown className="w-3 h-3 text-slate-400" />
                            </button>
                          </th>
                        )}
                        {visibleCols.tax && (
                          <th className="py-3 px-3 font-semibold">
                            <button
                              type="button"
                              onClick={() => toggleSort('tax')}
                              className="inline-flex items-center gap-1 hover:text-teal-700"
                            >
                              Tax
                              <ArrowUpDown className="w-3 h-3 text-slate-400" />
                            </button>
                          </th>
                        )}
                        {visibleCols.sku && (
                          <th className="py-3 px-3 font-semibold">
                            <button
                              type="button"
                              onClick={() => toggleSort('sku')}
                              className="inline-flex items-center gap-1 hover:text-teal-700"
                            >
                              SKU
                              <ArrowUpDown className="w-3 h-3 text-slate-400" />
                            </button>
                          </th>
                        )}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 bg-white">
                      {paginatedProducts.length === 0 ? (
                        <tr>
                          <td colSpan={11} className="py-10 px-4 text-center text-slate-500">
                            No products match your current filters.
                          </td>
                        </tr>
                      ) : (
                        paginatedProducts.map((p) => {
                          const stockQty = getProductStockQty(p);
                          const thresh = Number(p.reorderThreshold || 0);
                          const unitLabel = p.baseUnit?.name || p.baseUnit?.code || 'Pieces';
                          const pType = getProductTypeLabel(p);

                          return (
                            <tr
                              key={p.id}
                              className={`hover:bg-slate-50/80 ${p.isArchived ? 'opacity-65' : ''}`}
                            >
                              <td className="py-3 px-3">
                                <input
                                  type="checkbox"
                                  checked={selectedIds.has(p.id)}
                                  onChange={() => toggleSelectRow(p.id)}
                                  aria-label={`Select ${p.name}`}
                                  className="rounded border-slate-400 text-teal-700"
                                />
                              </td>

                              {visibleCols.action && (
                                <td
                                  className="py-3 px-3"
                                  onClick={(e) => e.stopPropagation()}
                                >
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      const rect = e.currentTarget.getBoundingClientRect();
                                      const menuHeight = 230;
                                      const spaceBelow = window.innerHeight - rect.bottom;
                                      const top =
                                        spaceBelow < menuHeight
                                          ? Math.max(8, rect.top - menuHeight - 4)
                                          : rect.bottom + 4;
                                      const left = Math.min(
                                        window.innerWidth - 224,
                                        Math.max(8, rect.left)
                                      );
                                      setActionMenu((curr) =>
                                        curr?.product.id === p.id ? null : { product: p, top, left }
                                      );
                                    }}
                                    className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold text-sky-700 bg-white border border-sky-400 rounded-full hover:bg-sky-50"
                                  >
                                    Actions
                                    <ChevronDown className="w-3 h-3" />
                                  </button>
                                </td>
                              )}

                              {visibleCols.product && (
                                <td className="py-3 px-3">
                                  <div className="flex items-center gap-2.5">
                                    <button
                                      type="button"
                                      onClick={() => openImageModalFor(p)}
                                      title={
                                        p.imageUrl
                                          ? 'View, upload, or fetch AI reference image'
                                          : canManage
                                            ? 'Upload or fetch AI reference image'
                                            : 'No reference image'
                                      }
                                      className="w-9 h-9 rounded-md border border-slate-200 bg-slate-50 hover:border-teal-500 overflow-hidden flex items-center justify-center shrink-0 transition-colors"
                                    >
                                      {p.imageUrl ? (
                                        <img
                                          src={p.imageUrl}
                                          alt={p.name}
                                          className="w-full h-full object-cover"
                                        />
                                      ) : (
                                        <ImageIcon className="w-4 h-4 text-slate-400" />
                                      )}
                                    </button>
                                    <div className="min-w-0">
                                      <button
                                        type="button"
                                        onClick={() => setHistoryProduct({ id: p.id, name: p.name })}
                                        className="font-medium text-slate-900 hover:text-teal-800 hover:underline text-left block"
                                      >
                                        {p.name}
                                      </button>
                                      {p.barcode && (
                                        <div className="font-mono text-[11px] text-slate-400 mt-0.5">
                                          {p.barcode}
                                        </div>
                                      )}
                                    </div>
                                  </div>
                                </td>
                              )}

                              {hasMultipleBranches && visibleCols.location && (
                                <td className="py-3 px-3 text-slate-700 max-w-[180px]">
                                  {getProductLocationLabel(p)}
                                </td>
                              )}

                              {visibleCols.purchasePrice && (
                                <td className="py-3 px-3 font-mono text-slate-800 whitespace-nowrap">
                                  {formatMoney(p.purchaseCost, currency)}
                                </td>
                              )}

                              {visibleCols.sellingPrice && (
                                <td className="py-3 px-3 font-mono font-medium text-slate-900 whitespace-nowrap">
                                  {formatMoney(p.sellingPrice, currency)}
                                </td>
                              )}

                              {visibleCols.currentStock && (
                                <td
                                  className={`py-3 px-3 font-mono font-medium whitespace-nowrap ${
                                    stockQty <= 0
                                      ? 'text-red-700'
                                      : stockQty <= thresh
                                        ? 'text-amber-700'
                                        : 'text-slate-900'
                                  }`}
                                >
                                  <div>
                                    {formatProductQty(stockQty, p.allowDecimalQuantity !== false)} {unitLabel}
                                  </div>
                                  {p.allowDecimalQuantity === false && (
                                    <div className="text-[10px] font-sans font-normal text-slate-400">
                                      Whole qty only
                                    </div>
                                  )}
                                </td>
                              )}

                              {visibleCols.productType && (
                                <td className="py-3 px-3 text-slate-700">
                                  <div className="flex flex-col gap-0.5">
                                    <span>{pType}</span>
                                    {p.units
                                      .filter((u) => u.unitId !== p.baseUnitId)
                                      .slice(0, 2)
                                      .map((u) => (
                                        <span
                                          key={u.id}
                                          className="text-[11px] font-mono text-teal-700"
                                        >
                                          1 {u.unit?.code} = {formatQty(u.baseFactor, 2)} {p.baseUnit?.code}
                                        </span>
                                      ))}
                                    {p.units.filter((u) => u.unitId !== p.baseUnitId).length > 2 && (
                                      <span className="text-[10px] text-slate-400">
                                        +{p.units.filter((u) => u.unitId !== p.baseUnitId).length - 2} more unit(s)
                                      </span>
                                    )}
                                  </div>
                                </td>
                              )}

                              {visibleCols.category && (
                                <td className="py-3 px-3 text-slate-700">
                                  {p.category?.name || '-'}
                                </td>
                              )}

                              {visibleCols.tax && (
                                <td className="py-3 px-3 text-slate-700 whitespace-nowrap">
                                  {p.taxable ? `VAT ${taxRateLabel}` : 'Exempt'}
                                </td>
                              )}

                              {visibleCols.sku && (
                                <td className="py-3 px-3 font-mono text-slate-800 whitespace-nowrap">
                                  {p.sku}
                                </td>
                              )}
                            </tr>
                          );
                        })
                      )}
                    </tbody>
                  </table>
                </div>

                {/* Pagination Footer */}
                <div className="flex flex-wrap items-center justify-between gap-3 pt-2 text-xs text-slate-600">
                  <div>
                    Showing {totalEntries === 0 ? 0 : startIdx + 1} to{' '}
                    {Math.min(startIdx + pageSize, totalEntries)} of {totalEntries} entries
                  </div>
                  {totalPages > 1 && (
                    <div className="inline-flex items-center gap-1">
                      <button
                        type="button"
                        disabled={currentPage <= 1}
                        onClick={() => setPage((p) => Math.max(1, p - 1))}
                        className="inline-flex items-center gap-1 px-2.5 py-1 border border-slate-300 rounded disabled:opacity-40 hover:bg-slate-50"
                      >
                        <ChevronLeft className="w-3.5 h-3.5" />
                        Prev
                      </button>
                      <span className="px-2 font-mono">
                        {currentPage} / {totalPages}
                      </span>
                      <button
                        type="button"
                        disabled={currentPage >= totalPages}
                        onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                        className="inline-flex items-center gap-1 px-2.5 py-1 border border-slate-300 rounded disabled:opacity-40 hover:bg-slate-50"
                      >
                        Next
                        <ChevronRight className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  )}
                </div>
              </>
            )}
          </div>
        )}

        {/* TAB 2: Stock Report */}
        {tab === 'stock-report' && (
          <div className="p-5 space-y-5">
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
              <div className="p-4 bg-slate-50 border border-slate-200 rounded-lg">
                <div className="text-[11px] font-medium text-slate-500">Total Stock Value (Cost)</div>
                <div className="text-lg font-mono font-bold text-slate-900 mt-1">
                  {formatMoney(stockReportSummary.totalCostValue, currency)}
                </div>
              </div>
              <div className="p-4 bg-slate-50 border border-slate-200 rounded-lg">
                <div className="text-[11px] font-medium text-slate-500">Potential Sale Value</div>
                <div className="text-lg font-mono font-bold text-slate-900 mt-1">
                  {formatMoney(stockReportSummary.totalRetailValue, currency)}
                </div>
              </div>
              <div className="p-4 bg-slate-50 border border-slate-200 rounded-lg">
                <div className="text-[11px] font-medium text-slate-500">Potential Gross Profit</div>
                <div className="text-lg font-mono font-bold text-teal-700 mt-1">
                  {formatMoney(stockReportSummary.potentialMargin, currency)}
                </div>
              </div>
              <div className="p-4 bg-slate-50 border border-slate-200 rounded-lg">
                <div className="text-[11px] font-medium text-slate-500">Stock Alerts</div>
                <div className="text-xs font-mono font-semibold text-slate-900 mt-2">
                  <span className="text-amber-700">{stockReportSummary.lowCount} Low</span> ·{' '}
                  <span className="text-red-700">{stockReportSummary.outCount} Out of Stock</span>
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="text-xs text-slate-600">
                Showing {filteredProducts.length} product(s) for{' '}
                <strong className="text-slate-900">
                  {hasMultipleBranches
                    ? filterLocationId === 'all'
                      ? 'All Locations'
                      : branchNameById.get(filterLocationId) || 'Branch'
                    : activeTenant?.name || 'Store'}
                </strong>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => handleExportCsv(false)}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-slate-50 border border-slate-300 hover:bg-slate-100 rounded-md"
                >
                  <Download className="w-3.5 h-3.5" />
                  Export CSV
                </button>
                <button
                  type="button"
                  onClick={handleExportExcel}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-slate-50 border border-slate-300 hover:bg-slate-100 rounded-md"
                >
                  <FileSpreadsheet className="w-3.5 h-3.5" />
                  Export Excel
                </button>
              </div>
            </div>

            <div className="overflow-x-auto border-t border-slate-200">
              <table className="w-full text-left text-xs border-collapse">
                <thead>
                  <tr className="border-b border-slate-300 text-slate-800 bg-slate-50">
                    <th className="py-2.5 px-3 font-semibold">SKU</th>
                    <th className="py-2.5 px-3 font-semibold">Product</th>
                    {hasMultipleBranches && (
                      <th className="py-2.5 px-3 font-semibold">Location</th>
                    )}
                    <th className="py-2.5 px-3 font-semibold text-right">Unit Price</th>
                    <th className="py-2.5 px-3 font-semibold text-right">Current Stock</th>
                    <th className="py-2.5 px-3 font-semibold text-right">Stock Value (Cost)</th>
                    <th className="py-2.5 px-3 font-semibold text-right">Stock Value (Retail)</th>
                    <th className="py-2.5 px-3 font-semibold text-right">History</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 bg-white">
                  {filteredProducts.map((p) => {
                    const qty = getProductStockQty(p);
                    const thresh = Number(p.reorderThreshold || 0);
                    const costVal = Math.max(0, qty) * Number(p.purchaseCost || 0);
                    const retailVal = Math.max(0, qty) * Number(p.sellingPrice || 0);
                    return (
                      <tr key={p.id} className="hover:bg-slate-50">
                        <td className="py-2.5 px-3 font-mono text-slate-800">{p.sku}</td>
                        <td className="py-2.5 px-3 font-medium text-slate-900">{p.name}</td>
                        {hasMultipleBranches && (
                          <td className="py-2.5 px-3 text-slate-600">{getProductLocationLabel(p)}</td>
                        )}
                        <td className="py-2.5 px-3 text-right font-mono text-slate-700">
                          {formatMoney(p.sellingPrice, currency)}
                        </td>
                        <td
                          className={`py-2.5 px-3 text-right font-mono font-semibold ${
                            qty <= 0
                              ? 'text-red-700'
                              : qty <= thresh
                                ? 'text-amber-700'
                                : 'text-slate-900'
                          }`}
                        >
                          {formatProductQty(qty, p.allowDecimalQuantity !== false)} {p.baseUnit?.code}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono text-slate-800">
                          {formatMoney(costVal, currency)}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono font-semibold text-slate-900">
                          {formatMoney(retailVal, currency)}
                        </td>
                        <td className="py-2.5 px-3 text-right">
                          <button
                            type="button"
                            onClick={() => setHistoryProduct({ id: p.id, name: p.name })}
                            className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium border border-sky-300 text-sky-700 rounded hover:bg-sky-50"
                          >
                            <History className="w-3 h-3" />
                            History
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* TAB 3: Units of Measure */}
        {tab === 'units' && (
          <div className="p-5 grid grid-cols-1 lg:grid-cols-12 gap-6">
            <div className="lg:col-span-7 border border-slate-200 rounded-xl overflow-hidden">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 border-b border-slate-200 text-slate-500">
                  <tr>
                    <th className="px-4 py-3 font-medium">Code</th>
                    <th className="px-4 py-3 font-medium">Unit Name</th>
                    <th className="px-4 py-3 font-medium text-right">Decimal Precision</th>
                    {canManage && <th className="px-4 py-3 font-medium text-right">Action</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {units.map((u) => (
                    <tr key={u.id} className={editingUnit?.id === u.id ? 'bg-teal-50/50' : ''}>
                      <td className="px-4 py-3 font-mono font-semibold text-slate-900">{u.code}</td>
                      <td className="px-4 py-3 text-slate-800">{u.name}</td>
                      <td className="px-4 py-3 text-right font-mono text-slate-600">{u.precision}</td>
                      {canManage && (
                        <td className="px-4 py-3 text-right">
                          <button
                            type="button"
                            onClick={() => startEditUnit(u)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium text-teal-700 bg-white border border-teal-300 hover:bg-teal-50 rounded"
                          >
                            <Edit3 className="w-3 h-3" />
                            Edit
                          </button>
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {canManage && (
              <form
                onSubmit={handleSaveUnit}
                className="lg:col-span-5 bg-slate-50 border border-slate-200 rounded-xl p-5 space-y-4 h-fit"
              >
                <div className="flex items-center justify-between">
                  <h3 className="font-display font-semibold text-sm text-slate-900">
                    {editingUnit ? `Edit Unit — ${editingUnit.code}` : 'Add Unit of Measure'}
                  </h3>
                  {editingUnit && (
                    <button
                      type="button"
                      onClick={cancelEditUnit}
                      className="text-xs font-medium text-slate-500 hover:text-slate-800"
                    >
                      Cancel
                    </button>
                  )}
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Unit Code</label>
                  <input
                    type="text"
                    required
                    value={newUnitCode}
                    onChange={(e) => setNewUnitCode(e.target.value)}
                    placeholder="e.g., BOX, SHT, COIL"
                    className="w-full bg-white border border-slate-300 rounded-lg px-3 py-2 text-xs font-mono uppercase"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Unit Name</label>
                  <input
                    type="text"
                    required
                    value={newUnitName}
                    onChange={(e) => setNewUnitName(e.target.value)}
                    placeholder="e.g., Iron Sheet (3m)"
                    className="w-full bg-white border border-slate-300 rounded-lg px-3 py-2 text-xs"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Decimal Precision
                  </label>
                  <input
                    type="number"
                    min="0"
                    max="3"
                    value={newUnitPrecision}
                    onChange={(e) => setNewUnitPrecision(e.target.value)}
                    className="w-full bg-white border border-slate-300 rounded-lg px-3 py-2 text-xs font-mono"
                  />
                </div>
                <button
                  type="submit"
                  className="w-full py-2 text-xs font-semibold text-white bg-teal-700 hover:bg-teal-800 rounded-lg"
                >
                  {editingUnit ? 'Update Unit' : 'Create Unit'}
                </button>
              </form>
            )}
          </div>
        )}

        {/* TAB 4: Categories */}
        {tab === 'categories' && (
          <div className="p-5 grid grid-cols-1 lg:grid-cols-12 gap-6">
            <div className="lg:col-span-7 border border-slate-200 rounded-xl overflow-hidden">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 border-b border-slate-200 text-slate-500">
                  <tr>
                    <th className="px-4 py-3 font-medium">Category Name</th>
                    <th className="px-4 py-3 font-medium">Description</th>
                    {canManage && <th className="px-4 py-3 font-medium text-right">Action</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {categories.map((c) => {
                    const isEditingThis = editingCategory?.id === c.id;
                    return (
                      <tr key={c.id} className={isEditingThis ? 'bg-teal-50/50' : 'hover:bg-slate-50'}>
                        <td className="px-4 py-3 font-medium text-slate-900">{c.name}</td>
                        <td className="px-4 py-3 text-slate-500">{c.description || '-'}</td>
                        {canManage && (
                          <td className="px-4 py-3 text-right">
                            <button
                              type="button"
                              onClick={() => startEditCategory(c)}
                              className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-teal-800 border border-teal-200 bg-teal-50/70 hover:bg-teal-100 rounded"
                            >
                              <Edit3 className="w-3 h-3" />
                              Edit
                            </button>
                          </td>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            {canManage && (
              <form
                onSubmit={handleSaveCategory}
                className="lg:col-span-5 bg-slate-50 border border-slate-200 rounded-xl p-5 space-y-4 h-fit"
              >
                <div className="flex items-center justify-between gap-2">
                  <h3 className="font-display font-semibold text-sm text-slate-900">
                    {editingCategory ? `Edit Category — ${editingCategory.name}` : 'Add Category'}
                  </h3>
                  {editingCategory && (
                    <button
                      type="button"
                      onClick={cancelEditCategory}
                      className="text-xs font-medium text-slate-500 hover:text-slate-800"
                    >
                      Cancel
                    </button>
                  )}
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Category Name
                  </label>
                  <input
                    type="text"
                    required
                    value={newCatName}
                    onChange={(e) => setNewCatName(e.target.value)}
                    placeholder="e.g., Roofing & Timber"
                    className="w-full bg-white border border-slate-300 rounded-lg px-3 py-2 text-xs"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Description (optional)
                  </label>
                  <input
                    type="text"
                    value={newCatDesc}
                    onChange={(e) => setNewCatDesc(e.target.value)}
                    placeholder="Short category notes"
                    className="w-full bg-white border border-slate-300 rounded-lg px-3 py-2 text-xs"
                  />
                </div>
                <div className="flex items-center gap-2">
                  {editingCategory && (
                    <button
                      type="button"
                      onClick={cancelEditCategory}
                      className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-100 rounded-lg"
                    >
                      Cancel
                    </button>
                  )}
                  <button
                    type="submit"
                    className="flex-1 py-2 text-xs font-semibold text-white bg-teal-700 hover:bg-teal-800 rounded-lg"
                  >
                    {editingCategory ? 'Save Changes' : 'Create Category'}
                  </button>
                </div>
              </form>
            )}
          </div>
        )}
      </div>

      {/* Product Create/Edit/Duplicate Modal */}
      <Modal
        open={productModalOpen}
        onClose={() => setProductModalOpen(false)}
        title={
          editingProduct
            ? `Edit Product — ${editingProduct.sku}`
            : duplicatingFromSku
              ? `Duplicate Product — ${duplicatingFromSku}`
              : 'New Hardware Product'
        }
        subtitle="Configure base stock unit, pricing, reorder threshold, and alternative purchase/sale unit conversions."
        maxWidth="max-w-2xl"
      >
        <form onSubmit={handleSaveProduct} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                SKU (Unique per business)
              </label>
              <input
                type="text"
                required
                disabled={Boolean(editingProduct)}
                value={sku}
                onChange={(e) => setSku(e.target.value)}
                placeholder="e.g., ELC-TWE-40"
                className="w-full border border-slate-300 rounded-lg px-3 py-2 text-xs font-mono uppercase disabled:bg-slate-100"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Barcode (Optional)
              </label>
              <input
                type="text"
                value={barcode}
                onChange={(e) => setBarcode(e.target.value)}
                placeholder="EAN / UPC"
                className="w-full border border-slate-300 rounded-lg px-3 py-2 text-xs font-mono"
              />
            </div>
            <div className="sm:col-span-2">
              <label className="block text-xs font-medium text-slate-700 mb-1">Product Name</label>
              <input
                type="text"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g., Twin & Earth Cable 4.0mm"
                className="w-full border border-slate-300 rounded-lg px-3 py-2 text-xs"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Category</label>
              <select
                value={categoryId}
                onChange={(e) => setCategoryId(e.target.value)}
                className="w-full border border-slate-300 rounded-lg px-3 py-2 text-xs"
              >
                <option value="">Uncategorized</option>
                {categories.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Base Stock Unit
              </label>
              <select
                required
                value={baseUnitId}
                onChange={(e) => {
                  const nextBaseId = e.target.value;
                  const matchedOldAlt = altUnits.find((a) => a.unitId === nextBaseId);
                  setBaseUnitId(nextBaseId);
                  setAltUnits((prev) => prev.filter((a) => a.unitId !== nextBaseId));
                  if (matchedOldAlt && Number(matchedOldAlt.baseFactor) > 0) {
                    setStockConversionFactor(Number(matchedOldAlt.baseFactor).toFixed(2));
                  }
                  if (defaultSaleUnitId === nextBaseId || !altUnits.some((a) => a.unitId === defaultSaleUnitId && a.unitId !== nextBaseId)) {
                    setDefaultSaleUnitId(nextBaseId);
                  }
                }}
                className="w-full border border-slate-300 rounded-lg px-3 py-2 text-xs bg-white"
              >
                {units.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.code} — {u.name}
                  </option>
                ))}
              </select>
            </div>
            {editingProduct &&
              baseUnitId !== editingProduct.baseUnitId &&
              getProductStockQty(editingProduct) > 0 && (
                <div className="sm:col-span-2 p-3 rounded-lg border border-amber-200 bg-amber-50/70 space-y-2 text-xs">
                  <div className="font-medium text-amber-950">
                    Base unit changed from{' '}
                    <span className="font-mono font-semibold">{editingProduct.baseUnit?.code}</span> to{' '}
                    <span className="font-mono font-semibold">
                      {units.find((u) => u.id === baseUnitId)?.code || 'NEW'}
                    </span>{' '}
                    (Current stock: {formatQty(getProductStockQty(editingProduct), 2)}{' '}
                    {editingProduct.baseUnit?.code})
                  </div>
                  <div className="flex flex-wrap items-center gap-3">
                    <label className="inline-flex items-center gap-2 text-amber-900 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={convertStockOnUnitChange}
                        onChange={(e) => setConvertStockOnUnitChange(e.target.checked)}
                        className="rounded border-amber-400 text-teal-700"
                      />
                      Convert existing stock quantities by multiplier:
                    </label>
                    {convertStockOnUnitChange && (
                      <div className="inline-flex flex-wrap items-center gap-2">
                        <span className="font-mono text-amber-900">×</span>
                        <input
                          type="number"
                          step="0.01"
                          min="0.01"
                          value={stockConversionFactor}
                          onChange={(e) => setStockConversionFactor(e.target.value)}
                          className="w-24 bg-white border border-amber-300 rounded px-2 py-1 text-xs font-mono"
                        />
                        <span className="text-[11px] font-mono text-amber-800">
                          → {formatQty(getProductStockQty(editingProduct) * (Number(stockConversionFactor) || 0), 2)}{' '}
                          {units.find((u) => u.id === baseUnitId)?.code}
                        </span>
                        {Number(stockConversionFactor) > 1 && (
                          <button
                            type="button"
                            onClick={() => {
                              const factor = Number(stockConversionFactor);
                              if (factor > 0) {
                                setPurchaseCost((prev) => (Number(prev || 0) / factor).toFixed(2));
                                setSellingPrice((prev) => (Number(prev || 0) / factor).toFixed(2));
                              }
                            }}
                            className="px-2 py-1 text-[11px] font-semibold text-amber-950 bg-white border border-amber-300 hover:bg-amber-100 rounded"
                          >
                            Divide Cost &amp; Price ÷ {stockConversionFactor}
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                  <div className="text-[11px] text-amber-800">
                    Make sure Purchase Cost and Selling Price below are entered per 1{' '}
                    <span className="font-mono font-semibold">
                      {units.find((u) => u.id === baseUnitId)?.code || 'base unit'}
                    </span>{' '}
                    (not per pack/roll), otherwise profit margins will turn negative.
                  </div>
                </div>
              )}
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Purchase Cost per Base Unit ({currency})
              </label>
              <input
                type="number"
                step="0.01"
                min="0"
                required
                value={purchaseCost}
                onChange={(e) => setPurchaseCost(e.target.value)}
                className="w-full border border-slate-300 rounded-lg px-3 py-2 text-xs font-mono"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Selling Price per Base Unit ({currency})
              </label>
              <input
                type="number"
                step="0.01"
                min="0"
                required
                value={sellingPrice}
                onChange={(e) => setSellingPrice(e.target.value)}
                className="w-full border border-slate-300 rounded-lg px-3 py-2 text-xs font-mono"
              />
              {(() => {
                const costNum = Number(purchaseCost || 0);
                const priceNum = Number(sellingPrice || 0);
                const profit = priceNum - costNum;
                const margin = priceNum > 0 ? (profit / priceNum) * 100 : 0;
                if (priceNum <= 0 && costNum <= 0) return null;
                return (
                  <p
                    className={`mt-1 text-[11px] font-mono ${
                      profit < 0 ? 'text-red-700 font-semibold' : 'text-emerald-700'
                    }`}
                  >
                    {profit < 0
                      ? `Warning: Selling below cost (${formatMoney(profit, currency)} / ${margin.toFixed(2)}%)`
                      : `Margin: ${formatMoney(profit, currency)} (${margin.toFixed(2)}%)`}
                  </p>
                );
              })()}
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Reorder Threshold (Base Units)
              </label>
              <input
                type="number"
                step={allowDecimalQuantity ? '0.01' : '1'}
                min="0"
                value={reorderThreshold}
                onChange={(e) => setReorderThreshold(e.target.value)}
                className="w-full border border-slate-300 rounded-lg px-3 py-2 text-xs font-mono"
              />
            </div>
            {!editingProduct && (
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  {hasMultipleBranches ? `Opening Stock (${activeBranch?.code})` : 'Opening Stock'}
                </label>
                <input
                  type="number"
                  step={allowDecimalQuantity ? '0.01' : '1'}
                  min="0"
                  value={openingQty}
                  onChange={(e) => setOpeningQty(e.target.value)}
                  className="w-full border border-slate-300 rounded-lg px-3 py-2 text-xs font-mono"
                />
              </div>
            )}
          </div>

          {/* Product Reference Image Upload */}
          <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-lg flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3 min-w-0">
              <div className="w-16 h-16 rounded-lg border border-slate-200 bg-white overflow-hidden flex items-center justify-center shrink-0">
                {imageUrl ? (
                  <img src={imageUrl} alt={name || 'Product reference'} className="w-full h-full object-cover" />
                ) : (
                  <ImageIcon className="w-6 h-6 text-slate-300" />
                )}
              </div>
              <div className="min-w-0">
                <div className="text-xs font-semibold text-slate-900">Product Reference Image</div>
                <div className="text-[11px] text-slate-500">
                  Shown in POS tiles, product list, and product details (JPG, PNG, WebP).
                </div>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <button
                type="button"
                disabled={uploadingImage || fetchingAiImage}
                onClick={() => void handleFormFetchImageAi()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-indigo-700 bg-white border border-indigo-300 hover:bg-indigo-50 disabled:opacity-60 rounded-lg"
              >
                <Sparkles className="w-3.5 h-3.5" />
                {fetchingAiImage ? 'Fetching...' : 'Fetch with AI'}
              </button>
              <label className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-teal-800 bg-white border border-teal-300 hover:bg-teal-50 rounded-lg cursor-pointer">
                <Upload className="w-3.5 h-3.5" />
                {uploadingImage ? 'Uploading...' : imageUrl ? 'Change Image' : 'Upload Image'}
                <input
                  type="file"
                  accept="image/jpeg,image/png,image/webp,image/gif"
                  disabled={uploadingImage || fetchingAiImage}
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    e.target.value = '';
                    void handleFormImageUpload(file);
                  }}
                  className="hidden"
                />
              </label>
              {imageUrl && (
                <button
                  type="button"
                  onClick={() => setImageUrl(null)}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-red-600 bg-white border border-red-200 hover:bg-red-50 rounded-lg"
                >
                  <X className="w-3.5 h-3.5" />
                  Remove
                </button>
              )}
            </div>
          </div>

          <div className="space-y-2.5">
            <div className="flex flex-wrap items-center gap-6">
              <label className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={taxable}
                  onChange={(e) => setTaxable(e.target.checked)}
                  className="rounded border-slate-300 text-teal-700"
                />
                Product is subject to business tax ({activeTenant?.taxRate}%)
              </label>
              {editingProduct && (
                <label className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={isArchivedEdit}
                    onChange={(e) => setIsArchivedEdit(e.target.checked)}
                    className="rounded border-slate-300 text-amber-700"
                  />
                  Not for selling (Archive)
                </label>
              )}
            </div>
            <label className="flex items-start gap-2 text-xs text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={allowDecimalQuantity}
                onChange={(e) => setAllowDecimalQuantity(e.target.checked)}
                className="mt-0.5 rounded border-slate-300 text-teal-700"
              />
              <span>
                <span className="font-medium text-slate-900">Allow decimal quantities</span>
                <span className="block text-[11px] text-slate-500">
                  Uncheck for whole-unit products like tanks so fractional quantities like 0.30 cannot be entered.
                </span>
              </span>
            </label>
          </div>

          {/* Alternative Unit Conversions */}
          <div className="border-t border-slate-200 pt-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="text-xs font-semibold text-slate-900">
                  Convertible Sale / Purchase Units
                </div>
                <div className="text-[11px] text-slate-500">
                  Sell or buy in larger/smaller units (e.g., 1 Roll = 100 Metres, 1 Packet = 0.5 Kg)
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  const usedIds = new Set([baseUnitId, ...altUnits.map((a) => a.unitId)]);
                  const nextUnit = units.find((u) => !usedIds.has(u.id));
                  if (!nextUnit) {
                    showToast('All configured units of measure are already assigned to this product.', 'error');
                    return;
                  }
                  const defaultFactor = 10;
                  const suggested =
                    Number(sellingPrice) > 0
                      ? (Number(sellingPrice) * defaultFactor).toFixed(2)
                      : '0.00';
                  setAltUnits((prev) => [
                    ...prev,
                    {
                      unitId: nextUnit.id,
                      baseFactor: String(defaultFactor),
                      sellingPrice: suggested,
                      barcode: '',
                    },
                  ]);
                }}
                className="inline-flex items-center gap-1 text-xs font-medium text-teal-700 hover:text-teal-800"
              >
                <Plus className="w-3.5 h-3.5" />
                Add Convertible Unit
              </button>
            </div>

            {altUnits.length > 0 && (
              <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 bg-teal-50/60 border border-teal-200 rounded-lg text-xs">
                <span className="font-medium text-teal-950">Default unit selected in POS:</span>
                <select
                  value={
                    defaultSaleUnitId === baseUnitId || altUnits.some((a) => a.unitId === defaultSaleUnitId)
                      ? defaultSaleUnitId
                      : baseUnitId
                  }
                  onChange={(e) => setDefaultSaleUnitId(e.target.value)}
                  className="bg-white border border-teal-300 rounded px-2.5 py-1 text-xs font-medium text-slate-900"
                >
                  {(() => {
                    const baseU = units.find((u) => u.id === baseUnitId);
                    return (
                      <option value={baseUnitId}>
                        {baseU ? `${baseU.code} — ${baseU.name} (Base)` : 'Base Unit'}
                      </option>
                    );
                  })()}
                  {altUnits.map((alt, i) => {
                    const u = units.find((item) => item.id === alt.unitId);
                    return (
                      <option key={`${alt.unitId}-${i}`} value={alt.unitId}>
                        {u ? `${u.code} — ${u.name}` : 'Unit'}
                      </option>
                    );
                  })}
                </select>
              </div>
            )}

            {altUnits.map((alt, idx) => {
              const baseU = units.find((u) => u.id === baseUnitId);
              const altU = units.find((u) => u.id === alt.unitId);
              const takenByOthers = new Set(
                altUnits.filter((_, i) => i !== idx).map((a) => a.unitId)
              );
              const factorNum = Number(alt.baseFactor || 0);
              const suggestedPrice =
                factorNum > 0 && Number(sellingPrice) > 0
                  ? (factorNum * Number(sellingPrice)).toFixed(2)
                  : null;

              return (
                <div
                  key={idx}
                  className="bg-slate-50 p-3 rounded-lg border border-slate-200 space-y-2"
                >
                  <div className="grid grid-cols-12 gap-2 items-end">
                    <div className="col-span-12 sm:col-span-4">
                      <label className="block text-[11px] font-medium text-slate-600 mb-1">
                        Convertible Unit
                      </label>
                      <select
                        value={alt.unitId}
                        onChange={(e) => {
                          const nextId = e.target.value;
                          setAltUnits((prev) =>
                            prev.map((row, i) => (i === idx ? { ...row, unitId: nextId } : row))
                          );
                          if (defaultSaleUnitId === alt.unitId) {
                            setDefaultSaleUnitId(nextId);
                          }
                        }}
                        className="w-full bg-white border border-slate-300 rounded px-2 py-1.5 text-xs"
                      >
                        {units
                          .filter((u) => u.id !== baseUnitId && (!takenByOthers.has(u.id) || u.id === alt.unitId))
                          .map((u) => (
                            <option key={u.id} value={u.id}>
                              {u.code} — {u.name}
                            </option>
                          ))}
                      </select>
                    </div>
                    <div className="col-span-5 sm:col-span-3">
                      <label className="block text-[11px] font-medium text-slate-600 mb-1">
                        Qty in {baseU?.code || 'Base'}
                      </label>
                      <input
                        type="number"
                        step="0.01"
                        min="0.01"
                        required
                        placeholder="e.g. 100"
                        value={alt.baseFactor}
                        onChange={(e) =>
                          setAltUnits((prev) =>
                            prev.map((row, i) =>
                              i === idx ? { ...row, baseFactor: e.target.value } : row
                            )
                          )
                        }
                        className="w-full bg-white border border-slate-300 rounded px-2 py-1.5 text-xs font-mono"
                      />
                    </div>
                    <div className="col-span-5 sm:col-span-4">
                      <label className="block text-[11px] font-medium text-slate-600 mb-1">
                        Selling Price ({currency})
                      </label>
                      <input
                        type="number"
                        step="0.01"
                        min="0"
                        required
                        placeholder="Unit Price"
                        value={alt.sellingPrice}
                        onChange={(e) =>
                          setAltUnits((prev) =>
                            prev.map((row, i) =>
                              i === idx ? { ...row, sellingPrice: e.target.value } : row
                            )
                          )
                        }
                        className="w-full bg-white border border-slate-300 rounded px-2 py-1.5 text-xs font-mono"
                      />
                    </div>
                    <div className="col-span-2 sm:col-span-1 text-right pb-0.5">
                      <button
                        type="button"
                        onClick={() => {
                          setAltUnits((prev) => prev.filter((_, i) => i !== idx));
                          if (defaultSaleUnitId === alt.unitId) {
                            setDefaultSaleUnitId(baseUnitId);
                          }
                        }}
                        title="Remove convertible unit"
                        className="text-slate-400 hover:text-red-600 p-1"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-600">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-teal-800">
                        1 {altU?.code || 'UNIT'} = {alt.baseFactor || '?'} {baseU?.code || 'BASE'}
                      </span>
                      {factorNum > 0 && Number(purchaseCost || 0) > 0 && (() => {
                        const unitCost = factorNum * Number(purchaseCost || 0);
                        const unitPrice = Number(alt.sellingPrice || 0);
                        const unitProfit = unitPrice - unitCost;
                        const unitMargin = unitPrice > 0 ? (unitProfit / unitPrice) * 100 : 0;
                        return (
                          <span
                            className={`font-mono ${
                              unitProfit < 0 ? 'text-red-700 font-semibold' : 'text-slate-500'
                            }`}
                          >
                            · Cost {formatMoney(unitCost, currency)} ({unitMargin.toFixed(2)}%)
                          </span>
                        );
                      })()}
                    </div>
                    <div className="flex items-center gap-2">
                      <input
                        type="text"
                        placeholder="Optional unit barcode"
                        value={alt.barcode}
                        onChange={(e) =>
                          setAltUnits((prev) =>
                            prev.map((row, i) =>
                              i === idx ? { ...row, barcode: e.target.value } : row
                            )
                          )
                        }
                        className="w-36 bg-white border border-slate-200 rounded px-2 py-0.5 text-[11px] font-mono"
                      />
                      {suggestedPrice && (
                        <button
                          type="button"
                          onClick={() =>
                            setAltUnits((prev) =>
                              prev.map((row, i) =>
                                i === idx ? { ...row, sellingPrice: suggestedPrice } : row
                              )
                            )
                          }
                          className="text-[11px] font-medium text-teal-700 hover:text-teal-800 hover:underline whitespace-nowrap"
                        >
                          Use {formatMoney(suggestedPrice, currency)}
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>

          <div className="flex justify-end gap-3 pt-2">
            <button
              type="button"
              onClick={() => setProductModalOpen(false)}
              className="px-4 py-2 text-xs font-medium text-slate-700 border border-slate-300 rounded-lg"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="px-4 py-2 text-xs font-semibold text-white bg-teal-700 hover:bg-teal-800 rounded-lg"
            >
              {saving ? 'Saving...' : 'Save Product'}
            </button>
          </div>
        </form>
      </Modal>

      {/* Fixed Viewport Actions Popover Menu */}
      {actionMenu && (
        <div
          style={{ top: actionMenu.top, left: actionMenu.left }}
          onClick={(e) => e.stopPropagation()}
          className="fixed w-56 bg-white border border-slate-200 rounded-md shadow-lg py-1.5 z-50 text-xs text-slate-600"
        >
          <button
            type="button"
            onClick={() => {
              const p = actionMenu.product;
              setActionMenu(null);
              setLabelsProduct(p);
            }}
            className="w-full px-3.5 py-2 text-left hover:bg-slate-50 hover:text-slate-900 flex items-center gap-2.5"
          >
            <ScanBarcode className="w-4 h-4 text-slate-500" />
            Labels
          </button>
          <button
            type="button"
            onClick={() => {
              const p = actionMenu.product;
              setActionMenu(null);
              setViewProduct(p);
            }}
            className="w-full px-3.5 py-2 text-left hover:bg-slate-50 hover:text-slate-900 flex items-center gap-2.5"
          >
            <Eye className="w-4 h-4 text-slate-500" />
            View
          </button>
          {canManage && (
            <button
              type="button"
              onClick={() => {
                const p = actionMenu.product;
                setActionMenu(null);
                openEditProduct(p);
              }}
              className="w-full px-3.5 py-2 text-left hover:bg-slate-50 hover:text-slate-900 flex items-center gap-2.5"
            >
              <Edit3 className="w-4 h-4 text-slate-500" />
              Edit
            </button>
          )}

          <div className="my-1.5 border-t border-slate-200" />

          {(canManage || hasPermission('inventory:adjust')) && (
            <button
              type="button"
              onClick={() => {
                const p = actionMenu.product;
                setActionMenu(null);
                setOpeningStockProduct(p);
              }}
              className="w-full px-3.5 py-2 text-left hover:bg-slate-50 hover:text-slate-900 flex items-center gap-2.5"
            >
              <Database className="w-4 h-4 text-slate-500" />
              Adjust / Add Stock
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              const p = actionMenu.product;
              setActionMenu(null);
              setHistoryProduct({ id: p.id, name: p.name });
            }}
            className="w-full px-3.5 py-2 text-left hover:bg-slate-50 hover:text-slate-900 flex items-center gap-2.5"
          >
            <History className="w-4 h-4 text-slate-500" />
            Product stock history
          </button>
          {canManage && (
            <button
              type="button"
              onClick={() => {
                const p = actionMenu.product;
                setActionMenu(null);
                openImageModalFor(p);
              }}
              className="w-full px-3.5 py-2 text-left hover:bg-slate-50 hover:text-slate-900 flex items-center gap-2.5"
            >
              <ImageIcon className="w-4 h-4 text-slate-500" />
              {actionMenu.product.imageUrl ? 'Reference Image' : 'Upload / Fetch Image'}
            </button>
          )}
          {canManage && (
            <button
              type="button"
              onClick={() => {
                const p = actionMenu.product;
                setActionMenu(null);
                openDuplicateProduct(p);
              }}
              className="w-full px-3.5 py-2 text-left hover:bg-slate-50 hover:text-slate-900 flex items-center gap-2.5"
            >
              <Copy className="w-4 h-4 text-slate-500" />
              Duplicate Product
            </button>
          )}
        </div>
      )}

      <ProductImportModal
        open={importModalOpen}
        onClose={() => setImportModalOpen(false)}
        onImported={loadAll}
      />

      <ProductHistoryModal
        open={Boolean(historyProduct)}
        productId={historyProduct?.id || null}
        productLabel={historyProduct?.name}
        onClose={() => setHistoryProduct(null)}
      />

      <ProductLabelsModal
        open={Boolean(labelsProduct)}
        product={labelsProduct}
        onClose={() => setLabelsProduct(null)}
      />

      <ProductViewModal
        open={Boolean(viewProduct)}
        product={viewProduct}
        canManage={canManage}
        onClose={() => setViewProduct(null)}
        onEdit={openEditProduct}
        onHistory={(p) => setHistoryProduct({ id: p.id, name: p.name })}
        onImageUpdated={loadAll}
      />

      <ProductOpeningStockModal
        open={Boolean(openingStockProduct)}
        product={openingStockProduct}
        onClose={() => setOpeningStockProduct(null)}
        onSaved={loadAll}
      />

      <Modal
        open={Boolean(imageModalProduct)}
        onClose={() => !uploadingImage && !fetchingAiImage && setImageModalProduct(null)}
        title={imageModalProduct ? `Reference Image — ${imageModalProduct.name}` : 'Product Image'}
        subtitle={imageModalProduct ? `SKU: ${imageModalProduct.sku}` : undefined}
        maxWidth="max-w-md"
      >
        {imageModalProduct && (
          <div className="space-y-4">
            <div className="w-full h-64 rounded-xl border border-slate-200 bg-slate-50 overflow-hidden flex items-center justify-center">
              {imageModalProduct.imageUrl ? (
                <img
                  src={imageModalProduct.imageUrl}
                  alt={imageModalProduct.name}
                  className="max-w-full max-h-full object-contain"
                />
              ) : (
                <div className="text-center text-slate-400 space-y-2 px-4">
                  <ImageIcon className="w-10 h-10 mx-auto text-slate-300" />
                  <p className="text-xs">No reference image uploaded yet for this item.</p>
                </div>
              )}
            </div>

            {aiImageSource?.url && (
              <div className="text-[11px] text-slate-500 truncate">
                AI source:{' '}
                <a
                  href={aiImageSource.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-teal-700 hover:underline"
                >
                  {aiImageSource.title || aiImageSource.url}
                </a>
              </div>
            )}

            {canManage && (
              <div className="p-3 bg-indigo-50/60 border border-indigo-200 rounded-lg space-y-2">
                <label className="block text-[11px] font-semibold text-indigo-950">
                  Fetch product photo from internet with AI
                </label>
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={aiImageQuery}
                    onChange={(e) => setAiImageQuery(e.target.value)}
                    placeholder="Refine product search description..."
                    className="flex-1 min-w-0 bg-white border border-indigo-200 rounded-lg px-2.5 py-1.5 text-xs text-slate-900"
                  />
                  <button
                    type="button"
                    disabled={fetchingAiImage || uploadingImage}
                    onClick={() => void handleQuickFetchImageAi(imageModalProduct, aiImageQuery)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 rounded-lg shrink-0"
                  >
                    <Sparkles className="w-3.5 h-3.5" />
                    {fetchingAiImage ? 'Searching...' : 'Fetch with AI'}
                  </button>
                </div>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-end gap-2">
              <button
                type="button"
                disabled={fetchingAiImage || uploadingImage}
                onClick={() => setImageModalProduct(null)}
                className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg"
              >
                Close
              </button>
              {canManage && imageModalProduct.imageUrl && (
                <button
                  type="button"
                  disabled={uploadingImage || fetchingAiImage}
                  onClick={() => void handleQuickProductImageChange(imageModalProduct, null)}
                  className="px-3.5 py-2 text-xs font-medium text-red-600 bg-white border border-red-200 hover:bg-red-50 rounded-lg"
                >
                  Remove Image
                </button>
              )}
              {canManage && (
                <label className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-teal-700 hover:bg-teal-800 rounded-lg cursor-pointer">
                  <Upload className="w-3.5 h-3.5" />
                  {uploadingImage
                    ? 'Uploading...'
                    : imageModalProduct.imageUrl
                      ? 'Replace Image'
                      : 'Upload Image'}
                  <input
                    type="file"
                    accept="image/jpeg,image/png,image/webp,image/gif"
                    disabled={uploadingImage || fetchingAiImage}
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      e.target.value = '';
                      if (file) {
                        void handleQuickProductImageChange(imageModalProduct, file);
                      }
                    }}
                    className="hidden"
                  />
                </label>
              )}
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
