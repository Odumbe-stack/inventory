import React, { useEffect, useMemo, useState } from 'react';
import { Printer, Edit3, History, Image as ImageIcon, Sparkles, Upload } from 'lucide-react';
import { Modal } from '../components/ui/Modal';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../components/ui/Toast';
import { formatMoney, formatProductQty, formatQty, isWholeNumberQty } from '../utils/formatters';
import { fetchProductImageViaAi, uploadProductImage } from '../utils/imageUpload';
import type { Product } from '../types/hims';

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function generateBarcodeBars(code: string): number[] {
  const input = code || '0000';
  const bars: number[] = [2, 1, 1, 2]; // start guard
  for (let i = 0; i < input.length; i += 1) {
    const ch = input.charCodeAt(i);
    bars.push(((ch >> 0) & 1) + 1);
    bars.push(((ch >> 1) & 1) + 1);
    bars.push(((ch >> 2) & 1) + 1);
    bars.push(((ch >> 3) & 1) + 1);
    bars.push(((ch >> 4) & 1) + 1);
    bars.push(1);
  }
  bars.push(2, 1, 2); // end guard
  return bars;
}

function BarcodeSvg({ value }: { value: string }) {
  const bars = useMemo(() => generateBarcodeBars(value), [value]);
  let x = 0;
  const rects: Array<{ x: number; w: number }> = [];
  bars.forEach((w, idx) => {
    if (idx % 2 === 0) {
      rects.push({ x, w });
    }
    x += w;
  });

  return (
    <svg
      viewBox={`0 0 ${Math.max(x, 1)} 36`}
      className="w-full h-9 max-w-[180px] mx-auto"
      preserveAspectRatio="none"
      aria-label={`Barcode for ${value}`}
    >
      {rects.map((r, i) => (
        <rect key={i} x={r.x} y={0} width={r.w} height={36} fill="#0f172a" />
      ))}
    </svg>
  );
}

interface ProductLabelsModalProps {
  open: boolean;
  product: Product | null;
  onClose: () => void;
}

