-- Reconciles the parts of 20261228000001_add_network_to_accounts that never reached production.
-- Idempotent: grant is repeatable; constraint added only if missing.
GRANT UPDATE (card_network) ON public.accounts TO authenticated;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.accounts'::regclass
      AND conname = 'accounts_card_network_values'
  ) THEN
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
  END IF;
END $$;

COMMENT ON COLUMN public.accounts.card_network IS
  'Card payment network for credit_card accounts. NULL for all other account types. Values: visa | mastercard | amex | discover | diners | jcb | unionpay | rupay | interac | eftpos | cartes_bancaires | elo | nets | other.';
