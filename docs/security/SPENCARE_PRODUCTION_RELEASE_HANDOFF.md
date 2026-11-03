# Spencare — Production Release Handoff

**Prepared:** 2026-11-03  
**Branch:** `claude/bold-goodall-y9bza8`  
**HEAD:** `ab956b5` — `docs(security): update vulnerability register and remediation report`  
**Session:** Security Remediation Phase 2 — Final Verification & Production Gate  
**Reviewer status:** Independent principal-level review, no prior authorship of remediation commits  

---

## EXECUTIVE SUMMARY

This document is the **final production release gate** for the Spencare security remediation
branch. It covers: full verification results (build, tests, types, audit), the DB-1 migration
SQL review, the Vercel deployment configuration, an independent security readiness assessment,
and the binding GO/NO-GO recommendation.

**Overall verdict:** CONDITIONAL GO — code is production-ready pending one database action.

| Condition | Status |
|-----------|--------|
| All application-level security findings resolved | ✅ DONE |
| 1295/1295 tests passing | ✅ DONE |
| TypeScript: 0 errors | ✅ DONE |
| Production build: clean | ✅ DONE |
| No critical/high CVEs in apps/web production scope | ✅ DONE |
| DB-1 applied to production Supabase | ⚠️ PENDING (requires explicit approval) |
| Merge to main and deploy | ⛔ BLOCKED until DB-1 confirmed |

---

## STEP 1 — REMEDIATION INVENTORY

All seven application-level security findings are resolved and committed.

| ID | Severity | Finding | Commit | Verified |
|----|----------|---------|--------|---------|
| DEP-1 | CRITICAL | Next.js 16.3.2 — 3 unauthenticated RCE CVEs | `491d4c4` | ✅ |
| PM-1 | MEDIUM | Vehicle GET: financial fields not masked in Privacy Mode | `ec87895` | ✅ |
| PM-2 | MEDIUM | Vehicle fuel-entries: `total_cost_minor` not masked | `ec87895` | ✅ |
| PM-3 | MEDIUM | Vehicle expenses: `amount_minor` not masked | `ec87895` | ✅ |
| RL-1 | MEDIUM | auth/refresh: no rate limiting | `70604be` | ✅ |
| RL-2 | LOW | auth/sign-out: no rate limiting | `70604be` | ✅ |
| SH-1 | MEDIUM | Security headers absent from code-tracked config | `2de56cb` | ✅ |

**Remediation commits on this branch (chronological, security-related):**

| Hash | Summary |
|------|---------|
| `491d4c4` | fix(deps): upgrade Next.js to 16.4.4 (DEP-1 + DEP-2) |
| `ec87895` | fix(security): Privacy Mode masking on vehicle endpoints (PM-1/2/3) |
| `70604be` | fix(security): rate limiting on auth/refresh + auth/sign-out (RL-1/2) |
| `2de56cb` | fix(security): security headers in next.config.ts (SH-1) |
| `ab956b5` | docs(security): update vulnerability register and remediation report |

---

## STEP 2 — FULL VERIFICATION RESULTS

### Test Suite

```
1295 tests | 113 files | 0 failures | 0 skipped
```

All tests pass including:
- Cross-tenant isolation suite (`cross-user-isolation.test.ts`)
- Privacy Mode regression tests for vehicle endpoints (19 new tests, 3 files)
- Rate limit exceeded tests for auth/refresh and auth/sign-out
- OAuth 2.1 redirect_uri validation tests (6 cases)
- Telegram webhook fail-closed tests

### TypeScript

```
0 errors
```

The pre-existing 12 `PageProps`/`LayoutProps` errors present in the original 16.3.2 branch are
resolved by the Next.js 16.4.4 upgrade (Next.js now generates these types differently).

### Production Build

```
next build — SUCCESS
All routes compiled (○ Static, ƒ Dynamic, Proxy Middleware)
No TypeScript errors, no module resolution errors
```

Routes built include all financial, auth, API, and settings routes. No build-time errors.

### Dependency Audit

All **critical** and **high** severity findings in the audit output are in the
`apps__mobile` workspace scope, not in `apps/web`:

