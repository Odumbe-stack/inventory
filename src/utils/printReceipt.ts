import { jsPDF } from 'jspdf';
import { formatDateTime, formatMoney, formatQty } from './formatters';
import type { Sale, Tenant } from '../types/hims';

interface PrintOptions {
  title: string;
  thermal?: boolean;
  onPrintBlocked?: () => void;
}

/**
 * Prints any DOM element cleanly using an isolated hidden iframe so modal
 * scrollbars/backdrops never clip the printout. Detects iframe sandbox blocks
 * (where window.print returns immediately without firing beforeprint) and
 * triggers the fallback handler.
 */
export function printElementById(elementId: string, options: PrintOptions): void {
  const source = document.getElementById(elementId);
  if (!source) {
    options.onPrintBlocked?.();
    return;
  }

  const headStyles = Array.from(
    document.querySelectorAll('link[rel="stylesheet"], style')
  )
    .map((el) => el.outerHTML)
    .join('\n');

  const isThermal = Boolean(options.thermal);
  const pageRule = isThermal
    ? '@page { size: 80mm auto; margin: 4mm; }'
    : '@page { size: auto; margin: 12mm; }';

  const html = `<!doctype html>
<html>
  <head>
    <meta charset="UTF-8" />
    <title>${options.title.replace(/</g, '&lt;')}</title>
    ${headStyles}
    <style>
      ${pageRule}
      html, body {
        background: #ffffff !important;
        color: #0f172a !important;
        margin: 0;
        padding: 0;
        -webkit-print-color-adjust: exact !important;
        print-color-adjust: exact !important;
      }
      .print-wrapper {
        width: ${isThermal ? '72mm' : '100%'};
        max-width: ${isThermal ? '76mm' : '100%'};
        margin: 0 auto;
        padding: ${isThermal ? '2mm' : '0'};
      }
      .print-wrapper > * {
        border: none !important;
        box-shadow: none !important;
      }
    </style>
  </head>
  <body>
    <div class="print-wrapper">${source.outerHTML}</div>
  </body>
</html>`;

  const iframe = document.createElement('iframe');
  iframe.style.position = 'fixed';
  iframe.style.right = '0';
  iframe.style.bottom = '0';
  iframe.style.width = '0';
  iframe.style.height = '0';
  iframe.style.border = '0';
  iframe.style.opacity = '0';
  iframe.setAttribute('aria-hidden', 'true');
  document.body.appendChild(iframe);

  const cleanup = () => {
    setTimeout(() => {
      if (iframe.parentNode) {
        iframe.parentNode.removeChild(iframe);
      }
    }, 1000);
  };

  let beforePrintFired = false;
  const onBeforePrint = () => {
    beforePrintFired = true;
  };
  window.addEventListener('beforeprint', onBeforePrint);

  const doc = iframe.contentDocument || iframe.contentWindow?.document;
  if (!doc || !iframe.contentWindow) {
    window.removeEventListener('beforeprint', onBeforePrint);
    cleanup();
    options.onPrintBlocked?.();
    return;
  }

  doc.open();
  doc.write(html);
  doc.close();

  const cw = iframe.contentWindow;
  cw.addEventListener('beforeprint', onBeforePrint);

  setTimeout(() => {
    const started = performance.now();
    try {
      cw.focus();
      cw.print();
    } catch {
      // Handled by fallback below
    }
    const elapsed = performance.now() - started;

    setTimeout(() => {
      window.removeEventListener('beforeprint', onBeforePrint);
      cw.removeEventListener('beforeprint', onBeforePrint);
      cleanup();
      if (!beforePrintFired && elapsed < 120) {
        options.onPrintBlocked?.();
      }
    }, 250);
  }, 180);
}

/**
 * Generates and downloads a crisp 80mm thermal PDF receipt so cashiers can
 * print or share receipts even inside sandboxed preview iframes.
 */
