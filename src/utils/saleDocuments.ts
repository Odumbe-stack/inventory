import { jsPDF } from 'jspdf';
import { formatDateTime, formatMoney, formatQty } from './formatters';
import type { Sale, Tenant } from '../types/hims';

export type SaleDocumentType =
  | 'invoice'
  | 'packing_slip'
  | 'delivery_note'
  | 'delivery_and_packing';

export function getDocumentTitle(docType: SaleDocumentType): string {
  switch (docType) {
    case 'invoice':
      return 'Tax Invoice';
    case 'packing_slip':
      return 'Packing Slip';
    case 'delivery_note':
      return 'Delivery Note';
    case 'delivery_and_packing':
      return 'Delivery Note + Packing Slip';
  }
}

function drawBusinessHeader(
  doc: jsPDF,
  tenant: Tenant,
  sale: Sale,
  docLabel: string,
  hasMultipleBranches: boolean
): number {
  let y = 16;
  const businessName = (tenant.receiptHeader || tenant.name || 'BUSINESS').toUpperCase();

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(14);
  doc.setTextColor(15, 23, 42);
  doc.text(businessName, 15, y);

  doc.setFontSize(13);
  doc.setTextColor(15, 118, 110);
  doc.text(docLabel.toUpperCase(), 195, y, { align: 'right' });
  y += 5.5;

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  doc.setTextColor(71, 85, 105);

  if (tenant.address) {
    doc.text(tenant.address, 15, y);
  }
  doc.setTextColor(15, 23, 42);
  doc.setFont('helvetica', 'bold');
  doc.text(`Ref: ${sale.receiptNumber}`, 195, y, { align: 'right' });
  y += 4.5;

  doc.setFont('helvetica', 'normal');
  doc.setTextColor(71, 85, 105);
  const branchLine = hasMultipleBranches
    ? `${sale.branch?.name || 'Main Branch'}${sale.branch?.code ? ` (${sale.branch.code})` : ''}${
        tenant.phone ? ` · ${tenant.phone}` : ''
      }`
    : tenant.phone || '';
  if (branchLine) {
    doc.text(branchLine, 15, y);
  }
  doc.text(`Date: ${formatDateTime(sale.createdAt, tenant.timezone)}`, 195, y, {
    align: 'right',
  });
  y += 4.5;

  if (tenant.taxPin) {
    doc.text(`TAX PIN: ${tenant.taxPin}`, 15, y);
    y += 4.5;
  }

  y += 2;
  doc.setDrawColor(203, 213, 225);
  doc.line(15, y, 195, y);
  y += 6;

  // Customer block
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.5);
  doc.setTextColor(15, 23, 42);
  doc.text('Customer / Recipient:', 15, y);
  doc.text('Branch / Location:', 125, y);
  y += 4.2;

  doc.setFont('helvetica', 'normal');
  doc.setTextColor(51, 65, 85);
  doc.text(sale.customer?.name || 'Walk-in Customer', 15, y);
  doc.text(sale.branch?.name || sale.branch?.code || 'Main Branch', 125, y);
  y += 4.2;

  if (sale.customer?.phone) {
    doc.text(`Tel: ${sale.customer.phone}`, 15, y);
  }
  if (sale.addedByName || sale.addedByEmail) {
    doc.text(`Served By: ${sale.addedByName || sale.addedByEmail}`, 125, y);
  }
  y += 4.2;

  if (sale.customer?.address) {
    doc.text(`Address: ${sale.customer.address}`, 15, y);
    y += 4.5;
  }

  y += 3;
  return y;
}

