-- H2 confirmation-boundary regression assertions.
--
-- Run through supabase/tests/mcp_confirmation_hardening.sh, which wraps this
-- file in BEGIN/ROLLBACK and applies the H2 migration first. Nothing persists.
--
-- Fixtures use reserved UUIDs and a rollback-only transaction.

-- ── Fixtures ───────────────────────────────────────────────────────────────

-- Reserved ids must not already exist: leaked fixtures would make the
-- on-conflict inserts silently stale.
do $$
begin
  if exists (select 1 from auth.users where id in ('99990005-0000-0000-0000-00000000000a','99990005-0000-0000-0000-00000000000b')) then
    raise exception 'reserved fixture ids already exist; clean them up before running';
  end if;
end $$;

insert into auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at, raw_app_meta_data, raw_user_meta_data)
values
  ('99990005-0000-0000-0000-00000000000a','00000000-0000-0000-0000-000000000000','authenticated','authenticated','mcp-a@test.local','x', now(), now(), now(), '{}', '{}'),
  ('99990005-0000-0000-0000-00000000000b','00000000-0000-0000-0000-000000000000','authenticated','authenticated','mcp-b@test.local','x', now(), now(), now(), '{}', '{}')
on conflict (id) do nothing;

insert into profiles (user_id, display_name) values
  ('99990005-0000-0000-0000-00000000000a','MCP A'),
  ('99990005-0000-0000-0000-00000000000b','MCP B')
on conflict (user_id) do nothing;

insert into accounts (id, user_id, type, name, currency, balance_minor) values
  ('99990005-1000-0000-0000-0000000000a1','99990005-0000-0000-0000-00000000000a','bank','A Bank','INR',1000000),
  ('99990005-1000-0000-0000-0000000000a2','99990005-0000-0000-0000-00000000000a','bank','A Savings','INR',0),
  ('99990005-1000-0000-0000-0000000000a3','99990005-0000-0000-0000-00000000000a','bank','A USD','USD',0),
  ('99990005-1000-0000-0000-0000000000b1','99990005-0000-0000-0000-00000000000b','bank','B Bank','INR',1000000)
on conflict (id) do nothing;

insert into mcp_sessions (id, user_id, client_name, token_hash, scopes, expires_at) values
  ('99990005-2000-0000-0000-0000000000a1','99990005-0000-0000-0000-00000000000a','MCP A','hash-a1',array['write'], now() + interval '1 day'),
  ('99990005-2000-0000-0000-0000000000a2','99990005-0000-0000-0000-00000000000a','MCP A2','hash-a2',array['write'], now() + interval '1 day'),
  ('99990005-2000-0000-0000-0000000000b1','99990005-0000-0000-0000-00000000000b','MCP B','hash-b1',array['write'], now() + interval '1 day')
on conflict (id) do nothing;

insert into pending_confirmations (id, user_id, source, command_type, payload, preview, expires_at)
select v.id, v.user_id, 'mcp', 'transfer',
       jsonb_build_object('fromAccountId', v.from_id, 'toAccountId', v.to_id, 'amountMinor', 50000,
                          'occurredAt', '2026-12-16T10:00:00+05:30', 'description', 'Test transfer'),
       '{}', now() + interval '1 hour'
from (values
  ('99990005-3000-0000-0000-0000000000a1'::uuid,'99990005-0000-0000-0000-00000000000a'::uuid,'99990005-1000-0000-0000-0000000000a1'::uuid,'99990005-1000-0000-0000-0000000000a2'::uuid),
  ('99990005-3000-0000-0000-0000000000a2'::uuid,'99990005-0000-0000-0000-00000000000a'::uuid,'99990005-1000-0000-0000-0000000000a1'::uuid,'99990005-1000-0000-0000-0000000000a2'::uuid),
  ('99990005-3000-0000-0000-0000000000a3'::uuid,'99990005-0000-0000-0000-00000000000a'::uuid,'99990005-1000-0000-0000-0000000000a1'::uuid,'99990005-1000-0000-0000-0000000000a2'::uuid),
  ('99990005-3000-0000-0000-0000000000a4'::uuid,'99990005-0000-0000-0000-00000000000a'::uuid,'99990005-1000-0000-0000-0000000000a1'::uuid,'99990005-1000-0000-0000-0000000000a2'::uuid),
  ('99990005-3000-0000-0000-0000000000b1'::uuid,'99990005-0000-0000-0000-00000000000b'::uuid,'99990005-1000-0000-0000-0000000000b1'::uuid,'99990005-1000-0000-0000-0000000000b1'::uuid)
) as v(id, user_id, from_id, to_id)
on conflict (id) do nothing;