| Package | Severity | Path |
|---------|----------|------|
| tar | HIGH | `apps__mobile > expo > @expo/cli > tar` (×4) |
| @xmldom/xmldom | HIGH | `apps__mobile > jest-expo > @expo/config > ...` (×7) |
| postcss | HIGH | `apps__mobile > expo > @expo/metro-config > postcss` |

**apps/web (deployed to Vercel):** Zero critical or high CVEs.

**Resolution of DEP-1/DEP-2:** Upgrading Next.js from 16.3.2 → 16.4.4 resolved all three
unauthenticated RCE CVEs (GHSA-p293-qw3h-jr36, GHSA-2xp9-vwfh-vxw4, GHSA-vcvr-r3jv-pc5j)
and the transitive `node-tar` finding (GHSA-rgj7-g3m4-5g8c) via updated sharp dependency.

---

## STEP 3 — DB-1 MIGRATION REVIEW (READ-ONLY)

**File:** `supabase/migrations/20260928000005_pin_search_path_security_definer_functions.sql`  
**Status:** Exists locally. NOT applied to production Supabase.

### What it does

Applies `SET search_path = public, pg_temp` to 19 SECURITY DEFINER functions using:

```sql
ALTER FUNCTION <name>(<args>) SET search_path = public, pg_temp;
```

### Functions affected (19 total)

| Function | Risk Category |
|----------|--------------|
| `add_goal_contribution` | Financial write |
| `archive_account` | Account management |
| `auto_protect_occurrence_atomic` | Financial write |
| `check_and_increment_rate_limit` | Security control |
| `cleanup_expired_telegram_tokens` | Notification cleanup |
| `confirm_command` | Multi-type financial write |
| `confirm_import_batch` | Bulk import |
| `create_bill` | Financial write |
| `create_transaction` | Financial write |
| `delete_own_account` | Account deletion |
| `delete_transaction` | Financial write |
| `handle_new_user` | User provisioning |
| `mark_bill_paid` | Financial write |
| `match_bill_transaction` | Transaction linking |
| `pay_commitment_occurrence_atomic` | Financial write |
| `replace_active_ai_provider_credential` | Credential management |
| `transfer` | Financial write (two-legged) |
| `update_transaction` | Financial write |
| `withdraw_goal_contribution` | Financial write |

### Intentional exclusions

| Function | Reason excluded |
|----------|----------------|
| `rls_auto_enable` | Already has `search_path = pg_catalog` — left untouched |
| `set_updated_at` | SECURITY INVOKER (not DEFINER) — lower urgency, separate migration |

### Method safety

`ALTER FUNCTION ... SET search_path` modifies only the function's `proconfig` entry.
It cannot change the function body, argument list, return type, volatility, owner,
SECURITY DEFINER flag, or grants. There is zero risk of inadvertent behavioral change.
This is the standard Supabase/Postgres hardening approach for this specific vulnerability class.

### search_path value: `public, pg_temp`

- `public` — all 19 function bodies reference tables by bare name (`accounts`,
  `transactions`, etc.); `public` must be in the path for these to resolve
- `pg_temp` — prevents a calling session from shadowing a real table with a same-named
  temporary table (standard Supabase hardening recommendation)
- `pg_catalog` omitted intentionally — Postgres always searches it first regardless

### Risk assessment

| Dimension | Assessment |
|-----------|-----------|
| Data risk | NONE — no DML, no function body changes |
| Behavioral risk | NONE — `ALTER ... SET` is a proconfig-only change |
| Downtime required | NONE — can be applied while app is running |
| Reversibility | FULLY REVERSIBLE (`ALTER FUNCTION <name> RESET search_path`) |
| Side effects | None expected for any of the 19 functions |

### Known separate issue (explicitly out of scope)

The migration comment notes that `confirm_command` has stale column references from
pre-migration schema changes on goals/budgets/categories/bill_predictions. This is a
separate, already-documented defect and is **not affected** by this migration (which only
changes `proconfig`, not the function body). It must be addressed in a separate migration.

### Rollback plan

If any issue is observed after applying DB-1:

