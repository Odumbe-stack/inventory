import { Router } from 'express';
import { createCipheriv, createDecipheriv, createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { db, createPool } from '../../db/index.ts';
import { auditLogs, branches, payments, products, productUnits, saleItems, sales } from '../../db/schema.ts';
import { isWholeMilli, multiplyQtyByFactor, toMilli } from '../decimal.ts';
import { executeSaleInTransaction } from '../services/saleExecution.ts';
import { validatePaybillChangeCoverage, validatePaybillPaymentLine } from '../services/mpesaAllocation.ts';
import { isDarajaPendingResult } from '../services/mpesaStatus.ts';
import { validateSuccessfulStkCallback } from '../services/mpesaCallbackValidation.ts';
import { AuthRequest, canAccessBranch, requireAuth, requireTenantContext, requirePermission } from '../middleware.ts';

export const mpesaRouter = Router();
const pool = createPool();

function normalizePhone(input: unknown): string | null {
  if (typeof input !== 'string') return null;
  const digits = input.replace(/\D/g, '');
  if (/^2547\d{8}$/.test(digits) || /^2541\d{8}$/.test(digits)) return digits;
  if (/^0[71]\d{8}$/.test(digits)) return '254' + digits.slice(1);
  if (/^[71]\d{8}$/.test(digits)) return '254' + digits;
  return null;
}

function darajaConfig() {
  const required = ['DARAJA_CONSUMER_KEY','DARAJA_CONSUMER_SECRET','DARAJA_PASSKEY'];
  const missing = required.filter((key) => !process.env[key]?.trim());
  if (missing.length) throw new Error('Missing Daraja configuration: ' + missing.join(', '));
  const environment = (process.env.DARAJA_ENVIRONMENT || 'sandbox').toLowerCase();
  if (environment !== 'sandbox') throw new Error('This initial integration is restricted to Daraja Sandbox.');
  const shortcode = process.env.DARAJA_SHORTCODE || '174379';
  const callbackUrl = process.env.DARAJA_CALLBACK_URL;
  if (!callbackUrl || !callbackUrl.startsWith('https://')) throw new Error('DARAJA_CALLBACK_URL must be a public HTTPS URL.');
  return {
    base: 'https://sandbox.safaricom.co.ke',
    shortcode,
    callbackUrl,
    key: process.env.DARAJA_CONSUMER_KEY!,
    secret: process.env.DARAJA_CONSUMER_SECRET!,
    passkey: process.env.DARAJA_PASSKEY!,
  };
}

class DarajaResponseError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly contentType: string,
    readonly operation: string,
  ) {
    super(message);
    this.name = 'DarajaResponseError';
  }
}

class MpesaConfigurationError extends Error {
  constructor(
    message: string,
    readonly status: number = 409,
  ) {
    super(message);
    this.name = 'MpesaConfigurationError';
  }
}

// Read each Safaricom response once and report safe transport diagnostics if
// an upstream gateway returns HTML or another non-JSON body.
async function readDarajaJson<T>(response: Response, operation: string): Promise<T> {
  const contentType = response.headers.get('content-type') || 'unknown';
  const body = await response.text();
  try {
    return JSON.parse(body) as T;
  } catch {
    throw new DarajaResponseError(
      `Daraja ${operation} returned a non-JSON response (HTTP ${response.status}, content-type ${contentType}).`,
      response.status,
      contentType,
      operation,
    );
  }
}

const darajaTokenCache = new Map<string, { token: string; expiresAt: number }>();
const darajaTokenRequests = new Map<string, Promise<string>>();

async function getDarajaAccessToken(base: string, key: string, secret: string, operation = 'OAuth') {
  // Reuse Safaricom's short-lived OAuth token instead of requesting a new one
  // for every STK status poll. Cache keys are one-way hashes; credentials are
  // never retained as map keys or logged.
  const cacheKey = createHash('sha256').update(base + '\\0' + key + '\\0' + secret).digest('hex');
  const cached = darajaTokenCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now() + 30_000) return cached.token;

  const inFlight = darajaTokenRequests.get(cacheKey);
  if (inFlight) return inFlight;

  const request = (async () => {
    const credentials = Buffer.from(key + ':' + secret).toString('base64');
    const response = await fetch(base + '/oauth/v1/generate?grant_type=client_credentials', {
      headers: { Authorization: 'Basic ' + credentials },
    });
    const data = await readDarajaJson<{ access_token?: string; expires_in?: string | number; errorMessage?: string }>(response, operation);
    if (!response.ok || !data.access_token) {
      throw new DarajaResponseError(
        data.errorMessage || `Daraja ${operation} request failed (HTTP ${response.status}).`,
        response.status,
        response.headers.get('content-type') || 'unknown',
        operation,
      );
    }
    const lifetimeSeconds = Number(data.expires_in) || 3600;
    darajaTokenCache.set(cacheKey, {
      token: data.access_token,
      expiresAt: Date.now() + Math.max(60, lifetimeSeconds - 60) * 1000,
    });
    return data.access_token;
  })();

  darajaTokenRequests.set(cacheKey, request);
  try {
    return await request;
  } finally {
    darajaTokenRequests.delete(cacheKey);
  }
}

async function getAccessToken(cfg: ReturnType<typeof darajaConfig>) {
  return getDarajaAccessToken(cfg.base, cfg.key, cfg.secret);
}

