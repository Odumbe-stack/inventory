import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { createServer } from 'node:http';

// Configure a syntactically valid Supabase client before importing the router.
// No token is supplied, so the request must be rejected before any database work.
process.env.DATABASE_URL ||= process.env.TEST_DATABASE_URL || 'postgresql://test:test@127.0.0.1:5432/inventory_test';
process.env.DATABASE_SSL = 'false';
process.env.SUPABASE_URL = 'https://supplier-payment-test.supabase.co';
process.env.SUPABASE_ANON_KEY = 'supplier-payment-test-anon-key';

test('POST /supplier-payments rejects unauthenticated HTTP requests before database access', async () => {
  const { purchasingAndContactsRouter } = await import('../routes/purchasingAndContacts.ts');
  const app = express();
  app.use(express.json());
  app.use(purchasingAndContactsRouter);

  const server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));

  try {
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    const response = await fetch(`http://127.0.0.1:${address.port}/supplier-payments`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        supplierId: '11111111-1111-4111-8111-111111111111',
        purchaseOrderId: '22222222-2222-4222-8222-222222222222',
        amount: '10.00',
        method: 'cash',
        idempotencyKey: '33333333-3333-4333-8333-333333333333',
      }),
    });

    assert.equal(response.status, 401);
    assert.deepEqual(await response.json(), {
      error: 'Missing or invalid authorization token.',
    });
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
  }
});