export function downloadReceiptPdf(
  sale: Sale,
  activeTenant: Tenant,
  hasMultipleBranches = false
): void {
  const currency = activeTenant.currency;
  const tz = activeTenant.timezone;

  // Estimate dynamic height for 80mm thermal roll
  const baseHeight = 115;
  const itemsHeight = Math.max(1, sale.items.length) * 14;
  const paymentsHeight = Math.max(1, sale.payments.length) * 6;
  const pageHeight = Math.max(150, baseHeight + itemsHeight + paymentsHeight);

  const doc = new jsPDF({
    orientation: 'portrait',
    unit: 'mm',
    format: [80, pageHeight],
  });

  const left = 5;
  const right = 75;
  const center = 40;
  let y = 9;

  // Faint business seal watermark, drawn first so receipt content remains crisp above it.
  const stampName = (activeTenant.name || activeTenant.receiptHeader || 'STORE').toUpperCase();
  const stampParts = stampName.trim().split(/\\s+/).filter(Boolean);
  const stampInitials = stampParts.length > 1
    ? `${stampParts[0][0]}${stampParts[1][0]}`
    : (stampParts[0] || 'S').slice(0, 2);
  const stampY = Math.min(pageHeight - 35, Math.max(75, pageHeight * 0.56));
  doc.setDrawColor(235, 235, 235);
  doc.setLineWidth(0.7);
  doc.circle(center, stampY, 17, 'S');
  doc.setLineWidth(0.35);
  doc.circle(center, stampY, 14.5, 'S');
  doc.setTextColor(235, 235, 235);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(19);
  doc.text(stampInitials, center, stampY + 2, { align: 'center' });
  doc.setFontSize(4.5);
  doc.text(doc.splitTextToSize(stampName, 25), center, stampY + 7, { align: 'center' });
  doc.setFontSize(4);
  doc.text('OFFICIAL RECEIPT', center, stampY + 10, { align: 'center' });

  // Clean thermal receipt: keep the paper uncluttered and easy to read.
  // Restore crisp ink for receipt foreground
  doc.setTextColor(15, 23, 42);
  doc.setLineWidth(0.2);

  const drawDashedLine = () => {
    doc.setDrawColor(180, 180, 180);
    doc.setLineDashPattern([1, 1], 0);
    doc.line(left, y, right, y);
    doc.setLineDashPattern([], 0);
    y += 4;
  };

  // Header
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  doc.text((activeTenant.receiptHeader || activeTenant.name || 'STORE').toUpperCase(), center, y, { align: 'center' });
  y += 4;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(7);
  doc.text('OFFICIAL SALES RECEIPT', center, y, { align: 'center' });
  y += 4.5;

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8);
  if (activeTenant.address) {
    const addrLines = doc.splitTextToSize(activeTenant.address, 68);
    doc.text(addrLines, center, y, { align: 'center' });
    y += addrLines.length * 3.5;
  }
  if (hasMultipleBranches || activeTenant.phone) {
    const subLine = hasMultipleBranches
      ? `${sale.branch?.name || 'Branch'}${sale.branch?.code ? ` (${sale.branch.code})` : ''}${
          activeTenant.phone ? ` · ${activeTenant.phone}` : ''
        }`
      : activeTenant.phone || '';
    if (subLine) {
      doc.text(subLine, center, y, { align: 'center' });
      y += 3.8;
    }
  }
  if (activeTenant.taxPin) {
    doc.text(`TAX PIN: ${activeTenant.taxPin}`, center, y, { align: 'center' });
    y += 3.8;
  }
  if (sale.reprintCount > 0) {
    doc.setFont('helvetica', 'bold');
    doc.text(`*** REPRINT COPY #${sale.reprintCount} ***`, center, y, { align: 'center' });
    doc.setFont('helvetica', 'normal');
    y += 4;
  }

  y += 1;
  drawDashedLine();

  // Meta rows
  const metaRows: Array<[string, string, boolean?]> = [
    ['Receipt No:', sale.receiptNumber, true],
    ['Date / Time:', formatDateTime(sale.createdAt, tz)],
    ['Customer:', sale.customer?.name || 'Walk-in Cash Customer'],
    ['Status:', sale.status.toUpperCase(), true],
  ];
  for (const [label, val, bold] of metaRows) {
    doc.setFont('helvetica', 'normal');
    doc.text(label, left, y);
    doc.setFont('helvetica', bold ? 'bold' : 'normal');
    doc.text(val, right, y, { align: 'right' });
    y += 4;
  }

  y += 1;
  drawDashedLine();

  // Items header
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8);
  doc.text('Item', left, y);
  doc.text('Qty', 50, y, { align: 'right' });
  doc.text('Total', right, y, { align: 'right' });
  y += 2;
  doc.setDrawColor(210, 210, 210);
  doc.line(left, y, right, y);
  y += 4;

  // Items
  for (const item of sale.items) {
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8);
    const nameLines = doc.splitTextToSize(item.productName, 37);
    doc.text(nameLines, left, y);
    doc.setFont('helvetica', 'normal');
    doc.text(formatQty(item.quantity, 2), 50, y, { align: 'right' });
    doc.setFont('helvetica', 'bold');
    doc.text(formatMoney(item.lineTotal, currency), right, y, { align: 'right' });
    y += nameLines.length * 3.6;

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.2);
    const unitInfo = `${formatMoney(item.unitPrice, currency)} / ${item.unitName}${
      Number(item.discount) > 0 ? ` · Disc: ${formatMoney(item.discount, currency)}` : ''
    }`;
    doc.text(unitInfo, left, y);
    y += 4.5;
  }

  drawDashedLine();

  // Totals
  doc.setFontSize(8);
  doc.setFont('helvetica', 'normal');
  doc.text('Subtotal', left, y);
  doc.text(formatMoney(sale.subtotal, currency), right, y, { align: 'right' });
  y += 4;

  if (Number(sale.discountTotal) > 0) {
    doc.text('Discounts', left, y);
    doc.text(`-${formatMoney(sale.discountTotal, currency)}`, right, y, { align: 'right' });
    y += 4;
  }

  doc.text(`VAT (${activeTenant.taxRate}% ${activeTenant.taxMode})`, left, y);
  doc.text(formatMoney(sale.taxTotal, currency), right, y, { align: 'right' });
  y += 4.5;

  doc.setFillColor(15, 23, 42);
  doc.rect(left, y - 3.5, right - left, 9, 'F');
  doc.setTextColor(255, 255, 255);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9.5);
  doc.text('TOTAL PAYABLE', left + 2, y + 2);
  doc.text(formatMoney(sale.grandTotal, currency), right - 2, y + 2, { align: 'right' });
  doc.setTextColor(15, 23, 42);
  y += 10;

  drawDashedLine();

  // Payments
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8);
  doc.text('Payments Recorded', left, y);
  y += 4;
  doc.setFont('helvetica', 'normal');
  for (const p of sale.payments) {
    const label = `${p.method.replace('_', ' ').toUpperCase()}${
      p.providerReference ? ` (${p.providerReference})` : ''
    }`;
    doc.text(label, left, y);
    doc.text(formatMoney(p.amount, currency), right, y, { align: 'right' });
    y += 4;
  }
  if (Number(sale.changeGiven) > 0) {
    doc.setFont('helvetica', 'bold');
    doc.text('Change Given', left, y);
    doc.text(formatMoney(sale.changeGiven, currency), right, y, { align: 'right' });
    y += 4;
  }
  if (Number(sale.balanceDue) > 0) {
    doc.setFont('helvetica', 'bold');
    doc.text('Posted to Customer Credit', left, y);
    doc.text(formatMoney(sale.balanceDue, currency), right, y, { align: 'right' });
    y += 4;
  }

  y += 1;
  drawDashedLine();

  // Footer
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8);
  doc.text('THANK YOU FOR SHOPPING WITH US!', center, y, { align: 'center' });
  y += 4;
  if (activeTenant.receiptFooter) {
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.2);
    const footerLines = doc.splitTextToSize(activeTenant.receiptFooter, 68);
    doc.text(footerLines, center, y, { align: 'center' });
  }

  doc.save(`receipt-${sale.receiptNumber}.pdf`);
}

