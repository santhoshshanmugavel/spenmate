# Phase 7H.5 — Staging Execution Runbook

> **Role:** Principal Release Engineer + Database Architect  
> **Scope:** CC billing engine (Phase 7H), 17 CC billing migrations  
> **Status:** PREPARED FOR STAGING EXECUTION — NOT YET STAGING-VALIDATED  
> Date: 2026-11-14

---

## Supporting Documents

| Document | Purpose |
|---|---|
| [phase7h5-migration-matrix.md](phase7h5-migration-matrix.md) | Comparison procedure + 17-migration dependency matrix |
| [phase7h5-test-accounts.md](phase7h5-test-accounts.md) | A1–A9 synthetic test account definitions |
| [phase7h5-sql-security.md](phase7h5-sql-security.md) | S1–S15 + supplementary queries with security annotations |
| [phase7h5-rollout-rollback.md](phase7h5-rollout-rollback.md) | Rollout phases P0–P8 + rollback decision matrix |
| [phase7h5-gonogo.md](phase7h5-gonogo.md) | 53-criteria go/no-go checklist |
| [phase7h4-validation-checklist.md](phase7h4-validation-checklist.md) | 12-scenario functional validation (55 checkboxes) |

---

## Prerequisites (Complete Before Starting)

- [ ] Staging DB connection confirmed: linked project `wjaxxoselhlbjrtuhqlq` or a designated staging project.
- [ ] `npx supabase --version` ≥ 1.207 and `--linked` flag available.
- [ ] Supabase service role key or postgres connection available for the linked project.
- [ ] Vercel CLI or dashboard access confirmed for P4 deployment.
- [ ] A dedicated staging test user created (`staging-test@spencare.test` or equivalent).
- [ ] This session does NOT deploy. It prepares and validates only. All writes (account creation, payments) use the staging test user and synthetic data.

---

## Step 1 — Migration History Comparison

**Goal:** Determine exactly which migrations are pending on staging before applying anything.

```bash
# 1a. Get staging migration list
npx supabase db query \
  "SELECT version FROM supabase_migrations.schema_migrations ORDER BY version" \
  --linked 2>&1 | tee /tmp/staging-migrations-$(date +%Y%m%d).json

# 1b. Extract the highest applied version (staging cutoff)
# Parse JSON output and find max version

# 1c. List all CC billing migrations pending on staging
npx supabase db query \
  "SELECT version FROM supabase_migrations.schema_migrations WHERE version LIKE '20261108%' OR version LIKE '20261109%' ORDER BY version" \
  --linked

# Expected on a Gate-15-baseline staging: 0 rows (none applied)
```

**Record results:**
- Staging cutoff version: `___________`
- CC billing migrations already applied: `___________` (expected: 0)
- Total pending migrations: `___________`

**Decision:** If any CC billing migrations appear as already applied but NOT all 17 are present, stop. Investigate which were manually applied outside the migration system before proceeding.

---

## Step 2 — Non-CC Pending Migrations Review

If staging cutoff is below `20261107000007`, there are pre-CC migrations to apply too (Oct 5 through Nov 7 batch). These are not CC-specific but are required for the app to function.

```bash
# Count pending non-CC migrations
npx supabase db query \
  "SELECT count(*) FROM supabase_migrations.schema_migrations WHERE version > '20260929000001'" \
  --linked
```

Document the total pending count. `db push` will apply all of them in order — confirm no changes are needed to the migration files themselves (no edits after initial commit).

---

## Step 3 — P0 Snapshot

```bash
# Via Supabase dashboard: Database → Backups → Take backup
# Record snapshot ID and timestamp
```

- Snapshot ID: `___________`
- Snapshot timestamp: `___________`
- Confirmed in backup list: Y / N

**DO NOT PROCEED until backup is confirmed.**

---

## Step 4 — Apply Migrations (P1)

```bash
npx supabase db push --linked
```

Watch the CLI output. Expected: each of the 17 CC billing migrations prints as applied.

