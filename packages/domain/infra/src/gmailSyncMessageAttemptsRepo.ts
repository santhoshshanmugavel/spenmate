import type { TypedSupabaseClient } from "./supabaseClients.js";

/**
 * gmail_sync_message_attempts repository.
 *
 * Durable per-message retry/quarantine ledger for the Gmail sync extraction
 * pass (see gmailSync.ts's runExtractionPass). This is NOT a processing log:
 * a row only exists while a message has failed or stalled at least once.
 * A message that succeeds (or is correctly skipped as non-financial) never
 * gets a row, or has its row deleted by resolveGmailSyncMessageAttempt.
 *
 * Service-role ONLY — mirrors gmailConnectionsRepo.ts's sync-lease columns:
 * single-writer-per-user (serialized by the existing gmail_connections sync
 * lease), so plain conditional UPDATE/INSERT/DELETE is sufficient; no
 * claim-token worker protocol is needed here.
 *
 * Privacy: never stores raw email body/subject content. `sender_domain` is
 * domain-only. `last_error_detail` is never the thrown error's raw message
 * (see migration 20261226000002 for why) — callers must pass only a safe,
 * closed-set category and a short, non-sensitive detail (e.g. an error
 * constructor name).
 *
 * `consecutive_rate_limit_aborts` (recordGmailSyncMessageRateLimitAbort) is
 * a second, independent counter from `attempts`: an environmental Gmail
 * rate limit never spends the processing-attempt budget, but without its
 * own bound a persistently rate-limited (or misclassified) message could
 * abort-and-revert forever with no resolution path, permanently blocking
 * every message listed after it (AppSec Bug A fix).
 */

export type GmailSyncMessageAttemptStatus = "in_progress" | "failed" | "quarantined";

export interface GmailSyncMessageAttemptRow {
  id: string;
  user_id: string;
  gmail_message_id: string;
  gmail_thread_id: string | null;
  sender_domain: string | null;
  attempts: number;
  /**
   * Consecutive Gmail-rate-limit aborts for this message, independent of
   * `attempts`. See recordGmailSyncMessageRateLimitAbort and migration
   * 20261226000002's column comment (AppSec Bug A fix).
   */
  consecutive_rate_limit_aborts: number;
  status: GmailSyncMessageAttemptStatus;
  last_error_category: string | null;
  last_error_detail: string | null;
  first_attempt_at: string;
  last_attempt_at: string;
  quarantined_at: string | null;
  created_at: string;
  updated_at: string;
}

const ATTEMPT_COLUMNS =
  "id, user_id, gmail_message_id, gmail_thread_id, sender_domain, attempts, consecutive_rate_limit_aborts, status, last_error_category, last_error_detail, first_attempt_at, last_attempt_at, quarantined_at, created_at, updated_at";

/** Batch-reads existing attempt rows for a set of message ids. Service-role ONLY. */
export async function listGmailSyncMessageAttempts(
  serviceClient: TypedSupabaseClient,
  userId: string,
  messageIds: string[],
): Promise<GmailSyncMessageAttemptRow[]> {
  if (messageIds.length === 0) return [];
  const { data, error } = await serviceClient
    .from("gmail_sync_message_attempts")
    .select(ATTEMPT_COLUMNS)
    .eq("user_id", userId)
    .in("gmail_message_id", messageIds);
  if (error) throw error;
  return (data ?? []) as unknown as GmailSyncMessageAttemptRow[];
}

/**
 * Durably pre-commits the start of an attempt BEFORE any risky work runs.
 *
 * This is the mechanism that gives liveness back even when a message never
 * throws: if the process is killed mid-attempt (a silent hang), this write
 * already happened, so the next run sees `attempts` at its post-increment
 * value and can detect/quarantine the exhausted budget instead of retrying
 * forever. `first_attempt_at`/`last_error_*`/`gmail_thread_id`/
 * `sender_domain`/`quarantined_at` are deliberately omitted from the upsert
 * payload so Postgres preserves their existing values on conflict (and the
 * column defaults apply only on a fresh insert).
 * Service-role ONLY.
 */
