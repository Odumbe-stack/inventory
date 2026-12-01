-- Tenant-specific Daraja configuration and confirmed C2B incoming payments.
-- Credentials are encrypted by the application before storage; the encryption key
-- must be configured separately as MPESA_CREDENTIAL_ENCRYPTION_KEY.
CREATE TABLE IF NOT EXISTS mpesa_tenant_configs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL UNIQUE REFERENCES tenants(id) ON DELETE RESTRICT,
  business_shortcode text NOT NULL UNIQUE,
  account_type text NOT NULL DEFAULT 'paybill' CHECK (account_type IN ('paybill','till')),
  environment text NOT NULL DEFAULT 'production' CHECK (environment IN ('sandbox','production')),
  consumer_key_encrypted text NOT NULL,
  consumer_secret_encrypted text NOT NULL,
  passkey_encrypted text,
  transaction_type text NOT NULL DEFAULT 'CustomerPayBillOnline',
  c2b_registered_at timestamptz,
  c2b_registration_status text NOT NULL DEFAULT 'not_registered'
    CHECK (c2b_registration_status IN ('not_registered','pending','registered','failed')),
  is_active boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS mpesa_incoming_transactions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  branch_id uuid REFERENCES branches(id) ON DELETE RESTRICT,
  source text NOT NULL CHECK (source IN ('c2b_paybill','c2b_till')),
  receipt_number text NOT NULL,
  business_shortcode text NOT NULL,
  amount numeric(18,2) NOT NULL CHECK (amount > 0),
  phone_number text,
  account_reference text,
  transaction_time timestamptz,
  raw_payload jsonb NOT NULL,
  status text NOT NULL DEFAULT 'available'
    CHECK (status IN ('available','reserved','used','reversed','review')),
  reserved_by integer REFERENCES users(id) ON DELETE SET NULL,
  reserved_at timestamptz,
  sale_id uuid REFERENCES sales(id) ON DELETE SET NULL,
  allocation_key text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT mpesa_incoming_receipt_unique UNIQUE (receipt_number)
);

CREATE INDEX IF NOT EXISTS mpesa_incoming_tenant_status_time_idx
  ON mpesa_incoming_transactions(tenant_id, status, transaction_time DESC);
CREATE INDEX IF NOT EXISTS mpesa_incoming_tenant_branch_idx
  ON mpesa_incoming_transactions(tenant_id, branch_id, transaction_time DESC);
CREATE INDEX IF NOT EXISTS mpesa_incoming_account_reference_idx
  ON mpesa_incoming_transactions(tenant_id, account_reference);

-- Keep these tables inaccessible through the Supabase Data API by default.
-- The Node/Drizzle backend accesses them using its server-side database role.
ALTER TABLE mpesa_tenant_configs ENABLE ROW LEVEL SECURITY;
ALTER TABLE mpesa_incoming_transactions ENABLE ROW LEVEL SECURITY;
