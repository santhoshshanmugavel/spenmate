# Phase 7H.5 — Migration Compatibility Matrix

> Source of truth: Phase 7H.4 migration plan + local DB (127.0.0.1:54322).  
> Do not apply migrations. No staging writes.  
> Date: 2026-11-14

---

## 1. Local Migration Baseline

Local DB (127.0.0.1:54322) has **115 migrations** applied, from `20260825043722` through `20261109000011`.

**Last pre-CC-billing migration on local:**  
`20261107000007_nuclear_limit_group_id_cleanup.sql`

**CC billing batch on local (17 migrations):**  
`20261108000001` → `20261109000011` (all applied)

---

## 2. Comparison Procedure

Run this exact sequence against the staging database before touching anything.

### Step 1 — Get staging migration list

```bash
npx supabase db query \
  "SELECT version FROM supabase_migrations.schema_migrations ORDER BY version" \
  --linked
```

Save the output as `staging-migrations-$(date +%Y%m%d).json`.

### Step 2 — Identify the staging cutoff

Find the highest version in the staging output. This is the staging baseline.

```bash
# Parse the last version from the JSON
# Example: "20260929000001" means staging was last updated Sep 29
```

### Step 3 — Identify ALL pending migrations

Compare the staging list against `supabase/migrations/` on disk. Every file in the migrations folder with a version NOT in the staging list is pending.

```bash
# Local: get all migration file versions
ls supabase/migrations/ | sed 's/_.*//' | sort > /tmp/local-versions.txt

# Staging: extract versions from JSON output (replace with actual JSON parse)
# cat staging-migrations-YYYYMMDD.json | jq -r '.rows[].version' | sort > /tmp/staging-versions.txt

# Diff: show what staging is missing
diff /tmp/staging-versions.txt /tmp/local-versions.txt | grep '^>' | sed 's/^> //'
```

### Step 4 — Identify CC billing migrations in the pending set

```bash
grep -E "^2026110[89]" /tmp/pending-versions.txt
```

Expected: all 17 CC billing versions (`20261108000001` through `20261109000011`).

### Step 5 — Check for out-of-order risk

If staging has ANY migration with a version GREATER than a pending migration's version, there is an out-of-order risk. Example: staging has `20261109000003` but not `20261108000006` — that is an impossible state for Supabase CLI migrations (which apply strictly in order), but could indicate manual applies were performed.

```bash
# If staging max version < 20261107000007: safe — no out-of-order risk.
# If staging has any version >= 20261108000001 but < 20261109000011: audit which ones are present.
```

---

## 3. Migration Compatibility Matrix

### Context: Pre-CC Migrations Likely Pending on Staging

If staging was last updated at the Gate 15 baseline (Sep 29, `20260929000001`), there are **42 pending migrations** before reaching the CC billing batch. All must be applied. The Supabase CLI applies them in order and skips already-applied ones.

### CC Billing Migrations — 17 entries

| # | Version | File | Schema Object(s) Created/Modified | Idempotent? | Duplicate Risk |
|---|---|---|---|---|---|
| 1 | 20261108000001 | mobile_idempotency_keys | Column on `accounts` or `transactions` | SAFE if nullable column ADD | Re-add fails if NOT NULL without DEFAULT |
| 2 | 20261108000002 | reenable_statement_close_day | DDL comment/marker | ✅ No-op DDL | None |
| 3 | 20261108000003 | statement_close_day_reconciliation_note | DDL comment | ✅ No-op DDL | None |
| 4 | 20261108000004 | apply_payment_to_obligation_rpc | FUNCTION `apply_payment_to_obligation` | ✅ CREATE OR REPLACE | None — REPLACE is safe |
| 5 | 20261108000005 | reverse_payment_allocation_rpc | FUNCTION + column | ⚠️ Column ADD + REPLACE | Column re-add fails if column exists |
| 6 | 20261108000006 | payment_links_partial_unique_index | Partial unique index on `credit_card_payment_links` | ⚠️ CREATE INDEX | Fails if index already exists (use `IF NOT EXISTS`) |
| 7 | 20261109000001 | capture_bank_and_transfer | Column(s) on `accounts`/`transactions` | ⚠️ Column ADD | Fails if column exists without `IF NOT EXISTS` |
| 8 | 20261109000002 | cc_foundation_tables | CREATE TABLE `cc_advance_pool`, `cc_statement_credits` | ⚠️ CREATE TABLE | Fails if table exists without `IF NOT EXISTS` |
| 9 | 20261109000003 | cc_transfer_state | CREATE TABLE `cc_transfer_state` | ⚠️ CREATE TABLE | Same |
| 10 | 20261109000004 | cc_reconciliation_adjustments | CREATE TABLE `cc_reconciliation_adjustments` | ⚠️ CREATE TABLE | Same |
| 11 | 20261109000005 | cc_payment_links_v2 | Column + CHECK constraint on `credit_card_payment_links` | ⚠️ Column ADD + ADD CONSTRAINT | Both fail if already exist |
| 12 | 20261109000006 | cc_obligations_immutability | TRIGGER + FUNCTION | ✅ CREATE OR REPLACE FUNCTION + CREATE TRIGGER IF NOT EXISTS | REPLACE safe; trigger IF NOT EXISTS |
| 13 | 20261109000007 | cc_allocation_rpcs | 4 FUNCTIONs (CREATE OR REPLACE) | ✅ | None |
| 14 | 20261109000008 | reverse_payment_allocation_v2_rpc | FUNCTION (REPLACE) | ✅ | None |
| 15 | 20261109000009 | deprecate_force_mark_paid | FUNCTION (REPLACE to stub) | ✅ | None |
| 16 | 20261109000010 | external_settlement_idempotency_rpc | FUNCTION (CREATE OR REPLACE) | ✅ | None |
| 17 | 20261109000011 | cc_obligations_due_date_immutability | FUNCTION (REPLACE) | ✅ | None |

