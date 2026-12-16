-- Restrict Supabase Data API access to HIMS business tables.
-- The application accesses business data through its authenticated Express API
-- and PostgreSQL connection; the browser Supabase client is used for Auth only.
-- Keep service_role grants unchanged for trusted server-side operations.
-- M-Pesa integration tables and both payment ledgers are deliberately excluded from this remediation.

BEGIN;

DO $$
DECLARE
  table_record record;
BEGIN
  FOR table_record IN
    SELECT tablename
    FROM pg_tables
    WHERE schemaname = 'public'
      AND left(tablename, 6) <> 'mpesa_'
      AND tablename NOT IN ('payments', 'supplier_payments')
  LOOP
    EXECUTE format(
      'REVOKE ALL PRIVILEGES ON TABLE public.%I FROM anon, authenticated',
      table_record.tablename
    );
  END LOOP;
END
$$;

-- This SECURITY DEFINER function is an internal event-trigger handler,
-- not an RPC endpoint. Keep execution limited to its owner.
REVOKE ALL PRIVILEGES
  ON FUNCTION public.rls_auto_enable()
  FROM PUBLIC, anon, authenticated, service_role;

COMMIT;
