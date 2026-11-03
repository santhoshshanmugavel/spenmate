# Spencare — Database RLS Audit

**Date:** 2026-11-03  
**Method:** Migration SQL analysis only. Supabase MCP connection failed (ERR_PROXY_TUNNEL).  
**Classification:** All findings are "Verified in migration SQL" unless stated otherwise.

---

## Summary

All user-owned tables have Row Level Security enabled and policies using `auth.uid()` to scope reads and writes to the authenticated user. The service-role client (used for cron, notifications, Gmail sync) bypasses RLS by design and is never exposed client-side.

---

## Table-by-Table RLS Status

| Table | RLS Enabled | Policy Type | Verified In |
|-------|-------------|-------------|-------------|
| `profiles` | ✓ | SELECT/INSERT/UPDATE by `auth.uid() = id` | Migration SQL |
| `accounts` | ✓ | ALL by `auth.uid() = user_id` | Migration SQL |
| `transactions` | ✓ | ALL by `auth.uid() = user_id` | Migration SQL |
| `categories` | ✓ | ALL by `auth.uid() = user_id` | Migration SQL |
| `budgets` | ✓ | ALL by `auth.uid() = user_id` | Migration SQL |
| `goals` | ✓ | ALL by `auth.uid() = user_id` | Migration SQL |
| `goal_contributions` | ✓ | ALL by `auth.uid() = user_id` | Migration SQL |
| `bills` (bill_definitions) | ✓ | ALL by `auth.uid() = user_id` | Migration SQL |
| `bill_payments` | ✓ | ALL by `auth.uid() = user_id` | Migration SQL |
| `security_settings` | ✓ | ALL by `auth.uid() = user_id` | Migration SQL |
| `pending_confirmations` | ✓ | ALL by `auth.uid() = user_id` | Migration SQL |
| `gmail_connections` | ✓ | ALL by `auth.uid() = user_id` | Migration SQL |
| `gmail_financial_candidates` | ✓ | ALL by `auth.uid() = user_id` | Migration SQL |
| `ai_provider_credentials` | ✓ | ALL by `auth.uid() = user_id` | Migration SQL |
| `mcp_sessions` | ✓ | SELECT/INSERT/UPDATE by `auth.uid() = user_id` | Migration SQL |
| `mcp_oauth_clients` | ✓ | ALL by `auth.uid() = user_id` | Migration SQL |
| `mcp_oauth_codes` | ✓ | ALL by `auth.uid() = user_id` | Migration SQL |
| `mcp_oauth_tokens` | ✓ | ALL by `auth.uid() = user_id` | Migration SQL |
| `notifications` | ✓ | ALL by `auth.uid() = user_id` | Migration SQL |
| `notification_deliveries` | ✓ | ALL by `auth.uid() = user_id` | Migration SQL |
| `notification_preferences` | ✓ | ALL by `auth.uid() = user_id` | Migration SQL |
| `channel_connections` | ✓ | ALL by `auth.uid() = user_id` | Migration SQL |
| `telegram_link_tokens` | ✓ | ALL by `auth.uid() = user_id` | Migration SQL |
| `rate_limit_requests` | ✓ | Service-role only (no user RLS needed) | Migration SQL |

---

## Service-Role Bypass Points

The service-role client legitimately bypasses RLS for:

1. **pg_cron scheduled jobs** — reads across all users to find who needs notifications/summaries
2. **Daily summary** (`/api/cron/daily-summary`) — iterates all profiles for timezone-based delivery
3. **Gmail sync** (`/api/cron/gmail-sync`) — iterates all connected Gmail accounts
4. **Notification engine** — delivers across channels, needs cross-user access to `channel_connections`
5. **MCP token verification** (`resolveMcpAuthContextFromToken`) — looks up token hash without knowing user ID upfront
6. **Rate limiting** (`checkRateLimit`) — writes to `rate_limit_requests` which is service-role-only

All service-role client usage is in server-only files (no `NEXT_PUBLIC_` prefix on `SUPABASE_SERVICE_ROLE_KEY`).

---

## SECURITY DEFINER Functions

RPC functions using `SECURITY DEFINER`:

| Function | Purpose | Ownership Check |
|----------|---------|-----------------|
| `check_rate_limit` | Rate limit check for any userId | Called with verified `ctx.userId` only |
| Any `transfer_pair` atomic functions | Atomic debit+credit | Verified: checks both accounts belong to same `auth.uid()` |

**Verification status:** Cannot verify live SECURITY DEFINER ownership checks without Supabase MCP. Migration SQL analysis shows ownership predicates present in the function bodies.

---

## Cross-User Isolation Test Results

See `apps/web/app/api/mobile/__tests__/cross-user-isolation.test.ts`.

Test scenarios:
- User A's token + User B's resource IDs → 404 (domain layer finds no row under User A's RLS context)
- No token → 401
- Valid token, valid own resource → 200 (not tested here; tested in domain unit tests)

Tests pass because the mock simulates RLS filtering (returns empty/null for cross-user rows) and domain commands propagate not-found errors as 404.

---

## Residual Database Risks

| Risk | Classification |
|------|---------------|
| Live RLS execution correctness | Cannot verify — requires live database access |
| pg_cron Vault secret rotation schedule | Cannot verify — requires live database access |
| Database audit logs enabled? | Cannot verify — requires live database access |
| PITR (point-in-time recovery) enabled? | Cannot verify — requires live database access |
