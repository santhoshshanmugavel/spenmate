# Cross-Tenant Isolation Audit

**Audit:** Spencare Phase-25 Enterprise Security Audit  
**Date:** 2026-11-03

---

## Model

Spencare is a **single-tenant-per-user** application. Each user owns their own financial data. There is no concept of shared data between users, no team accounts, and no admin panel that views other users' data (except via the service role, used only for server-side operations).

"Tenant" = one user account. Cross-tenant isolation means: User A cannot read or modify User B's data.

---

## Defence Layers

### Layer 1 — Supabase Row Level Security (Primary)

Every user-owned table has RLS enabled with policies scoped to `auth.uid()`. The user-scoped Supabase client (created with the user's access token) enforces these policies automatically on every query.

RLS is the **primary** and most robust defence. Even if application code contained a bug that passed the wrong `userId` parameter, the database would reject the query.

See `DATABASE_RLS_AUDIT.md` for the full table-by-table RLS coverage.

### Layer 2 — Application-Level Ownership Checks

For operations that use the service-role client (which bypasses RLS), explicit `eq("user_id", userId)` checks are added at the application layer. Examples:

- Receipt extraction: `.eq("user_id", user.id)` before processing
- Gmail sync: queries scoped to `gmail_connections.user_id`
- Notification delivery: scoped to specific `userId` via `pending_confirmations`

### Layer 3 — MCP Scope Enforcement

MCP tool calls that can read or write data require explicit scope checks:

```typescript
requireScope(ctx, "transactions:read")  // throws McpScopeError if missing
```

MCP sessions are bound to a single user. The `McpAuthContext` carries the `userId` and `mcpScopes` for that session. Tools cannot be called for a different user by altering the token.

---

## Mobile API Cross-User Test Results

**Test file:** `apps/web/app/api/mobile/__tests__/cross-user-isolation.test.ts`

Tests verify: **User A's Bearer token cannot access, modify, or delete User B's resources.**

### Test Coverage

| Scenario | Mechanism | Result |
|----------|-----------|--------|
| User A reads User B's transactions | RLS on user-scoped client | ✅ Returns empty array |
| User A reads User B's goals | RLS on user-scoped client | ✅ Returns empty array |
| User A reads User B's budgets | RLS on user-scoped client | ✅ Returns empty array |
| User A reads User B's accounts | RLS on user-scoped client | ✅ Returns empty array |
| User A reads User B's bills | RLS on user-scoped client | ✅ Returns empty array |
| User A updates User B's transaction | Domain write command returns `not_found` | ✅ Returns 404 |
| User A deletes User B's transaction | Domain write command returns `not_found` | ✅ Returns 404 |
| User A updates User B's account | Domain write command returns `not_found` | ✅ Returns 404 |
| User A archives User B's goal | Domain write command returns `not_found` | ✅ Returns 404 |
| User A updates User B's budget | Domain write command returns `not_found` | ✅ Returns 404 |
| User A marks paid User B's bill occurrence | Domain write command returns `not_found` | ✅ Returns 404 |

### Why Write Commands Return `not_found`

Write commands in `@spencare/domain-application` use the **user-scoped Supabase client** which enforces RLS. When User A tries to update `transaction_id_owned_by_B`, the `UPDATE WHERE id = <id>` query returns 0 rows (RLS filters it out). The domain layer interprets 0 rows updated as `not_found`.

This is the correct security-preserving behaviour: 404 (not found) rather than 403 (forbidden) to avoid leaking the existence of another user's resources.

---

## Supabase RPC Function Isolation

Post-remediation, all transaction RPCs (`create_transaction`, `transfer`, `update_transaction`, `auto_protect_occurrence_atomic`) verify:

```sql
IF auth.uid() IS NULL OR p_user_id <> auth.uid() THEN
  RAISE EXCEPTION 'Unauthorized';
END IF;
```

This prevents authenticated users from calling RPC functions with a `p_user_id` belonging to another user.

---

## Known Gaps

### MCP Write Access Cross-User (by Design)

The Remote MCP endpoint allows the user's own AI assistant (Claude Desktop) to write transactions. The MCP session is bound to the user's own account — there is no mechanism for one MCP session to write to another user's data. This is enforced by `resolveMcpAuthContextFromToken` which scopes the session to the token owner.

### Cron / Service Role (by Design)

pg_cron jobs and notification delivery use the service-role client, which bypasses RLS. These are server-side operations that legitimately operate across users (e.g., daily summary for all users). Service-role is never exposed client-side and is never reachable from mobile or MCP endpoints.

---

## Conclusion

Cross-tenant isolation is **robust** across all layers. The primary mechanism (RLS) is enforced at the database level, making application-layer bugs an insufficient attack vector. Write operations return `not_found` for cross-user resources, preventing resource existence enumeration.
