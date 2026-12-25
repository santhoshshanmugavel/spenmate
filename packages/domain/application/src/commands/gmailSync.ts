/**
 * Gmail synchronization command — Phase 1D (extraction wired).
 *
 * Scan flow:
 *  1. Acquire the per-user sync lease with a per-execution owner token.
 *  2. Decrypt the refresh token; obtain a short-lived access token.
 *  3. Initial scan (no cursor) or incremental history scan to maintain the
 *     sync cursor (historyId). Cursor correctness invariants below apply.
 *  4. Metadata-first extraction pass: for each new message ID collected
 *     during the scan, fetch From/Subject/Date headers, pre-filter by
 *     financial sender, then fetch body text ONLY for matching messages.
 *     Attachments are never fetched.
 *  5. Run extraction + candidate persistence for each body-fetched message.
 *  6. Release the lease and persist terminal state, conditional on ownership.
 *
 * Production activation gates (must all be satisfied before enabling
 * production scheduled sync):
 *  1. Google branding verification for spenmate.com approved.
 *  2. Google restricted-scope (gmail.readonly) data-access verification approved.
 *
 * Cursor correctness invariants:
 *  - The history cursor is captured BEFORE the initial message listing, so
 *    any message arriving during the scan is discoverable via history (it
 *    may also appear in the listing — processing is idempotent).
 *  - A cursor never advances past data that was not fully enumerated: an
 *    incomplete initial scan persists no cursor, and an incomplete history
 *    scan persists only the last fully processed history record id.
 *
 * Security invariants:
 *  - Refresh token decrypted server-side, used to obtain access token, then
 *    discarded — never stored, never passed between functions.
 *  - Access token used for one sync run, then discarded — never stored.
 *  - Message body text is processed in memory only; not persisted.
 *  - No raw email content, sender/subject, or attachment data is stored.
 *  - No Gmail data is forwarded to Spensa or any AI provider.
 */

import { randomUUID } from "node:crypto";
import {
  decryptSecret,
  getGmailEncryptedToken,
  acquireGmailSyncLock,
  releaseGmailSyncLock,
  getGmailConnection,
  refreshGmailAccessToken,
  listGmailMessages,
  getGmailProfile,
  listGmailHistory,
  getGmailMessageMetadata,
  getGmailMessageText,
  GmailAuthError,
  GmailHistoryExpiredError,
  GmailRateLimitError,
  type TypedSupabaseClient,
} from "@spencare/domain-infra";
import { isLikelyFinancialSender } from "@spencare/domain-core";
import { processGmailMessageForCandidates } from "./gmailCandidates.js";
import type { AuthContext } from "../types.js";

/** Messages listed per page (Gmail API maximum for messages.list). */
const INITIAL_SCAN_PAGE_SIZE = 500;
/** Maximum pages enumerated in one initial scan (5000 message IDs). */
const INITIAL_SCAN_MAX_PAGES = 10;
/** History records per page. */
const HISTORY_PAGE_SIZE = 100;
/** Maximum history pages processed in one run (1000 records). */
const HISTORY_MAX_PAGES = 10;

/**
 * Initial-scan Gmail query.
 *
 * PROVISIONAL: `in:inbox` is not yet a ratified product decision. Bank
 * alerts are often archived or filtered out of the inbox, so this scope
 * may need to become e.g. `in:anywhere -in:spam -in:trash` with a
 * documented lookback window. The requirements page only mandates that
 * the lookback be explained to users and that coverage never be implied
 * when limited. Do not change without a product decision.
 */
const INITIAL_SCAN_QUERY = "in:inbox";

export type SyncGmailStatus =
  | "completed"
  | "partial"
  | "skipped_concurrent"
  | "skipped_no_connection"
  | "lock_lost"
  | "auth_error"
  | "rate_limited"
  | "error";

