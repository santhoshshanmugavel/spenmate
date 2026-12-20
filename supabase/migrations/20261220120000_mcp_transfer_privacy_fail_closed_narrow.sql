-- Narrow corrective migration for SEC-14: approve_mcp_transfer privacy default.
--
-- Production was captured read-only on 20 Dec 2026:
--   body md5 fdf7b7877104a6df2ee2b533ceb4edf1, length 2460.
-- That body is byte-identical to the definition in
-- 20261210130000_lockdown_refund_cc_definer_routines.sql; migration
-- 20261218000001 was never applied to production.
--
-- This migration is generated FROM that exact production body. The only
-- change is:
--   coalesce(..., false) -> coalesce(..., true)
-- Signature, body, SECURITY DEFINER, search_path, audit behavior, exception
-- handling and ACL are otherwise unchanged.
--
-- Supersedes the stopped package 20261220000001, whose assumed pre-state did
-- not match production.
--
-- NOT YET APPLIED TO PRODUCTION. Owner authorization is required.
create or replace function public.approve_mcp_transfer(
  p_confirmation_id uuid, p_session_id uuid, p_expected_payload jsonb
) returns jsonb language plpgsql security definer
set search_path = public, pg_temp as $$
declare
  v_user uuid := auth.uid();
  v_session public.mcp_sessions;
  v_proposal public.pending_confirmations;
begin
  if v_user is null then raise exception 'not_authorized'; end if;
  select * into v_session from public.mcp_sessions
   where id = p_session_id and user_id = v_user for share;
  if not found or v_session.revoked_at is not null
     or (v_session.expires_at is not null and v_session.expires_at <= now())
     or not ('write' = any(v_session.scopes)) then
    raise exception 'mcp_session_not_authorized';
  end if;
  select * into v_proposal from public.pending_confirmations
   where id = p_confirmation_id and user_id = v_user for update;
  if not found then raise exception 'confirmation_not_found'; end if;
  if v_proposal.source <> 'mcp' or v_proposal.command_type <> 'transfer'
     or v_proposal.status <> 'pending' then raise exception 'confirmation_not_pending'; end if;
  if v_proposal.expires_at <= now() then raise exception 'confirmation_expired'; end if;
  if v_proposal.payload is distinct from p_expected_payload then
    raise exception 'proposal_changed';
  end if;
  if coalesce((select privacy_mode_enabled from public.profiles where user_id = v_user), true) then
    raise exception 'privacy_mode_enabled';
  end if;
  if not exists (
    select 1 from public.accounts
     where id = (v_proposal.payload->>'fromAccountId')::uuid
       and user_id = v_user and type in ('bank','cash')
       and not is_archived and deleted_at is null
  ) or not exists (
    select 1 from public.accounts
     where id = (v_proposal.payload->>'toAccountId')::uuid
       and user_id = v_user and type in ('bank','cash','credit_card')
       and not is_archived and deleted_at is null
  ) then raise exception 'account_not_eligible'; end if;

  insert into public.mcp_transfer_approvals
    (confirmation_id, session_id, user_id, approved_payload, approved_at, expires_at)
  values (v_proposal.id, v_session.id, v_user, v_proposal.payload, now(),
          least(v_proposal.expires_at, now() + interval '5 minutes'))
  on conflict (confirmation_id) do update
    set session_id = excluded.session_id, user_id = excluded.user_id,
        approved_payload = excluded.approved_payload, approved_at = excluded.approved_at,
        expires_at = excluded.expires_at
    where mcp_transfer_approvals.used_at is null;
  if not found then raise exception 'confirmation_not_pending'; end if;
  return jsonb_build_object('approved', true);
end $$;
revoke all on function public.approve_mcp_transfer(uuid, uuid, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.approve_mcp_transfer(uuid, uuid, jsonb) to authenticated;
