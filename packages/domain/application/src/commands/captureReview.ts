/**
 * ATC Phase 3 — user review actions for capture_candidates.
 *
 * Mirrors the Gmail candidate review pattern in gmailCandidates.ts:
 *   - edit: update fields while still pending/edited
 *   - dismiss: mark rejected (no transaction created)
 *   - accept: proposeCommand + confirmCommand (same-request canonical cascade)
 *
 * Confirmation source is "web" — the user is acting through the web UI.
 */

import { describeAmountForProvider } from "@spencare/domain-core";
import {
  claimCaptureCandidate,
  getCaptureCandidate,
  listCaptureCandidates,
  listCaptureCandidatesBatch,
  CAPTURE_CANDIDATES_BATCH_SIZE,
  updateCaptureCandidate,
  listTransactions,
  type CaptureCandidateRow,
  type CaptureCandidateReviewStatus,
} from "@spencare/domain-infra";
import { err, ok, type AuthContext, type Result } from "../types.js";
import { getProfile } from "../queries/getProfile.js";
import { proposeCommand, confirmCommand } from "./confirmation.js";

export async function listCaptureCandidatesQuery(
  ctx: AuthContext,
  reviewStatus?: CaptureCandidateReviewStatus,
): Promise<CaptureCandidateRow[]> {
  return listCaptureCandidates(ctx.supabase, ctx.userId, reviewStatus);
}

export interface EditCaptureCandidateInput {
  accountId?: string | null;
  categoryId?: string | null;
  amountMinor?: number;
  occurredAt?: string;
  merchant?: string | null;
  description?: string | null;
  direction?: string;
}

export async function editCaptureCandidate(
  ctx: AuthContext,
  candidateId: string,
  input: EditCaptureCandidateInput,
): Promise<Result<CaptureCandidateRow>> {
  const existing = await getCaptureCandidate(ctx.supabase, ctx.userId, candidateId);
  if (!existing) return err({ code: "not_found", message: "That item wasn't found." });
  if (existing.review_status !== "pending" && existing.review_status !== "edited") {
    return err({ code: "already_actioned", message: "This item has already been reviewed." });
  }
  const updated = await updateCaptureCandidate(ctx.supabase, ctx.userId, candidateId, {
    ...input,
    // When the user explicitly provides a date, record that they confirmed it.
    dateSource: input.occurredAt !== undefined ? "user_confirmed" : undefined,
    reviewStatus: "edited",
  });
  return ok(updated);
}

export async function dismissCaptureCandidate(
  ctx: AuthContext,
  candidateId: string,
): Promise<Result<void>> {
  const existing = await getCaptureCandidate(ctx.supabase, ctx.userId, candidateId);
  if (!existing) return err({ code: "not_found", message: "That item wasn't found." });
  if (existing.review_status !== "pending" && existing.review_status !== "edited") {
    return err({ code: "already_actioned", message: "This item has already been reviewed." });
  }
  await updateCaptureCandidate(ctx.supabase, ctx.userId, candidateId, { reviewStatus: "rejected" });
  return ok(undefined);
}

// ---------------------------------------------------------------------------
// Reconciliation
// ---------------------------------------------------------------------------

export type ReconciliationStatus =
  | "linked"
  | "linked_write_failed"        // transaction matched but DB link write failed; retried next run
  | "transaction_already_linked" // another candidate in this run already claimed this transaction
  | "ambiguous"
  | "no_transaction_found";

export interface ReconciliationOutcome {
  candidateId: string;
  status: ReconciliationStatus;
  transactionId?: string;
  /** Set when status is 'ambiguous': the number of candidate transactions found. */
  matchCount?: number;
}

export interface ReconciliationResult {
  outcomes: ReconciliationOutcome[];
  /**
   * @deprecated Bounded-batch pagination now processes all candidates in a
   * single call. Always false. Kept for interface compatibility.
   */
  truncated: boolean;
}