mpesaRouter.post('/mpesa/stk-push', requireAuth, requireTenantContext, requirePermission('pos:sell'), async (req: AuthRequest, res) => {
  try {
    const phone = normalizePhone(req.body?.phoneNumber);
    const amount = Number(req.body?.amount);
    const branchId = req.body?.branchId;
    const checkout = req.body?.checkout;
    if (checkout !== undefined) {
      if (!checkout || typeof checkout !== 'object' || !Array.isArray(checkout.items) || checkout.items.length === 0 || !Array.isArray(checkout.payments) || checkout.payments.length === 0) {
        return res.status(400).json({ error: 'A complete POS checkout (items and payment lines) is required.' });
      }
      if (checkout.branchId !== branchId) {
        return res.status(400).json({ error: 'Checkout branch does not match the selected payment branch.' });
      }
      const mpesaLines = checkout.payments.filter((payment: any) => payment?.method === 'mpesa');
      if (mpesaLines.length !== 1 || Math.round(Number(mpesaLines[0].amount) * 100) !== amount * 100) {
        return res.status(400).json({ error: 'The M-Pesa tender must appear exactly once and match the STK Push amount.' });
      }
      if (checkout.payments.some((payment: any) => !payment || !['cash','mpesa','card','bank_transfer','credit'].includes(payment.method) || !Number.isFinite(Number(payment.amount)) || Number(payment.amount) <= 0)) {
        return res.status(400).json({ error: 'Checkout contains an invalid payment line.' });
      }
      const productIds: string[] = Array.from(
        new Set<string>(
          checkout.items
            .map((item: any) => item?.productId)
            .filter((id: unknown): id is string => typeof id === 'string')
        )
      );
      if (productIds.length > 0) {
        const [prodRows, prodUnitRows] = await Promise.all([
          db
            .select({ id: products.id, name: products.name, allowDecimalQuantity: products.allowDecimalQuantity, isArchived: products.isArchived })
            .from(products)
            .where(and(eq(products.tenantId, req.tenant!.id), inArray(products.id, productIds))),
          db
            .select({ productId: productUnits.productId, unitId: productUnits.unitId, baseFactor: productUnits.baseFactor })
            .from(productUnits)
            .where(and(eq(productUnits.tenantId, req.tenant!.id), inArray(productUnits.productId, productIds))),
        ]);
        const prodMap = new Map(prodRows.map((p) => [p.id, p]));
        const unitMap = new Map(prodUnitRows.map((u) => [`${u.productId}:${u.unitId}`, u]));
        for (const item of checkout.items) {
          const qtyMilli = toMilli(item?.quantity);
          if (qtyMilli <= 0) {
            return res.status(422).json({ error: 'Invalid product quantity in checkout.' });
          }
          const prod = prodMap.get(item?.productId);
          if (!prod || prod.isArchived) {
            return res.status(422).json({ error: 'One or more products in checkout are unavailable.' });
          }
          if (!prod.allowDecimalQuantity && !isWholeMilli(qtyMilli)) {
            return res.status(422).json({ error: `"${prod.name}" does not allow decimal quantities. Enter a whole number.` });
          }
          const unitRow = unitMap.get(`${prod.id}:${item?.unitId}`);
          if (unitRow && !prod.allowDecimalQuantity) {
            const baseQtyMilli = multiplyQtyByFactor(qtyMilli, toMilli(unitRow.baseFactor));
            if (!isWholeMilli(baseQtyMilli)) {
              return res.status(422).json({ error: `"${prod.name}" does not allow decimal quantities. Enter a whole number.` });
            }
          }
        }
      }
    }
    if (!phone) return res.status(400).json({ error: 'Enter a valid Kenyan Safaricom number, e.g. 0712345678.' });
    if (!Number.isSafeInteger(amount) || amount < 1) return res.status(400).json({ error: 'STK Push amount must be a whole KSh amount of at least 1.' });
    if (typeof branchId !== 'string') return res.status(400).json({ error: 'A branch is required.' });

    const cfg = await tenantDarajaConfig(req.tenant!.id);

    const branch = await pool.query('SELECT id FROM branches WHERE id = $1 AND tenant_id = $2 AND is_active = true', [branchId, req.tenant!.id]);
    if (!branch.rowCount) return res.status(404).json({ error: 'Branch not found.' });
    if (!canAccessBranch(req, branchId)) {
      return res.status(403).json({ error: 'You are not assigned to this branch.' });
    }

    const accountReference = 'HIMS-' + Date.now().toString(36).toUpperCase();
    const callbackToken = randomBytes(32).toString('hex');
    const callbackTokenHash = createHash('sha256').update(callbackToken).digest('hex');
    const callbackUrl = cfg.callbackUrl + (cfg.callbackUrl.includes('?') ? '&' : '?') + 'token=' + encodeURIComponent(callbackToken);
    const dateParts = new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Nairobi', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).formatToParts(new Date());
    const part = (type: string) => dateParts.find((entry) => entry.type === type)?.value || '';
    const timestamp = part('year') + part('month') + part('day') + part('hour') + part('minute') + part('second');
    const password = Buffer.from(cfg.shortcode + cfg.passkey + timestamp).toString('base64');
    const token = await getAccessToken(cfg);
    // Persist the intent before sending the request so a very fast Safaricom callback
    // can already be authenticated and recorded.
    const intentInsert = await pool.query(
      `INSERT INTO mpesa_payment_intents
        (tenant_id, branch_id, created_by, phone_number, amount, account_reference, checkout_payload, callback_token_hash, status)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'pending')
       RETURNING id`,
      [req.tenant!.id, branchId, req.dbUser!.id, phone, amount, accountReference, checkout ? JSON.stringify(checkout) : null, callbackTokenHash]
    );
    const intentId = intentInsert.rows[0].id;
    const response = await fetch(cfg.base + '/mpesa/stkpush/v1/processrequest', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        BusinessShortCode: cfg.shortcode,
        Password: password,
        Timestamp: timestamp,
        TransactionType: cfg.transactionType,
        Amount: amount,
        PartyA: phone,
        PartyB: cfg.shortcode,
        PhoneNumber: phone,
        CallBackURL: callbackUrl,
        AccountReference: accountReference,
        TransactionDesc: 'HIMS POS payment',
      }),
    });
    const result = await readDarajaJson<{ ResponseCode?: string; ResponseDescription?: string; CustomerMessage?: string; CheckoutRequestID?: string; MerchantRequestID?: string }>(response, 'STK Push');
    if (!response.ok || result.ResponseCode !== '0' || !result.CheckoutRequestID) {
      await pool.query(
        `UPDATE mpesa_payment_intents SET status = 'failed', result_description = $2, updated_at = now() WHERE id = $1`,
        [intentId, result.ResponseDescription || 'Daraja did not accept the STK Push request.']
      );
      return res.status(502).json({ error: result.ResponseDescription || 'Daraja did not accept the STK Push request.' });
    }
    await pool.query(
      `UPDATE mpesa_payment_intents
       SET checkout_request_id = COALESCE(checkout_request_id, $2),
           merchant_request_id = $3, updated_at = now()
       WHERE id = $1 AND (checkout_request_id IS NULL OR checkout_request_id = $2)`,
      [intentId, result.CheckoutRequestID, result.MerchantRequestID || null]
    );
    return res.status(202).json({ status: 'pending', checkoutRequestId: result.CheckoutRequestID, accountReference, customerMessage: result.CustomerMessage || 'Check your phone and enter your M-Pesa PIN.' });
  } catch (error) {
    if (error instanceof MpesaConfigurationError) {
      return res.status(error.status).json({ error: error.message, code: 'MPESA_NOT_CONFIGURED' });
    }
    console.error('[M-Pesa] STK Push initiation failed:', error);
    if (error instanceof DarajaResponseError) return res.status(502).json({ error: error.message });
    return res.status(500).json({ error: (error as Error).message || 'Unable to initiate M-Pesa payment.' });
  }
});

// Safaricom callback: authenticate, validate the payment metadata against the
// original intent, then record it for guarded reconciliation.
mpesaRouter.post('/mpesa/callback', async (req, res) => {
  try {
    const callback = req.body?.Body?.stkCallback;
    const checkoutId = callback?.CheckoutRequestID;
    const suppliedToken = typeof req.query.token === 'string' ? req.query.token : '';
    if (!callback || typeof checkoutId !== 'string' || !checkoutId.trim() ||
        !/^[a-f0-9]{64}$/i.test(suppliedToken) ||
        !((typeof callback.ResultCode === 'number' && Number.isInteger(callback.ResultCode)) ||
          (typeof callback.ResultCode === 'string' && /^\d+$/.test(callback.ResultCode))) ||
        typeof callback.ResultDesc !== 'string') {
      return res.status(400).json({ ResultCode: 1, ResultDesc: 'Invalid Safaricom callback payload.' });
    }

    const suppliedHash = createHash('sha256').update(suppliedToken).digest();
    const tokenResult = await pool.query(
      'SELECT id, checkout_request_id, merchant_request_id, amount, phone_number, callback_token_hash FROM mpesa_payment_intents WHERE callback_token_hash = $1 LIMIT 1',
      [suppliedHash.toString('hex')]
    );
    const callbackIntent = tokenResult.rows[0];
    const expectedHash = callbackIntent?.callback_token_hash;
    const expectedBuffer = typeof expectedHash === 'string' ? Buffer.from(expectedHash, 'hex') : Buffer.alloc(0);
    if (!callbackIntent || (callbackIntent.checkout_request_id && callbackIntent.checkout_request_id !== checkoutId) ||
        expectedBuffer.length !== suppliedHash.length || !timingSafeEqual(expectedBuffer, suppliedHash)) {
      return res.status(403).json({ ResultCode: 1, ResultDesc: 'Callback authentication failed.' });
    }

    if (callbackIntent.merchant_request_id &&
        callback.MerchantRequestID !== callbackIntent.merchant_request_id) {
      return res.status(403).json({ ResultCode: 1, ResultDesc: 'Callback merchant request does not match the payment request.' });
    }

    const resultCode = Number(callback.ResultCode);
    const items = Array.isArray(callback.CallbackMetadata?.Item) ? callback.CallbackMetadata.Item : [];
    const getItem = (name: string) => items.find((item: { Name?: string }) => item?.Name === name)?.Value;
    if (resultCode === 0) {
      const validationError = validateSuccessfulStkCallback(callback, {
        amount: callbackIntent.amount,
        phoneNumber: callbackIntent.phone_number,
      });
      if (validationError) {
        return res.status(400).json({ ResultCode: 1, ResultDesc: validationError });
      }
    }

    const receipt = getItem('MpesaReceiptNumber');
    const transactionDate = getItem('TransactionDate');
    const updated = await pool.query(
      `UPDATE mpesa_payment_intents
       SET checkout_request_id = COALESCE(checkout_request_id, $1),
           result_code = $2, result_description = $3,
           mpesa_receipt_number = CASE WHEN $2 = 4999 THEN NULL ELSE $4 END,
           transaction_date = CASE WHEN $2 = 4999 THEN NULL ELSE $5 END,
           callback_payload = CASE WHEN $2 = 4999 THEN NULL ELSE $6::jsonb END,
           status = CASE
             WHEN $2 = 4999 THEN 'pending'
             WHEN $2 = 0 AND status = 'succeeded' THEN 'succeeded'
             WHEN $2 = 0 THEN 'callback_received'
             ELSE 'failed'
           END,
           updated_at = now()
       WHERE id = $7
         AND (checkout_request_id IS NULL OR checkout_request_id = $1)
         AND callback_payload IS NULL
         AND (
           status IN ('pending','callback_received','succeeded')
           OR (status = 'failed' AND result_code = 4999)
         )
       RETURNING id`,
      [checkoutId, resultCode, callback.ResultDesc, receipt ? String(receipt) : null, transactionDate ? String(transactionDate) : null, req.body, callbackIntent.id]
    );
    // A duplicate delivery is acknowledged without changing the first accepted callback.
    if (!updated.rowCount) {
      const existing = await pool.query(
        'SELECT id FROM mpesa_payment_intents WHERE id = $1 AND checkout_request_id = $2 AND callback_payload IS NOT NULL LIMIT 1',
        [callbackIntent.id, checkoutId]
      );
      if (!existing.rowCount) {
        return res.status(409).json({ ResultCode: 1, ResultDesc: 'Payment intent is no longer eligible for callback reconciliation.' });
      }
    }
    return res.status(200).json({ ResultCode: 0, ResultDesc: 'Acknowledged' });
  } catch (error) {
    console.error('[M-Pesa] Callback persistence failed:', error);
    return res.status(500).json({ ResultCode: 1, ResultDesc: 'Callback persistence failed.' });
  }
});