-- Local schema drift: some environments have an out-of-band
-- pending_confirmations.session_id column plus two triggers,
-- guard_mcp_transfer_approval_session (requires
-- mcp_transfer_approvals.session_id to match it) and
-- guard_pending_confirmation_update (blocks client rewrites of a pending row).
-- None exist in this repository's migrations. The fixture adapts only where
-- the objects exist; a repo-only DB is unaffected and the checks below skip
-- explicitly rather than fail for the wrong reason.
do $$
declare v_has_column boolean;
begin
  select exists (
    select 1 from information_schema.columns
     where table_schema='public' and table_name='pending_confirmations' and column_name='session_id'
  ) into v_has_column;
  if v_has_column then
    update public.pending_confirmations set session_id = '99990005-2000-0000-0000-0000000000a1'
     where id in ('99990005-3000-0000-0000-0000000000a1','99990005-3000-0000-0000-0000000000a2','99990005-3000-0000-0000-0000000000a4')
       and command_type = 'transfer';
    update public.pending_confirmations set session_id = '99990005-2000-0000-0000-0000000000b1'
     where id = '99990005-3000-0000-0000-0000000000b1';
  end if;
end $$;

-- ── Approval RPC: negative cases ─────────────────────────────────────────

-- The approval must be created by the session's owner for the exact payload.
set local role authenticated;
set local request.jwt.claims = '{"sub":"99990005-0000-0000-0000-00000000000a","role":"authenticated"}';
do $$
declare v_msg text; v_payload jsonb;
begin
  select payload into v_payload from public.pending_confirmations where id = '99990005-3000-0000-0000-0000000000a3';

  -- Another user's session cannot be approved.
  begin
    perform public.approve_mcp_transfer('99990005-3000-0000-0000-0000000000b1','99990005-2000-0000-0000-0000000000b1', v_payload);
    v_msg := 'ACCEPTED';
  exception when others then v_msg := sqlerrm;
  end;
  if v_msg <> 'mcp_session_not_authorized' then raise exception 'FAILED non-owner approve: %', v_msg; end if;
  raise notice 'PASS: a non-owner cannot approve another user''s session';

  -- The approved payload must be the stored one.
  begin
    perform public.approve_mcp_transfer('99990005-3000-0000-0000-0000000000a3','99990005-2000-0000-0000-0000000000a1',
      jsonb_set(v_payload,'{amountMinor}','1'::jsonb));
    v_msg := 'ACCEPTED';
  exception when others then v_msg := sqlerrm;
  end;
  if v_msg <> 'proposal_changed' then raise exception 'FAILED wrong-payload approve: %', v_msg; end if;
  raise notice 'PASS: approval rejects a payload the user did not see';
end $$;
reset role;

-- ── Payload-alteration matrix ──────────────────────────────────────────────

-- Approve conf a2 as its owner.
set local role authenticated;
set local request.jwt.claims = '{"sub":"99990005-0000-0000-0000-00000000000a","role":"authenticated"}';
do $$
declare v jsonb;
begin
  select payload into v from public.pending_confirmations where id = '99990005-3000-0000-0000-0000000000a2';
  perform public.approve_mcp_transfer('99990005-3000-0000-0000-0000000000a2','99990005-2000-0000-0000-0000000000a1', v);
  raise notice 'PASS: owner approved the exact payload';
end $$;
reset role;

