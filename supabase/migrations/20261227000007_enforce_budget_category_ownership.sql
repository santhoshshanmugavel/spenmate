-- Fix: budgets.category_id (NOT NULL, FK to categories) can be pointed at
-- another user's PRIVATE category, bypassing the two-tier shared-or-owned
-- ownership model that categories enforces via RLS (`user_id IS NULL` =
-- shared/system, `user_id = owner` = private; see "select own or system
-- categories" policy). RLS on budgets itself ("insert own budgets" /
-- "update own budgets") only checks budgets.user_id = auth.uid() -- the row
-- being written, never the FK-referenced categories row -- so RLS gives
-- zero protection against this, same reasoning as
-- 20261227000005_fix_bill_definitions_category_merchant_ownership.sql and
-- 20261227000006_enforce_transaction_ownership_references.sql.
--
-- ROOT CAUSE (reproduced live against supabase_db_spencare, 127.0.0.1:54322,
-- local Docker only -- never production, then rolled back, no lasting
-- rows): a plain RLS-scoped
--   INSERT INTO budgets (user_id, category_id, period_start, period_end, amount_minor)
--   VALUES (<user A>, <user B's private category>, ...)
-- under user A's own authenticated session (`set local role authenticated` +
-- `request.jwt.claims`, the exact RLS context `createBudget` in
-- packages/domain/infra/src/budgetsRepo.ts's raw `.insert()` runs under)
-- succeeds and creates a budget owned by A pointing at B's private category.
-- This is the direct web Budget-creation path -- `createBudget` in
-- packages/domain/application/src/commands/budgets.ts is deliberately
-- "Plain RLS-scoped CRUD, no SECURITY DEFINER RPC" (locked Phase 9
-- decision, see that file's own header comment), so there is no RPC-side
-- check to patch; RLS is the only existing guard and it never inspects
-- category_id. confirm_command_pre_refund's 'createBudget' branch (the
-- shared path for the stdio MCP server, the remote /api/mcp HTTP endpoint,
-- and the web Spensa confirm flow) has the identical gap: both its
-- single-month insert and its `applyToUpcoming` recurring-month insert
-- loop insert category_id straight from the payload with zero ownership
-- check.
--
-- Zero pre-existing budgets rows in the local dataset violate this rule (3
-- of 3 rows have a category_id that is either shared (user_id IS NULL) or
-- owned by the same budgets.user_id, re-verified live immediately before
-- writing this migration) -- no backfill is needed or performed.
--
-- 'updateBudget' (both the confirm_command_pre_refund branch and
-- budgetsRepo.ts's updateBudget) never sets a new category_id at all
-- (confirmed live via pg_get_functiondef and by reading budgetsRepo.ts) --
-- only amount_minor and is_recurring are ever written on an UPDATE, so only
-- the create path is exposed today. 'deleteBudget' / 'deleteBudgetAndUpcoming'
-- never touch category_id either (soft delete only sets deleted_at).
--
-- FIX: a BEFORE INSERT OR UPDATE OF category_id trigger on budgets -- this
-- codebase's established defense-in-depth pattern for invariants no single
-- RPC/caller can guarantee alone (mirrors enforce_bill_category_merchant_
-- ownership and enforce_transaction_ownership_references above). A trigger
-- closes both callers above transparently -- the direct repo `.insert()`
-- AND confirm_command_pre_refund's 'createBudget' branch, neither of which
-- has any ownership logic of its own to patch -- WITHOUT editing either
-- function's SQL body at all. category_id is NOT NULL on budgets (unlike
-- bill_definitions/transactions' optional FK columns), so the check below
-- is unconditional -- no null-guard is needed or added.
--
-- `OR UPDATE OF category_id` is included even though no current write path
-- (updateBudget, confirm_command's updateBudget branch, or
-- applyBudgetToUpcomingMonths's per-row UPDATE, which only ever sets
-- amount_minor/is_recurring/updated_at) ever changes category_id on an
-- existing row. This is deliberate defense-in-depth, matching this
-- migration series' consistent philosophy (both prior migrations in this
-- series also scope their trigger to `OF <ownership column(s)>` regardless
-- of whether every current caller exercises the UPDATE side): it costs
-- nothing today (no existing UPDATE statement's column list includes
-- category_id, so the trigger never fires on today's update paths, same as
-- the bill_definitions/transactions precedents' reasoning for their own
-- included columns) and it closes off any future write path that might
-- start setting category_id on UPDATE without its author remembering to
-- add an ownership check.
--
-- `applyBudgetToUpcomingMonths` (packages/domain/infra/src/budgetsRepo.ts)
-- atomicity, checked explicitly rather than assumed: it is a SECOND raw
-- write path that sets category_id on INSERT, reached by both createBudget
-- and updateBudget's `applyToUpcoming` branch. It runs one SELECT, then a
-- per-month loop of individual UPDATE statements for months that already
-- have a row (these never touch category_id, so this trigger never fires
-- for them, and are therefore unaffected either way), and finally ONE
-- single bulk multi-row INSERT for every month that didn't already have a
-- row (`client.from("budgets").insert(toInsert.map(...))`, a single SQL
-- INSERT statement, not a loop of per-row inserts). Every row in that one
-- bulk INSERT shares the identical `input.categoryId` for the whole call,
-- so the trigger's per-row verdict is identical for every row in it: if the
-- category is invalid, the very first row evaluated raises `category_not_
-- found` and PostgreSQL's single-statement atomicity rolls back the entire
-- INSERT -- either all of that call's new months are written, or none are,
-- by construction, with no separate fix needed. The months-already-exist
-- UPDATE loop can only ever contain a row for this categoryId if a
-- PRIOR call already wrote it with this same category_id, which (after this
-- migration) could only have happened if that category_id was already
-- proven valid at that earlier write -- so there is no reachable mixed state
-- where some months succeed and others are rejected for an ownership
-- violation. confirm_command_pre_refund's 'createBudget' applyToUpcoming
-- loop is even more strongly atomic: its entire per-month INSERT/UPDATE
-- loop runs inside the single confirm_command() function invocation, itself
-- one transaction -- an uncaught exception on any iteration rolls back
-- every effect of every earlier iteration in that same call.
--
-- Phase 1 item 6 (other budget FK ownership gaps), checked explicitly:
-- budgets has exactly two foreign keys (confirmed live via \d+ budgets):
-- budgets_user_id_fkey (user_id -> auth.users, already fully covered by
-- RLS's `user_id = auth.uid()` on every policy) and
-- budgets_category_id_fkey (category_id -> categories, fixed by this
-- migration). There is no other FK-referenced table on budgets needing a
-- parallel check.
--
-- NOT touched by this migration, deliberately: confirm_command_pre_refund's
-- SQL body and budgetsRepo.ts's SQL (both callers above are covered
-- transparently by this trigger, with zero edits to either).
--
-- Rollback:
--   DROP TRIGGER IF EXISTS enforce_budget_category_ownership_on_budgets ON public.budgets;
--   DROP FUNCTION IF EXISTS public.enforce_budget_category_ownership();

CREATE OR REPLACE FUNCTION public.enforce_budget_category_ownership()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
begin
  perform 1 from categories
    where id = new.category_id and (user_id is null or user_id = new.user_id);
  if not found then
    raise exception 'category_not_found';
  end if;

  return new;
end
$$;

DROP TRIGGER IF EXISTS enforce_budget_category_ownership_on_budgets ON public.budgets;
CREATE TRIGGER enforce_budget_category_ownership_on_budgets
  BEFORE INSERT OR UPDATE OF category_id ON public.budgets
  FOR EACH ROW EXECUTE FUNCTION public.enforce_budget_category_ownership();
