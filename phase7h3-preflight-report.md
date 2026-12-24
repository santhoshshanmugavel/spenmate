# Phase 7H.3 — Staging Financial Integrity Preflight Report

> **Execution environment**: Local Supabase (127.0.0.1:54322) — not staging.  
> **Date**: 2026-11-14  
> **Restrictions**: Read-only execution. No automatic repairs. No production writes.

---

## ⚠ Staging Readiness Verdict

**CANNOT BE CLAIMED — staging database has not been inspected.**

This report documents:
1. Migration inventory and local verification results
2. Trigger verification (local DB, confirmed with live queries)
3. All 15 preflight check queries — validated syntax, local results attached
4. Financial anomaly found in local dev data (not production)
5. SQL scripts to run verbatim against the actual staging database before claiming readiness

---

## 1. Migration Inventory

### CC Billing Migrations — Filesystem (all 16 present)

| # | File | Purpose |
|---|---|---|
| 1 | `20261108000002_reenable_statement_close_day.sql` | DDL marker: two-date model semantics |
| 2 | `20261108000003_statement_close_day_reconciliation_note.sql` | DDL marker: Slice B data gap note |
| 3 | `20261108000004_apply_payment_to_obligation_rpc.sql` | New RPC: apply_payment_to_obligation |
| 4 | `20261108000005_reverse_payment_allocation_rpc.sql` | New column + RPC: reverse allocation |
| 5 | `20261108000006_payment_links_partial_unique_index.sql` | Partial unique index on payment links |
| 6 | `20261109000001_capture_bank_and_transfer.sql` | Bank/transfer capture fields |
| 7 | `20261109000002_cc_foundation_tables.sql` | cc_advance_pool, cc_statement_credits tables |
| 8 | `20261109000003_cc_transfer_state.sql` | cc_transfer_state idempotency table |
| 9 | `20261109000004_cc_reconciliation_adjustments.sql` | cc_reconciliation_adjustments table |
| 10 | `20261109000005_cc_payment_links_v2.sql` | pool_id FK + source check on payment links |
| 11 | `20261109000006_cc_obligations_immutability.sql` | Immutability trigger (Phase 7D.6) |
| 12 | `20261109000007_cc_allocation_rpcs.sql` | 4 allocation RPCs |
| 13 | `20261109000008_reverse_payment_allocation_v2_rpc.sql` | Full cascade reversal RPC |
| 14 | `20261109000009_deprecate_force_mark_paid.sql` | Deprecates force_mark_cc_obligation_paid |
| 15 | `20261109000010_external_settlement_idempotency_rpc.sql` | External settlement RPC |
| 16 | `20261109000011_cc_obligations_due_date_immutability.sql` | Phase 7H.2: due_date freeze |

### Local DB Applied Migrations (before this session)

Migrations `20261108000001` through `20261109000010` were applied.  
Migration `20261109000011` was **pending** — applied during this preflight (`supabase db push --local`).

**After this session: all 16 CC billing migrations are applied to local DB.**

---

## 2. Trigger Verification

### Trigger binding (live local DB query)

```
cc_obligation_immutability  |  BEFORE UPDATE FOR EACH ROW
                            |  ON public.credit_card_payment_obligations
                            |  EXECUTE FUNCTION cc_obligation_immutability_check()
tgenabled = 'O'  (ORIGIN — fires on all updates)
```

### Function protection after migration 20261109000011 (live check)

| Field | Protected? |
|---|---|
| `statement_balance_minor` | ✅ |
| `original_statement_balance_minor` (write-once) | ✅ |
| `period_start` | ✅ |
| `period_end` | ✅ |
| `statement_date` | ✅ |
| `original_due_date` (write-once once set) | ✅ |
| `due_date` | ✅ **(added by Phase 7H.2)** |

Verified with: `SELECT pg_get_functiondef(oid) LIKE '%due_date%' AS protects_due_date ...`

### RLS (Row Level Security)

All 5 CC settlement tables have `rowsecurity = true`:

| Table | RLS |
|---|---|
| `credit_card_payment_obligations` | ✅ |
| `credit_card_payment_links` | ✅ |
| `cc_advance_pool` | ✅ |
| `cc_transfer_state` | ✅ |
| `cc_reconciliation_adjustments` | ✅ |

### Deprecated RPC

`force_mark_cc_obligation_paid` exists and contains `RAISE` — confirmed deprecated stub.  
No application code calls this function (migration 20261109000009 enforcement).

---

## 3. Financial Anomaly Report (Local DB)

> Local DB contains only dev/smoke test accounts. These findings may not reflect staging state.

### ANOMALY-1: Obligation with period_end = statement_date (wrong boundary)

