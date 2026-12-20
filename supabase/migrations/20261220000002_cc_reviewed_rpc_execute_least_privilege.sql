-- C2 remediation: explicit least-privilege EXECUTE for every RPC introduced or
-- modified by the reviewed migration set (20261214010000 + 20261215000001..8).
--
-- Why: Supabase's default function privileges grant EXECUTE directly to anon
-- (pg_default_acl: anon=X). Migration 20261215000002 revoked only PUBLIC, so
-- the four Phase H RPCs kept anon=X in proacl and
-- has_function_privilege('anon', ..., 'EXECUTE') stayed true. Revoking PUBLIC
-- alone therefore does not establish the intended anon posture.
--
-- Decisions:
--   * anon / PUBLIC: no EXECUTE on any of these RPCs.
--   * authenticated: kept (web and mobile callers use the user-scoped client;
--     each RPC is reached through a domain wrapper).
--   * service_role: left untouched (not blanket-revoked). MCP read tools run on
--     a service-role client and reach get_credit_card_accounting through
--     getNetWorth/getSafeToSpend/listAccounts; the remaining grants are
--     preserved to avoid breaking trusted server-side flows. service_role holds
--     BYPASSRLS, so these grants are not a security boundary; the C3 pass covers
--     the MCP mutation boundary separately.
--
-- Function-body authorization is unchanged: every RPC below is SECURITY
-- DEFINER (owner postgres) with search_path = public, pg_temp and an
-- auth.uid()/ownership check. No check is weakened here.
--
-- Rollback:
--   grant execute on function <each signature below> to public, anon;
--   -- authenticated and service_role grants are unchanged by this migration.

-- 20261214010000 - shared credit ownership RPCs
revoke execute on function public.remove_cc_relationship_member(uuid, uuid, uuid, bigint) from public, anon;
revoke execute on function public.create_cc_relationship_with_cards(uuid, text, bigint, text, uuid[]) from public, anon;
revoke execute on function public.add_cc_relationship_member(uuid, uuid, uuid) from public, anon;
revoke execute on function public.get_credit_card_accounting(uuid, uuid) from public, anon;
revoke execute on function public.get_cc_relationship_accounting(uuid, uuid) from public, anon;

-- 20261215000002 - Phase H financial mutation RPCs (the anon=X leak)
revoke execute on function public.correct_account_balance(uuid, uuid, bigint, audit_actor) from public, anon;
revoke execute on function public.update_credit_used(uuid, uuid, bigint, audit_actor) from public, anon;
revoke execute on function public.update_standalone_credit_limit(uuid, uuid, bigint, audit_actor) from public, anon;
revoke execute on function public.update_investment_market_value(uuid, uuid, bigint, audit_actor) from public, anon;

-- 20261215000004 - relationship limit RPC
revoke execute on function public.update_cc_relationship_limit(uuid, uuid, bigint, audit_actor) from public, anon;

-- 20261215000005 - payment source and lifecycle RPCs
revoke execute on function public.set_cc_relationship_payment_source(uuid, uuid, uuid, audit_actor) from public, anon;
revoke execute on function public.close_cc_relationship(uuid, uuid, audit_actor) from public, anon;

-- 20261215000006 - atomic new-cards creation RPC
revoke execute on function public.create_cc_relationship_with_new_cards(uuid, text, bigint, text, jsonb, uuid) from public, anon;

-- Explicit final posture (idempotent with the grants made by the reviewed
-- migrations): authenticated application callers keep EXECUTE on all 13, and
-- service_role stays available for trusted server-side callers. C3 reviews the
-- MCP mutation boundary separately.
grant execute on function public.remove_cc_relationship_member(uuid, uuid, uuid, bigint) to authenticated, service_role;
grant execute on function public.create_cc_relationship_with_cards(uuid, text, bigint, text, uuid[]) to authenticated, service_role;
grant execute on function public.add_cc_relationship_member(uuid, uuid, uuid) to authenticated, service_role;
grant execute on function public.get_credit_card_accounting(uuid, uuid) to authenticated, service_role;
grant execute on function public.get_cc_relationship_accounting(uuid, uuid) to authenticated, service_role;
grant execute on function public.correct_account_balance(uuid, uuid, bigint, audit_actor) to authenticated, service_role;
grant execute on function public.update_credit_used(uuid, uuid, bigint, audit_actor) to authenticated, service_role;
grant execute on function public.update_standalone_credit_limit(uuid, uuid, bigint, audit_actor) to authenticated, service_role;
grant execute on function public.update_investment_market_value(uuid, uuid, bigint, audit_actor) to authenticated, service_role;
grant execute on function public.update_cc_relationship_limit(uuid, uuid, bigint, audit_actor) to authenticated, service_role;
grant execute on function public.set_cc_relationship_payment_source(uuid, uuid, uuid, audit_actor) to authenticated, service_role;
grant execute on function public.close_cc_relationship(uuid, uuid, audit_actor) to authenticated, service_role;
grant execute on function public.create_cc_relationship_with_new_cards(uuid, text, bigint, text, jsonb, uuid) to authenticated, service_role;
