-- Regression tests for the reservation integrity boundary
-- (migrations 20261222000014 guard + 20261222000015 parent ownership; needs the
-- 11/12/13 chain applied first). Direct-write blocking (000016) has its own file:
-- reservation_direct_write_block.sql. Multi-session behaviour:
-- reservation_boundary_concurrency.sh.
--
--   G1  initial creation (owner INSERT with reserved_minor) cannot exceed the balance
--   G2  direct PATCH raising reserved_minor cannot exceed the balance
--   G3  auto_protect_occurrence_atomic: unaffordable -> skipped + unchanged; affordable
--       works; GREATEST never decreases; authenticated/anon cannot call it
--   G4  confirm_command createCommitment / reserveOccurrence cannot exceed the balance
--       and a rejection leaves the confirmation pending and creates nothing
--   G5  re-pointing a commitment (or un-deleting it) re-validates its reservations
--   G6  cross-user parent reference rejected; moving a reservation re-checks the target
--   G7  paid / skipped / deleted-commitment occurrences cannot receive reservations
--   G8  unprotect_commitment_occurrence: authorization, clamp, audit, eligibility
--   G9  reservations are not income/expense: balances and transactions never change
--   G10 other users' reservations never count against this user's account
--   G11 the Smart Save pool counts toward the balance guard
--   G12 stale reservations on skipped / paid / deleted-commitment rows do not count
--   G13 un-skip/un-pay re-validate; re-point to another currency (P0003); multi-row UPDATE,
--       UPDATE..FROM and INSERT..SELECT are row-by-row and atomic (Prompt 7 QA findings)
--
-- Every rejected operation is followed by a state snapshot comparison.
-- One transaction, rolled back. Local database only:
--   docker exec -i supabase_db_spencare psql -U postgres -d postgres -v ON_ERROR_STOP=1 \
--     < supabase/tests/reservation_integrity_boundary.sql
begin;

do $$
declare
  v_a uuid := '88888888-aaaa-aaaa-aaaa-888888888888';
  v_b uuid := '99999999-bbbb-bbbb-bbbb-999999999999';
begin
  insert into auth.users (id, email, raw_user_meta_data, email_confirmed_at, created_at, updated_at)
  values (v_a, 'p6-guard-a@spencare.test', '{"display_name":"G A"}'::jsonb, now(), now(), now()),
         (v_b, 'p6-guard-b@spencare.test', '{"display_name":"G B"}'::jsonb, now(), now(), now());

  insert into public.accounts (id, user_id, type, name, currency, balance_minor) values
    ('a8000000-0000-0000-0000-0000000000a1', v_a, 'bank', 'A1 1,000,000', 'INR', 1000000),
    ('a8000000-0000-0000-0000-0000000000a2', v_a, 'bank', 'A2 100,000',   'INR',  100000),
    ('a8000000-0000-0000-0000-0000000000a3', v_a, 'bank', 'A3 deleted',   'INR', 1000000),
    ('b9000000-0000-0000-0000-0000000000b1', v_b, 'bank', 'B1',           'INR', 9000000);
  update public.accounts set deleted_at = now() where id = 'a8000000-0000-0000-0000-0000000000a3';

  insert into public.planned_commitments (id, user_id, name, amount_minor, currency, payment_frequency, next_payment_date, reserve_account_id) values
    ('a8000000-0000-0000-0000-0000000000c1', v_a, 'C1',        3000000, 'INR', 'monthly', current_date + 10, 'a8000000-0000-0000-0000-0000000000a1'),
    ('a8000000-0000-0000-0000-0000000000c2', v_a, 'C2',        3000000, 'INR', 'monthly', current_date + 10, 'a8000000-0000-0000-0000-0000000000a1'),
    ('a8000000-0000-0000-0000-0000000000c3', v_a, 'C3 on A2',   500000, 'INR', 'monthly', current_date + 10, 'a8000000-0000-0000-0000-0000000000a2'),
    ('a8000000-0000-0000-0000-0000000000c4', v_a, 'C4 deleted', 500000, 'INR', 'monthly', current_date + 10, 'a8000000-0000-0000-0000-0000000000a1'),
    ('a8000000-0000-0000-0000-0000000000c5', v_a, 'C5 card',    500000, 'INR', 'monthly', current_date + 10, null),
    ('b9000000-0000-0000-0000-0000000000c1', v_b, 'B C1',       500000, 'INR', 'monthly', current_date + 10, 'b9000000-0000-0000-0000-0000000000b1');
  update public.planned_commitments set deleted_at = now() where id = 'a8000000-0000-0000-0000-0000000000c4';

  insert into public.planned_commitment_occurrences (id, commitment_id, user_id, due_date, amount_minor, reserved_minor, status) values
    ('a8000000-0000-0000-0000-0000000000f1', 'a8000000-0000-0000-0000-0000000000c1', v_a, current_date + 10, 3000000, 0, 'upcoming'),
    ('a8000000-0000-0000-0000-0000000000f2', 'a8000000-0000-0000-0000-0000000000c2', v_a, current_date + 10, 3000000, 0, 'upcoming'),
    ('a8000000-0000-0000-0000-0000000000f3', 'a8000000-0000-0000-0000-0000000000c3', v_a, current_date + 10,  500000, 0, 'upcoming'),
    ('a8000000-0000-0000-0000-0000000000f4', 'a8000000-0000-0000-0000-0000000000c1', v_a, current_date + 40, 3000000, 0, 'paid'),
    ('a8000000-0000-0000-0000-0000000000f5', 'a8000000-0000-0000-0000-0000000000c1', v_a, current_date + 70, 3000000, 0, 'skipped'),
    ('a8000000-0000-0000-0000-0000000000f6', 'a8000000-0000-0000-0000-0000000000c4', v_a, current_date + 10,  500000, 0, 'upcoming'),
    ('a8000000-0000-0000-0000-0000000000f7', 'a8000000-0000-0000-0000-0000000000c5', v_a, current_date + 10,  500000, 0, 'upcoming'),
    ('b9000000-0000-0000-0000-0000000000f1', 'b9000000-0000-0000-0000-0000000000c1', v_b, current_date + 10,  500000, 0, 'upcoming');
