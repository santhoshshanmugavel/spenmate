-- Regression tests for planned_commitments -> accounts ownership
-- (migration 20261222000013).
--
--   O1  user A can create/update a commitment that references A's own account
--       (reserve, payment and funding columns), and may leave them NULL
--   O2  A cannot INSERT a commitment referencing B's account (any of the 3 columns)
--   O3  A cannot UPDATE an existing commitment to reference B's account; the row
--       is unchanged afterwards
--   O4  the check is a DATABASE constraint: it also blocks the table owner /
--       service_role, which bypass RLS
--   O5  a row that violates ownership (inserted with triggers disabled, as
--       pre-fix data could be) can be repaired by pointing at an owned account.
--       (Editing unrelated columns of legacy rows needs a row created by an
--       EARLIER transaction, because Postgres always re-checks FKs for rows
--       written in the current one; that is covered by
--       commitment_account_ownership_legacy.sh.)
--   O6  catalog: constraints exist, are enforced for new rows, and referenced
--       accounts keep their previous delete behaviour (NO ACTION)
--
-- Runs in one transaction that is rolled back. Local database only:
--   docker exec -i supabase_db_spencare psql -U postgres -d postgres -v ON_ERROR_STOP=1 \
--     < supabase/tests/commitment_account_ownership.sql
begin;

do $$
declare
  v_a uuid := '55555555-aaaa-aaaa-aaaa-555555555555';
  v_b uuid := '66666666-bbbb-bbbb-bbbb-666666666666';
begin
  insert into auth.users (id, email, raw_user_meta_data, email_confirmed_at, created_at, updated_at)
  values (v_a, 'own-a@spencare.test', '{"display_name":"Own A"}'::jsonb, now(), now(), now()),
         (v_b, 'own-b@spencare.test', '{"display_name":"Own B"}'::jsonb, now(), now(), now());

  insert into public.accounts (id, user_id, type, name, currency, balance_minor) values
    ('aaaa5555-0000-0000-0000-000000000001', v_a, 'bank', 'A Bank',  'INR', 1000000),
    ('aaaa5555-0000-0000-0000-000000000002', v_a, 'bank', 'A Bank 2', 'INR', 1000000),
    ('bbbb6666-0000-0000-0000-000000000001', v_b, 'bank', 'B Bank',   'INR', 1000000);

  insert into public.planned_commitments (id, user_id, name, amount_minor, payment_frequency, next_payment_date, reserve_account_id, payment_account_id, funding_account_id) values
    ('aaaa5555-0000-0000-0000-0000000000c1', v_a, 'A Existing', 100000, 'monthly', current_date + 10,
     'aaaa5555-0000-0000-0000-000000000001', 'aaaa5555-0000-0000-0000-000000000001', 'aaaa5555-0000-0000-0000-000000000001');
end $$;

-- run SQL as user A through RLS; returns 'ok' or the SQLSTATE
create or replace function pg_temp.as_a(p_sql text) returns text language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', '55555555-aaaa-aaaa-aaaa-555555555555', true);
  perform set_config('request.jwt.claims', '{"sub":"55555555-aaaa-aaaa-aaaa-555555555555","role":"authenticated"}', true);
  execute 'set local role authenticated';
  begin
    execute p_sql;
    execute 'reset role';
    return 'ok';
  exception when others then
    execute 'reset role';
    return sqlstate;
  end;
end $$;

create table pg_temp.snap as
  select id, reserve_account_id, payment_account_id, funding_account_id, name, notes, updated_at
    from public.planned_commitments where user_id = '55555555-aaaa-aaaa-aaaa-555555555555';

