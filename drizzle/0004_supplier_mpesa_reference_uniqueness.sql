-- Prevent a Safaricom supplier-payment reference from being recorded more than once
-- per tenant. Existing duplicates must be reconciled before applying this migration;
-- financial records are never deleted or merged automatically.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM supplier_payments
    WHERE method = 'mpesa'
      AND reference IS NOT NULL
      AND btrim(reference) <> ''
    GROUP BY tenant_id, lower(btrim(reference))
    HAVING COUNT(*) > 1
  ) THEN
    RAISE EXCEPTION
      'Duplicate M-Pesa supplier payment references exist. Reconcile them before applying 0004_supplier_mpesa_reference_uniqueness.sql.';
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS supplier_payments_mpesa_reference_unique_idx
  ON supplier_payments (tenant_id, lower(btrim(reference)))
  WHERE method = 'mpesa' AND reference IS NOT NULL AND btrim(reference) <> '';
