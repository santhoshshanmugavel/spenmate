-- A: Create smart_save_config_accounts join table.
--
-- Composite FKs on (config_id, currency) and (account_id, currency) guarantee
-- that a config and its selected account always share the same currency.
-- Only bank accounts may be selected (enforced by trigger in Migration B).
-- New accounts are NEVER auto-inserted — the user opts in explicitly.

CREATE TABLE public.smart_save_config_accounts (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  config_id   uuid    NOT NULL,
  account_id  uuid    NOT NULL,
  currency    text    NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),

  -- Composite FK: config must exist and share the same currency.
  CONSTRAINT fk_config_currency
    FOREIGN KEY (config_id, currency)
    REFERENCES public.smart_save_configs (id, currency)
    ON DELETE CASCADE,

  -- Composite FK: account must exist and share the same currency.
  CONSTRAINT fk_account_currency
    FOREIGN KEY (account_id, currency)
    REFERENCES public.accounts (id, currency)
    ON DELETE CASCADE,

  -- One account can be selected at most once per config.
  CONSTRAINT uq_config_account UNIQUE (config_id, account_id)
);

-- Index to support the hot-path lookup isAccountSelectedForSmartSave.
CREATE INDEX idx_ssca_account_config ON public.smart_save_config_accounts (account_id, config_id);

-- RLS: users can only see and modify their own rows (via config ownership).
ALTER TABLE public.smart_save_config_accounts ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Users manage their own smart_save_config_accounts"
  ON public.smart_save_config_accounts
  FOR ALL
  USING (
    config_id IN (
      SELECT id FROM public.smart_save_configs WHERE user_id = auth.uid()
    )
  )
  WITH CHECK (
    config_id IN (
      SELECT id FROM public.smart_save_configs WHERE user_id = auth.uid()
    )
  );

COMMENT ON TABLE public.smart_save_config_accounts IS
  'Explicitly selected bank accounts that contribute to Smart Save for a given currency config. '
  'Only bank-type accounts are eligible (enforced by trigger). '
  'New accounts are never auto-added — the user opts in via Settings → Smart Save.';
