-- Phase AI-1: Spensa AI consent columns on profiles.
--
-- Adds two nullable columns that together record whether the user has
-- explicitly consented to Spensa using financial data that may include
-- aggregate figures from Gmail-imported transactions.
--
-- Design rationale:
--   * spensa_ai_consent_at  — when consent was given (NULL = no consent).
--     Revocation is represented by setting this back to NULL, so the
--     column is both the flag and the audit timestamp in one.
--   * spensa_ai_consent_version — identifier of the consent text
--     presented at the time, allowing future consent-text changes to
--     require renewed acknowledgement without a schema migration.
--
-- What this consent covers:
--   Aggregate spending figures (Safe-to-Spend, Net Worth, cash-flow
--   totals, budget usage) that are sent to the user's configured AI
--   provider may reflect Gmail-imported transactions.  Individual Gmail
--   transaction records (merchant names, dates, descriptions) are still
--   excluded from AI tools regardless of this flag.
--
-- What this consent does NOT cover:
--   * Sending raw Gmail email content to an AI provider — requires a
--     separate Phase AI-2 consent.
--   * Invoice or attachment processing — requires a separate consent.
--   * Any future platform-provided AI service — requires a separate
--     consent at that time.
--
-- RLS: profiles is already row-level secured to the owning user via the
-- existing "Users can CRUD their own profile" policy family.  No
-- additional policy is needed for these columns.

ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS spensa_ai_consent_at  TIMESTAMPTZ DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS spensa_ai_consent_version TEXT      DEFAULT NULL;

COMMENT ON COLUMN public.profiles.spensa_ai_consent_at IS
  'Timestamp when the user explicitly consented to Spensa AI processing '
  'financial data that may include aggregate figures from Gmail-imported '
  'transactions.  NULL means no consent has been given.  Revocation sets '
  'this back to NULL.';

COMMENT ON COLUMN public.profiles.spensa_ai_consent_version IS
  'Version tag of the consent disclosure text presented when consent was '
  'recorded.  Allows future consent-text changes to require re-acknowledgement.';
