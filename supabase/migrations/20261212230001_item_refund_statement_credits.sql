-- Route credit-card item refunds through the existing statement-credit ledger.
-- The account balance RPC already decrements credit_used_minor for the refund;
-- this migration adds the durable statement-level application so payable and
-- frozen statement history remain consistent with the main refund lifecycle.
do $$
begin
  if exists (
    select 1
      from public.transactions r
      join public.accounts a on a.id = r.account_id and a.user_id = r.user_id
     where r.type = 'income'
       and r.refund_of_item_id is not null
       and a.type = 'credit_card'
  ) then
    raise exception 'item_refund_rows_exist_review_before_migration';
  end if;
end;
$$;

-- Itemized refunds have a dedicated item-level ledger path. Do not permit
-- the separate transaction_refunds lifecycle to refund the parent total too.
do $$
begin
  if exists (
    select 1
      from public.transaction_refunds r
      join public.transactions t
        on t.id = r.original_transaction_id and t.user_id = r.user_id
     where t.is_itemized
       and r.deleted_at is null
       and r.status in ('pending', 'completed')
  ) then
    raise exception 'itemized_parent_refunds_require_manual_reconciliation';
  end if;
end;
$$;

create function public.guard_main_refund_for_itemized_parent()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_itemized boolean;
begin
  if new.deleted_at is not null or new.status not in ('pending', 'completed') then
    return new;
  end if;
  select is_itemized into v_itemized
    from public.transactions
   where id = new.original_transaction_id and user_id = new.user_id;
  if coalesce(v_itemized, false) then
    raise exception 'itemized_refund_requires_item_refund';
  end if;
  return new;
end;
$$;
revoke all on function public.guard_main_refund_for_itemized_parent()
  from public, anon, authenticated, service_role;
create trigger guard_main_refund_for_itemized_parent
  before insert or update of original_transaction_id, status, deleted_at
  on public.transaction_refunds
  for each row execute function public.guard_main_refund_for_itemized_parent();

create function public.guard_itemized_parent_with_refund_events()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if old.is_itemized
     and (
       new.account_id is distinct from old.account_id
       or new.amount_minor is distinct from old.amount_minor
       or new.category_id is distinct from old.category_id
       or new.occurred_at is distinct from old.occurred_at
       or (old.deleted_at is null and new.deleted_at is not null)
     )
     and exists (
       select 1 from public.transaction_refunds r
        where r.original_transaction_id = old.id
          and r.user_id = old.user_id
          and r.deleted_at is null
          and r.status in ('pending', 'completed')
     )
  then
    raise exception 'transaction_has_refunds';
  end if;
  return new;
end;
$$;
revoke all on function public.guard_itemized_parent_with_refund_events()
  from public, anon, authenticated, service_role;
create trigger guard_itemized_parent_with_refund_events
  before update on public.transactions
  for each row execute function public.guard_itemized_parent_with_refund_events();

alter table public.cc_statement_credits
  add column item_refund_transaction_id uuid
    references public.transactions(id) on delete set null;

create unique index cc_statement_credits_item_refund_transaction_unique
  on public.cc_statement_credits(item_refund_transaction_id)
  where item_refund_transaction_id is not null;

-- Refund source purchase dates are user-entered IST timestamps. The existing
-- refund-credit application routine cast timestamptz to date in the database
-- session timezone (UTC), which can pick the wrong statement for late-IST
-- purchases. Preserve its logic and use the product's explicit IST date.
create or replace function public.apply_refund_credit_to_obligation(
  p_user_id uuid,
  p_credit_id uuid
) returns bigint
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_credit public.cc_statement_credits;
  v_purchase public.transactions;
  v_original_obligation public.credit_card_payment_obligations;
  v_obligation public.credit_card_payment_obligations;
  v_remaining bigint;
  v_due bigint;
  v_applied bigint := 0;
  v_already bigint;
  v_adjustments bigint;
  v_target record;
  v_previous_subject text;
  v_needs_subject boolean := false;
