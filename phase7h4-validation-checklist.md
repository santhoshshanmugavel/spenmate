# Phase 7H.4 — Staging Validation Checklist

> Manual validation to be run against staging after migrations are applied.  
> No automatic repair. Each item requires a human verifier.  
> Date: 2026-11-14

---

## Prerequisites

Before starting validation:
- [ ] All 16 CC billing migrations applied (S1 returns 16 rows)
- [ ] S2–S4 pass (trigger active, RLS enabled)
- [ ] S5–S15 run against staging data with 0 anomalies (or anomalies reviewed and accepted)
- [ ] At least one test CC account with `payment_due_day` configured on staging
- [ ] At least one test CC account with `statement_close_day` configured (two-date)
- [ ] A test bank account to send payments from

---

## 1 — Two-Date Billing (statementCloseDay + billDueDay)

**Setup:** Use an account with both `statement_close_day` and `payment_due_day` configured.

- [ ] **Statement cycle computation** — `calculateCreditCardBillCycle` returns a snapshot with `mostRecentClosedCycle.cycleEnd = statement close date` (not due date).
- [ ] **Period boundaries** — `getCreditCardBillingStatus` creates/updates an obligation with `period_end = subtractOneDay(closeDate)` and `statement_date = closeDate`.
- [ ] **Due date shift** — When `paymentDueDay <= statementCloseDay` (same month), verify the due date shifts to the following month. Example: closeDay=20, dueDay=5 → Sep 20 close → due date Oct 5 (not Sep 5).
- [ ] **Due date NO shift** — When `paymentDueDay > statementCloseDay`, verify same-month due date is used. Example: closeDay=20, dueDay=25 → Sep 20 close → due date Sep 25.
- [ ] **Year boundary** — Dec close date with Jan due date. Example: closeDay=20, dueDay=5 → Dec 20 close → due date Jan 5 of next year.
- [ ] **Account card status** shows correct text ("Bill due in Nd", "Bill overdue by Nd", etc.) based on the **payment due date**, not the close date.

---

## 2 — Single-Date Legacy Billing (billDueDay only)

**Setup:** Use an account with `payment_due_day` set and `statement_close_day = null`.

- [ ] **Cycle computation** — `mostRecentClosedCycle.cycleEnd` = due date.
- [ ] **Period boundaries** — `period_end = subtractOneDay(dueDate)`, `statement_date = dueDate`.
- [ ] **Half-open cycle** — Transactions on exactly `dueDate` are attributed to the NEXT cycle, not the closing one. Verify via `isTransactionInBillCycle`.
- [ ] **Month-end clamping** — `billDueDay = 31` on a 30-day month → resolves to last day (e.g., Sep 30). Statement balance sums correctly for that period.
- [ ] **Existing single-date accounts unaffected** — Any pre-existing single-date CC account on staging continues to show correct bill status after migration.

---

## 3 — Multiple Cards Per User

- [ ] **Separate obligations per card** — Adding a payment to card A does not affect card B's obligation row.
- [ ] **Separate advance pools** — Overpayment on card A goes to card A's `cc_advance_pool` (not a shared pool).
- [ ] **Independent billing cycles** — Cards with different `payment_due_day` values each compute their own cycle independently.
- [ ] **S9 (no duplicate obligations)** — Run S9 against staging after each test payment to confirm no duplicate (account_id, statement_date) pairs are created.

---

## 4 — Statement Generation

