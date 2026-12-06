import type { TypedSupabaseClient } from "./supabaseClients.js";
import type { GmailCandidateReviewStatus } from "./gmailFinancialCandidatesRepo.js";

export type CaptureCandidateReviewStatus = GmailCandidateReviewStatus;

export type CaptureDateSource = "parser_extracted" | "user_confirmed";

export interface CaptureCandidateRow {
  id: string;
  user_id: string;
  capture_event_id: string;
  direction: string | null;      // 'income' | 'expense'
  amount_minor: number | null;
  currency: string;
  occurred_at: string | null;    // YYYY-MM-DD
  date_source: CaptureDateSource | null;
  merchant: string | null;
  bank: string | null;
  account_hint: string | null;
  description: string | null;
  account_id: string | null;
  category_id: string | null;
  linked_transfer_candidate_id: string | null;
  transfer_confidence: number | null;
  review_status: CaptureCandidateReviewStatus;
  created_transaction_id: string | null;
  merchant_identity_id: string | null;
  created_at: string;
  updated_at: string;
}

export interface InsertCaptureCandidateInput {
  userId: string;
  captureEventId: string;
  direction: string | null;
  amountMinor: number | null;
  currency: string;
  occurredAt: string | null;
  dateSource?: CaptureDateSource | null;
  merchant: string | null;
  bank?: string | null;
  accountHint?: string | null;
  accountId?: string | null;
}

export interface UpdateCaptureCandidateInput {
  direction?: string;
  amountMinor?: number;
  occurredAt?: string;
  dateSource?: CaptureDateSource | null;
  merchant?: string | null;
  description?: string | null;
  accountId?: string | null;
  categoryId?: string | null;
  reviewStatus?: CaptureCandidateReviewStatus;
  createdTransactionId?: string | null;
  merchantIdentityId?: string | null;
}

export async function insertCaptureCandidate(
  client: TypedSupabaseClient,
  input: InsertCaptureCandidateInput,
): Promise<CaptureCandidateRow | null> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { data, error } = await (client as any)
    .from("capture_candidates")
    .insert({
      user_id: input.userId,
      capture_event_id: input.captureEventId,
      direction: input.direction,
      amount_minor: input.amountMinor,
      currency: input.currency,
      occurred_at: input.occurredAt,
      date_source: input.dateSource ?? null,
      merchant: input.merchant,
      bank: input.bank ?? null,
      account_hint: input.accountHint ?? null,
      account_id: input.accountId ?? null,
    })
    .select()
    .single();
  if (error) {
    if ((error as { code?: string }).code === "23505") return null; // duplicate
    throw error;
  }
  return data as unknown as CaptureCandidateRow;
}

export async function getCaptureCandidate(
  client: TypedSupabaseClient,
  userId: string,
  candidateId: string,
): Promise<CaptureCandidateRow | null> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { data } = await (client as any)
    .from("capture_candidates")
    .select()
    .eq("id", candidateId)
    .eq("user_id", userId)
    .single();
  return (data as unknown as CaptureCandidateRow) ?? null;
}

export async function listCaptureCandidates(
  client: TypedSupabaseClient,
  userId: string,
  reviewStatus?: CaptureCandidateReviewStatus,
): Promise<CaptureCandidateRow[]> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let query = (client as any)
    .from("capture_candidates")
    .select()
    .eq("user_id", userId)
    .order("created_at", { ascending: false });
  if (reviewStatus) {
    query = query.eq("review_status", reviewStatus);
  }
  const { data, error } = await query;
  if (error) throw error;
  return (data ?? []) as unknown as CaptureCandidateRow[];
}

/** Rows per page for reconciliation. Keep small enough to avoid timeouts. */
export const CAPTURE_CANDIDATES_BATCH_SIZE = 500;

/**
 * Returns a single page of accepted, unlinked candidates ordered by
 * created_at ASC (stable for offset pagination). Filtering IS NULL at the
 * query level keeps page sizes accurate as candidates are linked mid-run.
 */
export async function listCaptureCandidatesBatch(
  client: TypedSupabaseClient,
  userId: string,
  offset: number,
): Promise<CaptureCandidateRow[]> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { data, error } = await (client as any)
    .from("capture_candidates")
    .select()
    .eq("user_id", userId)
    .eq("review_status", "accepted")
    .is("created_transaction_id", null)
    .order("created_at", { ascending: true })
    .range(offset, offset + CAPTURE_CANDIDATES_BATCH_SIZE - 1);
  if (error) throw error;
  return (data ?? []) as unknown as CaptureCandidateRow[];
}

