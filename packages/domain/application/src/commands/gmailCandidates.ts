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
import { acceptGmailCandidateSchema } from "@spencare/validation";
import {
  callAcceptGmailCandidateAtomic,
  callRecordIdentifierSeparation,
  findCandidatesWithMatchingIdentifiers,
  getGmailCandidateById,
  getGmailCandidateByMessageKey,
  insertGmailCandidateIfAbsent,
  logSmartSaveCaptureFailure,
  resolvePendingGmailCandidate,
  updatePendingGmailCandidate,
  type GmailCandidateDirection,
  type GmailCandidateIdentifier,
  type GmailCandidateReviewStatus,
  type GmailCandidateRow,
  type GmailCandidateType,
  type MatchingCandidateSummary,
  type TransactionRow,
} from "@spencare/domain-infra";
import type { AuthContext } from "../types.js";
import { captureExpenseSmartSave } from "./smartSave.js";
import { mapTransactionErrorMessage } from "./transactionErrors.js";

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
 * Phase A5/B5: structured matching. Uses the Phase A1 `accounts.last4`
 * column (the account's own structured identity, validated at write time by
 * the `accounts_last4_format` CHECK) instead of the retired account-name
 * digit-boundary regex. `institution` is deliberately NOT part of the
 * predicate: the owner's CF-02 decision designates it backend metadata for
 * future use, and a card/account name or institution label must never
 * substitute for instrument identity (A5/B5 scope). last4 + instrument type
 * + ownership + currency is the complete, sufficient predicate — it already
 * distinguishes multiple cards at the same institution, since each must
 * carry its own last4.
 *
 * Five distinct non-match outcomes are preserved in control flow (never
 * collapsed into one unconditional branch), even though all five persist as
 * the same `{ accountId: null, required: true }` pair on the existing
 * schema — introducing a new persisted "reason" enum is out of this pass's
 * scope (no Review-surface consumer reads one today). Listed here in
 * priority order; the debit-card exclusion deliberately checks before the
 * generic unsupported-instrument check below, since it must never let a
 * debit-card suffix reach the account query at all, not merely end up
 * excluded by it:
 *   1. Insufficient evidence   — missing/conflicting/malformed instrument.
 *   2. Debit-card exclusion    — see the A1-R6 note below; distinct from
 *                                 "unsupported" because debit_card IS a
 *                                 recognized, well-formed instrument type,
 *                                 deliberately excluded from auto-match.
 *   3. Unsupported instrument  — wallet/unknown types have no reliable
 *                                 structured identity to match against.
 *   4. No match                — zero eligible accounts share the last4.
 *   5. Ambiguous match          — more than one eligible account shares it.
 */
async function matchAccount(
  ctx: AuthContext,
  extraction: FinancialEmailExtraction,
): Promise<AccountMatch> {
  if (extraction.instrument.kind !== "present" || !extraction.instrument.value.last4) {
    // (1) Insufficient evidence: instrument missing, conflicting, or present
    // without a captured suffix.
    return { accountId: null, required: true };
  }
  const { last4, type } = extraction.instrument.value;

  // (1) Insufficient evidence, defensive: the extraction layer's own capture
  // group already guarantees exactly four ASCII digits, but this function no
  // longer trusts that invariant implicitly — a malformed suffix must route
  // to Review rather than silently comparing against a stale/short value.
  if (!/^[0-9]{4}$/.test(last4)) {
    return { accountId: null, required: true };
  }

  // A1-R6 safety fix, preserved under structured matching (3): debit-card
  // suffix identifies the CARD NUMBER, not the bank account number. These two
  // identifiers can legitimately differ — e.g. an HDFC account ending 8584
  // may carry a debit card ending 9999. Without a separately verified
  // debit-card-to-bank-account relationship, a coincidentally equal last4
  // would be false identity proof under the exact same predicate used for
  // bank_account/credit_card below. Always route to Review until a verified
  // association mechanism exists (see D-debit-card-identity owner decision).
  // This check must stay structurally earlier than the account query: it
  // must never read accounts.last4 for a debit-card suffix at all.
  if (type === "debit_card") {
    // (2) Debit-card exclusion.
    return { accountId: null, required: true };
  }

  // (3) Unsupported instrument: wallet/unknown instruments carry no
  // structured account identity to compare against. Checked before the
  // account query so no unnecessary round-trip is made for a type that can
  // never produce a match.
  if (type !== "bank_account" && type !== "credit_card") {
    return { accountId: null, required: true };
  }

  const { data, error } = await ctx.supabase
    .from("accounts")
    .select("id, type, currency, last4")
    .eq("user_id", ctx.userId)
    .is("deleted_at", null)
    .eq("is_archived", false);
  if (error) throw error;

  const amountCurrency =
    extraction.amount.kind === "present" ? extraction.amount.value.currency : null;

  const compatible = (data ?? []).filter((account) => {
    // Structured identity only: an account with no recorded last4 (legacy
    // record, or a type that never collects one) can never be proven to
    // match — it is excluded rather than treated as a wildcard.
    if (account.last4 !== last4) return false;
    if (amountCurrency && account.currency !== amountCurrency) return false;
    if (type === "credit_card") return account.type === "credit_card";
    // debit_card is handled by the early return above — it never reaches here.
    // bank_account matches bank accounts only. Cash accounts are explicitly
    // excluded: a cash account has no card/account number to carry a last4,
    // and must never be treated as instrument-compatible.
    return account.type === "bank";
  });

  if (compatible.length === 1) {
    // (Unique match)
    return { accountId: compatible[0]!.id, required: false };
  }
  // (4) No match (zero) or (5) Ambiguous match (more than one): never guess.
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

  // Preserve all typed identifiers (DE-08: cross-candidate matching needs
  // every identifier, not just identifiers[0]).
  const referenceIds: GmailCandidateIdentifier[] = extraction.identifiers
    .filter((id) => id.value.trim().length > 0)
    .map((id) => ({ type: id.type, value: id.value.trim() }));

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
    referenceIds,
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
      referenceIds,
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
  /**
   * When true, the caller has already seen the possible-duplicate warning and
   * is explicitly proceeding. The pre-acceptance match check is bypassed.
   * Never set by the UI automatically — requires a deliberate user action.
   */
  acknowledgedPossibleDuplicate?: boolean;
  /**
   * When true, the caller has already seen the lookup-unavailable warning
   * (STATE D) and is explicitly proceeding. The pre-acceptance match check
   * is skipped entirely. Never set by the UI automatically.
   */
  acknowledgedLookupUnavailable?: boolean;
}