end $$;

-- ── helpers ────────────────────────────────────────────────────────────────────
-- Run p_sql as (role, sub); returns 'ok' or 'err:<sqlstate>'.
create or replace function pg_temp.try_as(p_role text, p_sub text, p_sql text) returns text
language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', coalesce(p_sub, ''), true);
  perform set_config('request.jwt.claims',
    case when p_sub is null then '{}' else format('{"sub":"%s","role":"%s"}', p_sub, p_role) end, true);
  execute format('set local role %I', p_role);
  begin
    execute p_sql;
    execute 'reset role';
    return 'ok';
  exception when others then
    execute 'reset role';
    return 'err:' || sqlstate;
  end;
end $$;

create or replace function pg_temp.as_a(p_sql text) returns text language sql as
$$ select pg_temp.try_as('authenticated', '88888888-aaaa-aaaa-aaaa-888888888888', p_sql) $$;

-- Value-returning variant for json results: returns result::text or 'err:<sqlstate>'.
create or replace function pg_temp.val_as(p_role text, p_sub text, p_sql text) returns text
language plpgsql as $$
declare r text;
begin
  perform set_config('request.jwt.claim.sub', coalesce(p_sub, ''), true);
  perform set_config('request.jwt.claims',
    case when p_sub is null then '{}' else format('{"sub":"%s","role":"%s"}', p_sub, p_role) end, true);
  execute format('set local role %I', p_role);
  begin
    execute p_sql into r;
    execute 'reset role';
    return r;
  exception when others then
    execute 'reset role';
    return 'err:' || sqlstate;
  end;
end $$;

-- Snapshot of everything a rejected reservation must not touch.
create or replace function pg_temp.snap() returns text language sql as $$
  select md5(
    coalesce((select string_agg(o.id::text || ':' || o.reserved_minor || ':' || o.status || ':' || o.commitment_id::text, ',' order by o.id)
                from public.planned_commitment_occurrences o), '') || '|' ||
    coalesce((select string_agg(c.id::text || ':' || coalesce(c.reserve_account_id::text, '-') || ':' || (c.deleted_at is not null)::text, ',' order by c.id)
                from public.planned_commitments c), '') || '|' ||
    coalesce((select string_agg(a.id::text || ':' || a.balance_minor, ',' order by a.id) from public.accounts a), '') || '|' ||
    (select count(*) from public.transactions)::text || '|' ||
    (select count(*) from public.audit_log where action in ('auto_protect','unprotect_occurrence'))::text)
$$;

create or replace function pg_temp.expect(p_label text, p_got text, p_want text) returns void language plpgsql as $$
begin
  if p_got is distinct from p_want then
    raise exception '% FAIL: expected %, got %', p_label, p_want, p_got;
  end if;
end $$;

-- Reject + unchanged: runs p_sql as user A, expects p_err, and the snapshot is identical.
create or replace function pg_temp.expect_rejected(p_label text, p_sql text, p_err text) returns void language plpgsql as $$
declare s0 text := pg_temp.snap(); got text; s1 text;
begin
  got := pg_temp.as_a(p_sql);
  s1 := pg_temp.snap();
  if got is distinct from p_err then raise exception '% FAIL: expected %, got %', p_label, p_err, got; end if;
  if s0 is distinct from s1 then raise exception '% FAIL: rejected operation changed state', p_label; end if;
end $$;

create or replace function pg_temp.reserved(p_occ uuid) returns bigint language sql as
$$ select reserved_minor from public.planned_commitment_occurrences where id = p_occ $$;

-- Reset every reservation to 0 without firing triggers (test plumbing only).
create or replace function pg_temp.reset_reservations() returns void language plpgsql as $$
begin
  set local session_replication_role = replica;
  update public.planned_commitment_occurrences set reserved_minor = 0;
  set local session_replication_role = origin;
end $$;

