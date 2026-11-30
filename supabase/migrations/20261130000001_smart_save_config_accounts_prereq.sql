-- Pre-A: Prerequisite UNIQUE constraints for smart_save_config_accounts composite FKs.
--
-- accounts(id) is PK so UNIQUE(id, currency) adds no duplicate rows.
-- smart_save_configs(id) is PK so UNIQUE(id, currency) adds no duplicate rows.
-- Both constraints are needed to target them from composite foreign keys in Migration A.

ALTER TABLE public.accounts
  ADD CONSTRAINT accounts_id_currency_unique UNIQUE (id, currency);

ALTER TABLE public.smart_save_configs
  ADD CONSTRAINT smart_save_configs_id_currency_unique UNIQUE (id, currency);
