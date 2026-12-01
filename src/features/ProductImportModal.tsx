import React, { useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  Download,
  FileSpreadsheet,
  FileText,
  Trash2,
  Upload,
} from 'lucide-react';
import { Modal } from '../components/ui/Modal';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../components/ui/Toast';
import { isWholeNumberQty } from '../utils/formatters';
import type { ImportedProductCandidate, ImportParseResponse } from '../types/hims';

interface ProductImportModalProps {
  open: boolean;
  onClose: () => void;
  onImported: () => Promise<void> | void;
}

const SAMPLE_CSV_CONTENT = [
  'SKU,Barcode,Name,Category,Unit,Purchase Cost,Selling Price,Reorder Level,Opening Stock,Taxable',
  'CEM-PORT-50,616110001001,Portland Cement 50kg,Cement & Masonry,BAG,650.00,780.00,50,120,Yes',
  'PLM-PVC-110,616110001002,PVC Waste Pipe 110mm x 3m,Plumbing & Pipes,PCS,720.00,950.00,20,45,Yes',
  'ELC-TWE-25,616110001003,Twin & Earth Cable 2.5mm,Electrical,MTR,95.00,135.00,100,300,Yes',
  'PNT-EMUL-20L,616110001004,Vinyl Matt Emulsion White 20L,Paints & Finishes,TIN,3400.00,4250.00,8,18,Yes',
  'FAS-NAIL-4IN,,Wire Nails 4 Inch,Fasteners,KG,165.00,220.00,25,80,Yes',
].join('\n');

