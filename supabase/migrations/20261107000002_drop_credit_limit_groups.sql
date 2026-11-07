-- Remove Shared Credit Limits feature
ALTER TABLE public.accounts DROP COLUMN IF EXISTS limit_group_id;
DROP TABLE IF EXISTS public.account_limit_groups;
DROP TABLE IF EXISTS public.credit_limit_groups CASCADE;