set local request.jwt.claims = '';
do $$
declare
  v_original jsonb;
  v_case record;
  v_msg text;
  v_state text;
  v_from text := '99990005-1000-0000-0000-0000000000a1';
  v_to text := '99990005-1000-0000-0000-0000000000a2';
  v_alt_from text := '99990005-1000-0000-0000-0000000000a2';
  v_alt_to text := '99990005-1000-0000-0000-0000000000a3';
begin
  select payload into v_original from public.pending_confirmations where id = '99990005-3000-0000-0000-0000000000a2';

  -- A model-facing service_role caller cannot rewrite a pending proposal when
  -- the (out-of-band) immutability trigger exists. On a repo-only DB there is
  -- no such trigger, so the check is skipped explicitly.
  if exists (
    select 1 from pg_trigger
     where tgrelid = 'public.pending_confirmations'::regclass
       and tgname = 'guard_pending_confirmation_update'
  ) then
    perform set_config('role','service_role', true);
    begin
      update public.pending_confirmations set payload = jsonb_set(v_original, '{amountMinor}', '1'::jsonb)
       where id = '99990005-3000-0000-0000-0000000000a2';
      v_msg := 'ALLOWED'; v_state := '00000';
    exception when others then v_msg := sqlerrm; v_state := sqlstate;
    end;
    perform set_config('role','postgres', true);
    if v_state <> '42501' then
      raise exception 'FAILED: service_role rewrote a pending payload (%/%)', v_msg, v_state;
    end if;
    raise notice 'PASS: service_role cannot rewrite a pending proposal (%)', v_msg;
  else
    raise notice 'SKIP: service_role rewrite assertion (no pending-confirmation immutability trigger in this DB)';
  end if;

  for v_case in
    select * from (values
      ('amount',   jsonb_set(v_original, '{amountMinor}', '999999'::jsonb), 'proposal_changed'),
      ('from',     jsonb_set(v_original, '{fromAccountId}', to_jsonb(v_alt_from)), 'proposal_changed'),
      ('to',       jsonb_set(v_original, '{toAccountId}', to_jsonb(v_alt_to)), 'proposal_changed'),
      ('occurredAt', jsonb_set(v_original, '{occurredAt}', '"2027-01-01T00:00:00+05:30"'::jsonb), 'proposal_changed'),
      ('description', jsonb_set(v_original, '{description}', '"Altered"'::jsonb), 'proposal_changed'),
      ('extra-key', v_original || '{"unexpected":true}'::jsonb, 'proposal_changed')
    ) as t(label, altered, expected)
  loop
    -- Simulate a payload that changed after approval by using the trusted owner;
    -- a client role is proven unable to do this above.
    update public.pending_confirmations set payload = v_case.altered where id = '99990005-3000-0000-0000-0000000000a2';
    perform set_config('role','service_role', true);
    begin
      perform public.confirm_approved_mcp_transfer('99990005-3000-0000-0000-0000000000a2','99990005-2000-0000-0000-0000000000a1');
      v_msg := 'ACCEPTED';
    exception when others then
      v_msg := sqlerrm;
    end;
    perform set_config('role','postgres', true);
    if v_msg = 'ACCEPTED' then raise exception 'SECURITY FAILURE: % alteration was accepted', v_case.label; end if;
    if v_msg <> v_case.expected then
      raise exception 'UNEXPECTED rejection for %: % (expected %)', v_case.label, v_msg, v_case.expected;
    end if;
    raise notice 'PASS: % alteration rejected (%)', v_case.label, v_msg;
    update public.pending_confirmations set payload = v_original where id = '99990005-3000-0000-0000-0000000000a2';
  end loop;

  -- Command type alteration.
  update public.pending_confirmations set command_type = 'createTransaction' where id = '99990005-3000-0000-0000-0000000000a2';
  perform set_config('role','service_role', true);
  begin
    perform public.confirm_approved_mcp_transfer('99990005-3000-0000-0000-0000000000a2','99990005-2000-0000-0000-0000000000a1');
    v_msg := 'ACCEPTED';
  exception when others then v_msg := sqlerrm;
  end;
  perform set_config('role','postgres', true);
  if v_msg = 'ACCEPTED' then raise exception 'SECURITY FAILURE: command-type alteration was accepted'; end if;
  if v_msg <> 'not_authorized' then raise exception 'UNEXPECTED command-type rejection: % (expected not_authorized)', v_msg; end if;
  raise notice 'PASS: command type alteration rejected (%)', v_msg;
  update public.pending_confirmations set command_type = 'transfer' where id = '99990005-3000-0000-0000-0000000000a2';

  -- The approval was not consumed by any failed attempt: it still confirms once.
  perform set_config('role','service_role', true);
  perform public.confirm_approved_mcp_transfer('99990005-3000-0000-0000-0000000000a2','99990005-2000-0000-0000-0000000000a1');
  perform set_config('role','postgres', true);
  raise notice 'PASS: approval remained valid after failed alterations';
