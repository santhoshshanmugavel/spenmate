# Phase 7H.6 — Deliverable 1: Production Findings Closure Report

> Read-only. Documents existing findings without modification.  
> Date: 2026-11-14

---

## Purpose

This report documents the two categories of non-blocking production findings discovered during Phase 7H.6 read-only validation, without modifying any data.

---

## Finding F1 / F2: Two Legacy IDFC Obligations (IDFC Sep 20, Oct 20, 2026)

### What Was Found

Two cc_obligation rows for IDFC First Millennia exist with characteristics that differ from Phase 7H obligations:

| Field | Value | Expected (Phase 7H) |
|---|---|---|
| `paid_minor > 0` | Yes | ✅ |
| `credit_card_payment_links` rows | 0 | ❌ Expected ≥ 1 |
| `original_statement_balance_minor` | NULL | ❌ Expected non-null (frozen) |
| `period_end` = `statement_date` | Yes | ❌ Should be subtractOneDay(statementDate) |

### Root Cause

These two obligations pre-date Phase 7H:
1. Created before the `subtractOneDay` convention was introduced (before commit f872876).
2. Paid via the old payment mechanism (before `credit_card_payment_links` table existed).
3. `original_statement_balance_minor = NULL` → they were never frozen by the Phase 7H immutability trigger.

### Financial Impact

None. Both obligations are fully paid (`paid_minor = statement_balance_minor`). The underlying balances are correct.

### Classification

| Attribute | Value |
|---|---|
| Type | Pre-Phase-7H legacy records |
| Blocking | **No** |
| Action required | **None** — document only |
| Cleanup | Optional, only after explicit user decision |

### Production Safety

These two rows have NOT been modified in this phase. They remain in their original state. Any future cleanup (e.g., backfilling `original_statement_balance_minor` or `credit_card_payment_links`) requires explicit user authorization.

---

## Finding F3: Seven SP1 Cross-Period Obligation Overlaps

### What Was Found

Seven pairs of cc_obligations across two accounts where the period ranges `[period_start, period_end]` overlap between consecutive obligations.

| Account | Transition | Pairs |
|---|---|---|
| IDFC First Millennia | Billing model: 20th due day → 5th due day | Multiple |
| HDFC Pixel Pay | Billing model: 5th due day → 2nd due day | Multiple |

### Root Cause

Billing model transitions (changing `payment_due_day`) cause the first obligation under the new model to overlap with the last obligation under the old model, until a full non-overlapping cycle completes.

### Financial Impact

None. All overlapping obligations are:
- Fully paid (`remaining_minor = 0`)
- Historical (not in the current active billing cycle)
- Current active billing cycles are correct with no overlaps

### Classification

| Attribute | Value |
|---|---|
| Type | Billing model transition artifacts |
| Blocking | **No** |
| Action required | **None** — document only |

### Production Safety

No SP1 overlapping records have been modified in this phase. They remain in their original state.

---

## Finding F4: Gia Account — Active Credit Card with No Billing Configuration

### What Was Found

Account "Gia" (`6edf8f1b-3b83-4372-a74d-c73fb4845064`):
- Type: credit_card
- payment_due_day: NULL
- statement_close_day: NULL
- is_archived: false
- Transactions: 2 (both ₹2,000, occurred 2026-09-11 18:30 UTC)
- cc_obligations: 0

No billing statement will be generated until `payment_due_day` is set.

**Additional observation:** Both transactions share identical `occurred_at` timestamps. User should verify whether this represents a duplicate or two intended ₹2,000 charges.

### Classification

| Attribute | Value |
|---|---|
| Type | Missing billing configuration |
| Blocking | **No** — only affects Gia; no other account affected |
| Action required | User must configure `payment_due_day` for Gia to enable CC billing |

**See Deliverable 3 (Gia Reconciliation Requirements) for full details.**

### Production Safety

Gia's account and transactions have NOT been modified in this phase.

---

## Finding F5 (New): Axis Google Pay Flex Account Transition

### What Was Found

Two rows named "Axis Google Pay Flex":
1. `is_archived = true`, `payment_due_day = null` — the old archived account
2. `is_archived = false`, `payment_due_day = 5` — the new active account with billing configured

### Root Cause

The user archived the old unconfigured card and created a new one with `payment_due_day = 5`. This is expected behavior — the `archiveAccount` → `createAccount` pattern for reconfiguring billing.

### Classification

| Attribute | Value |
|---|---|
| Type | Expected lifecycle transition |
| Blocking | **No** |
| Action required | None |

---

## Summary Table

| Finding | Description | Blocking | Action |
|---|---|---|---|
| F1 | IDFC Sep/Oct 20 obligations: paid_minor > 0, 0 payment links | No | Document only |
| F2 | Same 2 records: period_end = statement_date (pre-convention) | No | Document only |
| F3 | 7 SP1 cross-period overlaps (billing model transitions) | No | Document only |
| F4 | Gia: 2 transactions, no billing config | No | User: add payment_due_day |
| F5 | Axis Google Pay Flex: archived old, new active with payment_due_day=5 | No | None — resolved |

---

## Production Writes in This Phase

**None.** This report documents existing state only. No rows were inserted, updated, or deleted. No schema changes were applied.

---

*Phase 7H.6 Deliverable 1 | No writes. All findings documented without modification.*
