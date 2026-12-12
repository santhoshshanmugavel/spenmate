-- Stage 2.4 — authoritative refund accounting, transitions and reversal.
-- A bank refund remains an income-shaped ledger row only for the established
-- balance RPC's sign convention; refund_event_id is its accounting class.

alter table public.transactions
  add column if not exists refund_event_id uuid references public.transaction_refunds(id),
  add column if not exists refund_effect_type text
    check (refund_effect_type is null or refund_effect_type in ('refund', 'reversal'));

alter table public.transaction_refunds
  add column if not exists financial_effect_applied boolean not null default false,
  add column if not exists reversed_at timestamptz,
  add column if not exists smart_save_reversal_minor bigint not null default 0
    check (smart_save_reversal_minor >= 0);

drop index if exists public.transaction_refunds_dedup;
create unique index transaction_refunds_dedup
  on public.transaction_refunds(original_transaction_id, account_id, event_type, occurred_at, amount_minor)
  where deleted_at is null and status <> 'voided' and reversed_at is null;

create unique index if not exists transactions_refund_effect_unique
  on public.transactions(refund_event_id, refund_effect_type)
  where refund_event_id is not null and refund_effect_type is not null and deleted_at is null;

alter table public.smart_save_events
  drop constraint if exists smart_save_events_event_type_check;
alter table public.smart_save_events
  add constraint smart_save_events_event_type_check
  check (event_type in (
    'captured', 'capture_pending_cc', 'capture_confirmed',
    'released', 'reversed', 'restored',
    'config_created', 'config_updated', 'capture_failed', 'recaptured'
  ));