// Read the payment intent for the authenticated tenant only. The POS can poll
// this endpoint without exposing another business's CheckoutRequestID.
mpesaRouter.get('/mpesa/intents/:checkoutRequestId', requireAuth, requireTenantContext, requirePermission('pos:sell'), async (req: AuthRequest, res) => {
  try {
    const checkoutRequestId = req.params.checkoutRequestId;
    const result = await pool.query(
      `SELECT checkout_request_id, branch_id, amount, phone_number, account_reference,
              status, result_code, result_description, mpesa_receipt_number,
              transaction_date, (callback_payload IS NOT NULL) AS has_callback,
              created_at, updated_at
       FROM mpesa_payment_intents
       WHERE checkout_request_id = $1 AND tenant_id = $2
       LIMIT 1`,
      [checkoutRequestId, req.tenant!.id]
    );
    if (!result.rowCount || !canAccessBranch(req, result.rows[0].branch_id)) {
      return res.status(404).json({ error: 'M-Pesa payment request not found.' });
    }
    return res.json({ data: result.rows[0] });
  } catch (error) {
    console.error('[M-Pesa] Payment intent lookup failed:', error);
    return res.status(500).json({ error: 'Unable to read M-Pesa payment status.' });
  }
});

// Query Safaricom when a callback is delayed or missing. A successful query
// updates only the payment intent; sale posting remains a separate, guarded step.
mpesaRouter.post('/mpesa/stk-query', requireAuth, requireTenantContext, requirePermission('pos:sell'), async (req: AuthRequest, res) => {
  try {
    const checkoutRequestId = req.body?.checkoutRequestId;
    if (typeof checkoutRequestId !== 'string' || !checkoutRequestId.trim()) {
      return res.status(400).json({ error: 'checkoutRequestId is required.' });
    }
    const intentResult = await pool.query(
      `SELECT checkout_request_id, merchant_request_id, branch_id, status, result_code, result_description,
              mpesa_receipt_number, transaction_date,
              (callback_payload IS NOT NULL) AS has_callback
       FROM mpesa_payment_intents
       WHERE checkout_request_id = $1 AND tenant_id = $2
       LIMIT 1`,
      [checkoutRequestId, req.tenant!.id]
    );
    if (!intentResult.rowCount || !canAccessBranch(req, intentResult.rows[0].branch_id)) {
      return res.status(404).json({ error: 'M-Pesa payment request not found.' });
    }
    const intentRow = intentResult.rows[0];

    // If the payment intent is already finalized (succeeded with callback, or failed/expired),
    // return the persisted state and M-Pesa receipt code right away.
    if (
      (intentRow.status === 'succeeded' && intentRow.has_callback) ||
      (intentRow.status === 'failed' && !isDarajaPendingResult(intentRow.result_code, intentRow.result_description)) ||
      intentRow.status === 'expired'
    ) {
      return res.json({
        data: {
          checkoutRequestId,
          resultCode: intentRow.result_code,
          resultDescription: intentRow.result_description || '',
          status: intentRow.status,
          mpesaReceiptNumber: intentRow.mpesa_receipt_number || null,
          transactionDate: intentRow.transaction_date || null,
          hasCallback: Boolean(intentRow.has_callback),
        },
      });
    }

    const cfg = await tenantDarajaConfig(req.tenant!.id);
    const dateParts = new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Nairobi', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).formatToParts(new Date());
    const part = (type: string) => dateParts.find((entry) => entry.type === type)?.value || '';
    const timestamp = part('year') + part('month') + part('day') + part('hour') + part('minute') + part('second');
    const password = Buffer.from(cfg.shortcode + cfg.passkey + timestamp).toString('base64');
    const token = await getAccessToken(cfg);
    const response = await fetch(cfg.base + '/mpesa/stkpushquery/v1/query', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        BusinessShortCode: cfg.shortcode,
        Password: password,
        Timestamp: timestamp,
        CheckoutRequestID: checkoutRequestId,
      }),
    });
    const query = await readDarajaJson<{
      ResponseCode?: string;
      ResponseDescription?: string;
      ResultCode?: string | number;
      ResultDesc?: string;
      MerchantRequestID?: string;
      CheckoutRequestID?: string;
      errorCode?: string;
      errorMessage?: string;
    }>(response, 'STK Query');

    // A query response must refer to the checkout requested by this authenticated
    // tenant. Never reconcile an intent using a response for another checkout.
    if (query.CheckoutRequestID && query.CheckoutRequestID !== checkoutRequestId) {
      return res.status(502).json({ error: 'Daraja STK Query response did not match the requested payment.' });
    }
    const hasConclusiveQueryResult = response.ok && query.ResponseCode === '0' && query.ResultCode !== undefined;
    // A definitive response must identify the exact checkout being reconciled.
    // Processing/error responses may omit these fields and remain non-terminal.
    if (hasConclusiveQueryResult && query.CheckoutRequestID !== checkoutRequestId) {
      return res.status(502).json({ error: 'Daraja STK Query response omitted the requested checkout identifier.' });
    }
    if (hasConclusiveQueryResult && intentRow.merchant_request_id &&
        query.MerchantRequestID !== intentRow.merchant_request_id) {
      return res.status(502).json({ error: 'Daraja STK Query response did not match the merchant request.' });
    }

    // Daraja can return 4999 (or 500.001.1001) while the customer/payment
    // is still processing. These are non-terminal states: never persist them
    // as failed, and never let them authorize sale completion.
    if (isDarajaPendingResult(query.ResultCode, query.ResultDesc, query.errorCode, query.errorMessage)) {
      // Recover only rows previously misclassified as failed by the old 4999 bug.
      // This is a payment-intent status correction, not a sale or stock mutation.
      if (intentRow.status === 'failed' && isDarajaPendingResult(intentRow.result_code, intentRow.result_description)) {
        await pool.query(
          `UPDATE mpesa_payment_intents
           SET status = 'pending', updated_at = now()
           WHERE checkout_request_id = $1 AND tenant_id = $2
             AND status = 'failed' AND result_code = 4999`,
          [checkoutRequestId, req.tenant!.id]
        );
      }
      return res.json({
        data: {
          checkoutRequestId,
          resultCode: intentRow.has_callback ? intentRow.result_code ?? null : query.ResultCode ?? intentRow.result_code ?? null,
          resultDescription: intentRow.has_callback
            ? intentRow.result_description || 'Safaricom callback received; awaiting final confirmation.'
            : query.ResultDesc || query.errorMessage || 'M-Pesa payment is still processing.',
          status: intentRow.status === 'callback_received' ? 'callback_received' : 'pending',
          mpesaReceiptNumber: intentRow.mpesa_receipt_number || null,
          transactionDate: intentRow.transaction_date || null,
          hasCallback: Boolean(intentRow.has_callback),
          note: 'Payment is not confirmed yet. No sale or stock deduction has been made.',
        },
      });
    }

    if (!response.ok || query.ResponseCode !== '0' || query.ResultCode === undefined) {
      return res.status(502).json({ error: query.ResponseDescription || query.errorMessage || 'Daraja could not confirm the payment status.', data: query });
    }

    const resultCode = Number(query.ResultCode);
    let latestRow = intentRow;
    if (Number.isFinite(resultCode)) {
      const updated = await pool.query(
        `UPDATE mpesa_payment_intents
         SET result_code = CASE WHEN status = 'callback_received' THEN result_code ELSE $2 END,
             result_description = CASE WHEN status = 'callback_received' THEN result_description ELSE $3 END,
             status = CASE
               WHEN status = 'callback_received' AND $2 = 0 THEN 'succeeded'
               WHEN status = 'callback_received' THEN 'callback_received'
               WHEN $2 = 0 THEN 'succeeded'
               WHEN $2 = 4999 THEN 'pending'
               ELSE 'failed'
             END,
             updated_at = now()
         WHERE checkout_request_id = $1 AND tenant_id = $4
           AND (
             status IN ('pending','callback_received')
             OR (status = 'failed' AND result_code = 4999)
           )
         RETURNING status, result_code, result_description, mpesa_receipt_number,
                   transaction_date, (callback_payload IS NOT NULL) AS has_callback`,
        [checkoutRequestId, resultCode, String(query.ResultDesc || ''), req.tenant!.id]
      );
      if (updated.rowCount) {
        latestRow = updated.rows[0];
      } else {
        const refreshed = await pool.query(
          `SELECT status, result_code, result_description, mpesa_receipt_number,
                  transaction_date, (callback_payload IS NOT NULL) AS has_callback
           FROM mpesa_payment_intents
           WHERE checkout_request_id = $1 AND tenant_id = $2
           LIMIT 1`,
          [checkoutRequestId, req.tenant!.id]
        );
        if (refreshed.rowCount) latestRow = refreshed.rows[0];
      }
    }
    return res.json({
      data: {
        checkoutRequestId,
        resultCode: latestRow.result_code ?? resultCode,
        resultDescription: latestRow.result_description || query.ResultDesc || query.ResponseDescription || '',
        status: latestRow.status || (resultCode === 0 ? 'succeeded' : 'failed'),
        mpesaReceiptNumber: latestRow.mpesa_receipt_number || null,
        transactionDate: latestRow.transaction_date || null,
        hasCallback: Boolean(latestRow.has_callback),
        note: 'This confirms the payment intent only. It does not create a sale or deduct stock.',
      },
    });
  } catch (error) {
    if (error instanceof MpesaConfigurationError) {
      return res.status(error.status).json({ error: error.message, code: 'MPESA_NOT_CONFIGURED' });
    }
    console.error('[M-Pesa] STK query failed:', error);
    if (error instanceof DarajaResponseError) return res.status(502).json({ error: error.message });
    return res.status(500).json({ error: 'Unable to query M-Pesa payment status.' });
  }
});


