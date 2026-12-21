-- Spenmate -- Gmail connections authenticated-role grant hardening.
--
-- ROOT CAUSE: 20261220000001 revoked SELECT on the encrypted_refresh_token
-- COLUMN only. A Postgres privilege check for a column read is satisfied by
-- EITHER a table-level OR a column-level grant, and 20260825043727_role_grants.sql
-- granted blanket SELECT/INSERT/UPDATE/DELETE on every public table to
-- authenticated (plus default privileges for future tables). The column-level
-- REVOKE was therefore a silent no-op -- exactly the bug already fixed for
-- security_settings in 20260826000002_security_settings_column_grants_fix.sql.
--
-- Table-level INSERT/UPDATE also let an authenticated session write
-- encrypted_refresh_token on its own row, even though every credential write in
-- the application goes through the service-role boundary
-- (gmailConnectionsRepo.ts).
--
-- FIX: revoke authenticated's table-level privileges on gmail_connections and
-- grant back only the non-sensitive metadata columns the session client needs
-- (getGmailConnection). encrypted_refresh_token, history_id and the sync-lease
-- columns receive no grant for authenticated. service_role keeps its Foundation
-- grants: all credential and sync operations are server-side only.
--
-- Rollback: restore the Foundation blanket grant with
--   grant select, insert, update, delete on gmail_connections to authenticated;
-- (not recommended -- it re-opens the credential-write path).
--
-- Re-verified live locally: authenticated REST reads of encrypted_refresh_token
-- are denied while safe metadata columns remain readable.

revoke select, insert, update, delete on gmail_connections from authenticated;
revoke select, insert, update, delete on gmail_connections from anon;

grant select (
  id,
  user_id,
  google_email,
  scopes,
  sync_status,
  last_sync_at,
  last_sync_error,
  candidates_found_last_sync,
  connected_at,
  revoked_at,
  created_at,
  updated_at
) on gmail_connections to authenticated;