create or replace function pg_temp.new_confirmation(p_cmd text, p_payload jsonb) returns uuid language plpgsql as $$
declare v uuid := gen_random_uuid();
begin
  insert into public.pending_confirmations (id, user_id, source, command_type, payload, preview, expires_at)
  values (v, '88888888-aaaa-aaaa-aaaa-888888888888', 'mcp', p_cmd, p_payload, '{}'::jsonb, now() + interval '1 hour');
  return v;
end $$;

-- ── G1: initial creation ───────────────────────────────────────────────────────
do $$
declare ins text := $q$insert into public.planned_commitment_occurrences (id, commitment_id, user_id, due_date, amount_minor, reserved_minor)
    values ('a8000000-0000-0000-0000-0000000000e1','a8000000-0000-0000-0000-0000000000c2','88888888-aaaa-aaaa-aaaa-888888888888', current_date + 100, 3000000, %s)$q$;
begin
  perform pg_temp.expect_rejected('G1a over-balance create', format(ins, 2000000), 'err:P0007');
  perform pg_temp.expect_rejected('G1b exactly balance+1', format(ins, 1000001), 'err:P0007');
  perform pg_temp.expect('G1c exactly the balance is allowed', pg_temp.as_a(format(ins, 1000000)), 'ok');
  perform pg_temp.expect('G1d reserved landed', pg_temp.reserved('a8000000-0000-0000-0000-0000000000e1')::text, '1000000');
  -- the account is now fully reserved: the smallest further reservation is refused
  perform pg_temp.expect_rejected('G1e account full',
    $q$update public.planned_commitment_occurrences set reserved_minor = 1 where id = 'a8000000-0000-0000-0000-0000000000f1'$q$, 'err:P0007');
  perform pg_temp.reset_reservations();
end $$;

-- ── G2: direct PATCH raising reserved_minor ────────────────────────────────────
do $$
declare upd text := $q$update public.planned_commitment_occurrences set reserved_minor = %s where id = 'a8000000-0000-0000-0000-0000000000f1'$q$;
begin
  perform pg_temp.expect('G2a within balance', pg_temp.as_a(format(upd, 600000)), 'ok');
  perform pg_temp.expect_rejected('G2b over balance', format(upd, 1000001), 'err:P0007');
  -- another occurrence on the same account counts against the first
  perform pg_temp.expect_rejected('G2c cross-occurrence over balance',
    $q$update public.planned_commitment_occurrences set reserved_minor = 400001 where id = 'a8000000-0000-0000-0000-0000000000f2'$q$, 'err:P0007');
  perform pg_temp.expect('G2d cross-occurrence exact fit',
    pg_temp.as_a($q$update public.planned_commitment_occurrences set reserved_minor = 400000 where id = 'a8000000-0000-0000-0000-0000000000f2'$q$), 'ok');
  -- lowering is never blocked, even when the account is over-reserved
  perform pg_temp.expect('G2e decrease allowed', pg_temp.as_a(format(upd, 100000)), 'ok');
  -- legacy over-reservation (inserted past the guard) does not block a decrease or a no-op
  set local session_replication_role = replica;
  update public.planned_commitment_occurrences set reserved_minor = 2500000 where id = 'a8000000-0000-0000-0000-0000000000f1';
  set local session_replication_role = origin;
  perform pg_temp.expect('G2f decrease from a legacy over-reservation', pg_temp.as_a(format(upd, 2400000)), 'ok');
  perform pg_temp.expect('G2g no-op write on an over-reserved row', pg_temp.as_a(format(upd, 2400000)), 'ok');
  perform pg_temp.expect_rejected('G2h increase on an over-reserved account', format(upd, 2400001), 'err:P0007');
  perform pg_temp.reset_reservations();
end $$;

-- ── G3: auto_protect_occurrence_atomic ─────────────────────────────────────────
do $$
declare ap text := $q$select public.auto_protect_occurrence_atomic('88888888-aaaa-aaaa-aaaa-888888888888', %L, %L, %s, 0)::text$q$;
        r text; s0 text;
