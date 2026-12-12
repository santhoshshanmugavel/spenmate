-- Settlements preserve the cash ledger and the gross, frozen card statement.
-- A non-cash application never goes through the payment/advance pool.
drop index public.transactions_refund_event_unique;
update public.transactions set refund_effect_type = 'refund'
 where refund_event_id is not null and refund_effect_type is null;

alter table public.transaction_refunds drop constraint transaction_refunds_amount_positive;
alter table public.transaction_refunds add check
  (amount_minor > 0 or (event_type = 'cancellation_no_refund' and amount_minor = 0));

revoke insert, update, delete, truncate on public.transaction_refunds from public, anon, authenticated;
grant select on public.transaction_refunds to authenticated;

create function public.statement_non_cash_minor(p_obligation_id uuid)
returns bigint language sql stable set search_path = public, pg_temp as $$
  select coalesce((select sum(a.amount_applied_minor) from cc_statement_credit_applications a
                    join cc_statement_credits c on c.id=a.credit_id
                    where a.obligation_id = p_obligation_id and a.reversed_at is null
                      and c.reversed_at is null), 0)
       + coalesce((select sum(amount_minor) from cc_reconciliation_adjustments
                    where obligation_id = p_obligation_id and source_evidence = 'user_confirmed'), 0)
$$;

create or replace function public.statement_remaining_payable_minor(
  p_obligation_id uuid,
  p_cash_paid_minor bigint default null
)
returns bigint language sql stable security definer set search_path=public, pg_temp as $$
  select greatest(0::bigint,
    o.statement_balance_minor
    - public.statement_non_cash_minor(o.id)
    - coalesce(p_cash_paid_minor,o.paid_minor))
    from credit_card_payment_obligations o where o.id=p_obligation_id
$$;
revoke all on function public.statement_remaining_payable_minor(uuid,bigint) from public,anon,authenticated,service_role;
revoke all on function public.statement_non_cash_minor(uuid) from public,anon,authenticated,service_role;

create or replace function public.apply_refund_credit_to_obligation(p_user_id uuid, p_credit_id uuid)
returns bigint language plpgsql security definer set search_path = public, pg_temp as $$
declare
  credit cc_statement_credits;
  purchase_day date;
  source_statement credit_card_payment_obligations;
  statement credit_card_payment_obligations;
  available bigint;
  payable bigint;
  applied bigint;
begin
  select * into strict credit from cc_statement_credits
   where id = p_credit_id and user_id = p_user_id and reversed_at is null for update;
  select (occurred_at at time zone 'Asia/Kolkata')::date into strict purchase_day
    from transactions where id = credit.original_transaction_id and user_id = p_user_id
     and account_id = credit.account_id;
  select * into source_statement from credit_card_payment_obligations
   where user_id = p_user_id and account_id = credit.account_id
     and purchase_day between period_start and period_end order by statement_date limit 1;
  if not found then return 0; end if;
  select credit.amount_minor - coalesce(sum(amount_applied_minor), 0) into available
    from cc_statement_credit_applications where credit_id = credit.id and reversed_at is null;
  -- Oldest first, starting strictly with the source period. An earlier or
  -- overlapping unrelated bill is never eligible. Continue only after payoff.
  for statement in select * from credit_card_payment_obligations
    where user_id = p_user_id and account_id = credit.account_id
      and (id = source_statement.id or period_start > source_statement.period_end)
    order by period_start, statement_date, id for update
  loop
    exit when available <= 0;
    payable := public.statement_remaining_payable_minor(statement.id);
    applied := least(available, payable);
    if applied > 0 then
      insert into cc_statement_credit_applications(user_id, credit_id, obligation_id, amount_applied_minor)
        values(p_user_id, credit.id, statement.id, applied)
        on conflict (credit_id, obligation_id) where reversed_at is null do update
          set amount_applied_minor = cc_statement_credit_applications.amount_applied_minor + excluded.amount_applied_minor;
      available := available - applied;
      update credit_card_payment_obligations set status =
        case when applied = payable then 'paid' else 'partial' end where id = statement.id;
    end if;
    exit when payable > applied;
  end loop;
  return credit.amount_minor - available;
