-- Keep SECURITY DEFINER lookup on trusted schemas only. pg_temp is explicit
-- and last so a caller-created temporary relation cannot shadow public tables.
--
-- Normalize the missing-confirmation error before the path/privilege hardening.
-- The settlement wrapper's INTO STRICT raised generic P0002 ("query returned
-- no rows") instead of the stable application error used by the prior wrapper.
create or replace function public.confirm_command(
  p_user_id uuid,
  p_confirmation_id uuid,
  p_actor audit_actor default 'spensa'
) returns jsonb
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  proposal pending_confirmations;
  result jsonb;
begin
  if auth.uid() is distinct from p_user_id
     and current_setting('role', true) is distinct from 'service_role' then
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
$$;

alter function public.confirm_command(uuid, uuid, audit_actor)
  set search_path = public, pg_temp;
alter function public.confirm_command_pre_refund(uuid, uuid, audit_actor)
  set search_path = public, pg_temp;
alter function public.confirm_command_pre_settlement(uuid, uuid, audit_actor)
  set search_path = public, pg_temp;

alter function public.set_transaction_refund_updated_at()
  set search_path = public, pg_temp;
alter function public.derive_transaction_refund_status()
  set search_path = public, pg_temp;
alter function public.record_refund(
  uuid, uuid, uuid, refund_event_type, bigint, refund_event_status,
  refund_destination_type, date, text, boolean, boolean
) set search_path = public, pg_temp;
alter function public.delete_refund_event(uuid, uuid)
  set search_path = public, pg_temp;
alter function public.reverse_smart_save_partial(uuid, uuid, bigint, text)
  set search_path = public, pg_temp;
alter function public.get_statement_credit_applied_for_obligations(uuid, uuid[])
  set search_path = public, pg_temp;
alter function public.statement_non_cash_minor(uuid)
  set search_path = public, pg_temp;
alter function public.statement_remaining_payable_minor(uuid, bigint)
  set search_path = public, pg_temp;
alter function public.apply_refund_credit_to_obligation(uuid, uuid)
  set search_path = public, pg_temp;
alter function public.reapply_unallocated_source_refunds()
  set search_path = public, pg_temp;
alter function public.apply_new_obligation_refund_credits()
  set search_path = public, pg_temp;
alter function public.reverse_refund(uuid, uuid, text)
  set search_path = public, pg_temp;
alter function public.transition_refund(
  uuid, uuid, refund_event_status, bigint, uuid, refund_destination_type, date, text
) set search_path = public, pg_temp;
alter function public.restore_smart_save_partial(uuid, uuid, bigint, text)
  set search_path = public, pg_temp;
alter function public.apply_refund_financial_effects(uuid, uuid)
  set search_path = public, pg_temp;

alter function public.drain_advance_pool_to_obligation(uuid, uuid, uuid)
  set search_path = public, pg_temp;
alter function public.allocate_cc_transfer(uuid, uuid)
  set search_path = public, pg_temp;
alter function public.pay_specific_obligation(uuid, uuid, uuid)
  set search_path = public, pg_temp;
alter function public.upsert_cc_obligation(uuid, uuid, date, date, date, bigint, date)
  set search_path = public, pg_temp;
alter function public.apply_payment_to_obligation(uuid, uuid, uuid)
  set search_path = public, pg_temp;
alter function public.reverse_payment_allocation(uuid, uuid)
  set search_path = public, pg_temp;
alter function public.reverse_payment_allocation_v2(uuid, uuid)
  set search_path = public, pg_temp;
alter function public.mark_obligation_paid_externally(uuid, uuid, text)
  set search_path = public, pg_temp;
alter function public.transfer(uuid, uuid, uuid, bigint, timestamptz, text, audit_actor)
  set search_path = public, pg_temp;
alter function public.transfer_before_card_allocation(uuid, uuid, uuid, bigint, timestamptz, text, audit_actor)
  set search_path = public, pg_temp;
alter function public.delete_transaction(uuid, uuid, audit_actor)
  set search_path = public, pg_temp;
alter function public.delete_transaction_before_payment_reversal(uuid, uuid, audit_actor)
  set search_path = public, pg_temp;
alter function public.get_credit_card_accounting(uuid, uuid)
  set search_path = public, pg_temp;

