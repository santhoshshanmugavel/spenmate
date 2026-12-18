-- Phase 4 -- lock down direct client writes to the legacy Loans table.
--
-- The Loans product was removed but the legacy table still holds historical
-- rows. Before this migration the broad `FOR ALL` policy plus default client
-- grants let an authenticated user INSERT/UPDATE/DELETE directly (and
-- TRUNCATE, which is not subject to RLS), bypassing `confirm_command` and the
-- H3 containment guard entirely.
--
-- After this migration:
--   * authenticated -- SELECT of own rows only. This is required by the H3
--     containment regression suite and any historical read surface.
--   * anon -- no table privileges.
--   * service_role -- no table privileges. Trusted server work (account
--     deletion, the H3 command branches, future migration/backfill) runs as
--     the table owner inside SECURITY DEFINER functions or SQL migrations and
--     is unaffected by client grants. Re-grant only with evidence.
--   * INSERT/UPDATE/DELETE/TRUNCATE are revoked because TRUNCATE bypasses RLS
--     and the others allowed direct mutation of financial history.
--   * FORCE ROW LEVEL SECURITY makes a non-bypass table owner subject to the
--     policy as well. Roles with BYPASSRLS (`postgres`, `service_role`) and
--     superusers stay outside this boundary by design -- this migration does
--     not claim to protect against them.
--
-- The table itself, its rows, its enums and the H3 guard are unchanged.
--
-- Rollback (REQUIRES SEPARATE AUTHORIZATION -- it reintroduces the direct-write
-- vulnerability):
--   drop policy "Users can read their own loans" on public.loans;
--   create policy "Users own their loans" on public.loans for all
--     using (user_id = auth.uid()) with check (user_id = auth.uid());
--   grant select, insert, update, delete, truncate, references, trigger, maintain
--     on public.loans to anon, authenticated, service_role;
--   alter table public.loans no force row level security;

-- 1. Remove every existing policy on the table (the broad FOR ALL policy and
--    any renamed or extra policy from production drift), then create only the
--    ownership-scoped read policy. Catalog-driven so a policy rename cannot
--    silently leave a write policy behind.
do $$
declare v_policy record;
begin
  for v_policy in
    select policyname from pg_policies where schemaname = 'public' and tablename = 'loans'
  loop
    execute format('drop policy if exists %I on public.loans', v_policy.policyname);
  end loop;
end $$;

-- 2. Replace it with a narrowly scoped, ownership-enforcing read policy.
create policy "Users can read their own loans"
  on public.loans
  for select
  to authenticated
  using (user_id = auth.uid());

-- 3. Revoke every mutating table privilege from client and server roles, then
--    restore only the authenticated read that is actually required.
--    REFERENCES/TRIGGER/MAINTAIN are non-mutating but unnecessary for clients
--    (they expose FK-existence and trigger/maintenance surfaces), so they are
--    revoked too.
revoke select, insert, update, delete, truncate, references, trigger, maintain on public.loans
  from anon, authenticated, service_role;
revoke all on public.loans from public;
grant select on public.loans to authenticated;

-- 4. Force RLS for non-bypass owners. The table owner is `postgres`, which has
--    BYPASSRLS locally, so trusted definer functions keep working.
alter table public.loans force row level security;
