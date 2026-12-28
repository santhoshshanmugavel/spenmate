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
 * Message-level liveness invariant (separate from the cursor above):
 *  - The cursor is a single linear position in Gmail's history API, not a
 *    per-message pointer, so it cannot itself be advanced past an
 *    individual message without risking exactly the violation the
 *    invariant above forbids. Instead, runExtractionPass maintains its own
 *    durable per-message checkpoint (gmail_sync_message_attempts, via
 *    gmailSyncMessageAttemptsRepo.ts) that does NOT depend on finish()
 *    ever running: each attempt is pre-committed (attempts incremented and
 *    written) BEFORE the risky work runs, not only recorded after an
 *    outcome is known. A message that stalls without throwing (and gets
 *    the whole invocation killed by the host's execution-duration limit)
 *    still durably consumes one attempt; after GMAIL_SYNC_MESSAGE_MAX_
 *    ATTEMPTS such attempts, the message is quarantined and skipped on
 *    every future run — never retried automatically, never silently
 *    dropped (its row and quarantine reason persist for manual review).
 *    This is what restores liveness even for a cause that never throws,
 *    without touching the history cursor's own correctness.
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
  listGmailSyncMessageAttempts,
  beginGmailSyncMessageAttempt,
  resolveGmailSyncMessageAttempt,
  recordGmailSyncMessageAttemptFailure,
  quarantineStalledGmailSyncMessageAttempt,
  revertGmailSyncMessageAttemptBegin,
  recordGmailSyncMessageRateLimitAbort,
  requeueGmailSyncMessageAttempt,
  listQuarantinedGmailSyncMessageAttempts,
  type TypedSupabaseClient,
  type GmailSyncMessageAttemptRow,
} from "@spencare/domain-infra";
import { extractEmailFromHeader, isLikelyFinancialSender } from "@spencare/domain-core";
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
  /** Messages dead-lettered after exhausting their retry budget. Distinct from candidatesFound — never only in a log line. */
  messagesQuarantined: number;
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
    return { status: "error", messagesScanned: 0, candidatesFound: 0, messagesQuarantined: 0, newHistoryId: null, error: "Gmail credentials not configured." };
  }

  // 1. Verify an active connection exists.
  const publicConnection = await getGmailConnection(ctx.supabase, ctx.userId);
  if (!publicConnection || !publicConnection.isActive) {
    return { status: "skipped_no_connection", messagesScanned: 0, candidatesFound: 0, messagesQuarantined: 0, newHistoryId: null };
  }

  // 2. Acquire the lease. ownerToken identifies this execution for all
  //    later writes; a stale execution can never release a newer lease.
  const ownerToken = randomUUID();
  const acquired = await acquireGmailSyncLock(ctx.serviceRoleSupabase, ctx.userId, ownerToken);
  if (!acquired) {
    return { status: "skipped_concurrent", messagesScanned: 0, candidatesFound: 0, messagesQuarantined: 0, newHistoryId: null };
  }

  /** Releases the lease with terminal state; true when this execution still owned it. */
  async function finish(state: {
    syncStatus: "success" | "idle" | "error";
    historyId?: string | null;
    lastSyncError?: string | null;
    candidatesFoundLastSync?: number | null;
    messagesQuarantinedLastSync?: number | null;
  }): Promise<boolean> {
    try {
      return await releaseGmailSyncLock(ctx.serviceRoleSupabase, ctx.userId, ownerToken, {
        syncStatus: state.syncStatus,
        ...("historyId" in state ? { historyId: state.historyId } : {}),
        ...("lastSyncError" in state ? { lastSyncError: state.lastSyncError } : {}),
        ...("candidatesFoundLastSync" in state
          ? { candidatesFoundLastSync: state.candidatesFoundLastSync }
          : {}),
        ...("messagesQuarantinedLastSync" in state
          ? { messagesQuarantinedLastSync: state.messagesQuarantinedLastSync }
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
      return { status: "skipped_no_connection", messagesScanned: 0, candidatesFound: 0, messagesQuarantined: 0, newHistoryId: null };
    }

    // 4. Decrypt refresh token and obtain access token.
    const encryptedToken = await getGmailEncryptedToken(ctx.serviceRoleSupabase, ctx.userId);
    if (!encryptedToken) {
      await finish({ syncStatus: "error", lastSyncError: "No encrypted token found." });
      return { status: "auth_error", messagesScanned: 0, candidatesFound: 0, messagesQuarantined: 0, newHistoryId: null, error: "No credential." };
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
      return { status: "auth_error", messagesScanned: 0, candidatesFound: 0, messagesQuarantined: 0, newHistoryId: null, error: msg };
    }

    // 5. Scan messages — collect IDs for the extraction pass.
    const scan: ScanResult = syncConnection.historyId
      ? await runIncrementalScan(accessToken, syncConnection.historyId)
      : await runInitialScan(accessToken);

    // 6. Extraction pass: metadata pre-filter → body fetch → candidate persistence.
    const { candidatesFound, messagesQuarantined } = await runExtractionPass(ctx, accessToken, scan.messageIds);

    // 7. Persist terminal state through the ownership-checked release.
    const released = await finish({
      syncStatus: scan.complete ? "success" : "idle",
      historyId: scan.newHistoryId,
      lastSyncError: scan.complete
        ? null
        : "Sync incomplete (page limit reached); will resume next run.",
      candidatesFoundLastSync: candidatesFound,
      messagesQuarantinedLastSync: messagesQuarantined,
    });
    if (!released) {
      return { status: "lock_lost", messagesScanned: scan.messagesScanned, candidatesFound, messagesQuarantined, newHistoryId: null };
    }

    return {
      status: scan.complete ? "completed" : "partial",
      messagesScanned: scan.messagesScanned,
      candidatesFound,
      messagesQuarantined,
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
        messagesQuarantined: 0,
        newHistoryId: null,
        retryAfterSeconds: err.retryAfterSeconds,
      };
    }
    if (err instanceof GmailAuthError) {
      await finish({ syncStatus: "error", lastSyncError: "Gmail credentials revoked or expired." });
      return { status: "auth_error", messagesScanned: 0, candidatesFound: 0, messagesQuarantined: 0, newHistoryId: null, error: err.message };
    }
    const msg = err instanceof Error ? err.message : "Unknown sync error.";
    await finish({ syncStatus: "error", lastSyncError: msg });
    return { status: "error", messagesScanned: 0, candidatesFound: 0, messagesQuarantined: 0, newHistoryId: null, error: msg };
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
 * Bounded retry limit before a message is quarantined (dead-lettered).
 *
 * Deliberately smaller than smart_save_outbox's 5-attempt bound
 * (20261122000012_smart_save_outbox_worker.sql): that queue's retries are
 * cheap, lightweight async jobs, whereas each attempt here can consume an
 * entire sync run's execution budget if it stalls. Three attempts tolerates
 * a couple of transient blips (a slow response, a momentary error) across
 * separate sync runs before treating repeated failure/stall on the same
 * message id as evidence of a deterministic bug rather than infra noise.
 */
export const GMAIL_SYNC_MESSAGE_MAX_ATTEMPTS = 3;

/**
 * Bounded cap on CONSECUTIVE Gmail-rate-limit aborts for the same message,
 * independent of GMAIL_SYNC_MESSAGE_MAX_ATTEMPTS (AppSec Bug A fix).
 *
 * A rate limit reverts the message's processing-attempt budget (it's
 * environmental, not the message's fault) and re-throws to abort the whole
 * run — correct for the common case (Gmail is actually rate-limiting the
 * account right now; stop hammering it). But without an independent bound,
 * a message that is ALWAYS first to hit a 429 — genuine persistent
 * rate-limiting of that one id, or any future bug misclassifying some
 * other error as GmailRateLimitError — would revert-and-abort forever with
 * zero resolution path, permanently blocking every message listed after it.
 *
 * 5, matching smart_save_outbox's dead-letter bound
 * (20261122000012_smart_save_outbox_worker.sql): like that queue's
 * retries, this is waiting out an external condition rather than
 * diagnosing a deterministic processing bug, so the more lenient 5 (vs.
 * GMAIL_SYNC_MESSAGE_MAX_ATTEMPTS's 3) is the right precedent to reuse.
 */
export const GMAIL_SYNC_MESSAGE_MAX_RATE_LIMIT_ABORTS = 5;

export interface ExtractionPassResult {
  candidatesFound: number;
  /** Messages dead-lettered after exhausting GMAIL_SYNC_MESSAGE_MAX_ATTEMPTS. */
  messagesQuarantined: number;
}

/** Derives the sender's domain from a raw From: header. No regex — mirrors isLikelyFinancialSender's own derivation. */
function senderDomainOf(fromHeader: string): string | null {
  const address = extractEmailFromHeader(fromHeader).toLowerCase();
  const at = address.lastIndexOf("@");
  return at >= 0 ? address.slice(at + 1) : null;
}

/** Error constructor name only — never the raw message. See migration 20261226000002 for why. */
function safeErrorDetail(err: unknown): string {
  if (err instanceof Error) return err.constructor?.name || "Error";
  return "UnknownError";
}

/**
 * Runs the metadata-first extraction pass for a list of message IDs.
 *
 * For each ID (up to EXTRACTION_PASS_MAX), unless already quarantined:
 *  1. Durably pre-commit the attempt (gmail_sync_message_attempts) BEFORE
 *     any risky work — see the file-level "Message-level liveness
 *     invariant" comment. This is what prevents a message that silently
 *     stalls (never throws) from being retried forever: even if the whole
 *     invocation is killed mid-attempt, the pre-commit already happened.
 *  2. Fetch message metadata (From, Subject, Date headers only — no body).
 *  3. Pre-filter: skip non-financial senders to avoid unnecessary body fetches.
 *  4. Fetch body text for messages that pass the filter.
 *  5. Run extraction + candidate persistence (processGmailMessageForCandidates).
 *  6. On success, resolve (delete) the attempt row. On a thrown failure,
 *     record it; once GMAIL_SYNC_MESSAGE_MAX_ATTEMPTS is reached, quarantine
 *     instead of scheduling another retry. A message already quarantined,
 *     or whose attempt budget was exhausted by a prior attempt that never
 *     reported a result (the silent-hang signature), is skipped WITHOUT
 *     calling the Gmail API again.
 *
 * GmailRateLimitError is treated as environmental, not a property of the
 * specific message: its pre-commit is reverted (so it doesn't spend part of
 * the message's retry budget) and the error is re-thrown to abort the whole
 * pass through the existing rate-limit handling in syncGmailMessages.
 *
 * Every other individual message failure is swallowed so a single bad
 * message cannot abort the entire extraction pass — but, unlike before,
 * every such failure is now durably recorded, never only logged.
 */
async function runExtractionPass(
  ctx: AuthContext,
  accessToken: string,
  messageIds: string[],
): Promise<ExtractionPassResult> {
  let candidatesFound = 0;
  let messagesQuarantined = 0;
  // Deduplicate: Gmail history can reference the same message ID in multiple
  // records (e.g., ADDED + LABEL_ADDED). Processing a duplicate wastes quota
  // and produces at most an idempotent update, but deduplication is cheaper.
  const ids = [...new Set(messageIds)].slice(0, EXTRACTION_PASS_MAX);
  if (ids.length === 0) return { candidatesFound, messagesQuarantined };

  const existingAttempts = await listGmailSyncMessageAttempts(ctx.serviceRoleSupabase, ctx.userId, ids);
  const attemptsById = new Map<string, GmailSyncMessageAttemptRow>(
    existingAttempts.map((row) => [row.gmail_message_id, row]),
  );

  for (const messageId of ids) {
    const existing = attemptsById.get(messageId) ?? null;

    if (existing?.status === "quarantined") {
      // Dead-lettered: never retried automatically.
      messagesQuarantined += 1;
      continue;
    }

    if (existing && existing.attempts >= GMAIL_SYNC_MESSAGE_MAX_ATTEMPTS) {
      // The attempt budget was already exhausted by a prior attempt that
      // never reported a result (status is still 'in_progress' or 'failed'
      // at the cap) — most likely a silent hang whose invocation was killed
      // before the catch block below could run. Quarantine now, without
      // spending another attempt calling the Gmail API.
      await quarantineStalledGmailSyncMessageAttempt(
        ctx.serviceRoleSupabase,
        ctx.userId,
        messageId,
        "attempt_budget_exhausted_without_result",
      );
      messagesQuarantined += 1;
      continue;
    }

    const nextAttempts = (existing?.attempts ?? 0) + 1;
    await beginGmailSyncMessageAttempt(ctx.serviceRoleSupabase, ctx.userId, messageId, nextAttempts);

    let threadId = existing?.gmail_thread_id ?? null;
    let senderDomain = existing?.sender_domain ?? null;
    let stage: "metadata_fetch" | "body_fetch" | "extraction" = "metadata_fetch";

    try {
      // Step 1: metadata only — no body transmitted.
      const meta = await getGmailMessageMetadata(accessToken, messageId, [
        "From",
        "Subject",
        "Date",
      ]);
      threadId = meta.threadId;
      const from = meta.headers["From"] ?? meta.headers["from"] ?? "";
      senderDomain = senderDomainOf(from);
      const subject = meta.headers["Subject"] ?? meta.headers["subject"] ?? "";
      const date = meta.headers["Date"] ?? meta.headers["date"] ?? meta.internalDate;

      // Step 2: skip senders that are clearly non-financial.
      if (!isLikelyFinancialSender(from)) {
        await resolveGmailSyncMessageAttempt(ctx.serviceRoleSupabase, ctx.userId, messageId);
        continue;
      }

      // Step 3: fetch body text. Attachments are never fetched.
      stage = "body_fetch";
      const { text: bodyText, truncated: bodyTruncated } = await getGmailMessageText(accessToken, messageId);

      // Derive receivedAt: prefer the Date header (RFC 2822), fall back to
      // internalDate (epoch ms string), fall back to now.
      const dateMs = date
        ? (new Date(isNaN(Number(date)) ? date : Number(date))).getTime()
        : NaN;
      const receivedAt = isNaN(dateMs) ? new Date().toISOString() : new Date(dateMs).toISOString();

      // Step 4: extract and persist candidate.
      stage = "extraction";
      const result = await processGmailMessageForCandidates(ctx, {
        messageId,
        threadId: meta.threadId,
        senderAddress: from,
        subject,
        receivedAt,
        bodyText,
        bodyTruncated,
      });

      if (result.status === "inserted") {
        candidatesFound += 1;
      }
      await resolveGmailSyncMessageAttempt(ctx.serviceRoleSupabase, ctx.userId, messageId);
    } catch (err) {
      if (err instanceof GmailAuthError) {
        // Connection-level failure (e.g. the user revoked access mid-run),
        // not this message's fault: revert the attempt exactly like a rate
        // limit, and abort the whole pass so the run reports the existing
        // connection-level auth_error status (AppSec/QA Bug B fix) instead
        // of silently debiting retry budget from messages that happened to
        // be mid-flight. Continuing to the next message would be pointless
        // — every remaining Gmail API call in this run would fail the same
        // way, for the same reason.
        await revertGmailSyncMessageAttemptBegin(ctx.serviceRoleSupabase, ctx.userId, messageId, existing);
        throw err;
      }
      if (err instanceof GmailRateLimitError) {
        // Environmental, not (necessarily) a property of this message: the
        // processing-attempt budget is reverted, same as before. Unlike a
        // one-off occurrence, the SAME message chronically causing this
        // abort across many separate runs is tracked by its own cap
        // (GMAIL_SYNC_MESSAGE_MAX_RATE_LIMIT_ABORTS) so it can eventually be
        // quarantined instead of reverting forever with zero resolution
        // path (AppSec Bug A fix).
        const consecutiveRateLimitAborts = (existing?.consecutive_rate_limit_aborts ?? 0) + 1;
        const rateLimitQuarantine = consecutiveRateLimitAborts >= GMAIL_SYNC_MESSAGE_MAX_RATE_LIMIT_ABORTS;
        await recordGmailSyncMessageRateLimitAbort(ctx.serviceRoleSupabase, ctx.userId, messageId, {
          priorRow: existing,
          consecutiveRateLimitAborts,
          quarantine: rateLimitQuarantine,
          gmailThreadId: threadId,
          senderDomain,
        });
        if (rateLimitQuarantine) {
          messagesQuarantined += 1;
          console.warn(
            "[gmailSync] message persistently rate-limited across separate runs — quarantined to unblock the rest of the batch",
            messageId,
            `after ${consecutiveRateLimitAborts} consecutive rate-limit aborts`,
          );
          // The chronic blocker is now neutralized for every future run
          // (skipped without an API call, like any other quarantined
          // message). Continue processing the REST of this run's batch
          // instead of aborting it too. An ordinary, still-under-the-cap
          // rate limit still aborts the whole run below, preserving the
          // "stop hammering a genuinely rate-limited API" behavior for the
          // common case.
          continue;
        }
        throw err;
      }
      const quarantine = nextAttempts >= GMAIL_SYNC_MESSAGE_MAX_ATTEMPTS;
      await recordGmailSyncMessageAttemptFailure(ctx.serviceRoleSupabase, ctx.userId, messageId, {
        attempts: nextAttempts,
        status: quarantine ? "quarantined" : "failed",
        category: `${stage}_error`,
        detail: safeErrorDetail(err),
        gmailThreadId: threadId,
        senderDomain,
      });
      if (quarantine) messagesQuarantined += 1;
      // Individual message failures must not abort the entire pass — but
      // every one is now durably recorded above, never only logged here.
      console.warn(
        "[gmailSync] extraction error for message",
        messageId,
        `${stage}_error`,
        quarantine ? `quarantined after ${nextAttempts} attempts` : `attempt ${nextAttempts}/${GMAIL_SYNC_MESSAGE_MAX_ATTEMPTS}`,
      );
    }
  }

  return { candidatesFound, messagesQuarantined };
}

/**
 * Manual replay (requirement: a documented path, not an automatic one — see
 * gmailSyncMessageAttemptsRepo.ts's requeueGmailSyncMessageAttempt for the
 * full two-step recovery procedure, including forcing a rescan). Not wired
 * into any route or cron; intended for direct invocation by an operator
 * after a root cause has been fixed.
 */
export async function requeueQuarantinedGmailMessage(
  ctx: AuthContext,
  messageId: string,
): Promise<boolean> {
  return requeueGmailSyncMessageAttempt(ctx.serviceRoleSupabase, ctx.userId, messageId);
}

/** Read-only ops tooling: lists a user's currently quarantined messages, most recent first. Not wired into any route. */
export async function listQuarantinedGmailMessages(
  ctx: AuthContext,
  limit = 50,
): Promise<GmailSyncMessageAttemptRow[]> {
  return listQuarantinedGmailSyncMessageAttempts(ctx.serviceRoleSupabase, ctx.userId, limit);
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
