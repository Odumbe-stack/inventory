-- Make supplier payment creation safe to retry after network timeouts.
-- Existing payments remain valid with NULL keys; PostgreSQL permits multiple NULLs
-- in this tenant-scoped unique index.
ALTER TABLE supplier_payments
  ADD COLUMN IF NOT EXISTS idempotency_key text;

CREATE UNIQUE INDEX IF NOT EXISTS supplier_payments_tenant_idempotency_idx
  ON supplier_payments (tenant_id, idempotency_key);