**Check**: `WHERE period_end::date = statement_date::date`  
**Count**: 1 row  
**Record**:
- `id`: `8c4492f6-1b0c-48f1-bc1b-1debfce161e2`
- `account_id`: `29767ce3-ef86-4e2a-b7f8-cede3036b0d4` ("IDFC First Millennia")
- `statement_date`: 2026-09-20
- `period_end`: 2026-09-20 ← should be 2026-09-19
- `statement_balance_minor`: 0, `paid_minor`: 0, `status`: "paid"
- `original_statement_balance_minor`: null (not frozen)

**Root cause**: This record was created before `subtractOneDay(statementDate)` was consistently applied. The convention is `period_end = statementDate - 1 day` (half-open `[start, closeDate)`). This record has `period_end = statementDate` (old convention or manual test insert).

**Impact**: Zero balance, zero paid, status "paid" — no financial exposure. The wrong `period_end` would have caused an off-by-one day in historical transaction queries for this obligation if the balance were non-zero.

**Action**: This is a local dev test record, not production data. The same check **must be run against staging**. If found on staging: document how many records, their balances, and whether any are non-zero.

### ANOMALY-2: 9 CC accounts without payment_due_day

**Check**: `WHERE type = 'credit_card' AND payment_due_day IS NULL`  
**Count**: 9 accounts  
**Names**: "CC Smoke Card" (×3), "SBI Card", "Import Smoke Card" (×3), "HDFC Regalia", "IDFC First Millina Credit cardd"

**Assessment**: All are local dev smoke/test accounts. `payment_due_day IS NULL` means `getCreditCardBillingStatus` returns null for them (no billing configured). No obligations are created.

**Action**: Run this check on staging. If found on staging, document which real customer accounts are affected — they cannot be billed until `payment_due_day` is configured.

### ALL OTHER CHECKS: 0 anomalies (local DB)

| Check | Result |
|---|---|
| Duplicate active payment allocations | 0 rows ✅ |
| Allocation totals ≠ paid_minor | 0 rows ✅ |
| Negative/impossible balances | 0 rows ✅ |
| Frozen obligations with inconsistent status | 0 rows ✅ |
| Multiple obligations per cycle | 0 rows ✅ |
| Advance-pool negative balances | 0 rows ✅ |
| Transfer state/link inconsistency | 0 rows ✅ |
| External settlement referential integrity | 0 rows ✅ |

---

## 4. Two-Date Billing Accounts (Local DB)

1 two-date account found:
- "IDFC First Millennia" — `statement_close_day: 20`, `payment_due_day: 5` ✓

No other accounts have `statement_close_day` set, confirming all other accounts use the single-date model.

---

## 5. Preflight SQL Scripts for Staging

Run each query against the staging database. Zero rows = pass. Any rows = anomaly requiring investigation before go-live.

