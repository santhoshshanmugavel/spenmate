/**
 * Gmail candidate persistence — Phase 1B Pass 4.
 *
 * Converts an extraction result (unconfirmed evidence) into a durable
 * `gmail_financial_candidates` row. Candidates are NOT transactions:
 * nothing here creates, confirms or saves a financial record.
 *
 * Guarantees:
 *  - Idempotent by (user, gmail_message_id, gmail_attachment_id).
 *  - A reviewed candidate is never overwritten or reset to pending.
 *  - Direction is only set where the event semantics support it: a bank
 *    debit is not automatically an expense, a bank credit is not income,
 *    transfers/repayments are transfers, refunds/reversals stay unresolved.
 *  - Account assignment requires a unique compatible match; otherwise the
 *    ambiguity is preserved for review (`account_match_required`).
 *  - Only extracted facts and provenance are stored; no body, subject,
 *    attachments, tokens, OTPs or full card numbers.
 */

import {
  extractFinancialEmail,
  normalizeMerchantName,
  type FinancialEmailExtraction,
  type GmailExtractionEventType,
  type GmailMessageEvidence,
} from "@spencare/domain-core";
import {
  claimGmailCandidateAcceptance,
  getGmailCandidateByMessageKey,
  getTransaction,
  insertGmailCandidateIfAbsent,
  releaseGmailCandidateAcceptanceLock,
  resolvePendingGmailCandidate,
  updatePendingGmailCandidate,
  type GmailCandidateDirection,
  type GmailCandidateReviewStatus,
  type GmailCandidateRow,
  type GmailCandidateType,
  type TransactionRow,
} from "@spencare/domain-infra";
import type { AuthContext } from "../types.js";
import { createTransaction } from "./transactions.js";

/** Events that represent an actual money movement (candidate_type transaction). */
const TRANSACTION_EVENT_TYPES: ReadonlySet<GmailExtractionEventType> = new Set([
  "bank_debit",
  "bank_credit",
  "upi_payment",
  "neft_transfer",
  "imps_transfer",
  "rtgs_transfer",
  "atm_withdrawal",
  "card_purchase",
  "credit_card_purchase",
  "credit_card_repayment",
  "refund",
  "reversal",
  "loan_emi",
]);

/**
 * Maps an event to the schema's candidate_type.
 * Returns null for non-financial content (nothing to persist).
 * Failed payments and balance/bill notices are `other`, not transactions;
 * statements are `statement`.
 */
export function mapEventToCandidateType(eventType: GmailExtractionEventType): GmailCandidateType | null {
  if (eventType === "non_financial") return null;
  if (eventType === "statement_notification") return "statement";
  if (TRANSACTION_EVENT_TYPES.has(eventType)) return "transaction";
  return "other";
}

/**
 * Maps the event to the schema's transaction_type direction, only when the
 * semantics support it:
 *  - Card purchases are expenses.
 *  - NEFT/IMPS/RTGS movements, credit-card repayments and ATM cash
 *    withdrawals are transfers (never income/expense).
 *  - A plain bank debit/credit or UPI payment has no proven purpose, so the
 *    direction stays NULL rather than assuming expense/income.
 *  - Refunds and reversals stay NULL so they can never inflate income.
 */
export function mapEventToDirection(
  eventType: GmailExtractionEventType,
  lifecycleStatus?: string,
): GmailCandidateDirection {
  // Pending/authorization-only events are not completed money movements:
  // never assign a completed expense/transfer direction to them.
  if (lifecycleStatus === "pending" || lifecycleStatus === "authorization_only") return null;
  switch (eventType) {
    case "credit_card_purchase":
    case "card_purchase":
      return "expense";
    case "neft_transfer":
    case "imps_transfer":
    case "rtgs_transfer":
    case "credit_card_repayment":
    case "atm_withdrawal":
      return "transfer";
    default:
      return null;
  }
}

/**
 * Lifecycle guard for `staged_review_status`:
 * pending -> accepted | edited | rejected | matched_existing, and nothing
 * else. Terminal states are immutable; pending can never be re-entered.
 */
export function isAllowedGmailCandidateTransition(
  from: GmailCandidateReviewStatus,
  to: GmailCandidateReviewStatus,
): boolean {
  return from === "pending" && to !== "pending";
}

function toMinorUnitsNumber(minor: bigint): number | null {
  if (minor > BigInt(Number.MAX_SAFE_INTEGER) || minor < BigInt(Number.MIN_SAFE_INTEGER)) {
    return null;
  }
  return Number(minor);
}

