import test from 'node:test';
import assert from 'node:assert/strict';
import { validateSuccessfulStkCallback } from './mpesaCallbackValidation.ts';

const intent = { amount: '1.00', phoneNumber: '254707850704' };
const callback = (overrides: Record<string, unknown> = {}) => ({
  ResultCode: 0,
  CallbackMetadata: {
    Item: [
      { Name: 'Amount', Value: 1 },
      { Name: 'MpesaReceiptNumber', Value: 'ABC123XYZ' },
      { Name: 'TransactionDate', Value: 20261216122141 },
      { Name: 'PhoneNumber', Value: 254707850704 },
    ],
  },
  ...overrides,
});

test('accepts successful callback with matching amount, phone, receipt and date', () => {
  assert.equal(validateSuccessfulStkCallback(callback(), intent), null);
});

test('rejects amount mismatch', () => {
  const body = callback({ CallbackMetadata: { Item: [
    { Name: 'Amount', Value: 2 },
    { Name: 'MpesaReceiptNumber', Value: 'ABC123XYZ' },
    { Name: 'TransactionDate', Value: 20261216122141 },
    { Name: 'PhoneNumber', Value: 254707850704 },
  ] } });
  assert.match(validateSuccessfulStkCallback(body, intent) || '', /amount/i);
});

test('rejects phone mismatch', () => {
  const body = callback({ CallbackMetadata: { Item: [
    { Name: 'Amount', Value: 1 },
    { Name: 'MpesaReceiptNumber', Value: 'ABC123XYZ' },
    { Name: 'TransactionDate', Value: 20261216122141 },
    { Name: 'PhoneNumber', Value: 254711111111 },
  ] } });
  assert.match(validateSuccessfulStkCallback(body, intent) || '', /phone/i);
});

test('rejects missing receipt and malformed transaction date', () => {
  const missingReceipt = callback({ CallbackMetadata: { Item: [
    { Name: 'Amount', Value: 1 },
    { Name: 'TransactionDate', Value: 20261216122141 },
    { Name: 'PhoneNumber', Value: 254707850704 },
  ] } });
  assert.match(validateSuccessfulStkCallback(missingReceipt, intent) || '', /receipt/i);

  const badDate = callback({ CallbackMetadata: { Item: [
    { Name: 'Amount', Value: 1 },
    { Name: 'MpesaReceiptNumber', Value: 'ABC123XYZ' },
    { Name: 'TransactionDate', Value: 'bad-date' },
    { Name: 'PhoneNumber', Value: 254707850704 },
  ] } });
  assert.match(validateSuccessfulStkCallback(badDate, intent) || '', /date/i);
});

test('rejects missing metadata and non-success result codes', () => {
  assert.match(validateSuccessfulStkCallback({ ResultCode: 0 }, intent) || '', /metadata/i);
  assert.match(validateSuccessfulStkCallback({ ResultCode: 1032 }, intent) || '', /successful/i);
  assert.match(validateSuccessfulStkCallback({ ResultCode: null, CallbackMetadata: { Item: [] } }, intent) || '', /successful/i);
});
