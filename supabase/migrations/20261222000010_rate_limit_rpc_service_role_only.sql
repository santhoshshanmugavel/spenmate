-- Phase 1: lock check_and_increment_rate_limit to the server (service_role) only.
--
-- Problem: the RPC is SECURITY DEFINER and takes a caller-chosen bucket name.
-- Any role that can EXECUTE it can burn another user's bucket by naming it:
--   default_ai:<victim-uuid>   -> exhausts that user's default-AI daily quota
--   login:<victim-email>       -> locks that user out of login
--   password-reset:<email>, mobile_data:<uuid>, ...
-- Observed on production (read-only catalog check, 2026-12-22): anon,
-- authenticated and service_role all held EXECUTE, and proconfig (search_path)
-- was NULL, i.e. migrations 20260928000005 and 20261025000002 were recorded as
-- applied but their effect was not present. This migration re-asserts both
-- idempotently, and also removes `authenticated`, which 20261025000002 kept.
--
-- Why service_role only is safe: every caller in the repo (web server actions,
-- /api routes, MCP, mobile routes, packages/ai resolver) passes a service-role
-- client and derives the user id server-side from the verified session
-- (ctx.userId). No browser/anon/authenticated code path calls this RPC.
--
-- Why not an in-DB ownership check: the RPC is a generic limiter used for
-- pre-auth buckets (IP, email) that have no auth.uid(); the trust boundary is
-- "only trusted server code can call it", which is what the grant enforces.
--
-- Caution: this database's default privileges grant EXECUTE on NEW public
-- functions to anon/authenticated. CREATE OR REPLACE keeps the grants set here,
-- but a DROP FUNCTION + CREATE FUNCTION of this RPC would silently re-expose it;
-- re-run supabase/tests/rate_limit_rpc_service_role_only.sql after any such change.
--
-- Rollback:
--   grant execute on function public.check_and_increment_rate_limit(text, integer, integer) to authenticated;
--   grant all on table public.rate_limit_buckets to anon, authenticated;
--   (the rollback re-opens the hole; only use it if the app breaks, and re-apply after fixing the caller)

alter function public.check_and_increment_rate_limit(text, integer, integer)
  set search_path = public, pg_temp;

revoke all on function public.check_and_increment_rate_limit(text, integer, integer)
  from public, anon, authenticated;

grant execute on function public.check_and_increment_rate_limit(text, integer, integer)
  to service_role;

-- Defence in depth: the bucket table is reached only through the function.
-- RLS is on with no policies (direct access already denied); drop the
-- table-level grants too so a future permissive policy cannot expose it.
revoke all on table public.rate_limit_buckets from anon, authenticated;
