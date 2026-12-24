import type { Json, Database } from "./generated/database.types.js";
import type { TypedSupabaseClient } from "./supabaseClients.js";

/**
 * gmail_financial_candidates repository.
 *
 * Candidates are UNCONFIRMED evidence awaiting review. This repo never
 * creates transactions and never touches the confirmation cascade.
 *
 * Security discipline:
 *  - Writes use the service-role client and always filter user_id
 *    explicitly (RLS does not apply to service role).
 *  - Review-state writes are conditional on review_status='pending', so a
 *    user-reviewed decision can never be silently overwritten by a
 *    re-processed message.
 *  - No raw email body or attachment content is stored here; `sender` is
 *    the sender domain and provenance lives in `extraction_warnings`.
 *
 * Idempotency: the table's unique constraint
 * (user_id, gmail_message_id, gmail_attachment_id) is the dedupe key.
 * `gmail_attachment_id` uses the '' sentinel for body-derived candidates.
 */

export type GmailCandidateReviewStatus =
  | "pending"
  | "accepted"
  | "edited"
  | "rejected"
  | "matched_existing";

export type GmailCandidateType = "transaction" | "bill" | "statement" | "other";

export type GmailCandidateDirection = "income" | "expense" | "transfer" | null;

/** Typed identifier extracted from an email (mirrors IdentifierEvidence in domain-core). */
export interface GmailCandidateIdentifier {
  type: "upi_ref" | "utr" | "bank_ref" | "card_auth_code" | "opaque";
  value: string;
}

export interface GmailCandidateRow {
  id: string;
  user_id: string;
  gmail_message_id: string;
  gmail_thread_id: string | null;
  gmail_attachment_id: string;
  sender: string | null;
  received_at: string | null;
  extracted_at: string;
  parser_version: string;
  candidate_type: GmailCandidateType;
  direction: GmailCandidateDirection;
  account_id: string | null;
  normalized_amount_minor: number | null;
  currency: string | null;
  normalized_date: string | null;
  normalized_merchant: string | null;
  reference_id: string | null;
  /** All typed identifiers from the extraction. See migration 20261223000001. */
  reference_ids: GmailCandidateIdentifier[];
  confidence_score: number;
  account_match_required: boolean;
  extraction_warnings: unknown;
  review_status: GmailCandidateReviewStatus;
  created_transaction_id: string | null;
  duplicate_of_transaction_id: string | null;
  created_at: string;
  updated_at: string;
}

const CANDIDATE_COLUMNS =
  "id, user_id, gmail_message_id, gmail_thread_id, gmail_attachment_id, sender, received_at, extracted_at, parser_version, candidate_type, direction, account_id, normalized_amount_minor, currency, normalized_date, normalized_merchant, reference_id, reference_ids, confidence_score, account_match_required, extraction_warnings, review_status, created_transaction_id, duplicate_of_transaction_id, created_at, updated_at";

export interface InsertGmailCandidateInput {
  userId: string;
  gmailMessageId: string;
  gmailThreadId: string | null;
  /** '' for body-derived candidates (schema sentinel). */
  gmailAttachmentId: string;
  senderDomain: string | null;
  receivedAt: string | null;
  parserVersion: string;
  candidateType: GmailCandidateType;
  direction: GmailCandidateDirection;
  accountId: string | null;
  normalizedAmountMinor: number | null;
  currency: string | null;
  normalizedDate: string | null;
  normalizedMerchant: string | null;
  referenceId: string | null;
  /** All typed identifiers from the extraction (see migration 20261223000001). */
  referenceIds: GmailCandidateIdentifier[];
  /** 0.000 - 1.000, stored in numeric(4,3). */
  confidenceScore: number;
  accountMatchRequired: boolean;
  extractionWarnings: Record<string, unknown>;
}

export interface InsertGmailCandidateResult {
  /** True when this call created the row; false when it already existed. */
  inserted: boolean;
  row: GmailCandidateRow | null;
}

/**
 * Inserts a candidate unless the (user, message, attachment) key exists.
 * Concurrency-safe: the unique constraint decides; the loser reads the
 * existing row instead of duplicating.
 * Service-role ONLY.
 */
