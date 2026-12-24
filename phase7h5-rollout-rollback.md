# Phase 7H.5 — Rollout and Rollback Plan

> No staging or production writes. This is a plan document.  
> Date: 2026-11-14

---

## Critical Constraint

**Database rollback is NOT safe after financial transactions have been written.**

If any `credit_card_payment_obligations`, `credit_card_payment_links`, or `cc_advance_pool` rows have been created with real user data after migrations are applied, a schema rollback would require matching data rollback — which is a financial integrity operation requiring explicit approval and audit trail. The only safe rollback window is **before any real CC billing data is written**.

---

## Phase Definitions

| Phase | Description | Decision Point |
|---|---|---|
| P0 | Pre-migration baseline | Snapshot taken? ✓/✗ |
| P1 | Migration apply | All 17 CC migrations applied? ✓/✗ |
| P2 | Schema verification | S1–S4 + SP3 pass? ✓/✗ |
| P3 | Data integrity | S5–S15 + SP1–SP2 pass? ✓/✗ |
| P4 | App deployment | New app version live? ✓/✗ |
| P5 | Background jobs | Billing lifecycle running? ✓/✗ |
| P6 | Billing smoke test | First obligation created? ✓/✗ |
| P7 | Payment smoke test | First payment allocated? ✓/✗ |
| P8 | Go/No-go decision | All criteria met? ✓/✗ |

---

## Rollout Sequence

### P0 — Snapshot

**Before any other step.**

1. Open Supabase dashboard → Database → Backups.
2. Take a manual snapshot. Note the snapshot ID and timestamp.
3. Confirm snapshot appears in the backup list before proceeding.
4. Record: `snapshot_id`, `snapshot_timestamp`.

**Rollback decision point:** If snapshot fails, STOP. Do not proceed until backup is confirmed.

---

### P1 — Migration Apply

**Command:**
```bash
npx supabase db push --linked
```

**What it does:**
- Queries `supabase_migrations.schema_migrations` on the linked project.
- Applies every file in `supabase/migrations/` whose version is not in that table.
- Applies in filename sort order (ascending version number).
- Each migration runs in its own transaction (Supabase CLI default).

**Monitoring:**
- Watch CLI output for each migration as it applies. The CLI prints the version number for each applied migration.
- Expected: 17 new rows applied (or more if pre-CC migrations were also pending).

**If a migration fails:**
- The CLI stops at the failing migration.
- All preceding migrations (already applied) remain applied.
- Fix the failing migration file (or investigate why it failed — likely a schema object that already exists, see migration matrix §5).
- Re-run `db push --linked`. Supabase will skip already-applied migrations and retry only the failed one.
- **Do NOT manually drop and recreate the failing object without updating `schema_migrations` accordingly.**

