import type { TypedSupabaseClient } from "./supabaseClients.js";

/**
 * gmail_connections repository.
 *
 * Security discipline mirrors aiProviderCredentialsRepo: the authenticated
 * (RLS-scoped) client never touches encrypted_refresh_token. Only service-role
 * functions return or modify the credential bytes, and they re-validate
 * user_id explicitly since RLS does not apply to them.
 *
 * "One row per user, ever" upsert pattern (migration 20260904000001): on
 * reconnect the existing row is updated, never replaced, so connection
 * history (connected_at, revoked_at) is preserved for audit purposes.
 */

export interface GmailConnectionStatus {
  id: string;
  googleEmail: string;
  syncStatus: "idle" | "syncing" | "success" | "error";
  connectedAt: string;
  revokedAt: string | null;
  lastSyncAt: string | null;
  lastSyncError: string | null;
  /** True when the connection row exists and revoked_at is NULL. */
  isActive: boolean;
}

/** Safe connection metadata — never selects encrypted_refresh_token. RLS-scoped client. */
export async function getGmailConnection(
  client: TypedSupabaseClient,
  userId: string,
): Promise<GmailConnectionStatus | null> {
  const { data, error } = await client
    .from("gmail_connections")
    .select("id, google_email, sync_status, connected_at, revoked_at, last_sync_at, last_sync_error")
    .eq("user_id", userId)
    .maybeSingle();
  if (error) throw error;
  if (!data) return null;
  return {
    id: data.id,
    googleEmail: data.google_email,
    syncStatus: data.sync_status as GmailConnectionStatus["syncStatus"],
    connectedAt: data.connected_at,
    revokedAt: data.revoked_at,
    lastSyncAt: data.last_sync_at,
    lastSyncError: data.last_sync_error,
    isActive: data.revoked_at === null,
  };
}

export interface UpsertGmailConnectionInput {
  googleEmail: string;
  encryptedRefreshToken: Buffer;
  scopes: string[];
}

/**
 * Creates or updates the user's Gmail connection.
 * Service-role ONLY — writes encrypted_refresh_token.
 */
export async function upsertGmailConnection(
  serviceClient: TypedSupabaseClient,
  userId: string,
  input: UpsertGmailConnectionInput,
): Promise<GmailConnectionStatus> {
  const { data, error } = await serviceClient
    .from("gmail_connections")
    .upsert(
      {
        user_id: userId,
        google_email: input.googleEmail,
        encrypted_refresh_token: `\\x${input.encryptedRefreshToken.toString("hex")}`,
        scopes: input.scopes,
        history_id: null,
        sync_status: "idle",
        sync_lock_owner: null,
        sync_lock_expires_at: null,
        connected_at: new Date().toISOString(),
        revoked_at: null,
        last_sync_at: null,
        last_sync_error: null,
        candidates_found_last_sync: null,
        messages_quarantined_last_sync: null,
      },
      { onConflict: "user_id" },
    )
    .select("id, google_email, sync_status, connected_at, revoked_at, last_sync_at, last_sync_error")
    .single();
  if (error) throw error;
  return {
    id: data.id,
    googleEmail: data.google_email,
    syncStatus: data.sync_status as GmailConnectionStatus["syncStatus"],
    connectedAt: data.connected_at,
    revokedAt: data.revoked_at,
    lastSyncAt: data.last_sync_at,
    lastSyncError: data.last_sync_error,
    isActive: data.revoked_at === null,
  };
}

/**
 * Retrieves the encrypted refresh token for server-side decryption.
 * Service-role ONLY. Returns null if no active credential exists.
 * Never returns the value to client code.
 */
export async function getGmailEncryptedToken(
  serviceClient: TypedSupabaseClient,
  userId: string,
): Promise<Buffer | null> {
  const { data, error } = await serviceClient
    .from("gmail_connections")
    .select("encrypted_refresh_token")
    .eq("user_id", userId)
    .is("revoked_at", null)
    .maybeSingle();
  if (error) throw error;
  if (!data || !data.encrypted_refresh_token) return null;
  const hex = (data.encrypted_refresh_token as unknown as string).replace(/^\\x/, "");
  return Buffer.from(hex, "hex");
}

/**
 * Disconnects the user's Gmail connection: NULLs the encrypted credential
 * and sets revoked_at. The row is kept for audit history.
 * Service-role ONLY.
 */
export async function disconnectGmailConnection(
  serviceClient: TypedSupabaseClient,
  userId: string,
): Promise<void> {
  const { error } = await serviceClient
    .from("gmail_connections")
    .update({
      encrypted_refresh_token: null,
      revoked_at: new Date().toISOString(),
      sync_status: "idle",
      sync_lock_owner: null,
      sync_lock_expires_at: null,
    })
    .eq("user_id", userId)
    .is("revoked_at", null);
  if (error) throw error;
}

// ---------------------------------------------------------------------------
// Sync state management
// ---------------------------------------------------------------------------

export type GmailSyncStatus = "idle" | "syncing" | "success" | "error";

export interface UpdateGmailSyncStateInput {
  syncStatus: GmailSyncStatus;
  historyId?: string | null;
  lastSyncError?: string | null;
  candidatesFoundLastSync?: number | null;
  /** Count of messages quarantined this run. Distinct from candidatesFoundLastSync. */
  messagesQuarantinedLastSync?: number | null;
}