-- Net reversed amount is reversed minus restoration history.
create or replace function public.reverse_smart_save_partial(
  p_user_id uuid,
  p_allocation_id uuid,
  p_reversal_minor bigint,
  p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_event_id uuid;
  v_pool_id uuid;
  v_user_id uuid;
  v_currency char(3);
  v_contribution bigint;
  v_status text;
  v_net_reversed bigint;
  v_confirmed bigint;
begin
  if p_user_id is distinct from auth.uid() then raise exception 'not_authorized' using errcode='42501'; end if;
  select id into v_event_id from smart_save_events where idempotency_key=p_idempotency_key;
  if found then return jsonb_build_object('allocation_id',p_allocation_id,'idempotent',true); end if;
  select user_id,currency,contribution_minor,status into v_user_id,v_currency,v_contribution,v_status
    from smart_save_allocations where id=p_allocation_id for update;
  if not found or v_user_id <> p_user_id then raise exception 'allocation_not_found_or_not_owned'; end if;
  if v_status not in ('confirmed','reversed') then raise exception 'allocation_not_reversible'; end if;
  if p_reversal_minor <= 0 then raise exception 'reversal_must_be_positive'; end if;
  select coalesce(sum(case when event_type='reversed' then amount_minor else -amount_minor end),0)
    into v_net_reversed from smart_save_events
   where allocation_id=p_allocation_id and event_type in ('reversed','restored');
  if v_net_reversed + p_reversal_minor > v_contribution then raise exception 'cumulative_reversal_exceeds_allocation'; end if;
  select id,total_captured_minor-total_released_minor-total_reversed_minor
    into v_pool_id,v_confirmed from smart_save_pools where user_id=p_user_id and currency=v_currency for update;
  if not found or p_reversal_minor > v_confirmed then raise exception 'reversal_exceeds_confirmed_pool'; end if;
  update smart_save_pools set total_reversed_minor=total_reversed_minor+p_reversal_minor where id=v_pool_id;
  insert into smart_save_events(user_id,currency,event_type,allocation_id,amount_minor,idempotency_key)
    values(p_user_id,v_currency,'reversed',p_allocation_id,p_reversal_minor,p_idempotency_key) returning id into v_event_id;
  insert into smart_save_outbox(user_id,event_id) values(p_user_id,v_event_id);
  update smart_save_allocations set status=case when v_net_reversed+p_reversal_minor>=v_contribution then 'reversed' else 'confirmed' end
    where id=p_allocation_id;
  return jsonb_build_object('allocation_id',p_allocation_id,'idempotent',false,'reversed_minor',p_reversal_minor);
end $$;

create or replace function public.restore_smart_save_partial(
  p_user_id uuid,
  p_allocation_id uuid,
  p_restore_minor bigint,
  p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_event_id uuid;
  v_pool_id uuid;
  v_user_id uuid;
  v_currency char(3);
  v_contribution bigint;
  v_net_reversed bigint;
begin
  if p_user_id is distinct from auth.uid() then raise exception 'not_authorized' using errcode='42501'; end if;
  select id into v_event_id from smart_save_events where idempotency_key=p_idempotency_key;
  if found then return jsonb_build_object('allocation_id',p_allocation_id,'idempotent',true); end if;
  select user_id,currency,contribution_minor into v_user_id,v_currency,v_contribution
    from smart_save_allocations where id=p_allocation_id for update;
  if not found or v_user_id <> p_user_id then raise exception 'allocation_not_found_or_not_owned'; end if;
  select coalesce(sum(case when event_type='reversed' then amount_minor else -amount_minor end),0)
    into v_net_reversed from smart_save_events where allocation_id=p_allocation_id and event_type in ('reversed','restored');
  if p_restore_minor <= 0 or p_restore_minor > v_net_reversed then raise exception 'invalid_restore_amount'; end if;
  select id into v_pool_id from smart_save_pools where user_id=p_user_id and currency=v_currency for update;
  if not found then raise exception 'smart_save_pool_not_found'; end if;
  update smart_save_pools set total_reversed_minor=total_reversed_minor-p_restore_minor where id=v_pool_id;
  insert into smart_save_events(user_id,currency,event_type,allocation_id,amount_minor,idempotency_key)
    values(p_user_id,v_currency,'restored',p_allocation_id,p_restore_minor,p_idempotency_key) returning id into v_event_id;
  insert into smart_save_outbox(user_id,event_id) values(p_user_id,v_event_id);
  update smart_save_allocations set status=case when v_net_reversed-p_restore_minor=0 then 'confirmed' else 'reversed' end
    where id=p_allocation_id;
  return jsonb_build_object('allocation_id',p_allocation_id,'idempotent',false,'restored_minor',p_restore_minor);
end $$;

-- Credits may only reduce the statement containing the source purchase.
-- Any excess is left unapplied; future-period obligations may consume it only
-- after the source statement has been settled.
create or replace function public.apply_refund_credit_to_obligation(
  p_user_id uuid,
  p_credit_id uuid
) returns bigint
language plpgsql security definer set search_path=public, pg_temp as $$
declare
  v_credit cc_statement_credits;
  v_purchase transactions;
  v_original_obligation credit_card_payment_obligations;
  v_obligation credit_card_payment_obligations;
  v_remaining bigint;
  v_due bigint;
  v_applied bigint := 0;
  v_already bigint;
  v_adjustments bigint;
  v_target record;
begin
  if p_user_id is distinct from auth.uid() then raise exception 'not_authorized' using errcode='42501'; end if;
  select * into v_credit from cc_statement_credits
   where id=p_credit_id and user_id=p_user_id and reversed_at is null for update;
  if not found then raise exception 'statement_credit_not_found'; end if;
  select * into v_purchase from transactions
   where id=v_credit.original_transaction_id and user_id=p_user_id;
  if not found then raise exception 'refund_purchase_not_found'; end if;
  select * into v_original_obligation from credit_card_payment_obligations
   where account_id=v_credit.account_id and user_id=p_user_id
     and v_purchase.occurred_at::date between period_start and period_end
   order by statement_date limit 1;
  v_remaining := v_credit.amount_minor;
  select coalesce(sum(amount_applied_minor),0) into v_already
    from cc_statement_credit_applications where credit_id=p_credit_id and reversed_at is null;
  v_remaining := greatest(0,v_remaining-v_already);

  -- First: the statement that contains the original purchase.
  if v_remaining>0 and v_original_obligation.id is not null then
    select * into v_obligation from credit_card_payment_obligations where id=v_original_obligation.id for update;
    select coalesce(sum(amount_minor),0) into v_adjustments from cc_reconciliation_adjustments
      where user_id=p_user_id and obligation_id=v_obligation.id and source_evidence='user_confirmed';
    select coalesce(sum(amount_applied_minor),0) into v_already from cc_statement_credit_applications
      where obligation_id=v_obligation.id and reversed_at is null;
    v_due:=greatest(0,v_obligation.statement_balance_minor-v_obligation.paid_minor-v_adjustments-v_already);
    v_applied:=least(v_remaining,v_due);
    if v_applied>0 then
      insert into cc_statement_credit_applications(user_id,credit_id,obligation_id,amount_applied_minor)
        values(p_user_id,p_credit_id,v_obligation.id,v_applied);
      v_remaining:=v_remaining-v_applied;
    end if;
  end if;

  -- Carry-forward is restricted to later statement periods, not arbitrary
  -- earlier unpaid statements. If the original statement does not exist yet,
  -- leave the credit unapplied for the statement-generation trigger below.
  if v_remaining>0 and v_original_obligation.id is not null then
    for v_target in
      select id from credit_card_payment_obligations
       where account_id=v_credit.account_id and user_id=p_user_id
         and period_start>v_original_obligation.period_end and status in ('unpaid','partial')
       order by period_start,statement_date for update
    loop
      select * into v_obligation from credit_card_payment_obligations where id=v_target.id;
      select coalesce(sum(amount_minor),0) into v_adjustments from cc_reconciliation_adjustments
        where user_id=p_user_id and obligation_id=v_obligation.id and source_evidence='user_confirmed';
      select coalesce(sum(amount_applied_minor),0) into v_already from cc_statement_credit_applications
        where obligation_id=v_obligation.id and reversed_at is null;
      v_due:=greatest(0,v_obligation.statement_balance_minor-v_obligation.paid_minor-v_adjustments-v_already);
      if v_due<=0 then continue; end if;
      v_applied:=least(v_remaining,v_due);
      insert into cc_statement_credit_applications(user_id,credit_id,obligation_id,amount_applied_minor)
        values(p_user_id,p_credit_id,v_obligation.id,v_applied);
      v_remaining:=v_remaining-v_applied;
      exit when v_remaining=0;
    end loop;
  end if;
  return v_credit.amount_minor-v_remaining;
end $$;

-- A new obligation can absorb credits whose source statement now exists.
create or replace function public.apply_new_obligation_refund_credits()
returns trigger language plpgsql security definer set search_path=public, pg_temp as $$
declare c record;
begin
  for c in
    select sc.id from cc_statement_credits sc
     where sc.user_id=new.user_id and sc.account_id=new.account_id
       and sc.source='refund' and sc.reversed_at is null
       and not exists (
         select 1 from cc_statement_credit_applications a
          where a.credit_id=sc.id and a.reversed_at is null
       )
  loop
    perform public.apply_refund_credit_to_obligation(new.user_id,c.id);
  end loop;
  return new;
end $$;
drop trigger if exists trg_apply_new_obligation_refund_credits on public.credit_card_payment_obligations;
create trigger trg_apply_new_obligation_refund_credits
  after insert on public.credit_card_payment_obligations
  for each row execute function public.apply_new_obligation_refund_credits();

create or replace function public.apply_refund_financial_effects(p_user_id uuid,p_refund_id uuid)
returns jsonb language plpgsql security definer set search_path=public, pg_temp as $$
declare
  v_refund transaction_refunds;
  v_original transactions;
  v_account accounts;
  v_ledger transactions;
  v_credit_id uuid;
  v_allocation_id uuid;
  v_contribution bigint;
  v_prior_refunds bigint;
  v_prior_reversed bigint;
  v_target bigint;
  v_reversal bigint;
begin
  select * into v_refund from transaction_refunds where id=p_refund_id and user_id=p_user_id for update;
  if not found then raise exception 'refund_not_found'; end if;
  if v_refund.status<>'completed' or v_refund.reversed_at is not null then raise exception 'refund_not_completed'; end if;
  if v_refund.financial_effect_applied then return jsonb_build_object('refund_id',p_refund_id,'idempotent',true); end if;
  select * into v_original from transactions
   where id=v_refund.original_transaction_id and user_id=p_user_id and deleted_at is null for update;
  if not found then raise exception 'transaction_not_found'; end if;
  select * into v_account from accounts where id=v_refund.account_id and user_id=p_user_id for update;
  if not found then raise exception 'account_not_found'; end if;
  if v_account.currency<>v_original.currency then raise exception 'currency_mismatch'; end if;

  if v_account.type='credit_card' then
    if v_refund.destination_type<>'statement_credit' then raise exception 'credit_card_refund_requires_statement_credit'; end if;
    update accounts set credit_used_minor=coalesce(credit_used_minor,0)-v_refund.amount_minor,updated_at=now()
      where id=v_account.id and user_id=p_user_id;
    insert into cc_statement_credits(user_id,account_id,source,amount_minor,original_transaction_id,note)
      values(p_user_id,v_account.id,'refund',v_refund.amount_minor,v_original.id,'Refund event '||p_refund_id)
      returning id into v_credit_id;
    update transaction_refunds set statement_credit_id=v_credit_id where id=p_refund_id;
    perform public.apply_refund_credit_to_obligation(p_user_id,v_credit_id);
  elsif v_account.type in ('bank','cash') then
    v_ledger:=public.create_transaction(
      p_user_id=>p_user_id,p_account_id=>v_account.id,p_type=>'income',
      p_amount_minor=>v_refund.amount_minor,p_category_id=>v_original.category_id,
      p_occurred_at=>v_refund.occurred_at::timestamptz,p_merchant=>v_original.merchant,
      p_description=>'Refund: '||coalesce(v_original.item_name,v_original.merchant,'Original transaction'),
      p_actor=>'web'
    );
    update transactions set refund_event_id=p_refund_id,refund_effect_type='refund',plan_id=v_original.plan_id
      where id=v_ledger.id and user_id=p_user_id;
  else
    raise exception 'refund_destination_not_supported';
  end if;

  -- Cumulative proportional Smart Save reversal, using numeric arithmetic
  -- to avoid bigint multiplication overflow and reconcile all rounding.
  if v_original.type='expense' then
    select id,contribution_minor into v_allocation_id,v_contribution
      from smart_save_allocations
     where source_transaction_id=v_original.id and user_id=p_user_id and status in ('confirmed','reversed')
     for update;
    if found and v_original.amount_minor>0 then
      select coalesce(sum(amount_minor),0) into v_prior_refunds
        from transaction_refunds where original_transaction_id=v_original.id and user_id=p_user_id
         and id<>p_refund_id and deleted_at is null and reversed_at is null
         and status='completed' and event_type in ('full_refund','partial_refund');
      select coalesce(sum(case when event_type='reversed' then amount_minor else -amount_minor end),0)
        into v_prior_reversed from smart_save_events
       where allocation_id=v_allocation_id and event_type in ('reversed','restored');
      v_target:=least(v_contribution,((v_contribution::numeric*least(v_original.amount_minor,v_prior_refunds+v_refund.amount_minor)::numeric)/v_original.amount_minor::numeric)::bigint);
      v_reversal:=greatest(0,v_target-v_prior_reversed);
      if v_reversal>0 then
        perform public.reverse_smart_save_partial(p_user_id,v_allocation_id,v_reversal,'refund_reversal:'||p_refund_id::text);
        update transaction_refunds set smart_save_reversal_minor=v_reversal where id=p_refund_id;
      end if;
    end if;
  end if;

  update transaction_refunds set financial_effect_applied=true where id=p_refund_id;
  return jsonb_build_object('refund_id',p_refund_id,'financial_effect_applied',true,'statement_credit_id',v_credit_id,'ledger_transaction_id',v_ledger.id);
end $$;

create or replace function public.record_refund(
  p_user_id uuid,p_original_transaction_id uuid,p_account_id uuid,p_event_type refund_event_type,
  p_amount_minor bigint,p_status refund_event_status default 'pending',
  p_destination_type refund_destination_type default 'same_account',
  p_occurred_at date default current_date,p_note text default null,
  p_create_statement_credit boolean default false,p_reverse_smart_save boolean default true
) returns jsonb language plpgsql security definer set search_path=public, pg_temp as $$
declare
  v_original transactions;
  v_account accounts;
  v_refund transaction_refunds;
  v_existing bigint;
  v_result jsonb;
begin
  if p_user_id is distinct from auth.uid() then raise exception 'not_authorized' using errcode='42501'; end if;
  perform pg_advisory_xact_lock(hashtext(p_original_transaction_id::text));
  select * into v_original from transactions where id=p_original_transaction_id and user_id=p_user_id and deleted_at is null for update;
  if not found or v_original.type not in ('expense','income') then raise exception 'transaction_not_refundable'; end if;
  select * into v_account from accounts where id=p_account_id and user_id=p_user_id and deleted_at is null for update;
  if not found then raise exception 'account_not_found'; end if;
  if v_account.currency<>v_original.currency then raise exception 'currency_mismatch'; end if;
  if (v_account.type='credit_card')<>(p_destination_type='statement_credit') then raise exception 'invalid_refund_destination'; end if;
  if p_event_type in ('full_refund','partial_refund') then
    select coalesce(sum(amount_minor),0) into v_existing from transaction_refunds
     where original_transaction_id=p_original_transaction_id and user_id=p_user_id and deleted_at is null
       and reversed_at is null and status in ('pending','completed')
       and event_type in ('full_refund','partial_refund');
    if p_amount_minor<=0 or v_existing+p_amount_minor>v_original.amount_minor then raise exception 'refund_exceeds_original'; end if;
  elsif p_event_type='cancellation_no_refund' then
    if p_amount_minor<>0 then raise exception 'cancellation_no_refund_amount_must_be_zero'; end if;
  end if;
  insert into transaction_refunds(user_id,original_transaction_id,account_id,event_type,amount_minor,status,destination_type,occurred_at,note)
   values(p_user_id,p_original_transaction_id,p_account_id,p_event_type,p_amount_minor,'pending',p_destination_type,p_occurred_at,p_note)
   returning * into v_refund;
  if p_status<>'pending' then
    v_result:=public.transition_refund(p_user_id,v_refund.id,p_status,null,null,null,null,null);
  else
    v_result:=jsonb_build_object('refund_id',v_refund.id,'status','pending');
  end if;
  insert into audit_log(user_id,actor,action,entity_type,entity_id,after)
   values(p_user_id,'web','record_refund','transaction_refund',v_refund.id,v_result);
  return v_result;
end $$;

create or replace function public.transition_refund(
  p_user_id uuid,p_refund_id uuid,p_new_status refund_event_status,
  p_amount_minor bigint default null,p_account_id uuid default null,
  p_destination_type refund_destination_type default null,p_occurred_at date default null,p_note text default null
) returns jsonb language plpgsql security definer set search_path=public, pg_temp as $$
declare
  v_refund transaction_refunds;
  v_original transactions;
  v_before jsonb;
  v_total bigint;
begin
  if p_user_id is distinct from auth.uid() then raise exception 'not_authorized' using errcode='42501'; end if;
  select * into v_refund from transaction_refunds where id=p_refund_id and user_id=p_user_id and deleted_at is null for update;
  if not found then raise exception 'refund_not_found'; end if;
  perform pg_advisory_xact_lock(hashtext(v_refund.original_transaction_id::text));
  select * into v_original from transactions where id=v_refund.original_transaction_id and user_id=p_user_id and deleted_at is null for update;
  if not found then raise exception 'transaction_not_found'; end if;
  if v_refund.reversed_at is not null or v_refund.financial_effect_applied then
    if p_new_status is distinct from v_refund.status or p_amount_minor is not null or p_account_id is not null then
      raise exception 'completed_refund_requires_explicit_reversal';
    end if;
    return jsonb_build_object('refund_id',p_refund_id,'status',v_refund.status,'idempotent',true);
  end if;
  if v_refund.status not in ('pending','failed') or p_new_status not in ('completed','failed','voided') then
    raise exception 'invalid_refund_transition';
  end if;
  if p_amount_minor is not null then v_refund.amount_minor:=p_amount_minor; end if;
  if p_account_id is not null then v_refund.account_id:=p_account_id; end if;
  if p_destination_type is not null then v_refund.destination_type:=p_destination_type; end if;
  if p_occurred_at is not null then v_refund.occurred_at:=p_occurred_at; end if;
  if p_note is not null then v_refund.note:=p_note; end if;
  if p_new_status='completed' and v_refund.event_type in ('full_refund','partial_refund') then
    select coalesce(sum(amount_minor),0) into v_total from transaction_refunds
     where original_transaction_id=v_original.id and user_id=p_user_id and id<>p_refund_id
       and deleted_at is null and reversed_at is null and status in ('pending','completed')
       and event_type in ('full_refund','partial_refund');
    if v_total+v_refund.amount_minor>v_original.amount_minor then raise exception 'refund_exceeds_original'; end if;
  end if;
  v_before:=to_jsonb(v_refund);
  update transaction_refunds set amount_minor=v_refund.amount_minor,account_id=v_refund.account_id,
    destination_type=v_refund.destination_type,occurred_at=v_refund.occurred_at,note=v_refund.note,status=p_new_status
   where id=p_refund_id;
  if p_new_status='completed' and v_refund.event_type in ('full_refund','partial_refund') then
    perform public.apply_refund_financial_effects(p_user_id,p_refund_id);
  end if;
  insert into audit_log(user_id,actor,action,entity_type,entity_id,before,after)
   values(p_user_id,'web','transition_refund','transaction_refund',p_refund_id,v_before,
     jsonb_build_object('status',p_new_status,'financial_effect_applied',p_new_status='completed'));
  return jsonb_build_object('refund_id',p_refund_id,'status',p_new_status,'financial_effect_applied',p_new_status='completed');
end $$;

create or replace function public.reverse_refund(p_user_id uuid,p_refund_id uuid,p_note text default null)
returns jsonb language plpgsql security definer set search_path=public, pg_temp as $$
declare
  v_refund transaction_refunds;
  v_original transactions;
  v_account accounts;
  v_credit cc_statement_credits;
  v_ledger transactions;
begin
  if p_user_id is distinct from auth.uid() then raise exception 'not_authorized' using errcode='42501'; end if;
  select * into v_refund from transaction_refunds where id=p_refund_id and user_id=p_user_id and deleted_at is null for update;
  if not found then raise exception 'refund_not_found'; end if;
  if v_refund.reversed_at is not null then return jsonb_build_object('refund_id',p_refund_id,'idempotent',true); end if;
  if v_refund.status<>'completed' or not v_refund.financial_effect_applied then raise exception 'refund_has_no_completed_effect'; end if;
  perform pg_advisory_xact_lock(hashtext(v_refund.original_transaction_id::text));
  select * into v_original from transactions where id=v_refund.original_transaction_id and user_id=p_user_id and deleted_at is null for update;
  if not found then raise exception 'transaction_not_found'; end if;
  select * into v_account from accounts where id=v_refund.account_id and user_id=p_user_id for update;
  if not found then raise exception 'account_not_found'; end if;

  if v_account.type='credit_card' then
    select * into v_credit from cc_statement_credits where id=v_refund.statement_credit_id and user_id=p_user_id for update;
    if not found or v_credit.reversed_at is not null then raise exception 'active_statement_credit_not_found'; end if;
    update cc_statement_credit_applications set reversed_at=now()
      where credit_id=v_credit.id and user_id=p_user_id and reversed_at is null;
    update cc_statement_credits set reversed_at=now() where id=v_credit.id;
    update accounts set credit_used_minor=coalesce(credit_used_minor,0)+v_refund.amount_minor,updated_at=now() where id=v_account.id;
  else
    select * into v_ledger from transactions
     where refund_event_id=p_refund_id and refund_effect_type='refund' and deleted_at is null for update;
    if not found then raise exception 'refund_ledger_entry_not_found'; end if;
    perform public.delete_transaction(p_user_id,v_ledger.id,'web');
  end if;
  if v_refund.smart_save_reversal_minor>0 then
    perform public.restore_smart_save_partial(p_user_id,
      (select id from smart_save_allocations where source_transaction_id=v_original.id and user_id=p_user_id),
      v_refund.smart_save_reversal_minor,'refund_restore:'||p_refund_id::text);
  end if;
  update transaction_refunds set status='failed',reversed_at=now(),note=coalesce(p_note,note)
    where id=p_refund_id;
  insert into audit_log(user_id,actor,action,entity_type,entity_id,before,after)
    values(p_user_id,'web','reverse_refund','transaction_refund',p_refund_id,
      jsonb_build_object('status','completed','financial_effect_applied',true),
      jsonb_build_object('status','failed','reversed_at',now(),'note',p_note));
  return jsonb_build_object('refund_id',p_refund_id,'reversed',true);
end $$;

create or replace function public.delete_refund_event(p_user_id uuid,p_refund_id uuid)
returns void language plpgsql security definer set search_path=public, pg_temp as $$
declare v_refund transaction_refunds;
begin
  if p_user_id is distinct from auth.uid() then raise exception 'not_authorized' using errcode='42501'; end if;
  select * into v_refund from transaction_refunds where id=p_refund_id and user_id=p_user_id for update;
  if not found then raise exception 'refund_not_found'; end if;
  if v_refund.financial_effect_applied then raise exception 'completed_refund_must_be_reversed_not_deleted'; end if;
  update transaction_refunds set deleted_at=now() where id=p_refund_id;
  insert into audit_log(user_id,actor,action,entity_type,entity_id,before,after)
   values(p_user_id,'web','delete_refund_event','transaction_refund',p_refund_id,to_jsonb(v_refund),null);
end $$;

revoke all on function public.reverse_smart_save_partial(uuid,uuid,bigint,text),
  public.restore_smart_save_partial(uuid,uuid,bigint,text),
  public.apply_refund_credit_to_obligation(uuid,uuid),
  public.apply_new_obligation_refund_credits(),
  public.apply_refund_financial_effects(uuid,uuid)
  from public,anon,authenticated,service_role;
revoke all on function public.record_refund(
    uuid,uuid,uuid,refund_event_type,bigint,refund_event_status,refund_destination_type,date,text,boolean,boolean),
  public.transition_refund(uuid,uuid,refund_event_status,bigint,uuid,refund_destination_type,date,text),
  public.reverse_refund(uuid,uuid,text),
  public.delete_refund_event(uuid,uuid)
  from public,anon,authenticated,service_role;
grant execute on function public.record_refund(
  uuid,uuid,uuid,refund_event_type,bigint,refund_event_status,refund_destination_type,date,text,boolean,boolean),
  public.transition_refund(uuid,uuid,refund_event_status,bigint,uuid,refund_destination_type,date,text),
  public.reverse_refund(uuid,uuid,text),
  public.delete_refund_event(uuid,uuid)
  to authenticated;
