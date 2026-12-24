# Phase 7H.4 — S1–S15 SQL Review

> All queries verified on local Supabase (127.0.0.1:54322).  
> Date: 2026-11-14

---

## Execution Context

**All queries must be run as `service_role` or `postgres`.** RLS is enabled on all five CC settlement tables. Running as a user-scoped JWT would (correctly) return only that user's rows — the cross-tenant integrity checks (S5–S15) would miss anomalies for other users. The `postgres` superuser or the `service_role` key bypasses RLS; this is intentional for admin-level integrity checks.

**All 15 queries are `SELECT` only. No writes.** Verified: no `INSERT`, `UPDATE`, `DELETE`, `CALL`, or DDL statements appear in any query.

---

## Query Reviews

### S1 — Migration inventory

```sql
SELECT version FROM supabase_migrations.schema_migrations
WHERE version LIKE '20261108%' OR version LIKE '20261109%'
ORDER BY version;
```

| Property | Assessment |
|---|---|
| Read-only | ✅ SELECT on schema metadata |
| Tenant isolation | ✅ Not user data; schema-level table |
| Sensitive data | ✅ None — migration version strings only |
| Correctness | ✅ Captures all 16 CC billing migrations |

**Expected output on a fully migrated staging DB:** 16 rows.

| Version | File |
|---|---|
| 20261108000002 | reenable_statement_close_day |
| 20261108000003 | statement_close_day_reconciliation_note |
| 20261108000004 | apply_payment_to_obligation_rpc |
| 20261108000005 | reverse_payment_allocation_rpc |
| 20261108000006 | payment_links_partial_unique_index |
| 20261109000001 | capture_bank_and_transfer |
| 20261109000002 | cc_foundation_tables |
| 20261109000003 | cc_transfer_state |
| 20261109000004 | cc_reconciliation_adjustments |
| 20261109000005 | cc_payment_links_v2 |
| 20261109000006 | cc_obligations_immutability |
| 20261109000007 | cc_allocation_rpcs |
| 20261109000008 | reverse_payment_allocation_v2_rpc |
| 20261109000009 | deprecate_force_mark_paid |
| 20261109000010 | external_settlement_idempotency_rpc |
| 20261109000011 | cc_obligations_due_date_immutability |

**Acceptable threshold:** Exactly these 16 versions. Any missing version is a blocker.

---

### S2 — Trigger bound and enabled

```sql
SELECT tgname, tgenabled, pg_get_triggerdef(oid) as triggerdef
FROM pg_trigger
WHERE tgrelid = 'public.credit_card_payment_obligations'::regclass
  AND tgname = 'cc_obligation_immutability';
```

| Property | Assessment |
|---|---|
| Read-only | ✅ System catalog query |
| Tenant isolation | ✅ Schema-level |
| Sensitive data | ✅ None |
| Correctness | ✅ |

**Note:** `pg_get_triggerdef` returns the full `CREATE TRIGGER` DDL. The `triggerdef` column is long — read it to verify `BEFORE UPDATE` and `FOR EACH ROW`. The important field is `tgenabled = 'O'` (ORIGIN, fires on all replication origins).

**Expected:** 1 row, `tgenabled = 'O'`.

**Suggested addition** — add `tgtype` check to confirm it fires BEFORE UPDATE:
```sql
-- Supplementary: confirm trigger fires BEFORE UPDATE
SELECT tgname, tgenabled,
  CASE tgtype::integer & 2 WHEN 2 THEN 'BEFORE' ELSE 'AFTER' END AS timing,
  CASE tgtype::integer & 28 WHEN 4 THEN 'INSERT' WHEN 8 THEN 'DELETE' WHEN 16 THEN 'UPDATE' ELSE tgtype::text END AS event
FROM pg_trigger
WHERE tgrelid = 'public.credit_card_payment_obligations'::regclass
  AND tgname = 'cc_obligation_immutability';
```

---

### S3 — Trigger protects due_date