/** Classification of a cross-candidate reference match. Advisory only — never blocks. */
export type ReferenceMatchStrength = "strong" | "supporting" | "none";

export interface ReferenceMatchResult {
  strength: ReferenceMatchStrength;
  /** Candidates whose reference_ids overlap with the current candidate. */
  matchingCandidates: MatchingCandidateSummary[];
}

export type AcceptGmailCandidateResult =
  | { status: "created"; transaction: TransactionRow; candidate: GmailCandidateRow }
  | { status: "not_found" }
  | { status: "not_acceptable"; reason: string }
  | { status: "create_failed"; message: string }
  | {
      /**
       * Pre-acceptance match check found a possible duplicate. The candidate
       * has NOT been accepted. The caller should surface the warning and
       * resubmit with acknowledgedPossibleDuplicate=true if the user proceeds.
       */
      status: "possible_duplicate";
      match: ReferenceMatchResult;
    }
  | {
      /**
       * Canonical identifier enforcement (DE08-B-2) blocked the acceptance
       * because an authoritative identifier (upi_ref, utr, or bank_ref) is
       * already claimed by a live, same-direction transaction from another
       * candidate, and no pairwise separation has been recorded.
       *
       * The candidate has NOT been accepted. The user must review the
       * conflicting transaction and either reject this candidate or record a
       * separation before proceeding.
       */
      status: "duplicate_blocked";
      conflictingCandidateId: string;
      conflictingTransactionId: string | null;
      identifierType: string;
      keyId: string;
    }
  | {
      /**
       * Pre-acceptance match check could not complete because the duplicate
       * lookup infrastructure was temporarily unavailable (STATE D). The
       * candidate has NOT been accepted. The caller should surface the
       * lookup-unavailable warning and resubmit with
       * acknowledgedLookupUnavailable=true if the user proceeds.
       */
      status: "lookup_unavailable";
    };

/** Identifier types that are authoritative enough to trigger a strong-match advisory. */
const STRONG_MATCH_TYPES = new Set<GmailCandidateIdentifier["type"]>(["upi_ref", "utr", "bank_ref"]);

/**
 * Classifies a set of matching candidates as strong or supporting.
 *
 * Strong: at least one authoritative identifier (upi_ref, utr, bank_ref) matches
 *         an accepted candidate that already has a linked transaction.
 * Supporting: any authoritative-type match (candidate may still be pending),
 *             or the candidate has the same amount/date/account.
 * None: no authoritative identifier overlap.
 *
 * Advisory only: never causes automatic transaction linking.
 */
export function classifyReferenceMatch(candidates: MatchingCandidateSummary[]): ReferenceMatchResult {
  if (candidates.length === 0) return { strength: "none", matchingCandidates: [] };

  const hasStrong = candidates.some(
    (c) =>
      c.review_status === "accepted" &&
      c.created_transaction_id !== null &&
      c.matched_identifiers.some((id) => STRONG_MATCH_TYPES.has(id.type)),
  );
  if (hasStrong) return { strength: "strong", matchingCandidates: candidates };

  const hasSupporting = candidates.some((c) =>
    c.matched_identifiers.some((id) => STRONG_MATCH_TYPES.has(id.type)),
  );
  if (hasSupporting) return { strength: "supporting", matchingCandidates: candidates };

  return { strength: "none", matchingCandidates: candidates };
}