-- ── O1: own accounts accepted ───────────────────────────────────────────────
do $$
declare r text;
begin
  r := pg_temp.as_a($q$insert into public.planned_commitments (id, user_id, name, amount_minor, payment_frequency, next_payment_date, reserve_account_id, payment_account_id, funding_account_id)
        values ('aaaa5555-0000-0000-0000-0000000000c2','55555555-aaaa-aaaa-aaaa-555555555555','A Own',100000,'monthly',current_date+10,
                'aaaa5555-0000-0000-0000-000000000002','aaaa5555-0000-0000-0000-000000000002','aaaa5555-0000-0000-0000-000000000002')$q$);
  if r <> 'ok' then raise exception 'O1 FAIL: insert with own accounts rejected (%)', r; end if;

  r := pg_temp.as_a($q$insert into public.planned_commitments (id, user_id, name, amount_minor, payment_frequency, next_payment_date)
        values ('aaaa5555-0000-0000-0000-0000000000c3','55555555-aaaa-aaaa-aaaa-555555555555','A Nulls',100000,'monthly',current_date+10)$q$);
  if r <> 'ok' then raise exception 'O1 FAIL: insert with NULL accounts rejected (%)', r; end if;

  r := pg_temp.as_a($q$update public.planned_commitments set reserve_account_id = 'aaaa5555-0000-0000-0000-000000000002'
        where id = 'aaaa5555-0000-0000-0000-0000000000c1'$q$);
  if r <> 'ok' then raise exception 'O1 FAIL: update to another OWN account rejected (%)', r; end if;

  r := pg_temp.as_a($q$update public.planned_commitments set reserve_account_id = null, payment_account_id = null
        where id = 'aaaa5555-0000-0000-0000-0000000000c1'$q$);
  if r <> 'ok' then raise exception 'O1 FAIL: update to NULL rejected (%)', r; end if;

  update public.planned_commitments set reserve_account_id = 'aaaa5555-0000-0000-0000-000000000001',
         payment_account_id = 'aaaa5555-0000-0000-0000-000000000001',
         funding_account_id = 'aaaa5555-0000-0000-0000-000000000001'
   where id = 'aaaa5555-0000-0000-0000-0000000000c1';
  delete from pg_temp.snap;
  insert into pg_temp.snap select id, reserve_account_id, payment_account_id, funding_account_id, name, notes, updated_at
    from public.planned_commitments where user_id = '55555555-aaaa-aaaa-aaaa-555555555555';
end $$;

-- ── O2: cannot insert a reference to B's account ────────────────────────────
do $$
declare r text; col text;
begin
  foreach col in array array['reserve_account_id','payment_account_id','funding_account_id'] loop
    r := pg_temp.as_a(format($q$insert into public.planned_commitments (id, user_id, name, amount_minor, payment_frequency, next_payment_date, %I)
          values (gen_random_uuid(),'55555555-aaaa-aaaa-aaaa-555555555555','Forged',100000,'monthly',current_date+10,'bbbb6666-0000-0000-0000-000000000001')$q$, col));
    if r is distinct from '23503' then raise exception 'O2 FAIL: insert referencing B''s account via % not rejected (%)', col, r; end if;
  end loop;
  if (select count(*) from public.planned_commitments where name = 'Forged') <> 0 then raise exception 'O2 FAIL: forged row persisted'; end if;
end $$;

-- ── O3: cannot update an existing commitment to B's account ─────────────────
do $$
declare r text; col text;
begin
  foreach col in array array['reserve_account_id','payment_account_id','funding_account_id'] loop
    r := pg_temp.as_a(format($q$update public.planned_commitments set %I = 'bbbb6666-0000-0000-0000-000000000001'
          where id = 'aaaa5555-0000-0000-0000-0000000000c1'$q$, col));
    if r is distinct from '23503' then raise exception 'O3 FAIL: update of % to B''s account not rejected (%)', col, r; end if;
  end loop;
  -- multi-column update where one value is foreign
  r := pg_temp.as_a($q$update public.planned_commitments set name = 'renamed', reserve_account_id = 'bbbb6666-0000-0000-0000-000000000001'
        where id = 'aaaa5555-0000-0000-0000-0000000000c1'$q$);
  if r is distinct from '23503' then raise exception 'O3 FAIL: mixed update not rejected (%)', r; end if;

  if exists (select 1 from public.planned_commitments c join pg_temp.snap s using (id)
              where c.reserve_account_id is distinct from s.reserve_account_id
                 or c.payment_account_id is distinct from s.payment_account_id
                 or c.funding_account_id is distinct from s.funding_account_id
                 or c.name is distinct from s.name
                 or c.updated_at is distinct from s.updated_at) then
    raise exception 'O3 FAIL: rejected update changed existing data';
  end if;
