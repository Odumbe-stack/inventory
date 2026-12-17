import assert from 'node:assert/strict';
import test from 'node:test';
import { isDarajaPendingResult } from './mpesaStatus.ts';

test('treats Daraja result code 4999 as pending', () => {
  assert.equal(isDarajaPendingResult(4999, 'The transaction is still under processing'), true);
  assert.equal(isDarajaPendingResult('4999', 'Still processing'), true);
});

test('treats Daraja processing gateway responses as pending', () => {
  assert.equal(isDarajaPendingResult(undefined, undefined, '500.001.1001', 'The request is being processed'), true);
  assert.equal(isDarajaPendingResult(undefined, 'The transaction is still under processing'), true);
});

test('does not classify terminal results as pending', () => {
  assert.equal(isDarajaPendingResult(0, 'The service request is processed successfully.'), false);
  assert.equal(isDarajaPendingResult(1032, 'Request cancelled by user'), false);
  assert.equal(isDarajaPendingResult(2001, 'The initiator information is invalid'), false);
});