// Finalize only after an authenticated Daraja STK Query has confirmed success
// AND the callback metadata matches the stored phone and amount.
mpesaRouter.post('/mpesa/complete-sale', requireAuth, requireTenantContext, requirePermission('pos:sell'), async (req: AuthRequest, res) => {
  try {
    const checkoutRequestId = req.body?.checkoutRequestId;
    if (typeof checkoutRequestId !== 'string' || !checkoutRequestId.trim()) {
      return res.status(400).json({ error: 'checkoutRequestId is required.' });
    }

    const intentResult = await pool.query(
      `SELECT id, tenant_id, branch_id, created_by, phone_number, amount,
              status, result_code, mpesa_receipt_number, callback_payload,
              checkout_payload, sale_id
       FROM mpesa_payment_intents
       WHERE checkout_request_id = $1 AND tenant_id = $2
       LIMIT 1`,
      [checkoutRequestId, req.tenant!.id]
    );
    if (!intentResult.rowCount || !canAccessBranch(req, intentResult.rows[0].branch_id)) {
      return res.status(404).json({ error: 'M-Pesa payment request not found.' });
    }
    const intent = intentResult.rows[0];

    if (intent.sale_id) {
      const [existingSale] = await db.select().from(sales)
        .where(and(eq(sales.id, intent.sale_id), eq(sales.tenantId, req.tenant!.id)));
      if (!existingSale) return res.status(409).json({ error: 'Payment is linked to a sale that could not be loaded.' });
      const [items, paymentRows] = await Promise.all([
        db.select().from(saleItems).where(eq(saleItems.saleId, existingSale.id)),
        db.select().from(payments).where(eq(payments.saleId, existingSale.id)),
      ]);
      return res.json({ data: { ...existingSale, items, payments: paymentRows }, alreadyCompleted: true });
    }

    if (intent.status !== 'succeeded' || Number(intent.result_code) !== 0) {
      return res.status(409).json({ error: 'Payment is not yet confirmed by Daraja. Run STK Query and retry after confirmation.' });
    }

    const callback = intent.callback_payload?.Body?.stkCallback;
    const metadata = callback?.CallbackMetadata?.Item;
    if (!callback || Number(callback.ResultCode) !== 0 || !Array.isArray(metadata)) {
      return res.status(409).json({ error: 'A successful Safaricom callback is still required before completing this sale.' });
    }
    const value = (name: string) => metadata.find((item: { Name?: string }) => item.Name === name)?.Value;
    const paidAmount = Number(value('Amount'));
    const paidPhone = normalizePhone(String(value('PhoneNumber') ?? ''));
    const receipt = String(value('MpesaReceiptNumber') ?? '').trim();
    if (!Number.isFinite(paidAmount) || Math.round(paidAmount * 100) !== Math.round(Number(intent.amount) * 100) ||
        paidPhone !== normalizePhone(intent.phone_number) || !receipt) {
      return res.status(409).json({ error: 'Safaricom callback amount, phone number, or receipt does not match this payment request.' });
    }

    const checkout = intent.checkout_payload;
    if (!checkout || !Array.isArray(checkout.items) || checkout.items.length === 0 ||
        !Array.isArray(checkout.payments) || checkout.payments.length === 0) {
      return res.status(409).json({ error: 'This payment request has no valid saved POS checkout. No sale was created.' });
    }
    const mpesaLines = checkout.payments.filter((p: any) => p?.method === 'mpesa');
    if (mpesaLines.length !== 1 || Math.round(Number(mpesaLines[0].amount) * 100) !== Math.round(Number(intent.amount) * 100)) {
      return res.status(409).json({ error: 'Saved checkout payment details do not match the confirmed M-Pesa amount.' });
    }
    const hasDiscount = Number(checkout.invoiceDiscount || 0) > 0 ||
      checkout.items.some((item: any) => Number(item?.discount || 0) > 0);
    if (hasDiscount && !req.permissions!.includes('pos:discount')) {
      return res.status(403).json({ error: 'Your role does not have permission to apply discounts.' });
    }
    if (checkout.payments.some((payment: any) => payment.method === 'credit') &&
        !req.permissions!.includes('customers:credit')) {
      return res.status(403).json({ error: 'Your role does not have permission to authorize credit sales.' });
    }

    const [branch] = await db.select().from(branches)
      .where(and(eq(branches.id, intent.branch_id), eq(branches.tenantId, req.tenant!.id)));
    if (!branch) return res.status(404).json({ error: 'Payment branch no longer exists.' });

    const completed = await db.transaction(async (tx) => {
      const lockedResult = await tx.execute(sql`SELECT id, status, sale_id, result_code, callback_payload, checkout_payload, amount, phone_number, branch_id, checkout_request_id
        FROM mpesa_payment_intents
        WHERE checkout_request_id = ${checkoutRequestId} AND tenant_id = ${req.tenant!.id}
        FOR UPDATE`);
      const locked = (lockedResult as unknown as { rows: Array<Record<string, any>> }).rows?.[0];
      if (!locked) throw new Error('PAYMENT_INTENT_NOT_FOUND');
      if (locked.sale_id) {
        const [sale] = await tx.select().from(sales)
          .where(and(eq(sales.id, locked.sale_id), eq(sales.tenantId, req.tenant!.id)));
        if (!sale) return { sale: null, alreadyCompleted: true };
        const [items, paymentRows] = await Promise.all([
          tx.select().from(saleItems).where(eq(saleItems.saleId, sale.id)),
          tx.select().from(payments).where(eq(payments.saleId, sale.id)),
        ]);
        return { sale: { ...sale, items, payments: paymentRows }, alreadyCompleted: true };
      }
      if (locked.status !== 'succeeded' || Number(locked.result_code) !== 0) throw new Error('PAYMENT_NOT_CONFIRMED');
      if (locked.checkout_request_id !== checkoutRequestId) throw new Error('PAYMENT_CALLBACK_MISMATCH');

      // Use the checkout snapshot protected by the same row lock as the payment
      // evidence. The earlier read is only for preflight checks and must not drive
      // sale creation if the saved checkout changed before this transaction.
      const lockedCheckout = locked.checkout_payload;
      if (!lockedCheckout || !Array.isArray(lockedCheckout.items) || lockedCheckout.items.length === 0 ||
          !Array.isArray(lockedCheckout.payments) || lockedCheckout.payments.length === 0 ||
          lockedCheckout.branchId !== locked.branch_id) {
        throw new Error('PAYMENT_CHECKOUT_MISMATCH');
      }
      const lockedMpesaLines = lockedCheckout.payments.filter((payment: any) => payment?.method === 'mpesa');
      if (lockedMpesaLines.length !== 1 ||
          Math.round(Number(lockedMpesaLines[0].amount) * 100) !== Math.round(Number(locked.amount) * 100)) {
        throw new Error('PAYMENT_CHECKOUT_MISMATCH');
      }
      const lockedHasDiscount = Number(lockedCheckout.invoiceDiscount || 0) > 0 ||
        lockedCheckout.items.some((item: any) => Number(item?.discount || 0) > 0);
      if (lockedHasDiscount && !req.permissions!.includes('pos:discount')) {
        throw new Error('PAYMENT_DISCOUNT_PERMISSION');
      }
      if (lockedCheckout.payments.some((payment: any) => payment.method === 'credit') &&
          !req.permissions!.includes('customers:credit')) {
        throw new Error('PAYMENT_CREDIT_PERMISSION');
      }
      const [lockedBranch] = await tx.select().from(branches)
        .where(and(eq(branches.id, locked.branch_id), eq(branches.tenantId, req.tenant!.id)));
      if (!lockedBranch) throw new Error('PAYMENT_BRANCH_NOT_FOUND');

      // Revalidate the evidence from the locked row, not the earlier unlocked read.
      const lockedCallback = locked.callback_payload?.Body?.stkCallback;
      const callbackError = validateSuccessfulStkCallback(lockedCallback, {
        amount: locked.amount,
        phoneNumber: locked.phone_number,
      });
      if (callbackError) throw new Error('PAYMENT_CALLBACK_MISMATCH');
      const lockedMetadata = lockedCallback.CallbackMetadata.Item as Array<{ Name?: string; Value?: unknown }>;
      const lockedReceiptValue = lockedMetadata.find((item) => item?.Name === 'MpesaReceiptNumber')?.Value;
      const lockedReceipt = typeof lockedReceiptValue === 'string' ? lockedReceiptValue.trim() : '';
      if (!lockedReceipt || lockedReceipt !== receipt) throw new Error('PAYMENT_CALLBACK_MISMATCH');

      const sale = await executeSaleInTransaction(tx, {
        tenant: req.tenant!,
        branch: lockedBranch,
        actorUser: req.dbUser!,
        permissions: req.permissions!,
        correlationId: req.correlationId,
        customerId: lockedCheckout.customerId || null,
        items: lockedCheckout.items,
        payments: lockedCheckout.payments.map((p: any) => p.method === 'mpesa'
          ? { ...p, providerReference: lockedReceipt }
          : p),
        invoiceDiscount: lockedCheckout.invoiceDiscount || '0.00',
        notes: req.body?.notes !== undefined ? (typeof req.body.notes === 'string' ? req.body.notes.trim() || null : null) : lockedCheckout.notes || null,
        idempotencyKey: 'mpesa:' + checkoutRequestId,
      });

      await tx.execute(sql`UPDATE mpesa_payment_intents
        SET sale_id = ${sale.id}, status = 'succeeded', mpesa_receipt_number = ${receipt}, updated_at = now()
        WHERE id = ${locked.id} AND sale_id IS NULL`);
      return { sale, alreadyCompleted: false };
    });

    if (!completed.sale) return res.status(500).json({ error: 'Sale finalization did not return a sale record.' });
    return res.status(completed.alreadyCompleted ? 200 : 201).json({ data: completed.sale, alreadyCompleted: completed.alreadyCompleted });
  } catch (error) {
    const message = (error as Error)?.message || '';
    if (message === 'PAYMENT_NOT_CONFIRMED') return res.status(409).json({ error: 'Payment confirmation changed. No sale was created.' });
    if (message === 'PAYMENT_CALLBACK_MISMATCH') return res.status(409).json({ error: 'Safaricom callback evidence changed or no longer matches this payment. No sale was created.' });
    if (message === 'PAYMENT_CHECKOUT_MISMATCH') return res.status(409).json({ error: 'The saved checkout no longer matches this payment request. No sale was created.' });
    if (message === 'PAYMENT_DISCOUNT_PERMISSION') return res.status(403).json({ error: 'Your role does not have permission to apply discounts.' });
    if (message === 'PAYMENT_CREDIT_PERMISSION') return res.status(403).json({ error: 'Your role does not have permission to authorize credit sales.' });
    if (message === 'PAYMENT_BRANCH_NOT_FOUND') return res.status(404).json({ error: 'Payment branch no longer exists.' });
    const pgError = error as { code?: string; constraint?: string; cause?: { code?: string; constraint?: string } };
    if ((pgError.code === '23505' && pgError.constraint === 'payments_mpesa_provider_reference_unique_idx') ||
        (pgError.cause?.code === '23505' && pgError.cause?.constraint === 'payments_mpesa_provider_reference_unique_idx')) {
      return res.status(409).json({ error: 'This Safaricom receipt has already been applied to another payment. No second sale was created.' });
    }
    if (message === 'PAYMENT_INTENT_NOT_FOUND') return res.status(404).json({ error: 'M-Pesa payment request not found.' });
    if (message.startsWith('DECIMAL_QTY_DISALLOWED:')) {
      return res.status(422).json({ error: `"${message.slice('DECIMAL_QTY_DISALLOWED:'.length)}" does not allow decimal quantities. Enter a whole number.` });
    }
    console.error('[M-Pesa] Sale finalization failed:', error);
    return res.status(500).json({ error: 'Unable to finalize the M-Pesa sale.' });
  }
});


