-- Spenmate -- Gmail connections column-level privilege hardening (Phase 1A).
--
-- Closes the gap between application-layer credential isolation and
-- database-layer enforcement. The gmail_connections.encrypted_refresh_token
-- column must not be readable by the authenticated role -- consistent with
-- the existing pattern for channel_connections.encrypted_metadata
-- (20260913000003) and security_settings.totp_secret_encrypted
-- (20260826000001). The application layer already enforces this (the RLS
-- client never selects this column; getGmailEncryptedToken uses service-role
-- only), but adding the REVOKE closes the defence-in-depth gap: a user who
-- calls the PostgREST endpoint directly with their session JWT can no longer
-- read their own encrypted refresh token bytes even though they are useless
-- without the server-side AES-256-GCM key.

revoke select (encrypted_refresh_token) on gmail_connections from authenticated;
revoke select (encrypted_refresh_token) on gmail_connections from anon;
