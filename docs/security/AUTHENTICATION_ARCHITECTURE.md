# Authentication Architecture

**Audit:** Spencare Phase-25 Enterprise Security Audit  
**Date:** 2026-11-03

---

## Overview

Spencare uses Supabase Auth as its identity provider. Multiple authentication paths exist for different surfaces (web app, mobile API, MCP/AI integrations). All paths converge on a Supabase JWT that authorises database access via Row Level Security.

---

## 1. Web Application Authentication

### 1.1 Session Management

- **Provider:** `@supabase/ssr` — cookies managed by Next.js middleware  
- **Middleware:** `apps/web/middleware.ts` calls `supabase.auth.getUser()` on every request; refreshes the session cookie transparently  
- **Cookie attributes:** `HttpOnly`, `Secure`, `SameSite=Lax` (set by Supabase SSR library)  
- **Token lifetime:** Supabase default — 1 hour access token, 7 day refresh token  

### 1.2 Login Methods

| Method | Implementation |
|--------|---------------|
| Email + password | Supabase Auth built-in |
| Google OAuth | Supabase Auth external provider |
| TOTP 2FA | Custom — `security_settings` table, encrypted with `TOTP_ENCRYPTION_KEY` |

### 1.3 2FA Flow

1. User completes password/OAuth step → Supabase session created  
2. If `security_settings.totp_enabled = true` → redirect to `/verify-2fa`  
3. User submits TOTP code → `POST /api/auth/verify-2fa` validates code against decrypted secret  
4. Success → session continues; failure → session revoked  

### 1.4 Server-Side Auth Check Pattern

```typescript
// All Server Actions and Route Handlers:
const supabase = createServerClient(...)  // middleware-managed cookies
const { data: { user }, error } = await supabase.auth.getUser()
if (!user) redirect('/login')
```

---

## 2. Mobile API Authentication

Mobile routes (`/api/mobile/*`) use Bearer token authentication directly against Supabase Auth.

### 2.1 Token Extraction

```typescript
function extractBearerToken(request: Request): string | null {
  const auth = request.headers.get("authorization");
  if (!auth?.toLowerCase().startsWith("bearer ")) return null;
  return auth.slice(7).trim() || null;
}
```

### 2.2 Token Validation

```typescript
const anonClient = createClient(NEXT_PUBLIC_SUPABASE_URL, NEXT_PUBLIC_SUPABASE_ANON_KEY);
const { data, error } = await anonClient.auth.getUser(accessToken);
if (error || !data.user) return null;  // → 401
```

### 2.3 User-Scoped Client Creation

After successful auth, a second client is created with the user's access token in its headers. This client automatically applies RLS for all queries:

```typescript
const userClient = createClient(url, anonKey, {
  global: { headers: { Authorization: `Bearer ${accessToken}` } },
  auth: { autoRefreshToken: false, persistSession: false },
});
```

### 2.4 Rate Limiting

After token validation, every mobile endpoint checks per-user rate limits before processing the request:

```typescript
const svc = createServiceRoleSupabaseClient();
if (!await checkRateLimit(svc, `mobile_data:${userId}`, RATE_LIMITS.MOBILE_DATA).catch(() => true))
  return "rate_limited" as const;  // → 429
```

---

## 3. MCP Authentication

The Remote MCP endpoint (`/api/mcp`) uses a custom Bearer token scheme.

### 3.1 Per-User Bearer Tokens

- Users generate a personal MCP token in Settings → MCP  
- Token stored in `mcp_sessions` table (hashed)  
- Requests must include `Authorization: Bearer <token>`  

### 3.2 Token Resolution

```typescript
// apps/web/app/api/mcp/route.ts
const ctx = await resolveMcpAuthContextFromToken(authHeader)
```

`resolveMcpAuthContextFromToken` → looks up `mcp_sessions` by token hash → returns `McpAuthContext` with `userId` and `mcpScopes`.

### 3.3 OAuth 2.1 PKCE Flow

For Claude Desktop integration:

1. Client initiates PKCE flow at `/.well-known/oauth-authorization-server`  
2. User authorises at `/oauth/authorize`  
3. Code exchanged at `/oauth/token` → short-lived access token returned  
4. Access token used as Bearer for subsequent MCP calls  

`redirect_uri` validation enforces `https://` only (or `http://localhost` for dev).

---

## 4. Telegram Bot Authentication

Webhook authentication via `X-Telegram-Bot-Api-Secret-Token` header:

```typescript
const secret = request.headers.get("X-Telegram-Bot-Api-Secret-Token");
const expectedSecret = process.env.TELEGRAM_WEBHOOK_SECRET;
if (!secret || secret !== expectedSecret) return Response.json({}, { status: 401 });
```

**Post-remediation:** Fail-closed — missing secret → 401 (previously fail-open).

---

## 5. Cron Job Authentication

### 5.1 Vercel Cron (`/api/cron/*`)

```typescript
const cronSecret = request.headers.get("authorization");
if (cronSecret !== `Bearer ${process.env.CRON_SECRET}`) return 401;
```

### 5.2 pg_cron → Vercel (`/api/cron/daily-summary`)

Uses a separate `SUPABASE_CRON_SECRET` stored in Supabase Vault. pg_cron reads the secret at runtime via `vault.decrypted_secrets`, so the secret never appears in migration SQL.

---

## 6. Security Properties

| Property | Status |
|----------|--------|
| Passwords never stored by app (delegated to Supabase Auth) | ✅ |
| Access tokens never logged or printed | ✅ |
| Service role key never reaches client bundle | ✅ |
| Session cookies are HttpOnly + Secure | ✅ (Supabase SSR) |
| TOTP secrets encrypted at rest (AES-256-GCM) | ✅ |
| MCP tokens hashed in DB | ✅ |
| Telegram webhook secret enforced (fail-closed) | ✅ (post-remediation) |
| Mobile API tokens validated server-side via Supabase Auth | ✅ |
