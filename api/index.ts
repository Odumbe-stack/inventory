import express from 'express';
import dotenv from 'dotenv';
import { authAndTenantsRouter } from '../src/server/routes/authAndTenants.ts';
import { catalogueAndInventoryRouter } from '../src/server/routes/catalogueAndInventory.ts';
import { posAndSalesRouter } from '../src/server/routes/posAndSales.ts';
import { quotationsRouter } from '../src/server/routes/quotations.ts';
import { purchasingAndContactsRouter } from '../src/server/routes/purchasingAndContacts.ts';
import { reportsAndAuditRouter } from '../src/server/routes/reportsAndAudit.ts';

dotenv.config();

const app = express();

app.set('trust proxy', true);
app.use(express.json({ limit: '2mb' }));

app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  next();
});

app.get('/api/v1/health', (_req, res) => {
  res.json({ status: 'ok', service: 'hims-api', timestamp: new Date().toISOString() });
});

app.use('/api/v1', authAndTenantsRouter);
app.use('/api/v1', catalogueAndInventoryRouter);
app.use('/api/v1', posAndSalesRouter);
app.use('/api/v1', quotationsRouter);
app.use('/api/v1', purchasingAndContactsRouter);
app.use('/api/v1', reportsAndAuditRouter);

app.use('/api', (_req, res) => {
  res.status(404).json({ error: 'API endpoint not found.' });
});

app.use((err: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  console.error('Unhandled server error:', err);
  res.status(500).json({ error: 'An unexpected server error occurred.' });
});

export default app;
