---
name: spenmate-financial-integrity
description: Preserve Spenmate's financial-domain invariants, precise money arithmetic, transaction semantics, Safe-to-Spend, and Net Worth calculations.
---

# Spenmate Financial Integrity

## Non-negotiable rule
Financial truth belongs to the domain/application layer. AI and UI explain calculated results; they must not independently recalculate or fabricate financial truth.

Read the current financial rules in `AGENTS.md`, inspect the relevant domain implementation, and verify tests before changing calculations.

## Money
- Use the repository's `Money` value object for arithmetic.
- Store and calculate amounts in integer minor units; do not use floating-point arithmetic for financial sums.
- Preserve currency precision and formatting boundaries.

## Transaction semantics documented in AGENTS.md
- Income and expense totals include only active rows of the matching type with no transfer pair.
- Transfers have paired debit/credit legs and are neither income nor expense.
- Goal contributions and withdrawals are not income or expense.
- Credit-card purchases are expenses; repayments are transfers, not new spending.
- Soft-deleted transactions must be excluded from active totals.

Always confirm these semantics against the current types and use cases before changing code.

## Safe-to-Spend and Net Worth
- Safe-to-Spend uses bank and cash balances; do not include credit availability or investment balances.
- Upcoming bills affect the displayed Safe-to-Spend calculation as specified by the current domain logic.
- Net Worth is assets minus liabilities.
- Credit limits are not assets; outstanding credit-card debt is a liability.
- Do not double-count informational goal starting amounts and actual goal-contribution transactions.

## Required validation
Test zero values, negative values where valid, large amounts, currency precision, transfers, soft deletes, credit-card repayment, goal contributions, missing data, and date-range boundaries as relevant.

Never silently change financial definitions. If a task appears to conflict with an invariant, stop and explain the conflict before implementing.
