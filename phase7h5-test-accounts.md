# Phase 7H.5 — Test-Account Matrix

> Synthetic data only. Do not use real user accounts or real transaction data.  
> Date: 2026-11-14

---

## Overview

Eight controlled test accounts cover all 12 validation checklist scenarios. Each account exists under a **dedicated staging test user** (create one if none exists) that is isolated from real user data.

Create all accounts and transactions **before** running billing validations. All amounts are in minor units (paise for INR).

---

## Test User

| Field | Value |
|---|---|
| Email | `staging-test@spencare.test` (synthetic, not a real inbox) |
| Purpose | Isolated owner of all test accounts below |
| Creation | Via Supabase dashboard user creation OR auth API in a test script |

---

## Account Matrix

### A1 — Single-Date, Current Cycle, Unpaid

| Field | Value |
|---|---|
| Name | `Test Card A1 — Single Unpaid` |
| Type | `credit_card` |
| `payment_due_day` | `10` |
| `statement_close_day` | null |
| **Purpose** | Baseline single-date billing, unpaid statement |
| Validation scenarios | §2 (single-date), §4 (statement generation), §5 (full payment), §11 (Safe-to-Spend) |

**Setup transactions:**
- Add ₹5,000 (500,000 minor) debit transaction with `occurred_at` = 1st of the most recently closed cycle. This should appear in the closed cycle's statement balance.
- Add ₹1,000 (100,000 minor) debit transaction in the OPEN cycle (after the close date). This should NOT appear in the closed statement.

**Expected state after first `getCreditCardBillingStatus` call:**
- `statement_balance_minor = 500,000`
- `status = 'unpaid'`
- `period_end = subtractOneDay(closeDate)` ✓

---

### A2 — Single-Date, Current Cycle, Partial

| Field | Value |
|---|---|
| Name | `Test Card A2 — Single Partial` |
| `payment_due_day` | `15` |
| `statement_close_day` | null |
| **Purpose** | Partial payment, status lifecycle |
| Validation scenarios | §5 (partial payment), §6 (advance overage), §11 (Safe-to-Spend partial) |

**Setup:**
- 1× ₹8,000 (800,000 minor) debit in closed cycle
- Apply ₹3,000 (300,000 minor) payment → status should be `'partial'`

**Expected state:**
- `statement_balance_minor = 800,000`, `paid_minor = 300,000`, `status = 'partial'`
- `remaining_minor = 500,000`

---

### A3 — Single-Date, Paid This Cycle

| Field | Value |
|---|---|
| Name | `Test Card A3 — Single Paid` |
| `payment_due_day` | `20` |
| `statement_close_day` | null |
| **Purpose** | Paid-state suppression in Upcoming and notifications |
| Validation scenarios | §5 (full payment), §10 (Upcoming suppression), §12 (notification suppression) |

**Setup:**
- 1× ₹2,000 (200,000 minor) debit in closed cycle
- Apply ₹2,000 full payment → status = `'paid'`

**Expected state:**
- `status = 'paid'`, `paid_minor = 200,000`, `remaining_minor = 0`
- Upcoming Bills: no bill shown; next cycle due date shown if open cycle has spend

---

### A4 — Single-Date, Advance Payment

| Field | Value |
|---|---|
| Name | `Test Card A4 — Advance` |
| `payment_due_day` | `25` |
| `statement_close_day` | null |
| **Purpose** | Advance payment pool creation and auto-allocation |
| Validation scenarios | §6 (advance payment), §5 (pool depletion) |

**Setup:**
- Send ₹4,000 (400,000 minor) payment BEFORE any statement closes (or before billing is configured). This creates a `cc_advance_pool` row.
- Then add ₹3,000 (300,000 minor) debit in the closed cycle and call `getCreditCardBillingStatus`.

**Expected state:**
- Advance pool auto-allocates ₹3,000 to the new obligation → `paid_minor = 300,000`, `status = 'paid'`
- Remaining pool: `remaining_minor = 100,000`

---

### A5 — Single-Date, Reversal

| Field | Value |
|---|---|
| Name | `Test Card A5 — Reversal` |
| `payment_due_day` | `5` |
| `statement_close_day` | null |
| **Purpose** | Payment reversal cascade |
| Validation scenarios | §7 (reversal), status regression |

**Setup:**
- 1× ₹6,000 (600,000 minor) debit in closed cycle
- Apply ₹6,000 full payment → status = `'paid'`
- Call `reverse_payment_allocation_v2` on that payment → status must revert to `'unpaid'`

**Expected state post-reversal:**
- `paid_minor = 0`, `status = 'unpaid'`, `remaining_minor = 600,000`
- `credit_card_payment_links`: the link row has `reversed_at IS NOT NULL`