end $$;

-- If a payment reversal reopens its source statement, retry any remaining
-- refund credit against that source statement before it can carry forward.
create or replace function public.reapply_unallocated_source_refunds()
returns trigger language plpgsql security definer set search_path=public, pg_temp as $$
declare c record;
begin
  if new.paid_minor >= old.paid_minor then return new; end if;
  for c in
    select sc.id from cc_statement_credits sc
    join transactions purchase on purchase.id=sc.original_transaction_id
    where sc.user_id=new.user_id and sc.account_id=new.account_id
      and sc.source='refund' and sc.reversed_at is null
      and purchase.occurred_at::date between new.period_start and new.period_end
      and sc.amount_minor > (select coalesce(sum(a.amount_applied_minor),0)
          from cc_statement_credit_applications a
         where a.credit_id=sc.id and a.reversed_at is null)
    order by sc.created_at,sc.id
  loop
    perform public.apply_refund_credit_to_obligation(new.user_id,c.id);
  end loop;
  return new;
end $$;
create trigger reapply_unallocated_refunds_after_payment_reversal
  after update of paid_minor on public.credit_card_payment_obligations
  for each row when (new.paid_minor < old.paid_minor)
  execute function public.reapply_unallocated_source_refunds();

create or replace function public.apply_new_obligation_refund_credits() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare credit record;
begin
  for credit in select c.id from cc_statement_credits c where c.user_id = new.user_id
    and c.account_id = new.account_id and c.source = 'refund' and c.reversed_at is null
    and c.amount_minor > (select coalesce(sum(amount_applied_minor), 0)
      from cc_statement_credit_applications where credit_id = c.id and reversed_at is null)
    order by c.created_at, c.id
  loop
    perform public.apply_refund_credit_to_obligation(new.user_id, credit.id);
  end loop;
  return new;
end $$;

-- The refund receipt and its compensating debit are separate posted entries.
-- For cards the live account update belongs to the statement-credit operation;
-- its reporting entry is inserted directly so the liability changes only once.
create function public.post_card_refund_ledger() returns trigger
language plpgsql set search_path = public as $$
begin
  insert into transactions(user_id,account_id,type,amount_minor,currency,category_id,
    occurred_at,merchant,description,plan_id,refund_event_id,refund_effect_type)
    select new.user_id,new.account_id,'income',new.amount_minor,t.currency,t.category_id,
      new.occurred_at,t.merchant,'Card refund',t.plan_id,new.id,'refund'
      from transactions t where t.id = new.original_transaction_id;
  return new;
end $$;
create trigger post_card_refund after update of financial_effect_applied on public.transaction_refunds
for each row when (not old.financial_effect_applied and new.financial_effect_applied and new.statement_credit_id is not null)
execute function public.post_card_refund_ledger();

-- Refuse an ambiguous legacy completion rather than posting money twice.
-- Receipts recorded before the applied flag have either a bank ledger or a
-- linked card credit. Only the old card implementation omitted the liability delta.
do $$
declare r transaction_refunds;
begin
  for r in select * from transaction_refunds where status='completed'
    and event_type in ('full_refund','partial_refund') and deleted_at is null
    and not financial_effect_applied for update
  loop
    if r.statement_credit_id is not null then
      perform 1 from cc_statement_credits where id=r.statement_credit_id
        and original_transaction_id=r.original_transaction_id and account_id=r.account_id
        and user_id=r.user_id and amount_minor=r.amount_minor and reversed_at is null;
      if not found then raise exception 'legacy credit requires reconciliation: %', r.id; end if;
      update cc_statement_credit_applications set reversed_at=now()
        where credit_id=r.statement_credit_id and reversed_at is null;
      update accounts set credit_used_minor=credit_used_minor-r.amount_minor where id=r.account_id and user_id=r.user_id;
      perform apply_refund_credit_to_obligation(r.user_id,r.statement_credit_id);
    elsif not exists(select from transactions where refund_event_id=r.id and deleted_at is null
        and user_id=r.user_id and account_id=r.account_id and amount_minor=r.amount_minor and type='income') then
      raise exception 'legacy completed refund has no matching ledger; reconcile event %',r.id;
    end if;
    update transaction_refunds set financial_effect_applied=true where id=r.id;
  end loop;
