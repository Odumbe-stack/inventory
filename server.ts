import 'dotenv/config';

import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import { checkDatabaseConnection } from './src/db/index.ts';
import { authAndTenantsRouter } from './src/server/routes/authAndTenants.ts';
import { catalogueAndInventoryRouter } from './src/server/routes/catalogueAndInventory.ts';
import { posAndSalesRouter } from './src/server/routes/posAndSales.ts';
import { purchasingAndContactsRouter } from './src/server/routes/purchasingAndContacts.ts';
import { quotationsRouter } from './src/server/routes/quotations.ts';
import { reportsAndAuditRouter } from './src/server/routes/reportsAndAudit.ts';
import { mpesaRouter } from './src/server/routes/mpesa.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = 3000;

app.set('trust proxy', true);
app.use(express.json({ limit: '2mb' }));

// Security headers
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  next();
});

// Versioned REST API (/api/v1)
app.get('/api/v1/health', async (_req, res) => {
  try {
    await checkDatabaseConnection();
    return res.status(200).json({
      status: 'ok',
      service: 'hims-api',
      database: 'connected',
      timestamp: new Date().toISOString(),
    });
  } catch (error) {
    console.error('[Health] PostgreSQL connectivity check failed:', error);
    return res.status(503).json({
      status: 'error',
      service: 'hims-api',
      database: 'unavailable',
      timestamp: new Date().toISOString(),
    });
  }
});

app.use('/api/v1', authAndTenantsRouter);
app.use('/api/v1', catalogueAndInventoryRouter);
app.use('/api/v1', posAndSalesRouter);
app.use('/api/v1', quotationsRouter);
app.use('/api/v1', purchasingAndContactsRouter);
app.use('/api/v1', reportsAndAuditRouter);
app.use('/api/v1', mpesaRouter);

// API 404 fallback
app.use('/api', (_req, res) => {
  res.status(404).json({ error: 'API endpoint not found.' });
});

// Error handler (never leak stack traces or internal DB strings)
app.use((err: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  console.error('Unhandled server error:', err);
  res.status(500).json({ error: 'An unexpected server error occurred.' });
});

async function startServer() {
  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`HIMS server running on http://0.0.0.0:${PORT}`);
  });
}

startServer();