function uncertaintyOf(value: { kind: string; reason?: string }): string {
  if (value.kind === "present") return "present";
  if (value.kind === "conflicting") return "conflicting";
  return value.reason ?? "missing";
}

function dateOnly(value: string): string | null {
  return /^\d{4}-\d{2}-\d{2}/.test(value) ? value.slice(0, 10) : null;
}

interface AccountMatch {
  accountId: string | null;
  required: boolean;
}

/**
 * Matches the candidate to exactly one compatible account.
 *
 * The current schema has no dedicated last-four column on accounts; the
 * suffix is matched against the account name with a digit-boundary check,
 * filtered by instrument-compatible account type and currency. Multiple
 * or zero matches leave account_id NULL and set account_match_required.
 */
async function matchAccount(
  ctx: AuthContext,
  extraction: FinancialEmailExtraction,
): Promise<AccountMatch> {
  if (extraction.instrument.kind !== "present" || !extraction.instrument.value.last4) {
    return { accountId: null, required: true };
  }
  const { last4, type } = extraction.instrument.value;

  const { data, error } = await ctx.supabase
    .from("accounts")
    .select("id, name, type, currency")
    .eq("user_id", ctx.userId)
    .is("deleted_at", null)
    .eq("is_archived", false);
  if (error) throw error;

  const amountCurrency =
    extraction.amount.kind === "present" ? extraction.amount.value.currency : null;

  const compatible = (data ?? []).filter((account) => {
    if (amountCurrency && account.currency !== amountCurrency) return false;
    if (type === "credit_card") return account.type === "credit_card";
    if (type === "debit_card") return account.type === "bank";
    if (type === "bank_account") return account.type === "bank" || account.type === "cash";
    // wallet/unknown: no reliable instrument identity -> never assign.
    return false;
  });

  const suffixPattern = new RegExp(`(^|\\D)${last4}(\\D|$)`);
  const matches = compatible.filter((account) => suffixPattern.test(account.name));

  if (matches.length === 1) {
    return { accountId: matches[0]!.id, required: false };
  }
  // Zero or several matches: never guess.
  return { accountId: null, required: true };
}

export interface PersistGmailCandidateInput {
  extraction: FinancialEmailExtraction;
  /** Gmail received timestamp of the source message. */
  receivedAt: string;
}

export type PersistGmailCandidateResult =
  | { status: "inserted"; candidate: GmailCandidateRow }
  | { status: "updated_pending"; candidate: GmailCandidateRow }
  | { status: "existing_reviewed"; candidate: GmailCandidateRow }
  | { status: "skipped"; reason: string };

/**
 * Persists one extraction result as an unconfirmed candidate.
 * Service-role writes, always scoped to ctx.userId.
 */
