-- Production-only hotfix: backfill any NULL action/entity_type rows that resulted
-- from the intermediate schema experiment, then restore NOT NULL constraints.
update public.audit_log set action = 'legacy_command' where action is null;
update public.audit_log set entity_type = 'unknown'       where entity_type is null;

alter table public.audit_log alter column action      set not null;
alter table public.audit_log alter column entity_type set not null;
