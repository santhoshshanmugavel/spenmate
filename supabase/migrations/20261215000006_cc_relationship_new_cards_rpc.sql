-- Phase C: atomic creation of a shared facility together with brand-new
-- physical card accounts (each with its own billing configuration).
--
-- Precise gap addressed:
--   * create_cc_relationship_with_cards() only groups EXISTING accounts that
--     already have an active individual limit.
--   * capture_shared_card_limit() raised when a joining account had no limit,
--     which is exactly the case for a freshly created member card.
--
-- This migration:
--   1. Lets the capture trigger tolerate a null prior limit (nothing to
--      preserve) while keeping the ownership/currency/type checks. The
--      conversion RPCs still reject null-limit cards themselves.
--   2. Adds create_cc_relationship_with_new_cards() which inserts the
--      relationship, the physical accounts and the memberships in one
--      transaction.
--
-- Rollback: restore capture_shared_card_limit from 20261214010000;
--           drop function public.create_cc_relationship_with_new_cards(uuid,text,bigint,text,jsonb);

create or replace function public.capture_shared_card_limit()
returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_account public.accounts%rowtype;
begin
  select * into v_account
    from public.accounts
   where id = new.account_id and user_id = new.user_id and type = 'credit_card'
   for update;
  if not found then
    raise exception 'account_not_credit_card_or_not_owned';
  end if;
  if not exists (
    select 1 from public.cc_credit_relationships r
     where r.id = new.relationship_id and r.user_id = new.user_id
       and upper(r.currency) = upper(coalesce(v_account.currency, ''))
  ) then
    raise exception 'cc_relationship_currency_mismatch';
  end if;
  -- A brand-new member card has no prior standalone limit: nothing to
  -- preserve or clear. Existing cards must have a limit (enforced by the
  -- conversion RPCs), in which case it is archived and deactivated here.
  if coalesce(v_account.credit_limit_minor, 0) > 0 then
    update public.accounts set credit_limit_minor = null, updated_at = now()
     where id = new.account_id and user_id = new.user_id;
    insert into public.cc_relationship_limit_history (
      relationship_id, relationship_name, account_id, user_id, prior_credit_limit_minor, currency,
      event_type, provenance, issuer_confirmed
    ) select
      r.id, r.name, new.account_id, new.user_id, v_account.credit_limit_minor,
      v_account.currency, 'joined_shared_relationship',
      'existing_account_configuration', false
    from public.cc_credit_relationships r where r.id = new.relationship_id
    on conflict do nothing;
  end if;
  return new;
end
$$;

create or replace function public.create_cc_relationship_with_new_cards(
  p_user_id                  uuid,
  p_name                     text,
  p_credit_limit_minor       bigint,
  p_currency                 text,
  p_cards                    jsonb,
  p_payment_source_account_id uuid default null
)
returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_rel   public.cc_credit_relationships;
  v_card  jsonb;
  v_acc   uuid;
  v_count int;
  v_name  text;
  v_out   bigint;
  v_close smallint;
  v_due   smallint;
  v_reln  text;
  v_source public.accounts;
begin
  if auth.uid() is distinct from p_user_id
     and current_setting('role', true) is distinct from 'service_role' then
    raise exception 'not_authorized';
  end if;
  if p_name is null or length(trim(p_name)) = 0 or length(trim(p_name)) > 100 then
    raise exception 'invalid_relationship_name';
  end if;
  if p_credit_limit_minor is null or p_credit_limit_minor <= 0 then
    raise exception 'invalid_shared_limit';
  end if;
  if p_currency is null or length(trim(p_currency)) <> 3 then
    raise exception 'invalid_currency';
  end if;
  if p_cards is null or jsonb_typeof(p_cards) <> 'array' then
    raise exception 'invalid_cards_payload';
  end if;
  v_count := jsonb_array_length(p_cards);
  if v_count < 2 then
    raise exception 'shared_relationship_requires_two_cards';
  end if;

  -- Validate the optional default payment source BEFORE creating anything so a
  -- failure rolls back the whole creation (nothing is inserted yet).
  if p_payment_source_account_id is not null then
    select * into v_source from public.accounts
     where id = p_payment_source_account_id and user_id = p_user_id;
    if not found then
      raise exception 'payment_source_not_found_or_not_owned';
    end if;
    if v_source.type not in ('bank', 'cash') then
      raise exception 'payment_source_type_not_eligible';
    end if;
    if upper(v_source.currency) <> upper(trim(p_currency)) then
      raise exception 'cc_relationship_currency_mismatch';
    end if;
  end if;

  insert into public.cc_credit_relationships(user_id, name, credit_limit_minor, currency, payment_source_account_id)
  values (p_user_id, trim(p_name), p_credit_limit_minor, upper(trim(p_currency)), p_payment_source_account_id)
  returning * into v_rel;

  for v_card in select value from jsonb_array_elements(p_cards) loop
    v_name := trim(coalesce(v_card->>'name', ''));
    if v_name = '' or length(v_name) > 80 then
      raise exception 'invalid_card_name';
    end if;
    v_out := coalesce((v_card->>'outstandingMinor')::bigint, 0);
    if v_out < 0 then
      raise exception 'invalid_outstanding';
    end if;
    v_close := nullif(v_card->>'statementCloseDay', '')::smallint;
    v_due   := nullif(v_card->>'paymentDueDay', '')::smallint;
    v_reln  := coalesce(nullif(v_card->>'dueDateRelationship', ''), 'following_month');
    if v_close is not null and (v_close < 1 or v_close > 31) then
      raise exception 'invalid_statement_day';
    end if;
    if v_due is not null and (v_due < 1 or v_due > 31) then
      raise exception 'invalid_due_day';
    end if;
    if v_reln not in ('same_month', 'following_month') then
      raise exception 'invalid_due_relationship';
    end if;
    if v_close is null and v_due is null then
      v_reln := null;
    end if;

    insert into public.accounts (
      user_id, type, name, currency, balance_minor,
      credit_limit_minor, credit_used_minor,
      statement_close_day, payment_due_day, due_date_relationship
    ) values (
      p_user_id, 'credit_card', v_name, upper(trim(p_currency)), 0,
      null, v_out,
      v_close, v_due, v_reln
    ) returning id into v_acc;

    insert into public.cc_credit_relationship_members(relationship_id, account_id, user_id)
    values (v_rel.id, v_acc, p_user_id);
  end loop;

  insert into public.audit_log (user_id, actor, action, entity_type, entity_id, after)
  values (p_user_id, 'web', 'create_cc_relationship_with_new_cards', 'cc_credit_relationship', v_rel.id,
          jsonb_build_object('credit_limit_minor', p_credit_limit_minor, 'card_count', v_count,
                             'payment_source_account_id', p_payment_source_account_id));

  return to_jsonb(v_rel);
end
$$;

revoke all on function public.create_cc_relationship_with_new_cards(uuid, text, bigint, text, jsonb, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.create_cc_relationship_with_new_cards(uuid, text, bigint, text, jsonb, uuid)
  to authenticated, service_role;
