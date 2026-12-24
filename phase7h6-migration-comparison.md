# Phase 7H.6 — Remote vs. Local Migration Comparison

> Read-only inspection. No migrations applied.  
> Date: 2026-11-14

---

## Summary

| Metric | Value |
|---|---|
| Local migration count | 115 |
| Remote migration count | 115 |
| Diff (local only) | **0 migrations** |
| Diff (remote only) | **0 migrations** |
| Out-of-order migrations | 0 |
| Duplicate versions | 0 |
| Local/remote parity | **EXACT MATCH** |

---

## ⚠️ CRITICAL FINDING — All 17 CC Billing Migrations Already Applied on Remote

The 17 Phase 7H CC billing migrations are all present in the remote `schema_migrations` table:

| # | Version | Local file | Remote applied |
|---|---|---|---|
| 1 | 20261108000001 | `mobile_idempotency_keys.sql` | ✅ |
| 2 | 20261108000002 | `reenable_statement_close_day.sql` | ✅ |
| 3 | 20261108000003 | `statement_close_day_reconciliation_note.sql` | ✅ |
| 4 | 20261108000004 | `apply_payment_to_obligation_rpc.sql` | ✅ |
| 5 | 20261108000005 | `reverse_payment_allocation_rpc.sql` | ✅ |
| 6 | 20261108000006 | `payment_links_partial_unique_index.sql` | ✅ |
| 7 | 20261109000001 | `capture_bank_and_transfer.sql` | ✅ |
| 8 | 20261109000002 | `cc_foundation_tables.sql` | ✅ |
| 9 | 20261109000003 | `cc_transfer_state.sql` | ✅ |
| 10 | 20261109000004 | `cc_reconciliation_adjustments.sql` | ✅ |
| 11 | 20261109000005 | `cc_payment_links_v2.sql` | ✅ |
| 12 | 20261109000006 | `cc_obligations_immutability.sql` | ✅ |
| 13 | 20261109000007 | `cc_allocation_rpcs.sql` | ✅ |
| 14 | 20261109000008 | `reverse_payment_allocation_v2_rpc.sql` | ✅ |
| 15 | 20261109000009 | `deprecate_force_mark_paid.sql` | ✅ |
| 16 | 20261109000010 | `external_settlement_idempotency_rpc.sql` | ✅ |
| 17 | 20261109000011 | `cc_obligations_due_date_immutability.sql` | ✅ |

The remote is at migration `20261109000011` — the final Phase 7H migration. There are **zero pending CC billing migrations** on the remote.

This directly invalidates the Phase 7H.5 premise: *"The staging DB is at Gate-15 baseline (20260929000001) and CC billing migrations are pending."*

---

## Sequential Gap

Both local and remote share the same gap in the `20260913` sequence:

| Present | Missing |
|---|---|
| 20260913000001 | **20260913000002** (never existed) |
| 20260913000003 | |

The gap is consistent across both environments. No local/remote drift. `20260913000002` was never created or was removed before it was ever applied. No action needed.

---

## Remote Cutoff Context

| Date | Version | Significance |
|---|---|---|
| Sep 29, 2026 | `20260929000001_gate_billing_days_to_credit_card.sql` | Phase 7H planning "Gate 15" baseline |
| Nov 9, 2026 | `20261109000011_cc_obligations_due_date_immutability.sql` | **Current remote state — all CC migrations applied** |

The remote is 42 migrations ahead of the planning baseline. It is not a staging snapshot at Gate 15. It has been continuously updated through the full Phase 7H migration batch.

---

## Implication for Phase 7H.5 Runbook

Phase 7H.5 runbook Step 1 (migration history comparison) would yield:

```
Staging cutoff version: 20261109000011
CC billing migrations already applied: 17/17
Total pending migrations: 0
```

The runbook's Step 4 (`npx supabase db push --remote`) would apply **zero new migrations**. The migration phase of Phase 7H.5 is already complete on the remote, though it was executed outside the documented procedure.

---

*Phase 7H.6 | No migrations applied. Read-only inspection.*
