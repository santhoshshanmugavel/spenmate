-- Production-only hotfix: temporarily make entity_type nullable during schema experiment.
-- NOT NULL restored in 20261130164436.
alter table public.audit_log alter column entity_type drop not null;
