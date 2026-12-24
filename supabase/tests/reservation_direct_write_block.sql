-- Regression tests for migration 20261222000016: API roles (anon, authenticated,
-- service_role) cannot write reserved_minor directly; every sanctioned writer still
-- works. Needs the 11-15 chain applied first.
--
--   D1  owner PATCH of reserved_minor (up, down) -> 42501, nothing changes
--   D2  owner INSERT of an occurrence with reserved_minor <> 0 -> 42501; reserved 0 is fine
--   D3  status-only updates by the owner still work (skip) and do not disturb reserved_minor
--   D4  service_role direct writes are blocked the same way
--   D5  the sanctioned writers still work and are still guarded: reserve RPC, unprotect
--       RPC, auto_protect (service_role), confirm_command createCommitment / reserveOccurrence
--   D6  legitimate payment flow: pay_commitment_occurrence_atomic marks the occurrence
--       paid, debits the account once, and creates the next occurrence with reserved 0
--   D7  the table owner (migrations, maintenance) is not blocked but is still guarded
--
-- One transaction, rolled back. Local database only:
--   docker exec -i supabase_db_spencare psql -U postgres -d postgres -v ON_ERROR_STOP=1 \
--     < supabase/tests/reservation_direct_write_block.sql
begin;

do $$
declare
  v_a uuid := 'aaaaaaaa-6666-6666-6666-aaaaaaaaaaaa';
begin
  insert into auth.users (id, email, raw_user_meta_data, email_confirmed_at, created_at, updated_at)
  values (v_a, 'p6-block-a@spencare.test', '{"display_name":"D A"}'::jsonb, now(), now(), now());
  insert into public.categories (id, user_id, name) values ('ca000000-0000-0000-0000-000000000001', v_a, 'D Bills');
  insert into public.accounts (id, user_id, type, name, currency, balance_minor) values
    ('da000000-0000-0000-0000-0000000000a1', v_a, 'bank', 'D1 1,000,000', 'INR', 1000000);
  insert into public.planned_commitments (id, user_id, name, amount_minor, currency, payment_frequency, next_payment_date, reserve_account_id, payment_account_id) values
    ('da000000-0000-0000-0000-0000000000c1', v_a, 'D C1', 300000, 'INR', 'monthly', current_date + 10, 'da000000-0000-0000-0000-0000000000a1', 'da000000-0000-0000-0000-0000000000a1');
  -- fixtures are written as the table owner (current_user = postgres): allowed by design (D7)
  insert into public.planned_commitment_occurrences (id, commitment_id, user_id, due_date, amount_minor, reserved_minor, status) values
    ('da000000-0000-0000-0000-0000000000f1', 'da000000-0000-0000-0000-0000000000c1', v_a, current_date + 10, 300000, 100000, 'upcoming'),
    ('da000000-0000-0000-0000-0000000000f2', 'da000000-0000-0000-0000-0000000000c1', v_a, current_date + 40, 300000, 0,      'upcoming');
end $$;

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
$$ select pg_temp.try_as('authenticated', 'aaaaaaaa-6666-6666-6666-aaaaaaaaaaaa', p_sql) $$;
create or replace function pg_temp.expect(p_label text, p_got text, p_want text) returns void language plpgsql as $$
begin
  if p_got is distinct from p_want then raise exception '% FAIL: expected %, got %', p_label, p_want, p_got; end if;
end $$;
create or replace function pg_temp.reserved(p_occ uuid) returns bigint language sql as
$$ select reserved_minor from public.planned_commitment_occurrences where id = p_occ $$;

