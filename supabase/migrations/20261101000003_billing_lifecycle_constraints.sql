-- Gap 1: Remove the accounts_credit_used_nonnegative constraint.
-- The payment RPCs (create_transaction / transfer) intentionally do NOT clamp
-- credit_used_minor at zero -- an overpayment producing a negative value is
-- treated as a credit balance owed to the cardholder (see comments in
-- 20260909000001_credit_card_transactions.sql). The constraint contradicts
-- that behaviour and will throw on the first overpayment, so it is dropped
-- here. The non-null / credit-card-only enforcement further down remains.
ALTER TABLE accounts DROP CONSTRAINT IF EXISTS accounts_credit_used_nonnegative;

-- Gap 2: Prevent non-credit-card accounts from having a limit group assigned.
-- limit_group_id on a bank or cash account is a data model error; the domain
-- logic (credit limit computation) only visits credit_card rows, so a
-- non-CC row with a group ID would silently produce wrong shared-utilisation
-- numbers. The constraint is enforced at the DB level so no application-layer
-- guard is required (defense in depth).
ALTER TABLE accounts
  ADD CONSTRAINT accounts_limit_group_credit_card_only
  CHECK (limit_group_id IS NULL OR type = 'credit_card');