export async function insertGmailCandidateIfAbsent(
  serviceClient: TypedSupabaseClient,
  input: InsertGmailCandidateInput,
): Promise<InsertGmailCandidateResult> {
  const { data, error } = await serviceClient
    .from("gmail_financial_candidates")
    .upsert(
      {
        user_id: input.userId,
        gmail_message_id: input.gmailMessageId,
        gmail_thread_id: input.gmailThreadId,
        gmail_attachment_id: input.gmailAttachmentId,
        sender: input.senderDomain,
        received_at: input.receivedAt,
        parser_version: input.parserVersion,
        candidate_type: input.candidateType,
        direction: input.direction,
        account_id: input.accountId,
        normalized_amount_minor: input.normalizedAmountMinor,
        currency: input.currency,
        normalized_date: input.normalizedDate,
        normalized_merchant: input.normalizedMerchant,
        reference_id: input.referenceId,
        reference_ids: input.referenceIds as unknown as Json,
        confidence_score: input.confidenceScore,
        account_match_required: input.accountMatchRequired,
        extraction_warnings: input.extractionWarnings as Json,
      },
      {
        onConflict: "user_id,gmail_message_id,gmail_attachment_id",
        ignoreDuplicates: true,
      },
    )
    .select(CANDIDATE_COLUMNS);

  if (error) throw error;

  if (data && data.length > 0) {
    return { inserted: true, row: data[0] as unknown as GmailCandidateRow };
  }

  const existing = await getGmailCandidateByMessageKey(
    serviceClient,
    input.userId,
    input.gmailMessageId,
    input.gmailAttachmentId,
  );
  return { inserted: false, row: existing };
}

/**
 * Fetches a single candidate by id, scoped to the owning user.
 * Service-role ONLY: callers must pass a server-derived userId.
 */
export async function getGmailCandidateById(
  serviceClient: TypedSupabaseClient,
  userId: string,
  candidateId: string,
): Promise<GmailCandidateRow | null> {
  const { data, error } = await serviceClient
    .from("gmail_financial_candidates")
    .select(CANDIDATE_COLUMNS)
    .eq("user_id", userId)
    .eq("id", candidateId)
    .maybeSingle();
  if (error) throw error;
  return (data as unknown as GmailCandidateRow) ?? null;
}

/** Fetches a candidate by its idempotency key. Service-role ONLY. */
export async function getGmailCandidateByMessageKey(
  serviceClient: TypedSupabaseClient,
  userId: string,
  gmailMessageId: string,
  gmailAttachmentId: string,
): Promise<GmailCandidateRow | null> {
  const { data, error } = await serviceClient
    .from("gmail_financial_candidates")
    .select(CANDIDATE_COLUMNS)
    .eq("user_id", userId)
    .eq("gmail_message_id", gmailMessageId)
    .eq("gmail_attachment_id", gmailAttachmentId)
    .maybeSingle();
  if (error) throw error;
  return (data as unknown as GmailCandidateRow) ?? null;
}

export interface UpdatePendingGmailCandidateInput {
  parserVersion?: string;
  candidateType?: GmailCandidateType;
  direction?: GmailCandidateDirection;
  accountId?: string | null;
  normalizedAmountMinor?: number | null;
  currency?: string | null;
  normalizedDate?: string | null;
  normalizedMerchant?: string | null;
  referenceId?: string | null;
  referenceIds?: GmailCandidateIdentifier[];
  confidenceScore?: number;
  accountMatchRequired?: boolean;
  extractionWarnings?: Record<string, unknown>;
}

/**
 * Updates an existing candidate ONLY while it is still pending.
 * Returns the updated row, or null when the candidate is absent, owned by
 * another user, or already reviewed (the reviewed decision is preserved).
 * Service-role ONLY.
 */
export async function updatePendingGmailCandidate(
  serviceClient: TypedSupabaseClient,
  userId: string,
  candidateId: string,
  patch: UpdatePendingGmailCandidateInput,
): Promise<GmailCandidateRow | null> {
  type CandidateUpdate = Database["public"]["Tables"]["gmail_financial_candidates"]["Update"];
  const update: CandidateUpdate = {};
  if (patch.parserVersion !== undefined) update.parser_version = patch.parserVersion;
  if (patch.candidateType !== undefined) update.candidate_type = patch.candidateType;
  if (patch.direction !== undefined) update.direction = patch.direction;
  if ("accountId" in patch) update.account_id = patch.accountId;
  if ("normalizedAmountMinor" in patch) update.normalized_amount_minor = patch.normalizedAmountMinor;
  if ("currency" in patch) update.currency = patch.currency;
  if ("normalizedDate" in patch) update.normalized_date = patch.normalizedDate;
  if ("normalizedMerchant" in patch) update.normalized_merchant = patch.normalizedMerchant;
  if ("referenceId" in patch) update.reference_id = patch.referenceId;
  if ("referenceIds" in patch) update.reference_ids = patch.referenceIds as unknown as Json;
  if (patch.confidenceScore !== undefined) update.confidence_score = patch.confidenceScore;
  if (patch.accountMatchRequired !== undefined) update.account_match_required = patch.accountMatchRequired;
  if (patch.extractionWarnings !== undefined) update.extraction_warnings = patch.extractionWarnings as Json;

  if (Object.keys(update).length === 0) return null;

  const { data, error } = await serviceClient
    .from("gmail_financial_candidates")
    .update(update)
    .eq("id", candidateId)
    .eq("user_id", userId)
    .eq("review_status", "pending")
    .select(CANDIDATE_COLUMNS);
  if (error) throw error;
  if (!data || data.length === 0) return null;
  return data[0] as unknown as GmailCandidateRow;
}

