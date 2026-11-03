# Spencare — Local Development Handoff

**Prepared:** 2026-11-03  
**Reason:** Cloud development credits exhausted; transitioning to local environment  
**Branch:** `claude/bold-goodall-y9bza8`  
**HEAD commit:** `a8a8acf` — `docs(security): add Production Security Readiness Gate report`  
**Remote:** `https://github.com/santhoshshanmugavel/spencare`

---

## Repository State

| Property | Value |
|---|---|
| Branch | `claude/bold-goodall-y9bza8` |
| HEAD | `a8a8acf` |
| Working tree | Clean |
| Uncommitted changes | None |
| Stashed changes | None |
| Unfinished cloud work | None |
| Security docs committed | 19 files in `docs/security/` |

All security remediation work is committed and pushed. Nothing is in progress.

---

## 1. Prerequisites

### Node.js

```
>=20 required; 22.x recommended (matches Vercel production)
```

Check: `node --version`  
Install via [nvm](https://github.com/nvm-sh/nvm): `nvm install 22 && nvm use 22`

### pnpm

```
10.20.0 (exact — enforced by packageManager field in package.json)
```

Install: `npm install -g pnpm@10.20.0`  
Check: `pnpm --version`

### Supabase CLI

Required for local database.

```bash
npm install -g supabase
supabase --version   # expect >=1.200
```

### Docker

Required by Supabase CLI local stack.  
Install via [Docker Desktop](https://www.docker.com/products/docker-desktop/) or Docker Engine.  
Check: `docker info`

---

## 2. Repository Setup

```bash
git clone https://github.com/santhoshshanmugavel/spencare.git
cd spencare
git checkout claude/bold-goodall-y9bza8
pnpm install
```

---

## 3. Environment Variables

Copy the example file and fill in real values:

```bash
cp apps/web/.env.example apps/web/.env.local
```

### Public (safe in browser bundle)

| Variable | Purpose |
|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | Supabase project URL (local: `http://127.0.0.1:54321`) |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Supabase publishable key — printed by `supabase start` |
| `NEXT_PUBLIC_CLARITY_PROJECT_ID` | Microsoft Clarity analytics ID (optional for local dev) |

### Server-Only Secrets (never `NEXT_PUBLIC_`, never commit)

| Variable | Purpose | How to generate |
|---|---|---|
| `SUPABASE_SERVICE_ROLE_KEY` | Bypasses RLS — server-side only | Printed by `supabase start` |
| `TOTP_ENCRYPTION_KEY` | AES-256-GCM for TOTP secrets | `openssl rand -hex 32` |
| `AI_PROVIDER_ENCRYPTION_KEY` | AES-256-GCM for user AI keys | `openssl rand -hex 32` |
| `GMAIL_TOKEN_ENCRYPTION_KEY` | AES-256-GCM for Gmail OAuth tokens | `openssl rand -hex 32` |
| `CHANNEL_ENCRYPTION_KEY` | AES-256-GCM for Telegram/Slack creds | `openssl rand -hex 32` |
| `GMAIL_OAUTH_CLIENT_ID` | Google Cloud OAuth — Gmail ingestion | Google Cloud Console |
| `GMAIL_OAUTH_CLIENT_SECRET` | Google Cloud OAuth — Gmail ingestion | Google Cloud Console |
| `SUPABASE_AUTH_EXTERNAL_GOOGLE_CLIENT_ID` | Google Sign-In via Supabase | Google Cloud Console |
| `SUPABASE_AUTH_EXTERNAL_GOOGLE_SECRET` | Google Sign-In via Supabase | Google Cloud Console |
| `CRON_SECRET` | Bearer token for Vercel cron jobs | `openssl rand -hex 32` |
| `TELEGRAM_BOT_TOKEN` | Telegram `@Spencare_bot` token | @BotFather |
| `TELEGRAM_BOT_USERNAME` | Bot username without @ | `Spencare_bot` |
| `TELEGRAM_WEBHOOK_SECRET` | Validates Telegram webhook payloads | `openssl rand -hex 32` |
| `RESEND_API_KEY` | Email delivery (currently disabled by flag) | resend.com |
| `NOTIFICATION_FROM_EMAIL` | Sender email for notifications | Your verified Resend domain |
| `NOTIFICATION_FROM_NAME` | Sender display name | e.g. `Spencare` |
| `GEMINI_MODEL` | Optional Gemini model override | Leave blank to use default |

> **No platform AI key exists.** There is deliberately no `ANTHROPIC_API_KEY` or `OPENAI_API_KEY` — each user supplies their own key via Settings → AI.

> **Google Sign-In note:** `SUPABASE_AUTH_EXTERNAL_GOOGLE_CLIENT_ID` and `SUPABASE_AUTH_EXTERNAL_GOOGLE_SECRET` must be `export`ed in the shell **before** running `supabase start` (see comments in `.env.example`). They are read by the Supabase CLI process, not by the Next.js app.

---

## 4. Local Database Setup

```bash
# Start the local Supabase stack (requires Docker)
supabase start

# Apply all migrations to the local database
supabase db push

# The CLI prints NEXT_PUBLIC_SUPABASE_URL, NEXT_PUBLIC_SUPABASE_ANON_KEY,
# and SUPABASE_SERVICE_ROLE_KEY — copy these into apps/web/.env.local
```

### Supabase configuration

| Property | Value |
|---|---|
| Production project ref | `wjaxxoselhlbjrtuhqlq` |
| Production region | `ap-southeast-2` (Sydney) |
| Local URL | `http://127.0.0.1:54321` |
| Local studio | `http://127.0.0.1:54323` |
| Config file | `supabase/config.toml` |
| Migrations | `supabase/migrations/` (apply in chronological order) |

To link to the production project for `supabase db push --linked`:

```bash
supabase login                          # authenticate with your Supabase account
supabase link --project-ref wjaxxoselhlbjrtuhqlq
```

---

## 5. Running the Application

```bash
# From repo root — runs all packages via Turborepo
pnpm dev

# Or just the web app
pnpm --filter @spencare/web dev
```

App available at `http://localhost:3000`.

---

## 6. Running Tests

```bash
# All packages
pnpm test

# Web app only (recommended for iterating)
pnpm --filter @spencare/web exec vitest run --run

# Specific test file
pnpm --filter @spencare/web exec vitest run --run app/api/mobile/__tests__/cross-user-isolation.test.ts

# Watch mode
pnpm --filter @spencare/web exec vitest
```

Expected: **1276 tests, 110 files, 0 failures.**

---

## 7. TypeScript Check

```bash
pnpm --filter @spencare/web exec tsc --noEmit
```

**Expected:** 12 pre-existing errors of the form `Cannot find name 'PageProps'` — these are generated by Next.js at build time and are not security-relevant. No additional errors should appear.

---

## 8. Production Build

```bash
pnpm --filter @spencare/web build
# or
cd apps/web && npx next build
```

Expected: successful build with no errors.

---

## 9. Current Branch and Commit Summary

```
Branch:  claude/bold-goodall-y9bza8
HEAD:    a8a8acf  docs(security): add Production Security Readiness Gate report
```

### Security commits on this branch (chronological)

| Hash | Summary |
|---|---|
| `539e56f` | Rate limiting for Spensa AI; mask error messages |
| `5f18e52` | Mask user email in notification test log |
| `5fe6ce8` | Privacy Mode on mobile transactions endpoint |
| `b3b284c` | MOBILE_DATA rate limiting — initial mobile endpoints |
| `a197588` | MOBILE_DATA rate limiting — remaining mobile endpoints |
| `8f92dcc` | redirect_uri validation in OAuth DCR endpoint |
| `b262b15` | Complete MOBILE_DATA rate limiting + regression tests |
| `d2a60df` | Privacy Mode — mobile accounts, goals, dashboard |
| `7954faf` | Fix Privacy Mode masking in mobile dashboard |
| `8b47dfc` | Security engagement documentation (initial) |
| `9964c58` | TypeScript error fixes from security changes |
| `884fdf7` | Test mock stubs — checkRateLimit/RATE_LIMITS |
| `3f4780d` | Test mock gaps — .from() chain + resetAllMocks |
| `694d640` | MOBILE_DATA rate limiting — vehicle sub-routes; Privacy Mode — bills/budgets/upcoming |
| `1298553` | Test .from() chain for budgets and upcoming |
| `6238f27` | Test stubs for ai-provider and fuel-entries |
| `eab4004` | Update INDEPENDENT_SECURITY_VERIFICATION |
| `083ed8d` | Update verification report with final test results |
| `a8a8acf` | Production Security Readiness Gate report |

---

## 10. Outstanding Security Blockers

**The branch is NOT approved for production deployment until these are resolved.**

### BLOCKER 1 — DEP-1 (CRITICAL): Next.js RCE vulnerabilities

Three unauthenticated Remote Code Execution CVEs exist in Next.js 16.3.2 (the currently installed version). All three are fixed in `>=16.3.6`.

**File to change:** `apps/web/package.json`

```json
// Change:
"next": "^16.3.2"
// To:
"next": "^16.3.6"
```

**Then:**
```bash
pnpm install
pnpm --filter @spencare/web build
pnpm --filter @spencare/web exec vitest run --run
```

CVEs: GHSA-p293-qw3h-jr36, GHSA-2xp9-vwfh-vxw4, GHSA-vcvr-r3jv-pc5j

---

### BLOCKER 2 — DB-1 (CRITICAL): SECURITY DEFINER search_path not pinned in production

Migration `supabase/migrations/20260928000005_pin_search_path_security_definer_functions.sql` was written to pin `search_path` on 19 SECURITY DEFINER functions that perform financial writes. The migration file contains the comment:

> *"This migration is local only. It has not been applied to production."*

All 19 functions in the live Supabase database currently run with a mutable `search_path`, which is a privilege-escalation vector.

**Fix:** Apply this migration to the production Supabase project before any deployment.

```bash
# Via Supabase CLI (requires supabase login + supabase link)
supabase db push --linked

# Or apply the specific migration file via Supabase dashboard SQL editor
# File: supabase/migrations/20260928000005_pin_search_path_security_definer_functions.sql
```

**After applying:** Confirm via Supabase dashboard → Database → Functions that each function's definition now includes `SET search_path = public, pg_temp`.

---

### Non-Blocking (address before mobile API public release)

| ID | Severity | File | Finding |
|---|---|---|---|
| PM-1 | MEDIUM | `apps/web/app/api/mobile/vehicles/[id]/route.ts` | `total_fuel_cost_minor`, `total_other_cost_minor`, `total_cost_minor` not masked when Privacy Mode enabled |
| PM-2 | MEDIUM | `apps/web/app/api/mobile/vehicles/[id]/fuel-entries/route.ts` | `total_cost_minor` not masked when Privacy Mode enabled |
| PM-3 | MEDIUM | `apps/web/app/api/mobile/vehicles/[id]/expenses/route.ts` | `amount_minor` not masked when Privacy Mode enabled |
| RL-1 | MEDIUM | `apps/web/app/api/mobile/auth/refresh/route.ts` | No rate limiting — stolen refresh tokens can be replayed without limit |
| RL-2 | LOW | `apps/web/app/api/mobile/auth/sign-out/route.ts` | No rate limiting |
| SH-1 | NOT VERIFIED | `apps/web/next.config.ts` | Security headers (CSP, HSTS, X-Frame-Options) absent from code-tracked config — confirm or add |
| DEP-2 | HIGH | Transitive: `apps/web > next > sharp > node-tar` | node-tar arbitrary file write (GHSA-rgj7-g3m4-5g8c) — mitigated by upgrading Next.js for DEP-1 |

**Pattern for PM-1/PM-2/PM-3 fix** — match the existing pattern in `apps/web/app/api/mobile/accounts/route.ts`:
```typescript
const { data: profileRow } = await ctx.supabase
  .from("profiles").select("privacy_mode").eq("id", ctx.userId).maybeSingle();
const privacyMode = profileRow?.privacy_mode === true;
// then in the response map:
total_cost_minor: privacyMode ? 0 : row.total_cost_minor,
```

**Pattern for RL-1/RL-2 fix** — match the existing pattern in other auth routes:
```typescript
const svc = createServiceRoleSupabaseClient();
if (!await checkRateLimit(svc, `mobile_refresh:${userId}`, RATE_LIMITS.LOGIN).catch(() => true))
  return Response.json({ error: "Too many requests." }, { status: 429 });
```

---

## 11. Security Documentation

All 19 files committed in `docs/security/`:

| File | Contents |
|---|---|
| `PRODUCTION_SECURITY_READINESS_GATE.md` | **Final gate — read this first** |
| `INDEPENDENT_SECURITY_VERIFICATION.md` | Phase 1+2 independent verification |
| `SECURITY_ENGAGEMENT_SUMMARY.md` | Overall engagement summary |
| `VULNERABILITY_REGISTER.md` | All findings with status |
| `VULNERABILITY_REMEDIATION.md` | Remediation evidence per finding |
| `SECURITY_FINDINGS.md` | Detailed finding descriptions |
| `AUTHENTICATION_ARCHITECTURE.md` | Auth flow documentation |
| `AUTHORIZATION_MATRIX.md` | Resource-level authorization matrix |
| `CROSS_TENANT_ISOLATION.md` | Isolation model and evidence |
| `DATABASE_RLS_AUDIT.md` | RLS policy audit |
| `PRIVACY_MODE_AUDIT.md` | Privacy Mode enforcement coverage |
| `PII_PRIVACY_AUDIT.md` | PII data flow audit |
| `RATE_LIMITING_COVERAGE.md` | Rate limit inventory |
| `MCP_SECURITY_AUDIT.md` | MCP/OAuth 2.1 security |
| `OAUTH_SECURITY.md` | OAuth flow security |
| `NOTIFICATION_SECURITY.md` | Notification channel security |
| `FILE_ATTACHMENT_SECURITY.md` | File/document security |
| `SECRET_MANAGEMENT.md` | Secret handling review |
| `SECURITY_TEST_RESULTS.md` | Test execution results |

---

## 12. Recommended Next Steps

In priority order:

1. **Resolve BLOCKER 1 (DEP-1):** Upgrade Next.js to `>=16.3.6`. Takes ~15 minutes. Run build + tests to confirm.

2. **Resolve BLOCKER 2 (DB-1):** Apply the search_path migration to production Supabase. Requires Supabase access token and `supabase link`.

3. **Confirm SH-1 (security headers):** Run `curl -sI https://spencare.vercel.app` and verify `X-Frame-Options`, `X-Content-Type-Options`, and `Strict-Transport-Security` are present. If absent, add to `apps/web/next.config.ts`.

4. **Fix PM-1/PM-2/PM-3 (vehicle Privacy Mode):** Three-route change, ~30 minutes. Add the same `privacy_mode` masking that accounts/transactions/goals/bills/budgets already have.

5. **Fix RL-1/RL-2 (auth/refresh and sign-out rate limiting):** Two-route change, ~20 minutes.

6. **Open a PR:** `claude/bold-goodall-y9bza8` → `main`. All 19 security commits and 1276 tests are ready.

---

## 13. Monorepo Quick Reference

| Command | Purpose |
|---|---|
| `pnpm install` | Install all dependencies |
| `pnpm dev` | Start all apps in dev mode |
| `pnpm build` | Build all packages |
| `pnpm test` | Run all tests |
| `pnpm --filter @spencare/web dev` | Start web app only |
| `pnpm --filter @spencare/web build` | Build web app only |
| `pnpm --filter @spencare/web exec vitest run --run` | Run web tests |
| `pnpm --filter @spencare/web exec tsc --noEmit` | Type-check web app |
| `supabase start` | Start local Supabase stack |
| `supabase db push` | Apply all migrations locally |
| `supabase stop` | Stop local Supabase stack |
| `supabase studio` | Open local database UI |

---

*Prepared by Claude Code cloud session on 2026-11-03. All security work committed to `claude/bold-goodall-y9bza8`. No production systems were modified during handoff preparation.*
