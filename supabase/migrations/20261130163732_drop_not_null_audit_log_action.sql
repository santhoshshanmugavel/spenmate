-- Production-only hotfix: temporarily make action nullable during schema experiment.
-- NOT NULL restored in 20261130164436.
alter table public.audit_log alter column action drop not null;