end $$;
-- Existing Stage 2.4 card credits already changed liability. Only add their
-- reporting history; do not debit or credit the account again.
insert into transactions(user_id,account_id,type,amount_minor,currency,category_id,occurred_at,
  merchant,description,plan_id,refund_event_id,refund_effect_type)
select r.user_id,r.account_id,'income',r.amount_minor,t.currency,t.category_id,r.occurred_at,
  t.merchant,'Card refund',t.plan_id,r.id,'refund'
from transaction_refunds r join transactions t on t.id=r.original_transaction_id
where r.financial_effect_applied and r.statement_credit_id is not null
  and not exists(select from transactions l where l.refund_event_id=r.id and l.refund_effect_type='refund');
-- The previous reversal already restored the balance. Retain that balance
-- while making both sides of the historical reversal visible.
update transactions l set deleted_at=null from transaction_refunds r
where r.id=l.refund_event_id and r.reversed_at is not null and l.refund_effect_type='refund';
insert into transactions(user_id,account_id,type,amount_minor,currency,category_id,occurred_at,
  merchant,description,plan_id,refund_event_id,refund_effect_type)
select l.user_id,l.account_id,'expense',l.amount_minor,l.currency,l.category_id,r.reversed_at,
  l.merchant,'Refund reversal',l.plan_id,r.id,'reversal'
from transaction_refunds r join transactions l on l.refund_event_id=r.id and l.refund_effect_type='refund'
where r.reversed_at is not null;

create or replace function public.reverse_refund(p_user_id uuid,p_refund_id uuid,p_note text default null)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  receipt transaction_refunds;
  ledger transactions;
  obligation_id_to_refresh uuid;
  allocation smart_save_allocations;
  net_reversed bigint;
  target bigint;
begin
  if auth.uid() is distinct from p_user_id then raise exception 'not_authorized' using errcode='42501'; end if;
  select * into strict receipt from transaction_refunds where id=p_refund_id and user_id=p_user_id and deleted_at is null for update;
  if receipt.reversed_at is not null then return jsonb_build_object('refund_id',receipt.id,'idempotent',true); end if;
  if receipt.status <> 'completed' or not receipt.financial_effect_applied then raise exception 'refund_not_completed'; end if;
  perform pg_advisory_xact_lock(hashtext(receipt.original_transaction_id::text));
  select * into strict ledger from transactions where user_id=p_user_id and refund_event_id=receipt.id
    and refund_effect_type='refund' and deleted_at is null for update;
  perform 1 from accounts where id=receipt.account_id and user_id=p_user_id for update;
  if receipt.statement_credit_id is null then
    update accounts set balance_minor=balance_minor-receipt.amount_minor where id=receipt.account_id;
  else
    update accounts set credit_used_minor=credit_used_minor+receipt.amount_minor where id=receipt.account_id;
    update cc_statement_credits set reversed_at=now() where id=receipt.statement_credit_id and user_id=p_user_id and reversed_at is null;
    if not found then raise exception 'missing_active_credit'; end if;
    for obligation_id_to_refresh in update cc_statement_credit_applications set reversed_at=now()
      where credit_id=receipt.statement_credit_id and reversed_at is null returning obligation_id
    loop
      update credit_card_payment_obligations set status = case
        when statement_remaining_payable_minor(id) = 0 then 'paid'
        when paid_minor + statement_non_cash_minor(id) > 0 then 'partial' else 'unpaid' end
        where id=obligation_id_to_refresh;
    end loop;
  end if;
  insert into transactions(user_id, account_id, type, amount_minor, currency, category_id,
    occurred_at, merchant, description, plan_id, refund_event_id, refund_effect_type)
    values(p_user_id,receipt.account_id,'expense',receipt.amount_minor,ledger.currency,ledger.category_id,
      now(),ledger.merchant,'Refund reversal',ledger.plan_id,receipt.id,'reversal');
  update transaction_refunds set reversed_at=now(),status='voided' where id=receipt.id;
  select * into allocation from smart_save_allocations where user_id=p_user_id
    and source_transaction_id=receipt.original_transaction_id for update;
  if found then
    select coalesce(sum(case when event_type='reversed' then amount_minor else -amount_minor end),0)
      into net_reversed from smart_save_events where allocation_id=allocation.id
      and (idempotency_key like 'refund_reversal:%' or idempotency_key like 'refund_restore:%')
      and event_type in ('reversed','restored');
    select round(allocation.contribution_minor::numeric * coalesce(sum(r.amount_minor),0)
                 / t.amount_minor) into target from transactions t left join transaction_refunds r
      on r.original_transaction_id=t.id and r.financial_effect_applied and r.reversed_at is null
      where t.id=receipt.original_transaction_id group by t.amount_minor;
    if net_reversed > target then
      perform restore_smart_save_partial(p_user_id,allocation.id,net_reversed-target,'refund_restore:'||receipt.id);
      update smart_save_allocations set status='confirmed' where id=allocation.id and status='reversed';
    end if;
  end if;
  insert into audit_log(user_id,actor,action,entity_type,entity_id,before,after)
    values(p_user_id,'web','reverse_refund','transaction_refund',receipt.id,to_jsonb(receipt),
      jsonb_build_object('status','voided','note',p_note,'receipt_transaction_id',ledger.id));
  return jsonb_build_object('refund_id',receipt.id,'reversed',true);
