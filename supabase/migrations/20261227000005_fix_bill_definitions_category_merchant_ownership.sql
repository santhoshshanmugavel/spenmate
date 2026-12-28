-- Fix: bill_definitions.category_id and bill_definitions.merchant_identity_id
-- can be pointed at another user's PRIVATE category/merchant, bypassing the
-- two-tier shared-or-owned ownership model that categories and merchants
-- both enforce via RLS (`user_id IS NULL` = shared/system, `user_id = owner`
-- = private; see "select own or system categories" / "read shared and own
-- merchants" policies).
--
-- ROOT CAUSE (reproduced live against supabase_db_spencare, 127.0.0.1:54322,
-- local Docker only -- never production): both FKs
-- (bill_definitions_category_id_fkey, bill_definitions_merchant_identity_id_fkey)
-- only require the referenced row to EXIST, never that it is owned by or
-- shared with bill_definitions.user_id. RLS on bill_definitions itself
-- ("update own bill definitions" / "insert own bill definitions") only
-- checks bill_definitions.user_id = auth.uid() -- the row being written,
-- never the FK-referenced categories/merchants row -- so RLS gives zero
-- protection against this. Three real callers can set or change these two
-- columns without any ownership check today:
--   1. create_bill(...) SECURITY DEFINER RPC (packages/domain/infra/src/
--      billsRepo.ts's callCreateBill) -- inserts category_id/
--      merchant_identity_id straight from its parameters with no check.
--   2. confirm_command_pre_refund's 'updateBill' branch (the shared path
--      for the stdio MCP server, the remote /api/mcp HTTP endpoint, and the
--      web Spensa confirm flow) -- does a direct UPDATE on bill_definitions
--      that coalesces category_id/merchant_identity_id from the payload
--      with no ownership check, same gap.
--   3. The direct TS updateBillDefinition path (packages/domain/infra/src/
--      billsRepo.ts:115) -- a raw `.update()` under the user's own
--      RLS-scoped client; RLS alone does not catch this, as above.
--
-- Live reproduction performed before writing this migration (then rolled
-- back, no lasting rows): as user A, calling
-- create_bill(p_category_id => <user B's private category>,
-- p_merchant_identity_id => <user B's private merchant>) succeeded and
-- created a bill_definitions row owned by A pointing at both of B's private
-- resources; a direct `update bill_definitions set category_id = <B's
-- private category>, merchant_identity_id = <B's private merchant> where id
-- = <A's own bill>` under `set local role authenticated` +
-- `request.jwt.claims` (A's own RLS-scoped session) also succeeded, for the
-- same reason. Zero pre-existing bill_definitions rows in the local dataset
-- violate this rule (6 of 6 rows have NULL category_id and NULL
-- merchant_identity_id, re-verified live immediately before writing this
-- migration) -- no backfill is needed or performed.
--
-- FIX: a BEFORE INSERT OR UPDATE OF category_id, merchant_identity_id
-- trigger on bill_definitions -- this codebase's established defense-in-
-- depth pattern for invariants no single RPC/caller can guarantee alone
-- (mirrors enforce_account_identity_contract in
-- 20261226000001_fix_mcp_createaccount_identity_bypass.sql). A trigger
-- closes all three callers above transparently, including
-- confirm_command_pre_refund's 'updateBill' branch, WITHOUT editing that
-- function's SQL body at all -- it is a generic UPDATE statement with no
-- ownership logic of its own to patch, so the trigger is the only fix point
-- that covers it alongside the other two callers in one place. The ownership
-- predicate exactly mirrors create_transaction's existing, already-correct
-- category check (confirmed live via pg_get_functiondef):
--   if p_category_id is not null then
--     perform 1 from categories where id = p_category_id and (user_id is null or user_id = p_user_id);
--     if not found then raise exception 'category_not_found'; end if;
--   end if;
-- The `OF category_id, merchant_identity_id` column list means this trigger
-- only fires when an INSERT/UPDATE statement's column list includes one of
-- those two columns -- unrelated edits (merchant_pattern, amount, recurrence,
-- etc.) never re-trigger this check, same reasoning as the account-identity
-- precedent.
--
-- Unlike the account-identity trigger, there is no grandfather/legacy case
-- to carve out here: all 6 existing rows have NULL in both columns (NULL is
-- always valid -- category/merchant are optional on a bill, unchanged by
-- this migration), so every existing row passes trivially and no row is
-- ever newly rejected by an update that does not touch these two columns.
--
-- NOT touched by this migration, deliberately: confirm_command_pre_refund's
-- SQL body (its 'updateBill'/'createBill' branches are covered transparently
-- by this trigger, with zero edits to that function).
--
-- Rollback:
--   DROP TRIGGER IF EXISTS enforce_bill_category_merchant_ownership_on_bill_definitions ON public.bill_definitions;
--   DROP FUNCTION IF EXISTS public.enforce_bill_category_merchant_ownership();

CREATE OR REPLACE FUNCTION public.enforce_bill_category_merchant_ownership()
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

DROP TRIGGER IF EXISTS enforce_bill_category_merchant_ownership_on_bill_definitions ON public.bill_definitions;
CREATE TRIGGER enforce_bill_category_merchant_ownership_on_bill_definitions
  BEFORE INSERT OR UPDATE OF category_id, merchant_identity_id ON public.bill_definitions
  FOR EACH ROW EXECUTE FUNCTION public.enforce_bill_category_merchant_ownership();
