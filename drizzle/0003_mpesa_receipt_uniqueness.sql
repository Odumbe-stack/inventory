-- Prevent one Safaricom receipt from being credited to multiple payment rows
-- within the same tenant. Existing duplicate references must be reconciled before
-- applying this migration; silently deleting or merging financial records is unsafe.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM payments
    WHERE method = 'mpesa'
      AND provider_reference IS NOT NULL
    GROUP BY tenant_id, provider_reference
    HAVING COUNT(*) > 1
  ) THEN
    RAISE EXCEPTION
      'Duplicate M-Pesa provider references exist. Reconcile duplicate payment records before applying 0003_mpesa_receipt_uniqueness.sql.';
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS payments_mpesa_provider_reference_unique_idx
  ON payments (tenant_id, provider_reference)
  WHERE method = 'mpesa' AND provider_reference IS NOT NULL;
