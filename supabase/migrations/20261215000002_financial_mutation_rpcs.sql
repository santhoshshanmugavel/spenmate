-- Phase H Security Baseline:
-- Dedicated SECURITY DEFINER RPCs for account financial-field mutations.
-- Each RPC is the ONLY authorized path for the corresponding column change.
-- Direct table UPDATE on these columns will be blocked by column grants in migration 20261215000003.
--
-- RPCs created:
--   correct_account_balance        — bank/cash/epfo accounts
--   update_credit_used             — credit_card accounts
--   update_standalone_credit_limit — standalone (non-grouped) credit_card accounts
--   update_investment_market_value — investment accounts
--
-- Rollback: DROP FUNCTION for each; remove the corresponding EXECUTE grants from 20261215000003.

-- ---------------------------------------------------------------------------
-- 1. correct_account_balance
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.correct_account_balance(
  p_user_id      uuid,
  p_account_id   uuid,
  p_balance_minor bigint,
  p_actor        audit_actor DEFAULT 'web'::audit_actor
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_account accounts;
  v_before  bigint;
BEGIN
  IF auth.uid() IS DISTINCT FROM p_user_id
     AND current_setting('role', true) IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'not_authorized';
  END IF;

  SELECT * INTO v_account FROM accounts
    WHERE id = p_account_id AND user_id = p_user_id
    FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'account_not_found';
  END IF;
  IF v_account.type NOT IN ('bank', 'cash', 'epfo') THEN
    RAISE EXCEPTION 'account_type_not_eligible — balance correction is only valid for bank, cash, and epfo accounts';
  END IF;

  v_before := v_account.balance_minor;

  UPDATE accounts
     SET balance_minor = p_balance_minor,
         updated_at    = now()
   WHERE id = p_account_id AND user_id = p_user_id
  RETURNING * INTO v_account;

  INSERT INTO audit_log (user_id, actor, action, entity_type, entity_id, before, after)
  VALUES (
    p_user_id,
    p_actor,
    'correct_account_balance',
    'account',
    p_account_id,
    jsonb_build_object('balance_minor', v_before),
    jsonb_build_object('balance_minor', p_balance_minor)
  );

  RETURN to_jsonb(v_account);
END;
$$;

REVOKE ALL ON FUNCTION public.correct_account_balance(uuid, uuid, bigint, audit_actor) FROM PUBLIC;

-- ---------------------------------------------------------------------------
-- 2. update_credit_used
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.update_credit_used(
  p_user_id           uuid,
  p_account_id        uuid,
  p_credit_used_minor bigint,
  p_actor             audit_actor DEFAULT 'web'::audit_actor
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_account accounts;
  v_before  bigint;
BEGIN
  IF auth.uid() IS DISTINCT FROM p_user_id
     AND current_setting('role', true) IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'not_authorized';
  END IF;

  SELECT * INTO v_account FROM accounts
    WHERE id = p_account_id AND user_id = p_user_id
    FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'account_not_found';
  END IF;
  IF v_account.type <> 'credit_card' THEN
    RAISE EXCEPTION 'account_type_not_eligible — credit_used correction is only valid for credit_card accounts';
  END IF;
  IF p_credit_used_minor < 0 THEN
    RAISE EXCEPTION 'invalid_amount — credit_used_minor cannot be negative';
  END IF;

  v_before := v_account.credit_used_minor;

  UPDATE accounts
     SET credit_used_minor = p_credit_used_minor,
         updated_at        = now()
   WHERE id = p_account_id AND user_id = p_user_id
  RETURNING * INTO v_account;

  INSERT INTO audit_log (user_id, actor, action, entity_type, entity_id, before, after)
  VALUES (
    p_user_id,
    p_actor,
    'update_credit_used',
    'account',
    p_account_id,
    jsonb_build_object('credit_used_minor', v_before),
    jsonb_build_object('credit_used_minor', p_credit_used_minor)
  );

  RETURN to_jsonb(v_account);
END;
$$;

REVOKE ALL ON FUNCTION public.update_credit_used(uuid, uuid, bigint, audit_actor) FROM PUBLIC;

-- ---------------------------------------------------------------------------
-- 3. update_standalone_credit_limit
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.update_standalone_credit_limit(
  p_user_id            uuid,
  p_account_id         uuid,
  p_credit_limit_minor bigint,
  p_actor              audit_actor DEFAULT 'web'::audit_actor
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_account accounts;
  v_before  bigint;
BEGIN
  IF auth.uid() IS DISTINCT FROM p_user_id
     AND current_setting('role', true) IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'not_authorized';
  END IF;

  SELECT * INTO v_account FROM accounts
    WHERE id = p_account_id AND user_id = p_user_id
    FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'account_not_found';
  END IF;
  IF v_account.type <> 'credit_card' THEN
    RAISE EXCEPTION 'account_type_not_eligible — credit_limit update is only valid for credit_card accounts';
  END IF;
  IF p_credit_limit_minor < 0 THEN
    RAISE EXCEPTION 'invalid_amount — credit_limit_minor cannot be negative';
  END IF;
  -- Refuse if the card is in a shared credit relationship: the limit belongs to the group.
  IF EXISTS (
    SELECT 1 FROM cc_credit_relationship_members
     WHERE account_id = p_account_id
  ) THEN
    RAISE EXCEPTION 'account_in_shared_group — credit_limit is managed at the relationship level for grouped cards';
  END IF;

  v_before := v_account.credit_limit_minor;

  UPDATE accounts
     SET credit_limit_minor = p_credit_limit_minor,
         updated_at         = now()
   WHERE id = p_account_id AND user_id = p_user_id
  RETURNING * INTO v_account;

  INSERT INTO audit_log (user_id, actor, action, entity_type, entity_id, before, after)
  VALUES (
    p_user_id,
    p_actor,
    'update_standalone_credit_limit',
    'account',
    p_account_id,
    jsonb_build_object('credit_limit_minor', v_before),
    jsonb_build_object('credit_limit_minor', p_credit_limit_minor)
  );

  RETURN to_jsonb(v_account);
END;
$$;

REVOKE ALL ON FUNCTION public.update_standalone_credit_limit(uuid, uuid, bigint, audit_actor) FROM PUBLIC;

-- ---------------------------------------------------------------------------
-- 4. update_investment_market_value
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.update_investment_market_value(
  p_user_id           uuid,
  p_account_id        uuid,
  p_market_value_minor bigint,
  p_actor             audit_actor DEFAULT 'web'::audit_actor
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_account accounts;
  v_before  bigint;
BEGIN
  IF auth.uid() IS DISTINCT FROM p_user_id
     AND current_setting('role', true) IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'not_authorized';
  END IF;

  SELECT * INTO v_account FROM accounts
    WHERE id = p_account_id AND user_id = p_user_id
    FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'account_not_found';
  END IF;
  IF v_account.type <> 'investment' THEN
    RAISE EXCEPTION 'account_type_not_eligible — market_value update is only valid for investment accounts';
  END IF;
  IF p_market_value_minor < 0 THEN
    RAISE EXCEPTION 'invalid_amount — market_value_minor cannot be negative';
  END IF;

  v_before := v_account.market_value_minor;

  UPDATE accounts
     SET market_value_minor = p_market_value_minor,
         updated_at         = now()
   WHERE id = p_account_id AND user_id = p_user_id
  RETURNING * INTO v_account;

  INSERT INTO audit_log (user_id, actor, action, entity_type, entity_id, before, after)
  VALUES (
    p_user_id,
    p_actor,
    'update_investment_market_value',
    'account',
    p_account_id,
    jsonb_build_object('market_value_minor', v_before),
    jsonb_build_object('market_value_minor', p_market_value_minor)
  );

  RETURN to_jsonb(v_account);
END;
$$;

REVOKE ALL ON FUNCTION public.update_investment_market_value(uuid, uuid, bigint, audit_actor) FROM PUBLIC;
