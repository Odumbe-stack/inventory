import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { createServer, type Server } from 'node:http';
import { securityHeaders } from '../securityHeaders.ts';

const originalNodeEnv = process.env.NODE_ENV;
let server: Server;
let baseUrl: string;

before(async () => {
  const app = express();
  app.use(securityHeaders);
  app.get('/health', (_req, res) => res.json({ status: 'ok' }));
  server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  baseUrl = `http://127.0.0.1:${address.port}`;
});

after(async () => {
  if (server) await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  if (originalNodeEnv === undefined) delete process.env.NODE_ENV;
  else process.env.NODE_ENV = originalNodeEnv;
});

test('baseline security headers are present in every environment', async () => {
  process.env.NODE_ENV = 'test';
  const response = await fetch(baseUrl + '/health');
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(response.headers.get('referrer-policy'), 'strict-origin-when-cross-origin');
  assert.equal(response.headers.get('x-frame-options'), 'DENY');
  assert.equal(response.headers.get('permissions-policy'), 'geolocation=(), microphone=()');
  assert.equal(response.headers.get('strict-transport-security'), null);
});

test('HSTS is enabled only in production', async () => {
  process.env.NODE_ENV = 'production';
  const response = await fetch(baseUrl + '/health');
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('strict-transport-security'), 'max-age=31536000; includeSubDomains');
});
