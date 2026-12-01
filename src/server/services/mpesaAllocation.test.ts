import test from 'node:test';
import assert from 'node:assert/strict';
import { validatePaybillChangeCoverage, validatePaybillPaymentLine } from './mpesaAllocation.ts';

test('accepts one M-Pesa line that exactly matches the confirmed receipt', () => {
  const result = validatePaybillPaymentLine([
    { method: 'cash', amount: '500.00' },
    { method: 'mpesa', amount: '1250.00' },
  ], '1250.00');
  assert.equal(result.amount, '1250.00');
});

test('accepts numeric and string amounts with the same cent value', () => {
  assert.doesNotThrow(() => validatePaybillPaymentLine([
    { method: 'mpesa', amount: 1250 },
  ], '1250.00'));
});

test('rejects a receipt amount that differs from the M-Pesa payment line', () => {
  assert.throws(
    () => validatePaybillPaymentLine([{ method: 'mpesa', amount: '1249.99' }], '1250.00'),
    { message: 'PAYBILL_AMOUNT_MISMATCH' },
  );
});

test('rejects missing or multiple M-Pesa payment lines', () => {
  assert.throws(
    () => validatePaybillPaymentLine([{ method: 'cash', amount: '100.00' }], '100.00'),
    { message: 'PAYBILL_REQUIRES_ONE_MPESA_LINE' },
  );
  assert.throws(
    () => validatePaybillPaymentLine([
      { method: 'mpesa', amount: '50.00' },
      { method: 'mpesa', amount: '50.00' },
    ], '100.00'),
    { message: 'PAYBILL_REQUIRES_ONE_MPESA_LINE' },
  );
});

test('rejects a manually entered receipt reference', () => {
  assert.throws(
    () => validatePaybillPaymentLine([
      { method: 'mpesa', amount: '100.00', providerReference: 'MANUAL123' },
    ], '100.00'),
    { message: 'PAYBILL_MANUAL_REFERENCE_NOT_ALLOWED' },
  );
});

test('rejects zero and negative incoming amounts', () => {
  assert.throws(
    () => validatePaybillPaymentLine([{ method: 'mpesa', amount: '0.00' }], '0.00'),
    { message: 'PAYBILL_AMOUNT_MISMATCH' },
  );
  assert.throws(
    () => validatePaybillPaymentLine([{ method: 'mpesa', amount: '-1.00' }], '-1.00'),
    { message: 'PAYBILL_AMOUNT_MISMATCH' },
  );
});

test('rejects malformed amounts and fractions smaller than one cent', () => {
  for (const invalid of ['100.001', '1e3', 'NaN', 'Infinity', '100abc']) {
    assert.throws(
      () => validatePaybillPaymentLine([{ method: 'mpesa', amount: invalid }], '100.00'),
      { message: 'PAYBILL_AMOUNT_MISMATCH' },
    );
  }
});

test('rejects amounts outside safe integer-cent range', () => {
  assert.throws(
    () => validatePaybillPaymentLine([{ method: 'mpesa', amount: '90071992547409.92' }], '90071992547409.92'),
    { message: 'PAYBILL_AMOUNT_MISMATCH' },
  );
});

test('allows overpayment only when cash tender can cover the change', () => {
  assert.doesNotThrow(() => validatePaybillChangeCoverage([
    { method: 'mpesa', amount: '1500.00' },
    { method: 'cash', amount: '500.00' },
  ], '400.00'));
  assert.throws(
    () => validatePaybillChangeCoverage([
      { method: 'mpesa', amount: '1500.00' },
      { method: 'cash', amount: '500.00' },
    ], '600.00'),
    { message: 'PAYBILL_OVERPAYMENT_NO_CASH_CHANGE' },
  );
});

test('rejects Paybill overpayment when there is no cash tender for change', () => {
  assert.throws(
    () => validatePaybillChangeCoverage([
      { method: 'mpesa', amount: '1500.00' },
    ], '500.00'),
    { message: 'PAYBILL_OVERPAYMENT_NO_CASH_CHANGE' },
  );
  assert.doesNotThrow(() => validatePaybillChangeCoverage([
    { method: 'mpesa', amount: '1000.00' },
  ], '0.00'));
});