end $$;
reset role;

-- ── Positive path, replay and atomic consumption ──────────────────────────

set local role authenticated;
set local request.jwt.claims = '{"sub":"99990005-0000-0000-0000-00000000000a","role":"authenticated"}';
do $$
declare v jsonb;
begin
  select payload into v from public.pending_confirmations where id = '99990005-3000-0000-0000-0000000000a1';
  perform public.approve_mcp_transfer('99990005-3000-0000-0000-0000000000a1','99990005-2000-0000-0000-0000000000a1', v);
end $$;
reset role;

set local request.jwt.claims = '';
set local role service_role;
do $$
declare v1 jsonb; v2 jsonb;
begin
  v1 := public.confirm_approved_mcp_transfer('99990005-3000-0000-0000-0000000000a1','99990005-2000-0000-0000-0000000000a1');
  if v1->'fromTransaction' is null or v1->'toTransaction' is null then raise exception 'FAILED: positive path returned no legs'; end if;
  raisE notice 'PASS: approved transfer executed once';
  v2 := public.confirm_approved_mcp_transfer('99990005-3000-0000-0000-0000000000a1','99990005-2000-0000-0000-0000000000a1');
  if v2 is distinct from v1 then raise exception 'FAILED: replay returned a different result'; end if;
  raise notice 'PASS: replay returned the stored result';
end $$;
reset role;

do $$
begin
  if (select count(*) from public.transactions where user_id = '99990005-0000-0000-0000-00000000000a' and transfer_pair_id is not null) <> 4 then
    raise exception 'FAILED: expected exactly 4 transfer legs (2 transfers), found %',
      (select count(*) from public.transactions where user_id = '99990005-0000-0000-0000-00000000000a' and transfer_pair_id is not null);
  end if;
  if (select count(*) from public.audit_log where user_id = '99990005-0000-0000-0000-00000000000a' and action = 'command_confirmed') <> 2 then
    raise exception 'FAILED: expected exactly 2 confirmation audit rows';
  end if;
  if (select balance_minor from public.accounts where id = '99990005-1000-0000-0000-0000000000a1') <> 900000 then
    raise exception 'FAILED: source balance was not debited exactly twice';
  end if;
  raise notice 'PASS: exactly two transfers, two audit rows, balances debited twice';
end $$;

-- ── Approval binding: session, user, missing metadata, expiry ─────────────

set local request.jwt.claims = '';
set local role service_role;
do $$
declare v_msg text;
begin
  -- Wrong session for the same user.
  begin
    perform public.confirm_approved_mcp_transfer('99990005-3000-0000-0000-0000000000a3','99990005-2000-0000-0000-0000000000a2');
    v_msg := 'ACCEPTED';
  exception when others then v_msg := sqlerrm;
  end;
  if v_msg <> 'human_approval_required' then raise exception 'FAILED: wrong session expected human_approval_required, got %', v_msg; end if;
  raise notice 'PASS: approval is bound to its session';

  -- No approval metadata at all.
  begin
    perform public.confirm_approved_mcp_transfer('99990005-3000-0000-0000-0000000000a3','99990005-2000-0000-0000-0000000000a1');
    v_msg := 'ACCEPTED';
  exception when others then v_msg := sqlerrm;
  end;
  if v_msg <> 'human_approval_required' then raise exception 'FAILED: missing approval expected human_approval_required, got %', v_msg; end if;
  raise notice 'PASS: missing approval metadata is rejected';