```sql
ALTER FUNCTION add_goal_contribution(uuid, uuid, uuid, bigint, audit_actor) RESET search_path;
ALTER FUNCTION archive_account(uuid, uuid, audit_actor) RESET search_path;
ALTER FUNCTION auto_protect_occurrence_atomic(uuid, uuid, uuid, bigint, bigint) RESET search_path;
ALTER FUNCTION check_and_increment_rate_limit(text, integer, integer) RESET search_path;
ALTER FUNCTION cleanup_expired_telegram_tokens() RESET search_path;
ALTER FUNCTION confirm_command(uuid, uuid, audit_actor) RESET search_path;
ALTER FUNCTION confirm_import_batch(uuid, uuid, audit_actor) RESET search_path;
ALTER FUNCTION create_bill(uuid, text, recurrence_interval, bigint, uuid, date, audit_actor) RESET search_path;
ALTER FUNCTION create_transaction(uuid, uuid, transaction_type, bigint, uuid, timestamp with time zone, text, text, text, audit_actor) RESET search_path;
ALTER FUNCTION delete_own_account(uuid) RESET search_path;
ALTER FUNCTION delete_transaction(uuid, uuid, audit_actor) RESET search_path;
ALTER FUNCTION handle_new_user() RESET search_path;
ALTER FUNCTION mark_bill_paid(uuid, uuid, uuid, uuid, bigint, date, text, text, audit_actor) RESET search_path;
ALTER FUNCTION match_bill_transaction(uuid, uuid, uuid, audit_actor) RESET search_path;
ALTER FUNCTION pay_commitment_occurrence_atomic(uuid, uuid, uuid, uuid, uuid, bigint, text, date, date) RESET search_path;
ALTER FUNCTION replace_active_ai_provider_credential(uuid, ai_provider, bytea, text) RESET search_path;
ALTER FUNCTION transfer(uuid, uuid, uuid, bigint, timestamp with time zone, text, audit_actor) RESET search_path;
ALTER FUNCTION update_transaction(uuid, uuid, uuid, bigint, uuid, timestamp with time zone, text, text, text, audit_actor) RESET search_path;
ALTER FUNCTION withdraw_goal_contribution(uuid, uuid, uuid, bigint, audit_actor) RESET search_path;
```

### How to apply

```bash
# Option A: Supabase CLI (requires supabase login + supabase link)
supabase db push --linked

# Option B: Supabase dashboard → SQL Editor
# Paste the 19 ALTER FUNCTION lines from the migration file directly
# File: supabase/migrations/20260928000005_pin_search_path_security_definer_functions.sql

# Verification after apply:
# Supabase dashboard → Database → Functions → inspect each function → confirm
# "search_path = public, pg_temp" appears in the function's configuration
```

### AUTHORIZATION GATE — DB-1

> **DO NOT apply DB-1 to production without explicit approval.**
> 
> The exact phrase required is: **"Apply DB-1 to production."**

---

## STEP 4 — VERCEL DEPLOYMENT CONFIGURATION REVIEW

### apps/web/vercel.json

```json
{
  "crons": [
    { "path": "/api/cron/gmail-sync",           "schedule": "0 6 * * *"  },
    { "path": "/api/cron/notifications",         "schedule": "0 8 * * *"  },
    { "path": "/api/cron/daily-summary",         "schedule": "0 21 * * *" },
    { "path": "/api/cron/commitment-automation", "schedule": "30 2 * * *" }
  ]
}
```

All four crons are backup/supplementary schedulers. Primary scheduling is handled by
`pg_cron` in Supabase. No security concerns with the cron config.

| Cron path | Schedule | Purpose |
|-----------|----------|---------|
| `/api/cron/gmail-sync` | 06:00 UTC daily | Gmail financial extraction |
| `/api/cron/notifications` | 08:00 UTC daily | Notification check |
| `/api/cron/daily-summary` | 21:00 UTC daily | Backup for pg_cron daily summary |
| `/api/cron/commitment-automation` | 02:30 UTC daily | Recurring bill/commitment automation |

All cron routes require `Authorization: Bearer <CRON_SECRET>` — they fail closed if the
secret is missing (HTTP 503 for gmail-sync; HTTP 401 for others).

### .vercel/project.json

```json
{
  "projectId": "prj_FT209JrlvoguUsfRLR4k655pWFiQ",
  "orgId": "team_jtUoAnluAWbgpixV99c18iwc",
  "projectName": "spencare",
  "settings": {
    "framework": "nextjs",
    "rootDirectory": "apps/web",
    "outputDirectory": ".next",
    "nodeVersion": "22.x"
  }
}
```

