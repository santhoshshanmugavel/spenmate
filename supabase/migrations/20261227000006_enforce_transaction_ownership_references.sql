-- Fix: transactions.account_id, .category_id, .merchant_identity_id can be
-- pointed at another user's account/private category/private merchant, with
-- zero ownership validation, on at least two live, reachable write paths.
-- RLS on transactions itself ("select/update/insert own transactions" --
-- whichever predicate currently applies) only checks transactions.user_id;
-- it never checks the FK-referenced accounts/categories/merchants row, so RLS
-- gives zero protection against this, same reasoning as
-- 20261227000005_fix_bill_definitions_category_merchant_ownership.sql.
--
-- ROOT CAUSE (reproduced live against supabase_db_spencare, 127.0.0.1:54322,
-- local Docker only -- never production, then rolled back, no lasting rows):
--   1. confirm_command_pre_refund's 'updateTransaction' branch -- a raw
--      `update transactions set category_id = coalesce((payload->>'categoryId')::uuid,
--      category_id), ... where id = ... and user_id = p_user_id` with no
--      category ownership check at all. Live end-to-end reproduction via the
--      real public.confirm_command(...) RPC: as user A, a pending_confirmations
--      row of command_type 'updateTransaction' with payload.categoryId set to
--      user B's private category was confirmed successfully and attached B's
--      private category to A's own transaction (transactions.category_id was
--      updated to B's category id).
--   2. confirm_import_batch(uuid, uuid, audit_actor) -- a raw
--      `insert into transactions (..., category_id, ...) values
--      (..., v_row.suggested_category_id, ...)` with zero ownership check on
--      the staged row's suggested_category_id. (20260909000002_credit_card_imports.sql
--      re-creates this same function, under the same name, to add credit-card
--      import support -- it is not a separate "twin" function, just a later
--      `create or replace` of the identical confirm_import_batch; whichever
--      version is currently active is covered transparently by the trigger
--      below either way, with zero edits to its SQL body.) Live end-to-end
--      reproduction via the real public.confirm_import_batch(...) RPC: as
--      user A, an import_staged_transactions row with suggested_category_id
--      pointing at user B's private category was confirmed successfully and
--      created a transactions row owned by A with category_id set to B's
--      category id.
--   3. A direct raw `update transactions set merchant_identity_id = <another
--      user's private merchant> where id = <own txn> and user_id = <own id>`
--      under the owning user's own RLS-scoped session succeeds with no RPC
--      involved at all -- RLS on transactions never inspects
--      merchant_identity_id, only transactions.user_id.
--
-- Zero pre-existing transactions rows in the local dataset violate this rule
-- (26 of 26 rows pass: 0 with account_id not owned by transactions.user_id or
-- an archived account, 0 with category_id violating the two-tier shared/owned
-- rule, 0 with merchant_identity_id violating the same rule, re-verified live
-- immediately before writing this migration) -- no backfill is needed or
-- performed.
--
-- ALREADY-CORRECT, NOT touched by this migration: create_transaction (validates
-- account_id: `user_id = p_user_id and type in ('bank','cash','credit_card')
-- and is_archived = false`; validates category_id: `user_id is null or
-- user_id = p_user_id`, no archived_at filter), update_transaction /
-- update_transaction_legacy_itemized_guarded (validates both old and new
-- account_id the same way, plus category_id), create_itemized_transaction /
-- update_itemized_transaction (validate transaction_items.category_id
-- two-tier, a separate table from this trigger's scope -- see the
-- transaction_items investigation note below), add_goal_contribution /
-- withdraw_goal_contribution (validate account_id and goal_id, never set
-- category_id/merchant_identity_id), transfer()/transfer_emergency_impl
-- (validate both account legs, never set category_id/merchant_identity_id).
-- None of these are ever rejected by the trigger below: it enforces the
-- identical ownership rule these RPCs already enforce themselves, as a
-- second, independent layer.
--
-- FIX: a BEFORE INSERT OR UPDATE OF account_id, category_id, merchant_identity_id
-- trigger on transactions -- this codebase's established defense-in-depth
-- pattern for invariants no single RPC/caller can guarantee alone (mirrors
-- enforce_account_identity_contract in
-- 20261226000001_fix_mcp_createaccount_identity_bypass.sql and
-- enforce_bill_category_merchant_ownership in
-- 20261227000005_fix_bill_definitions_category_merchant_ownership.sql). A
-- trigger closes all three callers above transparently -- including
-- confirm_command_pre_refund's 'updateTransaction' branch and
-- confirm_import_batch's insert, neither of which has any ownership logic of
-- its own to patch -- WITHOUT editing either function's SQL body at all.
--
-- account_id is NOT NULL on transactions, so it is always checked. The
-- predicate deliberately matches only `user_id = NEW.user_id and
-- is_archived = false` -- no `type in (...)` filter. create_transaction's own
-- type restriction (`bank`, `cash`, `credit_card`) is business-rule eligibility
-- for that specific RPC, not an ownership invariant; add_goal_contribution
-- narrows it further still (`bank`, `cash` only), and accounts.type also
-- includes `investment` and `epfo` (used by epfo_ledger_entries, a separate
-- table from transactions). Baking any single RPC's type restriction into
-- this trigger would either wrongly reject a legitimate narrower RPC or
-- wrongly widen what a narrower RPC allows -- type eligibility stays exactly
-- where each RPC already enforces it; this trigger only ever adds an
-- ownership check, never a type check.
--
-- category_id/merchant_identity_id predicates exactly mirror
-- create_transaction's existing, already-correct category check and
-- 20261227000005's bill_definitions fix (confirmed live via
-- pg_get_functiondef): `user_id is null or user_id = NEW.user_id`, with
-- deliberately no archived_at filter on categories -- create_transaction does
-- not filter on it today (re-verified live), so this security fix does not
-- introduce a new restriction as a side effect.
--
-- The `OF account_id, category_id, merchant_identity_id` column list means
-- this trigger only fires when an INSERT/UPDATE statement's column list
-- includes one of those three columns -- unrelated edits (description,
-- merchant text, amount_minor, occurred_at, status, refund_*, etc.) never
-- re-trigger this check, same reasoning as the account-identity and
-- bill_definitions precedents.
--
-- transaction_items.category_id investigation (per task scope, reported not
-- fixed because there is no live gap to fix): transaction_items has exactly
-- one RLS policy, "select own transaction items" (SELECT only) -- there is no
-- INSERT/UPDATE/DELETE policy for any role, so RLS unconditionally blocks all
-- direct client-side writes regardless of table-level GRANTs (confirmed live:
-- a raw INSERT under the owning user's own RLS-scoped session fails with
-- "new row violates row-level security policy for table transaction_items").
-- No application code (grepped packages/ and apps/web/) performs a direct
-- `.insert()`/`.update()`/`.upsert()` against transaction_items; the only
-- writes are inside create_itemized_transaction and update_itemized_transaction
-- (both SECURITY DEFINER, both already validating category_id two-tier,
-- confirmed live via pg_get_functiondef), and confirm_command_pre_refund never
-- references transaction_items at all. No trigger is added for this table.
--
-- Rollback:
--   DROP TRIGGER IF EXISTS enforce_transaction_ownership_references_trigger ON public.transactions;
--   DROP FUNCTION IF EXISTS public.enforce_transaction_ownership_references();

CREATE OR REPLACE FUNCTION public.enforce_transaction_ownership_references()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
begin
  perform 1 from accounts
    where id = new.account_id and user_id = new.user_id and is_archived = false;
  if not found then
    raise exception 'account_not_eligible';
  end if;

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

DROP TRIGGER IF EXISTS enforce_transaction_ownership_references_trigger ON public.transactions;
CREATE TRIGGER enforce_transaction_ownership_references_trigger
  BEFORE INSERT OR UPDATE OF account_id, category_id, merchant_identity_id ON public.transactions
  FOR EACH ROW EXECUTE FUNCTION public.enforce_transaction_ownership_references();
