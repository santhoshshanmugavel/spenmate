-- Fix: planned_commitments.category_id and planned_commitments.merchant_identity_id
-- can be pointed at another user's PRIVATE category/merchant, bypassing the
-- two-tier shared-or-owned ownership model that categories and merchants
-- both enforce via RLS (`user_id IS NULL` = shared/system, `user_id = owner`
-- = private; see "select own or system categories" / "read shared and own
-- merchants" policies). RLS on planned_commitments itself ("Users own their
-- planned commitments", a single `ALL` policy) only checks
-- planned_commitments.user_id = auth.uid() -- the row being written, never
-- the FK-referenced categories/merchants row -- so RLS gives zero
-- protection against this, same reasoning as
-- 20261227000005_fix_bill_definitions_category_merchant_ownership.sql,
-- 20261227000006_enforce_transaction_ownership_references.sql, and
-- 20261227000007_enforce_budget_category_ownership.sql.
--
-- ROOT CAUSE (reproduced live against supabase_db_spencare, 127.0.0.1:54322,
-- local Docker only -- never production, then rolled back, no lasting
-- rows): two live, reachable write paths set these columns with zero
-- ownership check:
--   1. The direct web/mobile path -- createPlannedCommitment/
--      updatePlannedCommitment (packages/domain/infra/src/
--      plannedCommitmentsRepo.ts), raw `.insert()`/`.update()` under the
--      caller's own RLS-scoped client, called from addCommitment/
--      editCommitment (packages/domain/application/src/queries/
--      plannedCommitments.ts), reachable from
--      apps/web/app/cash-flow/commitments/actions.ts,
--      apps/web/app/cash-flow/upcoming/actions.ts, and
--      apps/web/app/api/mobile/commitments/route.ts. BOTH category_id AND
--      merchant_identity_id are completely unchecked here. Live
--      reproduction: as user A (`set local role authenticated` +
--      `request.jwt.claims`, the exact RLS context these repo functions run
--      under), a plain
--        insert into planned_commitments (user_id, name, category_id, ...)
--        values (<A>, ..., <B's private category>, ...)
--      succeeded, and separately a plain
--        insert into planned_commitments (user_id, name, merchant_identity_id, ...)
--        values (<A>, ..., <B's private merchant>, ...)
--      also succeeded -- both created a planned_commitments row owned by A
--      pointing at B's private resource.
--   2. confirm_command_pre_refund's 'createCommitment'/'updateCommitment'
--      branches (the shared path for the stdio MCP server, the remote
--      /api/mcp HTTP endpoint, and the web Spensa confirm flow) --
--      category_id is cast straight from the payload
--      (`(v_payload->>'categoryId')::uuid`) with zero check, on both
--      INSERT and UPDATE. Live reproduction via the real
--      public.confirm_command(...) RPC: as user A, a pending_confirmations
--      row of command_type 'createCommitment' with payload.categoryId set
--      to user B's private category was confirmed successfully and created
--      a planned_commitments row owned by A with category_id set to B's
--      category id.
--
-- ALREADY-CORRECT, NOT touched by this migration: confirm_command_pre_refund's
-- 'createCommitment'/'updateCommitment' branches resolve merchant_identity_id
-- via `public.commitment_merchant_identity(p_user_id, v_payload, ...)`
-- (20261213003000_mcp_commitment_merchant_identity.sql), which already
-- validates `(user_id IS NULL OR user_id = p_user_id)` before accepting an
-- explicit `merchantIdentityId` from the payload (confirmed live via
-- pg_get_functiondef) -- this one column, on this one path, is already safe
-- and is not re-validated or regressed by this migration's trigger (the
-- trigger's own merchant check runs anyway and agrees with
-- commitment_merchant_identity's verdict, as a second independent layer,
-- same reasoning as every other ALREADY-CORRECT RPC check noted in
-- 20261227000006).
--
-- Zero pre-existing planned_commitments rows in the local dataset violate
-- this rule (0 total rows in the local dataset at the time of writing --
-- re-verified live immediately before writing this migration: 0 rows with a
-- non-null category_id, 0 rows with a non-null merchant_identity_id, hence
-- 0 violations of either) -- no backfill is needed or performed.
--
-- FIX: a BEFORE INSERT OR UPDATE OF category_id, merchant_identity_id
-- trigger on planned_commitments -- this codebase's established
-- defense-in-depth pattern for invariants no single RPC/caller can
-- guarantee alone (mirrors enforce_bill_category_merchant_ownership,
-- enforce_transaction_ownership_references, and
-- enforce_budget_category_ownership above). A trigger closes both callers
-- above transparently -- the direct repo `.insert()`/`.update()` AND
-- confirm_command_pre_refund's 'createCommitment'/'updateCommitment'
-- branches, neither of which has any category ownership logic of its own to
-- patch -- WITHOUT editing either function's SQL body at all. Both columns
-- are NULLABLE on planned_commitments (unlike budgets.category_id, which is
-- NOT NULL), so the nullable-guard pattern is used for both checks (mirrors
-- bill_definitions/transactions, not budgets' unconditional check). The
-- predicates exactly mirror create_transaction's existing, already-correct
-- category check and 20261227000005/006's bill_definitions/transactions
-- fixes (confirmed live via pg_get_functiondef): `user_id is null or
-- user_id = new.user_id`, with deliberately no archived_at filter on
-- categories -- create_transaction does not filter on it today
-- (re-verified live), so this security fix does not introduce a new
-- restriction as a side effect. merchants has no soft-delete column at all.
--
-- The `OF category_id, merchant_identity_id` column list means this trigger
-- only fires when an INSERT/UPDATE statement's column list includes one of
-- those two columns -- unrelated edits (amount_minor, next_payment_date,
-- status, notes, payment_account_id, reserve_account_id, auto_pay_enabled,
-- etc.) never re-trigger this check, same reasoning as every prior
-- migration in this series. In particular: advanceCommitmentOccurrence's
-- own `updatePlannedCommitment(ctx.supabase, ctx.userId, commitmentId,
-- { nextPaymentDate: nextDate })` call (packages/domain/application/src/
-- queries/plannedCommitments.ts) never includes category_id or
-- merchant_identity_id in its column list, so this trigger never fires for
-- it; the occurrence-advance flow (the fresh
-- planned_commitment_occurrences insert alongside it) is on a different
-- table entirely and is unaffected either way.
--
-- payment_account_id / reserve_account_id / funding_account_id ownership
-- gap (Phase 1 item 8), investigated and explicitly NOT fixed here, per
-- task scope (which names only category_id/merchant_identity_id): the
-- identical zero-validation gap exists for these three account-reference
-- columns on both write paths above (confirmed live: confirm_command's
-- 'createCommitment' branch also accepts a cross-user payment_account_id/
-- reserve_account_id with no check). This is a real data-integrity gap (a
-- planned_commitments row can carry an account id belonging to another
-- user) but, unlike category_id/merchant_identity_id, it is NOT a live
-- financial-leak: every path that actually moves money or changes a
-- balance independently re-validates account ownership before acting, so a
-- corrupted reference can only ever produce a safe, logged failure, never a
-- cross-user financial write:
--   * pay_commitment_occurrence_atomic (confirmed live via
--     pg_get_functiondef) delegates account validation entirely to
--     create_transaction, whose own account lookup is
--     `where id = p_account_id and user_id = p_user_id and type in
--     ('bank','cash','credit_card') and is_archived = false` -- a
--     cross-user p_account_id simply fails to match and raises
--     'account_not_eligible'; it is never trusted bare.
--   * The auto-pay cron (apps/web/lib/automation/commitmentAutomation.ts,
--     runAutoPayForUser) re-reads the account directly before ever calling
--     the RPC -- `.from("accounts").select(...).eq("id", paymentAccountId)
--     .eq("user_id", userId)` -- and fails the occurrence with a logged,
--     user-notified "Payment account not found." if that lookup returns
--     nothing, again before any money moves.
--   * The auto-protect cron (same file, runAutoProtectForUser) performs the
--     identical re-check on reserve_account_id before any reservation
--     write, and reserve_commitment_occurrence (the RPC behind the manual
--     "protect" UI action) separately re-reads the account under
--     `a.id = v_reserve_account_id and a.user_id = p_user_id` before using
--     its balance for the over-reservation guard -- a cross-user id simply
--     fails to match and the balance guard step is skipped (no balance
--     numbers from another user's account are read or used).
-- Database/Security's own independent verdict: the Lead's characterization
-- is correct and this is correctly out of scope for this migration. It is
-- a genuine corrupted-reference / data-hygiene gap worth a future
-- dedicated fix (mirroring this same trigger pattern for the three account
-- columns), but it is not a financial-leak requiring an urgent fix
-- alongside this one, and the task explicitly scopes this migration to
-- category_id/merchant_identity_id only. Flagged for the Lead to schedule
-- as a separate, non-urgent migration.
--
-- financial_plan_commitments / financial_plan_items / planned_commitment_occurrences,
-- checked explicitly: none of these three tables have a category_id or
-- merchant_identity_id column of their own that references
-- planned_commitments' values -- financial_plan_commitments is a pure label
-- table (commitment_id only, confirmed via its own migration's comment:
-- "Pure label: ... Never creates a commitment, marks one paid, or
-- duplicates its reserve"); financial_plan_items has its own independent
-- category_id/commitment_id, already covered by Prompt 17's AppSec sweep,
-- not re-litigated here; planned_commitment_occurrences has no
-- category_id/merchant_identity_id column at all (confirmed via \d+ and
-- OCCURRENCE_COLUMNS in plannedCommitmentsRepo.ts). This trigger, scoped to
-- `BEFORE INSERT OR UPDATE OF category_id, merchant_identity_id ON
-- planned_commitments`, cannot fire for and has zero interaction with any
-- of the three.
--
-- NOT touched by this migration, deliberately: confirm_command_pre_refund's
-- SQL body and plannedCommitmentsRepo.ts's SQL (both callers above are
-- covered transparently by this trigger, with zero edits to either);
-- commitment_merchant_identity() (already correct, untouched).
--
-- Rollback:
--   DROP TRIGGER IF EXISTS enforce_planned_commitment_category_merchant_ownership_trigger ON public.planned_commitments;
--   DROP FUNCTION IF EXISTS public.enforce_planned_commitment_category_merchant_ownership();

CREATE OR REPLACE FUNCTION public.enforce_planned_commitment_category_merchant_ownership()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
begin
  if new.category_id is not null then
    perform 1 from categories
      where id = new.category_id and (user_id is null or user_id = new.user_id);
    if not found then
      raise exception 'category_not_found';
    end if;
  end if;

  if new.merchant_identity_id is not null then
    perform 1 from merchants
      where id = new.merchant_identity_id and (user_id is null or user_id = new.user_id);
    if not found then
      raise exception 'merchant_identity_not_found';
    end if;
  end if;

  return new;
end
$$;

DROP TRIGGER IF EXISTS enforce_planned_commitment_category_merchant_ownership_trigger ON public.planned_commitments;
CREATE TRIGGER enforce_planned_commitment_category_merchant_ownership_trigger
  BEFORE INSERT OR UPDATE OF category_id, merchant_identity_id ON public.planned_commitments
  FOR EACH ROW EXECUTE FUNCTION public.enforce_planned_commitment_category_merchant_ownership();