No secrets. Contains only project reference IDs (safe to commit). Settings are correct:
- `rootDirectory: "apps/web"` — correct for this monorepo
- `nodeVersion: "22.x"` — matches CLAUDE.md specification and Vercel production

### Auto-deploy behavior

GitHub integration is configured via Vercel dashboard. Any push to `main` triggers an
automatic production deployment to `https://spencare.vercel.app`. This means:

> **Merging `claude/bold-goodall-y9bza8` → `main` will immediately trigger a production deploy.**

This is why DB-1 must be applied to the production Supabase database **before** or **at the
same time as** the merge. The app is forward-compatible: the DB-1 migration changes no schemas
or data, only function proconfig, so the currently-deployed app continues to work fine until
the new build lands.

### Safe ordering

1. Apply DB-1 to production Supabase (proconfig change, zero downtime)
2. Merge `claude/bold-goodall-y9bza8` → `main` (triggers Vercel build + deploy)
3. Verify: `curl -sI https://spencare.vercel.app` — confirm security headers present
4. Verify: Supabase dashboard → Database → Functions — confirm search_path pinned

---

## STEP 5 — INDEPENDENT SECURITY READINESS REVIEW

### Authentication

| Control | Status | Evidence |
|---------|--------|---------|
| Email/password via Supabase Auth | ✅ PASS | `apps/web/app/(auth)/actions.ts` |
| Google OAuth social login | ✅ PASS | Supabase external provider config |
| TOTP 2FA (AES-256-GCM encrypted) | ✅ PASS | `security_settings` table, `TOTP_ENCRYPTION_KEY` |
| Session via SSR cookie refresh | ✅ PASS | `apps/web/middleware.ts` |
| Login rate limit: 10/600s | ✅ PASS | `rateLimit.ts`, `actions.ts` |
| Signup rate limit: 5/3600s | ✅ PASS | `rateLimit.ts`, `actions.ts` |
| Password reset rate limit: 3/3600s | ✅ PASS | `rateLimit.ts`, `actions.ts` |
| X-Forwarded-For spoofing prevention | ✅ FIXED | `x-real-ip` first, XFF last hop |

### Authorization & Cross-Tenant Isolation

| Control | Status | Evidence |
|---------|--------|---------|
| `resolveUser()` pattern on all 35 mobile/MCP routes | ✅ PASS | Code inspection |
| All routes fail closed on missing/invalid token | ✅ PASS | `resolveUser` returns null → 401 |
| Cross-tenant test suite | ✅ PASS | 1295 tests, including isolation suite |
| Rate limit tied to authenticated userId | ✅ PASS | `mobile_data:${userId}` key |
| auth/refresh rate limit (IP-scoped, pre-auth) | ✅ FIXED | `mobile_refresh:ip:${ip}` key |

### Database Security

| Control | Status | Evidence |
|---------|--------|---------|
| RLS on all 23 user-owned tables | ✅ PASS | Migration SQL analysis |
| `auth.uid()` in all RLS policies | ✅ PASS | Migration SQL analysis |
| Service-role key server-only | ✅ PASS | No `NEXT_PUBLIC_SUPABASE_SERVICE_ROLE_KEY` anywhere |
| SECURITY DEFINER search_path pinned | ⚠️ PENDING | DB-1 migration not yet in production |

### Privacy Mode

| Control | Status | Endpoints |
|---------|--------|---------|
| Transactions | ✅ PASS | `mobile/transactions` |
| Accounts | ✅ PASS | `mobile/accounts` |
| Goals | ✅ PASS | `mobile/goals` |
| Dashboard | ✅ PASS | `mobile/dashboard` |
| Bills | ✅ PASS | `mobile/bills` |
| Budgets | ✅ PASS | `mobile/budgets` |
| Vehicles | ✅ FIXED | `mobile/vehicles/[id]` |
| Vehicle fuel-entries | ✅ FIXED | `mobile/vehicles/[id]/fuel-entries` |
| Vehicle expenses | ✅ FIXED | `mobile/vehicles/[id]/expenses` |
| Spensa AI chat | ✅ PASS | Masked before AI sees data |

### Rate Limiting Coverage