/**
 * Finds every accepted capture candidate whose `created_transaction_id` is null and
 * attempts to locate the corresponding transaction by matching account, amount, type,
 * and occurred_at within a ±10-minute window around when the candidate was last updated.
 *
 * Pagination: fetches in batches of CAPTURE_CANDIDATES_BATCH_SIZE (500). The DB query
 * filters `created_transaction_id IS NULL` so each page reflects the current linked state;
 * candidates linked mid-run do not reappear. `truncated` is always false.
 *
 * One-to-one enforcement (within a run): `linkedTransactionIds` Set prevents two candidates
 * in the same run from claiming the same transaction. Cross-run atomicity is enforced by
 * a DB partial unique index (`supabase/migrations/20261107000001_atc_reconciliation_unique_link.sql`
 * — apply when authorized).
 *
 * When the DB unique index is live, a 23505 violation on the link write returns
 * `transaction_already_linked` (another run won the race). A generic write failure returns
 * `linked_write_failed`; that candidate retries on the next run.
 */
export async function reconcileAcceptedCandidates(
  ctx: AuthContext,
): Promise<ReconciliationResult> {
  const WINDOW_MS = 10 * 60 * 1000;
  const outcomes: ReconciliationOutcome[] = [];
  // in-memory dedup: one-to-one within this run; DB unique index closes the cross-run gap
  const linkedTransactionIds = new Set<string>();
  let offset = 0;

  while (true) {
    const batch = await listCaptureCandidatesBatch(ctx.supabase, ctx.userId, offset);
    if (batch.length === 0) break;

    for (const candidate of batch) {
      if (
        !candidate.account_id ||
        candidate.amount_minor === null ||
        !candidate.occurred_at ||
        !candidate.direction ||
        candidate.direction === "transfer"
      ) {
        outcomes.push({ candidateId: candidate.id, status: "no_transaction_found" });
        continue;
      }

      const updatedMs = new Date(candidate.updated_at).getTime();
      const windowStart = new Date(updatedMs - WINDOW_MS).toISOString();
      const windowEnd = new Date(updatedMs + WINDOW_MS).toISOString();

      const rows = await listTransactions(ctx.supabase, ctx.userId, {
        accountId: candidate.account_id,
        occurredFrom: candidate.occurred_at,
        occurredTo: candidate.occurred_at,
      });

      const matches = rows.filter(
        (t) =>
          t.amount_minor === candidate.amount_minor &&
          t.type === candidate.direction &&
          t.transfer_pair_id === null &&
          t.created_at >= windowStart &&
          t.created_at <= windowEnd,
      );

      if (matches.length === 0) {
        outcomes.push({ candidateId: candidate.id, status: "no_transaction_found" });
      } else if (matches.length > 1) {
        outcomes.push({ candidateId: candidate.id, status: "ambiguous", matchCount: matches.length });
      } else {
        const txId = matches[0]!.id;
        if (linkedTransactionIds.has(txId)) {
          outcomes.push({ candidateId: candidate.id, status: "transaction_already_linked", transactionId: txId });
        } else {
          let writeOk = false;
          let writeConflict = false;
          try {
            await updateCaptureCandidate(ctx.supabase, ctx.userId, candidate.id, { createdTransactionId: txId });
            writeOk = true;
          } catch (e) {
            // 23505 = DB unique constraint: another run already claimed this transaction
            if ((e as { code?: string }).code === "23505") writeConflict = true;
            // else: non-fatal; candidate stays null, retried on next run
          }
          if (writeOk) {
            linkedTransactionIds.add(txId);
            outcomes.push({ candidateId: candidate.id, status: "linked", transactionId: txId });
          } else if (writeConflict) {
            outcomes.push({ candidateId: candidate.id, status: "transaction_already_linked", transactionId: txId });
          } else {
            outcomes.push({ candidateId: candidate.id, status: "linked_write_failed", transactionId: txId });
          }
        }
      }
    }

    if (batch.length < CAPTURE_CANDIDATES_BATCH_SIZE) break;
    offset += CAPTURE_CANDIDATES_BATCH_SIZE;
  }

  return { outcomes, truncated: false };
}