begin
  s0 := pg_temp.snap();
  r := pg_temp.val_as('service_role', null, format(ap, 'a8000000-0000-0000-0000-0000000000f1', 'a8000000-0000-0000-0000-0000000000c1', 1500000));
  if r not like '%"skipped" : true%' or r not like '%not_affordable%' then raise exception 'G3a FAIL: expected skipped/not_affordable, got %', r; end if;
  perform pg_temp.expect('G3b state unchanged', pg_temp.snap(), s0);

  r := pg_temp.val_as('service_role', null, format(ap, 'a8000000-0000-0000-0000-0000000000f1', 'a8000000-0000-0000-0000-0000000000c1', 600000));
  if r not like '%"skipped" : false%' then raise exception 'G3c FAIL: %', r; end if;
  perform pg_temp.expect('G3d reserved', pg_temp.reserved('a8000000-0000-0000-0000-0000000000f1')::text, '600000');
  perform pg_temp.expect('G3e audit row written',
    (select count(*)::text from public.audit_log where action = 'auto_protect' and entity_id = 'a8000000-0000-0000-0000-0000000000f1'), '1');

  -- GREATEST: a lower target never decreases the reservation
  r := pg_temp.val_as('service_role', null, format(ap, 'a8000000-0000-0000-0000-0000000000f1', 'a8000000-0000-0000-0000-0000000000c1', 100000));
  perform pg_temp.expect('G3f never decreases', pg_temp.reserved('a8000000-0000-0000-0000-0000000000f1')::text, '600000');

  -- the cap is shared with other occurrences on the same account
  s0 := pg_temp.snap();
  r := pg_temp.val_as('service_role', null, format(ap, 'a8000000-0000-0000-0000-0000000000f2', 'a8000000-0000-0000-0000-0000000000c2', 400001));
  if r not like '%not_affordable%' then raise exception 'G3g FAIL: cross-occurrence cap not applied: %', r; end if;
  perform pg_temp.expect('G3h unchanged', pg_temp.snap(), s0);

  -- ineligible: skipped / paid occurrence -> skipped, nothing changes
  s0 := pg_temp.snap();
  r := pg_temp.val_as('service_role', null, format(ap, 'a8000000-0000-0000-0000-0000000000f5', 'a8000000-0000-0000-0000-0000000000c1', 100000));
  if r not like '%"skipped" : true%' then raise exception 'G3i FAIL: skipped occurrence reserved: %', r; end if;
  r := pg_temp.val_as('service_role', null, format(ap, 'a8000000-0000-0000-0000-0000000000f4', 'a8000000-0000-0000-0000-0000000000c1', 100000));
  if r not like '%"skipped" : true%' then raise exception 'G3j FAIL: paid occurrence reserved: %', r; end if;
  perform pg_temp.expect('G3k unchanged', pg_temp.snap(), s0);

  -- who may call it: only service_role
  perform pg_temp.expect('G3l authenticated cannot call', pg_temp.try_as('authenticated', '88888888-aaaa-aaaa-aaaa-888888888888',
    format('select ' || regexp_replace(ap, '^select ', ''), 'a8000000-0000-0000-0000-0000000000f2', 'a8000000-0000-0000-0000-0000000000c2', 1000)), 'err:42501');
  perform pg_temp.expect('G3m anon cannot call', pg_temp.try_as('anon', null,
    format('select ' || regexp_replace(ap, '^select ', ''), 'a8000000-0000-0000-0000-0000000000f2', 'a8000000-0000-0000-0000-0000000000c2', 1000)), 'err:42501');
  perform pg_temp.expect('G3n state unchanged', pg_temp.snap(), s0);
  perform pg_temp.reset_reservations();
end $$;

-- ── G4: confirm_command ────────────────────────────────────────────────────────
do $$
declare
  v_id uuid; s0 text;
  cc text := $q$select public.confirm_command('88888888-aaaa-aaaa-aaaa-888888888888', %L, 'mcp')$q$;
  create_payload text := '{"name":"G4 Create","amountMinor":5000000,"paymentFrequency":"monthly","nextPaymentDate":"2027-03-01","initialOccurrenceDate":"2027-03-01","reserveAccountId":"a8000000-0000-0000-0000-0000000000a1","alreadyReservedMinor":%s,"currency":"INR"}';
begin
  v_id := pg_temp.new_confirmation('createCommitment', format(create_payload, 1500000)::jsonb);
  s0 := pg_temp.snap();
  perform pg_temp.expect('G4a createCommitment over balance', pg_temp.as_a(format(cc, v_id)), 'err:P0007');
  perform pg_temp.expect('G4b nothing changed', pg_temp.snap(), s0);
  perform pg_temp.expect('G4c commitment not created', (select count(*)::text from public.planned_commitments where name = 'G4 Create'), '0');
  perform pg_temp.expect('G4d confirmation still pending', (select status::text from public.pending_confirmations where id = v_id), 'pending');

  v_id := pg_temp.new_confirmation('createCommitment', format(create_payload, 500000)::jsonb);
  perform pg_temp.expect('G4e createCommitment within balance', pg_temp.as_a(format(cc, v_id)), 'ok');
  perform pg_temp.expect('G4f reserved landed',
    (select o.reserved_minor::text from public.planned_commitment_occurrences o join public.planned_commitments c on c.id = o.commitment_id where c.name = 'G4 Create'), '500000');

  v_id := pg_temp.new_confirmation('reserveOccurrence', '{"occurrenceId":"a8000000-0000-0000-0000-0000000000f2","additionalMinor":500001}'::jsonb);
  s0 := pg_temp.snap();
  perform pg_temp.expect('G4g reserveOccurrence over balance', pg_temp.as_a(format(cc, v_id)), 'err:P0007');
  perform pg_temp.expect('G4h unchanged', pg_temp.snap(), s0);
  v_id := pg_temp.new_confirmation('reserveOccurrence', '{"occurrenceId":"a8000000-0000-0000-0000-0000000000f2","additionalMinor":500000}'::jsonb);
  perform pg_temp.expect('G4i reserveOccurrence exact fit', pg_temp.as_a(format(cc, v_id)), 'ok');

  -- ineligible occurrence: paid
  v_id := pg_temp.new_confirmation('reserveOccurrence', '{"occurrenceId":"a8000000-0000-0000-0000-0000000000f4","additionalMinor":1}'::jsonb);
  s0 := pg_temp.snap();
  perform pg_temp.expect('G4j reserveOccurrence on paid', pg_temp.as_a(format(cc, v_id)), 'err:P0001');
  perform pg_temp.expect('G4k unchanged', pg_temp.snap(), s0);
  perform pg_temp.reset_reservations();