// Tenant-specific Paybill C2B configuration. Daraja credentials are encrypted
// at rest with a platform-managed 32-byte key; plaintext is never returned.
function mpesaEncryptionKey(): Buffer {
  const encoded = process.env.MPESA_CREDENTIAL_ENCRYPTION_KEY || '';
  const key = Buffer.from(encoded, 'base64');
  if (key.length !== 32) {
    throw new MpesaConfigurationError(
      'MPESA_CREDENTIAL_ENCRYPTION_KEY must be configured on the server as a base64-encoded 32-byte key.',
      503
    );
  }
  return key;
}

function encryptMpesaSecret(value: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', mpesaEncryptionKey(), iv);
  const encrypted = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
  return [iv.toString('base64'), cipher.getAuthTag().toString('base64'), encrypted.toString('base64')].join('.');
}

function decryptMpesaSecret(value: string): string {
  const [ivPart, tagPart, encryptedPart] = value.split('.');
  if (!ivPart || !tagPart || !encryptedPart) throw new Error('Stored Daraja credential has an invalid format.');
  const decipher = createDecipheriv('aes-256-gcm', mpesaEncryptionKey(), Buffer.from(ivPart, 'base64'));
  decipher.setAuthTag(Buffer.from(tagPart, 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(encryptedPart, 'base64')), decipher.final()]).toString('utf8');
}

function tenantDarajaBase(environment: string): string {
  if (environment === 'production') return 'https://api.safaricom.co.ke';
  if (environment === 'sandbox') return 'https://sandbox.safaricom.co.ke';
  throw new Error('Unsupported Daraja environment.');
}

async function tenantDarajaToken(config: { consumer_key_encrypted: string; consumer_secret_encrypted: string; environment: string }) {
  const key = decryptMpesaSecret(config.consumer_key_encrypted);
  const secret = decryptMpesaSecret(config.consumer_secret_encrypted);
  return getDarajaAccessToken(tenantDarajaBase(config.environment), key, secret, 'tenant OAuth');
}

// Read recent STK payment attempts for the authenticated tenant. This is
// intentionally read-only and never exposes checkout payloads, callback payloads,
// callback-token hashes, or Daraja credentials.
mpesaRouter.get('/mpesa/payment-intents', requireAuth, requireTenantContext, requirePermission('admin:settings'), async (req: AuthRequest, res) => {
  try {
    const requestedLimit = Number(req.query.limit || 100);
    const limit = Number.isFinite(requestedLimit) ? Math.min(200, Math.max(1, Math.floor(requestedLimit))) : 100;
    const result = await pool.query(
      `SELECT i.id, i.branch_id, b.name AS branch_name, i.phone_number, i.amount,
              i.account_reference, i.checkout_request_id, i.merchant_request_id,
              i.status, i.result_code, i.result_description, i.mpesa_receipt_number,
              i.transaction_date, (i.callback_payload IS NOT NULL) AS has_callback,
              i.sale_id, i.created_at, i.updated_at
       FROM mpesa_payment_intents i
       LEFT JOIN branches b ON b.id = i.branch_id AND b.tenant_id = i.tenant_id
       WHERE i.tenant_id = $1
       ORDER BY i.created_at DESC
       LIMIT $2`,
      [req.tenant!.id, limit]
    );
    const visibleRows = result.rows.filter((row: { branch_id: string }) => canAccessBranch(req, row.branch_id));
    return res.json({ data: visibleRows });
  } catch (error) {
    console.error('[M-Pesa] Payment history lookup failed:', error);
    return res.status(500).json({ error: 'Unable to load M-Pesa payment history.' });
  }
});

// Business owner/authorized settings administrator saves their own Paybill.
// The app remains inactive until Safaricom callback registration succeeds.
mpesaRouter.put('/mpesa/business-config', requireAuth, requireTenantContext, requirePermission('admin:settings'), async (req: AuthRequest, res) => {
  try {
    const shortcode = String(req.body?.businessShortcode || '').trim();
    const environment = req.body?.environment === 'sandbox' ? 'sandbox' : 'production';
    const accountType = req.body?.accountType === 'till' ? 'till' : 'paybill';
    const consumerKey = String(req.body?.consumerKey || '').trim();
    const consumerSecret = String(req.body?.consumerSecret || '').trim();
    const passkey = String(req.body?.passkey || '').trim();
    if (!/^\d{5,7}$/.test(shortcode)) return res.status(400).json({ error: 'Enter a valid 5–7 digit business shortcode.' });
    if (!consumerKey || !consumerSecret) return res.status(400).json({ error: 'Daraja consumer key and consumer secret are required.' });
    if (environment === 'production' && !passkey) return res.status(400).json({ error: 'Production STK Push requires the business passkey.' });
    const encryptedKey = encryptMpesaSecret(consumerKey);
    const encryptedSecret = encryptMpesaSecret(consumerSecret);
    const encryptedPasskey = passkey ? encryptMpesaSecret(passkey) : null;
    const saved = await pool.query(
      `INSERT INTO mpesa_tenant_configs
        (tenant_id, business_shortcode, account_type, environment, consumer_key_encrypted,
         consumer_secret_encrypted, passkey_encrypted, c2b_registration_status, is_active)
       VALUES ($1,$2,$3,$4,$5,$6,$7,'not_registered',false)
       ON CONFLICT (tenant_id) DO UPDATE SET
         business_shortcode = EXCLUDED.business_shortcode,
         account_type = EXCLUDED.account_type,
         environment = EXCLUDED.environment,
         consumer_key_encrypted = EXCLUDED.consumer_key_encrypted,
         consumer_secret_encrypted = EXCLUDED.consumer_secret_encrypted,
         passkey_encrypted = COALESCE(EXCLUDED.passkey_encrypted, mpesa_tenant_configs.passkey_encrypted),
         c2b_registration_status = 'not_registered',
         is_active = false,
         updated_at = now()
       RETURNING business_shortcode, account_type, environment, c2b_registration_status, is_active`,
      [req.tenant!.id, shortcode, accountType, environment, encryptedKey, encryptedSecret, encryptedPasskey]
    );
    await pool.query(
      `INSERT INTO audit_logs (tenant_id, actor_user_id, actor_email, action, entity_type, entity_id, summary)
       VALUES ($1,$2,$3,'MPESA_BUSINESS_CONFIG_UPDATED','tenant',$1,$4)`,
      [req.tenant!.id, req.dbUser!.id, req.dbUser!.email, JSON.stringify({ shortcode, accountType, environment })]
    );
    return res.json({ data: saved.rows[0], message: 'Credentials encrypted and saved. Register the Safaricom C2B callback URLs before enabling payments.' });
  } catch (error) {
    if (error instanceof MpesaConfigurationError) {
      return res.status(error.status).json({ error: error.message, code: 'MPESA_NOT_CONFIGURED' });
    }
    console.error('[M-Pesa] Business configuration save failed:', error);
    return res.status(500).json({ error: (error as Error).message || 'Unable to save Paybill configuration.' });
  }
});