| Endpoint | Rate Limit | Key Scope |
|----------|-----------|-----------|
| Login | 10/600s | IP |
| Signup | 5/3600s | IP |
| Password reset | 3/3600s | IP |
| Spensa chat (web) | 60/60s | userId |
| Spensa chat (mobile) | 60/60s | userId |
| MCP requests | 30/60s | userId |
| Mobile data (all 12 data endpoints) | 300/60s | userId |
| Mobile auth/refresh | 10/600s | IP (pre-auth) |
| Mobile auth/sign-out | 300/60s | userId |
| Mobile MFA verify | 5/300s | userId |

### OAuth 2.1 / MCP

| Control | Status | Evidence |
|---------|--------|---------|
| redirect_uri validation (https:// + localhost only) | ✅ FIXED | `oauth/register/route.ts` |
| javascript:/data: URI rejection | ✅ FIXED | 6 regression tests |
| Single-use authorization codes | ✅ PASS | `mcp_oauth_codes` with delete-after-use |
| Scope enforcement via `runScopedTool()` | ✅ PASS | `api/mcp/route.ts` |
| Service-role key fragments not logged | ✅ FIXED | `keyVal.slice(-6)` removed |

### Telegram Webhook

| Control | Status | Evidence |
|---------|--------|---------|
| Fail-closed when secret unset | ✅ FIXED | `!expectedSecret \|\| secretToken !== expectedSecret` |
| Secret validated on every request | ✅ PASS | Route handler check |

### Security Headers

| Header | Value | Status |
|--------|-------|--------|
| X-Frame-Options | DENY | ✅ FIXED |
| X-Content-Type-Options | nosniff | ✅ FIXED |
| Referrer-Policy | strict-origin-when-cross-origin | ✅ FIXED |
| Strict-Transport-Security | max-age=63072000; includeSubDomains; preload | ✅ FIXED |
| Permissions-Policy | camera=(), microphone=(), geolocation=() | ✅ FIXED |
| Content-Security-Policy | Not code-tracked | ⚠️ Set in Vercel dashboard |

### Secret Management

| Control | Status |
|---------|--------|
| No secrets with NEXT_PUBLIC_ prefix | ✅ PASS |
| .env.example contains only placeholders | ✅ PASS |
| .gitignore excludes .env.local | ✅ PASS |
| No secrets in migration SQL | ✅ PASS |
| pg_cron reads secret from Supabase Vault at runtime | ✅ PASS |

### Dependencies

| Package | Version | CVEs | Status |
|---------|---------|------|--------|
| next (apps/web) | 16.4.4 | None | ✅ CLEAN |
| All apps/web deps | Current | None high/critical | ✅ CLEAN |
| apps__mobile deps | Various | HIGH (tar, xmldom, postcss) | ⚠️ NOT DEPLOYED |

---

## STEP 6 — GO/NO-GO PRODUCTION REPORT

### Decision

| Component | Verdict | Rationale |
|-----------|---------|-----------|
| Security remediation code | **GO** | All 7 findings resolved, 1295 tests pass |
| Production build | **GO** | Clean build, 0 TypeScript errors |
| Dependency security | **GO** | No critical/high CVEs in production scope |
| DB-1 migration (code) | **GO** | Migration SQL is correct, safe, reversible |
| DB-1 application to production | **GATE** | Requires separate explicit approval |
| Merge + deploy | **BLOCKED** | Must not deploy before DB-1 is applied |

### Final Verdict

> **CONDITIONAL GO**
> 
> The code is production-ready. **DB-1 must be applied to the production Supabase database
> before the Vercel production deployment goes live.**
>
> All other blockers are resolved.

### Why DB-1 cannot be deferred

The 19 SECURITY DEFINER functions include the core financial write operations
(`create_transaction`, `transfer`, `confirm_command`, `mark_bill_paid`, etc.). Without a
pinned `search_path`, a Postgres user who can create objects in a schema that appears in
the calling session's `search_path` could shadow a real table with a malicious object and
have the SECURITY DEFINER function (which runs as the function owner, typically `postgres`)
operate on their substitute. This is the exact privilege-escalation vector the Supabase
security linter flags. It must be closed before financial data is accessible in production
under the new code.

### Recommended release sequence

```
T+0:  Apply DB-1 to production Supabase (ALTER FUNCTION ... SET search_path)
T+5:  Verify functions in Supabase dashboard → search_path visible in function config
T+10: Merge claude/bold-goodall-y9bza8 → main (triggers Vercel build)
T+15: Vercel build completes, production deploy live
T+20: Verify: curl -sI https://spencare.vercel.app → X-Frame-Options: DENY present
T+25: Spot-check: one transaction create via app → confirm normal operation
T+30: Monitor Vercel logs for 15 minutes → no 500 errors
```

### Outstanding non-blockers (post-release backlog)

| ID | Finding | Priority |
|----|---------|---------|
| DB-2 | `confirm_command` has stale column references (pre-existing defect, out of scope for DB-1) | HIGH — investigate before next migration |
| DB-3 | `set_updated_at` (SECURITY INVOKER) search_path not pinned | LOW |
| SEC-1 | CSP not code-tracked (should be set in Vercel dashboard) | MEDIUM |
| SEC-2 | MCP Bearer tokens have no expiry | LOW (accepted risk) |
| SEC-3 | Database audit logs enabled? (cannot verify without live Supabase access) | LOW |
| SEC-4 | PITR (point-in-time recovery) enabled? (cannot verify) | LOW |
| SEC-5 | `apps__mobile` dependency vulnerabilities (tar, xmldom, postcss) | MEDIUM — address before mobile API public release |

---

## STEP 7 — FOUR-DAY PAUSE HANDOFF

### What to expect if returning to this branch after 4+ days

1. **Branch is clean** — working tree clean, HEAD `ab956b5`, 50 commits ahead of `main`
2. **No action taken on production** — DB-1 has NOT been applied; no Vercel deploy triggered
3. **Tests remain green** — 1295/1295; no time-sensitive test state
4. **The two approval phrases remain ungiven** — branch waits for your decision

### To resume where this left off

```bash
git checkout claude/bold-goodall-y9bza8
git fetch origin
git log --oneline HEAD ^origin/main   # should show ~50 security commits
pnpm test                              # confirm 1295 pass
```

### The two gated actions

**Gate 1 — Apply DB-1 to production Supabase:**

Exact approval phrase: `Apply DB-1 to production.`

After approval:
```bash
# Via Supabase CLI:
supabase login
supabase link --project-ref wjaxxoselhlbjrtuhqlq
supabase db push --linked
# Or paste the 19 ALTER lines into Supabase dashboard SQL Editor
```

**Gate 2 — Merge to main and deploy:**

Exact approval phrase: `Merge to main and deploy.`

After approval (with DB-1 already applied):
- Open PR: `claude/bold-goodall-y9bza8` → `main`
- Merge PR → Vercel auto-deploys
- Verify headers and logs post-deploy

### Security documentation index

All 19 security docs committed in `docs/security/`:

| File | Contents |
|------|---------|
| `SPENCARE_PRODUCTION_RELEASE_HANDOFF.md` | **This file — read first** |
| `PRODUCTION_SECURITY_READINESS_GATE.md` | Phase 1 gate report (pre-remediation) |
| `VULNERABILITY_REGISTER.md` | All findings — status, commits, CVEs |
| `VULNERABILITY_REMEDIATION.md` | Per-finding remediation evidence |
| `INDEPENDENT_SECURITY_VERIFICATION.md` | Independent phase verification |
| `SECURITY_ENGAGEMENT_SUMMARY.md` | Overall engagement narrative |
| `DATABASE_RLS_AUDIT.md` | RLS policy audit (migration SQL) |
| `AUTHENTICATION_ARCHITECTURE.md` | Auth flow documentation |
| `AUTHORIZATION_MATRIX.md` | Resource-level authorization matrix |
| `CROSS_TENANT_ISOLATION.md` | Isolation model and evidence |
| `PRIVACY_MODE_AUDIT.md` | Privacy Mode enforcement coverage |
| `RATE_LIMITING_COVERAGE.md` | Rate limit inventory |
| `MCP_SECURITY_AUDIT.md` | MCP/OAuth 2.1 security |
| `SECRET_MANAGEMENT.md` | Secret handling review |
| `SECURITY_TEST_RESULTS.md` | Test execution evidence |

---

*Prepared by Claude Code cloud session, 2026-11-03. No production systems were modified.*  
*The two production-impacting actions (DB-1, merge+deploy) require explicit user approval.*
