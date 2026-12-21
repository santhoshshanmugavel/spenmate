-- Spenmate -- Gmail sync lease columns (Phase 1B Pass 1 reliability).
--
-- The original sync lock (sync_status = 'syncing') had no expiry: a crashed
-- or interrupted execution left the user's connection permanently locked
-- until disconnect/reconnect. These two columns turn the lock into a
-- lease with an owner:
--
--   sync_lock_owner      -- opaque token generated per execution; only the
--                           owner may release the lock or write sync state.
--                           Prevents a stale execution from overwriting a
--                           newer execution's cursor/status after takeover.
--   sync_lock_expires_at -- lease deadline. A 'syncing' row whose lease has
--                           expired may be taken over atomically by the next
--                           execution (conditional UPDATE on expiry), which
--                           is safe because ownership is re-assigned in the
--                           same statement and the old owner can no longer
--                           pass the owner check.
--
-- Both are nullable: normal rows have no lock. Service-role only -- the
-- authenticated role has no reason to read or write them, and the existing
-- RLS policies on gmail_connections already scope any access to the row
-- owner; these columns carry no credential material.
--
-- Rollback: alter table gmail_connections
--             drop column sync_lock_owner,
--             drop column sync_lock_expires_at;

alter table gmail_connections
  add column if not exists sync_lock_owner uuid,
  add column if not exists sync_lock_expires_at timestamptz;

comment on column gmail_connections.sync_lock_owner is
  'Opaque owner token of the execution currently holding the sync lease. NULL when no lock.';
comment on column gmail_connections.sync_lock_expires_at is
  'Lease deadline for the sync lock. Expired leases may be taken over atomically.';
