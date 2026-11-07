-- Emergency fix: remove all surviving database objects referencing
-- accounts.limit_group_id.
--
-- Three remote-only migrations (20261107051730, 20261107053312, 20261107053326)
-- were applied to production after the drop migration (20261107000002) and
-- appear to have re-introduced at least one object — most likely an RLS policy
-- or view — that still references limit_group_id.  This causes every query on
-- the accounts table to fail with:
--   "column accounts.limit_group_id does not exist" (pg error 42703)
-- affecting /home, /api/mobile/accounts, and any other caller of listAccounts.
--
-- All statements are idempotent (IF EXISTS / conditional PL/pgSQL loops).
-- ROLLBACK: nothing to roll back — objects removed here belong to a feature
--           that was deliberately dropped in 20261107000002.

DO $fix$
DECLARE
  r RECORD;
BEGIN
  -- 1. Drop any RLS policies on accounts that reference limit_group_id.
  --    pg_policies.qual  = USING expression
  --    pg_policies.with_check = WITH CHECK expression
  FOR r IN
    SELECT policyname
    FROM pg_policies
    WHERE tablename = 'accounts'
      AND schemaname = 'public'
      AND (
        qual       ILIKE '%limit_group_id%'
        OR with_check ILIKE '%limit_group_id%'
      )
  LOOP
    RAISE NOTICE 'Dropping RLS policy % on public.accounts', r.policyname;
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.accounts', r.policyname);
  END LOOP;

  -- 2. Drop any views (in public schema) whose definition references limit_group_id.
  FOR r IN
    SELECT table_name
    FROM information_schema.views
    WHERE table_schema = 'public'
      AND view_definition ILIKE '%limit_group_id%'
  LOOP
    RAISE NOTICE 'Dropping view public.%', r.table_name;
    EXECUTE format('DROP VIEW IF EXISTS public.%I CASCADE', r.table_name);
  END LOOP;
END;
$fix$;

-- Named constraint from migration 20261101000003 — may have been re-introduced.
ALTER TABLE public.accounts
  DROP CONSTRAINT IF EXISTS accounts_limit_group_credit_card_only;

-- Index from migration 20261101000002.
DROP INDEX IF EXISTS public.accounts_limit_group_id_idx;

-- Belt-and-suspenders column drop: no-op if already absent; CASCADE removes
-- any constraint or index not covered by the named drops above.
ALTER TABLE public.accounts
  DROP COLUMN IF EXISTS limit_group_id CASCADE;

-- Table cleanup — idempotent, safe to re-run.
DROP TABLE IF EXISTS public.credit_limit_groups CASCADE;
DROP TABLE IF EXISTS public.account_limit_groups CASCADE;
