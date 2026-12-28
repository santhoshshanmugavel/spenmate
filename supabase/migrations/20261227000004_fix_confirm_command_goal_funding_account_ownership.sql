-- Fix a cross-user ownership gap in confirm_command_pre_refund's createGoal
-- and updateGoal branches: funding_account_id is inserted/updated straight
-- from v_payload->>'fundingAccountId' with no check that p_user_id actually
-- owns that account. goals.funding_account_id_fkey only enforces that the
-- account exists, not who owns it -- a user can submit a createGoal or
-- updateGoal proposal (MCP or Spensa) pointing funding_account_id at another
-- user's account uuid, and it confirms successfully, because
-- confirm_command_pre_refund is SECURITY DEFINER and bypasses goals' and
-- accounts' own RLS policies.
--
-- Verified live in a rolled-back transaction against the local Docker stack
-- (supabase_db_spencare, 127.0.0.1:54322) before writing this migration, on
-- top of the createGoal/updateGoal column fix already applied by
-- 20261227000003_fix_confirm_command_pre_refund_stale_columns.sql (confirmed
-- byte-for-byte via pg_get_functiondef -- that migration's createGoal/
-- updateGoal new_block text is exactly what is live today).
--
-- Reference pattern: the existing direct TS path
-- (packages/domain/application/src/commands/goals.ts:62,121) already guards
-- this correctly via getAccountRow(ctx.supabase, ctx.userId,
-- fundingAccountId) before writing. In SQL, create_transaction's live body
-- (confirmed via pg_get_functiondef('public.create_transaction(...)')) uses
-- the same ownership idiom for p_account_id:
--   select * into v_account from accounts
--     where id = p_account_id and user_id = p_user_id and ...
--   if not found then raise exception 'account_not_eligible'; end if;
-- This migration adds the ownership half of that same check (existence +
-- ownership + not-soft-deleted) to funding_account_id in both branches,
-- raising 'account_not_eligible' on failure -- the same error code
-- create_transaction already uses for an unowned/ineligible account id, and
-- one already mapped to a goal-specific friendly message by
-- packages/domain/application/src/commands/goals.ts's mapGoalError
-- ("That account can't be used for this goal.") and by
-- packages/domain/application/src/commands/confirmation.ts's
-- CONFIRM_ERROR_MESSAGES, so no application-layer change is needed to
-- surface this correctly. This migration does NOT add the account-type
-- (goalFunding capability) check the TS path also performs -- that is a
-- separate, pre-existing gap (confirm_command_pre_refund has never
-- restricted funding_account_id by account type), not the cross-user
-- ownership gap AppSec verified live; kept out of this follow-up's minimal
-- diff.
--
-- createGoal: fundingAccountId is always required by
-- proposeCreateGoalSchema, so the check is unconditional, before the insert.
-- updateGoal: fundingAccountId is optional/coalesced, so the check only runs
-- when the payload actually supplies it, before the update.
--
-- OUT OF SCOPE, deliberately NOT touched by this migration:
--   * create_bill's pre-existing, separately-scoped categoryId/
--     merchantIdentityId ownership gap -- confirmed pre-existing and
--     reachable since before this engagement via the direct web
--     bill-creation path; recorded as a separate finding, not fixed here.
--   * The other three branches 20261227000003 already fixed
--     (revokeMcpSession, createBill, updateBill) and the two confirmed-dead
--     Gmail branches (acceptGmailCandidate, rejectGmailCandidate) -- all
--     five left byte-for-byte unchanged by this migration.
--
-- This migration uses the same runtime pg_get_functiondef/strpos/replace
-- splice pattern as 20261213003000, 20261215000001, 20261215000007,
-- 20261227000002, and 20261227000003 (all of which already patch
-- confirm_command_pre_refund this way), rather than a hand-retyped
-- ~700-line CREATE OR REPLACE FUNCTION body: it operates on the function's
-- actual live definition and fails loudly (RAISE EXCEPTION) if that live
-- definition does not match what this migration expects, instead of
-- silently applying an incorrect patch or silently no-op'ing on re-run.
--
-- Applied and tested against the local Docker stack only
-- (supabase_db_spencare, 127.0.0.1:54322) -- NOT applied to production. See
-- supabase/tests/confirm_command_pre_refund_stale_columns.sql for the pgTAP
-- coverage (cross-user createGoal/updateGoal rejection cases H1-H4 added by
-- this follow-up) and this session's report for the actual pass/fail
-- results.
--
-- Rollback:
--   -- restore confirm_command_pre_refund's prior body from
--   -- 20261227000003_fix_confirm_command_pre_refund_stale_columns.sql
--   -- (Postgres does not version function bodies; the pre-image is that
--   -- migration's own splice result, not something this migration can
--   -- restore mechanically).

-- 1. createGoal: reject a fundingAccountId that is not an existing,
--    non-soft-deleted account owned by p_user_id, before the insert.
do $migration$
declare
  original  text;
  old_block text := $old$    when 'createGoal' then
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
$old$;
  new_block text := $new$    when 'createGoal' then
      perform 1 from accounts
        where id = (v_payload->>'fundingAccountId')::uuid
          and user_id = p_user_id
          and deleted_at is null;
      if not found then
        raise exception 'account_not_eligible';
      end if;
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
    raise exception 'confirm_command_pre_refund_already_modified -- createGoal funding_account_id ownership check already present';
  end if;
  if strpos(original, old_block) = 0 then
    raise exception 'confirm_command_pre_refund_creategoal_ownership_marker_not_found -- cannot apply migration safely';
  end if;

  execute replace(original, old_block, new_block);
end
$migration$;

-- 2. updateGoal: same check, but conditional -- only when the payload
--    actually supplies a fundingAccountId to change.
do $migration$
declare
  original  text;
  old_block text := $old$    when 'updateGoal' then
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
$old$;
  new_block text := $new$    when 'updateGoal' then
      if v_payload->>'fundingAccountId' is not null then
        perform 1 from accounts
          where id = (v_payload->>'fundingAccountId')::uuid
            and user_id = p_user_id
            and deleted_at is null;
        if not found then
          raise exception 'account_not_eligible';
        end if;
      end if;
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
    raise exception 'confirm_command_pre_refund_already_modified -- updateGoal funding_account_id ownership check already present';
  end if;
  if strpos(original, old_block) = 0 then
    raise exception 'confirm_command_pre_refund_updategoal_ownership_marker_not_found -- cannot apply migration safely';
  end if;

  execute replace(original, old_block, new_block);
end
$migration$;
