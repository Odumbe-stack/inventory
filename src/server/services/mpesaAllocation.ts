import { toCents } from '../decimal.ts';

export interface PaybillPaymentLine {
  method: string;
  amount: string | number;
  providerReference?: string | null;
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

  const receiptCents = toCents(incomingAmount);
  const tenderCents = toCents(line.amount);
  if (!Number.isSafeInteger(receiptCents) || receiptCents <= 0 ||
      !Number.isSafeInteger(tenderCents) || tenderCents !== receiptCents) {
    throw new Error('PAYBILL_AMOUNT_MISMATCH');
  }

  return line;
}