end $$;

-- ── G5: re-pointing / un-deleting a commitment ─────────────────────────────────
do $$
declare rp text := $q$update public.planned_commitments set reserve_account_id = %L where id = 'a8000000-0000-0000-0000-0000000000c2'$q$;
begin
  set local session_replication_role = replica;
  update public.planned_commitment_occurrences set reserved_minor = 300000 where id = 'a8000000-0000-0000-0000-0000000000f2';
  set local session_replication_role = origin;

  perform pg_temp.expect_rejected('G5a re-point reserved 300k onto a 100k account', format(rp, 'a8000000-0000-0000-0000-0000000000a2'), 'err:P0007');
  perform pg_temp.expect_rejected('G5b re-point onto a deleted account', format(rp, 'a8000000-0000-0000-0000-0000000000a3'), 'err:P0008');
  perform pg_temp.expect_rejected('G5c re-point onto another user''s account', format(rp, 'b9000000-0000-0000-0000-0000000000b1'), 'err:P0008');

  -- other reservations on the target count: A2 holds 80k from C3, so 300k never fits; 20k does
  set local session_replication_role = replica;
  update public.planned_commitment_occurrences set reserved_minor = 80000 where id = 'a8000000-0000-0000-0000-0000000000f3';
  update public.planned_commitment_occurrences set reserved_minor = 21000 where id = 'a8000000-0000-0000-0000-0000000000f2';
  set local session_replication_role = origin;
  perform pg_temp.expect_rejected('G5d target already holds 80k: 21k does not fit in 100k', format(rp, 'a8000000-0000-0000-0000-0000000000a2'), 'err:P0007');
  set local session_replication_role = replica;
  update public.planned_commitment_occurrences set reserved_minor = 20000 where id = 'a8000000-0000-0000-0000-0000000000f2';
  set local session_replication_role = origin;
  perform pg_temp.expect('G5e affordable re-point allowed', pg_temp.as_a(format(rp, 'a8000000-0000-0000-0000-0000000000a2')), 'ok');
  perform pg_temp.expect('G5f commitment moved', (select reserve_account_id::text from public.planned_commitments where id = 'a8000000-0000-0000-0000-0000000000c2'), 'a8000000-0000-0000-0000-0000000000a2');

  -- a commitment with nothing reserved can still be re-pointed to an own account; a foreign one hits the ownership FK
  perform pg_temp.reset_reservations();
  perform pg_temp.expect('G5g re-point with no reservation', pg_temp.as_a(format(rp, 'a8000000-0000-0000-0000-0000000000a1')), 'ok');
  perform pg_temp.expect_rejected('G5h foreign account (nothing reserved): ownership FK', format(rp, 'b9000000-0000-0000-0000-0000000000b1'), 'err:23503');

  -- un-delete re-validates: delete C2 holding 300k, drain the account, un-delete
  set local session_replication_role = replica;
  update public.planned_commitment_occurrences set reserved_minor = 300000 where id = 'a8000000-0000-0000-0000-0000000000f2';
  update public.planned_commitments set deleted_at = now() where id = 'a8000000-0000-0000-0000-0000000000c2';
  update public.accounts set balance_minor = 100 where id = 'a8000000-0000-0000-0000-0000000000a1';
  set local session_replication_role = origin;
  perform pg_temp.expect_rejected('G5i un-delete into an account that cannot cover it',
    $q$update public.planned_commitments set deleted_at = null where id = 'a8000000-0000-0000-0000-0000000000c2'$q$, 'err:P0007');
  set local session_replication_role = replica;
  update public.accounts set balance_minor = 1000000 where id = 'a8000000-0000-0000-0000-0000000000a1';
  set local session_replication_role = origin;
  perform pg_temp.expect('G5j un-delete when affordable', pg_temp.as_a($q$update public.planned_commitments set deleted_at = null where id = 'a8000000-0000-0000-0000-0000000000c2'$q$), 'ok');
  perform pg_temp.reset_reservations();
end $$;