export async function persistGmailCandidate(
  ctx: AuthContext,
  input: PersistGmailCandidateInput,
): Promise<PersistGmailCandidateResult> {
  const { extraction } = input;

  const candidateType = mapEventToCandidateType(extraction.eventType);
  if (!candidateType) {
    return { status: "skipped", reason: "non_financial_content" };
  }

  const amount =
    extraction.amount.kind === "present"
      ? {
          minor: toMinorUnitsNumber(extraction.amount.value.minorUnits),
          currency: extraction.amount.value.currency,
        }
      : null;
  if (extraction.amount.kind === "present" && amount?.minor === null) {
    return { status: "skipped", reason: "amount_exceeds_safe_integer" };
  }

  const occurredAt =
    extraction.occurredAt.kind === "present" ? dateOnly(extraction.occurredAt.value) : null;

  const merchantSource =
    extraction.descriptor.kind === "present"
      ? extraction.descriptor.value
      : extraction.counterparty.kind === "present"
        ? extraction.counterparty.value
        : null;
  const normalizedMerchant = merchantSource ? normalizeMerchantName(merchantSource) || null : null;

  const referenceId = extraction.identifiers[0]?.value ?? null;

  const { accountId, required } = await matchAccount(ctx, extraction);

  const confidenceScore = Math.max(
    0,
    Math.min(1, Math.round((extraction.confidence.score / 100) * 1000) / 1000),
  );

  const extractionWarnings: Record<string, unknown> = {
    templateId: extraction.templateId,
    templateSupport: extraction.templateSupport,
    parserVersion: extraction.provenance.parserVersion,
    eventType: extraction.eventType,
    lifecycleStatus: extraction.lifecycleStatus,
    rail: extraction.rail,
    institution: extraction.institution,
    classificationReasons: extraction.confidence.reasons,
    warnings: extraction.warnings,
    uncertainty: {
      amount: uncertaintyOf(extraction.amount),
      occurredAt: uncertaintyOf(extraction.occurredAt),
      instrument: uncertaintyOf(extraction.instrument),
      counterparty: uncertaintyOf(extraction.counterparty),
      descriptor: uncertaintyOf(extraction.descriptor),
    },
    instrument: extraction.instrument.kind === "present" ? extraction.instrument.value : null,
    counterparty:
      extraction.counterparty.kind === "present" ? extraction.counterparty.value : null,
    descriptor: extraction.descriptor.kind === "present" ? extraction.descriptor.value : null,
    identifiers: extraction.identifiers,
    // jsonb cannot carry bigint: convert the snapshot amount explicitly.
    accountSnapshot: extraction.accountSnapshot
      ? {
          kind: extraction.accountSnapshot.kind,
          amount: {
            minorUnits: extraction.accountSnapshot.amount.minorUnits.toString(),
            currency: extraction.accountSnapshot.amount.currency,
          },
        }
      : null,
  };

  const insertResult = await insertGmailCandidateIfAbsent(ctx.serviceRoleSupabase, {
    userId: ctx.userId,
    gmailMessageId: extraction.provenance.messageId,
    gmailThreadId: extraction.provenance.threadId,
    gmailAttachmentId: "",
    senderDomain: extraction.provenance.senderDomain || null,
    receivedAt: input.receivedAt,
    parserVersion: extraction.provenance.parserVersion,
    candidateType,
    direction: mapEventToDirection(extraction.eventType, extraction.lifecycleStatus),
    accountId,
    normalizedAmountMinor: amount?.minor ?? null,
    currency: amount?.currency ?? null,
    normalizedDate: occurredAt,
    normalizedMerchant,
    referenceId,
    confidenceScore,
    accountMatchRequired: required,
    extractionWarnings,
  });

  if (!insertResult.row) {
    return { status: "skipped", reason: "candidate_not_found_after_insert" };
  }
  if (insertResult.inserted) {
    return { status: "inserted", candidate: insertResult.row };
  }
  if (insertResult.row.review_status !== "pending") {
    // The user already reviewed this message: never overwrite that decision.
    return { status: "existing_reviewed", candidate: insertResult.row };
  }

  const updated = await updatePendingGmailCandidate(
    ctx.serviceRoleSupabase,
    ctx.userId,
    insertResult.row.id,
    {
      parserVersion: extraction.provenance.parserVersion,
      candidateType,
      direction: mapEventToDirection(extraction.eventType, extraction.lifecycleStatus),
      accountId,
      normalizedAmountMinor: amount?.minor ?? null,
      currency: amount?.currency ?? null,
      normalizedDate: occurredAt,
      normalizedMerchant,
      referenceId,
      confidenceScore,
      accountMatchRequired: required,
      extractionWarnings,
    },
  );

  if (!updated) {
    // Raced with a review decision: preserve the reviewed row and return its
    // current state (the earlier snapshot may still say 'pending').
    const fresh = await getGmailCandidateByMessageKey(
      ctx.serviceRoleSupabase,
      ctx.userId,
      extraction.provenance.messageId,
      "",
    );
    return { status: "existing_reviewed", candidate: fresh ?? insertResult.row };
  }
  return { status: "updated_pending", candidate: updated };
}

/**
 * Integration boundary for future sync wiring: extracts and persists.
 * NOT wired into the sync executor or any route/cron in this pass.
 * Safe to re-run for the same message (idempotent persistence).
 */
export async function processGmailMessageForCandidates(
  ctx: AuthContext,
  evidence: GmailMessageEvidence,
): Promise<PersistGmailCandidateResult> {
  const extraction = extractFinancialEmail(evidence);
  return persistGmailCandidate(ctx, { extraction, receivedAt: evidence.receivedAt });
}

/**
 * Rejects a pending candidate (the only terminal transition that needs no
 * transaction). Returns null when the candidate is absent, foreign, or already reviewed.
 */
export async function rejectGmailCandidate(
  ctx: AuthContext,
  candidateId: string,
): Promise<GmailCandidateRow | null> {
  return resolvePendingGmailCandidate(
    ctx.serviceRoleSupabase,
    ctx.userId,
    candidateId,
    "rejected",
  );
}

export interface AcceptGmailCandidateInput {
  candidateId: string;
  accountId: string;
  categoryId: string;
  amountMinor: number;
  occurredAt: string;
  merchant?: string | null;
  description?: string | null;
}

export type AcceptGmailCandidateResult =
  | { status: "created"; transaction: TransactionRow; candidate: GmailCandidateRow }
  | { status: "not_found" }
  | { status: "not_acceptable"; reason: string }
  | { status: "create_failed"; message: string };