**If a migration fails:**
1. Read the error message carefully. Identify the failing migration.
2. Check whether the schema object already exists (use `\d tablename` or a schema query).
3. If the object exists but is not in `schema_migrations`: the object was manually created. Options:
   a. Insert the migration version into `schema_migrations` manually (if the schema matches the migration file exactly).
   b. Drop the object and re-run (only safe before any data).
4. Re-run `db push --linked` after resolving.

---

## Step 5 — Schema Verification (P2)

Run S1–S4 and SP3 immediately after `db push` completes.

```bash
# S1 — 16 CC migrations registered (20261108000002 → 20261109000011)
npx supabase db query "SELECT version FROM supabase_migrations.schema_migrations WHERE version LIKE '20261108%' OR version LIKE '20261109%' ORDER BY version" --linked

# S2 — Trigger active (expect 1 row, tgenabled='O')
npx supabase db query "SELECT tgname, tgenabled FROM pg_trigger WHERE tgrelid='public.credit_card_payment_obligations'::regclass AND tgname='cc_obligation_immutability'" --linked

# S3 — due_date protection active (expect protects_due_date=true)
npx supabase db query "SELECT pg_get_functiondef(oid) LIKE '%due_date%' AS protects_due_date, pg_get_functiondef(oid) LIKE '%period_start%' AS protects_period_start FROM pg_proc WHERE proname='cc_obligation_immutability_check'" --linked

# S4 — RLS enabled (expect 5 rows, all rowsecurity=true)
npx supabase db query "SELECT tablename, rowsecurity FROM pg_tables WHERE tablename IN ('credit_card_payment_obligations','credit_card_payment_links','cc_advance_pool','cc_transfer_state','cc_reconciliation_adjustments') ORDER BY tablename" --linked

# SP3 — Deprecated RPC is a stub (expect has_raise=true)
npx supabase db query "SELECT pg_get_functiondef(oid) LIKE '%raise%' AS has_raise FROM pg_proc WHERE proname='force_mark_cc_obligation_paid'" --linked
```

Record results:
- S1 rows: `___` (expected 16)
- S2: tgenabled = `___` (expected 'O')
- S3: protects_due_date = `___` (expected true)
- S4: all rowsecurity = `___` (expected true)
- SP3: has_raise = `___` (expected true)

**All must pass before Step 6.**

---

## Step 6 — Data Integrity Check (P3)

Run S5–S15 and SP1–SP2 against staging. All 15 queries are in the SQL security matrix with full text and annotations. Run each in a `BEGIN; ... ROLLBACK;` wrapper.

**Recommended execution:**
```bash
npx supabase db query "
BEGIN;
-- Paste S5 query here
ROLLBACK;
" --linked
```

Record for each:
| Query | Rows returned | Pass/Fail |
|---|---|---|
| S5 Duplicate allocations | | |
| S6 Allocation totals | | |
| S7 Negative balances | | |
| S8 Frozen status | | |
| S9 Duplicate obligations | | |
| S10 Pool balances | | |
| S11 Transfer consistency | | |
| S12 Orphaned adjustments | | |
| S13 period_end anomalies | | |
| S14 Missing payment_due_day | | |
| S15 Two-date accounts | | |
| SP1 Cross-period overlaps | | |
| SP2 RLS policies | | |

**Blocker:** Any row in S5–S13 with financial impact (non-zero balance). Document S13, S14, S15 findings per Phase 7H.4 protocols.

---

## Step 7 — Test Account Setup

Create accounts A1–A9 from the test-account matrix. Use the staging test user identity.

```
# Account setup order:
1. Create staging test user (if not exists)
2. Create A9 — verify "No bill configured" immediately
3. Create A1–A5 (single-date) with synthetic transactions
4. Create A6–A7 (two-date) with synthetic transactions
5. Create A8a–A8b with transactions
```

After each account creation, call `getCreditCardBillingStatus` via the app's billing API and verify the obligation row matches the test-account matrix's expected state.