-- ── G6: cross-user parent, moving a reservation ────────────────────────────────
do $$
begin
  perform pg_temp.expect_rejected('G6a occurrence under another user''s commitment (reserved 0)',
    $q$insert into public.planned_commitment_occurrences (commitment_id, user_id, due_date, amount_minor, reserved_minor)
       values ('b9000000-0000-0000-0000-0000000000c1','88888888-aaaa-aaaa-aaaa-888888888888', current_date + 9, 100, 0)$q$, 'err:23503');
  perform pg_temp.expect_rejected('G6b occurrence under another user''s commitment (reserved > 0)',
    $q$insert into public.planned_commitment_occurrences (commitment_id, user_id, due_date, amount_minor, reserved_minor)
       values ('b9000000-0000-0000-0000-0000000000c1','88888888-aaaa-aaaa-aaaa-888888888888', current_date + 9, 100, 50)$q$, 'err:P0002');
  perform pg_temp.expect_rejected('G6c forged owner on a foreign commitment',
    $q$insert into public.planned_commitment_occurrences (commitment_id, user_id, due_date, amount_minor, reserved_minor)
       values ('b9000000-0000-0000-0000-0000000000c1','99999999-bbbb-bbbb-bbbb-999999999999', current_date + 9, 100, 0)$q$, 'err:42501');
  -- move an own reservation to a commitment on a poorer account: re-checked
  set local session_replication_role = replica;
  update public.planned_commitment_occurrences set reserved_minor = 600000 where id = 'a8000000-0000-0000-0000-0000000000f1';
  set local session_replication_role = origin;
  perform pg_temp.expect_rejected('G6d move 600k reservation to a commitment on a 100k account',
    $q$update public.planned_commitment_occurrences set commitment_id = 'a8000000-0000-0000-0000-0000000000c3' where id = 'a8000000-0000-0000-0000-0000000000f1'$q$, 'err:P0007');
  perform pg_temp.expect_rejected('G6e move an own occurrence under a foreign commitment',
    $q$update public.planned_commitment_occurrences set commitment_id = 'b9000000-0000-0000-0000-0000000000c1' where id = 'a8000000-0000-0000-0000-0000000000f1'$q$, 'err:P0002');
  perform pg_temp.reset_reservations();
end $$;

-- ── G7: ineligible occurrences cannot receive reservations ─────────────────────
do $$
declare rsv text := $q$select public.reserve_commitment_occurrence('88888888-aaaa-aaaa-aaaa-888888888888', %L, 1000)$q$;
begin
  perform pg_temp.expect_rejected('G7a paid',    format(rsv, 'a8000000-0000-0000-0000-0000000000f4'), 'err:P0002');
  perform pg_temp.expect_rejected('G7b skipped', format(rsv, 'a8000000-0000-0000-0000-0000000000f5'), 'err:P0002');
  perform pg_temp.expect_rejected('G7c occurrence of a deleted commitment', format(rsv, 'a8000000-0000-0000-0000-0000000000f6'), 'err:P0002');
  perform pg_temp.expect_rejected('G7d another user''s occurrence', format(rsv, 'b9000000-0000-0000-0000-0000000000f1'), 'err:P0002');
  -- the guard itself (any writer): increase on an occurrence whose commitment is deleted
  set local session_replication_role = origin;
  perform pg_temp.expect_rejected('G7e guard: deleted commitment, direct write',
    $q$update public.planned_commitment_occurrences set reserved_minor = 1000 where id = 'a8000000-0000-0000-0000-0000000000f6'$q$, 'err:P0002');
  -- card-bill commitments (no reserve account) are not guarded and stay clampable
  perform pg_temp.expect('G7f card-bill commitment reserve works',
    pg_temp.as_a(format(rsv, 'a8000000-0000-0000-0000-0000000000f7')), 'ok');
  perform pg_temp.reset_reservations();
end $$;

-- ── G8: unprotect_commitment_occurrence ────────────────────────────────────────
do $$
declare
  up text := $q$select public.unprotect_commitment_occurrence(%L, 'a8000000-0000-0000-0000-0000000000f1', %s)$q$;
  uid text := '88888888-aaaa-aaaa-aaaa-888888888888';
  r text; s0 text;
