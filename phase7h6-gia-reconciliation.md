# Phase 7H.6 — Deliverable 3: Gia Reconciliation Requirements

> Read-only. No database writes.  
> Date: 2026-11-14

---

## Account State

| Field | Value |
|---|---|
| Account ID | `6edf8f1b-3b83-4372-a74d-c73fb4845064` |
| Name | Gia |
| Type | credit_card |
| payment_due_day | **null** |
| statement_close_day | **null** |
| is_archived | false |
| deleted_at | null |

---

## Transactions on this Account

| Transaction ID | Amount (minor) | Amount (₹) | occurred_at | Merchant | Description |
|---|---|---|---|---|---|
| 93481ded-... | 200,000 | ₹2,000 | 2026-09-11 18:30 UTC | null | null |
| 02badc6c-... | 200,000 | ₹2,000 | 2026-09-11 18:30 UTC | "" | "" |

**Observation:** Both transactions share the same `occurred_at` timestamp (2026-09-11 18:30:00 UTC) and the same amount (₹2,000). No merchant, no description on either. This may represent a duplicate entry or two distinct ₹2,000 transactions at the same second.

**This phase does not modify, merge, or delete these transactions.** The user must review whether both are intentional.

---

## Billing Configuration State

| Configuration | Present | Effect |
|---|---|---|
| `payment_due_day` | ❌ NULL | No due date can be computed |
| `statement_close_day` | ❌ NULL | No statement close date; single-date model would apply if payment_due_day were set |
| cc_obligations rows | ❌ None | No bills have been generated for this account |
| cc_advance_pool | Not checked | Not applicable without billing config |

**Conclusion:** The billing engine will not generate any cc_obligation for Gia until `payment_due_day` is set. The two existing transactions are "unbilled" — they exist in `transactions` but have never been attributed to a billing cycle or included in a statement.

---

## What Must Happen Before the Next Billing Cycle

The user must decide and act on the following:

### 1. Configure billing via `updateAccount`

To enable billing for Gia, call `updateAccount` with at minimum:

```
payment_due_day: <day of month, 1–31>
```

Optionally:

```
statement_close_day: <day of month, 1–31>   // for two-date model
```

If `statement_close_day` is omitted, the single-date model applies: `period_end = subtractOneDay(payment_due_day)`.

### 2. Decide on the two existing transactions

Once billing is configured, the two Sep 11 transactions will fall in a **past cycle** relative to the first billing due date. The billing engine's cycle computation begins from `payment_due_day` going forward. Whether the Sep 11 transactions are automatically attributed to a past cycle depends on the engine's retroactive cycle-creation behavior.

Action options (user decides, no automated action here):
- **Accept as unbilled history** — do nothing; Sep 11 transactions remain in the transactions table but not attributed to any cc_obligation. They will not appear in billing statements.
- **Manually reconcile** — use the reconciliation adjustment flow to attribute them to a manually created past obligation.

### 3. Verify no duplicate transaction

Review whether both Sep 11 transactions (same amount, same timestamp) are intentional. If one is a duplicate, it should be deleted or corrected via the standard `deleteTransaction` or `updateTransaction` command.

---

## Safety Confirmation

This deliverable:
- Documents the existing state only.
- Does NOT set `payment_due_day` or `statement_close_day` on Gia.
- Does NOT create any cc_obligation for Gia.
- Does NOT modify, merge, or delete the two existing transactions.
- Does NOT create an advance pool entry.

All of the above require explicit user action via the app or approved commands.

---

## Go/No-Go Impact

Finding F4 (originally: "Gia has 2 transactions, no payment_due_day — notify user") is updated with the transaction details.

**Classification unchanged:** non-blocking. Gia's missing billing config does not affect any other account's billing engine or any go/no-go criterion except D10 (which remains ⚠️ documented).

---

*Phase 7H.6 Deliverable 3 | Read-only. No writes. User must configure billing.*
