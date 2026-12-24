# Phase 7H.6 — Environment Safety Report

> Read-only inspection. No deployments or database writes.  
> Date: 2026-11-14

---

## Safety Matrix

| Check | Required | Actual | Status |
|---|---|---|---|
| No production project linked | True | **Production IS linked** | ❌ FAIL |
| No production credentials in env | True | `.env.local` points to production | ❌ FAIL |
| No background jobs processing financial records | True | Hourly cron job is active | ⚠️ WARN |
| No deployment triggered | True | No deployment triggered by this phase | ✅ PASS |
| Separate staging project exists | True | No staging project found | ❌ FAIL |

---

## 1. Production Database is Linked

The only Supabase project in this account is `wjaxxoselhlbjrtuhqlq`, labeled **production** by the Supabase CLI. There is no separate staging project to execute Phase 7H.5 against.

This means every `--remote` query in Phase 7H.6, and every proposed `db push` command in Phase 7H.5, would execute against the production database.

**All CC billing migrations are already applied to production.** The Phase 7H.5 migration runbook has already been executed (outside the documented procedure).

---

## 2. Production Credentials in .env.local

The active `.env.local` and `apps/web/.env.local` point `NEXT_PUBLIC_SUPABASE_URL` and `SUPABASE_URL` to `wjaxxoselhlbjrtuhqlq.supabase.co`.

The local dev server started from this checkout (`pnpm dev`) would connect to the production Supabase project, not a local or staging instance. This is a live credential risk:
- Any test accounts created via the app will be real production rows.
- Any payments applied during local testing will modify production financial data.
- The `service_role` key (if set in `.env.local`) would bypass RLS on production.

**Before any test-account setup from Phase 7H.5's test-account matrix, the `.env.local` must be verified to target a local or staging instance, not production.**

---

## 3. Active Background Job

The database has one registered pg_cron job:

| Property | Value |
|---|---|
| Job name | `spencare-daily-summary-hourly` |
| Schedule | `0 * * * *` (every hour, on the hour) |
| Target URL | `https://spencare.vercel.app/api/cron/daily-summary` |
| Vault secret used | `supabase_cron_secret` |
| Active | **true** |

This job fires hourly against the production Vercel app. If `getCreditCardBillingStatus` is called as part of the daily summary job, it may create or update CC obligations for real users on a production database.

This is not a test-data risk in isolation, but it confirms the environment is live and processing real user data continuously.

**Risk:** Any test accounts created in this production database under a test user identity would be processed by this cron job alongside real users, with no isolation.

---

## 4. No Deployment Triggered

This phase executed only read-only queries. No deployment to Vercel was triggered. No schema changes were applied. The Vercel production app continues to run the most recently deployed commit.

---

## 5. No Staging Environment

| Check | Finding |
|---|---|
| Supabase staging project | Not found (0 non-production projects in account) |
| Staging Vercel deployment | Cannot verify (Vercel credentials not inspected in this phase) |
| Staging env file (`.env.staging.local`) | Not found in project root or `apps/web/` |
| Staging branch with separate env | Not inspected (out of scope for read-only DB phase) |

A staging environment could be created by:
1. Creating a second Supabase project (e.g., `spencare-staging`).
2. Deploying a staging Vercel preview pointing to that project.
3. Maintaining a separate `.env.staging.local` or Vercel environment group.

None of these exist in the current configuration.

---

## Summary

The safety prerequisite for Phase 7H.5 execution cannot be met:

> *"Confirm that no production project is linked."*

The production project **is** linked. It is the only project. The safety check **FAILS**.

No Phase 7H.5 runbook steps that write data should proceed in this environment without:
1. Creating a dedicated staging Supabase project, OR
2. Explicit acknowledgment that validation is being performed on production.

---

*Phase 7H.6 | No writes. No deployments. Read-only inspection only.*