```sql
SELECT proname,
  pg_get_functiondef(oid) LIKE '%due_date%' AS protects_due_date
FROM pg_proc WHERE proname = 'cc_obligation_immutability_check';
```

| Property | Assessment |
|---|---|
| Read-only | ✅ System catalog |
| Tenant isolation | ✅ Schema-level |
| Sensitive data | ✅ None |
| Correctness | ✅ The function body uses lowercase `due_date`; LIKE is case-sensitive in PostgreSQL and matches correctly |

**Extended version** (verify all protected fields in one query):

```sql
SELECT proname,
  pg_get_functiondef(oid) LIKE '%due_date%'                  AS protects_due_date,
  pg_get_functiondef(oid) LIKE '%period_start%'              AS protects_period_start,
  pg_get_functiondef(oid) LIKE '%statement_balance_minor%'   AS protects_balance,
  pg_get_functiondef(oid) LIKE '%period_end%'                AS protects_period_end,
  pg_get_functiondef(oid) LIKE '%statement_date%'            AS protects_statement_date
FROM pg_proc WHERE proname = 'cc_obligation_immutability_check';
```

**Expected:** `protects_due_date = true`, `protects_period_start = true`, `protects_balance = true`, `protects_period_end = true`, `protects_statement_date = true`.

---

### S4 — RLS enabled on all CC tables

```sql
SELECT tablename, rowsecurity FROM pg_tables
WHERE tablename IN (
  'credit_card_payment_obligations','credit_card_payment_links',
  'cc_advance_pool','cc_transfer_state','cc_reconciliation_adjustments'
)
ORDER BY tablename;
```

| Property | Assessment |
|---|---|
| Read-only | ✅ System catalog |
| Tenant isolation | ✅ Schema metadata only |
| Sensitive data | ✅ None |
| Correctness | ✅ |

**Limitation:** This confirms RLS is enabled but NOT that the policies are correctly scoped (e.g., a policy that returns all rows for `service_role` while blocking others is still correct, but a missing or overly-permissive `anon` policy would not be caught here). A separate policy audit is out of scope for this preflight but is a remaining risk.

**Expected:** 5 rows, all with `rowsecurity = true`.

---

### S5 — Duplicate active payment allocations

```sql
SELECT obligation_id, transaction_id, count(*) AS link_count
FROM credit_card_payment_links
WHERE reversed_at IS NULL
GROUP BY obligation_id, transaction_id
HAVING count(*) > 1;
```

| Property | Assessment |
|---|---|
| Read-only | ✅ |
| Tenant isolation | ⚠️ **No `user_id` filter** — scans all users. Must run as `service_role`/`postgres`. |
| Sensitive data | Low — returns UUIDs only, no financial amounts |
| Correctness | ✅ Correct. The partial unique index on payment links prevents this but the check verifies the index is enforced. |

**Expected:** 0 rows.  
**Acceptable threshold:** 0. Any row is a blocker.

---

### S6 — Allocation totals inconsistent with paid_minor

```sql
SELECT o.id, o.account_id, o.statement_date,
       o.paid_minor AS stored_paid,
       COALESCE(SUM(l.amount_applied_minor), 0) AS computed_paid
FROM credit_card_payment_obligations o
LEFT JOIN credit_card_payment_links l
  ON l.obligation_id = o.id AND l.reversed_at IS NULL
GROUP BY o.id, o.account_id, o.statement_date, o.paid_minor
HAVING o.paid_minor != COALESCE(SUM(l.amount_applied_minor), 0);
```

| Property | Assessment |
|---|---|
| Read-only | ✅ |
| Tenant isolation | ⚠️ No `user_id` filter. Run as `service_role`. |
| Sensitive data | ⚠️ Returns `paid_minor` (financial amount in minor units). Contains real payment amounts. Run in a secure admin context; do not log or share query output. |
| Correctness | ✅ The LEFT JOIN correctly handles obligations with no links (SUM = NULL → COALESCE to 0). |

