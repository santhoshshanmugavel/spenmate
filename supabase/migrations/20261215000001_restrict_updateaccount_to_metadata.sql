-- Phase H Security Baseline:
-- Restrict the confirm_command_pre_refund 'updateAccount' branch to metadata-only columns.
-- Financial fields (balanceMinor, creditLimitMinor, creditUsedMinor, marketValueMinor) are
-- now rejected at confirmation time; callers must use the dedicated SECURITY DEFINER RPCs
-- created in migration 20261215000002.
--
-- Uses the same runtime string-surgery pattern as 20261213003000 so the patch composes
-- correctly with other migrations that modify confirm_command_pre_refund.
--
-- Rollback: restore prior confirm_command_pre_refund from supabase/migrations/20261213003000.

DO $migration$
DECLARE
  original      text;
  update_start  integer;
  archive_start integer;
  new_branch    text;
BEGIN
  original := pg_get_functiondef(
    'public.confirm_command_pre_refund(uuid,uuid,public.audit_actor)'::regprocedure
  );

  update_start  := strpos(original, 'when ''updateAccount'' then');
  archive_start := strpos(original, 'when ''archiveAccount'' then');

  IF update_start = 0 OR archive_start = 0 OR archive_start <= update_start THEN
    RAISE EXCEPTION 'confirm_command_pre_refund_updateAccount_branch_not_found — cannot apply migration safely';
  END IF;

  -- Guard: verify source has the financial-field columns we expect to remove.
  -- Fail if the branch was already patched (idempotency / double-apply protection).
  IF strpos(original, 'balance_minor      = coalesce((v_payload->>''balanceMinor'')') = 0 THEN
    RAISE EXCEPTION 'confirm_command_pre_refund_already_modified — updateAccount branch does not match expected source';
  END IF;

  -- Build the replacement branch: metadata-only, financial fields explicitly rejected.
  new_branch := $newbranch$when 'updateAccount' then
      -- financial fields are blocked in this confirmation path (security baseline H).
      -- callers must use the dedicated SECURITY DEFINER RPCs instead:
      --   correct_account_balance, update_credit_used,
      --   update_standalone_credit_limit, update_investment_market_value
      if v_payload ?| array['balanceMinor','creditLimitMinor','creditUsedMinor','marketValueMinor'] then
        raise exception 'unsupported_field_in_updateAccount';
      end if;
      update accounts set
        name                  = coalesce(v_payload->>'name',                          name),
        statement_close_day   = coalesce((v_payload->>'statementCloseDay')::smallint, statement_close_day),
        payment_due_day       = coalesce((v_payload->>'paymentDueDay')::smallint,     payment_due_day),
        due_date_relationship = coalesce(v_payload->>'dueDateRelationship',           due_date_relationship),
        updated_at            = now()
      where id = (v_payload->>'accountId')::uuid and user_id = p_user_id
      returning * into v_account;
      if not found then raise exception 'record_not_found'; end if;
      v_result := to_jsonb(v_account);

    $newbranch$;

  -- Splice: everything before updateAccount branch + new branch + from archiveAccount onwards
  EXECUTE left(original, update_start - 1) || new_branch || substring(original FROM archive_start);
END $migration$;
