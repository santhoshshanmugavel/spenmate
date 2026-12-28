-- Fix five stale-column/stale-table branches in confirm_command_pre_refund:
-- createGoal, updateGoal, createBill, updateBill, revokeMcpSession.
--
-- ROOT CAUSE: 20261128000003_fix_budget_confirm_command.sql rewrote
-- confirm_command's full case dispatch (later renamed confirm_command_pre_refund
-- by 20261209132013_add_refund_confirm_command_branch.sql) and introduced
-- five branches that reference columns/tables which do not exist on the real
-- schema:
--
--   * createGoal / updateGoal: insert/update goals.target_minor,
--     goals.currency, goals.icon_emoji, goals.notes -- none of which exist.
--     The real goals columns (confirmed live via \d goals) are
--     target_amount_minor (not null), funding_account_id (not null, FK to
--     accounts), saved_amount_minor, status, term, initial_saved_amount_minor.
--     This exact mismatch was already independently flagged -- and
--     deliberately left unfixed, as out of scope for that migration -- in
--     supabase/tests/mcp_confirmation_source_authorization.sql's fixtures
--     comment. updateGoal additionally never handled funding_account_id at
--     all, even though both proposeUpdateGoalSchema
--     (packages/validation/src/goals.ts) and the MCP updateGoal tool
--     (apps/mcp-server/src/tools/writeTools.ts, registered with
--     proposeUpdateGoalSchema.shape) already accept it -- a second, separate
--     bug beyond the column names.
--
--   * createBill / updateBill: insert/update bill_predictions.merchant,
--     .currency, .is_estimate, .notes, none of which exist on that table
--     (confirmed live via \d bill_predictions) -- bill_predictions only
--     tracks a single dated prediction (bill_definition_id not null,
--     expected_date not null, expected_amount_minor, status). The real
--     recurring-bill template table is bill_definitions, created through the
--     existing create_bill(...) SECURITY DEFINER RPC. This fix calls that
--     RPC instead of reimplementing bill creation a second time, and fixes
--     updateBill to target bill_definitions directly, matching
--     updateBillDefinition's column set (packages/domain/infra/src/billsRepo.ts).
--
--   * revokeMcpSession: sets mcp_sessions.updated_at, a column that does not
--     exist on mcp_sessions (confirmed live via \d mcp_sessions -- only id,
--     user_id, client_name, token_hash, scopes, created_at, expires_at,
--     revoked_at, last_used_at). Every revokeMcpSession confirmation has been
--     failing with "column mcp_sessions.updated_at does not exist" since
--     20261128000003. Fix: drop updated_at from the SET clause; the rest of
--     the branch (revoked_at = now() where id = ... and user_id = ... and
--     revoked_at is null) was already correct.
--
-- Verified independently against the live local stack (supabase_db_spencare,
-- 127.0.0.1:54322, all migrations through 20261227000002 applied) via
-- pg_get_functiondef('public.confirm_command_pre_refund(uuid,uuid,public.audit_actor)'::regprocedure)
-- before writing this migration -- not taken on narrative alone.
--
-- create_bill's real, live signature (confirmed via pg_get_functiondef;
-- differs from this task's own prompt, which omitted p_actor):
--   create_bill(p_user_id uuid, p_merchant_pattern text,
--     p_recurrence_interval recurrence_interval,
--     p_expected_amount_minor bigint DEFAULT NULL,
--     p_category_id uuid DEFAULT NULL, p_initial_expected_date date DEFAULT NULL,
--     p_actor audit_actor DEFAULT 'web', p_merchant_identity_id uuid DEFAULT NULL)
--   RETURNS bill_definitions
-- When p_initial_expected_date is NULL (the MCP tool's initialExpectedDate
-- companion field not landed, or simply absent from the payload),
-- create_bill creates the bill_definitions row without an initial
-- bill_predictions row -- degraded, not wrong; this migration does not
-- change that behavior, only calls the existing function.
--
-- OUT OF SCOPE, deliberately NOT touched by this migration (per the bounded
-- task it was written under):
--
--   * 'acceptGmailCandidate' and 'rejectGmailCandidate' -- independently
--     reconfirmed unreachable before leaving them untouched: no code
--     anywhere in apps/ or packages/ (excluding generated .d.ts/dist output)
--     ever creates a pending_confirmations row with either command_type as a
--     string literal (grepped for both quoted forms across the real working
--     tree). The only real Gmail accept/reject path is
--     apps/web/app/cash-flow/review/actions.ts's
--     acceptGmailCandidateAction/rejectGmailCandidateAction, which call the
--     identically-named domain functions directly (AGENTS.md section 12's
--     accept_gmail_candidate_atomic path), never through confirm_command.
--     Both command types exist only in the CONFIRMATION_COMMAND_TYPES enum
--     and in this function's own dead case arms.
--
--   * A related but distinct finding, also not fixed here: updateGoal's MCP
--     tool (proposeUpdateGoalSchema.shape, used directly as
--     apps/mcp-server/src/tools/writeTools.ts's proposeUpdateGoal
--     inputSchema) and createGoal's MCP tool (proposeCreateGoalSchema.shape)
--     technically also expose `term` (both tools) and
--     `initialSavedAmountMinor` (createGoal only) to MCP callers, beyond the
--     {name, targetAmountMinor, targetDate, fundingAccountId} shape this fix
--     handles, because both MCP tool registrations pass the full validation
--     schema's `.shape` as their inputSchema rather than a restricted subset.
--     The Spensa-side tool (packages/ai/src/tools/writeTools.ts) exposes
--     neither extra field for either command, so today's only live gap, if
--     an MCP client ever actually supplies those fields, is MCP-sourced.
--     Flagged for separate follow-up, not fixed by this migration.
--
-- This migration uses the same runtime pg_get_functiondef/replace() splice
-- pattern as 20261213003000, 20261215000001, 20261215000007, and
-- 20261227000002 (all of which already patch confirm_command_pre_refund this
-- way), rather than a hand-retyped ~700-line CREATE OR REPLACE FUNCTION
-- body: it operates on the function's actual live definition and fails
-- loudly (RAISE EXCEPTION) if that live definition does not match what this
-- migration expects, instead of silently applying an incorrect patch.
--
-- Applied and tested against the local Docker stack only
-- (supabase_db_spencare, 127.0.0.1:54322) -- NOT applied to production. See
-- supabase/tests/confirm_command_pre_refund_stale_columns.sql for the pgTAP
-- coverage and this session's report for the actual pass/fail results.
--
-- Rollback:
--   -- restore confirm_command_pre_refund's prior body from
--   -- 20261227000002_mcp_confirmation_source_authorization.sql (Postgres
--   -- does not version function bodies; the pre-image is that migration's
--   -- own splice result, not something this migration can restore
--   -- mechanically).