-- ── D1 ─────────────────────────────────────────────────────────────────────────
do $$
begin
  perform pg_temp.expect('D1a PATCH up', pg_temp.as_a($q$update public.planned_commitment_occurrences set reserved_minor = 150000 where id = 'da000000-0000-0000-0000-0000000000f1'$q$), 'err:42501');
  perform pg_temp.expect('D1b PATCH down', pg_temp.as_a($q$update public.planned_commitment_occurrences set reserved_minor = 0 where id = 'da000000-0000-0000-0000-0000000000f1'$q$), 'err:42501');
  perform pg_temp.expect('D1c PATCH reserved together with another column',
    pg_temp.as_a($q$update public.planned_commitment_occurrences set reserved_minor = 1, status = 'upcoming' where id = 'da000000-0000-0000-0000-0000000000f1'$q$), 'err:42501');
  perform pg_temp.expect('D1d bulk PATCH of every own row', pg_temp.as_a($q$update public.planned_commitment_occurrences set reserved_minor = 5$q$), 'err:42501');
  perform pg_temp.expect('D1e unchanged', pg_temp.reserved('da000000-0000-0000-0000-0000000000f1')::text, '100000');
  perform pg_temp.expect('D1f writing the SAME value is not a change',
    pg_temp.as_a($q$update public.planned_commitment_occurrences set reserved_minor = 100000 where id = 'da000000-0000-0000-0000-0000000000f1'$q$), 'ok');
end $$;

-- ── D2 ─────────────────────────────────────────────────────────────────────────
do $$
begin
  perform pg_temp.expect('D2a INSERT reserved>0 (affordable!)',
    pg_temp.as_a($q$insert into public.planned_commitment_occurrences (commitment_id, user_id, due_date, amount_minor, reserved_minor)
      values ('da000000-0000-0000-0000-0000000000c1','aaaaaaaa-6666-6666-6666-aaaaaaaaaaaa', current_date + 70, 300000, 1)$q$), 'err:42501');
  perform pg_temp.expect('D2b INSERT reserved 0',
    pg_temp.as_a($q$insert into public.planned_commitment_occurrences (commitment_id, user_id, due_date, amount_minor, reserved_minor)
      values ('da000000-0000-0000-0000-0000000000c1','aaaaaaaa-6666-6666-6666-aaaaaaaaaaaa', current_date + 70, 300000, 0)$q$), 'ok');
  perform pg_temp.expect('D2c INSERT omitting reserved_minor (default 0)',
    pg_temp.as_a($q$insert into public.planned_commitment_occurrences (commitment_id, user_id, due_date, amount_minor)
      values ('da000000-0000-0000-0000-0000000000c1','aaaaaaaa-6666-6666-6666-aaaaaaaaaaaa', current_date + 71, 300000)$q$), 'ok');
  perform pg_temp.expect('D2d the rejected insert left no row',
    (select count(*)::text from public.planned_commitment_occurrences where due_date = current_date + 70 and reserved_minor <> 0), '0');
end $$;

-- ── D3 ─────────────────────────────────────────────────────────────────────────
do $$
begin
  perform pg_temp.expect('D3a owner skips an occurrence',
    pg_temp.as_a($q$update public.planned_commitment_occurrences set status = 'skipped' where id = 'da000000-0000-0000-0000-0000000000f2'$q$), 'ok');
  perform pg_temp.expect('D3b commitment edits (non-reserve columns) still work',
    pg_temp.as_a($q$update public.planned_commitments set name = 'D C1 renamed', notes = 'x' where id = 'da000000-0000-0000-0000-0000000000c1'$q$), 'ok');
  perform pg_temp.expect('D3c reserved untouched by status change', pg_temp.reserved('da000000-0000-0000-0000-0000000000f1')::text, '100000');
end $$;

-- ── D4 ─────────────────────────────────────────────────────────────────────────
do $$
begin
  perform pg_temp.expect('D4a service_role PATCH reserved',
    pg_temp.try_as('service_role', null, $q$update public.planned_commitment_occurrences set reserved_minor = 7 where id = 'da000000-0000-0000-0000-0000000000f1'$q$), 'err:42501');
  perform pg_temp.expect('D4b service_role INSERT reserved>0',
    pg_temp.try_as('service_role', null, $q$insert into public.planned_commitment_occurrences (commitment_id, user_id, due_date, amount_minor, reserved_minor)
      values ('da000000-0000-0000-0000-0000000000c1','aaaaaaaa-6666-6666-6666-aaaaaaaaaaaa', current_date + 90, 300000, 5)$q$), 'err:42501');
  perform pg_temp.expect('D4c service_role status update is fine',
    pg_temp.try_as('service_role', null, $q$update public.planned_commitment_occurrences set updated_at = now() where id = 'da000000-0000-0000-0000-0000000000f1'$q$), 'ok');
  -- anon holds a table UPDATE grant, but RLS (user_id = auth.uid()) matches no row, so
  -- the statement is a 0-row no-op (pre-existing grant; not part of this change).
  perform pg_temp.expect('D4d anon update matches no row',
    pg_temp.try_as('anon', null, $q$update public.planned_commitment_occurrences set reserved_minor = 7$q$), 'ok');
  perform pg_temp.expect('D4e unchanged', pg_temp.reserved('da000000-0000-0000-0000-0000000000f1')::text, '100000');