-- Trigger-only and internal financial helpers are never client-callable.
revoke all on function public.confirm_command_pre_refund(uuid, uuid, audit_actor),
  public.confirm_command_pre_settlement(uuid, uuid, audit_actor),
  public.set_transaction_refund_updated_at(),
  public.derive_transaction_refund_status(),
  public.statement_non_cash_minor(uuid),
  public.statement_remaining_payable_minor(uuid, bigint),
  public.apply_refund_credit_to_obligation(uuid, uuid),
  public.reapply_unallocated_source_refunds(),
  public.apply_new_obligation_refund_credits(),
  public.reverse_smart_save_partial(uuid, uuid, bigint, text),
  public.restore_smart_save_partial(uuid, uuid, bigint, text),
  public.apply_refund_financial_effects(uuid, uuid),
  public.drain_advance_pool_to_obligation(uuid, uuid, uuid),
  public.transfer_before_card_allocation(uuid, uuid, uuid, bigint, timestamptz, text, audit_actor),
  public.delete_transaction_before_payment_reversal(uuid, uuid, audit_actor)
  from public, anon, authenticated, service_role;

revoke all on function public.post_card_refund_ledger(),
  public.validate_refund_destination(),
  public.protect_refund_ledger()
  from public, anon, authenticated, service_role;
alter function public.post_card_refund_ledger() set search_path = public, pg_temp;
alter function public.validate_refund_destination() set search_path = public, pg_temp;
alter function public.protect_refund_ledger() set search_path = public, pg_temp;

-- Public RPCs are owner-scoped in their bodies; grant only to the app's
-- authenticated role (or service_role where the RPC explicitly supports it).
revoke all on function public.confirm_command(uuid, uuid, audit_actor),
  public.record_refund(
    uuid, uuid, uuid, refund_event_type, bigint, refund_event_status,
    refund_destination_type, date, text, boolean, boolean
  ),
  public.transition_refund(
    uuid, uuid, refund_event_status, bigint, uuid, refund_destination_type, date, text
  ),
  public.delete_refund_event(uuid, uuid),
  public.reverse_refund(uuid, uuid, text),
  public.get_statement_credit_applied_for_obligations(uuid, uuid[]),
  public.allocate_cc_transfer(uuid, uuid),
  public.pay_specific_obligation(uuid, uuid, uuid),
  public.upsert_cc_obligation(uuid, uuid, date, date, date, bigint, date),
  public.apply_payment_to_obligation(uuid, uuid, uuid),
  public.reverse_payment_allocation(uuid, uuid),
  public.reverse_payment_allocation_v2(uuid, uuid),
  public.mark_obligation_paid_externally(uuid, uuid, text),
  public.transfer(uuid, uuid, uuid, bigint, timestamptz, text, audit_actor),
  public.delete_transaction(uuid, uuid, audit_actor),
  public.get_credit_card_accounting(uuid, uuid)
  from public, anon, service_role;

grant execute on function public.confirm_command(uuid, uuid, audit_actor),
  public.transition_refund(
    uuid, uuid, refund_event_status, bigint, uuid, refund_destination_type, date, text
  ),
  public.delete_refund_event(uuid, uuid),
  public.reverse_refund(uuid, uuid, text),
  public.get_statement_credit_applied_for_obligations(uuid, uuid[]),
  public.allocate_cc_transfer(uuid, uuid),
  public.pay_specific_obligation(uuid, uuid, uuid),
  public.upsert_cc_obligation(uuid, uuid, date, date, date, bigint, date),
  public.apply_payment_to_obligation(uuid, uuid, uuid),
  public.reverse_payment_allocation(uuid, uuid),
  public.reverse_payment_allocation_v2(uuid, uuid),
  public.mark_obligation_paid_externally(uuid, uuid, text),
  public.transfer(uuid, uuid, uuid, bigint, timestamptz, text, audit_actor),
  public.delete_transaction(uuid, uuid, audit_actor)
  to authenticated;
grant execute on function public.record_refund(
  uuid, uuid, uuid, refund_event_type, bigint, refund_event_status,
  refund_destination_type, date, text, boolean, boolean
) to authenticated;
grant execute on function public.get_credit_card_accounting(uuid, uuid),
  public.confirm_command(uuid, uuid, audit_actor)
  to service_role;

