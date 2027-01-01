-- Migration 20261228000008
-- Close the INSERT gap left by migration 20261228000007, which only guarded UPDATE.
--
-- AppSec NEW-1 (Prompt 22): an authenticated client can INSERT a transaction row
-- with an arbitrary creation_source value (e.g. 'gmail') via the Supabase REST API,
-- bypassing create_transaction (which always writes the column default 'manual').
-- This migration adds a BEFORE INSERT trigger that enforces the same allowlist as the
-- existing UPDATE guard, restricting non-privileged callers to creation_source = 'manual'.
--
-- Exempt roles (same as 20261228000007):
--   postgres, supabase_admin — migrations and SECURITY DEFINER functions run as these
--   service_role              — cron jobs and server-side service-role paths
--
-- Authenticated clients may only insert with creation_source = 'manual' (the column
-- default). Any attempt to forge 'gmail', 'import', 'mcp', or 'spensa' on INSERT raises
-- creation_source_immutable (SQLSTATE 23514), identical to the UPDATE guard.

CREATE OR REPLACE FUNCTION public.guard_creation_source_on_insert()
  RETURNS trigger
  LANGUAGE plpgsql
  SECURITY INVOKER
  SET search_path = public, pg_temp
AS $$
BEGIN
  -- Exempt superuser and service paths (mirrors 20261228000007 allowlist).
  -- NOTE: safe while migrations run as postgres. If accept_gmail_candidate_atomic
  -- ownership changes, re-verify this allowlist.
  IF current_user IN ('postgres', 'supabase_admin')
     OR current_setting('role', true) = 'service_role' THEN
    RETURN NEW;
  END IF;

  -- The WHEN clause on the trigger already guarantees creation_source IS DISTINCT FROM
  -- 'manual' when this function body is reached; the check is explicit for clarity.
  IF NEW.creation_source IS DISTINCT FROM 'manual' THEN
    RAISE EXCEPTION 'creation_source_immutable'
      USING ERRCODE = '23514',
            DETAIL  = 'creation_source must be ''manual'' on client-originated inserts';
  END IF;

  RETURN NEW;
END;
$$;

-- Grant EXECUTE to roles that may fire the trigger; revoke from PUBLIC to match the
-- UPDATE guard pattern.
REVOKE ALL ON FUNCTION public.guard_creation_source_on_insert() FROM PUBLIC;
GRANT  EXECUTE ON FUNCTION public.guard_creation_source_on_insert()
  TO   authenticated, service_role;

CREATE TRIGGER guard_creation_source_insert_on_transactions
  BEFORE INSERT ON public.transactions
  FOR EACH ROW
  WHEN (NEW.creation_source IS DISTINCT FROM 'manual')
  EXECUTE FUNCTION public.guard_creation_source_on_insert();

COMMENT ON FUNCTION public.guard_creation_source_on_insert() IS
  'INSERT guard: restricts non-privileged callers to creation_source=''manual''. '
  'Closes the INSERT gap left by guard_creation_source_immutable (migration 20261228000007). '
  'AppSec NEW-1, Prompt 22.';
