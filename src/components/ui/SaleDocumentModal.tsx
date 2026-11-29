import { useCallback, useEffect, useRef } from 'react';
import { Download, Printer } from 'lucide-react';
import { Modal } from './Modal';
import { useAuth } from '../../context/AuthContext';
import { useToast } from './Toast';
import { formatDateTime, formatMoney, formatQty } from '../../utils/formatters';
import { printElementById } from '../../utils/printReceipt';
import {
  downloadSaleDocumentPdf,
  getDocumentTitle,
  type SaleDocumentType,
} from '../../utils/saleDocuments';
import type { Sale, Tenant } from '../../types/hims';

interface SaleDocumentModalProps {
  sale: Sale | null;
  docType: SaleDocumentType | null;
  autoPrint?: boolean;
  onClose: () => void;
}

function DocumentHeader({
  tenant,
  sale,
  label,
  hasMultipleBranches,
}: {
  tenant: Tenant;
  sale: Sale;
  label: string;
  hasMultipleBranches: boolean;
}) {
  const businessTitle = (tenant.receiptHeader || tenant.name || 'BUSINESS').toUpperCase();
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-200 pb-4">
        <div className="space-y-1">
          <h3 className="text-base font-bold text-slate-900 tracking-tight">{businessTitle}</h3>
          {tenant.address && <p className="text-xs text-slate-600">{tenant.address}</p>}
          {(hasMultipleBranches || tenant.phone) && (
            <p className="text-xs text-slate-600">
              {hasMultipleBranches
                ? `${sale.branch?.name || 'Main Branch'}${sale.branch?.code ? ` (${sale.branch.code})` : ''}${
                    tenant.phone ? ` · ${tenant.phone}` : ''
                  }`
                : tenant.phone}
            </p>
          )}
          {tenant.taxPin && (
            <p className="text-xs font-mono text-slate-600">TAX PIN: {tenant.taxPin}</p>
          )}
        </div>

        <div className="text-right space-y-1">
          <p className="text-sm font-bold uppercase tracking-wide text-teal-800">{label}</p>
          <p className="text-xs font-mono font-semibold text-slate-900">
            Ref: {sale.receiptNumber}
          </p>
          <p className="text-xs text-slate-600 tabular-nums">
            {formatDateTime(sale.createdAt, tenant.timezone)}
          </p>
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs bg-slate-50 border border-slate-200 rounded-lg p-3">
        <div className="space-y-0.5">
          <div className="font-semibold text-slate-700">Customer / Recipient</div>
          <div className="font-medium text-slate-900">
            {sale.customer?.name || 'Walk-in Customer'}
          </div>
          {sale.customer?.phone && <div className="text-slate-600">Tel: {sale.customer.phone}</div>}
          {sale.customer?.address && (
            <div className="text-slate-600">{sale.customer.address}</div>
          )}
        </div>
        <div className="space-y-0.5 sm:text-right">
          <div className="font-semibold text-slate-700">Location &amp; Staff</div>
          <div className="text-slate-900">{sale.branch?.name || sale.branch?.code || '-'}</div>
          <div className="text-slate-600">
            Served By: {sale.addedByName || sale.addedByEmail || 'Staff'}
          </div>
          <div className="text-slate-600 uppercase">Status: {sale.status}</div>
        </div>
      </div>
    </div>
  );
}