begin
  set local session_replication_role = replica;
  update public.planned_commitment_occurrences set reserved_minor = 500000 where id = 'a8000000-0000-0000-0000-0000000000f1';
  set local session_replication_role = origin;

  s0 := pg_temp.snap();
  perform pg_temp.expect('G8a anon denied', pg_temp.try_as('anon', null, format(up, uid, 1000)), 'err:42501');
  perform pg_temp.expect('G8b service_role denied', pg_temp.try_as('service_role', null, format(up, uid, 1000)), 'err:42501');
  perform pg_temp.expect('G8c no auth.uid()', pg_temp.try_as('authenticated', null, format(up, uid, 1000)), 'err:42501');
  perform pg_temp.expect('G8d spoofed p_user_id', pg_temp.as_a(format(up, '99999999-bbbb-bbbb-bbbb-999999999999', 1000)), 'err:P0000');
  perform pg_temp.expect('G8e null p_user_id', pg_temp.as_a('select public.unprotect_commitment_occurrence(null, ''a8000000-0000-0000-0000-0000000000f1'', 1000)'), 'err:P0000');
  perform pg_temp.expect('G8f zero amount', pg_temp.as_a(format(up, uid, 0)), 'err:P0001');
  perform pg_temp.expect('G8g negative amount', pg_temp.as_a(format(up, uid, -5)), 'err:P0001');
  perform pg_temp.expect('G8h another user''s occurrence',
    pg_temp.try_as('authenticated', '99999999-bbbb-bbbb-bbbb-999999999999',
      format('select public.unprotect_commitment_occurrence(%L, ''a8000000-0000-0000-0000-0000000000f1'', 1000)', '99999999-bbbb-bbbb-bbbb-999999999999')), 'err:P0002');
  perform pg_temp.expect('G8i paid occurrence', pg_temp.as_a($q$select public.unprotect_commitment_occurrence('88888888-aaaa-aaaa-aaaa-888888888888','a8000000-0000-0000-0000-0000000000f4',1)$q$), 'err:P0002');
  perform pg_temp.expect('G8j rejected calls changed nothing', pg_temp.snap(), s0);

  r := pg_temp.val_as('authenticated', uid, format(up, uid, 200000) || '::text');
  if r not like '%"reserved_minor": 300000%' or r not like '%"removed_minor": 200000%' then raise exception 'G8k FAIL: %', r; end if;
  perform pg_temp.expect('G8l reserved lowered', pg_temp.reserved('a8000000-0000-0000-0000-0000000000f1')::text, '300000');
  perform pg_temp.expect('G8m audit row', (select count(*)::text from public.audit_log where action = 'unprotect_occurrence' and entity_id = 'a8000000-0000-0000-0000-0000000000f1'), '1');

  r := pg_temp.val_as('authenticated', uid, format(up, uid, 9000000) || '::text');   -- more than is reserved: clamps to 0
  if r not like '%"reserved_minor": 0%' or r not like '%"removed_minor": 300000%' then raise exception 'G8n FAIL: clamp %', r; end if;
  s0 := pg_temp.snap();
  r := pg_temp.val_as('authenticated', uid, format(up, uid, 10) || '::text');          -- nothing left: no-op, no audit row
  if r not like '%"removed_minor": 0%' then raise exception 'G8o FAIL: %', r; end if;
  perform pg_temp.expect('G8p nothing-to-remove changed nothing', pg_temp.snap(), s0);
end $$;

-- ── G9: reservations are not spending; G10: other users do not count ───────────
do $$
begin
  perform pg_temp.expect('G9a balances never changed',
    (select string_agg(balance_minor::text, ',' order by id) from public.accounts where user_id = '88888888-aaaa-aaaa-aaaa-888888888888'),
    '1000000,100000,1000000');
  perform pg_temp.expect('G9b no transactions were created', (select count(*)::text from public.transactions where user_id in ('88888888-aaaa-aaaa-aaaa-888888888888','99999999-bbbb-bbbb-bbbb-999999999999')), '0');

  -- user B reserving a lot on B's own account has no effect on A's headroom
  set local session_replication_role = replica;
  update public.planned_commitment_occurrences set reserved_minor = 400000 where id = 'b9000000-0000-0000-0000-0000000000f1';
  set local session_replication_role = origin;
  perform pg_temp.expect('G10 A can still use the whole 1,000,000',
    pg_temp.as_a($q$update public.planned_commitment_occurrences set reserved_minor = 1000000 where id = 'a8000000-0000-0000-0000-0000000000f1'$q$), 'ok');
end $$;

-- ── G11: Smart Save pool counts; G12: ineligible occurrences' stale reservations do not ─────
do $$
declare upd text := $q$update public.planned_commitment_occurrences set reserved_minor = %s where id = 'a8000000-0000-0000-0000-0000000000f1'$q$;
begin
  perform pg_temp.reset_reservations();
  insert into public.smart_save_pools (user_id, currency, total_captured_minor, total_released_minor, total_reversed_minor)
  values ('88888888-aaaa-aaaa-aaaa-888888888888', 'INR', 800000, 50000, 50000);          -- 700,000 available in the pool
  perform pg_temp.expect_rejected('G11a pool 700k + reservation 300,001 > 1,000,000', format(upd, 300001), 'err:P0007');
  perform pg_temp.expect('G11b pool 700k + reservation 300k fits exactly', pg_temp.as_a(format(upd, 300000)), 'ok');
  delete from public.smart_save_pools where user_id = '88888888-aaaa-aaaa-aaaa-888888888888';
  perform pg_temp.reset_reservations();

  -- stale reservations on skipped / paid occurrences and on a deleted commitment are not "held": they must not block
  set local session_replication_role = replica;
  update public.planned_commitment_occurrences set reserved_minor = 900000 where id in
    ('a8000000-0000-0000-0000-0000000000f5', 'a8000000-0000-0000-0000-0000000000f4');
  update public.planned_commitment_occurrences set reserved_minor = 500000 where id = 'a8000000-0000-0000-0000-0000000000f6';  -- deleted commitment (amount 500,000)
  set local session_replication_role = origin;
  perform pg_temp.expect('G12a stale reservations on skipped/paid/deleted-commitment rows do not count',
    pg_temp.as_a(format(upd, 1000000)), 'ok');
  perform pg_temp.reset_reservations();
end $$;