export function ProductLabelsModal({ open, product, onClose }: ProductLabelsModalProps) {
  const { activeTenant } = useAuth();
  const [labelQty, setLabelQty] = useState('6');
  const [showBusinessName, setShowBusinessName] = useState(true);
  const [showProductName, setShowProductName] = useState(true);
  const [showPrice, setShowPrice] = useState(true);
  const [showTaxTag, setShowTaxTag] = useState(true);
  const [codeSource, setCodeSource] = useState<'auto' | 'sku' | 'barcode'>('auto');

  useEffect(() => {
    if (open) {
      setLabelQty('6');
      setCodeSource('auto');
    }
  }, [open, product?.id]);

  if (!product) return null;

  const currency = activeTenant?.currency || 'KES';
  const count = Math.min(48, Math.max(1, Number(labelQty) || 1));
  const codeValue =
    codeSource === 'barcode'
      ? product.barcode || product.sku
      : codeSource === 'sku'
        ? product.sku
        : product.barcode || product.sku;
  const taxText = product.taxable
    ? `Inc. VAT ${Number(activeTenant?.taxRate || 16)}%`
    : 'Tax Exempt';

  const handlePrint = () => {
    const bars = generateBarcodeBars(codeValue);
    let x = 0;
    const barRects = bars
      .map((w, idx) => {
        const rect =
          idx % 2 === 0 ? `<rect x="${x}" y="0" width="${w}" height="34" fill="#0f172a"/>` : '';
        x += w;
        return rect;
      })
      .join('');

    const cardHtml = `
      <div class="label-card">
        ${showBusinessName ? `<div class="biz">${escapeHtml(activeTenant?.name || 'Hardware Store')}</div>` : ''}
        ${showProductName ? `<div class="name">${escapeHtml(product.name)}</div>` : ''}
        <svg viewBox="0 0 ${Math.max(x, 1)} 34" class="barcode" preserveAspectRatio="none">${barRects}</svg>
        <div class="sku">${escapeHtml(codeValue)}</div>
        ${
          showPrice
            ? `<div class="price">${escapeHtml(formatMoney(product.sellingPrice, currency))}${
                showTaxTag ? ` <span class="tax">${escapeHtml(taxText)}</span>` : ''
              }</div>`
            : ''
        }
      </div>
    `;

    const iframe = document.createElement('iframe');
    iframe.style.position = 'fixed';
    iframe.style.right = '0';
    iframe.style.bottom = '0';
    iframe.style.width = '0';
    iframe.style.height = '0';
    iframe.style.border = '0';
    document.body.appendChild(iframe);

    const doc = iframe.contentWindow?.document;
    if (!doc) {
      document.body.removeChild(iframe);
      return;
    }

    doc.open();
    doc.write(`
      <!doctype html>
      <html>
        <head>
          <title>Labels - ${escapeHtml(product.sku)}</title>
          <style>
            * { box-sizing: border-box; font-family: system-ui, -apple-system, sans-serif; }
            body { margin: 12px; color: #0f172a; }
            .grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 10px; }
            .label-card { border: 1px dashed #94a3b8; border-radius: 6px; padding: 10px; text-align: center; page-break-inside: avoid; }
            .biz { font-size: 9px; font-weight: 700; text-transform: uppercase; color: #475569; margin-bottom: 2px; }
            .name { font-size: 11px; font-weight: 600; margin-bottom: 6px; }
            .barcode { width: 100%; max-width: 160px; height: 32px; display: block; margin: 0 auto; }
            .sku { font-family: monospace; font-size: 10px; margin-top: 3px; color: #334155; }
            .price { font-family: monospace; font-size: 13px; font-weight: 700; margin-top: 4px; }
            .tax { font-size: 9px; font-weight: 500; color: #64748b; }
          </style>
        </head>
        <body>
          <div class="grid">${Array.from({ length: count }).map(() => cardHtml).join('')}</div>
        </body>
      </html>
    `);
    doc.close();
    iframe.contentWindow?.focus();
    iframe.contentWindow?.print();
    setTimeout(() => {
      if (document.body.contains(iframe)) {
        document.body.removeChild(iframe);
      }
    }, 1000);
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={`Print Labels — ${product.name}`}
      subtitle={`SKU: ${product.sku}${product.barcode ? ` · Barcode: ${product.barcode}` : ''}`}
      maxWidth="max-w-3xl"
    >
      <div className="space-y-5">
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 p-4 bg-slate-50 border border-slate-200 rounded-lg">
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Number of Labels (1–48)
            </label>
            <input
              type="number"
              min="1"
              max="48"
              value={labelQty}
              onChange={(e) => setLabelQty(e.target.value)}
              className="w-full bg-white border border-slate-300 rounded-lg px-3 py-1.5 text-xs font-mono"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">Barcode Source</label>
            <select
              value={codeSource}
              onChange={(e) => setCodeSource(e.target.value as typeof codeSource)}
              className="w-full bg-white border border-slate-300 rounded-lg px-3 py-1.5 text-xs"
            >
              <option value="auto">Auto ({product.barcode ? 'Barcode' : 'SKU'})</option>
              <option value="sku">SKU ({product.sku})</option>
              {product.barcode && <option value="barcode">Barcode ({product.barcode})</option>}
            </select>
          </div>
          <div className="flex flex-col justify-center gap-1.5 text-xs text-slate-700">
            <label className="inline-flex items-center gap-2">
              <input
                type="checkbox"
                checked={showBusinessName}
                onChange={(e) => setShowBusinessName(e.target.checked)}
                className="rounded border-slate-300 text-teal-700"
              />
              Business name
            </label>
            <label className="inline-flex items-center gap-2">
              <input
                type="checkbox"
                checked={showProductName}
                onChange={(e) => setShowProductName(e.target.checked)}
                className="rounded border-slate-300 text-teal-700"
              />
              Product name
            </label>
            <label className="inline-flex items-center gap-2">
              <input
                type="checkbox"
                checked={showPrice}
                onChange={(e) => setShowPrice(e.target.checked)}
                className="rounded border-slate-300 text-teal-700"
              />
              Price ({showTaxTag ? 'with tax tag' : 'price only'})
            </label>
            {showPrice && (
              <label className="inline-flex items-center gap-2 pl-5 text-[11px] text-slate-600">
                <input
                  type="checkbox"
                  checked={showTaxTag}
                  onChange={(e) => setShowTaxTag(e.target.checked)}
                  className="rounded border-slate-300 text-teal-700"
                />
                Show VAT/Tax text
              </label>
            )}
          </div>
        </div>

        {/* Live Label Sheet Preview */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 max-h-72 overflow-y-auto p-1">
          {Array.from({ length: Math.min(count, 12) }).map((_, i) => (
            <div
              key={i}
              className="border border-dashed border-slate-300 rounded-lg p-3 text-center bg-white space-y-1"
            >
              {showBusinessName && (
                <div className="text-[10px] font-bold uppercase tracking-wider text-slate-500 truncate">
                  {activeTenant?.name || 'Hardware Store'}
                </div>
              )}
              {showProductName && (
                <div className="text-xs font-semibold text-slate-900 truncate" title={product.name}>
                  {product.name}
                </div>
              )}
              <div className="pt-1">
                <BarcodeSvg value={codeValue} />
              </div>
              <div className="font-mono text-[11px] text-slate-600">{codeValue}</div>
              {showPrice && (
                <div className="font-mono text-sm font-bold text-slate-900">
                  {formatMoney(product.sellingPrice, currency)}
                  {showTaxTag && (
                    <span className="ml-1 font-sans text-[10px] font-normal text-slate-500">
                      {taxText}
                    </span>
                  )}
                </div>
              )}
            </div>
          ))}
        </div>
        {count > 12 && (
          <div className="text-[11px] text-slate-500 text-center">
            Showing 12 of {count} labels in preview — all {count} labels will print.
          </div>
        )}

        <div className="flex justify-end gap-3 pt-2 border-t border-slate-200">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 text-xs font-medium text-slate-700 border border-slate-300 rounded-lg"
          >
            Close
          </button>
          <button
            type="button"
            onClick={handlePrint}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-teal-700 hover:bg-teal-800 rounded-lg"
          >
            <Printer className="w-3.5 h-3.5" />
            Print {count} Label{count === 1 ? '' : 's'}
          </button>
        </div>
      </div>
    </Modal>
  );
}

interface ProductViewModalProps {
  open: boolean;
  product: Product | null;
  canManage: boolean;
  onClose: () => void;
  onEdit: (product: Product) => void;
  onHistory: (product: Product) => void;
  onImageUpdated?: () => Promise<void> | void;
}

export function ProductViewModal({
  open,
  product,
  canManage,
  onClose,
  onEdit,
  onHistory,
  onImageUpdated,
}: ProductViewModalProps) {
  const { activeTenant, branches, apiFetch } = useAuth();
  const { showToast } = useToast();
  const [localImageUrl, setLocalImageUrl] = useState<string | null>(null);
  const [uploadingImage, setUploadingImage] = useState(false);
  const [fetchingAiImage, setFetchingAiImage] = useState(false);

  useEffect(() => {
    setLocalImageUrl(product?.imageUrl || null);
  }, [product]);

  if (!product) return null;

  const currency = activeTenant?.currency || 'KES';
  const hasMultipleBranches = branches.length > 1;
  const cost = Number(product.purchaseCost || 0);
  const price = Number(product.sellingPrice || 0);
  const marginPct = price > 0 ? (((price - cost) / price) * 100).toFixed(2) : '0.00';
  const totalStock = product.balances.reduce((acc, b) => acc + Number(b.quantity || 0), 0);
  const totalDamaged = product.balances.reduce((acc, b) => acc + Number(b.damagedQuantity || 0), 0);
  const totalTransit = product.balances.reduce((acc, b) => acc + Number(b.inTransitQuantity || 0), 0);

  const handleUploadPhoto = async (file: File | undefined) => {
    if (!file) return;
    setUploadingImage(true);
    try {
      const uploadedUrl = await uploadProductImage(file, apiFetch);
      await apiFetch(`/products/${product.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ imageUrl: uploadedUrl }),
      });
      setLocalImageUrl(uploadedUrl);
      showToast('Product reference image updated.');
      await onImageUpdated?.();
    } catch (err: unknown) {
      showToast((err as Error)?.message || 'Failed to upload image.', 'error');
    } finally {
      setUploadingImage(false);
    }
  };

  const handleFetchPhotoAi = async () => {
    setFetchingAiImage(true);
    try {
      const res = await fetchProductImageViaAi(
        {
          productId: product.id,
          productName: product.name,
          sku: product.sku,
          categoryName: product.category?.name,
          saveToProduct: true,
        },
        apiFetch
      );
      setLocalImageUrl(res.imageUrl);
      showToast('Fetched product photo from web using AI.');
      await onImageUpdated?.();
    } catch (err: unknown) {
      showToast((err as Error)?.message || 'Failed to fetch image via AI.', 'error');
    } finally {
      setFetchingAiImage(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={product.name}
      subtitle={`SKU: ${product.sku}${product.barcode ? ` · Barcode: ${product.barcode}` : ''}`}
      maxWidth="max-w-3xl"
    >
      <div className="space-y-5">
        <div className="flex flex-col sm:flex-row gap-4 p-4 bg-slate-50 border border-slate-200 rounded-lg text-xs">
          <div className="flex flex-col items-center gap-2 shrink-0">
            <div className="w-28 h-28 rounded-lg border border-slate-200 bg-white overflow-hidden flex items-center justify-center">
              {localImageUrl ? (
                <img src={localImageUrl} alt={product.name} className="w-full h-full object-cover" />
              ) : (
                <ImageIcon className="w-8 h-8 text-slate-300" />
              )}
            </div>
            {canManage && (
              <div className="flex flex-col gap-1.5 w-full">
                <label className="inline-flex items-center justify-center gap-1 px-2.5 py-1 text-[11px] font-medium text-teal-800 bg-white border border-teal-200 hover:bg-teal-50 rounded cursor-pointer">
                  <Upload className="w-3 h-3" />
                  {uploadingImage ? 'Uploading...' : localImageUrl ? 'Change Photo' : 'Upload Photo'}
                  <input
                    type="file"
                    accept="image/jpeg,image/png,image/webp,image/gif"
                    disabled={uploadingImage || fetchingAiImage}
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      e.target.value = '';
                      void handleUploadPhoto(file);
                    }}
                    className="hidden"
                  />
                </label>
                <button
                  type="button"
                  disabled={fetchingAiImage || uploadingImage}
                  onClick={() => void handleFetchPhotoAi()}
                  className="inline-flex items-center justify-center gap-1 px-2.5 py-1 text-[11px] font-medium text-indigo-700 bg-white border border-indigo-200 hover:bg-indigo-50 disabled:opacity-60 rounded"
                >
                  <Sparkles className="w-3 h-3" />
                  {fetchingAiImage ? 'Fetching...' : 'Fetch with AI'}
                </button>
              </div>
            )}
          </div>

          <div className="flex-1 grid grid-cols-2 sm:grid-cols-3 gap-4">
            <div>
              <div className="text-slate-500">Category</div>
            <div className="font-semibold text-slate-900 mt-0.5">
              {product.category?.name || 'Uncategorized'}
            </div>
          </div>
          <div>
            <div className="text-slate-500">Base Stock Unit</div>
            <div className="font-semibold text-slate-900 mt-0.5">
              {product.baseUnit?.code} — {product.baseUnit?.name}
            </div>
          </div>
          <div>
            <div className="text-slate-500">Product Type</div>
            <div className="font-semibold text-slate-900 mt-0.5">
              {product.units.filter((u) => u.unitId !== product.baseUnitId).length > 0
                ? 'Multi-Unit'
                : 'Single'}
            </div>
          </div>
          <div>
            <div className="text-slate-500">Unit Purchase Cost</div>
            <div className="font-mono font-semibold text-slate-900 mt-0.5">
              {formatMoney(cost, currency)}
            </div>
          </div>
          <div>
            <div className="text-slate-500">Selling Price (Margin)</div>
            <div className="font-mono font-semibold text-slate-900 mt-0.5">
              {formatMoney(price, currency)}{' '}
              <span className="text-teal-700 font-normal">({marginPct}%)</span>
            </div>
          </div>
              <div>
                <div className="text-slate-500">Tax / Selling Status</div>
                <div className="font-semibold text-slate-900 mt-0.5">
                  {product.taxable ? `VAT ${Number(activeTenant?.taxRate || 16)}%` : 'Exempt'} ·{' '}
                  <span className={product.isArchived ? 'text-amber-700' : 'text-emerald-700'}>
                    {product.isArchived ? 'Not for selling' : 'Active'}
                  </span>
                </div>
              </div>
              <div>
                <div className="text-slate-500">Quantity Entry</div>
                <div className="font-semibold text-slate-900 mt-0.5">
                  {product.allowDecimalQuantity === false ? 'Whole numbers only' : 'Decimals allowed'}
                </div>
              </div>
            </div>
          </div>

        {/* Unit Conversions */}
        <div className="border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-4 py-2.5 bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-800">
            Units &amp; Conversions
          </div>
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-200 text-slate-500 bg-white">
              <tr>
                <th className="px-4 py-2 font-medium">Unit</th>
                <th className="px-4 py-2 font-medium text-right">Conversion (to Base)</th>
                <th className="px-4 py-2 font-medium text-right">Selling Price</th>
                <th className="px-4 py-2 font-medium">Barcode</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 bg-white">
              {product.units.map((u) => (
                <tr key={u.id}>
                  <td className="px-4 py-2 font-mono font-semibold text-slate-900">
                    {u.unit?.code} — {u.unit?.name}
                    {u.unitId === product.baseUnitId ? ' (Base)' : ''}
                  </td>
                  <td className="px-4 py-2 text-right font-mono text-slate-700">
                    1 {u.unit?.code} = {formatQty(u.baseFactor, 2)} {product.baseUnit?.code}
                  </td>
                  <td className="px-4 py-2 text-right font-mono font-semibold text-slate-900">
                    {formatMoney(u.sellingPrice, currency)}
                  </td>
                  <td className="px-4 py-2 font-mono text-slate-500">{u.barcode || '-'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {/* Stock Breakdown */}
        {hasMultipleBranches ? (
          <div className="border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-4 py-2.5 bg-slate-50 border-b border-slate-200 flex items-center justify-between text-xs font-semibold text-slate-800">
              <span>Branch Stock Breakdown</span>
              <span className="font-mono">
                Total: {formatProductQty(totalStock, product.allowDecimalQuantity !== false)} {product.baseUnit?.code}
              </span>
            </div>
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 text-slate-500 bg-white">
                <tr>
                  <th className="px-4 py-2 font-medium">Business Location</th>
                  <th className="px-4 py-2 font-medium text-right">Available</th>
                  <th className="px-4 py-2 font-medium text-right">Damaged</th>
                  <th className="px-4 py-2 font-medium text-right">In Transit</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 bg-white">
                {branches.map((br) => {
                  const bal = product.balances.find((b) => b.branchId === br.id);
                  const allowDec = product.allowDecimalQuantity !== false;
                  return (
                    <tr key={br.id}>
                      <td className="px-4 py-2 text-slate-800">
                        <span className="font-mono font-semibold">{br.code}</span> — {br.name}
                      </td>
                      <td className="px-4 py-2 text-right font-mono font-semibold text-slate-900">
                        {formatProductQty(bal?.quantity || 0, allowDec)} {product.baseUnit?.code}
                      </td>
                      <td className="px-4 py-2 text-right font-mono text-slate-600">
                        {formatProductQty(bal?.damagedQuantity || 0, allowDec)}
                      </td>
                      <td className="px-4 py-2 text-right font-mono text-slate-600">
                        {formatProductQty(bal?.inTransitQuantity || 0, allowDec)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="grid grid-cols-3 gap-4 p-4 bg-slate-50 border border-slate-200 rounded-lg text-xs">
            <div>
              <div className="text-slate-500">Available Stock</div>
              <div className="font-mono font-semibold text-slate-900 mt-0.5">
                {formatProductQty(totalStock, product.allowDecimalQuantity !== false)} {product.baseUnit?.code}
              </div>
            </div>
            <div>
              <div className="text-slate-500">Damaged</div>
              <div className="font-mono font-semibold text-slate-700 mt-0.5">
                {formatProductQty(totalDamaged, product.allowDecimalQuantity !== false)} {product.baseUnit?.code}
              </div>
            </div>
            <div>
              <div className="text-slate-500">Reorder Threshold</div>
              <div className="font-mono font-semibold text-slate-700 mt-0.5">
                {formatProductQty(product.reorderThreshold || totalTransit * 0, product.allowDecimalQuantity !== false)} {product.baseUnit?.code}
              </div>
            </div>
          </div>
        )}

        <div className="flex flex-wrap items-center justify-end gap-2 pt-2 border-t border-slate-200">
          <button
            type="button"
            onClick={() => {
              onClose();
              onHistory(product);
            }}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-teal-800 border border-teal-200 bg-teal-50/70 hover:bg-teal-100/70 rounded-lg"
          >
            <History className="w-3.5 h-3.5" />
            Product stock history
          </button>
          {canManage && (
            <button
              type="button"
              onClick={() => {
                onClose();
                onEdit(product);
              }}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-teal-700 hover:bg-teal-800 rounded-lg"
            >
              <Edit3 className="w-3.5 h-3.5" />
              Edit Product
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 text-xs font-medium text-slate-700 border border-slate-300 rounded-lg"
          >
            Close
          </button>
        </div>
      </div>
    </Modal>
  );
}

interface ProductOpeningStockModalProps {
  open: boolean;
  product: Product | null;
  onClose: () => void;
  onSaved: () => Promise<void> | void;
}

export function ProductOpeningStockModal({
  open,
  product,
  onClose,
  onSaved,
}: ProductOpeningStockModalProps) {
  const { activeTenant, branches, apiFetch } = useAuth();
  const { showToast } = useToast();
  const [entryMode, setEntryMode] = useState<'adjust' | 'set'>('adjust');
  const [quantities, setQuantities] = useState<Record<string, string>>({});
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open || !product) return;
    setEntryMode('adjust');
    setReason('');
    const initial: Record<string, string> = {};
    for (const br of branches) {
      initial[br.id] = '';
    }
    setQuantities(initial);
  }, [branches, open, product]);

  const handleModeChange = (nextMode: 'adjust' | 'set') => {
    setEntryMode(nextMode);
    if (!product) return;
    const next: Record<string, string> = {};
    for (const br of branches) {
      if (nextMode === 'set') {
        const bal = product.balances.find((b) => b.branchId === br.id);
        next[br.id] = String(Number(bal?.quantity || 0));
      } else {
        next[br.id] = '';
      }
    }
    setQuantities(next);
  };

  if (!product) return null;

  const unitCode = product.baseUnit?.code || 'PCS';
  const allowDecimals = product.allowDecimalQuantity !== false;
  const hasMultipleBranches = branches.length > 1;
  const allowNegative = Boolean(activeTenant?.allowNegativeStock);
  const primaryBranch = branches[0];
  const primaryBal = primaryBranch
    ? product.balances.find((b) => b.branchId === primaryBranch.id)
    : undefined;
  const primaryCurrent = Number(primaryBal?.quantity || 0);
  const primaryRaw = primaryBranch ? quantities[primaryBranch.id] ?? '' : '';
  const primaryInputNum = primaryRaw.trim() === '' ? 0 : Number(primaryRaw);
  const primaryValid = Number.isFinite(primaryInputNum);
  const primaryNewQty =
    entryMode === 'adjust'
      ? primaryCurrent + (primaryValid ? primaryInputNum : 0)
      : primaryValid
        ? primaryInputNum
        : primaryCurrent;

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();

    const entries: Array<{ branchId: string; quantity: string }> = [];
    for (const br of branches) {
      const raw = (quantities[br.id] ?? '').trim();
      if (entryMode === 'adjust') {
        if (!raw) continue;
        const delta = Number(raw);
        if (!Number.isFinite(delta)) {
          showToast(`Enter a valid adjustment number for ${br.name}.`, 'error');
          return;
        }
        if (delta === 0) continue;
        if (!allowDecimals && !isWholeNumberQty(delta)) {
          showToast(
            `"${product.name}" does not allow decimal quantities. Enter a whole number for ${br.name}.`,
            'error'
          );
          return;
        }
        const currentQty = Number(product.balances.find((b) => b.branchId === br.id)?.quantity || 0);
        if (!allowNegative && currentQty + delta < 0) {
          showToast(
            `${br.name}: deducting ${Math.abs(delta)} exceeds current stock (${formatProductQty(currentQty, allowDecimals)} ${unitCode}).`,
            'error'
          );
          return;
        }
        entries.push({ branchId: br.id, quantity: raw });
      } else {
        const target = Number(raw === '' ? '0' : raw);
        if (!Number.isFinite(target) || (!allowNegative && target < 0)) {
          showToast(`Enter a valid non-negative stock quantity for ${br.name}.`, 'error');
          return;
        }
        if (!allowDecimals && !isWholeNumberQty(target)) {
          showToast(
            `"${product.name}" does not allow decimal quantities. Enter a whole number for ${br.name}.`,
            'error'
          );
          return;
        }
        entries.push({ branchId: br.id, quantity: String(target) });
      }
    }

    if (entries.length === 0) {
      showToast('Enter a quantity to add or deduct before saving.', 'error');
      return;
    }

    setSaving(true);
    try {
      await apiFetch(`/products/${product.id}/opening-stock`, {
        method: 'POST',
        body: JSON.stringify({
          mode: entryMode,
          reason: reason.trim() || undefined,
          entries,
        }),
      });
      showToast(
        entryMode === 'adjust'
          ? 'Stock adjusted and recorded in stock history.'
          : 'Exact stock count saved and recorded in stock history.'
      );
      await onSaved();
      onClose();
    } catch (err: unknown) {
      showToast((err as Error)?.message || 'Failed to update stock.', 'error');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={`Adjust / Add Stock — ${product.name}`}
      subtitle={`SKU: ${product.sku} · Base Unit: ${product.baseUnit?.name || unitCode}`}
      maxWidth={hasMultipleBranches ? 'max-w-2xl' : 'max-w-lg'}
    >
      <form onSubmit={handleSave} className="space-y-4">
        <div className="flex items-center justify-between gap-3 p-1 bg-slate-100 border border-slate-200 rounded-lg">
          <button
            type="button"
            onClick={() => handleModeChange('adjust')}
            className={`flex-1 px-3 py-1.5 text-xs font-semibold rounded-md transition-colors ${
              entryMode === 'adjust'
                ? 'bg-white text-teal-800 shadow-sm'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Add / Deduct (+/-)
          </button>
          <button
            type="button"
            onClick={() => handleModeChange('set')}
            className={`flex-1 px-3 py-1.5 text-xs font-semibold rounded-md transition-colors ${
              entryMode === 'set'
                ? 'bg-white text-slate-900 shadow-sm'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Set Exact Count
          </button>
        </div>

        <p className="text-[11px] text-slate-600 bg-teal-50/70 border border-teal-200/80 rounded-lg px-3 py-2">
          {entryMode === 'adjust'
            ? 'Current stock is kept intact. Enter only the quantity to add (e.g., 17) or deduct (e.g., -5).'
            : 'Overwrites current stock with the exact physical quantity counted.'}
        </p>

        {hasMultipleBranches ? (
          <div className="border border-slate-200 rounded-lg overflow-hidden">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                <tr>
                  <th className="px-4 py-2.5 font-semibold">Business Location</th>
                  <th className="px-4 py-2.5 font-semibold text-right">Current Stock</th>
                  <th className="px-4 py-2.5 font-semibold text-right">
                    {entryMode === 'adjust'
                      ? `Add / Deduct (${unitCode})`
                      : `Exact Count (${unitCode})`}
                  </th>
                  <th className="px-4 py-2.5 font-semibold text-right">New Stock</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 bg-white">
                {branches.map((br) => {
                  const bal = product.balances.find((b) => b.branchId === br.id);
                  const currentQty = Number(bal?.quantity || 0);
                  const raw = quantities[br.id] ?? '';
                  const parsed = raw.trim() === '' ? 0 : Number(raw);
                  const isValid = Number.isFinite(parsed);
                  const newQty =
                    entryMode === 'adjust'
                      ? currentQty + (isValid ? parsed : 0)
                      : isValid
                        ? parsed
                        : currentQty;
                  const delta = newQty - currentQty;
                  return (
                    <tr key={br.id}>
                      <td className="px-4 py-3 text-slate-800">
                        <div className="font-medium text-slate-900">{br.name}</div>
                        <div className="font-mono text-[11px] text-slate-500">{br.code}</div>
                      </td>
                      <td className="px-4 py-3 text-right font-mono text-slate-700">
                        {formatProductQty(currentQty, allowDecimals)} {unitCode}
                      </td>
                      <td className="px-4 py-3 text-right">
                        <input
                          type="number"
                          step={allowDecimals ? '0.01' : '1'}
                          min={entryMode === 'set' && !allowNegative ? '0' : undefined}
                          placeholder={entryMode === 'adjust' ? '+17 or -5' : '0'}
                          value={raw}
                          onChange={(e) =>
                            setQuantities((prev) => ({ ...prev, [br.id]: e.target.value }))
                          }
                          className="w-28 ml-auto border border-slate-300 rounded px-2.5 py-1.5 text-xs font-mono text-right"
                        />
                      </td>
                      <td
                        className={`px-4 py-3 text-right font-mono font-semibold ${
                          !allowNegative && newQty < 0
                            ? 'text-red-700'
                            : delta > 0
                              ? 'text-emerald-700'
                              : delta < 0
                                ? 'text-amber-700'
                                : 'text-slate-500'
                        }`}
                      >
                        {formatProductQty(newQty, allowDecimals)} {unitCode}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          primaryBranch && (
            <div className="p-4 bg-slate-50 border border-slate-200 rounded-lg space-y-3 text-xs">
              <div className="flex items-center justify-between">
                <span className="text-slate-600">Current Stock On Hand</span>
                <span className="font-mono font-semibold text-slate-900">
                  {formatProductQty(primaryCurrent, allowDecimals)} {unitCode}
                </span>
              </div>
              <div className="flex items-center justify-between gap-4">
                <label className="font-medium text-slate-800">
                  {entryMode === 'adjust'
                    ? `Quantity to Add / Deduct (${unitCode})`
                    : `Exact Physical Count (${unitCode})`}
                </label>
                <input
                  type="number"
                  step={allowDecimals ? '0.01' : '1'}
                  min={entryMode === 'set' && !allowNegative ? '0' : undefined}
                  placeholder={entryMode === 'adjust' ? '+17 or -5' : '0'}
                  autoFocus
                  value={primaryRaw}
                  onChange={(e) =>
                    setQuantities((prev) => ({ ...prev, [primaryBranch.id]: e.target.value }))
                  }
                  className="w-36 bg-white border border-slate-300 rounded-lg px-3 py-2 text-xs font-mono text-right"
                />
              </div>
              <div className="flex items-center justify-between pt-2 border-t border-slate-200">
                <span className="text-slate-600">New Stock After Save</span>
                <span
                  className={`font-mono font-bold ${
                    !allowNegative && primaryNewQty < 0
                      ? 'text-red-700'
                      : primaryNewQty > primaryCurrent
                        ? 'text-emerald-700'
                        : primaryNewQty < primaryCurrent
                          ? 'text-amber-700'
                          : 'text-slate-800'
                  }`}
                >
                  {formatProductQty(primaryNewQty, allowDecimals)} {unitCode}
                  {primaryNewQty !== primaryCurrent && (
                    <span className="ml-1.5 font-normal">
                      ({primaryNewQty - primaryCurrent > 0 ? '+' : ''}
                      {formatProductQty(primaryNewQty - primaryCurrent, allowDecimals)})
                    </span>
                  )}
                </span>
              </div>
            </div>
          )
        )}

        <div>
          <label className="block text-xs font-medium text-slate-700 mb-1">
            Reason / Note <span className="text-slate-400 font-normal">(optional)</span>
          </label>
          <input
            type="text"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="e.g., Recount found 17 extra units"
            className="w-full border border-slate-300 rounded-lg px-3 py-2 text-xs"
          />
        </div>

        <div className="text-[11px] text-slate-500">
          Every adjustment records a delta movement in Product Stock History without losing previous
          counts.
        </div>

        <div className="flex justify-end gap-3 pt-2 border-t border-slate-200">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 text-xs font-medium text-slate-700 border border-slate-300 rounded-lg"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={saving}
            className="px-4 py-2 text-xs font-semibold text-white bg-teal-700 hover:bg-teal-800 rounded-lg disabled:opacity-50"
          >
            {saving
              ? 'Saving...'
              : entryMode === 'adjust'
                ? 'Apply Stock Adjustment'
                : 'Save Exact Count'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