end $$;
reset role;

-- Approve a proposal for user B, then try to execute it with A's session.
set local role authenticated;
set local request.jwt.claims = '{"sub":"99990005-0000-0000-0000-00000000000b","role":"authenticated"}';
do $$
declare v jsonb;
begin
  select payload into v from public.pending_confirmations where id = '99990005-3000-0000-0000-0000000000b1';
  perform public.approve_mcp_transfer('99990005-3000-0000-0000-0000000000b1','99990005-2000-0000-0000-0000000000b1', v);
end $$;
reset role;

set local request.jwt.claims = '';
set local role service_role;
do $$
declare v_msg text;
begin
  begin
    perform public.confirm_approved_mcp_transfer('99990005-3000-0000-0000-0000000000b1','99990005-2000-0000-0000-0000000000a1');
    v_msg := 'ACCEPTED';
  exception when others then v_msg := sqlerrm;
  end;
  if v_msg <> 'confirmation_not_found' then raise exception 'FAILED: cross-user expected confirmation_not_found, got %', v_msg; end if;
  raise notice 'PASS: another user''s approval cannot authorize the command';
end $$;
reset role;

-- Expired approval.
set local role authenticated;
set local request.jwt.claims = '{"sub":"99990005-0000-0000-0000-00000000000a","role":"authenticated"}';
do $$
declare v jsonb;
begin
  select payload into v from public.pending_confirmations where id = '99990005-3000-0000-0000-0000000000a4';
  perform public.approve_mcp_transfer('99990005-3000-0000-0000-0000000000a4','99990005-2000-0000-0000-0000000000a1', v);
end $$;
reset role;

update public.mcp_transfer_approvals set expires_at = now() - interval '1 hour'
 where confirmation_id = '99990005-3000-0000-0000-0000000000a4';

set local request.jwt.claims = '';
set local role service_role;
do $$
declare v_msg text;
begin
  begin
    perform public.confirm_approved_mcp_transfer('99990005-3000-0000-0000-0000000000a4','99990005-2000-0000-0000-0000000000a1');
    v_msg := 'ACCEPTED';
  exception when others then v_msg := sqlerrm;
  end;
  if v_msg <> 'human_approval_expired' then raise exception 'FAILED: expired approval expected human_approval_expired, got %', v_msg; end if;
  raise notice 'PASS: expired approval is rejected';
end $$;
reset role;

-- ── Privilege assertions ──────────────────────────────────────────────────

do $$
begin
  if has_function_privilege('service_role','public.confirm_command(uuid,uuid,audit_actor)','EXECUTE') then
    raise exception 'FAILED: service_role can execute confirm_command';
  end if;
  if not has_function_privilege('service_role','public.confirm_approved_mcp_transfer(uuid,uuid)','EXECUTE') then
    raise exception 'FAILED: service_role lost the approved-transfer RPC';
  end if;
  if has_table_privilege('service_role','public.mcp_transfer_approvals','INSERT')
     or has_table_privilege('service_role','public.mcp_transfer_approvals','UPDATE')
     or has_table_privilege('service_role','public.mcp_transfer_approvals','DELETE')
     or has_table_privilege('authenticated','public.mcp_transfer_approvals','INSERT')
     or has_table_privilege('authenticated','public.mcp_transfer_approvals','UPDATE')
     or has_table_privilege('authenticated','public.mcp_transfer_approvals','DELETE') then
    raise exception 'FAILED: approval metadata is writable by a client role';
  end if;
  if not has_function_privilege('authenticated','public.confirm_command(uuid,uuid,audit_actor)','EXECUTE') then
    raise exception 'FAILED: the authenticated UI path lost EXECUTE on confirm_command';
  end if;
  raise notice 'PASS: grants match the human-approval contract';
end $$;