- [ ] **Obligation created on first billing check** — When `getCreditCardBillingStatus` is called for a card with transactions in the closed cycle, an obligation row is created with `statement_balance_minor > 0`.
- [ ] **Obligation NOT created for zero-activity cycle** — If the closed cycle has no transactions, `statement_balance_minor = 0` and `status = 'paid'` (zero balance is trivially paid). The obligation row is still created but marked paid.
- [ ] **Idempotency** — Calling `getCreditCardBillingStatus` twice with the same cycle produces exactly one obligation row (upsert, not insert).
- [ ] **statement_date uniqueness** — Attempting to create a second obligation for the same `(account_id, statement_date)` is blocked by the unique constraint. Verify this via `upsertCreditCardObligation`'s conflict-on behavior.
- [ ] **Frozen balance immutability** — Once `original_statement_balance_minor` is set (obligation frozen), calling `getCreditCardBillingStatus` again with a different balance does NOT update `statement_balance_minor` or `period_start/end`. Verify by:
  1. Applying a payment (which freezes the obligation via `original_statement_balance_minor`).
  2. Calling `getCreditCardBillingStatus` again.
  3. Confirming `statement_balance_minor` and `period_start/end` are unchanged.
- [ ] **Frozen due_date immutability (Phase 7H.2)** — Change the account's `payment_due_day` after freezing. Call `getCreditCardBillingStatus` again. Confirm `dueDate` in the returned obligation is the ORIGINAL persisted value, not the new config value.

---

## 5 — Partial and Full Payment

- [ ] **Full payment** — `applyPaymentToObligation` with `amount >= statement_balance_minor` sets `status = 'paid'`, `paid_minor = statement_balance_minor`, `remaining_minor = 0`.
- [ ] **Partial payment** — `applyPaymentToObligation` with `amount < statement_balance_minor` sets `status = 'partial'`, `paid_minor = amount`, `remaining_minor = statement_balance_minor - amount`.
- [ ] **Multiple partial payments** — Each additional payment increments `paid_minor` and decrements the remaining. Status transitions from `'partial'` to `'paid'` once `remaining <= 0`.
- [ ] **Allocation link created** — Each payment creates a row in `credit_card_payment_links` with `reversed_at = null`.
- [ ] **S6 passes after payment** — `paid_minor` in the obligation matches the sum of active links.
- [ ] **Overpayment routing** — Payment that exceeds the obligation balance routes the excess to `cc_advance_pool`. Verify: `remaining_minor = 0`, `cc_advance_pool.remaining_minor = overpaid_amount`.

---

## 6 — Advance Payment

- [ ] **Pool creation** — Sending a payment to a CC account that has no open obligation creates an `cc_advance_pool` row.
- [ ] **Pool allocation on statement generation** — When an obligation is later created, the advance is automatically applied (via `allocate_cc_transfer` RPC). Verify `paid_minor > 0` on the new obligation if pool balance covered it.
- [ ] **Partial pool coverage** — If the pool balance is less than the statement balance, `status = 'partial'` and `remaining_minor = statement_balance_minor - pool_balance`.
- [ ] **Pool depletion** — After full allocation, `cc_advance_pool.remaining_minor = 0` and `status = 'fully_allocated'` (or equivalent).

---

## 7 — Payment Reversal

- [ ] **Single payment reversal** — `reverse_payment_allocation_v2` sets `reversed_at` on all links for a transaction, decrements `paid_minor` on each obligation, and restores `cc_advance_pool.remaining_minor` for any overpayment that was pooled.
- [ ] **Status regression** — Reversing a payment that had made an obligation `'paid'` returns it to `'unpaid'` or `'partial'` as appropriate.
- [ ] **Idempotent reversal** — Calling the reversal RPC twice for the same transaction does not double-reverse. The second call should be a no-op (or return an error).
- [ ] **S5 passes after reversal** — No duplicate active links for the same (obligation_id, transaction_id).
- [ ] **S6 passes after reversal** — `paid_minor` matches sum of remaining active links.

---

## 8 — External Settlement

- [ ] **External settlement RPC** — `external_settlement_idempotency_rpc` (migration 20261109000010) creates a link and updates `paid_minor` atomically.
- [ ] **Idempotency key enforced** — Calling the RPC twice with the same idempotency key does not double-credit the obligation.
- [ ] **S5 passes** — No duplicate links after repeated external settlement attempts.

---

