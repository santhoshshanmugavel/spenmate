# Phase 7H.5 — SQL Security Matrix (S1–S15 + Supplementary)

> All queries verified read-only on local DB.  
> Date: 2026-11-14

---

## Execution Context

| Requirement | Detail |
|---|---|
| **Required connection** | Supabase service key OR `postgres` superuser. Standard anon/user JWT is blocked by RLS. |
| **Connection method** | `npx supabase db query "..." --linked` uses the `postgres` role automatically |
| **Data handling** | Queries S6, S7, S8, S10 return financial amounts. Do not log, screenshot, or share results outside the ops team. |
| **Transaction wrapper** | Wrapping in `BEGIN; ... ROLLBACK;` is safe and recommended for the entire batch. All queries are `SELECT`; none can mutate even without it, but the wrapper provides an explicit safeguard. |

### Recommended wrapper for all queries

```sql
BEGIN;
-- Paste any S1–S15 query here
-- ... results ...
ROLLBACK;
```

A `SELECT` inside a transaction cannot mutate data. The `ROLLBACK` is a safety net if someone accidentally pastes a DML statement alongside.

---

## S1 — Migration Inventory

| Property | Value |
|---|---|
| Required role | `postgres` / `service_role` / any role with access to `supabase_migrations.schema_migrations` |
| Scans all tenants? | No — schema-level metadata, no user data |
| Exposes financial data? | No |
| Expected output | 16 rows (versions 20261108000002 → 20261109000011) if all CC migrations applied |
| Acceptable anomaly threshold | Exactly 16 rows. Zero missing. Any missing version = **blocker**. |
| Safe in read-only transaction? | ✅ Yes |
| Mutation risk | None |

**Query:**
```sql
SELECT version FROM supabase_migrations.schema_migrations
WHERE version LIKE '20261108%' OR version LIKE '20261109%'
ORDER BY version;
```

**Note:** Does not capture `20261107*` pre-CC migrations. Run separately to confirm full pending set:
```sql
SELECT version FROM supabase_migrations.schema_migrations
WHERE version > '20260929000001'
ORDER BY version;
```

---

## S2 — Trigger Bound and Enabled

| Property | Value |
|---|---|
| Required role | Any role with `pg_catalog` access (`postgres`, `service_role`, or any authenticated Supabase role) |
| Scans all tenants? | No — schema metadata |
| Exposes financial data? | No |
| Expected output | 1 row: `tgname='cc_obligation_immutability'`, `tgenabled='O'` |
| Acceptable threshold | Exactly 1 row. Missing = **blocker** (trigger not installed). |
| Safe in read-only transaction? | ✅ Yes |
| Mutation risk | None |

**Query (base):**
```sql
SELECT tgname, tgenabled, pg_get_triggerdef(oid) AS triggerdef
FROM pg_trigger
WHERE tgrelid = 'public.credit_card_payment_obligations'::regclass
  AND tgname = 'cc_obligation_immutability';
```

**Supplementary (verify BEFORE UPDATE timing):**
```sql
SELECT tgname, tgenabled,
  CASE tgtype::integer & 2 WHEN 2 THEN 'BEFORE' ELSE 'AFTER' END AS timing,
  CASE tgtype::integer & 28 WHEN 16 THEN 'UPDATE' WHEN 8 THEN 'DELETE' WHEN 4 THEN 'INSERT' ELSE tgtype::text END AS event
FROM pg_trigger
WHERE tgrelid = 'public.credit_card_payment_obligations'::regclass
  AND tgname = 'cc_obligation_immutability';
```

Expected: `timing='BEFORE'`, `event='UPDATE'`.

---

## S3 — Trigger Function Protects due_date

| Property | Value |
|---|---|
| Required role | `postgres` or `service_role` |
| Scans all tenants? | No |
| Exposes financial data? | No |
| Expected output | 5 rows (or 1 if using base query), all boolean columns `true` |
| Acceptable threshold | All protections `true`. Any `false` = **blocker**. |
| Safe in read-only transaction? | ✅ Yes |
| Mutation risk | None |

**Extended query (verify all protected fields):**
```sql
SELECT proname,
  pg_get_functiondef(oid) LIKE '%due_date%'                AS protects_due_date,
  pg_get_functiondef(oid) LIKE '%period_start%'            AS protects_period_start,
  pg_get_functiondef(oid) LIKE '%period_end%'              AS protects_period_end,
  pg_get_functiondef(oid) LIKE '%statement_balance_minor%' AS protects_balance,
  pg_get_functiondef(oid) LIKE '%statement_date%'          AS protects_statement_date
FROM pg_proc WHERE proname = 'cc_obligation_immutability_check';
```

---

## S4 — RLS Enabled