export function SaleDocumentModal({
  sale,
  docType,
  autoPrint = false,
  onClose,
}: SaleDocumentModalProps) {
  const { activeTenant, branches } = useAuth();
  const { showToast } = useToast();
  const autoPrintedKeyRef = useRef<string | null>(null);

  const hasMultipleBranches = branches.length > 1;

  const handlePrint = useCallback(() => {
    if (!sale || !activeTenant || !docType) return;
    printElementById('printable-sale-document', {
      title: `${getDocumentTitle(docType)} ${sale.receiptNumber}`,
      thermal: false,
      onPrintBlocked: () => {
        downloadSaleDocumentPdf(sale, activeTenant, docType, hasMultipleBranches);
        showToast(
          `Browser preview blocked printing — downloaded ${getDocumentTitle(docType)} PDF instead.`
        );
      },
    });
  }, [sale, activeTenant, docType, hasMultipleBranches, showToast]);

  useEffect(() => {
    if (!autoPrint || !sale || !docType) return;
    const key = `${sale.id}:${docType}`;
    if (autoPrintedKeyRef.current === key) return;
    autoPrintedKeyRef.current = key;
    const timer = setTimeout(() => {
      handlePrint();
    }, 220);
    return () => clearTimeout(timer);
  }, [autoPrint, sale, docType, handlePrint]);

  useEffect(() => {
    if (!sale || !docType) {
      autoPrintedKeyRef.current = null;
    }
  }, [sale, docType]);

  if (!sale || !activeTenant || !docType) return null;

  const currency = activeTenant.currency;
  const totalQty = sale.items.reduce((sum, i) => sum + Number(i.quantity || 0), 0);

  const handleDownloadPdf = () => {
    downloadSaleDocumentPdf(sale, activeTenant, docType, hasMultipleBranches);
    showToast(`Downloaded ${getDocumentTitle(docType)} PDF for ${sale.receiptNumber}.`);
  };

  return (
    <Modal
      open={Boolean(sale && docType)}
      onClose={onClose}
      title={`${getDocumentTitle(docType)} — ${sale.receiptNumber}`}
      subtitle={sale.customer?.name || 'Walk-in Customer'}
      maxWidth="max-w-3xl"
    >
      <div
        id="printable-sale-document"
        className="space-y-6 bg-white text-slate-900 text-xs"
      >
        {/* Invoice View */}
        {docType === 'invoice' && (
          <div className="border border-slate-200 rounded-lg p-6 space-y-5 bg-white">
            <DocumentHeader
              tenant={activeTenant}
              sale={sale}
              label="Tax Invoice"
              hasMultipleBranches={hasMultipleBranches}
            />

            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-slate-50 border-y border-slate-200 text-slate-600">
                  <th className="py-2 px-2 font-semibold">#</th>
                  <th className="py-2 px-2 font-semibold">Item</th>
                  <th className="py-2 px-2 font-semibold text-right">Qty</th>
                  <th className="py-2 px-2 font-semibold text-right">Rate</th>
                  <th className="py-2 px-2 font-semibold text-right">Disc</th>
                  <th className="py-2 px-2 font-semibold text-right">Total</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {sale.items.map((item, idx) => (
                  <tr key={item.id}>
                    <td className="py-2 px-2 text-slate-500 tabular-nums">{idx + 1}</td>
                    <td className="py-2 px-2">
                      <div className="font-medium text-slate-900">{item.productName}</div>
                      <div className="text-[11px] text-slate-500">{item.unitName}</div>
                    </td>
                    <td className="py-2 px-2 text-right font-mono tabular-nums">
                      {formatQty(item.quantity, 2)}
                    </td>
                    <td className="py-2 px-2 text-right font-mono tabular-nums">
                      {formatMoney(item.unitPrice, currency)}
                    </td>
                    <td className="py-2 px-2 text-right font-mono tabular-nums text-slate-500">
                      {Number(item.discount) > 0 ? formatMoney(item.discount, currency) : '-'}
                    </td>
                    <td className="py-2 px-2 text-right font-mono tabular-nums font-semibold">
                      {formatMoney(item.lineTotal, currency)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>

            <div className="flex flex-col sm:flex-row justify-between gap-4 border-t border-slate-200 pt-4">
              <div className="space-y-1 text-slate-600">
                <div className="font-semibold text-slate-800">Payments</div>
                {sale.payments.length === 0 ? (
                  <div>No payments recorded</div>
                ) : (
                  sale.payments.map((p) => (
                    <div key={p.id} className="font-mono">
                      {p.method.replace('_', ' ').toUpperCase()}: {formatMoney(p.amount, currency)}
                    </div>
                  ))
                )}
                {sale.notes && (
                  <div className="pt-2 text-slate-600">
                    <span className="font-semibold text-slate-700">Note:</span> {sale.notes}
                  </div>
                )}
              </div>

              <div className="w-full sm:w-64 space-y-1.5">
                <div className="flex justify-between text-slate-600">
                  <span>Subtotal</span>
                  <span className="font-mono tabular-nums">{formatMoney(sale.subtotal, currency)}</span>
                </div>
                {Number(sale.discountTotal) > 0 && (
                  <div className="flex justify-between text-slate-600">
                    <span>Discounts</span>
                    <span className="font-mono tabular-nums">
                      -{formatMoney(sale.discountTotal, currency)}
                    </span>
                  </div>
                )}
                <div className="flex justify-between text-slate-600">
                  <span>
                    VAT ({activeTenant.taxRate}% {activeTenant.taxMode})
                  </span>
                  <span className="font-mono tabular-nums">{formatMoney(sale.taxTotal, currency)}</span>
                </div>
                <div className="flex justify-between text-sm font-bold text-slate-900 border-t border-slate-200 pt-1.5">
                  <span>Grand Total</span>
                  <span className="font-mono tabular-nums">{formatMoney(sale.grandTotal, currency)}</span>
                </div>
                <div className="flex justify-between text-slate-700">
                  <span>Total Paid</span>
                  <span className="font-mono tabular-nums">{formatMoney(sale.paidTotal, currency)}</span>
                </div>
                {Number(sale.balanceDue) > 0.005 && (
                  <div className="flex justify-between font-semibold text-amber-700">
                    <span>Balance Due</span>
                    <span className="font-mono tabular-nums">
                      {formatMoney(sale.balanceDue, currency)}
                    </span>
                  </div>
                )}
              </div>
            </div>

            {activeTenant.receiptFooter && (
              <div className="text-center text-[11px] text-slate-500 border-t border-slate-200 pt-3">
                {activeTenant.receiptFooter}
              </div>
            )}
          </div>
        )}

        {/* Delivery Note Section (for delivery_note or delivery_and_packing) */}
        {(docType === 'delivery_note' || docType === 'delivery_and_packing') && (
          <div className="border border-slate-200 rounded-lg p-6 space-y-5 bg-white">
            <DocumentHeader
              tenant={activeTenant}
              sale={sale}
              label="Delivery Note"
              hasMultipleBranches={hasMultipleBranches}
            />

            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-slate-50 border-y border-slate-200 text-slate-600">
                  <th className="py-2 px-2 font-semibold">#</th>
                  <th className="py-2 px-2 font-semibold">Item Description</th>
                  <th className="py-2 px-2 font-semibold">Unit</th>
                  <th className="py-2 px-2 font-semibold text-right">Qty Dispatched</th>
                  <th className="py-2 px-2 font-semibold text-right">Condition</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {sale.items.map((item, idx) => (
                  <tr key={item.id}>
                    <td className="py-2 px-2 text-slate-500 tabular-nums">{idx + 1}</td>
                    <td className="py-2 px-2 font-medium text-slate-900">{item.productName}</td>
                    <td className="py-2 px-2 text-slate-600">{item.unitName}</td>
                    <td className="py-2 px-2 text-right font-mono tabular-nums font-semibold">
                      {formatQty(item.quantity, 2)}
                    </td>
                    <td className="py-2 px-2 text-right font-mono text-slate-500">OK [ ]</td>
                  </tr>
                ))}
              </tbody>
            </table>

            <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-semibold text-slate-700 border-t border-slate-200 pt-3">
              <span>Total Lines: {sale.items.length}</span>
              <span className="tabular-nums">Total Quantity Delivered: {formatQty(totalQty, 2)}</span>
            </div>

            {sale.notes && (
              <div className="text-xs text-slate-600">
                <span className="font-semibold text-slate-700">Delivery Instructions:</span>{' '}
                {sale.notes}
              </div>
            )}

            <p className="text-[11px] italic text-slate-500">
              Please inspect all items upon delivery. Goods listed above were received in good order
              and condition.
            </p>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-6 pt-6">
              <div className="border-t border-slate-400 pt-1.5 text-[11px] text-slate-600">
                Dispatched By (Name &amp; Sign)
              </div>
              <div className="border-t border-slate-400 pt-1.5 text-[11px] text-slate-600">
                Driver / Carrier
              </div>
              <div className="border-t border-slate-400 pt-1.5 text-[11px] text-slate-600">
                Received By (Name, Sign &amp; Date)
              </div>
            </div>
          </div>
        )}

        {/* Packing Slip Section (for packing_slip or delivery_and_packing) */}
        {(docType === 'packing_slip' || docType === 'delivery_and_packing') && (
          <div className="border border-slate-200 rounded-lg p-6 space-y-5 bg-white">
            <DocumentHeader
              tenant={activeTenant}
              sale={sale}
              label="Packing Slip"
              hasMultipleBranches={hasMultipleBranches}
            />

            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-slate-50 border-y border-slate-200 text-slate-600">
                  <th className="py-2 px-2 font-semibold">#</th>
                  <th className="py-2 px-2 font-semibold">Item Description</th>
                  <th className="py-2 px-2 font-semibold">Unit</th>
                  <th className="py-2 px-2 font-semibold text-right">Qty</th>
                  <th className="py-2 px-2 font-semibold text-right">Packed</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {sale.items.map((item, idx) => (
                  <tr key={item.id}>
                    <td className="py-2 px-2 text-slate-500 tabular-nums">{idx + 1}</td>
                    <td className="py-2 px-2 font-medium text-slate-900">{item.productName}</td>
                    <td className="py-2 px-2 text-slate-600">{item.unitName}</td>
                    <td className="py-2 px-2 text-right font-mono tabular-nums font-semibold">
                      {formatQty(item.quantity, 2)}
                    </td>
                    <td className="py-2 px-2 text-right">
                      <span className="inline-block w-4 h-4 border border-slate-400 rounded-xs align-middle" />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>

            <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-semibold text-slate-700 border-t border-slate-200 pt-3">
              <span>Total Lines: {sale.items.length}</span>
              <span className="tabular-nums">Total Item Units: {formatQty(totalQty, 2)}</span>
            </div>

            {sale.notes && (
              <div className="text-xs text-slate-600">
                <span className="font-semibold text-slate-700">Packing Note:</span> {sale.notes}
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-8 pt-6">
              <div className="border-t border-slate-400 pt-1.5 text-[11px] text-slate-600">
                Packed By (Name &amp; Signature)
              </div>
              <div className="border-t border-slate-400 pt-1.5 text-[11px] text-slate-600">
                Verified / Checked By
              </div>
            </div>
          </div>
        )}
      </div>

      <div className="flex flex-wrap items-center justify-end gap-2.5 mt-5">
        <button
          type="button"
          onClick={onClose}
          className="px-4 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50"
        >
          Close
        </button>
        <button
          type="button"
          onClick={handleDownloadPdf}
          className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50"
        >
          <Download className="w-4 h-4 text-teal-700" />
          Download PDF
        </button>
        <button
          type="button"
          onClick={handlePrint}
          className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-white bg-teal-700 rounded-lg hover:bg-teal-800"
        >
          <Printer className="w-4 h-4" />
          Print {getDocumentTitle(docType)}
        </button>
      </div>
    </Modal>
  );
}
