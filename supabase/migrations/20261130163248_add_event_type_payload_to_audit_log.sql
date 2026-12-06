-- Production-only hotfix 2026-11-30: add event_type/payload columns to audit_log
-- as part of a brief alternate audit schema experiment (resolved in 20261130164436).
alter table public.audit_log
  add column if not exists event_type text,
  add column if not exists payload     jsonb;