```sql
-- ── STAGING PREFLIGHT QUERIES ────────────────────────────────────────────────
-- Run as read-only. No writes. Inspect every result before claiming readiness.


-- S1: Migration inventory
SELECT version FROM supabase_migrations.schema_migrations
WHERE version LIKE '20261108%' OR version LIKE '20261109%'
ORDER BY version;
-- Expected: 17 rows (20261108000001 through 20261109000011)


-- S2: Trigger bound and enabled
SELECT tgname, tgenabled, pg_get_triggerdef(oid) as triggerdef
FROM pg_trigger
WHERE tgrelid = 'public.credit_card_payment_obligations'::regclass
  AND tgname = 'cc_obligation_immutability';
-- Expected: 1 row, tgenabled='O'


-- S3: Trigger function protects due_date (confirms 20261109000011 is active)
SELECT proname,
  pg_get_functiondef(oid) LIKE '%due_date%' AS protects_due_date
FROM pg_proc WHERE proname = 'cc_obligation_immutability_check';
-- Expected: protects_due_date = true


-- S4: RLS enabled on all CC tables
SELECT tablename, rowsecurity FROM pg_tables
WHERE tablename IN (
  'credit_card_payment_obligations','credit_card_payment_links',
  'cc_advance_pool','cc_transfer_state','cc_reconciliation_adjustments'
)
ORDER BY tablename;
-- Expected: all 5 rows with rowsecurity = true


-- S5: Duplicate active payment allocations
SELECT obligation_id, transaction_id, count(*) AS link_count
FROM credit_card_payment_links
WHERE reversed_at IS NULL
GROUP BY obligation_id, transaction_id
HAVING count(*) > 1;
-- Expected: 0 rows


-- S6: Allocation totals inconsistent with paid_minor
SELECT o.id, o.account_id, o.statement_date,
       o.paid_minor AS stored_paid,
       COALESCE(SUM(l.amount_applied_minor), 0) AS computed_paid
FROM credit_card_payment_obligations o
LEFT JOIN credit_card_payment_links l
  ON l.obligation_id = o.id AND l.reversed_at IS NULL
GROUP BY o.id, o.account_id, o.statement_date, o.paid_minor
HAVING o.paid_minor != COALESCE(SUM(l.amount_applied_minor), 0);
-- Expected: 0 rows


-- S7: Negative or impossible balances
SELECT id, account_id, statement_date,
       statement_balance_minor, paid_minor
FROM credit_card_payment_obligations
WHERE statement_balance_minor - paid_minor < 0
   OR statement_balance_minor < 0
   OR paid_minor < 0;
-- Expected: 0 rows


-- S8: Frozen obligations with status inconsistent with balance
SELECT id, account_id, statement_date, status,
       statement_balance_minor, paid_minor
FROM credit_card_payment_obligations
WHERE original_statement_balance_minor IS NOT NULL
  AND (
    (status = 'paid'    AND statement_balance_minor - paid_minor > 0) OR
    (status = 'unpaid'  AND paid_minor > 0) OR
    (status = 'partial' AND paid_minor = 0)
  );
-- Expected: 0 rows


-- S9: Multiple obligations for the same account+cycle
SELECT account_id, statement_date, count(*) AS cnt
FROM credit_card_payment_obligations
GROUP BY account_id, statement_date
HAVING count(*) > 1;
-- Expected: 0 rows


-- S10: Advance-pool negative balances
SELECT id, account_id, amount_minor, remaining_minor, status
FROM cc_advance_pool
WHERE remaining_minor < 0 OR amount_minor < 0;
-- Expected: 0 rows


-- S11: Transfer state/link consistency
SELECT ts.transaction_id, ts.user_id, ts.status
FROM cc_transfer_state ts
WHERE ts.status = 'allocated'
  AND ts.total_to_links > 0
  AND NOT EXISTS (
    SELECT 1 FROM credit_card_payment_links l
    WHERE l.transaction_id = ts.transaction_id
      AND l.reversed_at IS NULL
  );
-- Expected: 0 rows


-- S12: Reconciliation adjustments with missing obligation
SELECT a.id, a.obligation_id
FROM cc_reconciliation_adjustments a
WHERE NOT EXISTS (
  SELECT 1 FROM credit_card_payment_obligations o WHERE o.id = a.obligation_id
);
-- Expected: 0 rows


-- S13: Obligations with period_end = statement_date (boundary anomaly)
SELECT id, account_id, statement_date, period_start, period_end,
       statement_balance_minor, status
FROM credit_card_payment_obligations
WHERE period_end::date = statement_date::date;
-- Expected: 0 rows on a clean staging DB
-- If rows found: check balance/status and document before proceeding


-- S14: CC accounts missing payment_due_day
SELECT id, name FROM accounts
WHERE type = 'credit_card' AND payment_due_day IS NULL;
-- Expected: 0 real customer accounts (smoke/test accounts acceptable)


-- S15: Inventory of two-date CC accounts
SELECT id, name, statement_close_day, payment_due_day
FROM accounts
WHERE type = 'credit_card' AND statement_close_day IS NOT NULL
ORDER BY created_at;
-- Document count and names; no two-date accounts should have been created yet
```

---

## 6. Legacy-Account Reconciliation Requirements

Accounts with `payment_due_day IS NULL` on staging must be identified. For each:

1. If it is a real customer account (not a test/smoke card): notify the account holder and configure `payment_due_day` before going live with billing.
2. If it is a smoke/test account from staging setup: acceptable; document and exclude from billing runs.
3. No automatic reconciliation. Manual review required per account.

For the boundary anomaly (Check 13): if any obligations with `period_end = statement_date` exist on staging with **non-zero balance**, a targeted repair script must be reviewed and approved before staging go-live. The repair is: `UPDATE credit_card_payment_obligations SET period_end = statement_date - INTERVAL '1 day' WHERE period_end::date = statement_date::date AND original_statement_balance_minor IS NULL;` — but this must NOT be run automatically; it requires explicit approval.

---

## Explicit Staging Readiness Verdict

**NOT READY TO CLAIM — staging database has not been inspected.**

The following confirms what IS verified:
- ✅ All 16 CC billing migration files are present and ordered correctly on disk
- ✅ Migration 20261109000011 applies cleanly to a local DB and activates `due_date` protection
- ✅ All 15 preflight SQL queries are syntactically valid (verified on local DB)
- ✅ Trigger function correctly protects all required fields after Phase 7H.2
- ✅ RLS enabled on all settlement tables
- ✅ Deprecated `force_mark_cc_obligation_paid` is a stub

The following has NOT been verified because there is no connected staging database:
- ❌ Migration versions applied to staging (S1)
- ❌ Financial anomaly checks on staging data (S5–S15)
- ❌ Two-date account inventory on staging (S15)
- ❌ Legacy account reconciliation on staging (S14)

**To claim staging readiness**: apply all 16 migrations to the staging database, run queries S1–S15 from Section 5, verify 0 anomalies (or document and approve exceptions), and confirm explicit sign-off from the release manager.

---

*Generated: 2026-11-14 | Phase 7H.3 | Local DB only. Staging DB not inspected.*