**Expected:** 0 rows.  
**Acceptable threshold:** 0. Any row indicates a `paid_minor` inconsistency that must be manually investigated.

---

### S7 — Negative or impossible balances

```sql
SELECT id, account_id, statement_date,
       statement_balance_minor, paid_minor
FROM credit_card_payment_obligations
WHERE statement_balance_minor - paid_minor < 0
   OR statement_balance_minor < 0
   OR paid_minor < 0;
```

| Property | Assessment |
|---|---|
| Read-only | ✅ |
| Tenant isolation | ⚠️ No user filter. Run as `service_role`. |
| Sensitive data | ⚠️ Returns balance amounts. Same handling as S6. |
| Correctness | ✅ The three conditions cover all impossible balance states: overpaid (remaining < 0), negative statement balance, negative paid amount. |

**Expected:** 0 rows.

---

### S8 — Frozen obligations with inconsistent status

```sql
SELECT id, account_id, statement_date, status,
       statement_balance_minor, paid_minor
FROM credit_card_payment_obligations
WHERE original_statement_balance_minor IS NOT NULL
  AND (
    (status = 'paid'    AND statement_balance_minor - paid_minor > 0) OR
    (status = 'unpaid'  AND paid_minor > 0) OR
    (status = 'partial' AND paid_minor = 0)
  );
```

| Property | Assessment |
|---|---|
| Read-only | ✅ |
| Tenant isolation | ⚠️ No user filter. |
| Sensitive data | ⚠️ Returns balance amounts. |
| Correctness | ✅ Covers the three main status contradictions. |

**Minor gap:** Does not catch `status='partial'` when `paid_minor > 0 AND remaining = 0` (should be `'paid'`). This state cannot occur through normal code paths (the service transitions to `'paid'` when `remaining <= 0`), but could exist if data was manually modified. **Add supplementary check:**

```sql
-- Supplementary: partial with no remaining balance
SELECT id, account_id, statement_date, status, statement_balance_minor, paid_minor
FROM credit_card_payment_obligations
WHERE status = 'partial' AND statement_balance_minor - paid_minor <= 0;
```

**Expected:** 0 rows for all conditions.

---

### S9 — Multiple obligations per cycle

```sql
SELECT account_id, statement_date, count(*) AS cnt
FROM credit_card_payment_obligations
GROUP BY account_id, statement_date
HAVING count(*) > 1;
```

| Property | Assessment |
|---|---|
| Read-only | ✅ |
| Tenant isolation | ⚠️ No user filter. |
| Sensitive data | Low — no financial amounts |
| Correctness | ✅ The (account_id, statement_date, user_id) unique constraint prevents this, but a service-role bypass could still create a duplicate. |

**Expected:** 0 rows.

---

### S10 — Advance-pool negative balances

```sql
SELECT id, account_id, amount_minor, remaining_minor, status
FROM cc_advance_pool
WHERE remaining_minor < 0 OR amount_minor < 0;
```

| Property | Assessment |
|---|---|
| Read-only | ✅ |
| Tenant isolation | ⚠️ No user filter. |
| Sensitive data | ⚠️ Returns pool balance amounts. |
| Correctness | ✅ |

**Expected:** 0 rows.

---

### S11 — Transfer state/link consistency

```sql
SELECT ts.transaction_id, ts.user_id, ts.status
FROM cc_transfer_state ts
WHERE ts.status = 'allocated'
  AND ts.total_to_links > 0
  AND NOT EXISTS (
    SELECT 1 FROM credit_card_payment_links l
    WHERE l.transaction_id = ts.transaction_id
      AND l.reversed_at IS NULL
  );
```

| Property | Assessment |
|---|---|
| Read-only | ✅ |
| Tenant isolation | ⚠️ Scans all users. `user_id` returned but no WHERE filter. |
| Sensitive data | Low — no financial amounts; UUIDs and status only |
| Correctness | ✅ `total_to_links` confirmed to exist on `cc_transfer_state` (bigint, default 0). Correctly checks that an `allocated` transfer with `total_to_links > 0` has at least one active link. |