end $$;

-- ── D5 ─────────────────────────────────────────────────────────────────────────
do $$
declare r text;
begin
  perform pg_temp.expect('D5a reserve RPC',
    pg_temp.as_a($q$select public.reserve_commitment_occurrence('aaaaaaaa-6666-6666-6666-aaaaaaaaaaaa','da000000-0000-0000-0000-0000000000f1',50000)$q$), 'ok');
  perform pg_temp.expect('D5b ... landed', pg_temp.reserved('da000000-0000-0000-0000-0000000000f1')::text, '150000');
  perform pg_temp.expect('D5c unprotect RPC',
    pg_temp.as_a($q$select public.unprotect_commitment_occurrence('aaaaaaaa-6666-6666-6666-aaaaaaaaaaaa','da000000-0000-0000-0000-0000000000f1',100000)$q$), 'ok');
  perform pg_temp.expect('D5d ... landed', pg_temp.reserved('da000000-0000-0000-0000-0000000000f1')::text, '50000');
  perform pg_temp.expect('D5e auto_protect (service_role)',
    pg_temp.try_as('service_role', null, $q$select public.auto_protect_occurrence_atomic('aaaaaaaa-6666-6666-6666-aaaaaaaaaaaa','da000000-0000-0000-0000-0000000000f1','da000000-0000-0000-0000-0000000000c1',120000,50000)$q$), 'ok');
  perform pg_temp.expect('D5f ... landed', pg_temp.reserved('da000000-0000-0000-0000-0000000000f1')::text, '120000');

  insert into public.pending_confirmations (id, user_id, source, command_type, payload, preview, expires_at) values
    ('da000000-0000-0000-0000-0000000000d1', 'aaaaaaaa-6666-6666-6666-aaaaaaaaaaaa', 'mcp', 'reserveOccurrence',
     '{"occurrenceId":"da000000-0000-0000-0000-0000000000f1","additionalMinor":30000}'::jsonb, '{}'::jsonb, now() + interval '1 hour'),
    ('da000000-0000-0000-0000-0000000000d2', 'aaaaaaaa-6666-6666-6666-aaaaaaaaaaaa', 'mcp', 'createCommitment',
     '{"name":"D5 Create","amountMinor":300000,"paymentFrequency":"monthly","nextPaymentDate":"2027-03-01","initialOccurrenceDate":"2027-03-01","reserveAccountId":"da000000-0000-0000-0000-0000000000a1","alreadyReservedMinor":100000,"currency":"INR"}'::jsonb, '{}'::jsonb, now() + interval '1 hour');
  perform pg_temp.expect('D5g confirm_command reserveOccurrence',
    pg_temp.as_a($q$select public.confirm_command('aaaaaaaa-6666-6666-6666-aaaaaaaaaaaa','da000000-0000-0000-0000-0000000000d1','mcp')$q$), 'ok');
  perform pg_temp.expect('D5h ... landed', pg_temp.reserved('da000000-0000-0000-0000-0000000000f1')::text, '150000');
  perform pg_temp.expect('D5i confirm_command createCommitment',
    pg_temp.as_a($q$select public.confirm_command('aaaaaaaa-6666-6666-6666-aaaaaaaaaaaa','da000000-0000-0000-0000-0000000000d2','mcp')$q$), 'ok');
  perform pg_temp.expect('D5j ... landed',
    (select o.reserved_minor::text from public.planned_commitment_occurrences o join public.planned_commitments c on c.id = o.commitment_id where c.name = 'D5 Create'), '100000');
  -- the sanctioned door clamps to the occurrence amount ...
  perform pg_temp.expect('D5k reserve RPC clamps at the amount',
    pg_temp.as_a($q$select public.reserve_commitment_occurrence('aaaaaaaa-6666-6666-6666-aaaaaaaaaaaa','da000000-0000-0000-0000-0000000000f1',300000)$q$), 'ok');
  perform pg_temp.expect('D5l ... at 300,000', pg_temp.reserved('da000000-0000-0000-0000-0000000000f1')::text, '300000');
  -- ... and is still guarded after migration 16: drop the balance below what is reserved (400,000)
  update public.accounts set balance_minor = 350000 where id = 'da000000-0000-0000-0000-0000000000a1';
  perform pg_temp.expect('D5m RPC increase on an over-reserved account is refused',
    pg_temp.as_a(format($q$select public.reserve_commitment_occurrence('aaaaaaaa-6666-6666-6666-aaaaaaaaaaaa', %L, 1)$q$,
      (select o.id from public.planned_commitment_occurrences o join public.planned_commitments c on c.id = o.commitment_id where c.name = 'D5 Create'))), 'err:P0007');
