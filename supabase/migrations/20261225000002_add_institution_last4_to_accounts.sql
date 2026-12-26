-- Phase A1: Account/card identity contract — institution and last4.
--
-- Adds structured instrument identity to the accounts table. Both columns
-- are nullable to preserve backward compatibility with every existing
-- account row in production. The application layer enforces non-null values
-- for new bank and credit_card creation (createBankAccountSchema,
-- createCreditCardAccountSchema in @spencare/validation).
--
-- Recovery notes (application and database are separate concerns):
--
--   APPLICATION ROLLBACK (always safe, no data risk):
--     Vercel instant rollback to the previous deployment. The UI for
--     institution/last4 disappears; columns and data stay intact. No schema
--     change is needed. Preferred first response to any post-deploy issue.
--
--   DATABASE ROLLBACK — ONLY when no customer identity data has been written
--   AND the owner has separately authorized a destructive schema change:
--
--     Step 1 — Revoke the column-level UPDATE grants FIRST.
--               Column privileges cannot be revoked after the column is gone.
--       REVOKE UPDATE(institution, last4) ON public.accounts FROM authenticated;
--
--     Step 2 — Drop the columns. PostgreSQL automatically cascades the drop
--               to the accounts_last4_format CHECK constraint and to the
--               accounts_identity_idx partial index. No separate DROP CONSTRAINT
--               or DROP INDEX is needed or possible after this point.
--       ALTER TABLE public.accounts DROP COLUMN institution, DROP COLUMN last4;
--
--     Step 3 — Roll back or redeploy the application code so it no longer
--               references the absent columns.
--
--   AFTER customers have entered identity data: DO NOT DROP COLUMNS under any
--   circumstances. Use application rollback (Step above) to disable the UI
--   while retaining all customer-entered data. Data loss is never an acceptable
--   rollback strategy. Address any issue in a subsequent forward migration.
--
-- Migration is strictly additive — no existing rows are modified and no
-- existing constraints or indexes are changed.

ALTER TABLE public.accounts
  ADD COLUMN institution text,
  ADD COLUMN last4       text;

-- Exactly 4 ASCII decimal digits when present. Rejects:
--   whitespace        — '^[0-9]{4}$' requires digits only
--   Unicode lookalikes — PostgreSQL regex [0-9] matches ASCII 0–9 only
--   partial entries   — char_length = 4 is enforced by both conditions
--   full card numbers — length > 4 is rejected
-- NULL is explicitly allowed for legacy records (IS NULL short-circuits).
ALTER TABLE public.accounts
  ADD CONSTRAINT accounts_last4_format
    CHECK (last4 IS NULL OR (char_length(last4) = 4 AND last4 ~ '^[0-9]{4}$'));

-- Partial index for fast instrument matching (Phase A5: gmailCandidates
-- matchAccount() will query this index instead of scanning account names).
-- Excludes archived and soft-deleted accounts — inactive accounts are
-- never candidates for automatic Gmail matching.
CREATE INDEX accounts_identity_idx
  ON public.accounts (user_id, institution, last4)
  WHERE last4 IS NOT NULL
    AND is_archived = false
    AND deleted_at IS NULL;

COMMENT ON COLUMN public.accounts.institution IS
  'Display name of the financial institution or card issuer entered by the '
  'user (e.g. "HDFC Bank", "ICICI Bank", "IDFC FIRST Bank"). Required for '
  'new bank and credit_card accounts; NULL allowed for legacy records and '
  'account types that have no issuing institution (cash, investment, epfo). '
  'Stored exactly as entered; matched case-insensitively at query time.';

COMMENT ON COLUMN public.accounts.last4 IS
  'Instrument identifier suffix — semantics are type-specific: '
  'For type=bank: the last four digits of the BANK ACCOUNT NUMBER as it '
  'appears in account-based notifications (UPI, NEFT, IMPS: "account ending '
  'XXXX"). The debit card linked to this account may have a different suffix. '
  'Debit-card alerts always route to Review (Phase A1-R6): the debit-card '
  'suffix is a separate identifier from the bank account suffix. '
  'For type=credit_card: the last four digits of the CREDIT CARD NUMBER as '
  'it appears in card alerts ("credit card ending XXXX"). '
  'Exactly 4 ASCII decimal characters (0–9); leading zeroes are preserved '
  '(stored as text, never integer). Required for new bank and credit_card '
  'accounts; NULL allowed for legacy records and account types without a '
  'numeric suffix. NEVER store full account/card numbers or CVV here.';

-- Allow the authenticated role to UPDATE only the two new identity columns.
-- The existing column-level UPDATE grants (name, statement_close_day,
-- payment_due_day, due_date_relationship) are set by earlier migrations.
-- INSERT is covered by the existing table-level INSERT grant on accounts.
-- SELECT is covered by the existing table-level SELECT grant on accounts.
-- RLS (update own accounts policy) continues to scope all mutations to the
-- row-owner — this grant does not change any RLS policy.
GRANT UPDATE(institution, last4) ON public.accounts TO authenticated;