mpesaRouter.get('/mpesa/business-config', requireAuth, requireTenantContext, requirePermission('admin:settings'), async (req: AuthRequest, res) => {
  try {
    const result = await pool.query(
      `SELECT business_shortcode, account_type, environment, c2b_registration_status,
              c2b_registered_at, is_active, created_at, updated_at
       FROM mpesa_tenant_configs WHERE tenant_id = $1 LIMIT 1`,
      [req.tenant!.id]
    );
    return res.json({ data: result.rows[0] || null });
  } catch (error) {
    console.error('[M-Pesa] Business configuration lookup failed:', error);
    return res.status(500).json({ error: 'Unable to load Paybill configuration.' });
  }
});

mpesaRouter.get('/mpesa/pos-capabilities', requireAuth, requireTenantContext, requirePermission('pos:sell'), async (req: AuthRequest, res) => {
  try {
    const result = await pool.query(
      `SELECT business_shortcode, account_type, environment, passkey_encrypted, is_active
       FROM mpesa_tenant_configs WHERE tenant_id = $1 LIMIT 1`,
      [req.tenant!.id]
    );
    const config = result.rows[0];
    const hasEncryptionKey = Buffer.from(process.env.MPESA_CREDENTIAL_ENCRYPTION_KEY || '', 'base64').length === 32;
    const hasStkCallbackUrl = (process.env.DARAJA_CALLBACK_URL || '').startsWith('https://');
    const platformSandboxEnvReady =
      (process.env.DARAJA_ENVIRONMENT || 'sandbox').toLowerCase() === 'sandbox' &&
      Boolean(process.env.DARAJA_CONSUMER_KEY?.trim()) &&
      Boolean(process.env.DARAJA_CONSUMER_SECRET?.trim()) &&
      Boolean(process.env.DARAJA_PASSKEY?.trim()) &&
      hasStkCallbackUrl;

    let stkMissingReason: string | null = null;
    if (!config) {
      if (!platformSandboxEnvReady) {
        stkMissingReason = 'This business has not configured its own Daraja credentials. Connect your Paybill or Till in Settings → M-Pesa Paybill / Till Integration.';
      }
    } else if (!config.passkey_encrypted) {
      stkMissingReason = 'This business has not configured its Lipa Na M-Pesa passkey for STK Push in Settings.';
    } else if (!hasEncryptionKey) {
      stkMissingReason = 'Server M-Pesa encryption key (MPESA_CREDENTIAL_ENCRYPTION_KEY) is not configured.';
    } else if (!hasStkCallbackUrl) {
      stkMissingReason = 'Server STK Push callback URL (DARAJA_CALLBACK_URL) is not configured.';
    }

    const stkPushConfigured = config
      ? Boolean(config.passkey_encrypted && hasEncryptionKey && hasStkCallbackUrl)
      : platformSandboxEnvReady;

    return res.json({
      data: {
        stkPushConfigured,
        paybillC2bActive: Boolean(config && config.is_active),
        shortcode: config?.business_shortcode || (platformSandboxEnvReady ? process.env.DARAJA_SHORTCODE || '174379' : null),
        accountType: config?.account_type || (platformSandboxEnvReady ? 'paybill' : null),
        environment: config?.environment || (platformSandboxEnvReady ? 'sandbox' : null),
        stkMissingReason,
      },
    });
  } catch (error) {
    console.error('[M-Pesa] POS capabilities check failed:', error);
    return res.status(500).json({ error: 'Unable to check M-Pesa payment capabilities.' });
  }
});

// Shared Safaricom C2B callback. Tenant identity comes only from the registered
// shortcode mapping, never from untrusted callback-supplied tenant fields.
mpesaRouter.post('/payments/c2b/confirmation', async (req, res) => {
  try {
    const expectedToken = process.env.DARAJA_C2B_CALLBACK_TOKEN || '';
    const suppliedToken = typeof req.query.token === 'string' ? req.query.token : '';
    const expected = Buffer.from(expectedToken);
    const supplied = Buffer.from(suppliedToken);
    if (expected.length < 32 || supplied.length !== expected.length || !timingSafeEqual(expected, supplied)) {
      return res.status(403).json({ ResultCode: 1, ResultDesc: 'Callback authentication failed.' });
    }
    const payload = req.body || {};
    const shortcode = String(payload.BusinessShortCode || '').trim();
    const receipt = String(payload.TransID || '').trim().toUpperCase();
    const amount = Number(payload.TransAmount);
    const reference = String(payload.BillRefNumber || '').trim().slice(0, 120) || null;
    const rawTime = String(payload.TransTime || '');
    if (!/^\d{5,7}$/.test(shortcode) || !/^[A-Z0-9]{8,20}$/.test(receipt) || !Number.isFinite(amount) || amount <= 0) {
      return res.status(200).json({ ResultCode: 1, ResultDesc: 'Invalid transaction fields.' });
    }
    const configResult = await pool.query(
      `SELECT tenant_id, account_type, is_active FROM mpesa_tenant_configs
       WHERE business_shortcode = $1 LIMIT 1`,
      [shortcode]
    );
    const config = configResult.rows[0];
    if (!config || !config.is_active) {
      console.warn('[M-Pesa] C2B callback received for an unregistered or inactive shortcode.');
      return res.status(200).json({ ResultCode: 1, ResultDesc: 'Business shortcode is not active.' });
    }
    let transactionTime: Date | null = null;
    if (/^\d{14}$/.test(rawTime)) {
      const iso = rawTime.replace(/^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})$/, '$1-$2-$3T$4:$5:$6+03:00');
      const parsed = new Date(iso);
      if (!Number.isNaN(parsed.getTime())) transactionTime = parsed;
    }
    const phone = String(payload.MSISDN || '').trim() || null;
    const inserted = await pool.query(
      `INSERT INTO mpesa_incoming_transactions
        (tenant_id, source, receipt_number, business_shortcode, amount, phone_number,
         account_reference, transaction_time, raw_payload, status)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'available')
       ON CONFLICT (receipt_number) DO NOTHING
       RETURNING id`,
      [config.tenant_id, config.account_type === 'till' ? 'c2b_till' : 'c2b_paybill',
       receipt, shortcode, amount.toFixed(2), phone, reference, transactionTime, payload]
    );
    if (!inserted.rowCount) {
      return res.status(200).json({ ResultCode: 0, ResultDesc: 'Duplicate transaction acknowledged.' });
    }
    return res.status(200).json({ ResultCode: 0, ResultDesc: 'Accepted.' });
  } catch (error) {
    console.error('[M-Pesa] C2B confirmation persistence failed:', error);
    return res.status(500).json({ ResultCode: 1, ResultDesc: 'Unable to persist transaction.' });
  }
});