function drawInvoicePage(
  doc: jsPDF,
  sale: Sale,
  tenant: Tenant,
  hasMultipleBranches: boolean
): void {
  const currency = tenant.currency || 'KES';
  let y = drawBusinessHeader(doc, tenant, sale, 'Tax Invoice', hasMultipleBranches);

  // Table header
  doc.setFillColor(241, 245, 249);
  doc.rect(15, y - 4, 180, 6.5, 'F');
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8);
  doc.setTextColor(51, 65, 85);
  doc.text('#', 17, y);
  doc.text('Description', 25, y);
  doc.text('Qty', 122, y, { align: 'right' });
  doc.text('Rate', 150, y, { align: 'right' });
  doc.text('Disc', 170, y, { align: 'right' });
  doc.text('Total', 193, y, { align: 'right' });
  y += 5.5;

  doc.setFont('helvetica', 'normal');
  doc.setTextColor(15, 23, 42);
  sale.items.forEach((item, idx) => {
    if (y > 258) {
      doc.addPage();
      y = 18;
    }
    const nameLines = doc.splitTextToSize(`${item.productName} (${item.unitName})`, 84);
    doc.text(String(idx + 1), 17, y);
    doc.text(nameLines, 25, y);
    doc.text(formatQty(item.quantity, 2), 122, y, { align: 'right' });
    doc.text(formatMoney(item.unitPrice, currency), 150, y, { align: 'right' });
    doc.text(
      Number(item.discount) > 0 ? formatMoney(item.discount, currency) : '-',
      170,
      y,
      { align: 'right' }
    );
    doc.text(formatMoney(item.lineTotal, currency), 193, y, { align: 'right' });
    y += Math.max(5.5, nameLines.length * 4.2);
    doc.setDrawColor(226, 232, 240);
    doc.line(15, y - 1.5, 195, y - 1.5);
  });

  y += 4;
  if (y > 240) {
    doc.addPage();
    y = 20;
  }

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  doc.text('Subtotal', 125, y);
  doc.text(formatMoney(sale.subtotal, currency), 193, y, { align: 'right' });
  y += 4.8;

  if (Number(sale.discountTotal) > 0) {
    doc.text('Discounts', 125, y);
    doc.text(`-${formatMoney(sale.discountTotal, currency)}`, 193, y, { align: 'right' });
    y += 4.8;
  }

  doc.text(`VAT (${tenant.taxRate}% ${tenant.taxMode})`, 125, y);
  doc.text(formatMoney(sale.taxTotal, currency), 193, y, { align: 'right' });
  y += 5.2;

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10);
  doc.text('Grand Total', 125, y);
  doc.text(formatMoney(sale.grandTotal, currency), 193, y, { align: 'right' });
  y += 5.5;

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  doc.text('Total Paid', 125, y);
  doc.text(formatMoney(sale.paidTotal, currency), 193, y, { align: 'right' });
  y += 4.8;

  if (Number(sale.balanceDue) > 0.005) {
    doc.setFont('helvetica', 'bold');
    doc.setTextColor(180, 83, 9);
    doc.text('Balance Due', 125, y);
    doc.text(formatMoney(sale.balanceDue, currency), 193, y, { align: 'right' });
    y += 5;
  }

  if (sale.notes) {
    y += 4;
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    doc.setTextColor(71, 85, 105);
    const noteLines = doc.splitTextToSize(`Note: ${sale.notes}`, 178);
    doc.text(noteLines, 15, y);
    y += noteLines.length * 4;
  }

  if (tenant.receiptFooter) {
    doc.setFontSize(8);
    doc.setTextColor(100, 116, 139);
    doc.text(tenant.receiptFooter, 105, Math.min(282, y + 10), { align: 'center' });
  }
}

function drawPackingSlipPage(
  doc: jsPDF,
  sale: Sale,
  tenant: Tenant,
  hasMultipleBranches: boolean
): void {
  let y = drawBusinessHeader(doc, tenant, sale, 'Packing Slip', hasMultipleBranches);

  doc.setFillColor(241, 245, 249);
  doc.rect(15, y - 4, 180, 6.5, 'F');
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.2);
  doc.setTextColor(51, 65, 85);
  doc.text('#', 17, y);
  doc.text('Item Description', 26, y);
  doc.text('Unit', 135, y);
  doc.text('Qty', 165, y, { align: 'right' });
  doc.text('Packed', 191, y, { align: 'right' });
  y += 5.5;

  let totalQty = 0;
  doc.setFont('helvetica', 'normal');
  doc.setTextColor(15, 23, 42);
  sale.items.forEach((item, idx) => {
    if (y > 252) {
      doc.addPage();
      y = 18;
    }
    const qtyNum = Number(item.quantity || 0);
    totalQty += qtyNum;
    const nameLines = doc.splitTextToSize(item.productName, 102);
    doc.text(String(idx + 1), 17, y);
    doc.text(nameLines, 26, y);
    doc.text(item.unitName, 135, y);
    doc.text(formatQty(qtyNum, 2), 165, y, { align: 'right' });
    doc.rect(185, y - 3.2, 4, 4);
    y += Math.max(6, nameLines.length * 4.4);
    doc.setDrawColor(226, 232, 240);
    doc.line(15, y - 1.5, 195, y - 1.5);
  });

  y += 5;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.5);
  doc.text(
    `Total Lines: ${sale.items.length}   |   Total Item Units: ${formatQty(totalQty, 2)}`,
    15,
    y
  );

  if (sale.notes) {
    y += 7;
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    doc.setTextColor(71, 85, 105);
    const noteLines = doc.splitTextToSize(`Packing Note: ${sale.notes}`, 178);
    doc.text(noteLines, 15, y);
    y += noteLines.length * 4;
  }

  const sigY = Math.max(y + 18, 250);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8);
  doc.setTextColor(51, 65, 85);
  doc.line(15, sigY, 85, sigY);
  doc.line(120, sigY, 195, sigY);
  doc.text('Packed By (Name & Signature)', 15, sigY + 4.5);
  doc.text('Verified / Checked By', 120, sigY + 4.5);
}

