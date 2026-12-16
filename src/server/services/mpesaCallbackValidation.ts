export interface SuccessfulStkCallbackIntent {
  amount: string | number;
  phoneNumber: string;
}

function normalizeCallbackPhone(input: string): string | null {
  const digits = input.replace(/\D/g, '');
  if (/^254[17]\d{8}$/.test(digits)) return digits;
  if (/^0[17]\d{8}$/.test(digits)) return '254' + digits.slice(1);
  if (/^[17]\d{8}$/.test(digits)) return '254' + digits;
  return null;
}

/**
 * Validates the payment-bearing fields of a successful Daraja STK callback
 * against the original intent. Non-success callbacks do not carry payment
 * metadata and are handled separately by the callback route.
 */
export function validateSuccessfulStkCallback(
  callback: unknown,
  intent: SuccessfulStkCallbackIntent,
): string | null {
  if (!callback || typeof callback !== 'object') return 'Safaricom callback body is invalid.';
  const value = callback as {
    ResultCode?: unknown;
    CallbackMetadata?: { Item?: unknown };
  };
  const resultCode = value.ResultCode;
  const validResultCode = (typeof resultCode === 'number' && Number.isInteger(resultCode)) ||
    (typeof resultCode === 'string' && /^\\d+$/.test(resultCode));
  if (!validResultCode || Number(resultCode) !== 0) return 'Safaricom callback does not report a successful payment.';
  const items = value.CallbackMetadata?.Item;
  if (!Array.isArray(items)) return 'Successful Safaricom callback is missing payment metadata.';
  const getItem = (name: string): unknown =>
    items.find((item) => item && typeof item === 'object' && (item as { Name?: unknown }).Name === name)
      ? (items.find((item) => item && typeof item === 'object' && (item as { Name?: unknown }).Name === name) as { Value?: unknown }).Value
      : undefined;

  const paidAmount = Number(getItem('Amount'));
  const expectedAmount = Number(intent.amount);
  if (!Number.isFinite(paidAmount) || !Number.isFinite(expectedAmount) ||
      Math.round(paidAmount * 100) !== Math.round(expectedAmount * 100)) {
    return 'Safaricom callback amount does not match the payment request.';
  }

  const paidPhoneRaw = getItem('PhoneNumber');
  const paidPhone = typeof paidPhoneRaw === 'number' || typeof paidPhoneRaw === 'string'
    ? normalizeCallbackPhone(String(paidPhoneRaw))
    : null;
  const expectedPhone = normalizeCallbackPhone(intent.phoneNumber);
  if (!paidPhone || !expectedPhone || paidPhone !== expectedPhone) {
    return 'Safaricom callback phone number does not match the payment request.';
  }

  const receipt = getItem('MpesaReceiptNumber');
  if (typeof receipt !== 'string' || !receipt.trim()) {
    return 'Successful Safaricom callback is missing its M-Pesa receipt number.';
  }

  const transactionDate = getItem('TransactionDate');
  if (!(typeof transactionDate === 'string' || typeof transactionDate === 'number') ||
      !/^\d{14}$/.test(String(transactionDate))) {
    return 'Successful Safaricom callback has an invalid transaction date.';
  }
  return null;
}
