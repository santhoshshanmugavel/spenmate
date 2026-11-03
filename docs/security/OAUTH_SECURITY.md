# OAuth Security

**Audit:** Spencare Phase-25 Enterprise Security Audit  
**Date:** 2026-11-03

---

## OAuth Flows in Spencare

Spencare has three distinct OAuth integrations, each with different security characteristics.

---

## 1. Google Sign-In (Social Login)

**Purpose:** Allow users to log in with their Google account  
**Scope:** OpenID Connect (profile, email)  
**Provider:** Supabase Auth external OAuth provider  

### Flow

1. User clicks "Sign in with Google" → Supabase Auth initiates OAuth 2.0 PKCE flow  
2. User consents on Google's consent screen  
3. Supabase receives the authorization code at its own callback endpoint  
4. Supabase creates/updates the user account and issues a Supabase session cookie  
5. App receives the session via `/auth/callback` route  

### Security Properties

| Property | Status |
|----------|--------|
| PKCE used | ✅ (Supabase Auth default) |
| State parameter (CSRF protection) | ✅ (Supabase Auth) |
| Redirect URI registered with Google Cloud Console | ✅ |
| Supabase handles token storage (not the app) | ✅ |
| Client secret never exposed client-side | ✅ |

---

## 2. Gmail OAuth (Email Ingestion)

**Purpose:** Allow users to connect their Gmail to extract financial transactions  
**Scope:** `gmail.readonly` (read-only access to email)  
**Provider:** Separate Google Cloud OAuth client (different client ID from sign-in)  

### Flow

1. User initiates connection in Settings → Gmail  
2. App redirects to Google consent screen with `gmail.readonly` scope  
3. Callback handled by `/auth/gmail-callback` route  
4. Access token and refresh token stored encrypted in `gmail_connections` table  
5. Daily cron job uses refresh token to get fresh access tokens for email sync  

### Security Properties

| Property | Status |
|----------|--------|
| Separate OAuth client from sign-in | ✅ (isolation of scopes) |
| Minimal scope (`gmail.readonly` only) | ✅ |
| Tokens encrypted at rest (`GMAIL_TOKEN_ENCRYPTION_KEY`, AES-256-GCM) | ✅ |
| Tokens stored server-side only (never in browser) | ✅ |
| State parameter used | ✅ |
| Token refresh handled server-side | ✅ |

### Risk: Token Compromise

If `GMAIL_TOKEN_ENCRYPTION_KEY` is compromised, stored tokens could be decrypted. However:

- `gmail.readonly` scope means tokens can only read email, not modify it  
- Tokens are user-revocable via Google Account security settings  
- The app has no mechanism to exfiltrate token values via API  

---

## 3. MCP OAuth 2.1 (Claude Desktop Integration)

**Purpose:** Allow Claude Desktop (and other MCP clients) to authenticate as the user  
**Scope:** Custom MCP scopes (`transactions:read`, `transactions:write`, etc.)  
**Standard:** OAuth 2.1 with PKCE (RFC 9700)  

### Endpoints

| Endpoint | Purpose |
|----------|---------|
| `/.well-known/oauth-authorization-server` | OAuth server metadata discovery |
| `/oauth/register` | Dynamic Client Registration (RFC 7591) |
| `/oauth/authorize` | Authorization endpoint (user consent) |
| `/oauth/token` | Token exchange endpoint |

### Dynamic Client Registration (Post-Remediation)

**Pre-remediation issue:** `redirect_uri` validation accepted any URI scheme including `javascript:` and `data:`, enabling open redirect attacks.

**Fix applied:**

```typescript
const uri = new URL(redirectUri);
const isAllowed = 
  uri.protocol === "https:" ||
  (uri.protocol === "http:" && uri.hostname === "localhost");
if (!isAllowed) return Response.json({ error: "invalid_redirect_uri" }, { status: 400 });
```

Accepted schemes:
- `https://*` — any HTTPS URI ✅  
- `http://localhost:*` — local development ✅  
- All other schemes (`javascript:`, `data:`, `http://evil.com`) → 400 ✅  

### Security Properties

| Property | Status |
|----------|--------|
| PKCE required (code_verifier validation) | ✅ |
| State parameter validated | ✅ |
| redirect_uri validated (post-remediation) | ✅ |
| Short-lived authorization codes (single-use) | ✅ |
| Access tokens scoped per client registration | ✅ |
| Token stored hashed in `mcp_oauth_tokens` | ✅ |
| Scope enforcement via `requireScope(ctx, scope)` | ✅ |

### Token Lifecycle

1. Authorization code expires in 5 minutes  
2. Access token stored in `mcp_oauth_tokens` table  
3. Token identifies the user via `user_id` foreign key  
4. Each tool call checks: `resolveMcpAuthContextFromToken` → `requireScope(ctx, scope)`  

---

## Open Redirect Prevention Summary

All three OAuth flows now validate redirect URIs before issuing tokens or performing redirects:

| Flow | Validation method |
|------|-----------------|
| Google Sign-In | Registered URIs in Google Cloud Console |
| Gmail OAuth | Registered URI in Google Cloud Console |
| MCP OAuth | Application-layer `https://` / `http://localhost` allowlist |
