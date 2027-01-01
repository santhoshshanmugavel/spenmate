-- Workstream C: MCP transaction provenance fix (Part 1 of 2).
--
-- Problem: MCP-confirmed transactions receive creation_source = 'manual' instead
-- of 'mcp' because create_transaction has no way to accept a provenance value.
--
-- Fix: Add p_creation_source text DEFAULT 'manual' (position 11, after p_actor).
-- All existing named-notation callers receive 'manual' via the default; no caller
-- changes are required by this migration alone.
--
-- Security:
--   create_transaction is SECURITY DEFINER (owner = postgres). The INSERT trigger
--   guard_creation_source_insert_on_transactions (VUL-019, 20261228000008) exempts
--   current_user = 'postgres', so non-manual creation_source values are allowed
--   when this function runs. The explicit validation guard below is an additional
--   application-level check that is not strictly required by the trigger but makes
--   the allowed set self-documenting and blocks future enum drift at the SQL level.
--
-- PostgreSQL overload note:
--   CREATE OR REPLACE FUNCTION with a different parameter list creates a NEW
--   overload alongside the existing 10-param function; it does NOT replace it.
--   The DROP below removes the 10-param overload to prevent call-site ambiguity.
--   Named-notation callers (the standard pattern here) always resolve to the
--   function with a matching parameter name set regardless of overload count,
--   but removing the ambiguity is safer and cleaner.
--
-- Rollback:
--   -- Recreate the 10-param version from the previous migration body.
--   -- Drop the 11-param version:
--   DROP FUNCTION IF EXISTS public.create_transaction(uuid,uuid,transaction_type,bigint,uuid,timestamptz,text,text,text,audit_actor,text);

CREATE OR REPLACE FUNCTION public.create_transaction(
  p_user_id         uuid,
  p_account_id      uuid,
  p_type            transaction_type,
  p_amount_minor    bigint,
  p_category_id     uuid,
  p_occurred_at     timestamp with time zone,
  p_item_name       text             DEFAULT NULL::text,
  p_merchant        text             DEFAULT NULL::text,
  p_description     text             DEFAULT NULL::text,
  p_actor           audit_actor      DEFAULT 'web'::audit_actor,
  p_creation_source text             DEFAULT 'manual'
)
RETURNS transactions
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
declare
  v_account accounts;
  v_txn     transactions;
begin
  if auth.uid() is not null and p_user_id <> auth.uid() then
    raise exception 'not_authorized';
  end if;

  if p_type not in ('income', 'expense') then
    raise exception 'unsupported_transaction_type';
  end if;

  if p_amount_minor <= 0 then
    raise exception 'invalid_amount';
  end if;

  if p_creation_source not in ('manual', 'gmail', 'import', 'mcp', 'spensa') then
    raise exception 'invalid_creation_source';
  end if;

  select * into v_account from accounts
    where id = p_account_id and user_id = p_user_id
      and type in ('bank', 'cash', 'credit_card') and is_archived = false
    for update;
  if not found then
    raise exception 'account_not_eligible';
  end if;

  if v_account.type = 'credit_card' and p_type <> 'expense' then
    raise exception 'account_not_eligible';
  end if;

  if p_category_id is not null then
    perform 1 from categories
      where id = p_category_id and (user_id is null or user_id = p_user_id);
    if not found then
      raise exception 'category_not_found';
    end if;
  else
    raise exception 'category_required';
  end if;

  insert into transactions (
    user_id, account_id, type, amount_minor, currency, category_id,
    item_name, merchant, description, occurred_at, creation_source
  ) values (
    p_user_id, p_account_id, p_type, p_amount_minor, v_account.currency,
    p_category_id, p_item_name, p_merchant, p_description, p_occurred_at,
    p_creation_source
  ) returning * into v_txn;

  if v_account.type = 'credit_card' then
    update accounts set
      credit_used_minor = coalesce(credit_used_minor, 0) + p_amount_minor,
      updated_at = now()
    where id = p_account_id;
  else
    update accounts set
      balance_minor = balance_minor + (
        case when p_type = 'income' then p_amount_minor else -p_amount_minor end
      ),
      updated_at = now()
    where id = p_account_id;
  end if;

  insert into audit_log (user_id, actor, action, entity_type, entity_id, before, after)
  values (
    p_user_id, p_actor, 'create_transaction', 'transaction', v_txn.id,
    null,
    jsonb_build_object(
      'type', p_type,
      'amount_minor', p_amount_minor,
      'account_id', p_account_id,
      'creation_source', p_creation_source
    )
  );

  return v_txn;
end;
$$;

-- Remove the 10-param overload to eliminate call-site ambiguity.
-- Named-notation callers will resolve to the 11-param version above and receive
-- p_creation_source = 'manual' via the default value.
DROP FUNCTION IF EXISTS public.create_transaction(
  uuid, uuid, transaction_type, bigint, uuid, timestamp with time zone,
  text, text, text, audit_actor
);
