/**
 * Gmail synchronization command — Phase 1B Pass 1 (foundation only).
 *
 * This pass scans message metadata and maintains the incremental sync
 * cursor (historyId). It does NOT extract financial data, create
 * candidates or write to gmail_financial_candidates.
 *
 * Production activation gates (must all be satisfied before enabling
 * production scheduled sync):
 *  1. Google branding verification for spenmate.com approved.
 *  2. Google restricted-scope (gmail.readonly) data-access verification approved.
 *  3. Phase 1B extraction pass implemented and reviewed.
 *
 * Security invariants:
 *  - Refresh token decrypted server-side, used to obtain access token, then
 *    discarded — never stored, never passed between functions.
 *  - Access token used for one sync run, then discarded — never stored.
 *  - No Gmail message content is persisted in this pass.
 *  - No Gmail data is forwarded to Spensa or any AI provider.
 */

import {
  decryptSecret,
  getGmailEncryptedToken,
  updateGmailSyncState,
  acquireGmailSyncLock,
  getGmailConnection,
  refreshGmailAccessToken,
  listGmailMessages,
  getGmailProfile,
  listGmailHistory,
  GmailAuthError,
  GmailRateLimitError,
  type TypedSupabaseClient,
} from "@spencare/domain-infra";
import type { AuthContext } from "../types.js";

/** Maximum messages fetched in a single initial scan. */
const INITIAL_SYNC_MAX_RESULTS = 100;
/** Maximum history records per incremental page. */
const HISTORY_MAX_RESULTS = 100;

export type SyncGmailStatus =
  | "completed"
  | "skipped_concurrent"
  | "skipped_no_connection"
  | "auth_error"
  | "rate_limited"
  | "error";

export interface SyncGmailResult {
  status: SyncGmailStatus;
  messagesScanned: number;
  newHistoryId: string | null;
  /** Set when status is 'rate_limited'. */
  retryAfterSeconds?: number;
  /** Set when status is 'error' or 'auth_error'. Safe message only — no credentials. */
  error?: string;
}

/**
 * Runs one Gmail sync cycle for the authenticated user.
 *
 * Flow:
 * 1. Load connection — skip if none or inactive.
 * 2. Acquire sync lock — skip if another sync is running.
 * 3. Decrypt refresh token and obtain a short-lived access token.
 * 4. If history_id is null → initial bounded scan via messages.list,
 *    then capture historyId from Gmail profile.
 *    If history_id is set → incremental scan via history.list.
 * 5. Update sync state (historyId, status, timestamps).
 * 6. Release lock regardless of outcome.
 *
 * Access token is scoped to this function and not returned.
 * Message metadata is transient — not persisted in this pass.
 */
export async function syncGmailMessages(ctx: AuthContext): Promise<SyncGmailResult> {
  const keyHex = process.env.GMAIL_TOKEN_ENCRYPTION_KEY;
  const clientId = process.env.GMAIL_OAUTH_CLIENT_ID;
  const clientSecret = process.env.GMAIL_OAUTH_CLIENT_SECRET;
  if (!keyHex || !clientId || !clientSecret) {
    return { status: "error", messagesScanned: 0, newHistoryId: null, error: "Gmail credentials not configured." };
  }

  // 1. Load connection — verify active and retrieve historyId (service-role for historyId).
  const [publicConnection, syncConnection] = await Promise.all([
    getGmailConnection(ctx.supabase, ctx.userId),
    getGmailConnectionForSync(ctx.serviceRoleSupabase, ctx.userId),
  ]);
  if (!publicConnection || !publicConnection.isActive || !syncConnection?.isActive) {
    return { status: "skipped_no_connection", messagesScanned: 0, newHistoryId: null };
  }

  // 2. Acquire sync lock.
  const acquired = await acquireGmailSyncLock(ctx.serviceRoleSupabase, ctx.userId);
  if (!acquired) {
    return { status: "skipped_concurrent", messagesScanned: 0, newHistoryId: null };
  }

  try {
    // 3. Decrypt refresh token and obtain access token.
    const encryptedToken = await getGmailEncryptedToken(ctx.serviceRoleSupabase, ctx.userId);
    if (!encryptedToken) {
      await updateGmailSyncState(ctx.serviceRoleSupabase, ctx.userId, {
        syncStatus: "error",
        lastSyncError: "No encrypted token found.",
      });
      return { status: "auth_error", messagesScanned: 0, newHistoryId: null, error: "No credential." };
    }

    const refreshToken = decryptSecret(encryptedToken, keyHex);
    let accessToken: string;
    try {
      const tokenResult = await refreshGmailAccessToken(refreshToken, clientId, clientSecret);
      accessToken = tokenResult.accessToken;
    } catch (err) {
      const isAuth = err instanceof GmailAuthError;
      const msg = isAuth ? "Token refresh failed — credentials revoked." : "Token refresh failed.";
      await updateGmailSyncState(ctx.serviceRoleSupabase, ctx.userId, {
        syncStatus: "error",
        lastSyncError: msg,
      });
      return { status: "auth_error", messagesScanned: 0, newHistoryId: null, error: msg };
    }

    // 4. Scan messages — initial vs. incremental based on stored historyId.
    const currentHistoryId = syncConnection.historyId;

    let messagesScanned = 0;
    let newHistoryId: string | null = null;

    if (!currentHistoryId) {
      ({ messagesScanned, newHistoryId } = await runInitialScan(accessToken));
    } else {
      ({ messagesScanned, newHistoryId } = await runIncrementalScan(accessToken, currentHistoryId));
    }

    // 5. Update sync state.
    await updateGmailSyncState(ctx.serviceRoleSupabase, ctx.userId, {
      syncStatus: "success",
      historyId: newHistoryId,
      lastSyncError: null,
      candidatesFoundLastSync: 0,
    });

    return { status: "completed", messagesScanned, newHistoryId };

  } catch (err) {
    if (err instanceof GmailRateLimitError) {
      await updateGmailSyncState(ctx.serviceRoleSupabase, ctx.userId, {
        syncStatus: "error",
        lastSyncError: `Rate limited. Retry after ${err.retryAfterSeconds}s.`,
      });
      return {
        status: "rate_limited",
        messagesScanned: 0,
        newHistoryId: null,
        retryAfterSeconds: err.retryAfterSeconds,
      };
    }
    if (err instanceof GmailAuthError) {
      await updateGmailSyncState(ctx.serviceRoleSupabase, ctx.userId, {
        syncStatus: "error",
        lastSyncError: "Gmail credentials revoked or expired.",
      });
      return { status: "auth_error", messagesScanned: 0, newHistoryId: null, error: err.message };
    }
    const msg = err instanceof Error ? err.message : "Unknown sync error.";
    await updateGmailSyncState(ctx.serviceRoleSupabase, ctx.userId, {
      syncStatus: "error",
      lastSyncError: msg,
    });
    return { status: "error", messagesScanned: 0, newHistoryId: null, error: msg };
  }
}

