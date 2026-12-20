-- C1 remediation: cc_relationship_limit_history is owner-readable audit data.
--
-- The original ALL policy (20261214010000) plus the default client DML grants
-- let an authenticated user forge, edit or delete their own history rows; the
-- audit trail was therefore not trustworthy. Every legitimate write comes from
-- SECURITY DEFINER functions owned by postgres (the capture trigger,
-- add/remove/create relationship RPCs), and RLS does not apply to the table
-- owner, so a SELECT-only policy preserves trusted writes.
--
-- Deliberately no blanket immutability trigger: FK actions on this table
-- perform owner-level writes (relationship_id ON DELETE SET NULL issues an
-- UPDATE; user_id ON DELETE CASCADE issues a DELETE) and a blanket trigger
-- would break them.
--
-- Rollback:
--   drop policy "users read own relationship limit history" on public.cc_relationship_limit_history;
--   create policy "users own relationship limit history"
--     on public.cc_relationship_limit_history
--     for all using (auth.uid() = user_id) with check (auth.uid() = user_id);
--   grant select, insert, update, delete on public.cc_relationship_limit_history to anon;
--   -- authenticated already held select/insert/update/delete via default grants
--   grant execute on function public.capture_shared_card_limit() to public;
--   grant execute on function public.enforce_shared_credit_limit_ownership() to public;

drop policy if exists "users own relationship limit history" on public.cc_relationship_limit_history;

create policy "users read own relationship limit history"
  on public.cc_relationship_limit_history
  for select
  to authenticated
  using (auth.uid() = user_id);

-- Clients never write audit history; definer functions write as the owner.
revoke insert, update, delete on public.cc_relationship_limit_history from anon, authenticated;

-- anon has no access at all.
revoke select on public.cc_relationship_limit_history from anon;

-- Remaining table privileges are not needed by clients (TRUNCATE bypasses RLS).
revoke references, trigger, truncate on public.cc_relationship_limit_history from anon, authenticated;

-- Authenticated keeps owner-scoped read access (the policy above filters rows).
grant select on public.cc_relationship_limit_history to authenticated;

-- Trigger-only functions never need client EXECUTE.
revoke execute on function public.capture_shared_card_limit() from public, anon, authenticated;
revoke execute on function public.enforce_shared_credit_limit_ownership() from public, anon, authenticated;