-- 1. declare block: add v_bill_def, needed by the createBill/updateBill fix
--    below (createBill/updateBill now call/mirror create_bill(), which
--    returns/operates on a bill_definitions row, not a transactions row).
do $migration$
declare
  original  text;
  old_block text := $old$  v_loan loans;
  v_result jsonb;
$old$;
  new_block text := $new$  v_loan loans;
  v_bill_def bill_definitions;
  v_result jsonb;
$new$;
begin
  original := pg_get_functiondef('public.confirm_command_pre_refund(uuid,uuid,public.audit_actor)'::regprocedure);

  if strpos(original, new_block) > 0 then
    raise exception 'confirm_command_pre_refund_already_modified -- v_bill_def already declared';
  end if;
  if strpos(original, old_block) = 0 then
    raise exception 'confirm_command_pre_refund_declare_marker_not_found -- cannot apply migration safely';
  end if;

  execute replace(original, old_block, new_block);
end
$migration$;

-- 2. createGoal: fix stale columns (target_minor/currency/icon_emoji/notes
--    do not exist on goals); use the real columns, matching exactly what
--    the real payload provides (verified in packages/ai/src/tools/writeTools.ts
--    and apps/mcp-server/src/tools/writeTools.ts's proposeCreateGoal tool
--    definitions: {name, targetAmountMinor, targetDate, fundingAccountId}).
--    status/term/saved_amount_minor/initial_saved_amount_minor are left to
--    their table defaults.
do $migration$
declare
  original  text;
  old_block text := $old$    when 'createGoal' then
      insert into goals (user_id, name, target_minor, currency, target_date, icon_emoji, notes)
        values (
          p_user_id,
          v_payload->>'name',
          (v_payload->>'targetMinor')::bigint,
          coalesce(v_payload->>'currency', 'INR'),
          (v_payload->>'targetDate')::date,
          v_payload->>'iconEmoji',
          v_payload->>'notes'
        )
        returning * into v_goal;
      v_result := to_jsonb(v_goal);