| Property | Value |
|---|---|
| Required role | Any |
| Scans all tenants? | No |
| Exposes financial data? | No |
| Expected output | 5 rows, all `rowsecurity = true` |
| Acceptable threshold | All 5 tables = `true`. Any `false` = **blocker**. |
| Safe in read-only transaction? | ✅ Yes |
| Mutation risk | None |
| Limitation | Does not verify policy content — only that RLS is enabled. Supplement with policy audit. |

**Supplementary — verify user-scoping on obligations:**
```sql
SELECT policyname, cmd, qual, with_check
FROM pg_policies
WHERE tablename = 'credit_card_payment_obligations';
```

Expected: a `USING (user_id = auth.uid())` clause on SELECT/UPDATE/DELETE policies.

---

## S5 — Duplicate Active Payment Allocations

| Property | Value |
|---|---|
| Required role | `service_role` or `postgres` (bypasses RLS; needed to scan all users) |
| Scans all tenants? | ✅ Yes — no `user_id` filter |
| Exposes financial data? | Low — UUIDs only |
| Expected output | 0 rows |
| Acceptable threshold | 0 rows. Any row = **blocker** (data integrity violation). |
| Safe in read-only transaction? | ✅ Yes |
| Mutation risk | None |

---

## S6 — Allocation Totals vs paid_minor

| Property | Value |
|---|---|
| Required role | `service_role` or `postgres` |
| Scans all tenants? | ✅ Yes |
| Exposes financial data? | ⚠️ **Yes** — `paid_minor` in minor units (e.g., 150000 = ₹1,500) |
| Expected output | 0 rows |
| Acceptable threshold | 0 rows. Any row = **blocker** (paid_minor inconsistency). |
| Safe in read-only transaction? | ✅ Yes |
| Mutation risk | None |
| Handling note | Do not log or export results. Review in a secure terminal session only. |

---

## S7 — Negative or Impossible Balances

| Property | Value |
|---|---|
| Required role | `service_role` or `postgres` |
| Scans all tenants? | ✅ Yes |
| Exposes financial data? | ⚠️ **Yes** — `statement_balance_minor`, `paid_minor` |
| Expected output | 0 rows |
| Acceptable threshold | 0 rows. Any row = **blocker**. |
| Safe in read-only transaction? | ✅ Yes |
| Mutation risk | None |

---

## S8 — Frozen Obligations with Inconsistent Status

| Property | Value |
|---|---|
| Required role | `service_role` or `postgres` |
| Scans all tenants? | ✅ Yes |
| Exposes financial data? | ⚠️ **Yes** — `statement_balance_minor`, `paid_minor` |
| Expected output | 0 rows |
| Acceptable threshold | 0 rows. Any row = **blocker**. |
| Safe in read-only transaction? | ✅ Yes |
| Mutation risk | None |

**Supplementary (partial with no remaining):**
```sql
SELECT id, account_id, statement_date, status, statement_balance_minor, paid_minor
FROM credit_card_payment_obligations
WHERE status = 'partial' AND statement_balance_minor - paid_minor <= 0;
```

Expected: 0 rows.

---

## S9 — Multiple Obligations Per Cycle

| Property | Value |
|---|---|
| Required role | `service_role` or `postgres` |
| Scans all tenants? | ✅ Yes |
| Exposes financial data? | No — `account_id` and `statement_date` only |
| Expected output | 0 rows |
| Acceptable threshold | 0 rows. Any row = **blocker** (uniqueness violation). |
| Safe in read-only transaction? | ✅ Yes |
| Mutation risk | None |

---

## S10 — Advance-Pool Negative Balances

| Property | Value |
|---|---|
| Required role | `service_role` or `postgres` |
| Scans all tenants? | ✅ Yes |
| Exposes financial data? | ⚠️ **Yes** — `amount_minor`, `remaining_minor` |
| Expected output | 0 rows |
| Acceptable threshold | 0 rows. Any row = **blocker**. |
| Safe in read-only transaction? | ✅ Yes |
| Mutation risk | None |

---

## S11 — Transfer State/Link Consistency

| Property | Value |
|---|---|
| Required role | `service_role` or `postgres` |
| Scans all tenants? | ✅ Yes — returns `user_id` in results |
| Exposes financial data? | Low — no amounts; `transaction_id` and `user_id` UUIDs |
| Expected output | 0 rows |
| Acceptable threshold | 0 rows. Any row = **blocker** (allocated transfer with no active links). |
| Safe in read-only transaction? | ✅ Yes |
| Mutation risk | None |
| Privacy note | Returns `user_id`. Handle in secure admin context. |

---

## S12 — Reconciliation Adjustments with Missing Obligation

| Property | Value |
|---|---|
| Required role | `service_role` or `postgres` |
| Scans all tenants? | ✅ Yes |
| Exposes financial data? | No — UUIDs only |
| Expected output | 0 rows |
| Acceptable threshold | 0 rows. Any row = **blocker** (orphaned adjustment). |
| Safe in read-only transaction? | ✅ Yes |
| Mutation risk | None |

