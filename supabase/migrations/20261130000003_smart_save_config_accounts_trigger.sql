-- B: Validation trigger for smart_save_config_accounts.
--
-- Non-SECURITY DEFINER: fires for ALL role contexts (anon, authenticated,
-- service_role) because triggers execute as the calling role unless SECURITY
-- DEFINER is specified. RLS is bypassed by service_role, but this trigger is
-- NOT, so invariants hold even when service_role writes this table.
--
-- Invariants enforced on INSERT:
--   1. The account must have type = 'bank' (Phase 1: bank-only; cash/CC never eligible).
--   2. The account must be owned by the same user as the config.
--   3. The account must not be archived (is_archived = false or null).
--   4. The account must not be soft-deleted (deleted_at IS NULL).
--
-- These checks duplicate application-layer guards as a defence-in-depth layer.
-- The trigger makes them impossible to bypass via direct DB writes.

CREATE OR REPLACE FUNCTION public.validate_smart_save_config_account()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_account_type    text;
  v_account_user_id uuid;
  v_config_user_id  uuid;
  v_is_archived     boolean;
  v_deleted_at      timestamptz;
BEGIN
  SELECT a.type, a.user_id, a.is_archived, a.deleted_at
    INTO v_account_type, v_account_user_id, v_is_archived, v_deleted_at
    FROM public.accounts a
   WHERE a.id = NEW.account_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'smart_save_account_not_found: account % does not exist', NEW.account_id;
  END IF;

  -- Phase 1: bank accounts only.
  IF v_account_type <> 'bank' THEN
    RAISE EXCEPTION 'smart_save_account_ineligible_type: account % has type %, only bank accounts are eligible for Smart Save',
      NEW.account_id, v_account_type;
  END IF;

  -- Ownership: config and account must belong to the same user.
  SELECT sc.user_id INTO v_config_user_id
    FROM public.smart_save_configs sc
   WHERE sc.id = NEW.config_id;

  IF v_config_user_id IS DISTINCT FROM v_account_user_id THEN
    RAISE EXCEPTION 'smart_save_account_ownership_mismatch: config and account must belong to the same user';
  END IF;

  -- Account must be active.
  IF v_is_archived IS TRUE THEN
    RAISE EXCEPTION 'smart_save_account_archived: account % is archived', NEW.account_id;
  END IF;

  IF v_deleted_at IS NOT NULL THEN
    RAISE EXCEPTION 'smart_save_account_deleted: account % has been deleted', NEW.account_id;
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER smart_save_config_account_validate
  BEFORE INSERT ON public.smart_save_config_accounts
  FOR EACH ROW EXECUTE FUNCTION public.validate_smart_save_config_account();

COMMENT ON FUNCTION public.validate_smart_save_config_account() IS
  'Non-SECURITY DEFINER trigger enforcing bank-only, same-user, non-archived, non-deleted '
  'invariants on smart_save_config_accounts. Fires for all roles including service_role.';