$old$;
  new_block text := $new$    when 'createGoal' then
      insert into goals (user_id, name, target_amount_minor, target_date, funding_account_id)
        values (
          p_user_id,
          v_payload->>'name',
          (v_payload->>'targetAmountMinor')::bigint,
          (v_payload->>'targetDate')::date,
          (v_payload->>'fundingAccountId')::uuid
        )
        returning * into v_goal;
      v_result := to_jsonb(v_goal);
$new$;
begin
  original := pg_get_functiondef('public.confirm_command_pre_refund(uuid,uuid,public.audit_actor)'::regprocedure);

  if strpos(original, new_block) > 0 then
    raise exception 'confirm_command_pre_refund_already_modified -- createGoal already fixed';
  end if;
  if strpos(original, old_block) = 0 then
    raise exception 'confirm_command_pre_refund_creategoal_marker_not_found -- cannot apply migration safely';
  end if;

  execute replace(original, old_block, new_block);
end
$migration$;

-- 3. updateGoal: same column fix, plus handle fundingAccountId as a
--    coalesce-updatable field -- the real payload supports updating it
--    (proposeUpdateGoalSchema / the MCP updateGoal tool), but the prior
--    branch never referenced it at all. This is a second, separate bug
--    beyond the column names.
do $migration$
declare
  original  text;
  old_block text := $old$    when 'updateGoal' then
      update goals set
        name         = coalesce(v_payload->>'name',                    name),
        target_minor = coalesce((v_payload->>'targetMinor')::bigint,   target_minor),
        target_date  = coalesce((v_payload->>'targetDate')::date,      target_date),
        icon_emoji   = coalesce(v_payload->>'iconEmoji',               icon_emoji),
        notes        = coalesce(v_payload->>'notes',                   notes),
        updated_at   = now()
      where id = (v_payload->>'goalId')::uuid and user_id = p_user_id
      returning * into v_goal;
      if not found then raise exception 'record_not_found'; end if;
      v_result := to_jsonb(v_goal);
$old$;
  new_block text := $new$    when 'updateGoal' then
      update goals set
        name                = coalesce(v_payload->>'name',                        name),
        target_amount_minor = coalesce((v_payload->>'targetAmountMinor')::bigint, target_amount_minor),
        target_date         = coalesce((v_payload->>'targetDate')::date,          target_date),
        funding_account_id  = coalesce((v_payload->>'fundingAccountId')::uuid,    funding_account_id),
        updated_at          = now()
      where id = (v_payload->>'goalId')::uuid and user_id = p_user_id
      returning * into v_goal;
      if not found then raise exception 'record_not_found'; end if;
      v_result := to_jsonb(v_goal);
$new$;
begin
  original := pg_get_functiondef('public.confirm_command_pre_refund(uuid,uuid,public.audit_actor)'::regprocedure);

  if strpos(original, new_block) > 0 then
    raise exception 'confirm_command_pre_refund_already_modified -- updateGoal already fixed';
  end if;
  if strpos(original, old_block) = 0 then
    raise exception 'confirm_command_pre_refund_updategoal_marker_not_found -- cannot apply migration safely';
  end if;

  execute replace(original, old_block, new_block);
end
$migration$;

-- 4. revokeMcpSession: mcp_sessions has no updated_at column at all.
do $migration$
declare
  original  text;
  old_block text := $old$    when 'revokeMcpSession' then
      update mcp_sessions
        set revoked_at = now(), updated_at = now()
        where id = (v_payload->>'sessionId')::uuid and user_id = p_user_id and revoked_at is null;
      if not found then raise exception 'record_not_found'; end if;
      v_result := jsonb_build_object('revoked', true);
$old$;
  new_block text := $new$    when 'revokeMcpSession' then
      update mcp_sessions
        set revoked_at = now()
        where id = (v_payload->>'sessionId')::uuid and user_id = p_user_id and revoked_at is null;
      if not found then raise exception 'record_not_found'; end if;
      v_result := jsonb_build_object('revoked', true);