begin
  if p_user_id is distinct from auth.uid() then
    raise exception 'not_authorized' using errcode = '42501';
  end if;
  select * into v_credit from public.cc_statement_credits
   where id = p_credit_id and user_id = p_user_id and reversed_at is null
   for update;
  if not found then raise exception 'statement_credit_not_found'; end if;
  select * into v_purchase from public.transactions
   where id = v_credit.original_transaction_id and user_id = p_user_id;
  if not found then raise exception 'refund_purchase_not_found'; end if;
  if auth.uid() is null and auth.role() = 'service_role' then
    v_previous_subject := current_setting('request.jwt.claim.sub', true);
    perform set_config('request.jwt.claim.sub', p_user_id::text, true);
    v_needs_subject := true;
  end if;
  select * into v_original_obligation from public.credit_card_payment_obligations
   where account_id = v_credit.account_id and user_id = p_user_id
     and (v_purchase.occurred_at at time zone 'Asia/Kolkata')::date between period_start and period_end
   order by statement_date limit 1;
  v_remaining := v_credit.amount_minor;
  select coalesce(sum(amount_applied_minor), 0) into v_already
    from public.cc_statement_credit_applications
   where credit_id = p_credit_id and reversed_at is null;
  v_remaining := greatest(0, v_remaining - v_already);

  if v_remaining > 0 and v_original_obligation.id is not null then
    select * into v_obligation from public.credit_card_payment_obligations
     where id = v_original_obligation.id for update;
    select coalesce(sum(amount_minor), 0) into v_adjustments
      from public.cc_reconciliation_adjustments
     where user_id = p_user_id and obligation_id = v_obligation.id
       and source_evidence = 'user_confirmed';
    select coalesce(sum(amount_applied_minor), 0) into v_already
      from public.cc_statement_credit_applications
     where obligation_id = v_obligation.id and reversed_at is null;
    v_due := greatest(0, v_obligation.statement_balance_minor - v_obligation.paid_minor - v_adjustments - v_already);
    v_applied := least(v_remaining, v_due);
    if v_applied > 0 then
      insert into public.cc_statement_credit_applications(user_id, credit_id, obligation_id, amount_applied_minor)
      values (p_user_id, p_credit_id, v_obligation.id, v_applied);
      v_remaining := v_remaining - v_applied;
    end if;
  end if;

  if v_remaining > 0 and v_original_obligation.id is not null then
    for v_target in
      select id from public.credit_card_payment_obligations
       where account_id = v_credit.account_id and user_id = p_user_id
         and period_start > v_original_obligation.period_end
         and status in ('unpaid', 'partial')
       order by period_start, statement_date for update
    loop
      select * into v_obligation from public.credit_card_payment_obligations where id = v_target.id;
      select coalesce(sum(amount_minor), 0) into v_adjustments
        from public.cc_reconciliation_adjustments
       where user_id = p_user_id and obligation_id = v_obligation.id
         and source_evidence = 'user_confirmed';
      select coalesce(sum(amount_applied_minor), 0) into v_already
        from public.cc_statement_credit_applications
       where obligation_id = v_obligation.id and reversed_at is null;
      v_due := greatest(0, v_obligation.statement_balance_minor - v_obligation.paid_minor - v_adjustments - v_already);
      if v_due <= 0 then continue; end if;
      v_applied := least(v_remaining, v_due);
      insert into public.cc_statement_credit_applications(user_id, credit_id, obligation_id, amount_applied_minor)
      values (p_user_id, p_credit_id, v_obligation.id, v_applied);
      v_remaining := v_remaining - v_applied;
      exit when v_remaining = 0;
    end loop;
  end if;
  if v_needs_subject then
    perform set_config('request.jwt.claim.sub', coalesce(v_previous_subject, ''), true);
  end if;
  return v_credit.amount_minor - v_remaining;
end;
$$;

create function public.link_item_refund_statement_credit()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_account public.accounts;
  v_item public.transaction_items;
  v_purchase public.transactions;
  v_credit_id uuid;
  v_previous_subject text;
  v_needs_subject boolean := false;
