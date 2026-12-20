-- Spenmate -- Gmail sync NULL lease-expiry recovery (Phase 1D).
--
-- Root cause
-- ----------
-- Migration 20261220000002_gmail_sync_lease.sql added sync_lock_owner and
-- sync_lock_expires_at to gmail_connections AFTER the table already existed.
-- If a row was in sync_status='syncing' at the moment the migration ran,
-- it would retain sync_status='syncing' with sync_lock_expires_at=NULL.
-- The acquisition condition in acquireGmailSyncLock was:
--
--   sync_status != 'syncing' OR sync_lock_expires_at < now
--
-- A NULL comparison (NULL < now) evaluates to NULL (not TRUE) in SQL, so
-- the conditional UPDATE matched no row and the lock could NEVER be taken
-- over, permanently blocking sync for that user until they disconnected and
-- reconnected.
--
-- Fix
-- ---
-- The acquisition condition was extended to also match rows where
-- sync_lock_expires_at IS NULL (application-layer change). This migration
-- backfills any such stuck rows so the application fix is immediately
-- effective without requiring a disconnect/reconnect cycle.
--
-- The backfill resets the lock columns but preserves sync_status at 'idle'
-- (a future sync run will re-attempt and either succeed or record an error).
-- Only rows with the impossible (syncing, NULL expiry) state are touched.
--
-- Rollback
-- --------
-- No rollback needed: the update is idempotent and the original stuck state
-- had no legitimate meaning (no execution could have held a lock with no
-- expiry through the normal acquireGmailSyncLock path).

update gmail_connections
set
  sync_status       = 'idle',
  sync_lock_owner   = null,
  sync_lock_expires_at = null
where sync_status = 'syncing'
  and sync_lock_expires_at is null;