// ---------------------------------------------------------------------------
// Internal scan helpers
// ---------------------------------------------------------------------------

interface ScanResult {
  messagesScanned: number;
  newHistoryId: string | null;
}

/**
 * Initial bounded scan: list up to INITIAL_SYNC_MAX_RESULTS message IDs,
 * then fetch the current historyId from the profile to initialize the cursor.
 * Message metadata is transient — not persisted in this pass.
 */
async function runInitialScan(accessToken: string): Promise<ScanResult> {
  const listResult = await listGmailMessages(accessToken, {
    maxResults: INITIAL_SYNC_MAX_RESULTS,
    q: "in:inbox",
  });

  // Capture historyId from profile to use as the incremental sync cursor.
  const profile = await getGmailProfile(accessToken);
  const newHistoryId = profile.historyId || null;

  return {
    messagesScanned: listResult.messages.length,
    newHistoryId,
  };
}

/**
 * Incremental scan: fetch history records since startHistoryId.
 * If historyId is too old (GmailAuthError with 404), resets to initial scan.
 * Message metadata is transient — not persisted in this pass.
 */
async function runIncrementalScan(accessToken: string, startHistoryId: string): Promise<ScanResult> {
  try {
    const historyResult = await listGmailHistory(
      accessToken,
      startHistoryId,
      HISTORY_MAX_RESULTS,
    );

    const addedMessages = historyResult.history.flatMap((h) => h.messages ?? []);
    return {
      messagesScanned: addedMessages.length,
      newHistoryId: historyResult.historyId,
    };
  } catch (err) {
    if (err instanceof GmailAuthError) {
      // History ID expired (> ~30 days) — fall back to initial scan to reset cursor.
      return runInitialScan(accessToken);
    }
    throw err;
  }
}

// ---------------------------------------------------------------------------
// History-ID aware connection fetch (service-role)
// ---------------------------------------------------------------------------

export interface GmailConnectionWithHistoryId {
  historyId: string | null;
  isActive: boolean;
  lastSyncAt: string | null;
}

/**
 * Fetches connection state including historyId for the sync orchestrator.
 * Service-role ONLY — historyId is not sensitive but lives on the same
 * row as the encrypted token, so we keep this function in the same access tier.
 */
export async function getGmailConnectionForSync(
  serviceClient: TypedSupabaseClient,
  userId: string,
): Promise<GmailConnectionWithHistoryId | null> {
  const { data, error } = await serviceClient
    .from("gmail_connections")
    .select("history_id, revoked_at, last_sync_at")
    .eq("user_id", userId)
    .maybeSingle();
  if (error) throw error;
  if (!data) return null;
  return {
    historyId: data.history_id ?? null,
    isActive: data.revoked_at === null,
    lastSyncAt: data.last_sync_at ?? null,
  };
}