end $$;

-- ── O4: enforced for the table owner / RLS-bypassing roles too ──────────────
do $$
begin
  begin
    insert into public.planned_commitments (id, user_id, name, amount_minor, payment_frequency, next_payment_date, reserve_account_id)
    values (gen_random_uuid(), '55555555-aaaa-aaaa-aaaa-555555555555', 'Forged owner', 100000, 'monthly', current_date + 10, 'bbbb6666-0000-0000-0000-000000000001');
    raise exception 'O4 FAIL: table owner could insert a cross-user reference';
  exception when foreign_key_violation then null; end;

  execute 'set local role service_role';
  begin
    update public.planned_commitments set reserve_account_id = 'bbbb6666-0000-0000-0000-000000000001'
     where id = 'aaaa5555-0000-0000-0000-0000000000c1';
    execute 'reset role';
    raise exception 'O4 FAIL: service_role could update to a cross-user reference';
  exception when foreign_key_violation then execute 'reset role';
  end;
end $$;

-- ── O5: legacy violating row is not bricked ─────────────────────────────────
do $$
declare r text;
begin
  set local session_replication_role = replica;   -- simulate pre-fix data
  insert into public.planned_commitments (id, user_id, name, amount_minor, payment_frequency, next_payment_date, reserve_account_id)
  values ('aaaa5555-0000-0000-0000-0000000000c9', '55555555-aaaa-aaaa-aaaa-555555555555', 'Legacy', 100000, 'monthly', current_date + 10,
          'bbbb6666-0000-0000-0000-000000000001');
  set local session_replication_role = origin;

  r := pg_temp.as_a($q$update public.planned_commitments set reserve_account_id = 'aaaa5555-0000-0000-0000-000000000001' where id = 'aaaa5555-0000-0000-0000-0000000000c9'$q$);
  if r <> 'ok' then raise exception 'O5 FAIL: legacy row cannot be repaired (%)', r; end if;
end $$;

-- ── O6: catalog ─────────────────────────────────────────────────────────────
do $$
declare n int;
begin
  select count(*) into n from pg_constraint
   where conrelid = 'public.planned_commitments'::regclass and contype = 'f'
     and conname in ('planned_commitments_user_reserve_account_fkey','planned_commitments_user_payment_account_fkey','planned_commitments_user_funding_account_fkey');
  if n <> 3 then raise exception 'O6 FAIL: expected 3 ownership constraints, found %', n; end if;

  -- single-column foreign keys are untouched
  select count(*) into n from pg_constraint
   where conrelid = 'public.planned_commitments'::regclass and contype = 'f'
     and conname in ('planned_commitments_reserve_account_id_fkey','planned_commitments_payment_account_id_fkey','planned_commitments_funding_account_id_fkey');
  if n <> 3 then raise exception 'O6 FAIL: original single-column FKs changed (%)', n; end if;

  -- accounts still cannot be hard-deleted while a commitment references them
  begin
    delete from public.accounts where id = 'aaaa5555-0000-0000-0000-000000000001';
    raise exception 'O6 FAIL: referenced account deletable';
  exception when foreign_key_violation then null; end;
end $$;

do $$ begin raise notice 'commitment_account_ownership: ALL PASS'; end $$;
rollback;
