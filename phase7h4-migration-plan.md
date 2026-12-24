# Phase 7H.4 — Staging Migration Execution Plan

> Do not apply migrations.  
> Date: 2026-11-14

---

## Pre-Migration Requirements

Before applying any migration:

1. **Take a full database snapshot** via the Supabase dashboard (Database → Backups → Take backup). Confirm the backup completes before proceeding.
2. **Verify no active application traffic** will write to CC tables during migration. These RPCs create new triggers and RPCs; deploying application code that calls new RPCs before the migration applies them will cause 404-level errors. Plan a maintenance window or use a blue/green deployment.
3. **Confirm staging DB is the intended target** (project ref: `wjaxxoselhlbjrtuhqlq`, or the designated staging project). Double-check with `supabase status` before applying.
4. **Record the current migration list** by running S1 from the SQL review before applying anything. This becomes the baseline for rollback comparison.

---

## Expected Pre-Migration State

The 16 CC billing migrations listed below were developed after the production deployment recorded as Gate 15 (commit `4b6c0788`, 2026-09-29 08:44 IST). If staging mirrors the production DB from before that gate, **none of these 16 migrations will be present** and all 16 must be applied.

If staging was updated at any point between Sep 29 and Nov 14, some earlier migrations may already be applied. Run S1 first to confirm the actual baseline.

**How to check:**
```bash
npx supabase db query "SELECT version FROM supabase_migrations.schema_migrations WHERE version LIKE '20261108%' OR version LIKE '20261109%' ORDER BY version" --linked
```

---

## Migration Execution Order (Exact)

Apply migrations in this order. The Supabase CLI applies them in filename sort order, which matches — do not reorder.

