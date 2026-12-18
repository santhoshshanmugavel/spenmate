-- Phase 4 lockdown suite -- fixtures and pre-migration snapshot.
-- Runs inside the transaction started by loans_direct_write_lockdown.sh,
-- before the lockdown migration is applied.

do $$
begin
  if exists (select 1 from auth.users where id in ('99990008-0000-0000-0000-00000000000a','99990008-0000-0000-0000-00000000000b')) then
    raise exception 'reserved fixture ids already exist; clean them up before running';
  end if;
  if exists (select 1 from public.loans where id in ('99990008-4000-0000-0000-0000000000a1','99990008-4000-0000-0000-0000000000b1')) then
    raise exception 'reserved loan fixture ids already exist; clean them up before running';
  end if;
  if exists (select 1 from public.pending_confirmations where id::text like '99990008-%') then
    raise exception 'reserved pending-confirmation ids already exist; clean them up before running';
  end if;
end $$;

insert into auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at, raw_app_meta_data, raw_user_meta_data)
values
  ('99990008-0000-0000-0000-00000000000a','00000000-0000-0000-0000-000000000000','authenticated','authenticated','lockdown-a@test.local','x', now(), now(), now(), '{}', '{}'),
  ('99990008-0000-0000-0000-00000000000b','00000000-0000-0000-0000-000000000000','authenticated','authenticated','lockdown-b@test.local','x', now(), now(), now(), '{}', '{}')
on conflict (id) do nothing;

insert into public.profiles (user_id, display_name) values
  ('99990008-0000-0000-0000-00000000000a','Lockdown A'),
  ('99990008-0000-0000-0000-00000000000b','Lockdown B')
on conflict (user_id) do nothing;

insert into public.loans (id, user_id, name, loan_type, principal_minor, interest_rate_pct, currency,
  repayment_frequency, installment_amount_minor, next_payment_date, outstanding_minor, status)
values
  ('99990008-4000-0000-0000-0000000000a1','99990008-0000-0000-0000-00000000000a','Lockdown Loan A','personal',
   500000, 12.5, 'INR', 'monthly', 50000, '2026-01-10', 400000, 'active'),
  ('99990008-4000-0000-0000-0000000000b1','99990008-0000-0000-0000-00000000000b','Lockdown Loan B','home',
   900000, 8.25, 'INR', 'monthly', 90000, '2026-02-10', 800000, 'active')
on conflict (id) do nothing;

-- One pending legacy command, used to prove the H3 guard and authenticated
-- SELECT still work after the lockdown.
insert into public.pending_confirmations (id, user_id, source, command_type, payload, preview, expires_at)
values
  ('99990008-3000-0000-0000-0000000000a1','99990008-0000-0000-0000-00000000000a','spensa','createLoan',
   jsonb_build_object('name','Blocked loan','principalMinor',1,'installmentAmountMinor',1),
   '{}', now() + interval '1 hour')
on conflict (id) do nothing;

create temp table loans_snapshot as
  select * from public.loans
   where id in ('99990008-4000-0000-0000-0000000000a1','99990008-4000-0000-0000-0000000000b1');

-- Full pre-migration security state, used to validate the documented rollback.
-- relacl/aclexplode is used instead of information_schema because the latter
-- omits MAINTAIN on PostgreSQL 17.
create temp table loans_privs_snapshot as
  select case when a.grantee = 0 then 'PUBLIC' else a.grantee::regrole::text end as grantee,
         a.privilege_type
    from pg_class c, aclexplode(c.relacl) a
   where c.oid = 'public.loans'::regclass;
create temp table loans_policy_snapshot as
  select policyname, cmd, permissive, roles::text as roles, qual, with_check
    from pg_policies where schemaname = 'public' and tablename = 'loans';
create temp table loans_rls_snapshot as
  select relrowsecurity, relforcerowsecurity
    from pg_class where oid = 'public.loans'::regclass;
create temp table loans_prestate as
  select
    exists (
      select 1 from pg_policies
       where schemaname = 'public' and tablename = 'loans' and cmd = 'ALL'
    ) as had_broad_policy,
    has_table_privilege('authenticated', 'public.loans', 'INSERT') as had_client_writes;