begin
  if auth.uid() is null and auth.role() <> 'service_role' then
    raise exception 'not_authorized' using errcode = '42501';
  end if;
  if auth.uid() is not null and auth.uid() is distinct from new.user_id then
    raise exception 'not_authorized' using errcode = '42501';
  end if;
  if tg_op = 'INSERT' then
    if new.deleted_at is not null or new.type <> 'income' or new.refund_of_item_id is null then
      return new;
    end if;

    select * into v_item
      from public.transaction_items
     where id = new.refund_of_item_id
       and user_id = new.user_id
       and deleted_at is null;
    if not found then raise exception 'transaction_item_not_found'; end if;

    select * into v_purchase
      from public.transactions
     where id = v_item.transaction_id
       and user_id = new.user_id
       and is_itemized
       and type = 'expense'
       and deleted_at is null;
    if not found or new.category_id is distinct from v_item.category_id then
      raise exception 'invalid_item_refund';
    end if;

    select * into v_account
      from public.accounts
     where id = new.account_id and user_id = new.user_id;
    if not found then raise exception 'account_not_eligible'; end if;
    if v_account.type <> 'credit_card' then return new; end if;

    insert into public.cc_statement_credits (
      user_id, account_id, source, amount_minor, original_transaction_id,
      item_refund_transaction_id, note
    ) values (
      new.user_id, new.account_id, 'refund', new.amount_minor,
      v_purchase.id, new.id, coalesce(new.item_name, new.description, 'Item refund')
    )
    on conflict (item_refund_transaction_id)
      where item_refund_transaction_id is not null
    do nothing
    returning id into v_credit_id;

    if v_credit_id is null then
      select id into v_credit_id
        from public.cc_statement_credits
       where item_refund_transaction_id = new.id
         and user_id = new.user_id
         and reversed_at is null;
    end if;
    if v_credit_id is null then raise exception 'item_refund_statement_credit_missing'; end if;

    -- apply_refund_credit_to_obligation verifies auth.uid(). Trusted
    -- service-role invocations scope that claim to the already-validated
    -- owner only for this transaction.
    if auth.uid() is null and auth.role() = 'service_role' then
      v_previous_subject := current_setting('request.jwt.claim.sub', true);
      perform set_config('request.jwt.claim.sub', new.user_id::text, true);
      v_needs_subject := true;
    elsif auth.uid() is distinct from new.user_id then
      raise exception 'not_authorized' using errcode = '42501';
    end if;
    perform public.apply_refund_credit_to_obligation(new.user_id, v_credit_id);
    if v_needs_subject then
      perform set_config('request.jwt.claim.sub', coalesce(v_previous_subject, ''), true);
    end if;
    return new;
  end if;

  if tg_op = 'UPDATE'
     and old.deleted_at is null
     and new.deleted_at is not null
     and old.refund_of_item_id is not null
     and old.type = 'income' then
    select * into v_account
      from public.accounts
     where id = old.account_id and user_id = old.user_id;
    if found and v_account.type = 'credit_card' then
      update public.cc_statement_credit_applications
         set reversed_at = now()
       where user_id = old.user_id
         and credit_id in (
           select id from public.cc_statement_credits
            where user_id = old.user_id
              and item_refund_transaction_id = old.id
              and reversed_at is null
         )
         and reversed_at is null;
      update public.cc_statement_credits
         set reversed_at = now()
       where user_id = old.user_id
         and item_refund_transaction_id = old.id
         and reversed_at is null;
    end if;
  end if;
  return new;
end;
$$;

revoke all on function public.link_item_refund_statement_credit()
  from public, anon, authenticated, service_role;

create trigger link_item_refund_statement_credit
  after insert or update of deleted_at on public.transactions
  for each row execute function public.link_item_refund_statement_credit();

-- Keep the existing refund lifecycle's automatic carry-forward and
-- payment-reversal retry behavior for item-refund statement credits too.
create or replace function public.apply_new_obligation_refund_credits()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_credit record;
  v_previous_subject text;
  v_needs_subject boolean := false;
begin
  if auth.role() is distinct from 'service_role'
     and (auth.uid() is null or auth.uid() is distinct from new.user_id) then
    raise exception 'not_authorized' using errcode = '42501';
  end if;
  if auth.uid() is null and auth.role() = 'service_role' then
    v_previous_subject := current_setting('request.jwt.claim.sub', true);
    perform set_config('request.jwt.claim.sub', new.user_id::text, true);
    v_needs_subject := true;
  end if;
  for v_credit in
    select c.id from public.cc_statement_credits c
     where c.user_id = new.user_id
       and c.account_id = new.account_id
       and c.source = 'refund'
       and c.reversed_at is null
       and c.amount_minor > (
         select coalesce(sum(a.amount_applied_minor), 0)
           from public.cc_statement_credit_applications a
          where a.credit_id = c.id and a.reversed_at is null
       )
     order by c.created_at, c.id
  loop
    perform public.apply_refund_credit_to_obligation(new.user_id, v_credit.id);
  end loop;
  if v_needs_subject then
    perform set_config('request.jwt.claim.sub', coalesce(v_previous_subject, ''), true);
  end if;
  return new;
end;
$$;

create or replace function public.reapply_unallocated_source_refunds()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_credit record;
  v_previous_subject text;
  v_needs_subject boolean := false;