// Cashier-facing feed: tenant and optional branch are always taken from the
// authenticated context/request and all rows are read-only until allocation.
mpesaRouter.get('/mpesa/incoming-transactions', requireAuth, requireTenantContext, requirePermission('pos:sell'), async (req: AuthRequest, res) => {
  try {
    const branchId = typeof req.query.branchId === 'string' ? req.query.branchId : '';
    if (branchId) {
      const branch = await pool.query('SELECT id FROM branches WHERE id = $1 AND tenant_id = $2 AND is_active = true', [branchId, req.tenant!.id]);
      if (!branch.rowCount) return res.status(404).json({ error: 'Branch not found.' });
      if (!canAccessBranch(req, branchId)) {
        return res.status(403).json({ error: 'You are not assigned to this branch.' });
      }
    }
    const status = typeof req.query.status === 'string' && ['available','reserved','used','reversed','review'].includes(req.query.status)
      ? req.query.status : 'available';
    const result = req.branchAccessAll
      ? await pool.query(
          `SELECT id, source, receipt_number AS "receiptNumber", amount,
                  phone_number AS "phoneNumber", account_reference AS "accountReference",
                  transaction_time AS "transactionTime", status, branch_id AS "branchId", created_at AS "createdAt"
           FROM mpesa_incoming_transactions
           WHERE tenant_id = $1 AND status = $2
             AND ($3 = '' OR branch_id IS NULL OR branch_id = $3::uuid)
           ORDER BY transaction_time DESC NULLS LAST, created_at DESC
           LIMIT 100`,
          [req.tenant!.id, status, branchId]
        )
      : await pool.query(
          `SELECT id, source, receipt_number AS "receiptNumber", amount,
                  phone_number AS "phoneNumber", account_reference AS "accountReference",
                  transaction_time AS "transactionTime", status, branch_id AS "branchId", created_at AS "createdAt"
           FROM mpesa_incoming_transactions
           WHERE tenant_id = $1 AND status = $2
             AND (branch_id IS NULL OR branch_id = ANY($3::uuid[]))
             AND ($4 = '' OR branch_id IS NULL OR branch_id = $4::uuid)
           ORDER BY transaction_time DESC NULLS LAST, created_at DESC
           LIMIT 100`,
          [req.tenant!.id, status, req.branchIds || [], branchId]
        );
    return res.json({ data: result.rows });
  } catch (error) {
    console.error('[M-Pesa] Incoming transaction list failed:', error);
    return res.status(500).json({ error: 'Unable to load incoming M-Pesa transactions.' });
  }
});


// Register this tenant's C2B callbacks with Safaricom. This route is an
// explicit administrator action because registration changes the shortcode's
// active callback destination at Safaricom.
mpesaRouter.post('/mpesa/c2b/register', requireAuth, requireTenantContext, requirePermission('admin:settings'), async (req: AuthRequest, res) => {
  try {
    const callbackToken = process.env.DARAJA_C2B_CALLBACK_TOKEN || '';
    if (callbackToken.length < 32) return res.status(500).json({ error: 'Configure a strong DARAJA_C2B_CALLBACK_TOKEN (at least 32 characters).' });
    const configuredConfirmationUrl = process.env.DARAJA_C2B_CONFIRMATION_URL || '';
    const confirmation = new URL(configuredConfirmationUrl);
    const configuredValidationUrl = process.env.DARAJA_C2B_VALIDATION_URL || '';
    const validation = configuredValidationUrl ? new URL(configuredValidationUrl) : new URL(confirmation.toString());
    if (!configuredValidationUrl) validation.pathname = validation.pathname.replace(/confirmation$/, 'validation');
    confirmation.searchParams.set('token', callbackToken);
    validation.searchParams.set('token', callbackToken);
    const callbackUrl = confirmation.toString();
    const validationUrl = validation.toString();
    for (const value of [callbackUrl, validationUrl]) {
      const parsed = new URL(value);
      if (parsed.protocol !== 'https:' || /mpesa|safaricom|exe|cmd|sql|query/i.test(parsed.pathname)) {
        return res.status(500).json({ error: 'Configure public HTTPS C2B callback URLs with Safaricom-approved neutral paths.' });
      }
    }
    const configResult = await pool.query(
      `SELECT business_shortcode, environment, consumer_key_encrypted,
              consumer_secret_encrypted, account_type
       FROM mpesa_tenant_configs WHERE tenant_id = $1 LIMIT 1`,
      [req.tenant!.id]
    );
    const config = configResult.rows[0];
    if (!config) return res.status(409).json({ error: 'Save this business Paybill configuration first.' });
    await pool.query(
      `UPDATE mpesa_tenant_configs SET c2b_registration_status = 'pending',
       is_active = false, updated_at = now() WHERE tenant_id = $1`,
      [req.tenant!.id]
    );
    const token = await tenantDarajaToken(config);
    const base = tenantDarajaBase(config.environment);
    const response = await fetch(base + '/mpesa/c2b/v2/registerurl', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ShortCode: config.business_shortcode,
        ResponseType: 'Completed',
        ConfirmationURL: callbackUrl,
        ValidationURL: validationUrl,
      }),
    });
    const result = await readDarajaJson<{ ResponseCode?: string; ResponseDescription?: string; OriginatorCoversationID?: string }>(response, 'C2B URL registration');
    if (!response.ok || result.ResponseCode !== '0') {
      await pool.query(
        `UPDATE mpesa_tenant_configs SET c2b_registration_status = 'failed',
         is_active = false, updated_at = now() WHERE tenant_id = $1`,
        [req.tenant!.id]
      );
      return res.status(502).json({ error: result.ResponseDescription || 'Safaricom did not accept the C2B callback registration.' });
    }
    await pool.query(
      `UPDATE mpesa_tenant_configs SET c2b_registration_status = 'registered',
       c2b_registered_at = now(), is_active = true, updated_at = now()
       WHERE tenant_id = $1`,
      [req.tenant!.id]
    );
    await pool.query(
      `INSERT INTO audit_logs (tenant_id, actor_user_id, actor_email, action, entity_type, entity_id, summary)
       VALUES ($1,$2,$3,'MPESA_C2B_CALLBACKS_REGISTERED','tenant',$1,$4)`,
      [req.tenant!.id, req.dbUser!.id, req.dbUser!.email, JSON.stringify({ shortcode: config.business_shortcode, environment: config.environment })]
    );
    return res.json({ data: { status: 'registered', shortcode: config.business_shortcode, environment: config.environment }, message: 'Safaricom accepted the C2B callback registration.' });
  } catch (error) {
    if (error instanceof MpesaConfigurationError) {
      return res.status(error.status).json({ error: error.message, code: 'MPESA_NOT_CONFIGURED' });
    }
    console.error('[M-Pesa] C2B URL registration failed:', error);
    return res.status(500).json({ error: (error as Error).message || 'Unable to register C2B callbacks.' });
  }
});

// The C2B validation callback is optional for standard automatic acceptance.
// Keep it explicit and acknowledge the request; business-specific rules can be
// added only after the owner configures the validation policy.
mpesaRouter.post('/payments/c2b/validation', async (req, res) => {
  const expectedToken = process.env.DARAJA_C2B_CALLBACK_TOKEN || '';
  const suppliedToken = typeof req.query.token === 'string' ? req.query.token : '';
  const expected = Buffer.from(expectedToken);
  const supplied = Buffer.from(suppliedToken);
  if (expected.length < 32 || supplied.length !== expected.length || !timingSafeEqual(expected, supplied)) {
    return res.status(403).json({ ResultCode: 1, ResultDesc: 'Callback authentication failed.' });
  }
  return res.status(200).json({ ResultCode: 0, ResultDesc: 'Accepted.' });
});


async function tenantDarajaConfig(tenantId: string) {
  const result = await pool.query(
    `SELECT business_shortcode, environment, consumer_key_encrypted,
            consumer_secret_encrypted, passkey_encrypted, transaction_type,
            account_type, is_active
     FROM mpesa_tenant_configs WHERE tenant_id = $1 LIMIT 1`,
    [tenantId]
  );
  const config = result.rows[0];
  // STK Push is enabled by a saved tenant Daraja configuration. C2B callback
  // activation is tracked separately by is_active after Safaricom URL registration.
  if (!config) {
    const canFallbackSandbox =
      (process.env.DARAJA_ENVIRONMENT || 'sandbox').toLowerCase() === 'sandbox' &&
      Boolean(process.env.DARAJA_CONSUMER_KEY?.trim()) &&
      Boolean(process.env.DARAJA_CONSUMER_SECRET?.trim()) &&
      Boolean(process.env.DARAJA_PASSKEY?.trim()) &&
      (process.env.DARAJA_CALLBACK_URL || '').startsWith('https://');
    if (canFallbackSandbox) {
      return {
        ...darajaConfig(),
        transactionType: 'CustomerPayBillOnline',
      };
    }
    throw new MpesaConfigurationError(
      'This business has not configured its own Daraja credentials. Connect your Paybill or Till in Settings → M-Pesa Paybill / Till Integration.',
      409
    );
  }
  if (!config.passkey_encrypted) {
    throw new MpesaConfigurationError(
      'This business has not configured its STK Push passkey. Add your Lipa Na M-Pesa passkey in Settings → M-Pesa Paybill / Till Integration.',
      409
    );
  }
  const callbackUrl = process.env.DARAJA_CALLBACK_URL || '';
  if (!callbackUrl.startsWith('https://')) {
    throw new MpesaConfigurationError('DARAJA_CALLBACK_URL must be configured on the server as a public HTTPS URL.', 503);
  }
  return {
    base: tenantDarajaBase(config.environment),
    shortcode: config.business_shortcode,
    callbackUrl,
    key: decryptMpesaSecret(config.consumer_key_encrypted),
    secret: decryptMpesaSecret(config.consumer_secret_encrypted),
    passkey: decryptMpesaSecret(config.passkey_encrypted),
    transactionType: config.transaction_type || (config.account_type === 'till' ? 'CustomerBuyGoodsOnline' : 'CustomerPayBillOnline'),
  };
}


