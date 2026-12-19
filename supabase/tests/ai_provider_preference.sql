-- AI provider preference (Managed AI Slice 2) tests. Disposable local database only.
-- Run after the full migration history, including
-- 20261219000002_ai_provider_preference.sql:
--   docker exec -i supabase_db_spencare psql -Xq -v ON_ERROR_STOP=1 -U postgres -d postgres \
--     < supabase/tests/ai_provider_preference.sql
-- Assertion style follows the repo's existing exception-based DO-block SQL
-- tests: one transaction, everything rolled back.
--
-- Test plan:
--   1  Column exists, NOT NULL, default 'managed'.
--   2  Check constraint accepts exactly 'managed'/'byok' and rejects anything else.
--   3  Data migration: a pre-existing active credential yields 'byok'.
--   4  An inactive credential does NOT flip the preference.
--   5  RLS: a user cannot update another user's preference.
--   6  RLS: a user can update their own preference.
--   7  Switching preference never touches ai_provider_credentials.
\set ON_ERROR_STOP on
begin;

-- ============================================================
-- Fixtures
-- ============================================================
insert into auth.users (id) values
  ('11111111-1111-1111-1111-111111111111'),
  ('22222222-2222-2222-2222-222222222222');
-- profiles rows are created by the on_auth_user_created trigger.

-- ============================================================
-- 1 + 2. Column shape, default and check constraint
-- ============================================================
do $$
declare
  v_default text;
  v_not_null boolean;
begin
  select column_default, is_nullable = 'NO'
    into v_default, v_not_null
    from information_schema.columns
   where table_schema = 'public' and table_name = 'profiles'
     and column_name = 'ai_provider_preference';

  if v_default is null then
    raise exception 'ai_provider_preference column is missing';
  end if;
  if not v_not_null then
    raise exception 'ai_provider_preference must be NOT NULL';
  end if;
  if v_default not like '''managed''%' then
    raise exception 'ai_provider_preference must default to managed, got %', v_default;
  end if;
end $$;

-- A fresh row (no explicit value) gets the managed default.
do $$
begin
  if (select ai_provider_preference from public.profiles
       where user_id = '11111111-1111-1111-1111-111111111111') <> 'managed' then
    raise exception 'new profiles must default to managed';
  end if;
end $$;

-- Invalid values are rejected by the check constraint.
do $$
begin
  begin
    update public.profiles set ai_provider_preference = 'subq'
     where user_id = '11111111-1111-1111-1111-111111111111';
    raise exception 'check constraint must reject an unknown preference';
  exception when check_violation then
    null; -- expected
  end;
end $$;

-- Both valid values are accepted.
do $$
begin
  update public.profiles set ai_provider_preference = 'byok'
   where user_id = '11111111-1111-1111-1111-111111111111';
  update public.profiles set ai_provider_preference = 'managed'
   where user_id = '11111111-1111-1111-1111-111111111111';
end $$;

-- ============================================================
-- 3 + 4. Data-migration semantics (replayed inside the rolled-back txn)
-- ============================================================
insert into public.ai_provider_credentials
  (user_id, provider, encrypted_api_key, key_last_four, is_active, deactivated_at)
values
  ('11111111-1111-1111-1111-111111111111', 'anthropic', '\x00'::bytea, '1234', true,  null),
  ('22222222-2222-2222-2222-222222222222', 'openai',    '\x00'::bytea, '5678', false, now());

-- Re-run the migration's data statement exactly as written.
update public.profiles p
set    ai_provider_preference = 'byok'
where  exists (
         select 1 from public.ai_provider_credentials c
          where c.user_id = p.user_id
            and c.is_active = true
       );

do $$
begin
  if (select ai_provider_preference from public.profiles
       where user_id = '11111111-1111-1111-1111-111111111111') <> 'byok' then
    raise exception 'an existing active BYOK user must be preserved as byok';
  end if;
  if (select ai_provider_preference from public.profiles
       where user_id = '22222222-2222-2222-2222-222222222222') <> 'managed' then
    raise exception 'an inactive credential must not flip the preference';
  end if;
end $$;

-- ============================================================
-- 5 + 6. RLS ownership on the preference write
-- ============================================================
-- Policies scope profiles to auth.uid(); the application-layer write also
-- carries .eq('user_id', userId). Prove the DB layer alone already denies
-- cross-user writes.
do $$
declare
  v_affected int;
begin
  perform set_config(
    'request.jwt.claims',
    json_build_object('sub', '11111111-1111-1111-1111-111111111111', 'role', 'authenticated')::text,
    true);
  set local role authenticated;
  update public.profiles set ai_provider_preference = 'byok'
   where user_id = '22222222-2222-2222-2222-222222222222';
  get diagnostics v_affected = row_count;
  reset role;
  perform set_config('request.jwt.claims', '', true);

  if v_affected <> 0 then
    raise exception 'user 1 must not be able to change user 2 preference (% rows)', v_affected;
  end if;
  if (select ai_provider_preference from public.profiles
       where user_id = '22222222-2222-2222-2222-222222222222') <> 'managed' then
    raise exception 'cross-user preference write leaked through';
  end if;
end $$;

do $$
declare
  v_affected int;
begin
  perform set_config(
    'request.jwt.claims',
    json_build_object('sub', '11111111-1111-1111-1111-111111111111', 'role', 'authenticated')::text,
    true);
  set local role authenticated;
  update public.profiles set ai_provider_preference = 'managed'
   where user_id = '11111111-1111-1111-1111-111111111111';
  get diagnostics v_affected = row_count;
  reset role;
  perform set_config('request.jwt.claims', '', true);

  if v_affected <> 1 then
    raise exception 'user 1 must be able to change their own preference';
  end if;
end $$;

-- ============================================================
-- 7. Changing preference never deletes credentials or touches Privacy Mode
-- ============================================================
do $$
declare
  v_before int;
  v_after int;
begin
  update public.profiles set privacy_mode_enabled = true
   where user_id = '11111111-1111-1111-1111-111111111111';

  select count(*) into v_before from public.ai_provider_credentials;

  update public.profiles set ai_provider_preference = 'managed'
   where user_id = '11111111-1111-1111-1111-111111111111';
  update public.profiles set ai_provider_preference = 'byok'
   where user_id = '11111111-1111-1111-1111-111111111111';

  select count(*) into v_after from public.ai_provider_credentials;
  if v_before <> v_after then
    raise exception 'preference change must never delete credentials (% -> %)', v_before, v_after;
  end if;

  if not (select privacy_mode_enabled from public.profiles
           where user_id = '11111111-1111-1111-1111-111111111111') then
    raise exception 'preference change must never alter Privacy Mode';
  end if;
end $$;

rollback;
