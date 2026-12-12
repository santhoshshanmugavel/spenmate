# CF-10 — Itemized purchases remain one transaction

**Status:** Explicitly approved by the product owner on 2026-12-11 for the Multi-Item Transaction feature.
**Scope:** Optional item detail for expense transactions.

## Approval and unavailable references

The product owner explicitly approved this one-parent, categorized-child
architecture for this feature. The referenced `docs/architecture/system-model.md`
and `docs/architecture/design-decision-gate.md` were unavailable in this
worktree and in the locally available Git history. Accordingly, the earlier
claim that CF-10 had already been accepted could not be independently verified;
this record documents the explicit approval received for the present work.
This approval does not enable the existing `splitTransaction` operation.

## Decision

An itemized purchase is one `transactions` row with one account movement and
one or more child `transaction_items` rows. Child rows carry product name,
optional brand, amount, and category. Their positive integer minor-unit amounts
must sum exactly to the parent transaction amount.

The parent remains the source of truth for merchant, account, date, currency,
total, and existing transaction metadata. Legacy transactions remain unchanged:
they keep their transaction-level category and are not backfilled with
invented items.

## CF-09 boundary

This decision does not re-enable or redefine `splitTransaction`. The codebase
comments currently say that feature remains disabled. Itemization does not
create several transaction rows, split an account movement, or create several
merchant records. Child rows are descriptive/category-allocation detail for
one purchase only.

## Financial treatment

- Parent totals, account movement, merchant totals, and transaction counts use
  the parent once.
- Category spending and category budgets use item amounts for itemized
  expenses and the parent category/amount for legacy expenses, never both.
- A refund remains a separately auditable income-type transaction with a
  reference to the original item. It changes account state once, is not counted
  as income, and offsets spending in that item's category.
- Removing an item while editing is a financial correction to the purchase;
  it adjusts the parent total and account movement atomically. A returned item
  is not removed: it requires a linked refund event.

## Compatibility and security

No historical item records are fabricated. Transaction/item/refund writes are
atomic database operations. Row-level security and database ownership checks
must enforce user ownership for every referenced transaction, item, and
category. Itemized totals are validated at commit time as defense in depth.

## Rationale

The requested capability is product-level detail inside one purchase, not the
previously disabled operation of splitting a transaction into multiple ledger
rows. Keeping a single parent financial event prevents duplicate account
movement while allowing category calculations to reflect the products
actually purchased.
