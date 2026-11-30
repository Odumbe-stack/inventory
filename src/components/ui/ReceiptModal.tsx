import { Download, Printer } from 'lucide-react';
import { Modal } from './Modal';
import { useAuth } from '../../context/AuthContext';
import { useToast } from './Toast';
import { formatDateTime, formatMoney, formatQty } from '../../utils/formatters';
import { downloadReceiptPdf, printElementById } from '../../utils/printReceipt';
import type { Sale } from '../../types/hims';

interface ReceiptModalProps {
  sale: Sale | null;
  isReprint?: boolean;
  onClose: () => void;
}

export function ReceiptModal({ sale, isReprint = false, onClose }: ReceiptModalProps) {
  const { activeTenant, branches } = useAuth();
  const { showToast } = useToast();
  if (!sale || !activeTenant) return null;

  // API responses can vary between newly completed sales and reloaded history.
  // Normalize nested collections so an incomplete payload never crashes the receipt view.
  const receiptItems = Array.isArray(sale.items) ? sale.items : [];
  const receiptPayments = Array.isArray(sale.payments) ? sale.payments : [];
  const printableSale: Sale = { ...sale, items: receiptItems, payments: receiptPayments };

  const currency = activeTenant.currency;
  const tz = activeTenant.timezone;
  const hasMultipleBranches = branches.length > 1;

  const handlePrint = () => {
    printElementById('printable-receipt', {
      title: `Receipt ${sale.receiptNumber}`,
      thermal: true,
      onPrintBlocked: () => {
        downloadReceiptPdf(printableSale, activeTenant, hasMultipleBranches);
        showToast(
          'Browser preview blocked the print dialog — downloaded printable PDF receipt instead.'
        );
      },
    });
  };

  const handleDownloadPdf = () => {
    downloadReceiptPdf(printableSale, activeTenant, hasMultipleBranches);
    showToast(`Downloaded receipt-${sale.receiptNumber}.pdf`);
  };

  const businessTitle = (activeTenant.receiptHeader || activeTenant.name || 'BENTOS HARDWARE').toUpperCase();
  const titleWords = businessTitle.split(/[^A-Za-z0-9]+/).filter(Boolean);
  const monogram =
    titleWords.length >= 2
      ? `${titleWords[0][0]}${titleWords[1][0]}`
      : titleWords.length === 1 && titleWords[0].length >= 2
        ? titleWords[0].slice(0, 2)
        : 'BH';

  return (
    <Modal
      open={Boolean(sale)}
      onClose={onClose}
      title={`Receipt ${sale.receiptNumber}`}
      subtitle={isReprint ? `Copy #${sale.reprintCount} · Policy-controlled reprint` : 'Original customer receipt'}
      maxWidth="max-w-md"
    >
      <div
        id="printable-receipt"
        style={{ WebkitPrintColorAdjust: 'exact', printColorAdjust: 'exact' }}
        className="relative overflow-hidden border border-slate-200 rounded-lg p-5 bg-white text-slate-900 text-xs"
      >
        {/* Identity watermark layer */}
        <div
          aria-hidden="true"
          className="pointer-events-none select-none absolute inset-0 z-0 flex flex-col items-center justify-between py-10 overflow-hidden"
        >
          <div className="-rotate-24 text-[11px] font-bold tracking-[0.28em] uppercase text-slate-900/[0.06] whitespace-nowrap">
            {businessTitle} · {monogram}
          </div>

          <div className="-rotate-24 flex flex-col items-center justify-center rounded-full border-2 border-dashed border-slate-900/[0.09] w-36 h-36 bg-slate-900/[0.02]">
            <div className="rounded-full border border-slate-900/[0.08] w-32 h-32 flex flex-col items-center justify-center text-center px-2">
              <span className="font-mono text-2xl font-black tracking-widest text-slate-900/[0.11] leading-none">
                {monogram}
              </span>
              <span className="mt-1 text-[8px] font-bold tracking-[0.18em] uppercase text-slate-900/[0.1]">
                {businessTitle}
              </span>
              <span className="mt-0.5 font-mono text-[7px] font-semibold tracking-wider text-slate-900/[0.09]">
                {sale.receiptNumber}
              </span>
            </div>
          </div>

          <div className="-rotate-24 text-[11px] font-bold tracking-[0.28em] uppercase text-slate-900/[0.06] whitespace-nowrap">
            {businessTitle} · OFFICIAL
          </div>
        </div>

        <div className="relative z-10 space-y-4">
          <div className="text-center border-b border-dashed border-slate-300 pb-3 space-y-1">
            <p className="text-sm font-bold tracking-tight uppercase">{activeTenant.receiptHeader}</p>
            {activeTenant.address && <p className="text-slate-600">{activeTenant.address}</p>}
            {(hasMultipleBranches || activeTenant.phone) && (
              <p className="text-slate-600">
                {hasMultipleBranches
                  ? `${sale.branch?.name || 'Branch'}${sale.branch?.code ? ` (${sale.branch.code})` : ''}${activeTenant.phone ? ` · ${activeTenant.phone}` : ''}`
                  : activeTenant.phone}
              </p>
            )}
            {activeTenant.taxPin && (
              <p className="font-mono text-slate-600">TAX PIN: {activeTenant.taxPin}</p>
            )}
            {(isReprint || sale.reprintCount > 0) && (
              <p className="font-mono font-bold text-amber-700 pt-1">
                *** REPRINT COPY #{sale.reprintCount} ***
              </p>
            )}
          </div>

          <div className="grid grid-cols-2 gap-1 text-slate-600 border-b border-dashed border-slate-300 pb-3">
            <span>Receipt No:</span>
            <span className="text-right font-mono font-semibold text-slate-900">{sale.receiptNumber}</span>
            <span>Date / Time:</span>
            <span className="text-right font-mono">{formatDateTime(sale.createdAt, tz)}</span>
            <span>Customer:</span>
            <span className="text-right text-slate-900">{sale.customer?.name || 'Walk-in Cash Customer'}</span>
            <span>Status:</span>
            <span className="text-right uppercase font-semibold text-slate-900">{sale.status}</span>
          </div>

          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 text-slate-500">
                <th className="py-1.5 font-medium">Item</th>
                <th className="py-1.5 text-right font-medium">Qty</th>
                <th className="py-1.5 text-right font-medium">Total</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {receiptItems.length > 0 ? receiptItems.map((item) => (
                <tr key={item.id}>
                  <td className="py-2 pr-2">
                    <div className="font-medium text-slate-900">{item.productName}</div>
                    <div className="text-[11px] text-slate-500 font-mono">
                      {formatMoney(item.unitPrice, currency)} / {item.unitName}
                      {Number(item.discount) > 0 ? ` · Disc: ${formatMoney(item.discount, currency)}` : ''}
                    </div>
                  </td>
                  <td className="py-2 text-right font-mono align-top whitespace-nowrap">
                    {formatQty(item.quantity, 2)}
                  </td>
                  <td className="py-2 text-right font-mono font-medium align-top whitespace-nowrap">
                    {formatMoney(item.lineTotal, currency)}
                  </td>
                </tr>
              )) : (
                <tr>
                  <td colSpan={3} className="py-3 text-center text-amber-700">
                    No product line details were returned for this sale.
                  </td>
                </tr>
              )}
            </tbody>
          </table>

          <div className="border-t border-dashed border-slate-300 pt-3 space-y-1">
            <div className="flex justify-between text-slate-600">
              <span>Subtotal</span>
              <span className="font-mono">{formatMoney(sale.subtotal, currency)}</span>
            </div>
            {Number(sale.discountTotal) > 0 && (
              <div className="flex justify-between text-slate-600">
                <span>Discounts</span>
                <span className="font-mono">-{formatMoney(sale.discountTotal, currency)}</span>
              </div>
            )}
            <div className="flex justify-between text-slate-600">
              <span>
                VAT ({activeTenant.taxRate}% {activeTenant.taxMode})
              </span>
              <span className="font-mono">{formatMoney(sale.taxTotal, currency)}</span>
            </div>
            <div className="flex justify-between text-sm font-bold text-slate-900 pt-1 border-t border-slate-200">
              <span>Grand Total</span>
              <span className="font-mono">{formatMoney(sale.grandTotal, currency)}</span>
            </div>
          </div>

          <div className="border-t border-dashed border-slate-300 pt-3 space-y-1">
            <div className="text-slate-500 font-medium mb-1">Payments Recorded</div>
            {receiptPayments.length > 0 ? receiptPayments.map((p) => (
              <div key={p.id} className="flex justify-between">
                <span className="uppercase text-slate-700">
                  {p.method.replace('_', ' ')}
                  {p.providerReference ? ` (${p.providerReference})` : ''}
                </span>
                <span className="font-mono">{formatMoney(p.amount, currency)}</span>
              </div>
            )) : (
              <p className="text-amber-700">No payment details were returned for this sale.</p>
            )}
            {Number(sale.changeGiven) > 0 && (
              <div className="flex justify-between font-semibold text-slate-900 pt-1">
                <span>Change Given</span>
                <span className="font-mono">{formatMoney(sale.changeGiven, currency)}</span>
              </div>
            )}
            {Number(sale.balanceDue) > 0 && (
              <div className="flex justify-between font-semibold text-amber-700 pt-1">
                <span>Posted to Customer Credit</span>
                <span className="font-mono">{formatMoney(sale.balanceDue, currency)}</span>
              </div>
            )}
          </div>

          <div className="text-center text-[11px] text-slate-500 border-t border-dashed border-slate-300 pt-3">
            {activeTenant.receiptFooter}
          </div>
        </div>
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
          Print Receipt
        </button>
      </div>
    </Modal>
  );
}
