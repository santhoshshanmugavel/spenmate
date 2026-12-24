# Phase 7H.6 — Explicit Execution Authorization Requirements

> Phase 7H.5 runbook cannot be executed as written. This document states what must change.  
> Date: 2026-11-14

---

## Current Situation

| Fact | Implication |
|---|---|
| Only one Supabase project exists (`wjaxxoselhlbjrtuhqlq`) | No staging environment is available |
| Supabase labels this project "production" | Phase 7H.5 would execute against production |
| All 17 CC billing migrations are already applied | The migration phase of Phase 7H.5 is already done |
| No pre-migration snapshot was taken | The documented rollback window no longer exists |
| Active hourly cron processes real user data | The database is live with real financial activity |

---

## Path A — Create a Staging Project (Recommended)

**Prerequisite:** A new Supabase project is provisioned.

Authorization requirements:
1. [ ] **Create a staging Supabase project** (Supabase dashboard → New Project → `spencare-staging` or equivalent).
2. [ ] **Apply all 115 migrations** to the new project via `npx supabase db push` targeting the new project ref.
3. [ ] **Configure staging env vars** (`.env.staging.local` or Vercel staging environment group) pointing to the new project.
4. [ ] **Deploy a staging Vercel preview** that reads from the new project, not `spencare.vercel.app`.
5. [ ] **Update the runbook** to use the new project ref instead of `wjaxxoselhlbjrtuhqlq`.
6. [ ] **Take a P0 snapshot** of the new staging project before creating test accounts.
7. [ ] **Execute Phase 7H.5 test-account matrix** against the staging project.

After these steps, Phase 7H.5 can be executed as designed. All 53 go/no-go criteria can be evaluated on a true staging instance.

---

## Path B — Validate Directly on Production (Requires Explicit Authorization)

If a separate staging project will not be created, the following explicit authorizations are required before any Phase 7H.5 validation steps that write data:

1. [ ] **Explicit acknowledgment that this is production.** Confirm in writing: "I understand that test accounts created in this phase will be real rows in the production database."
2. [ ] **Snapshot taken.** On-demand backup confirmed via Supabase dashboard (Database → Backups → Take backup) before any test account creation.
3. [ ] **Test user isolation confirmed.** The staging test user (`staging-test@spencare.test` or equivalent) will be a real production user. Confirm that:
   - The test user identity cannot accidentally receive real payment notifications.
   - The hourly cron job will process this test user's accounts alongside real users.
   - Test obligations and payment links created in production will appear in production queries and admin views.
4. [ ] **Migration phase is already done.** Explicit confirmation that "Phase 7H.5 Steps 1–4 (migration comparison, snapshot, migration apply, schema verification) are already complete, applied outside the documented procedure."
5. [ ] **Validation scope is now read-and-verify only** for the migration/schema domains, and **write-with-caution** for the billing smoke test domains.
6. [ ] **Cleanup plan.** After validation, the test user, test accounts, and all test obligations must be explicitly deleted. Confirm the cleanup procedure before creating any test data.

---

## What Phase 7H.6 Cannot Authorize

Phase 7H.6 is a read-only verification phase. The following cannot be authorized by this phase's output alone:

| Action | Why not authorized |
|---|---|
| Running Phase 7H.5 Steps 7–12 on `wjaxxoselhlbjrtuhqlq` | Would write test financial data to production |
| Creating test accounts A1–A9 on `wjaxxoselhlbjrtuhqlq` | Would create production rows |
| Running `npx supabase db push --remote` | No new migrations to apply; and remote is production |
| Deploying new Vercel build to `spencare.vercel.app` | Production deployment; not a staging action |

---

## What Can Proceed Now, Without Additional Authorization

| Action | Safe to proceed |
|---|---|
| Running S1–S15 and SP1–SP3 read-only queries against `wjaxxoselhlbjrtuhqlq` | ✅ Yes — read-only, already running against production |
| Verifying go/no-go criteria M1–M7 and D1–D12 | ✅ Yes — all are read-only checks |
| Verifying I1–I2 (trigger active, due_date protection) | ✅ Yes — read-only schema inspection |
| Taking an on-demand snapshot | ✅ Yes — a backup is always beneficial; requires dashboard access |
| Creating the staging project (Path A setup) | ✅ Yes — creates a new isolated environment |

---

## Recommended Next Step

**Path A is the right path.** Executing functional billing validation (B1–B7, PA1–PA7, I3–I7, AH1–AH8) on a production database with live users carries real financial risk. A test account's advance pool entry, a reversed payment, or an accidentally frozen obligation affects real infrastructure.

Recommend: provision `spencare-staging` as a new Supabase project, then execute Phase 7H.5 as designed.

---

*Phase 7H.6 | Verification complete. No staging or production writes were made.*