end $$;

-- Only the lifecycle/trigger owner may invoke these helpers.
revoke all on function public.apply_refund_credit_to_obligation(uuid,uuid),
  public.apply_refund_financial_effects(uuid,uuid), public.reverse_smart_save_partial(uuid,uuid,bigint,text),
  public.restore_smart_save_partial(uuid,uuid,bigint,text)
  from public,anon,authenticated,service_role;

create function public.validate_refund_destination() returns trigger
language plpgsql set search_path=public as $$
declare purchase transactions;
declare destination accounts;
begin
  select * into strict purchase from transactions where id=new.original_transaction_id
    and user_id=new.user_id and deleted_at is null;
  select * into strict destination from accounts where id=new.account_id and user_id=new.user_id
    and deleted_at is null and not is_archived;
  if purchase.type <> 'expense' or purchase.refund_event_id is not null
     or purchase.transfer_pair_id is not null or purchase.currency <> destination.currency
     or destination.type not in ('bank','cash','credit_card')
     or (new.destination_type='statement_credit') <> (destination.type='credit_card')
     or (new.destination_type='different_account') <> (purchase.account_id <> destination.id)
  then raise exception 'invalid_refund_destination'; end if;
  return new;
end $$;
create trigger validate_refund_destination before insert or update of account_id, destination_type
on public.transaction_refunds for each row execute function public.validate_refund_destination();

create function public.protect_refund_ledger() returns trigger
language plpgsql set search_path=public as $$
begin
  if old.refund_event_id is not null or exists (select 1 from transaction_refunds
      where original_transaction_id=old.id and deleted_at is null) then
    raise exception 'transaction_has_refund_history';
  end if;
  return new;
end $$;
create trigger protect_refund_ledger before update of deleted_at,account_id,type,amount_minor,
  currency,category_id,occurred_at on public.transactions for each row execute function public.protect_refund_ledger();

-- Other credit sources remain editable via the existing policies. Refund
-- applications and their parent credit can only be changed by the RPC owner.
create policy refund_credit_insert on cc_statement_credits as restrictive for insert to authenticated
  with check (source <> 'refund');
create policy refund_credit_update on cc_statement_credits as restrictive for update to authenticated
  using (source <> 'refund') with check (source <> 'refund');
create policy refund_credit_delete on cc_statement_credits as restrictive for delete to authenticated
  using (source <> 'refund');