/**
 * Accepts a pending Gmail candidate by creating a canonical transaction and
 * marking the candidate accepted.
 *
 * Validation and normalization are the same as `createTransaction`'s (UUID ids,
 * a positive integer amount in minor units up to 1e12, bounded merchant and
 * description, and a date-only `occurredAt` expanded to IST midnight), so a Gmail
 * acceptance cannot store anything a manual entry would have refused.
 *
 * Delegates the writes to the `accept_gmail_candidate_atomic` Postgres function,
 * which executes them in a single database transaction:
 *   1. SELECT … FOR UPDATE on the candidate (serializes concurrent requests)
 *   2. create_transaction (full financial validation, balance update, audit log)
 *   3. UPDATE gmail_financial_candidates SET review_status='accepted', created_transaction_id=…
 *
 * Steps 2 and 3 are atomic — Postgres commits or rolls back both together.
 * Process failure after step 2 is impossible to leave in a partial state.
 * Retry after crash: the candidate is still pending, calling the function
 * again retries step 2+3 atomically; no duplicate transaction is created
 * because the previous attempt's transaction was rolled back with the
 * candidate update. If the candidate is already accepted when retried, the
 * function returns the linked transaction (idempotency path).
 *
 * After a committed expense, Smart Save capture runs as it does for
 * `createTransaction`. It is best-effort: a failure never changes the result,
 * because the transaction is already committed. Running capture again on a
 * replay leaves an active allocation unchanged; a reversed allocation is
 * re-confirmed in place by the shared capture path (see captureSmartSaveBestEffort).
 */
export async function acceptGmailCandidate(
  ctx: AuthContext,
  input: AcceptGmailCandidateInput,
): Promise<AcceptGmailCandidateResult> {
  const parsed = acceptGmailCandidateSchema.safeParse(input);
  if (!parsed.success) {
    return {
      status: "create_failed",
      message: parsed.error.issues[0]?.message ?? "Invalid transaction details.",
    };
  }
  const fields = parsed.data;

  // Pre-acceptance match check (DE08-A: advisory; DE08-B-6: surfaces lookup failures).
  // Skipped when the user has already acknowledged either the possible-duplicate
  // warning or the lookup-unavailable warning (STATE D).
  if (!input.acknowledgedPossibleDuplicate && !input.acknowledgedLookupUnavailable) {
    const candidateRow = await getGmailCandidateById(
      ctx.serviceRoleSupabase,
      ctx.userId,
      fields.candidateId,
    );
    if (candidateRow && Array.isArray(candidateRow.reference_ids) && candidateRow.reference_ids.length > 0) {
      let matches: MatchingCandidateSummary[];
      try {
        matches = await findCandidatesWithMatchingIdentifiers(
          ctx.serviceRoleSupabase,
          ctx.userId,
          fields.candidateId,
          candidateRow.reference_ids,
        );
      } catch {
        // Lookup infrastructure was temporarily unavailable — surface STATE D so
        // the user can decide whether to proceed without a duplicate check.
        return { status: "lookup_unavailable" };
      }
      const matchResult = classifyReferenceMatch(matches);
      if (matchResult.strength !== "none") {
        return { status: "possible_duplicate", match: matchResult };
      }
    }
  }

  let accepted: { transaction: Record<string, unknown>; candidate: GmailCandidateRow };
  try {
    accepted = await callAcceptGmailCandidateAtomic(ctx.serviceRoleSupabase, ctx.userId, {
      candidateId: fields.candidateId,
      accountId: fields.accountId,
      categoryId: fields.categoryId,
      amountMinor: fields.amountMinor,
      occurredAt: fields.occurredAt,
      merchant: fields.merchant,
      description: fields.description,
    });
  } catch (e) {
    return mapAcceptError(e);
  }

  const transaction = accepted.transaction as unknown as TransactionRow;
  if (transaction.type === "expense") {
    await captureSmartSaveBestEffort(ctx, transaction);
  }
  return { status: "created", transaction, candidate: accepted.candidate };
}