export async function beginGmailSyncMessageAttempt(
  serviceClient: TypedSupabaseClient,
  userId: string,
  messageId: string,
  attempts: number,
): Promise<void> {
  const { error } = await serviceClient.from("gmail_sync_message_attempts").upsert(
    {
      user_id: userId,
      gmail_message_id: messageId,
      attempts,
      status: "in_progress",
      last_attempt_at: new Date().toISOString(),
    },
    { onConflict: "user_id,gmail_message_id" },
  );
  if (error) throw error;
}

/** Resolves (deletes) an attempt row after a successful outcome. No-op if none exists. Service-role ONLY. */
export async function resolveGmailSyncMessageAttempt(
  serviceClient: TypedSupabaseClient,
  userId: string,
  messageId: string,
): Promise<void> {
  const { error } = await serviceClient
    .from("gmail_sync_message_attempts")
    .delete()
    .eq("user_id", userId)
    .eq("gmail_message_id", messageId);
  if (error) throw error;
}

export interface RecordGmailSyncMessageAttemptFailureInput {
  attempts: number;
  status: "failed" | "quarantined";
  /** Closed-set category, e.g. 'metadata_fetch_error' | 'body_fetch_error' | 'extraction_error'. */
  category: string;
  /** Safe-only detail (e.g. error constructor name). Never the raw error message. */
  detail: string;
  gmailThreadId: string | null;
  senderDomain: string | null;
}

/**
 * Records a failed (or bounded-retry-exhausted -> quarantined) attempt
 * outcome. Also resets `consecutive_rate_limit_aborts` to 0: the message
 * got far enough to genuinely attempt and fail for a real reason, which
 * breaks any prior streak of environmental rate-limit aborts (that counter
 * must only ever reflect truly CONSECUTIVE occurrences).
 * Service-role ONLY.
 */
export async function recordGmailSyncMessageAttemptFailure(
  serviceClient: TypedSupabaseClient,
  userId: string,
  messageId: string,
  input: RecordGmailSyncMessageAttemptFailureInput,
): Promise<void> {
  const { error } = await serviceClient
    .from("gmail_sync_message_attempts")
    .update({
      attempts: input.attempts,
      status: input.status,
      consecutive_rate_limit_aborts: 0,
      last_error_category: input.category,
      last_error_detail: input.detail,
      last_attempt_at: new Date().toISOString(),
      gmail_thread_id: input.gmailThreadId,
      sender_domain: input.senderDomain,
      quarantined_at: input.status === "quarantined" ? new Date().toISOString() : null,
    })
    .eq("user_id", userId)
    .eq("gmail_message_id", messageId);
  if (error) throw error;
}

export interface RecordGmailSyncMessageRateLimitAbortInput {
  /** The row as it existed before this run's beginGmailSyncMessageAttempt call, or null if this message has never been attempted before. */
  priorRow: GmailSyncMessageAttemptRow | null;
  /** Count of consecutive rate-limit aborts for this message, including this one. */
  consecutiveRateLimitAborts: number;
  /** True once consecutiveRateLimitAborts has reached the application-layer cap. */
  quarantine: boolean;
  gmailThreadId: string | null;
  senderDomain: string | null;
}

/**
 * Records a Gmail-rate-limit abort for this message (AppSec Bug A fix).
 *
 * Restores `attempts` to its pre-this-run value: an environmental rate
 * limit is never this message's fault and never spends its processing
 * retry budget. Tracks consecutiveRateLimitAborts independently; once the
 * caller determines the cap is reached (`quarantine: true`), the message is
 * quarantined here so it stops being retried and stops permanently
 * blocking every message listed after it — never a bare, unresolvable
 * revert-forever.
 * Service-role ONLY.
 */
export async function recordGmailSyncMessageRateLimitAbort(
  serviceClient: TypedSupabaseClient,
  userId: string,
  messageId: string,
  input: RecordGmailSyncMessageRateLimitAbortInput,
): Promise<void> {
  const { error } = await serviceClient.from("gmail_sync_message_attempts").upsert(
    {
      user_id: userId,
      gmail_message_id: messageId,
      attempts: input.priorRow?.attempts ?? 0,
      status: input.quarantine ? "quarantined" : "failed",
      consecutive_rate_limit_aborts: input.consecutiveRateLimitAborts,
      last_error_category: "rate_limited",
      last_error_detail: input.priorRow?.last_error_detail ?? null,
      last_attempt_at: new Date().toISOString(),
      gmail_thread_id: input.gmailThreadId,
      sender_domain: input.senderDomain,
      quarantined_at: input.quarantine ? new Date().toISOString() : null,
    },
    { onConflict: "user_id,gmail_message_id" },
  );
  if (error) throw error;
}