begin
  if auth.role() is distinct from 'service_role'
     and (auth.uid() is null or auth.uid() is distinct from new.user_id) then
    raise exception 'not_authorized' using errcode = '42501';
  end if;
  if new.paid_minor >= old.paid_minor then return new; end if;
  if auth.uid() is null and auth.role() = 'service_role' then
    v_previous_subject := current_setting('request.jwt.claim.sub', true);
    perform set_config('request.jwt.claim.sub', new.user_id::text, true);
    v_needs_subject := true;
  end if;
  for v_credit in
    select c.id from public.cc_statement_credits c
     join public.transactions purchase
       on purchase.id = c.original_transaction_id and purchase.user_id = c.user_id
     where c.user_id = new.user_id
       and c.account_id = new.account_id
       and c.source = 'refund'
       and c.reversed_at is null
       and (purchase.occurred_at at time zone 'Asia/Kolkata')::date
             between new.period_start and new.period_end
       and c.amount_minor > (
         select coalesce(sum(a.amount_applied_minor), 0)
           from public.cc_statement_credit_applications a
          where a.credit_id = c.id and a.reversed_at is null
       )
     order by c.created_at, c.id
  loop
    perform public.apply_refund_credit_to_obligation(new.user_id, v_credit.id);
  end loop;
  if v_needs_subject then
    perform set_config('request.jwt.claim.sub', coalesce(v_previous_subject, ''), true);
  end if;
  return new;
end;
$$;

alter function public.apply_refund_credit_to_obligation(uuid, uuid)
  set search_path = public, pg_temp;
alter function public.apply_new_obligation_refund_credits()
  set search_path = public, pg_temp;
alter function public.reapply_unallocated_source_refunds()
  set search_path = public, pg_temp;
revoke all on function public.apply_refund_credit_to_obligation(uuid, uuid)
  from public, anon, authenticated, service_role;
revoke all on function public.guard_main_refund_for_itemized_parent(),
  public.guard_itemized_parent_with_refund_events(),
  public.link_item_refund_statement_credit(),
  public.apply_new_obligation_refund_credits(),
  public.reapply_unallocated_source_refunds()
  from public, anon, authenticated, service_role;

comment on column public.cc_statement_credits.item_refund_transaction_id is
  'Unique source item-refund ledger transaction; lets deletion reverse its statement-credit applications exactly once.';

-- Generic deleteTransaction confirmations that target a main refund ledger row
-- must reverse the refund event, not call the ordinary transaction delete RPC.
create function public.confirm_refund_transaction_delete(
  p_user_id uuid,
  p_confirmation_id uuid,
  p_actor audit_actor default 'web'
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_confirmation public.pending_confirmations;
  v_transaction public.transactions;
  v_previous_subject text;
  v_needs_subject boolean := false;
begin
  if auth.uid() is distinct from p_user_id and auth.role() is distinct from 'service_role' then
    raise exception 'not_authorized' using errcode = '42501';
  end if;
  select * into v_confirmation
    from public.pending_confirmations
   where id = p_confirmation_id and user_id = p_user_id
   for update;
  if not found then raise exception 'confirmation_not_found'; end if;
  if v_confirmation.status <> 'pending' then raise exception 'confirmation_not_pending'; end if;
  if v_confirmation.expires_at <= now() then
    update public.pending_confirmations set status = 'expired' where id = p_confirmation_id;
    return jsonb_build_object('error', 'confirmation_expired');
  end if;
  if v_confirmation.command_type <> 'deleteTransaction' then
    raise exception 'unsupported_command_type';
  end if;

  select * into v_transaction
    from public.transactions
   where id = (v_confirmation.payload->>'transactionId')::uuid
     and user_id = p_user_id
     and deleted_at is null
     and refund_event_id is not null
   for update;
  if not found then raise exception 'refund_transaction_not_found'; end if;

  if auth.uid() is null and auth.role() = 'service_role' then
    v_previous_subject := current_setting('request.jwt.claim.sub', true);
    perform set_config('request.jwt.claim.sub', p_user_id::text, true);
    v_needs_subject := true;
  end if;
  perform public.reverse_refund(
    p_user_id, v_transaction.refund_event_id, 'Refund reversed from approved transaction deletion'
  );
  if v_needs_subject then
    perform set_config('request.jwt.claim.sub', coalesce(v_previous_subject, ''), true);
  end if;

  update public.pending_confirmations
     set status = 'confirmed', confirmed_at = now()
   where id = p_confirmation_id;
  insert into public.audit_log(user_id, actor, action, entity_type, entity_id, before, after)
  values (
    p_user_id, p_actor, 'command_confirmed', 'pending_confirmation', p_confirmation_id,
    null, jsonb_build_object('commandType', 'deleteTransaction',
      'transactionId', v_transaction.id, 'refundEventId', v_transaction.refund_event_id)
  );
  return jsonb_build_object('deleted', true, 'transactionId', v_transaction.id, 'refundReversed', true);
end;
$$;

revoke all on function public.confirm_refund_transaction_delete(uuid, uuid, audit_actor)
  from public, anon;
grant execute on function public.confirm_refund_transaction_delete(uuid, uuid, audit_actor)
  to authenticated, service_role;
