-- H2 -- MCP must never confirm consequential commands on the model's behalf.
--
-- Two independent layers:
--   1. EXECUTE on confirm_command is revoked from service_role (MCP sessions
--      run on that Postgres role because a bare MCP token is not a Supabase
--      Auth JWT -- packages/domain/application/src/commands/mcpSessions.ts).
--   2. The function itself no longer contains a service_role bypass: it
--      requires auth.uid() = p_user_id unconditionally. This remains true even
--      if a future migration re-grants EXECUTE.
--
-- The authenticated UI path (Spensa confirm action) runs as `authenticated`
-- with auth.uid() set and is unaffected. Approved MCP transfers use the
-- separate confirm_approved_mcp_transfer RPC, gated by a server-verified
-- human approval bound to the exact payload, and remain granted to
-- service_role.
--
-- Rollback: restore the previous definition from
-- 20261210130000_lockdown_refund_cc_definer_routines.sql and run
--   grant execute on function public.confirm_command(uuid, uuid, audit_actor)
--     to service_role;

revoke execute on function public.confirm_command(uuid, uuid, audit_actor) from service_role;

CREATE OR REPLACE FUNCTION public.confirm_command(p_user_id uuid, p_confirmation_id uuid, p_actor audit_actor DEFAULT 'spensa'::audit_actor)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  proposal pending_confirmations;
  result jsonb;
begin
  -- Human-only confirmation: there is no service_role bypass. An MCP
  -- session runs on service_role and must never inherit the authenticated
  -- user's confirmation authority through it.
  if p_user_id is null or auth.uid() is distinct from p_user_id then
    raise exception 'not_authorized';
  end if;

  select * into proposal
    from public.pending_confirmations
   where user_id = p_user_id and id = p_confirmation_id
   for update;
  if not found then raise exception 'confirmation_not_found'; end if;

  -- The current legacy delegate contains a stale create_transfer() call.
  -- Handle transfer proposals here through the canonical transfer RPC, which
  -- also performs card-payment allocation atomically.
  if proposal.command_type = 'transfer' then
    if auth.uid() is distinct from p_user_id then raise exception 'not_authorized'; end if;
    if proposal.status <> 'pending' then raise exception 'confirmation_not_pending'; end if;
    if now() >= proposal.expires_at then
      update public.pending_confirmations set status = 'expired' where id = proposal.id;
      return jsonb_build_object('error', 'confirmation_expired');
    end if;

    select jsonb_build_object(
      'fromTransaction', to_jsonb(payment.from_leg),
      'toTransaction', to_jsonb(payment.to_leg)
    )
      into result
      from public.transfer(
        p_user_id => p_user_id,
        p_from_account_id => (proposal.payload->>'fromAccountId')::uuid,
        p_to_account_id => (proposal.payload->>'toAccountId')::uuid,
        p_amount_minor => (proposal.payload->>'amountMinor')::bigint,
        p_occurred_at => (proposal.payload->>'occurredAt')::timestamptz,
        p_description => proposal.payload->>'description',
        p_actor => p_actor
      ) as payment;

    update public.pending_confirmations
       set status = 'confirmed', confirmed_at = now()
     where id = proposal.id and user_id = p_user_id;
    insert into public.audit_log (user_id, actor, action, entity_type, entity_id, after)
    values (p_user_id, p_actor, 'command_confirmed', proposal.command_type, proposal.id, result);
    return result;
  end if;

  if proposal.command_type not in (
    'recordRefund', 'updateRefund', 'updateRefundEvent', 'deleteRefund',
    'deleteRefundEvent', 'transitionRefund', 'reverseRefund'
  ) then
    return public.confirm_command_pre_settlement(p_user_id, p_confirmation_id, p_actor);
  end if;
  if auth.uid() is distinct from p_user_id then raise exception 'not_authorized'; end if;
  if current_setting('role', true) = 'service_role' then raise exception 'not_authorized'; end if;
  if proposal.status <> 'pending' then raise exception 'confirmation_not_pending'; end if;
  if now() >= proposal.expires_at then
    update public.pending_confirmations set status = 'expired' where id = proposal.id;
    return jsonb_build_object('error', 'confirmation_expired');
  end if;

  if proposal.command_type = 'reverseRefund' then
    result := public.reverse_refund(
      p_user_id, (proposal.payload->>'refundId')::uuid, proposal.payload->>'note'
    );
  elsif proposal.command_type in ('deleteRefund', 'deleteRefundEvent') then
    perform public.delete_refund_event(
      p_user_id, (proposal.payload->>'refundId')::uuid
    );
    result := jsonb_build_object('deleted', true);
  elsif proposal.command_type = 'recordRefund' then
    result := public.record_refund(
      p_user_id,
      (proposal.payload->>'originalTransactionId')::uuid,
      (proposal.payload->>'accountId')::uuid,
      (proposal.payload->>'eventType')::refund_event_type,
      (proposal.payload->>'amountMinor')::bigint,
      coalesce((proposal.payload->>'status')::refund_event_status, 'pending'),
      coalesce((proposal.payload->>'destinationType')::refund_destination_type, 'same_account'),
      (proposal.payload->>'occurredAt')::date,
      proposal.payload->>'note'
    );
  elsif proposal.command_type = 'transitionRefund' then
    result := public.transition_refund(
      p_user_id,
      (proposal.payload->>'refundId')::uuid,
      (proposal.payload->>'newStatus')::refund_event_status
    );
  else
    result := public.transition_refund(
      p_user_id,
      (proposal.payload->>'refundId')::uuid,
      (proposal.payload->>'status')::refund_event_status,
      (proposal.payload->>'amountMinor')::bigint,
      (proposal.payload->>'accountId')::uuid,
      (proposal.payload->>'destinationType')::refund_destination_type,
      (proposal.payload->>'occurredAt')::date,
      proposal.payload->>'note'
    );
  end if;

  update public.pending_confirmations
     set status = 'confirmed', confirmed_at = now()
   where id = proposal.id and user_id = p_user_id;
  insert into public.audit_log (user_id, actor, action, entity_type, entity_id, after)
  values (
    p_user_id, p_actor, 'command_confirmed', proposal.command_type, proposal.id, result
  );
  return result;
end;
$function$;