export interface SyncGmailResult {
  status: SyncGmailStatus;
  messagesScanned: number;
  candidatesFound: number;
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
 * 1. Verify an active connection exists (public metadata, RLS-scoped).
 * 2. Acquire the sync lease with a per-execution owner token.
 * 3. Re-read the history cursor after acquiring (freshest value).
 * 4. Decrypt the refresh token and obtain a short-lived access token.
 * 5. Initial scan (no cursor) or incremental history scan.
 * 6. Release the lease and persist terminal state, conditional on ownership.
 *
 * Access token is scoped to this function and not returned.
 * Message metadata is transient — not persisted in this pass.
 */
export async function syncGmailMessages(ctx: AuthContext): Promise<SyncGmailResult> {
  const keyHex = process.env.GMAIL_TOKEN_ENCRYPTION_KEY;
  const clientId = process.env.GMAIL_OAUTH_CLIENT_ID;
  const clientSecret = process.env.GMAIL_OAUTH_CLIENT_SECRET;
  if (!keyHex || !clientId || !clientSecret) {
    return { status: "error", messagesScanned: 0, candidatesFound: 0, newHistoryId: null, error: "Gmail credentials not configured." };
  }

  // 1. Verify an active connection exists.
  const publicConnection = await getGmailConnection(ctx.supabase, ctx.userId);
  if (!publicConnection || !publicConnection.isActive) {
    return { status: "skipped_no_connection", messagesScanned: 0, candidatesFound: 0, newHistoryId: null };
  }

  // 2. Acquire the lease. ownerToken identifies this execution for all
  //    later writes; a stale execution can never release a newer lease.
  const ownerToken = randomUUID();
  const acquired = await acquireGmailSyncLock(ctx.serviceRoleSupabase, ctx.userId, ownerToken);
  if (!acquired) {
    return { status: "skipped_concurrent", messagesScanned: 0, candidatesFound: 0, newHistoryId: null };
  }

  /** Releases the lease with terminal state; true when this execution still owned it. */
  async function finish(state: {
    syncStatus: "success" | "idle" | "error";
    historyId?: string | null;
    lastSyncError?: string | null;
    candidatesFoundLastSync?: number | null;
  }): Promise<boolean> {
    try {
      return await releaseGmailSyncLock(ctx.serviceRoleSupabase, ctx.userId, ownerToken, {
        syncStatus: state.syncStatus,
        ...("historyId" in state ? { historyId: state.historyId } : {}),
        ...("lastSyncError" in state ? { lastSyncError: state.lastSyncError } : {}),
        ...("candidatesFoundLastSync" in state
          ? { candidatesFoundLastSync: state.candidatesFoundLastSync }
          : {}),
      });
    } catch {
      // Lease expires on its own; never mask the original outcome.
      return false;
    }
  }

  try {
    // 3. Re-read the cursor AFTER acquiring the lease (the pre-lock read
    //    could be stale if another execution completed in between).
    const syncConnection = await getGmailConnectionForSync(ctx.serviceRoleSupabase, ctx.userId);
    if (!syncConnection || !syncConnection.isActive) {
      await finish({ syncStatus: "idle" });
      return { status: "skipped_no_connection", messagesScanned: 0, candidatesFound: 0, newHistoryId: null };
    }

    // 4. Decrypt refresh token and obtain access token.
    const encryptedToken = await getGmailEncryptedToken(ctx.serviceRoleSupabase, ctx.userId);
    if (!encryptedToken) {
      await finish({ syncStatus: "error", lastSyncError: "No encrypted token found." });
      return { status: "auth_error", messagesScanned: 0, candidatesFound: 0, newHistoryId: null, error: "No credential." };
    }

    const refreshToken = decryptSecret(encryptedToken, keyHex);
    let accessToken: string;
    try {
      const tokenResult = await refreshGmailAccessToken(refreshToken, clientId, clientSecret);
      accessToken = tokenResult.accessToken;
    } catch (err) {
      const isAuth = err instanceof GmailAuthError;
      const msg = isAuth ? "Token refresh failed — credentials revoked." : "Token refresh failed.";
      await finish({ syncStatus: "error", lastSyncError: msg });
      return { status: "auth_error", messagesScanned: 0, candidatesFound: 0, newHistoryId: null, error: msg };
    }

    // 5. Scan messages — collect IDs for the extraction pass.
    const scan: ScanResult = syncConnection.historyId
      ? await runIncrementalScan(accessToken, syncConnection.historyId)
      : await runInitialScan(accessToken);

    // 6. Extraction pass: metadata pre-filter → body fetch → candidate persistence.
    const candidatesFound = await runExtractionPass(ctx, accessToken, scan.messageIds);

    // 7. Persist terminal state through the ownership-checked release.
    const released = await finish({
      syncStatus: scan.complete ? "success" : "idle",
      historyId: scan.newHistoryId,
      lastSyncError: scan.complete
        ? null
        : "Sync incomplete (page limit reached); will resume next run.",
      candidatesFoundLastSync: candidatesFound,
    });
    if (!released) {
      return { status: "lock_lost", messagesScanned: scan.messagesScanned, candidatesFound, newHistoryId: null };
    }

    return {
      status: scan.complete ? "completed" : "partial",
      messagesScanned: scan.messagesScanned,
      candidatesFound,
      newHistoryId: scan.newHistoryId,
    };
  } catch (err) {
    if (err instanceof GmailRateLimitError) {
      await finish({
        syncStatus: "error",
        lastSyncError: `Rate limited. Retry after ${err.retryAfterSeconds}s.`,
      });
      return {
        status: "rate_limited",
        messagesScanned: 0,
        candidatesFound: 0,
        newHistoryId: null,
        retryAfterSeconds: err.retryAfterSeconds,
      };
    }
    if (err instanceof GmailAuthError) {
      await finish({ syncStatus: "error", lastSyncError: "Gmail credentials revoked or expired." });
      return { status: "auth_error", messagesScanned: 0, candidatesFound: 0, newHistoryId: null, error: err.message };
    }
    const msg = err instanceof Error ? err.message : "Unknown sync error.";
    await finish({ syncStatus: "error", lastSyncError: msg });
    return { status: "error", messagesScanned: 0, candidatesFound: 0, newHistoryId: null, error: msg };
  }
}

// ---------------------------------------------------------------------------
// Internal scan helpers
// ---------------------------------------------------------------------------

interface ScanResult {
  messagesScanned: number;
  /** Message IDs collected during the scan; fed into the extraction pass. */
  messageIds: string[];
  /**
   * Cursor to persist. Never points past unprocessed data:
   * - initial scan complete: profile historyId captured BEFORE listing
   * - initial scan incomplete: null (no cursor advanced)
   * - history scan complete: latest historyId from the final page
   * - history scan incomplete: id of the last processed history record
   */
  newHistoryId: string | null;
  /** True when the page bound was not hit and the cursor is safe to advance. */
  complete: boolean;
}

/**
 * Initial bounded scan.
 *
 * Ordering is deliberate: the profile historyId is captured FIRST, before
 * any message listing. History from H0 then covers every message that
 * arrives during (or after) the listing, so nothing can fall between the
 * listing and the cursor. If the listing is truncated by the page bound,
 * no cursor is persisted and the next run redoes the scan idempotently.
 *
 * Message metadata is transient — not persisted in this pass.
 */
async function runInitialScan(accessToken: string): Promise<ScanResult> {
  const profile = await getGmailProfile(accessToken);
  const cursor = profile.historyId || null;

  const messageIds: string[] = [];
  let pages = 0;
  let pageToken: string | undefined;
  do {
    const page = await listGmailMessages(accessToken, {
      maxResults: INITIAL_SCAN_PAGE_SIZE,
      pageToken,
      q: INITIAL_SCAN_QUERY,
    });
    for (const m of page.messages) {
      messageIds.push(m.id);
    }
    pageToken = page.nextPageToken ?? undefined;
    pages += 1;
  } while (pageToken && pages < INITIAL_SCAN_MAX_PAGES);

  const complete = !pageToken && cursor !== null;
  return {
    messagesScanned: messageIds.length,
    messageIds,
    newHistoryId: complete ? cursor : null,
    complete,
  };
}

/**
 * Incremental scan over history pages.
 *
 * - Expired cursor (GmailHistoryExpiredError) → bounded initial rescan;
 *   the connection is NOT treated as revoked.
 * - If the page bound is hit, the cursor advances only to the last fully
 *   processed history record id, so the next run resumes exactly there.
 * - If a page is returned but has no records, the cursor does not advance.
 *
 * Message metadata is transient — not persisted in this pass.
 */
async function runIncrementalScan(accessToken: string, startHistoryId: string): Promise<ScanResult> {
  const messageIds: string[] = [];
  let pages = 0;
  let pageToken: string | undefined;
  let lastProcessedRecordId: string | null = null;
  let latestHistoryId = startHistoryId;

  try {
    do {
      const page = await listGmailHistory(accessToken, startHistoryId, HISTORY_PAGE_SIZE, pageToken);
      latestHistoryId = page.historyId;
      for (const record of page.history) {
        for (const m of record.messages ?? []) {
          messageIds.push(m.id);
        }
        if (record.id) lastProcessedRecordId = String(record.id);
      }
      pageToken = page.nextPageToken ?? undefined;
      pages += 1;
    } while (pageToken && pages < HISTORY_MAX_PAGES);
  } catch (err) {
    if (err instanceof GmailHistoryExpiredError) {
      // Cursor too old at Google. Credentials are fine: re-establish the
      // cursor with a bounded initial scan instead of flagging auth failure.
      return runInitialScan(accessToken);
    }
    throw err;
  }

  const complete = !pageToken;
  return {
    messagesScanned: messageIds.length,
    messageIds,
    newHistoryId: complete ? latestHistoryId : (lastProcessedRecordId ?? startHistoryId),
    complete,
  };
}

// ---------------------------------------------------------------------------
// Extraction pass: metadata pre-filter → body fetch → candidate persistence
// ---------------------------------------------------------------------------

/**
 * Maximum messages processed in one extraction pass.
 *
 * Prevents a single very large initial scan from triggering thousands of
 * body-fetch API calls in one run. Remaining messages are picked up on the
 * next incremental sync via history (the cursor is already advanced past them).
 */
const EXTRACTION_PASS_MAX = 200;

/**
 * Runs the metadata-first extraction pass for a list of message IDs.
 *
 * For each ID (up to EXTRACTION_PASS_MAX):
 *  1. Fetch message metadata (From, Subject, Date headers only — no body).
 *  2. Pre-filter: skip non-financial senders to avoid unnecessary body fetches.
 *  3. Fetch body text for messages that pass the filter.
 *  4. Run extraction + candidate persistence (processGmailMessageForCandidates).
 *
 * Individual message failures are swallowed so a single bad message cannot
 * abort the entire extraction pass. Errors are not logged here — the caller
 * tracks overall sync status.
 *
 * Returns the number of new pending candidates created.
 */
async function runExtractionPass(
  ctx: AuthContext,
  accessToken: string,
  messageIds: string[],
): Promise<number> {
  let candidatesFound = 0;
  // Deduplicate: Gmail history can reference the same message ID in multiple
  // records (e.g., ADDED + LABEL_ADDED). Processing a duplicate wastes quota
  // and produces at most an idempotent update, but deduplication is cheaper.
  const ids = [...new Set(messageIds)].slice(0, EXTRACTION_PASS_MAX);

  for (const messageId of ids) {
    try {
      // Step 1: metadata only — no body transmitted.
      const meta = await getGmailMessageMetadata(accessToken, messageId, [
        "From",
        "Subject",
        "Date",
      ]);
      const from = meta.headers["From"] ?? meta.headers["from"] ?? "";
      const subject = meta.headers["Subject"] ?? meta.headers["subject"] ?? "";
      const date = meta.headers["Date"] ?? meta.headers["date"] ?? meta.internalDate;

      // Step 2: skip senders that are clearly non-financial.
      if (!isLikelyFinancialSender(from)) continue;

      // Step 3: fetch body text. Attachments are never fetched.
      const bodyText = await getGmailMessageText(accessToken, messageId);

      // Derive receivedAt: prefer the Date header (RFC 2822), fall back to
      // internalDate (epoch ms string), fall back to now.
      const dateMs = date
        ? (new Date(isNaN(Number(date)) ? date : Number(date))).getTime()
        : NaN;
      const receivedAt = isNaN(dateMs) ? new Date().toISOString() : new Date(dateMs).toISOString();

      // Step 4: extract and persist candidate.
      const result = await processGmailMessageForCandidates(ctx, {
        messageId,
        threadId: meta.threadId,
        senderAddress: from,
        subject,
        receivedAt,
        bodyText,
      });

      if (result.status === "inserted") {
        candidatesFound += 1;
      }
    } catch (err) {
      // Individual message failures must not abort the entire pass.
      console.warn("[gmailSync] extraction error for message", messageId, err instanceof Error ? err.message : String(err));
    }
  }

  return candidatesFound;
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