**Expected:** 0 rows.

---

### S12 — Reconciliation adjustments with missing obligation

```sql
SELECT a.id, a.obligation_id
FROM cc_reconciliation_adjustments a
WHERE NOT EXISTS (
  SELECT 1 FROM credit_card_payment_obligations o WHERE o.id = a.obligation_id
);
```

| Property | Assessment |
|---|---|
| Read-only | ✅ |
| Tenant isolation | ⚠️ No user filter. |
| Sensitive data | Low — adjustment and obligation UUIDs only |
| Correctness | ✅ The `obligation_id` FK has an ON DELETE constraint, but orphans could exist if an obligation were manually deleted (service-role). |

**Expected:** 0 rows.

---

### S13 — Obligations with period_end = statement_date

```sql
SELECT id, account_id, statement_date, period_start, period_end,
       statement_balance_minor, status
FROM credit_card_payment_obligations
WHERE period_end::date = statement_date::date;
```

| Property | Assessment |
|---|---|
| Read-only | ✅ |
| Tenant isolation | ⚠️ No user filter. |
| Sensitive data | Low — returns balances; handle securely |
| Correctness | ✅ The `::date` cast handles both date strings and timestamptz values. Catches the boundary off-by-one pattern documented in Anomaly A. |

**Expected:** 0 rows on a clean staging DB.  
**Acceptable threshold:** Any rows found on staging must be manually reviewed. If `statement_balance_minor = 0` and `status = 'paid'`, the row is an inert dev fixture (same as local Anomaly A) — document and proceed. If `statement_balance_minor > 0`, this is a real anomaly requiring a repair decision before go-live.

---

### S14 — CC accounts missing payment_due_day

```sql
SELECT id, name FROM accounts
WHERE type = 'credit_card' AND payment_due_day IS NULL;
```

| Property | Assessment |
|---|---|
| Read-only | ✅ |
| Tenant isolation | ⚠️ Returns all users' account names. |
| Sensitive data | Low — account names are user-visible labels, not financial data. But this exposes account names across users; run only in admin context. |
| Correctness | ✅ |

**Expected on staging:** Only smoke/test accounts. Any real customer accounts in this result require `payment_due_day` configuration before billing can be enabled.  
**Acceptable threshold:** Depends on staging fixture policy. Document every row found.

---

### S15 — Two-date CC accounts inventory

```sql
SELECT id, name, statement_close_day, payment_due_day
FROM accounts
WHERE type = 'credit_card' AND statement_close_day IS NOT NULL
ORDER BY created_at;
```

| Property | Assessment |
|---|---|
| Read-only | ✅ |
| Tenant isolation | ⚠️ Returns all users' accounts. |
| Sensitive data | Low — billing config, no transaction data |
| Correctness | ✅ |

**Expected on staging:** 0 rows or only the accounts explicitly configured for two-date billing. Any unexpected rows require investigation — the two-date model is a development-environment feature; production accounts should not have `statement_close_day` set unless the two-date billing feature has been deliberately shipped.  
**Acceptable threshold:** Document all rows; zero is the expected staging baseline.

---

## Cross-Cutting Concerns

| Concern | Applies To | Recommendation |
|---|---|---|
| **Must run as service_role** | S5–S15 | Add this to the staging runbook: connect via the Supabase service key or `postgres` superuser |
| **Sensitive financial data in results** | S6, S7, S8, S10 | Do not log, screenshot, or share results outside the ops team |
| **Missing cross-period overlap check** | — | S9 catches same `statement_date` duplicates but not two obligations whose periods overlap without sharing a `statement_date`. Add if staging has historical data with multiple obligation rows per account. |
| **RLS policy correctness not verified** | S4 | S4 checks that RLS is enabled; it does not audit individual policies. A separate RLS policy review is a remaining risk. |

---

*Phase 7H.4 | Local DB only. Staging DB not inspected.*