/** Maps an error raised by `accept_gmail_candidate_atomic` to a result the UI can show. */
function mapAcceptError(e: unknown): AcceptGmailCandidateResult {
  const pgErr = e as { message?: string; details?: string; code?: string } | null;
  const msg = pgErr?.message ?? "";
  if (msg === "not_found") return { status: "not_found" };
  if (msg === "not_authorized") {
    // Shown as not_found so a caller cannot tell "absent" from "someone else's". On the
    // service-role path this should never happen, so record it for operators (no ids).
    console.error("[gmailCandidates] accept_gmail_candidate_atomic raised not_authorized", {
      code: pgErr?.code ?? null,
    });
    return { status: "not_found" };
  }
  if (msg === "already_reviewed") {
    return { status: "not_acceptable", reason: `Candidate is already ${pgErr?.details ?? "reviewed"}.` };
  }
  if (msg === "direction_not_acceptable") {
    return {
      status: "not_acceptable",
      reason: pgErr?.details ?? "Cannot accept this candidate direction.",
    };
  }
  if (msg === "already_accepted_no_transaction") {
    return {
      status: "not_acceptable",
      reason:
        "A previous acceptance created a transaction that no longer exists. " +
        "Please check your transactions and reject this candidate if needed.",
    };
  }
  if (msg === "duplicate_blocked") {
    // DETAIL is a JSON string from the database:
    // { conflicting_candidate_id, conflicting_transaction_id, identifier_type, key_id }
    let detail: {
      conflicting_candidate_id?: string;
      conflicting_transaction_id?: string | null;
      identifier_type?: string;
      key_id?: string;
    } = {};
    try {
      detail = JSON.parse(pgErr?.details ?? "{}");
    } catch {
      // Malformed DETAIL: return a safe fallback that still distinguishes duplicate_blocked from other errors.
    }
    return {
      status: "duplicate_blocked",
      conflictingCandidateId: detail.conflicting_candidate_id ?? "",
      conflictingTransactionId: detail.conflicting_transaction_id ?? null,
      identifierType: detail.identifier_type ?? "",
      keyId: detail.key_id ?? "",
    };
  }
  const friendly = mapTransactionErrorMessage(msg, "");
  if (friendly) return { status: "create_failed", message: friendly };
  // Unrecognised: keep the raw database text out of the UI but leave a trace for operators.
  console.error("[gmailCandidates] accept_gmail_candidate_atomic failed", {
    code: pgErr?.code ?? null,
    message: msg || null,
  });
  return { status: "create_failed", message: "Couldn't save this transaction. Try again." };
}

/**
 * Smart Save capture for a just-accepted expense, mirroring `createTransaction`.
 * The transaction is already committed, so a failure here is logged to
 * smart_save_events (picked up by the lazy retry and the recovery cron) and
 * never surfaced as a failed acceptance. Capture never creates a second
 * allocation for the transaction: an active allocation (confirmed, pending_cc
 * or released) is returned unchanged, and a reversed allocation is re-confirmed
 * through the shared recapture path (`recapture_smart_save`), with the
 * contribution recomputed from the transaction. A replayed acceptance therefore
 * recaptures a reversed allocation.
 */
export type RecordIdentifierSeparationInput = {
  keyId: string;
  candidateA: string;
  candidateB: string;
};

export type RecordIdentifierSeparationResult =
  | { status: "recorded" }
  | { status: "not_found" }
  | { status: "invalid_pair" }
  | { status: "not_associated" }
  | { status: "failed"; message: string };

export async function recordIdentifierSeparation(
  ctx: AuthContext,
  input: RecordIdentifierSeparationInput,
): Promise<RecordIdentifierSeparationResult> {
  try {
    await callRecordIdentifierSeparation(ctx.serviceRoleSupabase, ctx.userId, {
      keyId: input.keyId,
      candidateA: input.candidateA,
      candidateB: input.candidateB,
    });
    return { status: "recorded" };
  } catch (e) {
    const msg = (e as { message?: string } | null)?.message ?? "";
    if (msg === "key_not_found" || msg === "candidate_not_found") return { status: "not_found" };
    if (msg === "invalid_pair") return { status: "invalid_pair" };
    if (msg === "not_authorized") return { status: "not_found" };
    if (msg === "identifier_not_associated") return { status: "not_associated" };
    console.error("[gmailCandidates] record_identifier_separation failed", {
      code: (e as { code?: string } | null)?.code ?? null,
    });
    return { status: "failed", message: "Couldn't record separation. Please try again." };
  }
}

async function captureSmartSaveBestEffort(ctx: AuthContext, row: TransactionRow): Promise<void> {
  try {
    await captureExpenseSmartSave(ctx, row.id, row.account_id, row.amount_minor, row.currency);
  } catch (e) {
    try {
      await logSmartSaveCaptureFailure(
        ctx.supabase,
        ctx.userId,
        row.id,
        row.amount_minor,
        row.currency,
        row.account_id,
        e instanceof Error ? e.message : String(e),
      );
    } catch {
      // Logging is best effort too; the recovery cron cannot retry what was never logged,
      // but the accepted transaction itself is unaffected.
    }
  }
}
