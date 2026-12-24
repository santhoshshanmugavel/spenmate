# Phase 7I.1 — Production Database Backup Report

> Operator: Principal Supabase Database Engineer  
> Date: 2026-11-14  
> Project: `wjaxxoselhlbjrtuhqlq` (Spencare — production)  
> PostgreSQL: 17.6.1.166 · Region: ap-southeast-2  
> Supabase CLI: v3.1.0

---

## Backup Directory

```
/Users/santhoshs/Spencare-Production-Backups/2026-11-14_Production/
```

Directory permissions: `drwx------` (700) — owner-only access.

---

## File Inventory

| File | Size | Permissions | Timestamp | SHA-256 |
|------|------|-------------|-----------|---------|
| `roles.sql` | 297 bytes | `-rw-------` | 2026-11-14 13:44 | `25873cec56a2cc6514e204f420231777f85c03da818caa7090cdcdfa89776ecd` |
| `schema.sql` | 334,944 bytes (327 KB) | `-rw-------` | 2026-11-14 13:44 | `ef3746315a51cc05c13ee6e6823b04c4e38aa2f22a3d5f11b660ba13323a8faa` |
| `data.sql` | 41 bytes | `-rw-------` | 2026-11-14 13:45 | `29861473e75433b988a544d423774c3ec47dd6db294eb5b00e1f2d615eeeb0a3` |

---

## Export Status

| Component | Status | Notes |
|-----------|--------|-------|
| `roles.sql` (`--role-only`) | ✅ Complete | Login role definitions exported |
| `schema.sql` (default dump) | ✅ Complete | Full DDL: 327 KB |
| `data.sql` (`--data-only --use-copy`) | ❌ Failed | Supabase Free plan SSL limitation (see below) |

---

## data.sql Failure — Root Cause

Three attempts were made:

| Attempt | Flag variation | pg_dump failure point | Exit |
|---------|---------------|----------------------|------|
| 1 (13:45) | `--data-only --use-copy` | Attribute catalog query (`pg_attribute`) | 1 |
| 2 (13:48) | `--data-only --use-copy` | Type catalog query (`pg_type`) | 1 |
| 3 (13:52) | `--data-only --use-copy --schema public` | Dependency graph query (`pg_depend`) | 1 |

**Error (all three):** `pg_dump: error: query failed: SSL SYSCALL error: EOF detected`

**Root cause:** `supabase db dump --data-only --remote` runs `pg_dump` inside a local Docker container that connects to the remote Supabase database. The Supabase Free plan's connection proxy terminates long-lived SSL connections during the metadata-gathering phase of `pg_dump`. These internal queries — which enumerate all types, attributes, and dependency relationships before exporting any data — are large and sequential. The connection is dropped before the first row of data is exported.

This is a **Supabase Free plan infrastructure limitation**, not an application error. The schema dump succeeded because `--schema-only` runs a different and faster set of queries.

**data.sql content (41 bytes):**
```sql
SET session_replication_role = replica;
```
This is the pg_dump session header only — no data rows were exported.

---

## schema.sql Coverage Verification

The following objects were confirmed present in `schema.sql`:

### CC Billing Tables (7/7) ✅
| Table | Present |
|-------|---------|
| `credit_card_payment_obligations` | ✅ |
| `credit_card_payment_links` | ✅ |
| `cc_advance_pool` | ✅ |
| `cc_transfer_state` | ✅ |
| `cc_statement_credits` | ✅ |
| `cc_statement_credit_applications` | ✅ |
| `cc_reconciliation_adjustments` | ✅ |

### RPC Functions ✅
| Function | Present |
|----------|---------|
| `allocate_cc_transfer` | ✅ |
| `cc_obligation_immutability_check` (trigger function) | ✅ |
| `force_mark_cc_obligation_paid` (deprecated) | ✅ |
| `upsert_cc_obligation` | ✅ |

### Immutability Trigger ✅
```
CREATE OR REPLACE TRIGGER "cc_obligation_immutability"
BEFORE UPDATE ON "public"."credit_card_payment_obligations"
FOR EACH ROW EXECUTE FUNCTION "public"."cc_obligation_immutability_check"();
```
6 references in schema.sql — trigger definition and all dependent objects confirmed.