/**
 * Transitions a pending candidate to a terminal review state.
 * The conditional filter makes reviewed rows immutable and prevents a
 * terminal state from returning to pending.
 * Service-role ONLY.
 */
export async function resolvePendingGmailCandidate(
  serviceClient: TypedSupabaseClient,
  userId: string,
  candidateId: string,
  nextStatus: Exclude<GmailCandidateReviewStatus, "pending">,
  links: { createdTransactionId?: string | null; duplicateOfTransactionId?: string | null } = {},
): Promise<GmailCandidateRow | null> {
  type CandidateUpdate = Database["public"]["Tables"]["gmail_financial_candidates"]["Update"];
  const update: CandidateUpdate = { review_status: nextStatus };
  if ("createdTransactionId" in links) update.created_transaction_id = links.createdTransactionId;
  if ("duplicateOfTransactionId" in links) {
    update.duplicate_of_transaction_id = links.duplicateOfTransactionId;
  }

  const { data, error } = await serviceClient
    .from("gmail_financial_candidates")
    .update(update)
    .eq("id", candidateId)
    .eq("user_id", userId)
    .eq("review_status", "pending")
    .select(CANDIDATE_COLUMNS);
  if (error) throw error;
  if (!data || data.length === 0) return null;
  return data[0] as unknown as GmailCandidateRow;
}

/** Lists the user's candidates with the RLS-scoped client (future review UI). */
export async function listGmailCandidates(
  client: TypedSupabaseClient,
  userId: string,
  reviewStatus?: GmailCandidateReviewStatus,
): Promise<GmailCandidateRow[]> {
  let query = client
    .from("gmail_financial_candidates")
    .select(CANDIDATE_COLUMNS)
    .eq("user_id", userId)
    .order("created_at", { ascending: false });
  if (reviewStatus) query = query.eq("review_status", reviewStatus);
  const { data, error } = await query;
  if (error) throw error;
  return (data ?? []) as unknown as GmailCandidateRow[];
}

/** Lightweight cross-candidate match result — only fields needed for classification. */
export interface MatchingCandidateSummary {
  id: string;
  review_status: GmailCandidateReviewStatus;
  created_transaction_id: string | null;
  normalized_amount_minor: number | null;
  normalized_date: string | null;
  normalized_merchant: string | null;
  /** The specific identifier(s) that caused the match. */
  matched_identifiers: GmailCandidateIdentifier[];
}

const MATCH_COLUMNS =
  "id, review_status, created_transaction_id, normalized_amount_minor, normalized_date, normalized_merchant, reference_ids";

/**
 * Finds other candidates for the same user whose reference_ids share at least
 * one typed identifier with the supplied list.
 *
 * Uses jsonb @> containment for each candidate identifier. Only authoritative
 * identifier types (upi_ref, utr, bank_ref) are used for matching — opaque
 * strings and card_auth_codes are excluded because they are too ambiguous or
 * short-lived to serve as reliable financial-event keys across email sources.
 *
 * Rules:
 *  - User-scoped: only the authenticated user's own candidates are searched.
 *  - Excludes the source candidate (currentCandidateId).
 *  - Excludes candidates with empty reference_ids arrays.
 *  - Returns up to 10 results (candidates per user are typically dozens).
 *  - Service-role ONLY.
 */
