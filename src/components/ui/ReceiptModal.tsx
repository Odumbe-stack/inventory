import { Download, Printer, Store } from 'lucide-react';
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

  const receiptItems = Array.isArray(sale.items) ? sale.items : [];
  const receiptPayments = Array.isArray(sale.payments) ? sale.payments : [];
  const printableSale: Sale = { ...sale, items: receiptItems, payments: receiptPayments };
  const currency = activeTenant.currency;
  const tz = activeTenant.timezone;
  const hasMultipleBranches = branches.length > 1;
  const businessTitle = (activeTenant.receiptHeader || activeTenant.name || 'STORE').toUpperCase();
  const stampWords = (activeTenant.name || businessTitle).trim().split(/\\s+/).filter(Boolean);
  const stampInitials = stampWords.length > 1
    ? `${stampWords[0][0]}${stampWords[1][0]}`.toUpperCase()
    : (stampWords[0] || 'S').slice(0, 2).toUpperCase();

  const handlePrint = () => {
    printElementById('printable-receipt', {
      title: `Receipt ${sale.receiptNumber}`,
      thermal: true,
      onPrintBlocked: () => {
        downloadReceiptPdf(printableSale, activeTenant, hasMultipleBranches);
        showToast('Print preview was blocked — downloaded a printable PDF receipt instead.');
      },
    });
  };

  const handleDownloadPdf = () => {
    downloadReceiptPdf(printableSale, activeTenant, hasMultipleBranches);
    showToast(`Downloaded receipt-${sale.receiptNumber}.pdf`);
  };

  return (
    <Modal
      open={Boolean(sale)}
      onClose={onClose}
      title={`Receipt ${sale.receiptNumber}`}
      subtitle={isReprint ? `Copy #${sale.reprintCount} · Reprint` : 'Customer till receipt'}
      maxWidth="max-w-md"
    >
      <div className="mx-auto max-w-[340px]">
        <div
          id="printable-receipt"
          style={{ WebkitPrintColorAdjust: 'exact', printColorAdjust: 'exact' }}
          className="relative isolate overflow-hidden bg-white px-5 py-6 text-[11px] leading-[1.45] text-slate-900 shadow-sm ring-1 ring-slate-200"
        >
          <div aria-hidden="true" className="pointer-events-none absolute inset-0 z-0 flex items-center justify-center overflow-hidden">
            <div className="flex h-44 w-44 -rotate-[18deg] flex-col items-center justify-center rounded-full border-[3px] border-double border-slate-300 p-3 text-center text-slate-300 opacity-[0.12]">
              <div className="flex h-20 w-20 items-center justify-center rounded-full border-2 border-slate-300 text-[30px] font-black tracking-tight">{'{stampInitials}'}</div>
              <p className="mt-2 max-w-full text-[9px] font-black uppercase tracking-[0.16em]">{'{businessTitle}'}</p>
              <p className="mt-1 text-[7px] font-bold uppercase tracking-[0.22em]">Official receipt</p>
            </div>
          </div>
          <div className="relative z-10">
          <div className="text-center">
            <div className="mx-auto mb-2 flex h-10 w-10 items-center justify-center rounded-full border-2 border-slate-900">
              <Store className="h-5 w-5" />
            </div>
            <p className="text-[17px] font-black uppercase leading-tight tracking-[0.04em]">{businessTitle}</p>
            <p className="mt-1 text-[9px] font-bold uppercase tracking-[0.25em] text-slate-500">Official sales receipt</p>
            {activeTenant.address && <p className="mt-2 text-slate-600">{activeTenant.address}</p>}
            {activeTenant.phone && <p className="text-slate-600">Tel: {activeTenant.phone}</p>}
            {activeTenant.taxPin && <p className="mt-1 font-mono text-slate-700">PIN: {activeTenant.taxPin}</p>}
            {hasMultipleBranches && (
              <p className="mt-1 font-semibold">{sale.branch?.name || 'Branch'}{sale.branch?.code ? ` · ${sale.branch.code}` : ''}</p>
            )}
          </div>

          <div className="my-4 border-y-2 border-dashed border-slate-800 py-2 text-center">
            <p className="text-[10px] font-bold uppercase tracking-[0.2em]">Sale receipt</p>
            <p className="mt-1 font-mono text-[14px] font-black tracking-wide">{sale.receiptNumber}</p>
            {(isReprint || sale.reprintCount > 0) && (
              <p className="mt-1 font-bold uppercase text-slate-600">Reprint copy #{sale.reprintCount}</p>
            )}
          </div>

          <div className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-[10px]">
            <span className="text-slate-500">Date</span>
            <span className="text-right font-medium">{formatDateTime(sale.createdAt, tz)}</span>
            <span className="text-slate-500">Customer</span>
            <span className="text-right font-medium">{sale.customer?.name || 'Walk-in Customer'}</span>
            <span className="text-slate-500">Status</span>
            <span className="text-right font-bold uppercase">{sale.status}</span>
          </div>

          <div className="my-3 border-t border-dashed border-slate-400" />
          <table className="w-full border-collapse text-[10px]">
            <thead>
              <tr className="border-b border-slate-800 text-[9px] font-bold uppercase tracking-wide">
                <th className="pb-2 text-left">Description</th>
                <th className="pb-2 text-right">Qty</th>
                <th className="pb-2 text-right">Amount</th>
              </tr>
            </thead>
            <tbody>
              {receiptItems.length ? receiptItems.map((item) => (
                <tr key={item.id} className="align-top">
                  <td className="py-2 pr-2">
                    <p className="font-bold">{item.productName}</p>
                    <p className="text-[9px] text-slate-500">{formatMoney(item.unitPrice, currency)} / {item.unitName}{Number(item.discount) > 0 ? ` · Disc. ${formatMoney(item.discount, currency)}` : ''}</p>
                  </td>
                  <td className="whitespace-nowrap py-2 text-right font-mono">{formatQty(item.quantity, 2)}</td>
                  <td className="whitespace-nowrap py-2 text-right font-mono font-bold">{formatMoney(item.lineTotal, currency)}</td>
                </tr>
              )) : (
                <tr><td colSpan={3} className="py-3 text-center text-slate-500">No product details available.</td></tr>
              )}
            </tbody>
          </table>

          <div className="my-2 border-t border-dashed border-slate-400" />
          <div className="space-y-1.5 text-[10px]">
            <div className="flex justify-between"><span className="text-slate-600">Subtotal</span><span className="font-mono">{formatMoney(sale.subtotal, currency)}</span></div>
            {Number(sale.discountTotal) > 0 && <div className="flex justify-between"><span className="text-slate-600">Discount</span><span className="font-mono">-{formatMoney(sale.discountTotal, currency)}</span></div>}
            <div className="flex justify-between"><span className="text-slate-600">VAT / Tax ({activeTenant.taxRate}%)</span><span className="font-mono">{formatMoney(sale.taxTotal, currency)}</span></div>
          </div>

          <div className="my-3 bg-slate-900 px-3 py-3 text-white">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[10px] font-bold uppercase tracking-[0.14em]">Total payable</span>
              <span className="text-[17px] font-black font-mono">{formatMoney(sale.grandTotal, currency)}</span>
            </div>
          </div>

          <div className="space-y-1.5 text-[10px]">
            <p className="mb-1 font-bold uppercase tracking-wide">Payment details</p>
            {receiptPayments.length ? receiptPayments.map((p) => (
              <div key={p.id} className="flex justify-between gap-2">
                <span className="uppercase text-slate-600">{p.method.replace('_', ' ')}{p.providerReference ? ` · ${p.providerReference}` : ''}</span>
                <span className="font-mono font-semibold">{formatMoney(p.amount, currency)}</span>
              </div>
            )) : <p className="text-slate-500">Payment details unavailable.</p>}
            {Number(sale.changeGiven) > 0 && <div className="flex justify-between border-t border-dashed border-slate-300 pt-2 font-bold"><span>CHANGE</span><span className="font-mono">{formatMoney(sale.changeGiven, currency)}</span></div>}
            {Number(sale.balanceDue) > 0 && <div className="flex justify-between font-bold"><span>Balance due</span><span className="font-mono">{formatMoney(sale.balanceDue, currency)}</span></div>}
          </div>

          <div className="my-4 border-t-2 border-dashed border-slate-800" />
          <div className="text-center">
            <p className="text-[12px] font-black uppercase tracking-wide">Thank you for shopping with us!</p>
            <p className="mt-1 text-[9px] text-slate-500">Goods once sold are subject to the store's returns policy.</p>
            {activeTenant.receiptFooter && <p className="mt-2 whitespace-pre-line text-[9px] text-slate-600">{activeTenant.receiptFooter}</p>}
            <p className="mt-3 font-mono text-[8px] tracking-[0.18em] text-slate-400">*** {sale.receiptNumber} ***</p>
          </div>
          </div>
        </div>
      </div>

      <div className="mt-5 flex flex-wrap items-center justify-end gap-2.5">
        <button type="button" onClick={onClose} className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50">Close</button>
        <button type="button" onClick={handleDownloadPdf} className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50">
          <Download className="h-4 w-4" /> Download PDF
        </button>
        <button type="button" onClick={handlePrint} className="inline-flex items-center gap-2 rounded-lg bg-slate-900 px-4 py-2 text-sm font-semibold text-white hover:bg-slate-700">
          <Printer className="h-4 w-4" /> Print Receipt
        </button>
      </div>
    </Modal>
  );
}
