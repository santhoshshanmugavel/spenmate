-- Preserve the current confirmation implementation and add only refund dispatch.
-- The previous draft copied an older full confirm_command body. That regressed
-- unrelated branches and required periodEnd in createBudget even though the
-- canonical recommendation proposal intentionally supplies periodStart only.
-- Keep the already-installed canonical function as the delegate; the later
-- refund-settlement migration adds the final refund wrapper and lifecycle rules.

alter function public.confirm_command(uuid, uuid, audit_actor)
  rename to confirm_command_pre_refund;
revoke all on function public.confirm_command_pre_refund(uuid, uuid, audit_actor)
  from public, anon, authenticated, service_role;
alter function public.confirm_command_pre_refund(uuid, uuid, audit_actor)
  set search_path = public, pg_temp;

create function public.confirm_command(
  p_user_id uuid,
  p_confirmation_id uuid,
  p_actor audit_actor default 'spensa'
) returns jsonb
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  proposal pending_confirmations;
  refund_result jsonb;
begin
  if auth.uid() is distinct from p_user_id
     and current_setting('role', true) is distinct from 'service_role' then
    raise exception 'not_authorized';
  end if;

  select * into proposal
    from public.pending_confirmations
   where id = p_confirmation_id and user_id = p_user_id
   for update;
  if not found then raise exception 'confirmation_not_found'; end if;

  -- Preserve every existing command branch verbatim through the last verified
  -- implementation. This includes canonical budget period derivation.
  if proposal.command_type not in (
    'recordRefund', 'deleteRefundEvent', 'updateRefundEvent', 'transitionRefund'
  ) then
    return public.confirm_command_pre_refund(p_user_id, p_confirmation_id, p_actor);
  end if;

  if auth.uid() is distinct from p_user_id then raise exception 'not_authorized'; end if;
  if proposal.status <> 'pending' then raise exception 'confirmation_not_pending'; end if;
  if now() >= proposal.expires_at then
    update public.pending_confirmations set status = 'expired' where id = proposal.id;
    return jsonb_build_object('error', 'confirmation_expired');
  end if;

  if proposal.command_type = 'recordRefund' then
    refund_result := public.record_refund(
      p_user_id                 => p_user_id,
      p_original_transaction_id => (proposal.payload->>'originalTransactionId')::uuid,
      p_account_id              => (proposal.payload->>'accountId')::uuid,
      p_event_type              => (proposal.payload->>'eventType')::refund_event_type,
      p_amount_minor            => (proposal.payload->>'amountMinor')::bigint,
      p_status                  => coalesce((proposal.payload->>'status')::refund_event_status, 'pending'),
      p_destination_type        => coalesce((proposal.payload->>'destinationType')::refund_destination_type, 'same_account'),
      p_occurred_at             => (split_part(proposal.payload->>'occurredAt', 'T', 1))::date,
      p_note                    => proposal.payload->>'note',
      p_create_statement_credit => true,
      p_reverse_smart_save      => true
    );
  elsif proposal.command_type = 'deleteRefundEvent' then
    perform public.delete_refund_event(p_user_id, (proposal.payload->>'refundId')::uuid);
    refund_result := jsonb_build_object('deleted', true);
  elsif proposal.command_type = 'updateRefundEvent' then
    refund_result := public.transition_refund(
      p_user_id,
      (proposal.payload->>'refundId')::uuid,
      coalesce((proposal.payload->>'status')::refund_event_status, 'pending'),
      nullif(proposal.payload->>'amountMinor', '')::bigint,
      nullif(proposal.payload->>'accountId', '')::uuid,
      nullif(proposal.payload->>'destinationType', '')::refund_destination_type,
      nullif(split_part(proposal.payload->>'occurredAt', 'T', 1), '')::date,
      case when proposal.payload ? 'note' then proposal.payload->>'note' else null end
    );
  else
    refund_result := public.transition_refund(
      p_user_id,
      (proposal.payload->>'refundId')::uuid,
      (proposal.payload->>'newStatus')::refund_event_status
    );
  end if;

  update public.pending_confirmations
     set status = 'confirmed', confirmed_at = now()
   where id = p_confirmation_id and user_id = p_user_id;
  insert into public.audit_log (user_id, actor, action, entity_type, entity_id, after)
  values (p_user_id, p_actor, 'command_confirmed', proposal.command_type,
          p_confirmation_id, refund_result);
  return refund_result;
end;
$$;

revoke all on function public.confirm_command(uuid, uuid, audit_actor) from public, anon;
grant execute on function public.confirm_command(uuid, uuid, audit_actor) to authenticated, service_role;