**Rollback decision point (P1 → P0):**
- If a migration fails catastrophically and partially mutates data: restore from P0 snapshot.
- Trigger: any failure in `20261109000002–000005` (table creation), if the table was partially created with invalid data.
- Rollback is safe at P1 because no real financial data exists yet (we haven't deployed the app that creates CC obligations).

---

### P2 — Schema Verification

Run S1–S4 and SP3 against staging immediately after `db push` completes.

```bash
# S1: 16 CC migrations registered
npx supabase db query "SELECT version FROM supabase_migrations.schema_migrations WHERE version LIKE '20261108%' OR version LIKE '20261109%' ORDER BY version" --linked

# S2: Trigger active
npx supabase db query "SELECT tgname, tgenabled FROM pg_trigger WHERE tgrelid='public.credit_card_payment_obligations'::regclass AND tgname='cc_obligation_immutability'" --linked

# S3: due_date protection
npx supabase db query "SELECT pg_get_functiondef(oid) LIKE '%due_date%' AS protects_due_date FROM pg_proc WHERE proname='cc_obligation_immutability_check'" --linked

# S4: RLS enabled
npx supabase db query "SELECT tablename, rowsecurity FROM pg_tables WHERE tablename IN ('credit_card_payment_obligations','credit_card_payment_links','cc_advance_pool','cc_transfer_state','cc_reconciliation_adjustments') ORDER BY tablename" --linked

# SP3: Deprecated RPC is a stub
npx supabase db query "SELECT pg_get_functiondef(oid) LIKE '%raise%' AS has_raise FROM pg_proc WHERE proname='force_mark_cc_obligation_paid'" --linked
```

**All must pass before P3.** Any failure = investigate and fix before proceeding.

**Rollback decision point (P2 → P1):**
- If S2 or S3 fail (trigger not installed, due_date not protected): re-run `db push --linked`. Supabase will detect the failed migration and retry it.
- If S4 fails (RLS not enabled): a manual `ALTER TABLE ... ENABLE ROW LEVEL SECURITY` is needed. This is not a migration but a schema-level fix — add it as a hotfix migration and re-run `db push`.

---

### P3 — Data Integrity

Run S5–S15 and SP1–SP2 against staging.

```bash
npx supabase db query "
  SELECT obligation_id, transaction_id, count(*) AS n
  FROM credit_card_payment_links WHERE reversed_at IS NULL
  GROUP BY obligation_id, transaction_id HAVING count(*) > 1;
" --linked
```

(Repeat for each S5–S15 query. See SQL security matrix for full text.)

**Expected on a fresh staging DB:** 0 rows for S5–S13. S14 and S15 may return rows (smoke accounts); document them.

**Rollback decision point (P3):**
- If S5–S13 return rows against a NEW staging DB (no existing CC data): this indicates a migration created invalid seed data or a default trigger misfired. Investigate before deploying the app. Schema rollback may be appropriate.
- If S13 returns rows with `statement_balance_minor = 0`: document as legacy fixtures (see Phase 7H.4 Anomaly A). NOT a blocker.
- If S13 returns rows with `statement_balance_minor > 0`: **STOP**. Repair must be manually reviewed and approved before proceeding.

---

### P4 — Application Deployment

Deploy the new Vercel build after P2 and P3 both pass.

```bash
# Vercel deploys from main branch; confirm the right commit is live
vercel deploy --prod
```

Or use the Vercel dashboard to promote the staging preview to production.

**What changes:**
- Application code using `getCreditCardBillingStatus`, `upsertCreditCardObligation`, allocation RPCs, and the new Phase 7H billing engine becomes live.
- The first real users whose `getCreditCardBillingStatus` is called will now create obligations using the new code.

**Rollback decision point (P4):**
- If Vercel deployment fails: re-deploy the previous commit via Vercel dashboard. Database is unaffected (no DB writes happen on deployment).
- If deployment succeeds but the app crashes immediately: use Vercel instant rollback. Database objects remain; the new trigger and RPCs stay in place but are not called.
- **Do NOT roll back the database** after a successful Vercel deployment unless no CC billing data has been written. Once any `credit_card_payment_obligations` row exists for a real user, database rollback requires a matching data rollback decision.

---

### P5 — Background Job Verification

After app deployment, confirm that the billing lifecycle jobs (cron or on-demand triggers) are running correctly.

Checks:
- `GET /api/billing/lifecycle` or equivalent returns a 200 (health check).
- No new errors in Vercel function logs related to `getCreditCardBillingStatus`, `allocate_cc_transfer`, or `upsertCreditCardObligation`.
- Check for `statement_balance_frozen` errors — these indicate a frozen obligation is being re-processed, which should not happen in normal operation.

---

### P6 — Billing-Cycle Smoke Test

Using test accounts from the test-account matrix (A1–A9), trigger `getCreditCardBillingStatus` for each account:

1. Confirm obligations are created with correct `period_start`, `period_end`, `statement_date`, `due_date`.
2. Confirm `period_end = subtractOneDay(closeDate)` for two-date accounts (A6, A7).
3. Confirm `period_end = subtractOneDay(dueDate)` for single-date accounts (A1–A5).
4. Run S6 to confirm `paid_minor` matches allocation totals (should be 0 for new obligations).

**Rollback decision point (P6):**
- If wrong `period_end` values are created: this is an application code bug, not a migration issue. Roll back the Vercel deployment. No database rollback needed.
- If obligations are NOT created for configured accounts: check application logs for the failing `upsertCreditCardObligation` call. Likely a type mismatch or RLS policy issue.

---

### P7 — Payment Lifecycle Smoke Test

Using test accounts:

1. Apply a payment via `applyPaymentToObligation` (A1: full payment, A2: partial).
2. Verify `paid_minor`, `status`, and payment link creation.
3. Run S6 to confirm allocation totals match.
4. Reverse the A5 payment and verify status regression.
5. Verify immutability: attempt to `UPDATE due_date` on a frozen obligation → expect exception.

**Rollback decision point (P7):**
- If payment fails to allocate: application bug, not migration issue. No DB rollback.
- If immutability trigger does NOT fire: **STOP**. The trigger must be verified before go-live. Re-run S2–S3; if they pass but the trigger doesn't fire in practice, investigate `tgenabled` for replication origin conflicts.

---

### P8 — Go/No-Go Decision

See go/no-go checklist (`phase7h5-gonogo.md`) for objective criteria.

**Rollback from P8:**
- If the go/no-go check fails at P8 due to billing calculation issues: Vercel rollback + investigate.
- If it fails due to data anomalies: investigate without rollback; fix forward with a new migration.
- **Never roll back a live database that has user billing data without an explicit financial audit.**

---

## Rollback Decision Matrix

| Phase | Safe to Roll Back DB? | Action |
|---|---|---|
| P0 (before migration) | ✅ Yes — nothing applied | Restore from snapshot |
| P1 (during migration) | ✅ Yes — no real data written | Restore from snapshot if catastrophic failure |
| P2 (schema verification) | ✅ Yes — still pre-deploy | Restore from snapshot; fix and re-migrate |
| P3 (data integrity check) | ✅ Yes — no real data written | Restore from snapshot if severe anomalies found |
| P4 (app deployed, no data) | ⚠️ Maybe — depends on whether billing ran | If NO real obligations exist: restore from snapshot. If ANY exist: **financial audit first** |
| P5+ (billing data written) | ❌ No — financial data present | Fix forward only. Rollback requires financial audit + explicit approval. |

---

*Phase 7H.5 | Plan only. No staging or production writes.*