create policy credit_application_insert on cc_statement_credit_applications as restrictive for insert to authenticated
  with check (exists (select from cc_statement_credits c where c.id=credit_id and c.user_id=auth.uid() and c.source<>'refund'));
create policy credit_application_update on cc_statement_credit_applications as restrictive for update to authenticated
  using (exists (select from cc_statement_credits c where c.id=credit_id and c.user_id=auth.uid() and c.source<>'refund'));
create policy credit_application_delete on cc_statement_credit_applications as restrictive for delete to authenticated
  using (exists (select from cc_statement_credits c where c.id=credit_id and c.user_id=auth.uid() and c.source<>'refund'));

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
  p_new_status:=coalesce(p_new_status,v_refund.status);
  v_before:=to_jsonb(v_refund);
  if v_refund.reversed_at is not null or v_refund.financial_effect_applied then
    if p_new_status is distinct from v_refund.status or p_amount_minor is not null or p_account_id is not null or p_destination_type is not null or p_occurred_at is not null or p_note is not null then
      raise exception 'completed_refund_requires_explicit_reversal';
    end if;
    return jsonb_build_object('refund_id',p_refund_id,'status',v_refund.status,'idempotent',true);
  end if;
  if v_refund.status not in ('pending','failed') or p_new_status not in ('pending','completed','failed','voided') then
    raise exception 'invalid_refund_transition';
  end if;
  if p_amount_minor is not null then v_refund.amount_minor:=p_amount_minor; end if;
  if p_account_id is not null then v_refund.account_id:=p_account_id; end if;
  if p_destination_type is not null then v_refund.destination_type:=p_destination_type; end if;
  if p_occurred_at is not null then v_refund.occurred_at:=p_occurred_at; end if;
  if p_note is not null then v_refund.note:=p_note; end if;
  if p_new_status in ('pending','completed') and v_refund.event_type in ('full_refund','partial_refund') then
    select coalesce(sum(amount_minor),0) into v_total from transaction_refunds
     where original_transaction_id=v_original.id and user_id=p_user_id and id<>p_refund_id
       and deleted_at is null and reversed_at is null and status in ('pending','completed')
       and event_type in ('full_refund','partial_refund');
    if v_total+v_refund.amount_minor>v_original.amount_minor then raise exception 'refund_exceeds_original'; end if;
  end if;
  update transaction_refunds set amount_minor=v_refund.amount_minor,account_id=v_refund.account_id,
    destination_type=v_refund.destination_type,occurred_at=v_refund.occurred_at,note=v_refund.note,status=p_new_status
   where id=p_refund_id;
  if p_new_status='completed' and v_refund.event_type in ('full_refund','partial_refund') then
    perform public.apply_refund_financial_effects(p_user_id,p_refund_id);
  end if;
  insert into audit_log(user_id,actor,action,entity_type,entity_id,before,after)
   values(p_user_id,'web','transition_refund','transaction_refund',p_refund_id,v_before,
     (select to_jsonb(r) from transaction_refunds r where id=p_refund_id));
  return jsonb_build_object('refund_id',p_refund_id,'status',p_new_status,'financial_effect_applied',(select financial_effect_applied from transaction_refunds where id=p_refund_id));
end $$;

-- Preserve all unrelated confirmation branches. Normalize historical command
-- names at dispatch, without changing any saved proposal or its expiry.
alter function public.confirm_command(uuid,uuid,audit_actor) rename to confirm_command_pre_settlement;
revoke all on function public.confirm_command_pre_settlement(uuid,uuid,audit_actor)
  from public,anon,authenticated,service_role;
alter function public.confirm_command_pre_settlement(uuid,uuid,audit_actor)
  set search_path=public,pg_temp;
