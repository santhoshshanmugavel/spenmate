-- AppSec Fix — creation_source provenance must not be forgeable by ordinary
-- client requests (AppSec Finding 1, Prompt 21).
--
-- The transactions table has a broad table-level UPDATE grant for `authenticated`,
-- which covers every column including creation_source. Because PostgreSQL does not
-- honour column-level REVOKE against an existing table-level grant, an RLS
-- WITH CHECK cannot reference OLD, so a BEFORE UPDATE trigger is the correct tool.
--
-- Guard logic:
--   • Postgres (superuser) and the service_role JWT are permitted to change
--     creation_source. This covers SECURITY DEFINER RPCs such as
--     accept_gmail_candidate_atomic (runs as postgres, sets creation_source='gmail').
--   • Every other caller (authenticated, anon, …) is blocked from changing
--     creation_source on any existing row.
--
-- Rollback: DROP TRIGGER and DROP FUNCTION (see comment at bottom).

CREATE OR REPLACE FUNCTION public.guard_creation_source_immutable()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
BEGIN
  -- Allow postgres (owner, superuser) and service_role JWT path.
  -- When a SECURITY DEFINER function (e.g. accept_gmail_candidate_atomic, owned
  -- by postgres) executes a DML statement, the SECURITY INVOKER trigger fires in
  -- that function's security context, so current_user = 'postgres' there.
  IF current_user IN ('postgres', 'supabase_admin')
     OR current_setting('role', true) = 'service_role' THEN
    RETURN NEW;
  END IF;

  IF NEW.creation_source IS DISTINCT FROM OLD.creation_source THEN
    RAISE EXCEPTION 'creation_source_immutable'
      USING ERRCODE = '23514',
            DETAIL  = format('column creation_source cannot be changed by authenticated clients');
  END IF;

  RETURN NEW;
END;
$$;

-- Only fire when creation_source actually changes — avoids overhead on
-- ordinary updates that don't touch provenance.
CREATE TRIGGER guard_creation_source_on_transactions
  BEFORE UPDATE ON public.transactions
  FOR EACH ROW
  WHEN (NEW.creation_source IS DISTINCT FROM OLD.creation_source)
  EXECUTE FUNCTION public.guard_creation_source_immutable();

-- Rollback instructions (do not apply without an explicit migration):
--   DROP TRIGGER IF EXISTS guard_creation_source_on_transactions ON public.transactions;
--   DROP FUNCTION IF EXISTS public.guard_creation_source_immutable();
