# Secret Management

**Audit:** Spencare Phase-25 Enterprise Security Audit  
**Date:** 2026-11-03

---

## Secret Storage

### Production Secrets

All production secrets are stored in **Vercel encrypted environment variables**:

```bash
# Pattern for adding secrets (never paste values in chat)
pbpaste | npx vercel env add VAR_NAME production --scope spencare
```

Secrets are never committed to git. The only tracked env file is `apps/web/.env.example` which contains placeholder values only.

### pg_cron Secrets

Secrets needed by pg_cron (which runs inside PostgreSQL) are stored in **Supabase Vault** (`pgvault` extension). The `supabase_cron_secret` is read at runtime via:

```sql
SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'supabase_cron_secret'
```

This means the secret never appears in migration SQL files.

### Local Development

Developers use `.env.local` (gitignored). The `.env.example` documents required variables with placeholder values.

---

## Secret Classification

### Public (NEXT_PUBLIC_ prefix — safe to expose in browser bundles)

| Variable | Purpose |
|----------|---------|
| `NEXT_PUBLIC_SUPABASE_URL` | Supabase project URL |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Supabase publishable key (RLS protects all data) |
| `NEXT_PUBLIC_CLARITY_PROJECT_ID` | Microsoft Clarity analytics |

`NEXT_PUBLIC_` variables are embedded in the client-side JavaScript bundle. They are **not secrets** — Supabase RLS ensures the anon key alone cannot access any user data without a valid session.

### Server-Only (MUST NOT have NEXT_PUBLIC_ prefix)

| Variable | Risk if leaked |
|----------|---------------|
| `SUPABASE_SERVICE_ROLE_KEY` | Full database access, bypasses RLS |
| `TOTP_ENCRYPTION_KEY` | Decrypt all users' TOTP secrets |
| `AI_PROVIDER_ENCRYPTION_KEY` | Decrypt all users' AI API keys |
| `GMAIL_TOKEN_ENCRYPTION_KEY` | Decrypt all users' Gmail OAuth tokens |
| `CHANNEL_ENCRYPTION_KEY` | Decrypt Telegram/Slack channel credentials |
| `GMAIL_OAUTH_CLIENT_ID/SECRET` | Impersonate app for Gmail OAuth |
| `CRON_SECRET` | Trigger cron jobs without Vercel |
| `SUPABASE_CRON_SECRET` | Trigger daily summary without pg_cron |
| `TELEGRAM_BOT_TOKEN` | Send/receive messages as the bot |
| `TELEGRAM_WEBHOOK_SECRET` | Forge Telegram webhook requests |
| `RESEND_API_KEY` | Send email as the app |

---

## Secret Usage Rules

1. **Never `NEXT_PUBLIC_` a secret** — would bundle it client-side  
2. **Never commit** `.env.local`, `.env.*.local`, or real secret values  
3. **Never log** secret values (including partial values — P2-2 was `slice(0,8)` of service role key)  
4. **Never print** secret values in terminal output during debugging  
5. **Never ask** users to paste secret values into chat  
6. **Service-role client** created only in server-side code: Server Actions, Route Handlers, cron endpoints — never in RSC that could be accidentally client-rendered  

---

## Encryption at Rest

User-owned secrets are encrypted before storage in the database using AES-256-GCM:

| Data | Key | Table |
|------|-----|-------|
| TOTP secrets | `TOTP_ENCRYPTION_KEY` | `security_settings.totp_secret` |
| AI provider API keys | `AI_PROVIDER_ENCRYPTION_KEY` | `ai_provider_credentials.encrypted_key` |
| Gmail OAuth tokens | `GMAIL_TOKEN_ENCRYPTION_KEY` | `gmail_connections.encrypted_tokens` |
| Telegram channel token | `CHANNEL_ENCRYPTION_KEY` | `channel_connections.encrypted_credentials` |

Encryption is performed in `packages/domain/infra/` repository layer before values are persisted.

---

## `.mcp.json` (Tracked in Git)

The repo root `.mcp.json` configures Claude Code's Supabase MCP integration. It contains **only the Supabase project URL** with a `features` query parameter — not service-role credentials. This is safe to track.

---

## Vercel Environment Variable Audit

The `SUPABASE_SERVICE_ROLE_KEY` environment variable:
- Has no `NEXT_PUBLIC_` prefix ✅  
- Is accessed only via `process.env.SUPABASE_SERVICE_ROLE_KEY` in server-side code ✅  
- Is never passed to `createClient` calls made in Client Components ✅  
- Is never returned from any API route in a response body ✅  

Post-remediation P2-2: The one location that logged a partial value (8 chars) in `instrumentation.ts` has been removed.

---

## Security Properties

| Property | Status |
|----------|--------|
| All secrets in Vercel encrypted env (not in git) | ✅ |
| pg_cron secrets in Supabase Vault (not in SQL) | ✅ |
| No NEXT_PUBLIC_ prefix on server secrets | ✅ |
| User data encrypted at rest (AES-256-GCM) | ✅ |
| No secret values logged (post-remediation) | ✅ |
| .env.example contains only placeholders | ✅ |
