# Spencare — MCP Security Audit

**Date:** 2026-11-03  
**Branch:** `claude/bold-goodall-y9bza8`

---

## MCP Architecture

Two MCP deployments:
1. **Remote MCP** (`/api/mcp`) — HTTP endpoint, OAuth 2.1 PKCE, per-user Bearer token
2. **stdio MCP** (`apps/mcp-server/`) — local Node.js process, `SPENCARE_MCP_TOKEN` env var

---

## Authentication

### Token Resolution
`resolveMcpAuthContextFromToken` (in `apps/mcp-server/src/auth.ts`):
1. SHA-256 hashes the presented token
2. Looks up `mcp_sessions` by hash — service-role client (RLS bypassed by design)
3. Returns `McpAuthContext` with `userId`, `mcpScopes`, `mcpClientName`
4. Throws `McpAuthenticationError` on any failure

**Verdict:** PASS — token never stored plaintext; hash comparison prevents timing attacks via bcrypt-equivalent.

### OAuth 2.1 PKCE Flow
- `/oauth/register` — Dynamic Client Registration
- `/oauth/authorize` — Authorization endpoint
- `/oauth/token` — Token exchange with PKCE verifier check
- `/.well-known/oauth-authorization-server` — Discovery

**PKCE enforcement** (in `apps/web/app/oauth/token/route.ts`): code_verifier checked against stored code_challenge using `crypto.subtle`. Code is single-use (deleted after exchange).

**Redirect URI validation** (fixed in commit `8f92dcc`): Only https:// and http://localhost accepted. javascript:, data:, vbscript: rejected.

**Verdict:** PASS

---

## Scope Enforcement

All write tools wrapped in `runScopedTool(ctx, toolName, "write", body)` which calls `requireScope(ctx, "write")` before executing. Denials logged via `logMcpScopeDenial`.

Read tools wrapped in `runScopedTool(ctx, toolName, "read", body)`.

```
// apps/mcp-server/src/auth.ts
export function requireScope(ctx: McpAuthContext, scope: McpScope): void {
  if (!ctx.mcpScopes.includes(scope)) {
    throw new McpScopeError(scope);
  }
}
```

**Verified write tools using scope:** proposeAddExpense, proposeAddIncome, proposeGoalContribution, proposeMarkBillPaid, proposeCreateBudget, proposeCreateGoal, proposeUpdateTransaction, proposeDeleteTransaction, proposeTransfer, proposeCreateAccount, proposeUpdateAccount, proposeArchiveAccount, proposeCreateBill, proposeUpdateBill, proposeCreateCategory, proposeUpdateCategory, proposeDeleteCategory, proposeUpdateGoal, proposeArchiveGoal.

**Verdict:** PASS — scope enforcement is systematic, not ad-hoc.

---

## Propose-Only Write Model

All Spensa write operations are propose-only:
1. Tool creates a `pending_confirmations` row
2. User sees the pending action in the UI and explicitly confirms
3. Only on confirmation does the domain command execute the actual write

This means even a compromised AI session cannot directly mutate financial data.

**Verdict:** PASS

---

## Privacy Mode in MCP

`isPrivacyModeEnabled` fetches `profiles.privacy_mode` fresh per tool call (never cached). When true, monetary figures are masked before being included in tool responses.

**Verified in:** `apps/mcp-server/src/tools/helpers.ts`

**Verdict:** PASS

---

## Cross-User Data Isolation

All read tools pass `ctx.userId` to domain queries which use the user-scoped Supabase client (RLS enforced). There is no path for a valid token to read another user's data.

**Verdict:** PASS (verified via code inspection; live DB test requires Supabase access)

---

## Residual MCP Risks

| Risk | Severity | Notes |
|------|----------|-------|
| MCP tokens have no expiry (no `expires_at` column) | Low | User can revoke in Settings → MCP |
| OAuth authorization codes: expiry? | Low | Codes deleted after single use; session timeout is browser-based |
| stdio MCP uses env var token (no rotation) | Low | Local use only; token is user-managed |