| # | Version | File | Type | Depends On |
|---|---|---|---|---|
| 1 | 20261108000002 | reenable_statement_close_day | DDL marker | Base schema (accounts.statement_close_day column) |
| 2 | 20261108000003 | statement_close_day_reconciliation_note | DDL comment | — |
| 3 | 20261108000004 | apply_payment_to_obligation_rpc | RPC creation | `credit_card_payment_obligations`, `credit_card_payment_links` |
| 4 | 20261108000005 | reverse_payment_allocation_rpc | Column + RPC | `credit_card_payment_links` |
| 5 | 20261108000006 | payment_links_partial_unique_index | Partial index | `credit_card_payment_links` |
| 6 | 20261109000001 | capture_bank_and_transfer | Column additions | `accounts` |
| 7 | 20261109000002 | cc_foundation_tables | CREATE TABLE ×2 | `accounts`, `users` (via user_id FK) |
| 8 | 20261109000003 | cc_transfer_state | CREATE TABLE | `users` |
| 9 | 20261109000004 | cc_reconciliation_adjustments | CREATE TABLE | `credit_card_payment_obligations` |
| 10 | 20261109000005 | cc_payment_links_v2 | Column + CHECK | `credit_card_payment_links`, `cc_advance_pool` (#7) |
| 11 | 20261109000006 | cc_obligations_immutability | CREATE TRIGGER | `credit_card_payment_obligations` |
| 12 | 20261109000007 | cc_allocation_rpcs | 4 RPCs | `credit_card_payment_links`, `cc_advance_pool` (#7), `cc_transfer_state` (#8), `credit_card_payment_obligations` |
| 13 | 20261109000008 | reverse_payment_allocation_v2_rpc | RPC replacement | `credit_card_payment_links`, `cc_advance_pool` (#7), `cc_transfer_state` (#8) |
| 14 | 20261109000009 | deprecate_force_mark_paid | REPLACE FUNCTION | `credit_card_payment_obligations` |
| 15 | 20261109000010 | external_settlement_idempotency_rpc | RPC creation | `credit_card_payment_links`, `cc_advance_pool` (#7), `cc_transfer_state` (#8) |
| 16 | 20261109000011 | cc_obligations_due_date_immutability | REPLACE FUNCTION | `cc_obligation_immutability_check` (from #11) |

### Critical Dependency Chain

```
#7 cc_foundation_tables (creates cc_advance_pool)
  └─ #10 cc_payment_links_v2 (adds pool_id FK → cc_advance_pool)
  └─ #12 cc_allocation_rpcs (references cc_advance_pool)
  └─ #13 reverse_payment_allocation_v2_rpc (references cc_advance_pool)
  └─ #15 external_settlement_idempotency_rpc (references cc_advance_pool)

#8 cc_transfer_state (creates cc_transfer_state)
  └─ #12 cc_allocation_rpcs (references cc_transfer_state)
  └─ #13 reverse_payment_allocation_v2_rpc (references cc_transfer_state)
  └─ #15 external_settlement_idempotency_rpc (references cc_transfer_state)

#11 cc_obligations_immutability (creates cc_obligation_immutability_check function)
  └─ #16 cc_obligations_due_date_immutability (REPLACE of same function)
```

**Do not apply #10, #12, #13, or #15 before #7 and #8 are applied. Do not apply #16 before #11.**

---

## Apply Command

```bash
npx supabase db push --linked
```

This applies all pending migrations from `supabase/migrations/` to the linked project (`wjaxxoselhlbjrtuhqlq`) in filename sort order. Supabase records each applied migration in `supabase_migrations.schema_migrations` and skips already-applied ones.

**Do NOT apply only a subset manually.** The dependency chain above means partial application will leave the schema in an invalid state. If a migration fails mid-way, check the error, fix the migration file if needed, then re-run `db push`. Supabase tracks which migrations have been applied and will only retry the failed one.

---

## Post-Migration Verification

After applying, run S1–S4 from the SQL review immediately:

```bash
# S1: confirm all 16 migrations registered
npx supabase db query "SELECT version FROM supabase_migrations.schema_migrations WHERE version LIKE '20261108%' OR version LIKE '20261109%' ORDER BY version" --linked

# S2: trigger bound and enabled
npx supabase db query "SELECT tgname, tgenabled FROM pg_trigger WHERE tgrelid = 'public.credit_card_payment_obligations'::regclass AND tgname = 'cc_obligation_immutability'" --linked

# S3: due_date protection active
npx supabase db query "SELECT pg_get_functiondef(oid) LIKE '%due_date%' AS protects_due_date FROM pg_proc WHERE proname = 'cc_obligation_immutability_check'" --linked

# S4: RLS enabled
npx supabase db query "SELECT tablename, rowsecurity FROM pg_tables WHERE tablename IN ('credit_card_payment_obligations','credit_card_payment_links','cc_advance_pool','cc_transfer_state','cc_reconciliation_adjustments') ORDER BY tablename" --linked
```

Expected: S1 = 16 rows, S2 = `tgenabled='O'`, S3 = `true`, S4 = all 5 rows `rowsecurity=true`.

---

## Rollback Considerations

Supabase migrations are **not automatically reversible**. Each migration's rollback must be performed manually.

| Migration | Type | Rollback Complexity |
|---|---|---|
| 20261108000002–000003 | DDL markers / comments | Low — no behavior change |
| 20261108000004–000005 | RPC + index | Medium — DROP FUNCTION, DROP INDEX |
| 20261109000002–000005 | CREATE TABLE | High — DROP TABLE (data loss if rows exist) |
| 20261109000006 | CREATE TRIGGER | Low — DROP TRIGGER (no schema change) |
| 20261109000007–000010 | RPCs | Medium — DROP FUNCTION |
| 20261109000011 | REPLACE FUNCTION | Low — REPLACE with prior function body from migration 20261109000006 |

**Rollback strategy:** If a staging issue is discovered post-migration, the preferred approach is to fix it forward (a new migration or application code fix) rather than roll back — especially if any CC data has been written. Table drops are destructive. The only safe rollback is `20261109000011` (function swap, no data loss).

---

## Snapshot Requirements

| Snapshot | When | Purpose |
|---|---|---|
| Pre-migration baseline | Before `db push` | Restore point if migration fails catastrophically |
| Post-migration, pre-deploy | After S1–S4 pass | Restore point if app deploy causes data corruption |

Snapshot retention: keep both snapshots for at least 7 days after staging go-live.

---

*Phase 7H.4 | Do not apply migrations until S1–S15 and the validation checklist are both reviewed.*
