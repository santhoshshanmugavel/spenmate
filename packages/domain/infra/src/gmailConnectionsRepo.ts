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
        connected_at: new Date().toISOString(),
        revoked_at: null,
        last_sync_at: null,
        last_sync_error: null,
        candidates_found_last_sync: null,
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
    })
    .eq("user_id", userId);
  if (error) throw error;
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