export async function acceptCaptureCandidate(
  ctx: AuthContext,
  candidateId: string,
): Promise<Result<Record<string, unknown>>> {
  // Read and validate the candidate before attempting to claim it.
  const candidate = await getCaptureCandidate(ctx.supabase, ctx.userId, candidateId);
  if (!candidate) return err({ code: "not_found", message: "That item wasn't found." });
  if (candidate.review_status !== "pending" && candidate.review_status !== "edited") {
    return err({ code: "already_actioned", message: "This item has already been reviewed." });
  }
  if (!candidate.direction || candidate.direction === "transfer") {
    return err({ code: "direction_required", message: "Edit to set whether this is an expense or income before confirming." });
  }
  if (!candidate.account_id) {
    return err({ code: "account_required", message: "Choose an account before confirming." });
  }
  if (!candidate.category_id) {
    return err({ code: "category_required", message: "Choose a category before confirming." });
  }
  if (candidate.amount_minor === null || candidate.occurred_at === null) {
    return err({ code: "incomplete", message: "Edit to fill in the missing amount or date before confirming." });
  }

  // Atomically claim the candidate: single conditional UPDATE transitions
  // pending|edited → accepted. If another concurrent request already claimed
  // it, claimCaptureCandidate returns null and we stop immediately.
  const claimed = await claimCaptureCandidate(ctx.supabase, ctx.userId, candidateId);
  if (!claimed) {
    return err({ code: "already_actioned", message: "This item has already been reviewed." });
  }

  const profile = await getProfile(ctx);
  const privacyModeEnabled = profile?.privacy_mode_enabled ?? false;

  const payload = {
    accountId: candidate.account_id,
    type: candidate.direction,
    amountMinor: candidate.amount_minor,
    categoryId: candidate.category_id,
    occurredAt: candidate.occurred_at,
    merchant: candidate.merchant ?? undefined,
    description: candidate.description ?? undefined,
  };
  const summary = `Record ${candidate.direction === "income" ? "income" : "an expense"} of ${describeAmountForProvider(candidate.amount_minor, candidate.currency ?? "INR", privacyModeEnabled)}${candidate.merchant ? ` at ${candidate.merchant}` : ""} from notification`;

  // proposeCommand inserts a pending_confirmation row. If it throws (DB outage,
  // constraint violation), no transaction has been created — safe to roll back.
  let proposal;
  try {
    proposal = await proposeCommand(ctx, "web", "createTransaction", payload, {
      summary,
      fields: [
        { label: "Amount", value: describeAmountForProvider(candidate.amount_minor, candidate.currency ?? "INR", privacyModeEnabled) },
        { label: "Date", value: candidate.occurred_at },
      ],
    });
  } catch {
    await updateCaptureCandidate(ctx.supabase, ctx.userId, candidateId, { reviewStatus: "edited" }).catch(() => undefined);
    return err({ code: "internal_error", message: "Failed to record the transaction. Please try again." });
  }

  // confirmCommand always returns a Result — it never throws (see confirmation.ts:102).
  const confirmed = await confirmCommand(ctx, proposal.confirmationId, "web");
  if (!confirmed.ok) {
    // confirmCommand returned an error (not_found, expired, etc.) — no transaction
    // was committed, so rolling back to 'edited' is safe and allows a retry.
    await updateCaptureCandidate(ctx.supabase, ctx.userId, candidateId, { reviewStatus: "edited" }).catch(() => undefined);
    return err({ code: confirmed.error.code, message: confirmed.error.message });
  }

  // Transaction committed. Record the link; failure here is non-fatal because
  // the transaction already exists. The candidate stays 'accepted'.
  const createdTransactionId = confirmed.result.id as string | undefined;
  await updateCaptureCandidate(ctx.supabase, ctx.userId, candidateId, {
    createdTransactionId: createdTransactionId ?? null,
  }).catch(() => undefined);
  return ok(confirmed.result);
}