-- ── G13: gaps found by the independent QA review (Prompt 7) ────────────────────
do $$
declare
  a1 constant text := 'a8000000-0000-0000-0000-0000000000a1';
  up text := $q$update public.planned_commitment_occurrences set reserved_minor = %s where id = '%s'$q$;
begin
  -- G13a un-skip / un-pay must re-validate: a skipped row holds a stale 900,000, an upcoming row holds 500,000;
  -- making the skipped row upcoming again would put 1,400,000 on a 1,000,000 account.
  perform pg_temp.reset_reservations();
  set local session_replication_role = replica;
  update public.planned_commitment_occurrences set reserved_minor = 900000 where id = 'a8000000-0000-0000-0000-0000000000f5';
  update public.planned_commitment_occurrences set reserved_minor = 900000 where id = 'a8000000-0000-0000-0000-0000000000f4';
  set local session_replication_role = origin;
  perform pg_temp.expect('G13a0 an upcoming 500,000 fits (stale skipped/paid rows ignored)',
    pg_temp.as_a(format(up, 500000, 'a8000000-0000-0000-0000-0000000000f1')), 'ok');
  perform pg_temp.expect_rejected('G13a1 un-skip a row holding a stale 900,000 -> P0007',
    $q$update public.planned_commitment_occurrences set status = 'upcoming' where id = 'a8000000-0000-0000-0000-0000000000f5'$q$, 'err:P0007');
  perform pg_temp.expect_rejected('G13a2 un-pay a row holding a stale 900,000 -> P0007',
    $q$update public.planned_commitment_occurrences set status = 'upcoming' where id = 'a8000000-0000-0000-0000-0000000000f4'$q$, 'err:P0007');

  -- G13b re-pointing to an account in another currency is refused (P0003), nothing re-pointed
  perform pg_temp.reset_reservations();
  insert into public.accounts (id, user_id, type, name, currency, balance_minor)
  values ('a8000000-0000-0000-0000-0000000000a4', '88888888-aaaa-aaaa-aaaa-888888888888', 'bank', 'A4 USD', 'USD', 9000000);
  perform pg_temp.expect('G13b0 reserve 50,000 on C3 (A2, INR)', pg_temp.as_a(format(up, 50000, 'a8000000-0000-0000-0000-0000000000f3')), 'ok');
  perform pg_temp.expect_rejected('G13b1 re-point a reserving INR commitment to a USD account -> P0003',
    $q$update public.planned_commitments set reserve_account_id = 'a8000000-0000-0000-0000-0000000000a4' where id = 'a8000000-0000-0000-0000-0000000000c3'$q$, 'err:P0003');

  -- G13c/d/e multi-row statements are evaluated row by row and are atomic: the second row overflows, nothing applies
  perform pg_temp.reset_reservations();
  perform pg_temp.expect_rejected('G13c multi-row UPDATE (2 x 700,000 on A1) -> P0007, no partial apply',
    $q$update public.planned_commitment_occurrences set reserved_minor = 700000
        where id in ('a8000000-0000-0000-0000-0000000000f1', 'a8000000-0000-0000-0000-0000000000f2')$q$, 'err:P0007');
  perform pg_temp.expect_rejected('G13d UPDATE ... FROM (2 x 700,000 on A1) -> P0007, no partial apply',
    $q$update public.planned_commitment_occurrences o set reserved_minor = 700000 from public.planned_commitments c
        where c.id = o.commitment_id and c.reserve_account_id = 'a8000000-0000-0000-0000-0000000000a1'
          and o.id in ('a8000000-0000-0000-0000-0000000000f1', 'a8000000-0000-0000-0000-0000000000f2')$q$, 'err:P0007');
  perform pg_temp.expect_rejected('G13e INSERT ... SELECT (2 x 700,000 on A1) -> P0007, no partial insert',
    $q$insert into public.planned_commitment_occurrences (commitment_id, user_id, due_date, amount_minor, reserved_minor, status)
        select commitment_id, user_id, due_date + 200, 3000000, 700000, 'upcoming'
          from public.planned_commitment_occurrences
         where id in ('a8000000-0000-0000-0000-0000000000f1', 'a8000000-0000-0000-0000-0000000000f2')$q$, 'err:P0007');
  perform pg_temp.expect('G13f multi-row statement that fits (2 x 400,000) applies to both rows',
    pg_temp.as_a($q$update public.planned_commitment_occurrences set reserved_minor = 400000
        where id in ('a8000000-0000-0000-0000-0000000000f1', 'a8000000-0000-0000-0000-0000000000f2')$q$), 'ok');
  perform pg_temp.expect('G13g ... and both rows hold 400,000',
    (select string_agg(reserved_minor::text, ',' order by id) from public.planned_commitment_occurrences
      where id in ('a8000000-0000-0000-0000-0000000000f1', 'a8000000-0000-0000-0000-0000000000f2')), '400000,400000');
  perform pg_temp.reset_reservations();
end $$;

do $$ begin raise notice 'reservation_integrity_boundary: ALL PASS'; end $$;
rollback;
