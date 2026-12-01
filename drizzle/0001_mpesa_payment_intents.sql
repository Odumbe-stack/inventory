CREATE TABLE IF NOT EXISTS mpesa_payment_intents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  branch_id uuid NOT NULL REFERENCES branches(id) ON DELETE RESTRICT,
  created_by integer REFERENCES users(id) ON DELETE SET NULL,
  phone_number text NOT NULL,
  amount numeric(18,2) NOT NULL CHECK (amount > 0),
  account_reference text NOT NULL,
  checkout_request_id text UNIQUE,
  merchant_request_id text,
  result_code integer,
  result_description text,
  mpesa_receipt_number text,
  transaction_date text,
  callback_payload jsonb,
  checkout_payload jsonb,
  sale_id uuid REFERENCES sales(id) ON DELETE SET NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','callback_received','succeeded','failed','expired')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS mpesa_intents_tenant_created_idx
  ON mpesa_payment_intents(tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS mpesa_intents_status_idx
  ON mpesa_payment_intents(status, created_at);

CREATE UNIQUE INDEX IF NOT EXISTS mpesa_intents_sale_id_unique_idx
  ON mpesa_payment_intents(sale_id) WHERE sale_id IS NOT NULL;

ALTER TABLE mpesa_payment_intents ADD COLUMN IF NOT EXISTS callback_token_hash text;