export async function findCandidatesWithMatchingIdentifiers(
  serviceClient: TypedSupabaseClient,
  userId: string,
  currentCandidateId: string,
  referenceIds: GmailCandidateIdentifier[],
): Promise<MatchingCandidateSummary[]> {
  const AUTHORITATIVE_TYPES = new Set(["upi_ref", "utr", "bank_ref"]);
  const authoritativeIds = referenceIds.filter(
    (id) => AUTHORITATIVE_TYPES.has(id.type) && id.value.trim().length > 0,
  );
  if (authoritativeIds.length === 0) return [];

  // PostgREST's or() parser splits on all commas, including structural commas inside JSON
  // object literals like {"type":"upi_ref","value":"X"}, causing a 400 parse error.
  // Fix: issue one query per authoritative identifier using a direct .filter() call (which
  // URL-encodes the value and avoids the or() parser) then union results by id in JS.
  const perIdResults = await Promise.all(
    authoritativeIds.map((id) =>
      serviceClient
        .from("gmail_financial_candidates")
        .select(MATCH_COLUMNS)
        .eq("user_id", userId)
        .neq("id", currentCandidateId)
        .filter(
          "reference_ids",
          "cs",
          JSON.stringify([{ type: id.type, value: id.value }]),
        )
        .limit(10),
    ),
  );

  for (const { error } of perIdResults) {
    if (error) throw error;
  }

  // Union by id — a candidate matching multiple identifiers appears once.
  type MatchRow = NonNullable<(typeof perIdResults)[0]["data"]>[number];
  const seen = new Map<string, MatchRow>();
  for (const { data } of perIdResults) {
    for (const row of data ?? []) {
      if (!seen.has(row.id as string)) seen.set(row.id as string, row);
    }
  }
  const rows = Array.from(seen.values()).slice(0, 10);

  return rows.map((row) => {
    const rowIds: GmailCandidateIdentifier[] = Array.isArray(row.reference_ids)
      ? (row.reference_ids as unknown as GmailCandidateIdentifier[])
      : [];
    const matched = authoritativeIds.filter((qId) =>
      rowIds.some((rId) => rId.type === qId.type && rId.value === qId.value),
    );
    return {
      id: row.id as string,
      review_status: row.review_status as GmailCandidateReviewStatus,
      created_transaction_id: (row.created_transaction_id as string | null) ?? null,
      normalized_amount_minor: (row.normalized_amount_minor as number | null) ?? null,
      normalized_date: (row.normalized_date as string | null) ?? null,
      normalized_merchant: (row.normalized_merchant as string | null) ?? null,
      matched_identifiers: matched,
    };
  });
}

export interface AcceptGmailCandidateAtomicInput {
  candidateId: string;
  accountId: string;
  categoryId: string;
  amountMinor: number;
  occurredAt: string;
  merchant?: string | null;
  description?: string | null;
}

/**
 * Calls the accept_gmail_candidate_atomic Postgres function.
 *
 * The DB function atomically: locks the candidate row (SELECT FOR UPDATE),
 * calls create_transaction, and sets review_status = 'accepted' with
 * created_transaction_id — all in one database transaction. There is no
 * crash window between transaction creation and candidate resolution.
 *
 * Returns the transaction and candidate rows on success.
 * Throws a PostgrestError with a domain code on failure:
 *   'not_authorized'               — caller role/identity not permitted (fail-closed)
 *   'not_found'                    — candidate absent or cross-user
 *   'already_reviewed'             — candidate already in a terminal state
 *   'direction_not_acceptable'     — transfer or unknown (NULL) direction
 *   'already_accepted_no_transaction' — previous acceptance's transaction was deleted
 *   Other codes from create_transaction (account_not_eligible, invalid_amount, …)
 *
 * Authorization is enforced inside the function and fails closed: `service_role`
 * (the intended server-side caller, used here) may act for any `p_user_id`; an
 * `authenticated` caller must present a non-NULL `auth.uid()` equal to
 * `p_user_id`; every other role is refused. EXECUTE is revoked from PUBLIC/anon.
 * Always call this with the service-role client, passing the server-derived user id.
 */
export async function callAcceptGmailCandidateAtomic(
  serviceClient: TypedSupabaseClient,
  userId: string,
  input: AcceptGmailCandidateAtomicInput,
): Promise<{ transaction: Record<string, unknown>; candidate: GmailCandidateRow }> {
  const { data, error } = await serviceClient.rpc("accept_gmail_candidate_atomic", {
    p_user_id: userId,
    p_candidate_id: input.candidateId,
    p_account_id: input.accountId,
    p_category_id: input.categoryId,
    p_amount_minor: input.amountMinor,
    p_occurred_at: input.occurredAt,
    p_merchant: input.merchant ?? null,
    p_description: input.description ?? null,
  });
  if (error) throw error;
  return data as unknown as { transaction: Record<string, unknown>; candidate: GmailCandidateRow };
}

/**
 * Calls record_identifier_separation to record an explicit pairwise separation
 * between two Gmail candidates sharing a canonical identifier.
 *
 * Authorization: service_role or authenticated (must match p_user_id).
 * Error strings: not_authorized, invalid_pair, key_not_found, candidate_not_found,
 *   identifier_not_associated (B-4: neither candidate's reference_ids matches p_key_id).
 */
export async function callRecordIdentifierSeparation(
  serviceClient: TypedSupabaseClient,
  userId: string,
  input: { keyId: string; candidateA: string; candidateB: string },
): Promise<void> {
  const { error } = await serviceClient.rpc("record_identifier_separation" as never, {
    p_user_id: userId,
    p_key_id: input.keyId,
    p_candidate_a: input.candidateA,
    p_candidate_b: input.candidateB,
  } as never);
  if (error) throw error;
}
