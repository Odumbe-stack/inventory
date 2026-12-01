# Tenant-specific M-Pesa / Paybill integration

## Architecture

Each HIMS tenant stores its own Daraja business shortcode, environment, consumer key, consumer secret, and (for STK Push) passkey. Credentials are encrypted with AES-256-GCM before they are stored. The application never returns plaintext credentials from its configuration read endpoint.

Safaricom sends C2B callbacks to shared platform URLs. HIMS identifies the tenant only by matching the callback's business shortcode against the registered tenant configuration. It does not accept a tenant ID from the callback body.

## Database migration

Before enabling the feature, apply `drizzle/0002_tenant_mpesa_c2b.sql` to the HIMS PostgreSQL database. This creates:

- `mpesa_tenant_configs`: tenant-specific Daraja configuration and callback registration status.
- `mpesa_incoming_transactions`: incoming confirmed C2B transactions with unique receipt protection and allocation status.

Do not run this migration against Production until the schema change has been reviewed and a database backup is available.

## Required server environment

Configure the following as server-only Vercel environment variables. Never use a `VITE_` prefix for these values.

- `MPESA_CREDENTIAL_ENCRYPTION_KEY`: base64-encoded 32-byte random key used for AES-256-GCM encryption.
- `DARAJA_C2B_CALLBACK_TOKEN`: long random token of at least 32 characters. Safaricom callback URLs are registered with this token in the query string.
- `DARAJA_C2B_CONFIRMATION_URL`: public HTTPS URL ending in `/api/v1/payments/c2b/confirmation`.
- `DARAJA_C2B_VALIDATION_URL`: public HTTPS URL ending in `/api/v1/payments/c2b/validation`.
- `DARAJA_CALLBACK_URL`: existing public HTTPS STK Push callback URL.

Generate secrets locally (do not paste them into chat), for example:

```bash
openssl rand -base64 32
openssl rand -hex 32
```

Use the first output for the encryption key and the second for the C2B callback token. Keep secure backups of the encryption key: losing it makes stored Daraja credentials undecryptable. Rotate it only with a planned decrypt-and-re-encrypt migration.

## Callback registration

A tenant administrator saves that business's own Daraja credentials and shortcode, then explicitly requests C2B URL registration. The registration call is made using that tenant's own Daraja credentials.

**Important:** Safaricom callback URL registration may replace the URLs already registered for the shortcode. Before registering a Production Paybill, the business owner must verify that no other live integration depends on its existing ConfirmationURL or ValidationURL.

The application must not automatically register a live shortcode during tenant setup.

## Current implementation boundary

The backend and POS workflow now include encrypted tenant configuration, tenant-specific STK Push/Query credentials, shared C2B confirmation and validation handlers, callback token checking, shortcode-to-tenant mapping, duplicate receipt protection, and a tenant-scoped incoming transaction feed.

Cashiers can open the receipt picker during checkout, select an available confirmed Paybill receipt, and apply it as an M-Pesa payment line. The server locks the incoming receipt row, checks tenant ownership and exact amount, creates the sale through the shared sale engine, and marks the receipt used in the same database transaction. The request also carries a checkout idempotency key so a retried request cannot create a second sale. The standard POS sale endpoint rejects manually typed M-Pesa references; M-Pesa sales must go through the confirmed STK Push or Paybill allocation paths.

STK Push configuration is independent of C2B callback registration: saving a tenant's Daraja credentials and passkey is sufficient for STK Push. C2B incoming-payment ingestion remains disabled until Safaricom accepts callback registration for that tenant's shortcode.

The automated Paybill allocation validation suite currently contains 10 passing tests covering exact amount matching, split tender, duplicate/manual payment-line rejection, malformed amounts, safe integer bounds, and cash-change coverage for overpayments. GitHub Actions also completed the Vite production build successfully. These are unit/build checks, not a live Safaricom or database integration test.

Still outstanding before Production: automated integration/concurrency tests, review of the migration against the target database, migration execution, configuration of platform callback secrets and URLs, Safaricom approval and live callback registration, and a controlled live reconciliation test.