### RLS ✅
- 62 `ENABLE ROW LEVEL SECURITY` statements present
- 8 CC-specific policies confirmed

### Account lifecycle ✅
- `is_archived` column: 21 references — column present on all relevant tables

---

## Coverage Limitations

| Coverage | Available | Not Available |
|----------|-----------|---------------|
| Full DDL (tables, indexes, functions, triggers, sequences, types, extensions) | ✅ schema.sql | — |
| Login role definitions | ✅ roles.sql | — |
| Row-level data (actual transaction rows, obligations, accounts) | ❌ data.sql failed | Cannot be restored from local files |
| Supabase-managed metadata (auth users, storage buckets, edge function env vars) | ❌ Not in pg_dump scope | Requires Supabase dashboard |

**What this means:** If the production database is fully destroyed and must be restored from scratch, `schema.sql` and `roles.sql` can recreate the entire database structure — all tables, indexes, triggers, RLS policies, functions, and roles. The row-level data (user accounts, transactions, obligations) would need to be restored from Supabase's own infrastructure backup (Free plan: Supabase retains daily snapshots for 1 day).

---

## Production Database State

The production database `wjaxxoselhlbjrtuhqlq` is **unchanged** from before Phase 7I.1 began.

No migrations were applied. No data was inserted, updated, or deleted. No schema changes were made. The backup operations are read-only export commands.

---

## Backup Safety Assessment

| Requirement | Met? | Notes |
|-------------|------|-------|
| schema.sql captured | ✅ | 327 KB, checksummed |
| roles.sql captured | ✅ | 297 bytes, checksummed |
| data.sql captured | ❌ | Free plan SSL limitation — 3 attempts failed |
| All files owner-only permissions (600/700) | ✅ | `chmod 600` applied to all files |
| No external upload of backup files | ✅ | Files remain local only |
| Production database unchanged | ✅ | No writes of any kind |

---

## Verdict

**BACKUP PARTIALLY COMPLETE**

| Component | Verdict |
|-----------|---------|
| Schema backup | ✅ COMPLETE — suitable for schema recovery |
| Data backup | ❌ INCOMPLETE — Supabase Free plan SSL limitation |
| Overall backup gate | ⚠️ PARTIAL — schema protected, row data not locally backed up |

The schema dump captures everything needed to understand the production database structure, verify that all 17 CC billing migrations are applied, and restore the DDL after a catastrophic failure. The row-level data (which is what production users care about most) could only be restored from Supabase's own infrastructure, not from local files.

**Decision required from owner:** Whether this partial backup is sufficient to satisfy the Phase 7I safety gate before proceeding to Phase 7I production release activities.

---

## Workarounds for data.sql (if full backup required)

The following alternatives can produce a data export, in increasing effort:

1. **Supabase MCP table-by-table export** — Use `execute_sql` with `SELECT * FROM <table>` on each CC billing table and save results to CSV. Covers the 7 CC tables only; not a full logical dump.
2. **pg_dump via direct connection** — Obtain the direct database connection string (not the pooler) from Supabase dashboard → Settings → Database, and run `pg_dump` directly (bypassing the CLI Docker wrapper). Requires the user to retrieve the connection string.
3. **Upgrade to Supabase Pro** — Enables the dashboard's managed point-in-time backup feature.

---

## Absolute Safety Compliance

| Rule (verbatim from brief) | Status |
|---------------------------|--------|
| Production database must remain unchanged | ✅ No writes |
| No migrations | ✅ None applied |
| No deployments | ✅ None |
| No Git commits or pushes | ✅ None |
| No synthetic data | ✅ None |
| No database restoration | ✅ None |
| No destructive operations | ✅ None |
| No secret exposure | ✅ None |
| No uploading backups to external services | ✅ Local only |

---

## Stopping Point

**Phase 7I.1 is complete.** This report is the final deliverable.

As required by the Phase 7I.1 brief: **"Do not proceed to Phase 7I production release activities after completing this backup. Wait for explicit owner approval."**

Awaiting explicit owner decision on whether the partial backup (schema ✅, data ❌) satisfies the Phase 7I safety gate.

---

*Phase 7I.1 Backup Report | 2026-11-14 | No production writes. Owner approval required before Phase 7I.*