create function public.confirm_command(p_user_id uuid,p_confirmation_id uuid,p_actor audit_actor default 'spensa')
returns jsonb language plpgsql security definer set search_path=public, pg_temp as $$
declare proposal pending_confirmations;
declare result jsonb;
begin
  if auth.uid() is distinct from p_user_id and current_setting('role',true) is distinct from 'service_role'
    then raise exception 'not_authorized'; end if;
  select * into strict proposal from pending_confirmations where user_id=p_user_id and id=p_confirmation_id for update;
  if proposal.command_type not in ('recordRefund','updateRefund','updateRefundEvent','deleteRefund','deleteRefundEvent','transitionRefund','reverseRefund') then
    return confirm_command_pre_settlement(p_user_id,p_confirmation_id,p_actor);
  end if;
  if auth.uid() is distinct from p_user_id then raise exception 'not_authorized'; end if;
  if proposal.status <> 'pending' then raise exception 'confirmation_not_pending'; end if;
  if now() >= proposal.expires_at then
    update pending_confirmations set status='expired' where id=proposal.id;
    return jsonb_build_object('error','confirmation_expired');
  end if;
  if proposal.command_type='reverseRefund' then
    result := reverse_refund(p_user_id,(proposal.payload->>'refundId')::uuid,proposal.payload->>'note');
  elsif proposal.command_type in ('deleteRefund','deleteRefundEvent') then
    perform delete_refund_event(p_user_id,(proposal.payload->>'refundId')::uuid);
    result := jsonb_build_object('deleted',true);
  elsif proposal.command_type='recordRefund' then
    result := record_refund(p_user_id,(proposal.payload->>'originalTransactionId')::uuid,
      (proposal.payload->>'accountId')::uuid,(proposal.payload->>'eventType')::refund_event_type,
      (proposal.payload->>'amountMinor')::bigint,coalesce((proposal.payload->>'status')::refund_event_status,'pending'),
      coalesce((proposal.payload->>'destinationType')::refund_destination_type,'same_account'),
      (proposal.payload->>'occurredAt')::date,proposal.payload->>'note');
  elsif proposal.command_type='transitionRefund' then
    result := transition_refund(p_user_id,(proposal.payload->>'refundId')::uuid,
      (proposal.payload->>'newStatus')::refund_event_status);
  else
    result := transition_refund(p_user_id,(proposal.payload->>'refundId')::uuid,
      (proposal.payload->>'status')::refund_event_status,(proposal.payload->>'amountMinor')::bigint,
      (proposal.payload->>'accountId')::uuid,(proposal.payload->>'destinationType')::refund_destination_type,
      (proposal.payload->>'occurredAt')::date,proposal.payload->>'note');
  end if;
  update pending_confirmations set status='confirmed',confirmed_at=now() where id=proposal.id;
  insert into audit_log(user_id,actor,action,entity_type,entity_id,after) values
    (p_user_id,p_actor,'command_confirmed',proposal.command_type,proposal.id,result);
  return result;
end $$;
revoke all on function public.confirm_command(uuid,uuid,audit_actor) from public,anon;
grant execute on function public.confirm_command(uuid,uuid,audit_actor) to authenticated,service_role;

create policy refund_ledger_insert on transactions as restrictive for insert to authenticated
  with check (refund_event_id is null and refund_effect_type is null);
create policy refund_ledger_update on transactions as restrictive for update to authenticated
  using (refund_event_id is null) with check (refund_event_id is null and refund_effect_type is null);
create policy refund_ledger_delete on transactions as restrictive for delete to authenticated
  using (refund_event_id is null and not exists(select from transaction_refunds where original_transaction_id=transactions.id));
revoke all on function public.record_refund(uuid,uuid,uuid,refund_event_type,bigint,refund_event_status,refund_destination_type,date,text,boolean,boolean),
  public.transition_refund(uuid,uuid,refund_event_status,bigint,uuid,refund_destination_type,date,text),
  public.delete_refund_event(uuid,uuid),public.reverse_refund(uuid,uuid,text) from public,anon,service_role;

revoke all on function public.reapply_unallocated_source_refunds(),
  public.apply_new_obligation_refund_credits(),
  public.post_card_refund_ledger(),
  public.validate_refund_destination(),
  public.protect_refund_ledger()
  from public,anon,authenticated,service_role;