## 9 — Frozen Statement Immutability

- [ ] **statement_balance_minor blocked** — Attempting a direct `UPDATE` to `statement_balance_minor` on a frozen obligation raises `statement_balance_frozen: statement_balance_minor is immutable after original_statement_balance_minor is set`.
- [ ] **period_start/period_end blocked** — Same; raising the correct error.
- [ ] **due_date blocked (Phase 7H.2)** — Attempting to UPDATE `due_date` on a frozen obligation raises `statement_balance_frozen: due_date is immutable after original_statement_balance_minor is set`.
- [ ] **paid_minor still mutable** — `paid_minor`, `status`, and `updated_at` can still be updated on frozen obligations (settlement fields). Verify by applying a payment to a frozen obligation — no trigger error.
- [ ] **Trigger fires via service_role** — Trigger is created with `tgenabled='O'` (ORIGIN), which fires even for `service_role` and `postgres` users. Confirm the immutability check is not bypassable via the Supabase dashboard editor.

---

## 10 — Upcoming Bills Integration

- [ ] **Upcoming projection** — The Upcoming Bills view shows the most recently closed cycle's bill with the correct amount and due date.
- [ ] **Two-date account in Upcoming** — For a two-date account, Upcoming shows the payment DUE date (not the statement close date) as the bill date.
- [ ] **Post-payment suppression** — After full payment, the closed-cycle bill no longer appears in Upcoming (or appears as "Paid"). The next open cycle's projected amount is shown instead.
- [ ] **Zero-balance suppression** — A cycle that closed with zero spending does not appear in Upcoming as an outstanding bill.

---

## 11 — Safe-to-Spend Calculation

- [ ] **Unpaid bill deducted** — `safeToSpend` deducts the full `remaining_minor` of any unpaid or partial obligation from the available balance.
- [ ] **Paid bill NOT deducted** — After full payment, `safeToSpend` removes the deduction. Verify by comparing Safe-to-Spend before and after payment.
- [ ] **Two-date account deduction uses due date** — The deduction is active from statement close date through the payment due date. Before the close date, there is no bill to deduct. After full payment, the deduction stops.
- [ ] **Multiple unpaid cards** — `safeToSpend` deducts the total remaining balance across all CC cards with active obligations.

---

## 12 — Notification Suppression After Full Payment

- [ ] **No "bill overdue" notification after payment** — After marking an obligation as fully paid, no "Bill overdue" notification is generated for that obligation, even if the due date has passed.
- [ ] **deriveCreditCardPaymentStatus returns 'paid'** — When `obligationStatus = 'paid'` OR `statementBalanceMinor = 0`, the status function returns `'paid'` regardless of due date. Verify by calling the billing status check after payment for an overdue obligation.
- [ ] **deriveCreditCardCardStatus returns 'paid' or 'no_bill'** — Account card shows "No bill due" or "Next bill due DATE" (not "Bill overdue") after full payment. Verify in the Accounts view.
- [ ] **Re-check after next cycle opens** — On the first day of the new cycle (after the previous close date), the account card shows the new cycle's upcoming due date, not the previous paid bill's status.

---

## Sign-Off Requirements

Each section must be manually verified by a tester before staging go-live.

| Section | Assigned To | Status |
|---|---|---|
| 1 — Two-date billing | | PENDING |
| 2 — Single-date billing | | PENDING |
| 3 — Multiple cards | | PENDING |
| 4 — Statement generation | | PENDING |
| 5 — Partial / full payment | | PENDING |
| 6 — Advance payment | | PENDING |
| 7 — Payment reversal | | PENDING |
| 8 — External settlement | | PENDING |
| 9 — Frozen immutability | | PENDING |
| 10 — Upcoming Bills | | PENDING |
| 11 — Safe-to-Spend | | PENDING |
| 12 — Notification suppression | | PENDING |

---

*Phase 7H.4 | Staging DB not yet inspected. All items PENDING.*