-- MCP tokens identify a session, not a human approval. A signed-in user must
-- approve the exact stored transfer and the specific MCP session first. No
-- client role can write this table directly, including service_role.
create table public.mcp_transfer_approvals (
  confirmation_id uuid primary key references public.pending_confirmations(id) on delete cascade,
  session_id uuid not null references public.mcp_sessions(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  approved_payload jsonb not null,
  approved_at timestamptz not null default now(),
  expires_at timestamptz not null,
  used_at timestamptz,
  result jsonb
);
alter table public.mcp_transfer_approvals enable row level security;
revoke all on public.mcp_transfer_approvals from public, anon, authenticated, service_role;

create function public.approve_mcp_transfer(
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
revoke all on function public.approve_mcp_transfer(uuid, uuid, jsonb)
  from public, anon, authenticated, service_role;
grant execute on function public.approve_mcp_transfer(uuid, uuid, jsonb) to authenticated;

-- This is the only service-role entry point for the new MCP transfer flow.
-- The server passes its token-resolved session ID, never a model-supplied
-- user ID. The DB independently verifies session ownership and approval.
create function public.confirm_approved_mcp_transfer(
  p_confirmation_id uuid, p_session_id uuid
) returns jsonb language plpgsql security definer
set search_path = public, pg_temp as $$
declare
  v_session public.mcp_sessions;
  v_proposal public.pending_confirmations;
  v_approval public.mcp_transfer_approvals;
  v_result jsonb;
begin
  if current_setting('role', true) is distinct from 'service_role' then
    raise exception 'not_authorized';
  end if;
  select * into v_session from public.mcp_sessions where id = p_session_id for share;
  if not found or v_session.revoked_at is not null
     or (v_session.expires_at is not null and v_session.expires_at <= now())
     or not ('write' = any(v_session.scopes)) then
    raise exception 'mcp_session_not_authorized';
  end if;
  select * into v_proposal from public.pending_confirmations
   where id = p_confirmation_id and user_id = v_session.user_id for update;
  if not found then raise exception 'confirmation_not_found'; end if;
  if v_proposal.source <> 'mcp' or v_proposal.command_type <> 'transfer' then
    raise exception 'not_authorized';
  end if;
  select * into v_approval from public.mcp_transfer_approvals
   where confirmation_id = v_proposal.id and session_id = v_session.id
     and user_id = v_session.user_id for update;
  if not found then raise exception 'human_approval_required'; end if;
  if v_approval.approved_payload is distinct from v_proposal.payload then
    raise exception 'proposal_changed';
  end if;
  if v_approval.used_at is not null then
    if v_proposal.status = 'confirmed' and v_approval.result is not null then
      return v_approval.result;
    end if;
    raise exception 'confirmation_not_pending';
  end if;
  if v_proposal.status <> 'pending' then raise exception 'confirmation_not_pending'; end if;
  if v_proposal.expires_at <= now() then
    update public.pending_confirmations set status = 'expired' where id = v_proposal.id;
    return jsonb_build_object('error', 'confirmation_expired');
  end if;
  if v_approval.expires_at <= now() then raise exception 'human_approval_expired'; end if;

  select jsonb_build_object('fromTransaction', to_jsonb(t.from_leg),
                            'toTransaction', to_jsonb(t.to_leg))
    into v_result
    from public.transfer(
      v_session.user_id,
      (v_proposal.payload->>'fromAccountId')::uuid,
      (v_proposal.payload->>'toAccountId')::uuid,
      (v_proposal.payload->>'amountMinor')::bigint,
      (v_proposal.payload->>'occurredAt')::timestamptz,
      v_proposal.payload->>'description', 'mcp'
    ) t;

  update public.pending_confirmations set status = 'confirmed', confirmed_at = now()
   where id = v_proposal.id and user_id = v_session.user_id;
  update public.mcp_transfer_approvals set used_at = now(), result = v_result
   where confirmation_id = v_proposal.id;
  insert into public.audit_log(user_id, actor, action, entity_type, entity_id, after)
  values (v_session.user_id, 'mcp', 'command_confirmed', 'transfer', v_proposal.id, v_result);
  return v_result;
end $$;
revoke all on function public.confirm_approved_mcp_transfer(uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.confirm_approved_mcp_transfer(uuid, uuid) to service_role;

-- A single STABLE database snapshot for MCP billing reads. It never creates
-- obligations or allocates payments. The session determines the user; when
-- persisted data would need a web refresh/reconciliation, return unavailable.
create function public.get_mcp_credit_card_billing_snapshot(
  p_session_id uuid, p_account_id uuid, p_statement_date date,
  p_period_start date, p_period_end date, p_due_date date,
  p_open_start date, p_open_end date
) returns jsonb language plpgsql stable security definer
set search_path = public, pg_temp as $$
declare
  v_session public.mcp_sessions;
  v_obligation public.credit_card_payment_obligations;
  v_closed bigint;
  v_open bigint;
  v_adjustments bigint;
  v_linked bigint;
  v_remaining bigint;
  v_status text;
begin
  if current_setting('role', true) is distinct from 'service_role' then
    raise exception 'not_authorized';
  end if;
  select * into v_session from public.mcp_sessions where id = p_session_id;
  if not found or v_session.revoked_at is not null
     or (v_session.expires_at is not null and v_session.expires_at <= now())
     or not ('read' = any(v_session.scopes)) then
    raise exception 'mcp_session_not_authorized';
  end if;
  if p_account_id is null or p_statement_date is null or p_period_start is null
     or p_period_end is null or p_due_date is null or p_open_start is null or p_open_end is null
     or p_period_start > p_period_end or p_open_start > p_open_end then
    return jsonb_build_object('available', false);
  end if;
  if not exists (
    select 1 from public.accounts
     where id = p_account_id and user_id = v_session.user_id
       and type = 'credit_card' and not is_archived and deleted_at is null
  ) then return jsonb_build_object('available', false); end if;
  select * into v_obligation from public.credit_card_payment_obligations
   where user_id = v_session.user_id and account_id = p_account_id
     and statement_date = p_statement_date;
  if not found or v_obligation.period_start is distinct from p_period_start
     or v_obligation.period_end is distinct from p_period_end
     or v_obligation.due_date is distinct from p_due_date then
    return jsonb_build_object('available', false);
  end if;

  -- A transfer-linked expense is inconsistent with the financial model;
  -- never present it as spending or silently trust an affected period.
  if exists (select 1 from public.transactions t
    where t.user_id = v_session.user_id and t.account_id = p_account_id
      and t.type = 'expense' and t.transfer_pair_id is not null and t.deleted_at is null
      and ((t.occurred_at >= (p_period_start::text || 'T00:00:00+05:30')::timestamptz
            and t.occurred_at <= (p_period_end::text || 'T23:59:59+05:30')::timestamptz)
        or (t.occurred_at >= (p_open_start::text || 'T00:00:00+05:30')::timestamptz
            and t.occurred_at <= (p_open_end::text || 'T23:59:59+05:30')::timestamptz)))
  then return jsonb_build_object('available', false); end if;

  select coalesce(sum(amount_minor),0)::bigint into v_closed from public.transactions
   where user_id = v_session.user_id and account_id = p_account_id
     and type = 'expense' and refund_event_id is null and deleted_at is null
     and occurred_at >= (p_period_start::text || 'T00:00:00+05:30')::timestamptz
     and occurred_at <= (p_period_end::text || 'T23:59:59+05:30')::timestamptz;
  select coalesce(sum(amount_minor),0)::bigint into v_open from public.transactions
   where user_id = v_session.user_id and account_id = p_account_id
     and type = 'expense' and refund_event_id is null and deleted_at is null
     and occurred_at >= (p_open_start::text || 'T00:00:00+05:30')::timestamptz
     and occurred_at <= (p_open_end::text || 'T23:59:59+05:30')::timestamptz;
  if v_obligation.statement_balance_minor < 0 or v_obligation.paid_minor < 0
     or (v_obligation.original_statement_balance_minor is null
         and v_obligation.statement_balance_minor <> v_closed)
     or (v_obligation.original_statement_balance_minor is not null
         and v_obligation.original_statement_balance_minor <> v_obligation.statement_balance_minor) then
    return jsonb_build_object('available', false);
  end if;
  if exists (
    select 1 from public.cc_statement_credit_applications a
    join public.cc_statement_credits c on c.id = a.credit_id
    where a.obligation_id = v_obligation.id and a.reversed_at is null
      and (a.user_id is distinct from v_session.user_id
        or c.user_id is distinct from v_session.user_id
        or c.account_id is distinct from p_account_id or c.reversed_at is not null)
  ) or exists (
    select 1 from public.credit_card_payment_links l
    left join public.transactions t on t.id = l.transaction_id
    where l.obligation_id = v_obligation.id and l.reversed_at is null
      and (l.user_id is distinct from v_session.user_id or t.id is null
        or t.user_id is distinct from v_session.user_id or t.account_id is distinct from p_account_id
        or t.type <> 'transfer' or t.deleted_at is not null)
  ) or exists (
    select 1 from public.cc_reconciliation_adjustments r
    where r.obligation_id = v_obligation.id and r.user_id is distinct from v_session.user_id
  ) then return jsonb_build_object('available', false); end if;
  select (
    coalesce((select sum(amount_minor) from public.cc_reconciliation_adjustments
      where user_id = v_session.user_id and obligation_id = v_obligation.id
        and source_evidence = 'user_confirmed'),0)
    + coalesce((select sum(amount_applied_minor) from public.cc_statement_credit_applications
      where user_id = v_session.user_id and obligation_id = v_obligation.id
        and reversed_at is null),0)
  )::bigint into v_adjustments;
  select coalesce(sum(amount_applied_minor),0)::bigint into v_linked
    from public.credit_card_payment_links
   where user_id = v_session.user_id and obligation_id = v_obligation.id
     and reversed_at is null;
  if v_adjustments < 0 or v_linked <> v_obligation.paid_minor
     or v_obligation.paid_minor::numeric + v_adjustments::numeric > v_obligation.statement_balance_minor then
    return jsonb_build_object('available', false);
  end if;
  v_remaining := v_obligation.statement_balance_minor - v_obligation.paid_minor - v_adjustments;
  v_status := case when v_remaining = 0 then 'paid'
                   when v_obligation.paid_minor + v_adjustments > 0 then 'partial'
                   else 'unpaid' end;
  if v_obligation.status <> v_status then return jsonb_build_object('available', false); end if;

  if v_remaining > 0 then
    if exists (select 1 from public.cc_advance_pool
      where user_id = v_session.user_id and account_id = p_account_id
        and status = 'available' and remaining_minor > 0)
      or exists (
        select 1 from public.cc_statement_credits c
        where c.user_id = v_session.user_id and c.account_id = p_account_id
          and c.source = 'refund' and c.reversed_at is null
          and c.amount_minor <> coalesce((select sum(a.amount_applied_minor)
            from public.cc_statement_credit_applications a
            where a.user_id = v_session.user_id and a.credit_id = c.id and a.reversed_at is null),0)
      )
      or exists (
        select 1 from public.transactions t
        where t.user_id = v_session.user_id and t.account_id = p_account_id
          and t.type = 'transfer' and t.deleted_at is null
          and t.occurred_at >= p_period_start::timestamptz
          and t.occurred_at <= (p_due_date + 7)::timestamptz
          and not exists (select 1 from public.credit_card_payment_links l
            where l.user_id = v_session.user_id and l.transaction_id = t.id and l.reversed_at is null)
      ) then return jsonb_build_object('available', false); end if;
  end if;
  return jsonb_build_object(
    'available', true, 'user_id', v_session.user_id, 'open_cycle_balance_minor', v_open,
    'obligation', jsonb_build_object(
      'id', v_obligation.id, 'account_id', v_obligation.account_id,
      'statement_date', v_obligation.statement_date, 'period_start', v_obligation.period_start,
      'period_end', v_obligation.period_end, 'due_date', v_obligation.due_date,
      'statement_balance_minor', v_obligation.statement_balance_minor,
      'paid_minor', v_obligation.paid_minor, 'adjustments_minor', v_adjustments,
      'remaining_minor', v_remaining, 'status', v_status
    )
  );
end $$;
revoke all on function public.get_mcp_credit_card_billing_snapshot(uuid, uuid, date, date, date, date, date, date)
  from public, anon, authenticated, service_role;
grant execute on function public.get_mcp_credit_card_billing_snapshot(uuid, uuid, date, date, date, date, date, date)
  to service_role;