export function downloadQuotationPdf(params: {
  quoteRef: string;
  tenantName: string;
  tenantAddress?: string | null;
  tenantPhone?: string | null;
  currency: string;
  customerName: string;
  validUntil?: string | null;
  notes?: string | null;
  statusLabel?: string;
  lines: Array<{
    name: string;
    sku: string;
    unitCode: string;
    quantity: number;
    unitPrice: number;
    lineTotal: number;
  }>;
  subtotal: number;
  discountTotal: number;
  taxTotal: number;
  grandTotal: number;
}): void {
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  let y = 18;

  // Identity watermark layer on A4 quotation
  const businessTitle = (params.tenantName || 'BENTOS HARDWARE').toUpperCase();
  const titleWords = businessTitle.split(/[^A-Za-z0-9]+/).filter(Boolean);
  const monogram =
    titleWords.length >= 2
      ? `${titleWords[0][0]}${titleWords[1][0]}`
      : titleWords.length === 1 && titleWords[0].length >= 2
        ? titleWords[0].slice(0, 2)
        : 'BH';

  doc.setDrawColor(232, 236, 241);
  doc.setLineWidth(0.7);
  doc.circle(105, 148, 34, 'S');
  doc.setLineWidth(0.35);
  doc.circle(105, 148, 30, 'S');
  doc.setTextColor(232, 236, 241);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(36);
  doc.text(monogram, 105, 150, { align: 'center' });
  doc.setFontSize(9);
  doc.text(businessTitle, 105, 160, { align: 'center' });
  doc.setFontSize(8);
  doc.text(params.quoteRef, 105, 167, { align: 'center' });

  doc.setTextColor(15, 23, 42);
  doc.setLineWidth(0.2);

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(14);
  doc.text(params.tenantName.toUpperCase(), 15, y);
  doc.text(params.statusLabel ? `QUOTATION (${params.statusLabel.toUpperCase()})` : 'QUOTATION', 195, y, {
    align: 'right',
  });
  y += 6;

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  if (params.tenantAddress) {
    doc.text(params.tenantAddress, 15, y);
  }
  doc.text(`Ref: ${params.quoteRef}`, 195, y, { align: 'right' });
  y += 5;
  if (params.tenantPhone) {
    doc.text(params.tenantPhone, 15, y);
  }
  doc.text(`Customer: ${params.customerName}`, 195, y, { align: 'right' });
  if (params.validUntil) {
    y += 5;
    doc.text(`Valid Until: ${params.validUntil}`, 195, y, { align: 'right' });
  }
  y += 8;

  doc.setDrawColor(200, 200, 200);
  doc.line(15, y, 195, y);
  y += 6;

  doc.setFont('helvetica', 'bold');
  doc.text('Description', 15, y);
  doc.text('Qty', 130, y, { align: 'right' });
  doc.text('Rate', 162, y, { align: 'right' });
  doc.text('Amount', 195, y, { align: 'right' });
  y += 3;
  doc.line(15, y, 195, y);
  y += 6;

  doc.setFont('helvetica', 'normal');
  for (const line of params.lines) {
    if (y > 265) {
      doc.addPage();
      y = 18;
    }
    const nameLines = doc.splitTextToSize(`${line.name} (${line.sku})`, 92);
    doc.text(nameLines, 15, y);
    doc.text(`${formatQty(line.quantity, 2)} ${line.unitCode}`, 130, y, { align: 'right' });
    doc.text(formatMoney(line.unitPrice, params.currency), 162, y, { align: 'right' });
    doc.text(formatMoney(line.lineTotal, params.currency), 195, y, { align: 'right' });
    y += Math.max(6, nameLines.length * 4.5);
  }

  y += 4;
  doc.line(120, y, 195, y);
  y += 6;
  doc.text('Subtotal', 120, y);
  doc.text(formatMoney(params.subtotal, params.currency), 195, y, { align: 'right' });
  y += 5;
  if (params.discountTotal > 0) {
    doc.text('Discounts', 120, y);
    doc.text(`-${formatMoney(params.discountTotal, params.currency)}`, 195, y, { align: 'right' });
    y += 5;
  }
  doc.text('VAT / Tax', 120, y);
  doc.text(formatMoney(params.taxTotal, params.currency), 195, y, { align: 'right' });
  y += 6;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  doc.text('Quoted Total', 120, y);
  doc.text(formatMoney(params.grandTotal, params.currency), 195, y, { align: 'right' });

  if (params.notes) {
    y += 10;
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.5);
    doc.setTextColor(71, 85, 105);
    const noteLines = doc.splitTextToSize(`Notes: ${params.notes}`, 175);
    doc.text(noteLines, 15, y);
    y += noteLines.length * 4;
  }

  y += 10;
  doc.setFontSize(8);
  doc.setTextColor(100, 116, 139);
  doc.text(
    'Proforma quotation only. Inventory is not reserved or deducted until finalized to a sale.',
    15,
    Math.min(y, 282)
  );

  doc.save(`${params.quoteRef}.pdf`);
}
