export interface PaybillPaymentLine {
  method: string;
  amount: string | number;
  providerReference?: string | null;
}

function parsePositiveCents(value: string | number): number | null {
  const text = String(value).trim();
  if (!/^\\d+(?:\\.\\d{1,2})?$/.test(text)) return null;
  const [whole, fraction = ''] = text.split('.');
  const cents = Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
  return Number.isSafeInteger(cents) && cents > 0 ? cents : null;
}

export function validatePaybillPaymentLine(
  payments: PaybillPaymentLine[],
  incomingAmount: string | number,
): PaybillPaymentLine {
  const mpesaLines = payments.filter((payment) => payment.method === 'mpesa');
  if (mpesaLines.length !== 1) {
    throw new Error('PAYBILL_REQUIRES_ONE_MPESA_LINE');
  }

  const line = mpesaLines[0];
  if (line.providerReference?.trim()) {
    throw new Error('PAYBILL_MANUAL_REFERENCE_NOT_ALLOWED');
  }

  const receiptCents = parsePositiveCents(incomingAmount);
  const tenderCents = parsePositiveCents(line.amount);
  if (receiptCents === null || tenderCents === null || tenderCents !== receiptCents) {
    throw new Error('PAYBILL_AMOUNT_MISMATCH');
  }

  return line;
}