/**
 * Quarantines a message WITHOUT a new attempt: its attempt budget was
 * already exhausted by a prior attempt that never reported a result (the
 * silent-hang/killed-mid-attempt signature). Leaves `attempts` and any
 * prior `last_error_detail` untouched; only flips status and records why.
 * Service-role ONLY.
 */
export async function quarantineStalledGmailSyncMessageAttempt(
  serviceClient: TypedSupabaseClient,
  userId: string,
  messageId: string,
  category: string,
): Promise<void> {
  const { error } = await serviceClient
    .from("gmail_sync_message_attempts")
    .update({
      status: "quarantined",
      last_error_category: category,
      quarantined_at: new Date().toISOString(),
    })
    .eq("user_id", userId)
    .eq("gmail_message_id", messageId);
  if (error) throw error;
}

/**
 * Undoes a pre-committed attempt that turned out to fail for an
 * environmental reason (Gmail rate limiting) rather than a property of this
 * specific message, so it does not spend part of its retry budget. Restores
 * the row to its prior state, or deletes it if there was no prior row.
 * Service-role ONLY.
 */
export async function revertGmailSyncMessageAttemptBegin(
  serviceClient: TypedSupabaseClient,
  userId: string,
  messageId: string,
  priorRow: GmailSyncMessageAttemptRow | null,
): Promise<void> {
  if (!priorRow) {
    await resolveGmailSyncMessageAttempt(serviceClient, userId, messageId);
    return;
  }
  const { error } = await serviceClient
    .from("gmail_sync_message_attempts")
    .update({
      attempts: priorRow.attempts,
      status: priorRow.status,
      last_attempt_at: priorRow.last_attempt_at,
      last_error_category: priorRow.last_error_category,
      last_error_detail: priorRow.last_error_detail,
      quarantined_at: priorRow.quarantined_at,
      gmail_thread_id: priorRow.gmail_thread_id,
      sender_domain: priorRow.sender_domain,
    })
    .eq("user_id", userId)
    .eq("gmail_message_id", messageId);
  if (error) throw error;
}

/**
 * Lists quarantined messages for support/ops inspection. Not wired into any
 * route — the documented manual path for this pass is a direct service-role
 * call (e.g. from a one-off script or the Supabase SQL editor).
 * Service-role ONLY.
 */
export async function listQuarantinedGmailSyncMessageAttempts(
  serviceClient: TypedSupabaseClient,
  userId: string,
  limit = 50,
): Promise<GmailSyncMessageAttemptRow[]> {
  const { data, error } = await serviceClient
    .from("gmail_sync_message_attempts")
    .select(ATTEMPT_COLUMNS)
    .eq("user_id", userId)
    .eq("status", "quarantined")
    .order("quarantined_at", { ascending: false })
    .limit(limit);
  if (error) throw error;
  return (data ?? []) as unknown as GmailSyncMessageAttemptRow[];
}

/**
 * Manual replay: clears a message's retry/quarantine ledger entry so it is
 * no longer treated as quarantined or budget-exhausted. Returns true if a
 * row existed.
 *
 * This alone does not force reprocessing: the message id must still surface
 * in a future scan's messageIds list (via Gmail history, e.g. a new label
 * event) to actually re-enter the extraction pass. To deliberately force
 * that after fixing a root cause, additionally clear the user's
 * gmail_connections.history_id (the same recovery mechanism already used
 * when a history cursor expires) so the next sync performs a bounded
 * initial rescan, which will re-list the message if it is still present in
 * the mailbox. Both steps are a documented manual operational action —
 * never automatic.
 * Service-role ONLY.
 */
export async function requeueGmailSyncMessageAttempt(
  serviceClient: TypedSupabaseClient,
  userId: string,
  messageId: string,
): Promise<boolean> {
  const { data, error } = await serviceClient
    .from("gmail_sync_message_attempts")
    .delete()
    .eq("user_id", userId)
    .eq("gmail_message_id", messageId)
    .select("id");
  if (error) throw error;
  return (data?.length ?? 0) > 0;
}
