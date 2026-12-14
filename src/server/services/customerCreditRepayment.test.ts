import test from 'node:test';
import assert from 'node:assert/strict';
import {
  calculateOutstandingCreditCents,
  isMatchingCreditRepayment,
} from './customerCreditRepayment.ts';

test('customer credit outstanding subtracts only settled repayments and never goes below zero', () => {
  assert.equal(calculateOutstandingCreditCents(['100.00', '25.50'], ['20.00', '5.50']), 10000);
  assert.equal(calculateOutstandingCreditCents(['100.00'], ['125.00']), 0);
});

test('customer credit repayment duplicate requires matching amount and method', () => {
  const existing = { amount: '250.00', method: 'mpesa' };
  assert.equal(isMatchingCreditRepayment(existing, { amountCents: 25000, method: 'mpesa' }), true);
  assert.equal(isMatchingCreditRepayment(existing, { amountCents: 25001, method: 'mpesa' }), false);
  assert.equal(isMatchingCreditRepayment(existing, { amountCents: 25000, method: 'cash' }), false);
});