$new$;
begin
  original := pg_get_functiondef('public.confirm_command_pre_refund(uuid,uuid,public.audit_actor)'::regprocedure);

  if strpos(original, new_block) > 0 then
    raise exception 'confirm_command_pre_refund_already_modified -- revokeMcpSession already fixed';
  end if;
  if strpos(original, old_block) = 0 then
    raise exception 'confirm_command_pre_refund_revokemcpsession_marker_not_found -- cannot apply migration safely';
  end if;

  execute replace(original, old_block, new_block);
end
$migration$;

-- 5. createBill / updateBill: both currently target the wrong table
--    (bill_predictions, a single-prediction-row table with no
--    merchant/currency/is_estimate/notes columns and a not-null
--    bill_definition_id FK) instead of bill_definitions, the real
--    recurring-bill template table. createBill now calls the existing,
--    tested create_bill(...) RPC instead of reimplementing bill creation a
--    second time; updateBill now updates bill_definitions directly, matching
--    updateBillDefinition's exact column set
--    (packages/domain/infra/src/billsRepo.ts).
do $migration$
declare
  original  text;
  old_block text := $old$    when 'createBill' then
      insert into bill_predictions (user_id, merchant, amount_minor, currency, expected_date, is_estimate, category_id, notes)
        values (
          p_user_id,
          v_payload->>'merchant',
          (v_payload->>'amountMinor')::bigint,
          coalesce(v_payload->>'currency', 'INR'),
          (v_payload->>'expectedDate')::date,
          coalesce((v_payload->>'isEstimate')::boolean, false),
          (v_payload->>'categoryId')::uuid,
          v_payload->>'notes'
        );
      v_result := jsonb_build_object('created', true);

    when 'updateBill' then
      update bill_predictions set
        merchant      = coalesce(v_payload->>'merchant',                    merchant),
        amount_minor  = coalesce((v_payload->>'amountMinor')::bigint,       amount_minor),
        expected_date = coalesce((v_payload->>'expectedDate')::date,        expected_date),
        is_estimate   = coalesce((v_payload->>'isEstimate')::boolean,       is_estimate),
        category_id   = coalesce((v_payload->>'categoryId')::uuid,          category_id),
        notes         = coalesce(v_payload->>'notes',                       notes),
        updated_at    = now()
      where id = (v_payload->>'billId')::uuid and user_id = p_user_id
      returning * into v_txn;
      if not found then raise exception 'record_not_found'; end if;
      v_result := jsonb_build_object('updated', true);
$old$;
  new_block text := $new$    when 'createBill' then
      v_bill_def := create_bill(
        p_user_id               => p_user_id,
        p_merchant_pattern      => v_payload->>'merchantPattern',
        p_recurrence_interval   => (v_payload->>'recurrenceInterval')::recurrence_interval,
        p_expected_amount_minor => (v_payload->>'expectedAmountMinor')::bigint,
        p_category_id           => (v_payload->>'categoryId')::uuid,
        p_initial_expected_date => (v_payload->>'initialExpectedDate')::date,
        p_actor                 => p_actor,
        p_merchant_identity_id  => (v_payload->>'merchantIdentityId')::uuid
      );
      v_result := to_jsonb(v_bill_def);

    when 'updateBill' then
      update bill_definitions set
        merchant_pattern      = coalesce(v_payload->>'merchantPattern',                           merchant_pattern),
        merchant_identity_id  = coalesce((v_payload->>'merchantIdentityId')::uuid,                merchant_identity_id),
        expected_amount_minor = coalesce((v_payload->>'expectedAmountMinor')::bigint,             expected_amount_minor),
        recurrence_interval   = coalesce((v_payload->>'recurrenceInterval')::recurrence_interval, recurrence_interval),
        category_id           = coalesce((v_payload->>'categoryId')::uuid,                        category_id),
        updated_at            = now()
      where id = (v_payload->>'billId')::uuid and user_id = p_user_id and deleted_at is null
      returning * into v_bill_def;
      if not found then raise exception 'record_not_found'; end if;
      v_result := to_jsonb(v_bill_def);
$new$;
begin
  original := pg_get_functiondef('public.confirm_command_pre_refund(uuid,uuid,public.audit_actor)'::regprocedure);

  if strpos(original, new_block) > 0 then
    raise exception 'confirm_command_pre_refund_already_modified -- createBill/updateBill already fixed';
  end if;
  if strpos(original, old_block) = 0 then
    raise exception 'confirm_command_pre_refund_billbranches_marker_not_found -- cannot apply migration safely';
  end if;

  execute replace(original, old_block, new_block);
end
$migration$;