---

### A6 — Two-Date, Due Date Shifts to Next Month

| Field | Value |
|---|---|
| Name | `Test Card A6 — Two-Date (shift)` |
| `payment_due_day` | `5` |
| `statement_close_day` | `20` |
| **Purpose** | Two-date billing, due-date shifts to next month |
| Validation scenarios | §1 (two-date billing), §4 (frozen due_date), §9 (immutability) |

**Setup:**
- 1× ₹10,000 (1,000,000 minor) debit in the Sep 20–Oct 19 cycle (closed)
- Call `getCreditCardBillingStatus` → obligation created with `statement_date = Oct 20`, `due_date = Nov 5`

**Verification:**
- `due_date = Nov 5` ← payment_due_day=5 < statement_close_day=20 → shifts to next month ✓
- `period_end = Oct 19` = subtractOneDay(Oct 20) ✓
- After freezing: change `payment_due_day` to 10; call status again; `due_date` must still be `Nov 5` (Phase 7H.2 F1 test)

---

### A7 — Two-Date, Same-Month Due (No Shift)

| Field | Value |
|---|---|
| Name | `Test Card A7 — Two-Date (no shift)` |
| `payment_due_day` | `28` |
| `statement_close_day` | `20` |
| **Purpose** | Two-date billing, due date stays same month |
| Validation scenarios | §1 (no-shift scenario) |

**Setup:**
- 1× ₹5,000 (500,000 minor) debit in the closed cycle (closes on 20th of some month)

**Verification:**
- `due_date = same month 28` (28 > 20, no shift needed) ✓

---

### A8 — Multiple Cards Same User, External Settlement

| Field | Value |
|---|---|
| Name | `Test Card A8a — Multi Card 1`, `Test Card A8b — Multi Card 2` |
| `payment_due_day` | A8a: `10`, A8b: `20` |
| `statement_close_day` | null for both |
| **Purpose** | Multiple cards per user, external settlement, tenant isolation |
| Validation scenarios | §3 (multiple cards), §8 (external settlement) |

**Setup for A8a:**
- 1× ₹3,000 (300,000 minor) debit in closed cycle
- Apply via external settlement RPC with a synthetic idempotency key

**Setup for A8b:**
- 1× ₹7,000 (700,000 minor) debit in closed cycle
- Apply full payment normally

**Verification:**
- A8a and A8b obligations are independent — paying A8a does not affect A8b
- External settlement idempotency: calling the RPC twice with the same key does not double-credit
- S6: `paid_minor` matches sum of active links for both independently

---

## Missing Configuration Account

### A9 — No payment_due_day (control)

| Field | Value |
|---|---|
| Name | `Test Card A9 — Unconfigured` |
| `payment_due_day` | null |
| `statement_close_day` | null |
| **Purpose** | Confirm no silent billing, UI shows "No bill configured" |
| Validation scenarios | §2 (missing config), S14 baseline |

**Expected state:**
- `getCreditCardBillingStatus` returns null
- No obligation row created
- UI: "No bill configured"

---

## Checklist Coverage Matrix

| Scenario | A1 | A2 | A3 | A4 | A5 | A6 | A7 | A8 | A9 |
|---|---|---|---|---|---|---|---|---|---|
| §1 Two-date billing | | | | | | ✅ | ✅ | | |
| §2 Single-date | ✅ | ✅ | ✅ | ✅ | ✅ | | | ✅ | ✅ |
| §3 Multiple cards | | | | | | | | ✅ | |
| §4 Statement generation | ✅ | ✅ | | | | ✅ | ✅ | | |
| §5 Partial / full payment | ✅ | ✅ | ✅ | ✅ | ✅ | | | | |
| §6 Advance payment | | ✅ | | ✅ | | | | | |
| §7 Reversal | | | | | ✅ | | | | |
| §8 External settlement | | | | | | | | ✅ | |
| §9 Frozen immutability | | | | | | ✅ | | | |
| §10 Upcoming Bills | | | ✅ | | | ✅ | | | |
| §11 Safe-to-Spend | ✅ | ✅ | ✅ | | | | | | |
| §12 Notification suppression | | | ✅ | | | | | | |

---

## Setup Order

Create accounts and transactions in this order to avoid dependency issues:

1. Create staging test user
2. Create A9 (unconfigured) — verify "No bill configured" immediately
3. Create A1–A5 (single-date accounts) with transactions
4. Create A6–A7 (two-date accounts) with transactions
5. Create A8a–A8b with transactions
6. Run `getCreditCardBillingStatus` for each account to generate obligations
7. Apply payments as specified above
8. Begin validation checklist

---

*Phase 7H.5 | Synthetic data only. Do not use real accounts or real transaction history.*