/**
 * Accepts a pending Gmail candidate by creating a canonical transaction and
 * marking the candidate accepted. The user has already reviewed the evidence
 * in the review UI; this function carries out their explicit instruction.
 *
 * Only expense and income candidates can be accepted here. Transfer
 * candidates must be added manually via the standard transaction form.
 *
 * Idempotency guarantee: if a previous call created the transaction but failed to
 * update the candidate status, `created_transaction_id` on the row is non-null while
 * `review_status` is still `pending`. In that case the existing transaction is reused
 * and no duplicate is created. The unique partial index
 * `gmail_financial_candidates_unique_transaction_link` enforces the one-to-one
 * constraint at the database level.
 */
export async function acceptGmailCandidate(
  ctx: AuthContext,
  input: AcceptGmailCandidateInput,
): Promise<AcceptGmailCandidateResult> {
  const { data: rows, error: fetchError } = await ctx.serviceRoleSupabase
    .from("gmail_financial_candidates")
    .select("id, user_id, review_status, direction, candidate_type, created_transaction_id")
    .eq("id", input.candidateId)
    .eq("user_id", ctx.userId)
    .limit(1);
  if (fetchError) throw fetchError;
  const row = rows?.[0];
  if (!row) return { status: "not_found" };

  if (row.review_status !== "pending") {
    return { status: "not_acceptable", reason: `Candidate is already ${row.review_status}.` };
  }

  if (row.direction !== "expense" && row.direction !== "income") {
    return {
      status: "not_acceptable",
      reason:
        row.direction === "transfer"
          ? "Transfer and repayment candidates must be added manually using the Add Transaction form."
          : "The transaction type could not be determined. Review the evidence and add manually if needed.",
    };
  }

  // Idempotency: a previous acceptance attempt created the transaction but the
  // candidate status update failed. Reuse the existing transaction instead of
  // creating a duplicate.
  if (row.created_transaction_id) {
    const existingTxn = await getTransaction(ctx.supabase, ctx.userId, row.created_transaction_id);
    if (!existingTxn) {
      // The previously created transaction was deleted. Surface this as not_acceptable
      // so the user can review and manually reject the candidate if needed.
      return {
        status: "not_acceptable",
        reason:
          "A previous acceptance attempt created a transaction that no longer exists. " +
          "Please check your transactions and reject this candidate if needed.",
      };
    }
    const resolved = await resolvePendingGmailCandidate(
      ctx.serviceRoleSupabase,
      ctx.userId,
      input.candidateId,
      "accepted",
      { createdTransactionId: row.created_transaction_id },
    );
    return {
      status: "created",
      transaction: existingTxn,
      candidate: resolved ?? (row as unknown as GmailCandidateRow),
    };
  }

  // Concurrency guard: atomically claim the acceptance slot before creating the
  // transaction. PostgreSQL serializes concurrent UPDATE statements at the row level;
  // only one of two simultaneous requests can win the claim. The loser receives null
  // and must not proceed to createTransaction, preventing orphaned duplicates.
  const claimed = await claimGmailCandidateAcceptance(ctx.serviceRoleSupabase, ctx.userId, input.candidateId);
  if (!claimed) {
    return {
      status: "not_acceptable",
      reason: "Acceptance is already in progress for this candidate. Please try again shortly.",
    };
  }

  const kind = row.direction;
  const result = await createTransaction.execute(ctx, {
    kind,
    accountId: input.accountId,
    categoryId: input.categoryId,
    amountMinor: input.amountMinor,
    merchant: input.merchant ?? undefined,
    description: input.description ?? undefined,
    occurredAt: input.occurredAt,
  });

  if (!result.ok) {
    // Release the lock so the user can retry after fixing the input.
    await releaseGmailCandidateAcceptanceLock(ctx.serviceRoleSupabase, ctx.userId, input.candidateId);
    return { status: "create_failed", message: result.error.message };
  }

  const transaction = result.value;
  const resolved = await resolvePendingGmailCandidate(
    ctx.serviceRoleSupabase,
    ctx.userId,
    input.candidateId,
    "accepted",
    { createdTransactionId: transaction.id },
  );

  if (!resolved) {
    // Transaction was created; candidate resolution lost a race.
    // Return the transaction; the candidate stays pending for a retry.
    // On retry, the created_transaction_id check above will recover safely.
    return { status: "created", transaction, candidate: row as unknown as GmailCandidateRow };
  }

  return { status: "created", transaction, candidate: resolved };
}