**Duplicate execution risk summary:**
- Migrations 6–11 use DDL (`CREATE TABLE`, `CREATE INDEX`, `ALTER TABLE ... ADD COLUMN`) without `IF NOT EXISTS`. **If any were manually applied to staging, re-running them via `db push` will fail** because Supabase tracks applied migrations in `schema_migrations` and will NOT re-run them. This is only a risk if manual SQL was run outside Supabase migrations.
- All `CREATE OR REPLACE FUNCTION` migrations are safely re-entrant.

---

## 4. Dependency Chain (Critical Path)

```
20261108000001 (mobile_idempotency_keys)
  └─ No CC billing dependency; prerequisite for idempotency guarantees

20261109000002 (cc_foundation_tables — creates cc_advance_pool)
  └─ 20261109000005 (pool_id FK on credit_card_payment_links)
  └─ 20261109000007 (allocate_cc_transfer RPC references cc_advance_pool)
  └─ 20261109000008 (reverse_payment_allocation_v2_rpc references cc_advance_pool)
  └─ 20261109000010 (external_settlement_idempotency_rpc references cc_advance_pool)

20261109000003 (cc_transfer_state)
  └─ 20261109000007 (allocate_cc_transfer RPC references cc_transfer_state)
  └─ 20261109000008 (reverse_payment_allocation_v2 references cc_transfer_state)
  └─ 20261109000010 (external_settlement references cc_transfer_state)

20261109000006 (cc_obligation_immutability_check FUNCTION + trigger)
  └─ 20261109000011 (REPLACE of same function — MUST come after #006)

20261108000004 (apply_payment_to_obligation_rpc)
  └─ Replaced by 20261109000007 (which creates allocate_cc_transfer as the new canonical path)
     The old RPC is kept for backward compat; allocate_cc_transfer is preferred
```

**Hard ordering requirements:**
- `20261109000002` before `20261109000005`, `000007`, `000008`, `000010`
- `20261109000003` before `20261109000007`, `000008`, `000010`
- `20261109000006` before `20261109000011`

Supabase CLI applies in filename sort order (which is numeric order here), so these are automatically satisfied by `db push`.

---

## 5. Duplicate Execution Risk Summary

| Scenario | Risk | Mitigation |
|---|---|---|
| Migration applied twice by `db push` | None — Supabase records each version and skips applied ones | Built-in |
| Migration applied manually via dashboard before `db push` | Fatal — `db push` will skip the version since it won't be in `schema_migrations`, but the schema object already exists. Second DDL (CREATE TABLE, ADD COLUMN) will fail if schema change already exists but `schema_migrations` row is absent. | Audit `schema_migrations` vs schema objects before running. |
| Migration file changed on disk after being applied to staging | Fatal mismatch — Supabase will not re-run it, but the live function may differ from the file. | Do not modify migration files after they have been applied to any environment. |
| Out-of-order manual apply | Cannot happen via CLI. Manual SQL bypassing CLI is the only risk. | Prohibit direct schema SQL on staging. All changes via migration files only. |

---

*Phase 7H.5 | Local-only. Staging DB state unknown until S1 is run.*
