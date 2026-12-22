-- Retire the shared "System" categories for every account.
-- Archived, not deleted: existing transactions still reference these ids (FK), so history stays intact.
-- All category pickers/lists already filter `archived_at is null`, so they vanish everywhere.
-- Safe to re-run. Rollback: update categories set archived_at = null where user_id is null and is_system;
update categories
set archived_at = now()
where user_id is null
  and is_system = true
  and archived_at is null;