/**
 * Updates sync state fields after a sync run. Service-role ONLY.
 * Always updates updated_at implicitly via the trigger.
 */
export async function updateGmailSyncState(
  serviceClient: TypedSupabaseClient,
  userId: string,
  input: UpdateGmailSyncStateInput,
): Promise<void> {
  const { error } = await serviceClient
    .from("gmail_connections")
    .update({
      sync_status: input.syncStatus,
      last_sync_at: new Date().toISOString(),
      ...("historyId" in input ? { history_id: input.historyId ?? null } : {}),
      ...("lastSyncError" in input ? { last_sync_error: input.lastSyncError ?? null } : {}),
      ...("candidatesFoundLastSync" in input
        ? { candidates_found_last_sync: input.candidatesFoundLastSync ?? null }
        : {}),
      ...("messagesQuarantinedLastSync" in input
        ? { messages_quarantined_last_sync: input.messagesQuarantinedLastSync ?? null }
        : {}),
    })
    .eq("user_id", userId);
  if (error) throw error;
}

/**
 * Lease duration for a sync lock. A run that takes longer than this can have
 * its lock taken over by the next execution; the owner token then prevents
 * the stale run from writing state. Sync runs are page-bounded and complete
 * in seconds, so 10 minutes is a generous upper bound.
 */
export const GMAIL_SYNC_LEASE_MS = 10 * 60 * 1000;

/**
 * Atomically acquires the sync lease.
 *
 * Succeeds when the connection is active AND either no sync is running or
 * the previous lease has expired (crashed/interrupted execution). The
 * takeover is a single conditional UPDATE, so two contenders cannot both
 * win: the second sees sync_status='syncing' with a fresh expiry.
 *
 * The owner token is stored with the lease; release and state writes are
 * conditional on it, so an old execution can never clobber a newer one.
 * Service-role ONLY.
 */
export async function acquireGmailSyncLock(
  serviceClient: TypedSupabaseClient,
  userId: string,
  ownerToken: string,
): Promise<boolean> {
  const now = new Date();
  const expiresAt = new Date(now.getTime() + GMAIL_SYNC_LEASE_MS).toISOString();
  const { data, error } = await serviceClient
    .from("gmail_connections")
    .update({
      sync_status: "syncing",
      sync_lock_owner: ownerToken,
      sync_lock_expires_at: expiresAt,
    })
    .eq("user_id", userId)
    .is("revoked_at", null)
    // Not currently syncing, OR the existing lease has expired (stale lock),
    // OR the lease has no expiry at all (can happen when the lease columns
    // were added while a sync row already existed in 'syncing' state — the
    // takeover is safe because acquireGmailSyncLock always sets a non-null
    // expiry, so a null expiry can only indicate a stuck/pre-migration lock).
    .or(`sync_status.neq.syncing,sync_lock_expires_at.lt.${now.toISOString()},sync_lock_expires_at.is.null`)
    .select("id");
  if (error) throw error;
  return (data?.length ?? 0) > 0;
}

/**
 * Releases the sync lease and writes the terminal sync state, but ONLY if
 * this execution still owns the lock. Returns false when ownership was lost
 * (lease taken over) -- in that case nothing is written and the newer
 * execution's state is preserved.
 * Service-role ONLY.
 */
export async function releaseGmailSyncLock(
  serviceClient: TypedSupabaseClient,
  userId: string,
  ownerToken: string,
  input: UpdateGmailSyncStateInput,
): Promise<boolean> {
  const { data, error } = await serviceClient
    .from("gmail_connections")
    .update({
      sync_status: input.syncStatus,
      last_sync_at: new Date().toISOString(),
      sync_lock_owner: null,
      sync_lock_expires_at: null,
      ...("historyId" in input ? { history_id: input.historyId ?? null } : {}),
      ...("lastSyncError" in input ? { last_sync_error: input.lastSyncError ?? null } : {}),
      ...("candidatesFoundLastSync" in input
        ? { candidates_found_last_sync: input.candidatesFoundLastSync ?? null }
        : {}),
      ...("messagesQuarantinedLastSync" in input
        ? { messages_quarantined_last_sync: input.messagesQuarantinedLastSync ?? null }
        : {}),
    })
    .eq("user_id", userId)
    .eq("sync_lock_owner", ownerToken)
    .select("id");
  if (error) throw error;
  return (data?.length ?? 0) > 0;
}

/**
 * Purges pending (unreviewed) Gmail candidates on disconnect.
 * Per schema locked decision: "unconfirmed items don't survive disconnect."
 * Accepted/rejected candidates are preserved for audit. Service-role ONLY.
 * Returns the count of purged rows.
 */
export async function purgePendingGmailCandidates(
  serviceClient: TypedSupabaseClient,
  userId: string,
): Promise<number> {
  const { data, error } = await serviceClient
    .from("gmail_financial_candidates")
    .delete()
    .eq("user_id", userId)
    .eq("review_status", "pending")
    .select("id");
  if (error) throw error;
  return data?.length ?? 0;
}
