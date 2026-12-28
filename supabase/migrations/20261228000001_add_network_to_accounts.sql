-- Add card_network column to accounts for credit-card network identity.
--
-- Owner-approved card network list (Dec 2026 scope):
-- visa | mastercard | amex | discover | diners | jcb | unionpay | rupay |
-- interac | eftpos | cartes_bancaires | elo | nets | other
--
-- Design decisions:
--   - NULL is allowed: existing credit-card accounts and all non-credit-card
--     types have no network value. The UI enforces selection for NEW credit-
--     card records; existing rows stay NULL until the owner-approved identity-
--     completion journey.
--   - The enum is defined as a text CHECK constraint rather than a Postgres
--     ENUM type, following this codebase's established convention (see
--     accounts_last4_format, accounts_account_type_check). Adding values
--     later requires only a migration with ALTER TABLE … DROP CONSTRAINT /
--     ADD CONSTRAINT — no ENUM rewrite.
--   - Only credit_card rows should have a non-NULL network. Cash, bank,
--     investment, and epfo rows must stay NULL. This is NOT enforced by a
--     partial constraint here, to avoid trigger-ordering complexity; the
--     application layer enforces it via schema validation.

ALTER TABLE public.accounts
  ADD COLUMN card_network text;

ALTER TABLE public.accounts
  ADD CONSTRAINT accounts_card_network_values
    CHECK (
      card_network IS NULL
      OR card_network IN (
        'visa', 'mastercard', 'amex', 'discover', 'diners',
        'jcb', 'unionpay', 'rupay', 'interac', 'eftpos',
        'cartes_bancaires', 'elo', 'nets', 'other'
      )
    );

COMMENT ON COLUMN public.accounts.card_network IS
  'Card payment network for credit_card accounts. NULL for all other account '
  'types. Set by the user at card creation; updateable during identity completion. '
  'Values: visa | mastercard | amex | discover | diners | jcb | unionpay | '
  'rupay | interac | eftpos | cartes_bancaires | elo | nets | other.';

-- Grant update permission to authenticated users (same pattern as institution/last4).
GRANT UPDATE(card_network) ON public.accounts TO authenticated;