---

## Step 8 — Application Deployment (P4)

Deploy the Phase 7H Vercel build to staging.

**Pre-deployment gate:** Steps 5 and 6 must both pass.

```bash
vercel deploy --prod
# OR: promote staging preview via Vercel dashboard
```

Monitor Vercel deployment logs. Confirm:
- No build errors
- No startup errors in function logs
- Health check returns 200

---

## Step 9 — Background Job Verification (P5)

After deployment:
- Monitor Vercel function logs for `getCreditCardBillingStatus`, `upsertCreditCardObligation` calls.
- Confirm no `statement_balance_frozen` exceptions in logs.
- Confirm no `relation "cc_advance_pool" does not exist` errors.
- Run S6 again: confirms no new allocation mismatches after the first few minutes of live traffic.

---

## Step 10 — Billing-Cycle Smoke Test (P6)

Using test accounts, verify obligation creation matches expected values.

For account A6 (two-date, closeDay=20, dueDay=5):
```
Expected:
  statement_date = most recently closed 20th
  period_start = previous 20th
  period_end = statement_date - 1 day
  due_date = next 5th after close (shifted if 5 < 20)
```

For account A1 (single-date, dueDay=10):
```
Expected:
  statement_date = most recently closed 10th
  period_start = previous 10th
  period_end = statement_date - 1 day
  due_date = statement_date
```

---

## Step 11 — Payment Lifecycle Smoke Test (P7)

Apply payments for A1 (full), A2 (partial), A4 (advance), A5 (reversal), A6 (immutability test).

After each operation, run S6 to confirm allocation totals match.

Immutability test (required):
```sql
-- Attempt to UPDATE due_date on a frozen A6 obligation
-- Expected: ERROR statement_balance_frozen: due_date is immutable
UPDATE credit_card_payment_obligations
SET due_date = '2099-01-01'
WHERE id = '<A6 obligation id>';
```

If the error is NOT raised: **stop go/no-go**, re-verify trigger (S2, S3), escalate.

---

## Step 12 — Go/No-Go Decision (P8)

Review all 53 criteria in the go/no-go checklist (`phase7h5-gonogo.md`). Every PENDING item must be evaluated.

**Issue verdict:**
- All 53 pass → **ACTUALLY STAGING-VALIDATED**
- Any blocker-level fail → **NOT STAGING-VALIDATED** — document issue, fix, re-run failed domain checks

---

## Rollback Quick Reference

| Situation | Action |
|---|---|
| Snapshot fails (Step 3) | Do not proceed. Fix backup, then continue. |
| Migration fails (Step 4) | Investigate error. Fix migration (if pre-data). Re-run `db push`. |
| S5–S13 show anomalies (Step 6) | Document. If non-zero balance: escalate before proceeding. |
| App deployment fails (Step 8) | Vercel rollback to previous commit. DB unaffected. |
| Trigger not firing (Step 11) | Stop. Re-run S2–S3. If trigger is missing: re-apply migration 20261109000006. |
| Billing data written + rollback needed | Financial audit required first. Never auto-rollback DB with live CC data. |

---

## Final Verdict Template

```
Phase 7H Staging Validation — [DATE]
Executed by: [NAME]
Staging project: wjaxxoselhlbjrtuhqlq

Migration Readiness:   [ ] PASS  [ ] FAIL
Data Integrity:        [ ] PASS  [ ] FAIL
Billing Correctness:   [ ] PASS  [ ] FAIL
Payment Allocation:    [ ] PASS  [ ] FAIL
Immutability:          [ ] PASS  [ ] FAIL
Tenant Isolation:      [ ] PASS  [ ] FAIL
Application Health:    [ ] PASS  [ ] FAIL

VERDICT:  [ ] ACTUALLY STAGING-VALIDATED
          [ ] NOT STAGING-VALIDATED — blockers: ___________
```

---

*Phase 7H.5 | Prepared 2026-11-14. Staging execution pending.*