function drawDeliveryNotePage(
  doc: jsPDF,
  sale: Sale,
  tenant: Tenant,
  hasMultipleBranches: boolean
): void {
  let y = drawBusinessHeader(doc, tenant, sale, 'Delivery Note', hasMultipleBranches);

  doc.setFillColor(241, 245, 249);
  doc.rect(15, y - 4, 180, 6.5, 'F');
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.2);
  doc.setTextColor(51, 65, 85);
  doc.text('#', 17, y);
  doc.text('Item Description', 26, y);
  doc.text('Unit', 135, y);
  doc.text('Qty Dispatched', 170, y, { align: 'right' });
  doc.text('Cond.', 193, y, { align: 'right' });
  y += 5.5;

  let totalQty = 0;
  doc.setFont('helvetica', 'normal');
  doc.setTextColor(15, 23, 42);
  sale.items.forEach((item, idx) => {
    if (y > 246) {
      doc.addPage();
      y = 18;
    }
    const qtyNum = Number(item.quantity || 0);
    totalQty += qtyNum;
    const nameLines = doc.splitTextToSize(item.productName, 102);
    doc.text(String(idx + 1), 17, y);
    doc.text(nameLines, 26, y);
    doc.text(item.unitName, 135, y);
    doc.text(formatQty(qtyNum, 2), 170, y, { align: 'right' });
    doc.text('OK [ ]', 193, y, { align: 'right' });
    y += Math.max(6, nameLines.length * 4.4);
    doc.setDrawColor(226, 232, 240);
    doc.line(15, y - 1.5, 195, y - 1.5);
  });

  y += 5;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.5);
  doc.text(
    `Total Lines: ${sale.items.length}   |   Total Quantity Delivered: ${formatQty(totalQty, 2)}`,
    15,
    y
  );

  if (sale.notes) {
    y += 7;
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    doc.setTextColor(71, 85, 105);
    const noteLines = doc.splitTextToSize(`Delivery Instructions: ${sale.notes}`, 178);
    doc.text(noteLines, 15, y);
    y += noteLines.length * 4;
  }

  y += 10;
  doc.setFont('helvetica', 'italic');
  doc.setFontSize(8);
  doc.setTextColor(71, 85, 105);
  doc.text(
    'Please inspect all items upon delivery. Goods listed above were received in good order and condition.',
    15,
    y
  );

  const sigY = Math.max(y + 18, 250);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8);
  doc.setTextColor(51, 65, 85);
  doc.line(15, sigY, 68, sigY);
  doc.line(78, sigY, 131, sigY);
  doc.line(141, sigY, 195, sigY);
  doc.text('Dispatched By', 15, sigY + 4.5);
  doc.text('Driver / Carrier', 78, sigY + 4.5);
  doc.text('Received By (Sign & Date)', 141, sigY + 4.5);
}

export function downloadSaleDocumentPdf(
  sale: Sale,
  tenant: Tenant,
  docType: SaleDocumentType,
  hasMultipleBranches = false
): void {
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });

  if (docType === 'invoice') {
    drawInvoicePage(doc, sale, tenant, hasMultipleBranches);
    doc.save(`invoice-${sale.receiptNumber}.pdf`);
    return;
  }

  if (docType === 'packing_slip') {
    drawPackingSlipPage(doc, sale, tenant, hasMultipleBranches);
    doc.save(`packing-slip-${sale.receiptNumber}.pdf`);
    return;
  }

  if (docType === 'delivery_note') {
    drawDeliveryNotePage(doc, sale, tenant, hasMultipleBranches);
    doc.save(`delivery-note-${sale.receiptNumber}.pdf`);
    return;
  }

  // delivery_and_packing
  drawDeliveryNotePage(doc, sale, tenant, hasMultipleBranches);
  doc.addPage();
  drawPackingSlipPage(doc, sale, tenant, hasMultipleBranches);
  doc.save(`delivery-packing-${sale.receiptNumber}.pdf`);
}