export async function updateCaptureCandidate(
  client: TypedSupabaseClient,
  userId: string,
  candidateId: string,
  input: UpdateCaptureCandidateInput,
): Promise<CaptureCandidateRow> {
  const patch: Record<string, unknown> = {};
  if (input.direction !== undefined) patch.direction = input.direction;
  if (input.amountMinor !== undefined) patch.amount_minor = input.amountMinor;
  if (input.occurredAt !== undefined) patch.occurred_at = input.occurredAt;
  if (input.dateSource !== undefined) patch.date_source = input.dateSource;
  if (input.merchant !== undefined) patch.merchant = input.merchant;
  if (input.description !== undefined) patch.description = input.description;
  if (input.accountId !== undefined) patch.account_id = input.accountId;
  if (input.categoryId !== undefined) patch.category_id = input.categoryId;
  if (input.reviewStatus !== undefined) patch.review_status = input.reviewStatus;
  if (input.createdTransactionId !== undefined) patch.created_transaction_id = input.createdTransactionId;
  if (input.merchantIdentityId !== undefined) patch.merchant_identity_id = input.merchantIdentityId;

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { data, error } = await (client as any)
    .from("capture_candidates")
    .update(patch)
    .eq("id", candidateId)
    .eq("user_id", userId)
    .select()
    .single();
  if (error) throw error;
  return data as unknown as CaptureCandidateRow;
}

/**
 * Atomically claims a candidate for acceptance by transitioning it from
 * pending|edited → accepted in a single conditional UPDATE.
 *
 * Returns the row if the claim succeeded, null if another request already
 * claimed it (race condition). The caller must check for null and return
 * "already_actioned" without creating a transaction.
 *
 * PostgreSQL row-level locking on the UPDATE ensures at most one concurrent
 * request wins the claim.
 */
export async function claimCaptureCandidate(
  client: TypedSupabaseClient,
  userId: string,
  candidateId: string,
): Promise<CaptureCandidateRow | null> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { data } = await (client as any)
    .from("capture_candidates")
    .update({ review_status: "accepted", updated_at: new Date().toISOString() })
    .eq("id", candidateId)
    .eq("user_id", userId)
    .in("review_status", ["pending", "edited"])
    .select()
    .maybeSingle();
  return (data as unknown as CaptureCandidateRow) ?? null;
}

/**
 * Finds a pending transfer counterpart: same user, same amount, opposite
 * direction, not yet linked, created within the last 30 minutes.
 * Returns the first match or null.
 */
export async function findTransferCounterpart(
  client: TypedSupabaseClient,
  userId: string,
  amountMinor: number,
  direction: string,
  excludeId: string,
): Promise<CaptureCandidateRow | null> {
  const oppositeDirection = direction === "expense" ? "income" : "expense";
  const windowStart = new Date(Date.now() - 30 * 60 * 1000).toISOString();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { data, error } = await (client as any)
    .from("capture_candidates")
    .select()
    .eq("user_id", userId)
    .eq("amount_minor", amountMinor)
    .eq("direction", oppositeDirection)
    .eq("review_status", "pending")
    .is("linked_transfer_candidate_id", null)
    .gte("created_at", windowStart)
    .neq("id", excludeId)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw error;
  return (data as unknown as CaptureCandidateRow) ?? null;
}

/**
 * Links two capture candidates as a transfer pair.
 * Updates both rows with each other's ID and the given confidence score.
 */
export async function linkTransferPair(
  client: TypedSupabaseClient,
  idA: string,
  idB: string,
  confidence: number,
): Promise<void> {
  const now = new Date().toISOString();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const c = client as any;
  const [resA, resB] = await Promise.all([
    c.from("capture_candidates")
      .update({ linked_transfer_candidate_id: idB, transfer_confidence: confidence, updated_at: now })
      .eq("id", idA),
    c.from("capture_candidates")
      .update({ linked_transfer_candidate_id: idA, transfer_confidence: confidence, updated_at: now })
      .eq("id", idB),
  ]);
  if (resA.error) throw resA.error;
  if (resB.error) throw resB.error;
}
