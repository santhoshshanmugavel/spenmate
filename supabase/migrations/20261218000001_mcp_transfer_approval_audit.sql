-- A2b1 Follow-up 2: unambiguous human attribution for MCP transfer approvals.
--
-- The transfer execution record in audit_log keeps actor 'mcp' because that
-- is the technical execution channel. This migration adds a separate,
-- explicitly correlated audit event at the moment the authenticated human
-- approves the transfer, so the history distinguishes:
--   * the human who authorized it (this event, actor 'web', user_id = approver)
--   * the MCP channel that executed it (existing event, actor 'mcp')
-- The approver is the persisted mcp_transfer_approvals.user_id, derived from
-- auth.uid() inside approve_mcp_transfer -- never a caller-supplied value.
--
-- No financial payload or amount is written to the audit metadata.
--
-- Rollback: drop the audit insert by re-creating approve_mcp_transfer from
-- 20261210130000 without the INSERT (the function ACL is unchanged because
-- the signature is unchanged; the revoke/grant below is repeated for safety).

create or replace function public.approve_mcp_transfer(
  p_confirmation_id uuid, p_session_id uuid, p_expected_payload jsonb
) returns jsonb language plpgsql security definer
set search_path = public, pg_temp as $$
declare
  v_user uuid := auth.uid();
  v_session public.mcp_sessions;
  v_proposal public.pending_confirmations;
  v_expires_at timestamptz;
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
  if coalesce((select privacy_mode_enabled from public.profiles where user_id = v_user), false) then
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

  v_expires_at := least(v_proposal.expires_at, now() + interval '5 minutes');
  insert into public.mcp_transfer_approvals
    (confirmation_id, session_id, user_id, approved_payload, approved_at, expires_at)
  values (v_proposal.id, v_session.id, v_user, v_proposal.payload, now(), v_expires_at)
  on conflict (confirmation_id) do update
    set session_id = excluded.session_id, user_id = excluded.user_id,
        approved_payload = excluded.approved_payload, approved_at = excluded.approved_at,
        expires_at = excluded.expires_at
    where mcp_transfer_approvals.used_at is null;
  if not found then raise exception 'confirmation_not_pending'; end if;

  -- Human-attributed, correlated record. No amounts or payload contents.
  insert into public.audit_log(user_id, actor, action, entity_type, entity_id, after)
  values (v_user, 'web', 'mcp_transfer_approved', 'transfer', v_proposal.id,
          jsonb_build_object('approval_id', v_proposal.id, 'session_id', v_session.id,
                             'approval_expires_at', v_expires_at));

  return jsonb_build_object('approved', true);
end $$;
revoke all on function public.approve_mcp_transfer(uuid, uuid, jsonb)
  from public, anon, authenticated, service_role;
grant execute on function public.approve_mcp_transfer(uuid, uuid, jsonb) to authenticated;
