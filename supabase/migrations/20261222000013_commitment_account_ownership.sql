-- Enforce that a planned commitment can only reference accounts owned by the
-- commitment's own user.
--
-- Defect: RLS on planned_commitments only checks `user_id = auth.uid()`; the
-- reserve/payment/funding account columns had a single-column FK to accounts(id)
-- and nothing tied the account's owner to the commitment's owner. An
-- authenticated user could therefore INSERT or UPDATE a commitment pointing at
-- ANOTHER user's account (reproduced locally through RLS, see
-- supabase/tests/commitment_account_ownership.sql O2).
--
-- Design: composite foreign keys (user_id, <account column>) -> accounts(user_id, id).
--   * Enforced by the database itself, for every role: it also covers
--     service_role, SECURITY DEFINER functions and the table owner, which an RLS
--     WITH CHECK (EXISTS (...)) policy would not.
--   * Race-free: a foreign key takes a row lock on the referenced account while it
--     validates; an RLS subquery or trigger can be raced by a concurrent change.
--   * MATCH SIMPLE (default): a NULL account column is not checked, so commitments
--     without a reserve/payment account (e.g. card bills) are unaffected.
--   * accounts.user_id is not updatable by clients, so the pairing cannot be
--     changed out from under the constraint.
--   Rejected alternatives: RLS WITH CHECK + EXISTS (bypassed by service_role and
--   definer functions, racy); BEFORE trigger (same race, more code); application
--   validation only (not a database boundary).
--
-- Rollout safety: constraints are added NOT VALID, so they apply immediately to
-- every new or changed row without scanning history, then we attempt VALIDATE.
-- If legacy rows already violate ownership, validation is skipped with a NOTICE
-- (the migration does NOT fail and does NOT touch those rows); they stay readable
-- and editable for unrelated columns, and cannot be re-pointed at another user's
-- account. Find them with the query at the bottom, repair them, then run:
--   alter table public.planned_commitments validate constraint <name>;
--
-- Not changed: the original single-column FKs (kept: they carry the existing
-- delete behaviour), RLS policies, grants, any data.
--
-- Cost: one extra unique index on accounts (user_id, id) (id is already the PK,
-- so uniqueness always holds). Account deletes/updates of key columns run an RI
-- check against planned_commitments (small table; unchanged order of magnitude
-- from the existing FKs).
--
-- Rollback (forward-only otherwise):
--   alter table public.planned_commitments
--     drop constraint if exists planned_commitments_user_reserve_account_fkey,
--     drop constraint if exists planned_commitments_user_payment_account_fkey,
--     drop constraint if exists planned_commitments_user_funding_account_fkey;
--   drop index if exists public.accounts_user_id_id_key;
--
-- Idempotent: every step is guarded.
--
-- Out of scope (documented, not changed here): planned_commitment_occurrences
-- has the same weakness for its commitment_id parent link; the reserve function
-- already scopes both sides to the caller, so it is not exploitable through it.

create unique index if not exists accounts_user_id_id_key
  on public.accounts (user_id, id);

do $$
declare
  c record;
begin
  for c in
    select * from (values
      ('planned_commitments_user_reserve_account_fkey', 'reserve_account_id'),
      ('planned_commitments_user_payment_account_fkey', 'payment_account_id'),
      ('planned_commitments_user_funding_account_fkey', 'funding_account_id')
    ) as t(conname, col)
  loop
    if not exists (
      select 1 from pg_constraint
       where conrelid = 'public.planned_commitments'::regclass and conname = c.conname
    ) then
      execute format(
        'alter table public.planned_commitments add constraint %I '
        'foreign key (user_id, %I) references public.accounts (user_id, id) not valid',
        c.conname, c.col);
    end if;

    begin
      execute format('alter table public.planned_commitments validate constraint %I', c.conname);
    exception when foreign_key_violation then
      raise notice 'constraint % left NOT VALID: legacy commitments reference another user''s account (enforced for new/changed rows)', c.conname;
    end;
  end loop;
end $$;

-- Legacy-data finder (run manually, read-only):
--   select c.id, c.user_id, c.reserve_account_id, c.payment_account_id, c.funding_account_id
--     from public.planned_commitments c
--     left join public.accounts r on r.id = c.reserve_account_id
--     left join public.accounts p on p.id = c.payment_account_id
--     left join public.accounts f on f.id = c.funding_account_id
--    where (c.reserve_account_id is not null and r.user_id is distinct from c.user_id)
--       or (c.payment_account_id is not null and p.user_id is distinct from c.user_id)
--       or (c.funding_account_id is not null and f.user_id is distinct from c.user_id);