export function ProductImportModal({ open, onClose, onImported }: ProductImportModalProps) {
  const { activeTenant, activeBranchId, branches, apiFetch } = useAuth();
  const { showToast } = useToast();

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [dragActive, setDragActive] = useState(false);
  const [parsing, setParsing] = useState(false);
  const [committing, setCommitting] = useState(false);
  const [parseError, setParseError] = useState<string | null>(null);

  const [targetBranchId, setTargetBranchId] = useState<string>(activeBranchId || branches[0]?.id || '');
  const [conflictMode, setConflictMode] = useState<'skip' | 'update'>('skip');
  const [parsedMeta, setParsedMeta] = useState<Omit<ImportParseResponse, 'items'> | null>(null);
  const [rows, setRows] = useState<ImportedProductCandidate[]>([]);

  const currency = activeTenant?.currency || 'KES';
  const hasMultipleBranches = branches.length > 1;

  const resetState = () => {
    setParsedMeta(null);
    setRows([]);
    setParseError(null);
    setParsing(false);
    setCommitting(false);
    setTargetBranchId(activeBranchId || branches[0]?.id || '');
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
  };

  const handleClose = () => {
    if (parsing || committing) return;
    resetState();
    onClose();
  };

  const downloadTemplate = () => {
    const blob = new Blob([SAMPLE_CSV_CONTENT], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'hims_product_import_template.csv';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  const handleFileUpload = async (file: File) => {
    setParseError(null);
    setParsing(true);
    try {
      const formData = new FormData();
      formData.append('file', file);

      const res = await apiFetch<{ data: ImportParseResponse }>('/products/import/parse', {
        method: 'POST',
        body: formData,
      });

      setParsedMeta({
        fileName: res.data.fileName,
        fileType: res.data.fileType,
        parserUsed: res.data.parserUsed,
        totalExtracted: res.data.totalExtracted,
        existingMatches: res.data.existingMatches,
      });
      setRows(res.data.items);
      if (!targetBranchId && (activeBranchId || branches[0]?.id)) {
        setTargetBranchId(activeBranchId || branches[0]?.id || '');
      }
    } catch (err: unknown) {
      setParseError((err as Error)?.message || 'Failed to read product file.');
    } finally {
      setParsing(false);
    }
  };

  const onFileSelected = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      handleFileUpload(file);
    }
  };

  const onDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragActive(false);
    const file = e.dataTransfer.files?.[0];
    if (file) {
      handleFileUpload(file);
    }
  };

  const updateRow = (rowId: string, patch: Partial<ImportedProductCandidate>) => {
    setRows((prev) => prev.map((r) => (r.rowId === rowId ? { ...r, ...patch } : r)));
  };

  const removeRow = (rowId: string) => {
    setRows((prev) => prev.filter((r) => r.rowId !== rowId));
  };

  const toggleSelectAll = (checked: boolean) => {
    setRows((prev) => prev.map((r) => ({ ...r, selected: checked })));
  };

  const selectedRows = rows.filter((r) => r.selected && r.sku.trim() && r.name.trim());
  const allSelected = rows.length > 0 && rows.every((r) => r.selected);

  const handleCommit = async () => {
    if (selectedRows.length === 0) {
      showToast('Select at least one valid product row with SKU and Name.', 'error');
      return;
    }

    const invalidWholeRow = selectedRows.find(
      (r) =>
        r.allowDecimalQuantity === false &&
        (!isWholeNumberQty(r.reorderThreshold || '0') || !isWholeNumberQty(r.openingStock || '0'))
    );
    if (invalidWholeRow) {
      showToast(
        `"${invalidWholeRow.name}" has decimal quantities disabled. Reorder and Open Qty must be whole numbers.`,
        'error'
      );
      return;
    }

    setCommitting(true);
    try {
      const res = await apiFetch<{
        data: {
          createdCount: number;
          updatedCount: number;
          skippedCount: number;
          categoriesCreated: number;
          unitsCreated: number;
        };
      }>('/products/import/commit', {
        method: 'POST',
        body: JSON.stringify({
          fileName: parsedMeta?.fileName || 'product_import',
          branchId: targetBranchId || activeBranchId || branches[0]?.id || null,
          conflictMode,
          items: selectedRows,
        }),
      });

      const d = res.data;
      const summaryParts = [`${d.createdCount} created`];
      if (d.updatedCount > 0) summaryParts.push(`${d.updatedCount} updated`);
      if (d.skippedCount > 0) summaryParts.push(`${d.skippedCount} skipped`);
      showToast(`Import complete: ${summaryParts.join(', ')}.`);
      await onImported();
      resetState();
      onClose();
    } catch (err: unknown) {
      showToast((err as Error)?.message || 'Failed to commit imported products.', 'error');
    } finally {
      setCommitting(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={handleClose}
      title="Import Products from File"
      subtitle="Upload a PDF price list, Excel workbook (.xlsx / .xls), or CSV file to review and import products in bulk."
      maxWidth={parsedMeta ? 'max-w-6xl' : 'max-w-2xl'}
    >
      {!parsedMeta ? (
        <div className="space-y-5">
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setDragActive(true);
            }}
            onDragLeave={() => setDragActive(false)}
            onDrop={onDrop}
            onClick={() => !parsing && fileInputRef.current?.click()}
            className={`border-2 border-dashed rounded-xl p-8 text-center cursor-pointer transition-colors ${
              dragActive
                ? 'border-teal-600 bg-teal-50/60'
                : 'border-slate-300 bg-slate-50 hover:border-teal-600 hover:bg-slate-100/70'
            }`}
          >
            <input
              ref={fileInputRef}
              type="file"
              accept=".pdf,.xlsx,.xls,.csv"
              onChange={onFileSelected}
              className="hidden"
            />
            <div className="mx-auto w-12 h-12 rounded-lg bg-white border border-slate-200 flex items-center justify-center text-teal-700 mb-3">
              <Upload className="w-6 h-6" />
            </div>
            {parsing ? (
              <div className="space-y-1">
                <div className="text-sm font-semibold text-slate-900">
                  Reading and extracting products...
                </div>
                <div className="text-xs text-slate-500">
                  Large PDFs or multi-column price lists may take a few seconds.
                </div>
              </div>
            ) : (
              <div className="space-y-1">
                <div className="text-sm font-semibold text-slate-900">
                  Drop a product file here, or click to browse
                </div>
                <div className="text-xs text-slate-500">
                  Supports <span className="font-mono font-medium">.xlsx</span>,{' '}
                  <span className="font-mono font-medium">.xls</span>,{' '}
                  <span className="font-mono font-medium">.csv</span>, and{' '}
                  <span className="font-mono font-medium">.pdf</span> up to 10 MB
                </div>
              </div>
            )}
          </div>

          {parseError && (
            <div className="flex items-start gap-2.5 p-3.5 rounded-lg bg-red-50 border border-red-200 text-xs text-red-800">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-red-600" />
              <div>{parseError}</div>
            </div>
          )}

          <div className={hasMultipleBranches ? 'grid grid-cols-1 sm:grid-cols-2 gap-4' : ''}>
            {hasMultipleBranches && (
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Target Branch for Opening Stock
                </label>
                <select
                  value={targetBranchId}
                  onChange={(e) => setTargetBranchId(e.target.value)}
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
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                If SKU Already Exists
              </label>
              <select
                value={conflictMode}
                onChange={(e) => setConflictMode(e.target.value as 'skip' | 'update')}
                className="w-full border border-slate-300 rounded-lg px-3 py-2 text-xs bg-white"
              >
                <option value="skip">Skip existing SKUs (Recommended)</option>
                <option value="update">Update prices, cost &amp; name</option>
              </select>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-200">
            <div className="flex items-center gap-4 text-[11px] text-slate-500">
              <span className="inline-flex items-center gap-1">
                <FileSpreadsheet className="w-3.5 h-3.5 text-teal-700" />
                Excel &amp; CSV columns mapped automatically
              </span>
              <span className="inline-flex items-center gap-1">
                <FileText className="w-3.5 h-3.5 text-teal-700" />
                PDF tables extracted cleanly
              </span>
            </div>
            <button
              type="button"
              onClick={downloadTemplate}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-teal-700 border border-teal-200 bg-teal-50/50 hover:bg-teal-50 rounded-lg"
            >
              <Download className="w-3.5 h-3.5" />
              Download CSV Template
            </button>
          </div>
        </div>
      ) : (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 p-3.5 bg-slate-50 border border-slate-200 rounded-lg">
            <div className="space-y-0.5">
              <div className="text-xs font-semibold text-slate-900">
                {parsedMeta.fileName}
              </div>
              <div className="text-[11px] text-slate-600 font-mono">
                {rows.length} rows staged · {selectedRows.length} selected ·{' '}
                {parsedMeta.existingMatches} matching existing SKU(s)
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {hasMultipleBranches && (
                <select
                  value={targetBranchId}
                  onChange={(e) => setTargetBranchId(e.target.value)}
                  aria-label="Target Branch for Opening Stock"
                  className="border border-slate-300 rounded-lg px-2.5 py-1.5 text-xs bg-white"
                >
                  {branches.map((b) => (
                    <option key={b.id} value={b.id}>
                      Open Stock: {b.code}
                    </option>
                  ))}
                </select>
              )}
              <select
                value={conflictMode}
                onChange={(e) => setConflictMode(e.target.value as 'skip' | 'update')}
                aria-label="Duplicate SKU Policy"
                className="border border-slate-300 rounded-lg px-2.5 py-1.5 text-xs bg-white"
              >
                <option value="skip">Existing SKUs: Skip</option>
                <option value="update">Existing SKUs: Update</option>
              </select>
              <button
                type="button"
                onClick={resetState}
                className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-100 rounded-lg"
              >
                Choose Another File
              </button>
            </div>
          </div>

          <div className="border border-slate-200 rounded-lg overflow-x-auto max-h-[50vh]">
            <table className="w-full text-left text-xs border-collapse min-w-[920px]">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 sticky top-0 z-10">
                <tr>
                  <th className="px-2.5 py-2.5 w-8">
                    <input
                      type="checkbox"
                      checked={allSelected}
                      onChange={(e) => toggleSelectAll(e.target.checked)}
                      className="rounded border-slate-300 text-teal-700"
                      aria-label="Select all rows"
                    />
                  </th>
                  <th className="px-2.5 py-2.5 font-medium w-24">Status</th>
                  <th className="px-2.5 py-2.5 font-medium w-32">SKU</th>
                  <th className="px-2.5 py-2.5 font-medium min-w-[180px]">Product Name</th>
                  <th className="px-2.5 py-2.5 font-medium w-36">Category</th>
                  <th className="px-2.5 py-2.5 font-medium w-20">Unit</th>
                  <th className="px-2.5 py-2.5 font-medium w-24 text-right">Cost ({currency})</th>
                  <th className="px-2.5 py-2.5 font-medium w-24 text-right">Price ({currency})</th>
                  <th className="px-2.5 py-2.5 font-medium w-16 text-center" title="Allow decimal quantities">Decimals</th>
                  <th className="px-2.5 py-2.5 font-medium w-20 text-right">Reorder</th>
                  <th className="px-2.5 py-2.5 font-medium w-20 text-right">Open Qty</th>
                  <th className="px-2.5 py-2.5 w-10"></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 bg-white">
                {rows.map((row) => (
                  <tr key={row.rowId} className={row.selected ? '' : 'opacity-50 bg-slate-50/50'}>
                    <td className="px-2.5 py-2">
                      <input
                        type="checkbox"
                        checked={row.selected}
                        onChange={(e) => updateRow(row.rowId, { selected: e.target.checked })}
                        className="rounded border-slate-300 text-teal-700"
                      />
                    </td>
                    <td className="px-2.5 py-2 font-mono text-[11px]">
                      {row.existsInCatalogue ? (
                        <span className="text-amber-700 font-medium">
                          {conflictMode === 'update' ? 'Update' : 'Exists'}
                        </span>
                      ) : (
                        <span className="text-teal-700 font-medium">New</span>
                      )}
                      {row.warnings.length > 0 && (
                        <div className="text-[10px] text-amber-700 truncate max-w-[95px]" title={row.warnings.join('; ')}>
                          {row.warnings[0]}
                        </div>
                      )}
                    </td>
                    <td className="px-2.5 py-2">
                      <input
                        type="text"
                        value={row.sku}
                        onChange={(e) => updateRow(row.rowId, { sku: e.target.value.toUpperCase() })}
                        className="w-full border border-slate-300 rounded px-2 py-1 text-xs font-mono uppercase"
                      />
                    </td>
                    <td className="px-2.5 py-2">
                      <input
                        type="text"
                        value={row.name}
                        onChange={(e) => updateRow(row.rowId, { name: e.target.value })}
                        className="w-full border border-slate-300 rounded px-2 py-1 text-xs"
                      />
                    </td>
                    <td className="px-2.5 py-2">
                      <input
                        type="text"
                        value={row.category}
                        placeholder="Uncategorized"
                        onChange={(e) => updateRow(row.rowId, { category: e.target.value })}
                        className="w-full border border-slate-300 rounded px-2 py-1 text-xs"
                      />
                    </td>
                    <td className="px-2.5 py-2">
                      <input
                        type="text"
                        value={row.baseUnitCode}
                        onChange={(e) =>
                          updateRow(row.rowId, { baseUnitCode: e.target.value.toUpperCase() })
                        }
                        className="w-full border border-slate-300 rounded px-2 py-1 text-xs font-mono uppercase"
                      />
                    </td>
                    <td className="px-2.5 py-2">
                      <input
                        type="number"
                        step="0.01"
                        min="0"
                        value={row.purchaseCost}
                        onChange={(e) => updateRow(row.rowId, { purchaseCost: e.target.value })}
                        className="w-full border border-slate-300 rounded px-2 py-1 text-xs font-mono text-right"
                      />
                    </td>
                    <td className="px-2.5 py-2">
                      <input
                        type="number"
                        step="0.01"
                        min="0"
                        value={row.sellingPrice}
                        onChange={(e) => updateRow(row.rowId, { sellingPrice: e.target.value })}
                        className="w-full border border-slate-300 rounded px-2 py-1 text-xs font-mono text-right"
                      />
                    </td>
                    <td className="px-2.5 py-2 text-center">
                      <input
                        type="checkbox"
                        checked={row.allowDecimalQuantity !== false}
                        onChange={(e) =>
                          updateRow(row.rowId, { allowDecimalQuantity: e.target.checked })
                        }
                        aria-label={`Allow decimal quantities for ${row.name}`}
                        className="rounded border-slate-300 text-teal-700"
                      />
                    </td>
                    <td className="px-2.5 py-2">
                      <input
                        type="number"
                        step={row.allowDecimalQuantity === false ? '1' : '0.01'}
                        min="0"
                        value={row.reorderThreshold}
                        onChange={(e) => updateRow(row.rowId, { reorderThreshold: e.target.value })}
                        className="w-full border border-slate-300 rounded px-2 py-1 text-xs font-mono text-right"
                      />
                    </td>
                    <td className="px-2.5 py-2">
                      <input
                        type="number"
                        step={row.allowDecimalQuantity === false ? '1' : '0.01'}
                        min="0"
                        value={row.openingStock}
                        onChange={(e) => updateRow(row.rowId, { openingStock: e.target.value })}
                        className="w-full border border-slate-300 rounded px-2 py-1 text-xs font-mono text-right"
                      />
                    </td>
                    <td className="px-2.5 py-2 text-right">
                      <button
                        type="button"
                        onClick={() => removeRow(row.rowId)}
                        className="p-1 text-slate-400 hover:text-red-600"
                        aria-label="Remove row"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
            <div className="text-[11px] text-slate-500">
              Missing categories and unit codes will be created automatically during import.
            </div>
            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={handleClose}
                disabled={committing}
                className="px-4 py-2 text-xs font-medium text-slate-700 border border-slate-300 rounded-lg"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleCommit}
                disabled={committing || selectedRows.length === 0}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-teal-700 hover:bg-teal-800 rounded-lg disabled:opacity-50"
              >
                <Check className="w-4 h-4" />
                {committing
                  ? 'Importing Products...'
                  : `Import ${selectedRows.length} Product${selectedRows.length === 1 ? '' : 's'}`}
              </button>
            </div>
          </div>
        </div>
      )}
    </Modal>
  );
}