---

## S13 — Obligations with period_end = statement_date (Boundary Anomaly)

| Property | Value |
|---|---|
| Required role | `service_role` or `postgres` |
| Scans all tenants? | ✅ Yes |
| Exposes financial data? | Low — `statement_balance_minor` returned but only for anomalous rows |
| Expected output | 0 rows on a clean staging DB |
| Acceptable threshold | Any rows with `statement_balance_minor = 0, status = 'paid'` = **document and proceed**. Any rows with `statement_balance_minor > 0` = **blocker** (requires repair decision). |
| Safe in read-only transaction? | ✅ Yes |
| Mutation risk | None |

---

## S14 — CC Accounts Missing payment_due_day

| Property | Value |
|---|---|
| Required role | `service_role` or `postgres` |
| Scans all tenants? | ✅ Yes |
| Exposes financial data? | Low — account names and IDs only |
| Expected output | 0 real customer accounts. Smoke/test accounts acceptable. |
| Acceptable threshold | Any real customer account = **document and notify user before billing goes live**. |
| Safe in read-only transaction? | ✅ Yes |
| Mutation risk | None |
| Privacy note | Returns account names visible to users. Handle in secure context. |

---

## S15 — Two-Date CC Accounts Inventory

| Property | Value |
|---|---|
| Required role | `service_role` or `postgres` |
| Scans all tenants? | ✅ Yes |
| Exposes financial data? | No — billing config (days) only |
| Expected output | 0 rows or only explicitly configured two-date accounts |
| Acceptable threshold | Unexpected accounts = **investigate** before go-live (two-date is a development model). |
| Safe in read-only transaction? | ✅ Yes |
| Mutation risk | None |

---

## Supplementary Queries

### SP1 — Cross-Period Overlap Check

```sql
SELECT a.id AS id_a, b.id AS id_b,
       a.account_id,
       a.period_start AS a_start, a.period_end AS a_end,
       b.period_start AS b_start, b.period_end AS b_end
FROM credit_card_payment_obligations a
JOIN credit_card_payment_obligations b
  ON a.account_id = b.account_id AND a.id < b.id
  AND a.period_start::date <= b.period_end::date
  AND b.period_start::date <= a.period_end::date;
```

| Required role | `service_role` |
| Scans all tenants? | ✅ Yes |
| Expected output | 0 rows |
| Threshold | Any row = **investigate** (overlapping billing periods) |

---

### SP2 — RLS Policy Audit (obligations)

```sql
SELECT policyname, cmd, qual, with_check
FROM pg_policies
WHERE tablename IN (
  'credit_card_payment_obligations','credit_card_payment_links',
  'cc_advance_pool','cc_transfer_state','cc_reconciliation_adjustments'
)
ORDER BY tablename, policyname;
```

| Required role | Any |
| Scans all tenants? | No |
| Expected output | Each table has at least one SELECT policy with `user_id = auth.uid()` |

---

### SP3 — Deprecated RPC Check

```sql
SELECT proname,
  pg_get_functiondef(oid) LIKE '%raise%' AS has_raise,
  pg_get_functiondef(oid) LIKE '%DEPRECATED%' AS has_deprecated_comment
FROM pg_proc WHERE proname = 'force_mark_cc_obligation_paid';
```

| Required role | Any |
| Expected output | `has_raise = true` |
| Threshold | `has_raise = false` = **blocker** (function not stubbed; still executes real logic) |

---

## Security Summary

| Query | Role Required | All-Tenant Scan | Financial Amounts | Go/No-Go Impact |
|---|---|---|---|---|
| S1 | Any with schema access | No | No | Blocker if ≠ 16 rows |
| S2 | Any | No | No | Blocker if missing/disabled |
| S3 | Any | No | No | Blocker if any false |
| S4 | Any | No | No | Blocker if any false |
| S5 | service_role | Yes | No | Blocker if any rows |
| S6 | service_role | Yes | **Yes** | Blocker if any rows |
| S7 | service_role | Yes | **Yes** | Blocker if any rows |
| S8 | service_role | Yes | **Yes** | Blocker if any rows |
| S9 | service_role | Yes | No | Blocker if any rows |
| S10 | service_role | Yes | **Yes** | Blocker if any rows |
| S11 | service_role | Yes | No | Blocker if any rows |
| S12 | service_role | Yes | No | Blocker if any rows |
| S13 | service_role | Yes | Low | Blocker if balance > 0 |
| S14 | service_role | Yes | No | Document; not a migration blocker |
| S15 | service_role | Yes | No | Document |
| SP1 | service_role | Yes | No | Investigate if any rows |
| SP2 | Any | No | No | Investigate if policies missing |
| SP3 | Any | No | No | Blocker if has_raise false |

---

*Phase 7H.5 | No staging writes. All queries confirmed read-only.*
