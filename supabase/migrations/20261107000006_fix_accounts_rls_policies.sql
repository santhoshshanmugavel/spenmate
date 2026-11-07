-- Fix: drop any non-standard RLS policies on accounts and restore the 4 canonical ones.
--
-- The root cause: orphan migrations 20261107051730/053312/053326 added a policy that
-- references accounts.limit_group_id.  When limit_group_id was dropped, PostgreSQL stored
-- the reference as a dropped-column OID in the policy expression tree — the OID does not
-- appear as the string "limit_group_id" in pg_policies.qual, so the ILIKE scan in
-- 20261107000004 missed it.  At query time PostgreSQL resolves the OID to a dropped column
-- and throws "column accounts.limit_group_id does not exist" on every SELECT.
--
-- Fix: drop ALL policies on public.accounts, then recreate the 4 canonical ones.
-- The recreated policies are identical to those in 20260825043725_rls_policies.sql.

DO $fix$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT policyname
    FROM pg_policies
    WHERE tablename = 'accounts'
      AND schemaname = 'public'
  LOOP
    RAISE NOTICE 'Dropping policy on accounts: %', r.policyname;
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.accounts', r.policyname);
  END LOOP;
END;
$fix$;

-- Recreate the 4 canonical policies (identical to 20260825043725_rls_policies.sql).
CREATE POLICY "select own accounts" ON public.accounts
  FOR SELECT USING (user_id = auth.uid());

CREATE POLICY "insert own accounts" ON public.accounts
  FOR INSERT WITH CHECK (user_id = auth.uid());

CREATE POLICY "update own accounts" ON public.accounts
  FOR UPDATE USING (user_id = auth.uid()) WITH CHECK (user_id = auth.uid());

CREATE POLICY "delete own accounts" ON public.accounts
  FOR DELETE USING (user_id = auth.uid());