end $$;

-- ── D6: payment flow ───────────────────────────────────────────────────────────
do $$
declare r text; v_txn_before bigint; v_bal_before bigint;
begin
  update public.accounts set balance_minor = 1000000 where id = 'da000000-0000-0000-0000-0000000000a1';
  select count(*) into v_txn_before from public.transactions where user_id = 'aaaaaaaa-6666-6666-6666-aaaaaaaaaaaa';
  r := pg_temp.as_a($q$select public.pay_commitment_occurrence_atomic('aaaaaaaa-6666-6666-6666-aaaaaaaaaaaa','da000000-0000-0000-0000-0000000000f1','da000000-0000-0000-0000-0000000000c1','da000000-0000-0000-0000-0000000000a1','ca000000-0000-0000-0000-000000000001', 300000, 'D C1', current_date, current_date + 100)$q$);
  perform pg_temp.expect('D6a pay succeeds', r, 'ok');
  perform pg_temp.expect('D6b occurrence is paid',
    (select status::text from public.planned_commitment_occurrences where id = 'da000000-0000-0000-0000-0000000000f1'), 'paid');
  perform pg_temp.expect('D6c exactly one expense, account debited once',
    (select count(*)::text || ':' || coalesce(sum(amount_minor), 0)::text from public.transactions where user_id = 'aaaaaaaa-6666-6666-6666-aaaaaaaaaaaa'), '1:300000');
  perform pg_temp.expect('D6d balance debited', (select balance_minor::text from public.accounts where id = 'da000000-0000-0000-0000-0000000000a1'), '700000');
  perform pg_temp.expect('D6e next occurrence created with reserved 0',
    (select o.reserved_minor::text from public.planned_commitment_occurrences o where o.commitment_id = 'da000000-0000-0000-0000-0000000000c1' and o.due_date = current_date + 100 and o.status = 'upcoming'), '0');
end $$;

-- ── D7: the table owner ────────────────────────────────────────────────────────
do $$
begin
  -- no role switch: current_user = postgres. Allowed to write, but never past the guard.
  begin
    update public.planned_commitment_occurrences set reserved_minor = 100000
     where commitment_id = 'da000000-0000-0000-0000-0000000000c1' and due_date = current_date + 100;   -- affordable: allowed
    update public.accounts set balance_minor = 1000 where id = 'da000000-0000-0000-0000-0000000000a1';
    update public.planned_commitment_occurrences set reserved_minor = 300000
     where commitment_id = 'da000000-0000-0000-0000-0000000000c1' and due_date = current_date + 100;
    raise exception 'D7 FAIL: owner write past the guard was accepted';
  exception when sqlstate 'P0007' then null;
  end;
end $$;

do $$ begin raise notice 'reservation_direct_write_block: ALL PASS'; end $$;
rollback;
