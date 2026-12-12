-- A read may materialize a zero-balance, paid obligation before a user imports
-- or backdates the first transaction in that cycle. Such an empty placeholder
-- is not a frozen statement. Allow it to receive the newly finalized balance,
-- then the shared upsert drains any available advance pool.
--
-- Rollback note: restoring the previous status <> 'paid' predicate makes
-- zero-balance placeholders immutable and can strand credits/advances.
create or replace function public.upsert_cc_obligation(
  p_user_id                 uuid,
  p_account_id              uuid,
  p_statement_date          date,
  p_period_start            date,
  p_period_end              date,
  p_statement_balance_minor bigint,
  p_due_date                date
) returns json
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  v_obligation_id uuid;
  v_existing      credit_card_payment_obligations;
  v_paid          bigint;
  v_remaining     bigint;
  v_balance       bigint;
  v_status        text;
  v_drained       bigint;
  v_is_new        boolean := false;
begin
  if auth.uid() is null or p_user_id is distinct from auth.uid() then
    raise exception 'not_authorized';
  end if;

  perform 1 from public.accounts
   where id = p_account_id and user_id = p_user_id and type = 'credit_card'
   for share;
  if not found then raise exception 'account_not_eligible'; end if;

  perform pg_advisory_xact_lock(hashtext(p_account_id::text));

  insert into credit_card_payment_obligations
    (user_id, account_id, statement_date, period_start, period_end,
     statement_balance_minor, paid_minor, status, due_date, original_due_date)
  values
    (p_user_id, p_account_id, p_statement_date, p_period_start, p_period_end,
     p_statement_balance_minor, 0, 'unpaid', p_due_date, p_due_date)
  on conflict (account_id, statement_date) do nothing
  returning id into v_obligation_id;

  if v_obligation_id is not null then
    v_is_new := true;
    v_paid := 0;
    v_balance := p_statement_balance_minor;
    v_status := 'unpaid';
  else
    select * into v_existing
      from credit_card_payment_obligations
     where account_id = p_account_id
       and statement_date = p_statement_date
       and user_id = p_user_id
     for update;

    v_obligation_id := v_existing.id;
    v_paid := v_existing.paid_minor;

    if v_existing.original_statement_balance_minor is null
       and (
         v_existing.status <> 'paid'
         or (
           v_existing.statement_balance_minor = 0
           and v_existing.paid_minor = 0
           and statement_non_cash_minor(v_obligation_id) = 0
         )
       ) then
      v_balance := p_statement_balance_minor;
      update credit_card_payment_obligations
         set statement_balance_minor = p_statement_balance_minor,
             period_start = p_period_start,
             period_end = p_period_end,
             due_date = p_due_date,
             updated_at = now()
       where id = v_obligation_id;
    else
      v_balance := coalesce(v_existing.statement_balance_minor, v_paid);
    end if;
  end if;

  v_remaining := statement_remaining_payable_minor(v_obligation_id);
  select paid_minor into v_paid
    from credit_card_payment_obligations
   where id = v_obligation_id;
  v_status := case
    when v_remaining = 0 then 'paid'
    when v_paid + statement_non_cash_minor(v_obligation_id) > 0 then 'partial'
    else 'unpaid'
  end;
  update credit_card_payment_obligations
     set status = v_status, updated_at = now()
   where id = v_obligation_id
     and status is distinct from v_status;

  v_drained := drain_advance_pool_to_obligation(p_user_id, p_account_id, v_obligation_id);
  if v_drained > 0 then
    select paid_minor, status into v_paid, v_status
      from credit_card_payment_obligations
     where id = v_obligation_id;
  end if;

  v_remaining := statement_remaining_payable_minor(v_obligation_id);
  v_status := case
    when v_remaining = 0 then 'paid'
    when v_paid + statement_non_cash_minor(v_obligation_id) > 0 then 'partial'
    else 'unpaid'
  end;
  update credit_card_payment_obligations
     set status = v_status, updated_at = now()
   where id = v_obligation_id
     and status is distinct from v_status;

  return json_build_object(
    'id', v_obligation_id,
    'account_id', p_account_id,
    'statement_date', p_statement_date,
    'period_start', p_period_start,
    'period_end', p_period_end,
    'statement_balance_minor', v_balance,
    'paid_minor', v_paid,
    'remaining_minor', v_remaining,
    'status', v_status,
    'due_date', p_due_date,
    'is_new', v_is_new
  );
end;
$$;

revoke all on function public.upsert_cc_obligation(uuid, uuid, date, date, date, bigint, date)
  from public, anon;
grant execute on function public.upsert_cc_obligation(uuid, uuid, date, date, date, bigint, date)
  to authenticated, service_role;