// Allocate a confirmed customer-initiated Paybill/Till receipt to a POS sale.
// The incoming transaction row is locked and marked used in the same database
// transaction that creates the sale, sale items, payments, and stock movements.
mpesaRouter.post('/mpesa/complete-paybill-sale', requireAuth, requireTenantContext, requirePermission('pos:sell'), async (req: AuthRequest, res) => {
  try {
    const incomingTransactionId = req.body?.incomingTransactionId;
    const allocationKey = String(req.body?.allocationKey || '').trim();
    const checkout = req.body?.checkout;
    if (typeof incomingTransactionId !== 'string' || !/^[0-9a-f-]{36}$/i.test(incomingTransactionId)) {
      return res.status(400).json({ error: 'Select a valid confirmed M-Pesa receipt.' });
    }
    if (!/^[0-9a-f-]{36}$/i.test(allocationKey)) {
      return res.status(400).json({ error: 'A valid checkout idempotency key is required.' });
    }
    if (!checkout || typeof checkout !== 'object' || !Array.isArray(checkout.items) || checkout.items.length === 0 ||
        !Array.isArray(checkout.payments) || checkout.payments.length === 0 || typeof checkout.branchId !== 'string') {
      return res.status(400).json({ error: 'A complete POS checkout is required.' });
    }
    if (checkout.payments.some((p: any) => !p || !['cash','mpesa','card','bank_transfer','credit'].includes(p.method) ||
        !Number.isFinite(Number(p.amount)) || Number(p.amount) <= 0)) {
      return res.status(400).json({ error: 'Checkout contains an invalid payment line.' });
    }

    const branchResult = await pool.query(
      'SELECT id FROM branches WHERE id = $1 AND tenant_id = $2 AND is_active = true LIMIT 1',
      [checkout.branchId, req.tenant!.id]
    );
    if (!branchResult.rowCount) return res.status(404).json({ error: 'Selected branch was not found.' });
    if (!canAccessBranch(req, checkout.branchId)) {
      return res.status(403).json({ error: 'You are not assigned to the selected branch.' });
    }

    const hasDiscount = Number(checkout.invoiceDiscount || 0) > 0 ||
      checkout.items.some((item: any) => Number(item?.discount || 0) > 0);
    if (hasDiscount && !req.permissions!.includes('pos:discount')) {
      return res.status(403).json({ error: 'Your role does not have permission to apply discounts.' });
    }
    if (checkout.payments.some((payment: any) => payment.method === 'credit') &&
        !req.permissions!.includes('customers:credit')) {
      return res.status(403).json({ error: 'Your role does not have permission to authorize credit sales.' });
    }

    const result = await db.transaction(async (tx) => {
      const lockedResult = await tx.execute(sql`SELECT id, tenant_id, branch_id, source, receipt_number,
          amount, status, sale_id, allocation_key
        FROM mpesa_incoming_transactions
        WHERE id = ${incomingTransactionId} AND tenant_id = ${req.tenant!.id}
        FOR UPDATE`);
      const incoming = (lockedResult as unknown as { rows: Array<Record<string, any>> }).rows?.[0];
      if (!incoming) throw new Error('INCOMING_PAYMENT_NOT_FOUND');

      if (incoming.status === 'used' && incoming.sale_id && incoming.allocation_key === allocationKey) {
        const [existingSale] = await tx.select().from(sales)
          .where(and(eq(sales.id, incoming.sale_id), eq(sales.tenantId, req.tenant!.id)));
        if (!existingSale) throw new Error('INCOMING_PAYMENT_ALREADY_USED');
        const [items, paymentRows] = await Promise.all([
          tx.select().from(saleItems).where(eq(saleItems.saleId, existingSale.id)),
          tx.select().from(payments).where(eq(payments.saleId, existingSale.id)),
        ]);
        return { sale: { ...existingSale, items, payments: paymentRows }, alreadyAllocated: true };
      }
      if (incoming.status !== 'available') throw new Error('INCOMING_PAYMENT_ALREADY_USED');

      validatePaybillPaymentLine(checkout.payments, incoming.amount);

      const [branch] = await tx.select().from(branches)
        .where(and(eq(branches.id, checkout.branchId), eq(branches.tenantId, req.tenant!.id)));
      if (!branch) throw new Error('BRANCH_NOT_FOUND');

      const sale = await executeSaleInTransaction(tx, {
        tenant: req.tenant!,
        branch,
        actorUser: req.dbUser!,
        permissions: req.permissions!,
        correlationId: req.correlationId,
        customerId: checkout.customerId || null,
        items: checkout.items,
        payments: checkout.payments.map((p: any) => p.method === 'mpesa'
          ? { ...p, providerReference: incoming.receipt_number }
          : p),
        invoiceDiscount: checkout.invoiceDiscount || '0.00',
        notes: checkout.notes || null,
        idempotencyKey: 'paybill:' + incoming.id + ':' + allocationKey,
      });

      validatePaybillChangeCoverage(checkout.payments, sale.changeGiven || '0.00');

      const updated = await tx.execute(sql`UPDATE mpesa_incoming_transactions
        SET status = 'used', sale_id = ${sale.id}, branch_id = ${branch.id},
            allocation_key = ${allocationKey}, reserved_by = ${req.dbUser!.id}, reserved_at = now(), updated_at = now()
        WHERE id = ${incoming.id} AND tenant_id = ${req.tenant!.id} AND status = 'available'`);
      const updatedRows = (updated as unknown as { rowCount?: number }).rowCount;
      if (updatedRows === 0) throw new Error('INCOMING_PAYMENT_ALREADY_USED');

      await tx.insert(auditLogs).values({
        tenantId: req.tenant!.id,
        branchId: branch.id,
        actorUserId: req.dbUser!.id,
        actorEmail: req.dbUser!.email,
        action: 'MPESA_PAYBILL_ALLOCATED',
        entityType: 'mpesa_incoming_transaction',
        entityId: incoming.id,
        correlationId: req.correlationId || null,
        summary: { receiptNumber: incoming.receipt_number, amount: incoming.amount, saleId: sale.id },
      });
      return { sale, alreadyAllocated: false };
    });

    return res.status(result.alreadyAllocated ? 200 : 201).json({
      data: result.sale,
      alreadyAllocated: result.alreadyAllocated,
    });
  } catch (error) {
    const message = (error as Error)?.message || '';
    if (message === 'INCOMING_PAYMENT_NOT_FOUND') return res.status(404).json({ error: 'Confirmed M-Pesa receipt not found for this business.' });
    if (message === 'INCOMING_PAYMENT_ALREADY_USED') return res.status(409).json({ error: 'This M-Pesa receipt has already been allocated to a sale.' });
    if (message === 'PAYBILL_AMOUNT_MISMATCH') return res.status(409).json({ error: 'The selected receipt amount must exactly match the M-Pesa payment line.' });
    if (message === 'PAYBILL_REQUIRES_ONE_MPESA_LINE') return res.status(400).json({ error: 'A Paybill receipt must be allocated to exactly one M-Pesa payment line.' });
    if (message === 'PAYBILL_MANUAL_REFERENCE_NOT_ALLOWED') return res.status(400).json({ error: 'Select a confirmed Paybill receipt instead of entering a manual M-Pesa reference.' });
    if (message === 'PAYBILL_OVERPAYMENT_NO_CASH_CHANGE') return res.status(409).json({ error: 'This checkout would require cash change greater than the cash tender. Reduce the payment amount or use the exact Paybill amount.' });
    if (message === 'BRANCH_NOT_FOUND') return res.status(404).json({ error: 'Selected branch was not found.' });
    if (message === 'NO_OPEN_SHIFT') return res.status(409).json({ error: 'Open a cash register before completing this sale.' });
    if (message === 'UNDERPAID') return res.status(409).json({ error: 'Payment lines do not cover the sale total.' });
    if (message === 'CREDIT_NOT_ALLOWED' || message === 'CREDIT_LIMIT_EXCEEDED') return res.status(409).json({ error: 'Customer credit authorization failed.' });
    if (message.startsWith('DECIMAL_QTY_DISALLOWED:')) {
      return res.status(422).json({ error: `"${message.slice('DECIMAL_QTY_DISALLOWED:'.length)}" does not allow decimal quantities. Enter a whole number.` });
    }
    if (message.startsWith('INSUFFICIENT_STOCK:')) return res.status(409).json({ error: message.slice('INSUFFICIENT_STOCK:'.length) + ' has insufficient stock.' });
    console.error('[M-Pesa] Paybill sale allocation failed:', error);
    return res.status(500).json({ error: 'Unable to allocate this Paybill receipt to the sale.' });
  }
});
