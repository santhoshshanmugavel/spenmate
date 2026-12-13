/**
 * Canonical credit card payment matching and obligation lifecycle service.
 *
 * All systems (notification engine, Spensa tools, cron) must call these
 * functions. No system may implement independent matching logic.
 *
 * Transfer model:
 *   A Bank/Cash -> Credit Card transfer creates two transaction rows that
 *   share a transfer_pair_id. The credit card side has account_id = cardId
 *   and type = 'transfer'. That row is the payment candidate.
 */

import {
  calculateCreditCardBillCycle,
  billingConfigFromAccount,
  getCreditCardBillingCycleForMonth,
  deriveCreditCardPaymentStatus,
  remainingStatementPayableMinor,
  type CreditCardBillSnapshot,
  type CreditCardPaymentStatus,
} from "@spencare/domain-core";
import { computeStatementBalanceForPeriod } from "../queries/accounts.js";
import { readTrustedMcpBilling } from "./mcpBillingRead.js";
import type { AuthContext } from "../types.js";

export type ObligationStatus = "unpaid" | "partial" | "paid";

export interface CreditCardObligation {
  id: string;
  accountId: string;
  statementDate: string;
  periodStart: string;
  periodEnd: string;
  statementBalanceMinor: number;
  paidMinor: number;
  adjustmentsMinor: number;
  remainingMinor: number;
  status: ObligationStatus;
  dueDate: string | null;
  /** Issuer-reported minimum amount due in minor units. Null when not provided. Never auto-calculated. */
  minimumAmountDueMinor: number | null;
  generatedAt?: string;
  isNew?: boolean;
}

export interface PaymentMatchResult {
  outcome: "matched" | "needs_review" | "unmatched" | "already_paid";
  obligationId?: string;
  linkId?: string;
  amountAppliedMinor?: number;
  newStatus?: ObligationStatus;
  remainingMinor?: number;
  candidateTransactionIds?: string[];
  reason?: string;
}

/**
 * Idempotently creates or updates the obligation for a given account +
 * statement date. Safe to call from cron on every run.
 */
export async function upsertCreditCardObligation(
  ctx: AuthContext,
  input: {
    accountId: string;
    statementDate: string;
    periodStart: string;
    periodEnd: string;
    statementBalanceMinor: number;
    dueDate: string;
  },
): Promise<CreditCardObligation> {
  const { data, error } = await ctx.supabase.rpc("upsert_cc_obligation", {
    p_user_id: ctx.userId,
    p_account_id: input.accountId,
    p_statement_date: input.statementDate,
    p_period_start: input.periodStart,
    p_period_end: input.periodEnd,
    p_statement_balance_minor: input.statementBalanceMinor,
    p_due_date: input.dueDate,
  });
  if (error) throw new Error(`upsert_cc_obligation_failed: ${error.message}`);
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    throw new Error("upsert_cc_obligation_invalid_response");
  }
  const row = data;
  if (typeof row.id !== "string" || typeof row.account_id !== "string"
    || typeof row.statement_date !== "string" || typeof row.period_start !== "string"
    || typeof row.period_end !== "string" || typeof row.statement_balance_minor !== "number"
    || typeof row.paid_minor !== "number" || typeof row.remaining_minor !== "number"
    || typeof row.status !== "string") {
    throw new Error("upsert_cc_obligation_invalid_response");
  }
  const isNew = row.is_new === true;

  // For existing obligations the upsert RPC does not return minimum_amount_due_minor
  // (it predates the column). Read it back via the owner-scoped SELECT so callers
  // always see the actual persisted value instead of a hard-coded null.
  let minimumAmountDueMinor: number | null = null;
  if (!isNew) {
    const full = await getCreditCardObligation(ctx, String(row.id));
    if (!full) throw new Error("upsert_cc_obligation_read_back_failed");
    minimumAmountDueMinor = full.minimumAmountDueMinor;
  }

  return {
    id: row.id,
    accountId: row.account_id,
    statementDate: row.statement_date,
    periodStart: row.period_start,
    periodEnd: row.period_end,
    statementBalanceMinor: row.statement_balance_minor,
    paidMinor: row.paid_minor,
    adjustmentsMinor: Math.max(0, row.statement_balance_minor - row.paid_minor - row.remaining_minor),
    remainingMinor: row.remaining_minor,
    status: row.status as ObligationStatus,
    dueDate: typeof row.due_date === "string" ? row.due_date : null,
    minimumAmountDueMinor,
    generatedAt: typeof row.created_at === "string" ? row.created_at : undefined,
    isNew,
  };
}

/**
 * Loads an obligation with its current paid state derived from payment links.
 */
export async function getCreditCardObligation(
  ctx: AuthContext,
  obligationId: string,
): Promise<CreditCardObligation | null> {
  const { data: row } = await ctx.supabase
    .from("credit_card_payment_obligations" as never)
    .select("id, account_id, statement_date, period_start, period_end, statement_balance_minor, paid_minor, status, due_date, minimum_amount_due_minor, created_at")
    .eq("id", obligationId)
    .eq("user_id", ctx.userId)
    .maybeSingle();

  if (!row) return null;
  const r = row as {
    id: string; account_id: string; statement_date: string;
    period_start: string; period_end: string;
    statement_balance_minor: number; paid_minor: number;
    status: string; due_date: string | null;
    minimum_amount_due_minor: number | null; created_at: string;
  };
  const adjustmentsMinor = await fetchAdjustmentsMinor(ctx, r.id);
  return {
    id: r.id,
    accountId: r.account_id,
    statementDate: r.statement_date,
    periodStart: r.period_start,
    periodEnd: r.period_end,
    statementBalanceMinor: r.statement_balance_minor,
    paidMinor: r.paid_minor,
    adjustmentsMinor,
    remainingMinor: remainingStatementPayableMinor({
      statementBalanceMinor: r.statement_balance_minor, appliedCreditsMinor: adjustmentsMinor, cashPaidMinor: r.paid_minor,
    }),
    status: r.status as ObligationStatus,
    dueDate: r.due_date,
    minimumAmountDueMinor: r.minimum_amount_due_minor ?? null,
    generatedAt: r.created_at,
  };
}

/**
 * Returns the current obligation for the active statement period of a CC account.
 * Returns null if no obligation has been created yet.
 */
export async function getActiveObligationForAccount(
  ctx: AuthContext,
  accountId: string,
  statementDate: string,
): Promise<CreditCardObligation | null> {
  const { data: row } = await ctx.supabase
    .from("credit_card_payment_obligations" as never)
    .select("id, account_id, statement_date, period_start, period_end, statement_balance_minor, paid_minor, status, due_date, minimum_amount_due_minor, created_at")
    .eq("user_id", ctx.userId)
    .eq("account_id", accountId)
    .eq("statement_date", statementDate)
    .maybeSingle();

  if (!row) return null;
  const r = row as {
    id: string; account_id: string; statement_date: string;
    period_start: string; period_end: string;
    statement_balance_minor: number; paid_minor: number;
    status: string; due_date: string | null;
    minimum_amount_due_minor: number | null; created_at: string;
  };
  const adjustmentsMinor = await fetchAdjustmentsMinor(ctx, r.id);
  return {
    id: r.id,
    accountId: r.account_id,
    statementDate: r.statement_date,
    periodStart: r.period_start,
    periodEnd: r.period_end,
    statementBalanceMinor: r.statement_balance_minor,
    paidMinor: r.paid_minor,
    adjustmentsMinor,
    remainingMinor: remainingStatementPayableMinor({
      statementBalanceMinor: r.statement_balance_minor, appliedCreditsMinor: adjustmentsMinor, cashPaidMinor: r.paid_minor,
    }),
    status: r.status as ObligationStatus,
    dueDate: r.due_date,
    minimumAmountDueMinor: r.minimum_amount_due_minor ?? null,
    generatedAt: r.created_at,
  };
}

/**
 * Attempts to match a specific transfer transaction to an obligation.
 *
 * Delegates entirely to the apply_payment_to_obligation PostgreSQL RPC which
 * holds a row lock for the full duration, eliminating the crash window and
 * the concurrent paid_minor race that existed in the previous read-modify-write
 * implementation.
 *
 * The preloadedObligation parameter is accepted for interface compatibility but
 * is not used: the RPC re-reads the locked row from the DB.
 */
export async function applyPaymentToObligation(
  ctx: AuthContext,
  obligationId: string,
  transactionId: string,
  _preloadedObligation?: CreditCardObligation,
): Promise<PaymentMatchResult> {
  const { data, error } = await ctx.supabase.rpc("apply_payment_to_obligation", {
    p_user_id:        ctx.userId,
    p_obligation_id:  obligationId,
    p_transaction_id: transactionId,
  });

  if (error) {
    return { outcome: "unmatched", reason: `RPC error: ${(error as { message?: string }).message ?? String(error)}` };
  }

  const result = data as {
    outcome: string;
    obligation_id?: string;
    link_id?: string;
    amount_applied_minor?: number;
    new_status?: string;
    remaining_minor?: number;
    reason?: string;
  };

  if (result.outcome === "matched") {
    return {
      outcome: "matched",
      obligationId: result.obligation_id ?? obligationId,
      linkId: result.link_id,
      amountAppliedMinor: result.amount_applied_minor,
      newStatus: result.new_status as ObligationStatus,
      remainingMinor: result.remaining_minor ?? 0,
    };
  }
  if (result.outcome === "already_paid") {
    return { outcome: "already_paid", obligationId, remainingMinor: result.remaining_minor ?? 0, reason: result.reason };
  }
  return { outcome: "unmatched", reason: result.reason ?? "Payment could not be applied." };
}

/**
 * Reverses all non-reversed payment link allocations for a given transfer
 * transaction. Called when a transfer transaction is deleted or reassigned
 * to a different account.
 *
 * Uses the reverse_payment_allocation PostgreSQL RPC which locks each
 * affected obligation row, marks the link reversed (audit trail preserved),
 * decrements paid_minor, and recalculates obligation status — all atomically.
 *
 * Returns the list of reversed link records. Returns an empty array when the
 * transaction has no active allocations (safe to call unconditionally).
 */
export async function reversePaymentAllocation(
  ctx: AuthContext,
  transactionId: string,
): Promise<Array<{ linkId: string; obligationId: string; amountReversedMinor: number; newObligationStatus: string }>> {
  const { data, error } = await ctx.supabase.rpc("reverse_payment_allocation_v2", {
    p_user_id:        ctx.userId,
    p_transaction_id: transactionId,
  });

  if (error) {
    // Fatal: throw so callers (delete/update) abort the mutation and preserve the allocation.
    throw new Error(`reversal_failed: ${(error as { message?: string }).message ?? String(error)}`);
  }

  const payload = data as { outcome: string; total_reversed?: number; obligations_affected?: number };
  // v2 returns a summary; return a compatible shape (empty array signals "already reversed")
  if (!payload || payload.outcome === "already_reversed" || payload.outcome === "no_active_links") {
    return [];
  }
  return [{ linkId: "", obligationId: "", amountReversedMinor: payload.total_reversed ?? 0, newObligationStatus: "unknown" }];
}

/**
 * Auto-matches transfer transactions to an obligation.
 *
 * Returns needs_review when multiple unapplied candidates exist.
 * Returns unmatched when none exist.
 * Returns matched when exactly one exists.
 */
export async function matchCreditCardPayment(
  ctx: AuthContext,
  obligationId: string,
  preloadedObligation?: CreditCardObligation,
): Promise<PaymentMatchResult> {
  // Use the pre-loaded obligation when available to avoid a redundant read.
  const obligation = preloadedObligation ?? await getCreditCardObligation(ctx, obligationId);
  if (!obligation) return { outcome: "unmatched", reason: "Obligation not found." };
  if (obligation.status === "paid") return { outcome: "already_paid", obligationId, remainingMinor: 0 };

  // Window: from period start to due date + 7 day grace
  const periodStart = obligation.periodStart;
  const graceDays = 7;
  const dueOrStmt = obligation.dueDate ?? obligation.statementDate;
  const graceEnd = new Date(dueOrStmt + "T00:00:00Z");
  graceEnd.setUTCDate(graceEnd.getUTCDate() + graceDays);
  const graceEndIso = graceEnd.toISOString().slice(0, 10);

  // Find transfer transactions to this credit card account in the window
  const { data: candidates } = await ctx.supabase
    .from("transactions")
    .select("id, amount_minor, occurred_at")
    .eq("user_id", ctx.userId)
    .eq("account_id", obligation.accountId)
    .eq("type", "transfer")
    .is("deleted_at", null)
    .gte("occurred_at", periodStart)
    .lte("occurred_at", graceEndIso);

  const allCandidates = (candidates ?? []) as { id: string; amount_minor: number; occurred_at: string }[];

  // Exclude transactions already applied to ANY obligation (not just this one)
  // to prevent double-allocation when the same payment was auto-matched to a
  // parallel obligation on the same account (e.g. overlapping billing periods
  // created by a billing config change).
  const { data: alreadyLinked } = allCandidates.length > 0
    ? await ctx.supabase
        .from("credit_card_payment_links" as never)
        .select("transaction_id")
        .in("transaction_id" as never, allCandidates.map((t) => t.id))
        .is("reversed_at" as never, null)
    : { data: [] };

  const linkedIds = new Set((alreadyLinked ?? []).map((r: { transaction_id: string }) => r.transaction_id));
  const unapplied = allCandidates.filter((t) => !linkedIds.has(t.id));

  if (unapplied.length === 0) {
    return { outcome: "unmatched", reason: "No unapplied transfer transactions found in the payment window." };
  }

  if (unapplied.length > 1) {
    return {
      outcome: "needs_review",
      obligationId,
      candidateTransactionIds: unapplied.map((t) => t.id),
      reason: `${unapplied.length} candidate transactions found. Manual selection required.`,
    };
  }

  // Exactly one candidate — pass the obligation we already hold to avoid a
  // redundant getCreditCardObligation read inside applyPaymentToObligation.
  const sole = unapplied[0];
  if (!sole) return { outcome: "unmatched", reason: "No candidates after filter." };
  return applyPaymentToObligation(ctx, obligationId, sole.id, obligation);
}

export interface CreditCardBillingStatus {
  snapshot: CreditCardBillSnapshot;
  /** The most recently closed cycle's bill amount -- computed from actual transactions in that exact historical period, never the account's live running balance. Stays named "statementBalanceMinor" to preserve the DB column + obligation-row contract; "statement" here is a historical name for "closed-cycle bill." */
  statementBalanceMinor: number;
  /** Running total of spending in the currently-open (not yet billed) cycle. */
  openCycleBalanceMinor: number;
  obligation: CreditCardObligation;
  paymentStatus: CreditCardPaymentStatus;
}

/**
 * THE canonical, single source of truth for "what does this credit card
 * owe right now." Computes the most recently closed cycle's frozen bill
 * directly from that period's actual transactions (never the account's
 * live credit_used_minor, which keeps growing as the next, still-open
 * cycle accumulates spending), upserts its obligation row, and derives
 * a deterministic payment status. MCP reads use a read-only, session-bound
 * snapshot and fail closed if the stored billing state needs reconciliation.
 *
 * Supports both billing models:
 * - Single-date: payment_due_day only (cycle closes = day bill is due)
 * - Two-date: statement_close_day + payment_due_day + due-date relationship
 * Returns null when the card has no payment_due_day configured.
 */
export async function getCreditCardBillingStatus(
  ctx: AuthContext,
  account: {
    id: string;
    statement_close_day: number | null;
    payment_due_day: number | null;
    due_date_relationship?: "same_month" | "following_month" | null;
  },
  todayIso: string,
): Promise<CreditCardBillingStatus | null> {
  const config = billingConfigFromAccount(account);
  if (!config) return null;

  // calculateCreditCardBillCycle handles both models: when config.statementCloseDay
  // is set (two-date), it routes through the two-date engine and adapts the result;
  // otherwise it uses the single-date model unchanged.
  const singleSnap = calculateCreditCardBillCycle(todayIso, config);
  const snapshot: CreditCardBillSnapshot = singleSnap;
  const closedCycleStart = singleSnap.mostRecentClosedCycle.cycleStart;
  const closedCycleEnd = singleSnap.mostRecentClosedCycle.cycleEnd;
  const closedDueDate = singleSnap.mostRecentClosedCycle.dueDate;
  const openCycleStart = singleSnap.openCycle.cycleStart;
  const openCycleEnd = singleSnap.openCycle.cycleEnd;

  const periodEndInclusive = subtractOneDay(closedCycleEnd);

  if ("mcpSessionId" in ctx) {
    const read = await readTrustedMcpBilling(ctx, {
      accountId: account.id, statementDate: closedCycleEnd,
      periodStart: closedCycleStart, periodEnd: periodEndInclusive, dueDate: closedDueDate,
      openStart: openCycleStart, openEnd: subtractOneDay(openCycleEnd),
    });
    const paymentStatus = deriveCreditCardPaymentStatus({
      todayIso, dueDate: closedDueDate, obligationStatus: read.obligation.status,
      statementBalanceMinor: read.obligation.statementBalanceMinor,
      remainingMinor: read.obligation.remainingMinor,
    });
    return {
      snapshot, statementBalanceMinor: read.obligation.statementBalanceMinor,
      openCycleBalanceMinor: read.openCycleBalanceMinor, obligation: read.obligation, paymentStatus,
    };
  }

  const openCycleBalanceMinor = await computeStatementBalanceForPeriod(
    ctx, account.id, openCycleStart, subtractOneDay(openCycleEnd),
  );
  // Until the user confirms a prepared draft, this is a non-persisted estimate.
  // Item-linked refunds are included only when their occurred_at falls inside
  // the cycle. Existing obligations remain immutable and authoritative below.
  const statementBalanceMinor = Math.max(0, await computeStatementBalanceForPeriod(
    ctx, account.id, closedCycleStart, periodEndInclusive,
  ));
  const { data: obligationData, error: obligationReadError } = await ctx.supabase
    .from("credit_card_payment_obligations" as never)
    .select("id")
    .eq("user_id", ctx.userId)
    .eq("account_id", account.id)
    .eq("statement_date", closedCycleEnd)
    .maybeSingle();
  if (obligationReadError) throw new Error(`credit_card_obligation_read_failed: ${obligationReadError.message}`);
  const obligationRow = obligationData as { id: string } | null;
  let obligation = obligationRow && typeof obligationRow === "object" && "id" in obligationRow
    ? await getCreditCardObligation(ctx, String(obligationRow.id))
    : null;
  if (!obligation) {
    obligation = {
      id: "",
      accountId: account.id,
      statementDate: closedCycleEnd,
      periodStart: closedCycleStart,
      periodEnd: periodEndInclusive,
      statementBalanceMinor,
      paidMinor: 0,
      adjustmentsMinor: 0,
      remainingMinor: statementBalanceMinor,
      status: statementBalanceMinor === 0 ? "paid" : "unpaid",
      dueDate: closedDueDate,
      minimumAmountDueMinor: null,
    };
  }

  // Auto-match: if the obligation is still unpaid or partial, attempt to
  // link an unambiguous transfer payment that falls inside the cycle window.
  // Idempotent -- matchCreditCardPayment skips already-linked transactions
  // and short-circuits when the obligation is already paid. When exactly one
  // unapplied transfer exists in the window, it is linked and paid_minor is
  // updated; when zero or multiple exist, the obligation row is left as-is.
  // Re-fetching after a successful match gives callers the live paid_minor,
  // remainingMinor, and status without a second round-trip on the common
  // already-paid path.
  // Pass the obligation we already hold to avoid a redundant DB read inside
  // matchCreditCardPayment (and transitively inside applyPaymentToObligation).
  if (obligation.id && obligation.status !== "paid") {
    const matchResult = await matchCreditCardPayment(ctx, obligation.id, obligation);
    if (matchResult.outcome === "matched") {
      const updated = await getCreditCardObligation(ctx, obligation.id);
      if (updated) obligation = updated;
    }
  }

  const paymentStatus = deriveCreditCardPaymentStatus({
    todayIso,
    dueDate: closedDueDate,
    obligationStatus: obligation.status,
    statementBalanceMinor: obligation.statementBalanceMinor,
    remainingMinor: obligation.remainingMinor,
  });

  return {
    snapshot,
    // The generated obligation is frozen and authoritative. A later ledger
    // read must never rewrite the historical bill amount shown to users.
    statementBalanceMinor: obligation.statementBalanceMinor,
    openCycleBalanceMinor,
    obligation,
    paymentStatus,
  };
}

/** Prepare closed cycles for user review. Preparation never creates obligations. */
export async function materializeCreditCardStatements(
  ctx: AuthContext,
  account: {
    id: string;
    created_at: string;
    statement_close_day: number | null;
    payment_due_day: number | null;
    due_date_relationship?: "same_month" | "following_month" | null;
  },
  todayIso: string,
): Promise<number> {
  const config = billingConfigFromAccount(account);
  if (!config) return 0;

  const latestClosed = calculateCreditCardBillCycle(todayIso, config).mostRecentClosedCycle;
  const accountCreatedDate = account.created_at.slice(0, 10);
  if (latestClosed.cycleEnd <= accountCreatedDate) return 0;

  const closeDay = config.statementCloseDay ?? config.billDueDay;
  const twoDate = config.statementCloseDay != null;

  const [createdYear, createdMonth] = accountCreatedDate.split("-").map(Number) as [number, number];
  const [lastYear, lastMonth] = latestClosed.cycleEnd.split("-").map(Number) as [number, number];
  const cycleConfig = {
    statementCloseDay: closeDay,
    paymentDueDay: twoDate ? config.billDueDay : null,
    dueDateRelationship: config.dueDateRelationship,
  };
  let prepared = 0;
  let year = createdYear;
  let month = createdMonth;

  while (year < lastYear || (year === lastYear && month <= lastMonth)) {
    const cycle = getCreditCardBillingCycleForMonth(year, month, cycleConfig);
    const statementDate = cycle.statementCloseDate;
    if (statementDate > accountCreatedDate && statementDate <= latestClosed.cycleEnd) {
      const previousMonth = month === 1
        ? { year: year - 1, month: 12 }
        : { year, month: month - 1 };
      const periodStart = getCreditCardBillingCycleForMonth(
        previousMonth.year,
        previousMonth.month,
        cycleConfig,
      ).statementCloseDate;
      const periodEnd = subtractOneDay(statementDate);
      const { data, error } = await ctx.supabase.rpc("prepare_credit_card_statement" as never, {
        p_user_id: ctx.userId,
        p_account_id: account.id,
        p_statement_date: statementDate,
        p_period_start: periodStart,
        p_period_end: periodEnd,
        p_due_date: cycle.paymentDueDate ?? statementDate,
        p_next_statement_date: getCreditCardBillingCycleForMonth(
          month === 12 ? year + 1 : year,
          month === 12 ? 1 : month + 1,
          cycleConfig,
        ).statementCloseDate,
        // Due dates are deadlines only, never independent transaction cutoffs.
        p_due_review_dates: [],
      } as never);
      if (error) throw new Error(`credit_card_statement_prepare_failed: ${error.message}`);
      const response = data as { status?: string; created?: boolean } | null;
      if (response?.status !== "confirmed" && response?.created) prepared += 1;
    }
    if (month === 12) {
      year += 1;
      month = 1;
    } else {
      month += 1;
    }
  }
  return prepared;
}

export interface CreditCardStatementDraftItem extends StatementTransaction {
  draftItemId: string;
  reviewRequired: boolean;
  isBilled: boolean;
  carriedForward: boolean;
}

export interface CreditCardStatementDraft {
  id: string;
  accountId: string;
  statementDate: string;
  periodStart: string;
  periodEnd: string;
  dueDate: string;
  status: "draft" | "review" | "confirmed";
  items: CreditCardStatementDraftItem[];
}

/** Lists the editable review membership and timestamps for this user's drafts. */
export async function listCreditCardStatementDrafts(
  ctx: AuthContext,
  accountId: string,
): Promise<CreditCardStatementDraft[]> {
  const { data, error } = await ctx.supabase
    .from("credit_card_statement_drafts" as never)
    .select("id, account_id, statement_date, period_start, period_end, due_date, status")
    .eq("user_id", ctx.userId)
    .eq("account_id", accountId)
    .neq("status", "confirmed")
    .order("statement_date", { ascending: false });
  if (error) throw new Error(`credit_card_statement_drafts_failed: ${error.message}`);
  const drafts = (data ?? []) as Array<{
    id: string; account_id: string; statement_date: string; period_start: string;
    period_end: string; due_date: string; status: "draft" | "review" | "confirmed";
  }>;
  return Promise.all(drafts.map(async (draft) => {
    const { data: rows, error: itemError } = await ctx.supabase
      .from("credit_card_statement_draft_items" as never)
      .select("id, transaction_id, merchant, item_name, amount_minor, occurred_at, category_id, review_required, is_billed, carried_forward")
      .eq("user_id", ctx.userId)
      .eq("draft_id", draft.id)
      .order("occurred_at", { ascending: true });
    if (itemError) throw new Error(`credit_card_statement_draft_items_failed: ${itemError.message}`);
    return {
      id: draft.id, accountId: draft.account_id, statementDate: draft.statement_date,
      periodStart: draft.period_start, periodEnd: draft.period_end, dueDate: draft.due_date,
      status: draft.status,
      items: ((rows ?? []) as Array<{
        id: string; transaction_id: string; merchant: string | null; item_name: string | null;
        amount_minor: number; occurred_at: string; category_id: string | null;
        review_required: boolean; is_billed: boolean; carried_forward: boolean;
      }>).map((row) => ({
        id: row.transaction_id, draftItemId: row.id, merchant: row.merchant,
        itemName: row.item_name, amountMinor: Math.abs(row.amount_minor),
        occurredAt: row.occurred_at, categoryId: row.category_id,
        reviewRequired: row.review_required, isBilled: row.is_billed,
        carriedForward: row.carried_forward,
      })),
    };
  }));
}

export async function saveCreditCardStatementReview(
  ctx: AuthContext,
  draftId: string,
  selections: Array<{ itemId: string; isBilled: boolean }>,
): Promise<void> {
  const { error } = await ctx.supabase.rpc("update_credit_card_statement_review" as never, {
    p_user_id: ctx.userId, p_draft_id: draftId, p_selections: selections,
  } as never);
  if (error) throw new Error(`credit_card_statement_review_failed: ${error.message}`);
}

export async function finalizeCreditCardStatement(
  ctx: AuthContext,
  draftId: string,
): Promise<{ obligationId: string; duplicate: boolean }> {
  const { data, error } = await ctx.supabase.rpc("finalize_credit_card_statement" as never, {
    p_user_id: ctx.userId, p_draft_id: draftId,
  } as never);
  if (error) throw new Error(`credit_card_statement_finalize_failed: ${error.message}`);
  const result = data as { obligation_id?: string; duplicate?: boolean } | null;
  if (!result?.obligation_id) throw new Error("credit_card_statement_finalize_missing_obligation");
  return { obligationId: result.obligation_id, duplicate: Boolean(result.duplicate) };
}

/**
 * Calls the allocate_cc_transfer RPC: automatic, oldest-first allocation of
 * a transfer transaction to unpaid/partial CC obligations. Overpayment goes
 * to cc_advance_pool. Idempotent via cc_transfer_state.
 */
export async function allocateCcTransfer(
  ctx: AuthContext,
  transactionId: string,
): Promise<{ outcome: string; totalToLinks?: number; totalToPool?: number; reason?: string }> {
  const { data, error } = await ctx.supabase.rpc("allocate_cc_transfer", {
    p_user_id:        ctx.userId,
    p_transaction_id: transactionId,
  });
  if (error) throw new Error(`allocate_cc_transfer_failed: ${(error as { message?: string }).message ?? String(error)}`);
  const p = data as { outcome: string; total_to_links?: number; total_to_pool?: number; reason?: string };
  return { outcome: p.outcome, totalToLinks: p.total_to_links, totalToPool: p.total_to_pool, reason: p.reason };
}

/**
 * Calls the pay_specific_obligation RPC: user-directed payment of one named
 * obligation. Overpayment goes to cc_advance_pool. Idempotent via
 * cc_transfer_state.
 */
export async function paySpecificObligation(
  ctx: AuthContext,
  transactionId: string,
  obligationId: string,
): Promise<{ outcome: string; amountApplied?: number; totalToPool?: number; reason?: string }> {
  const { data, error } = await ctx.supabase.rpc("pay_specific_obligation", {
    p_user_id:        ctx.userId,
    p_transaction_id: transactionId,
    p_obligation_id:  obligationId,
  });
  if (error) throw new Error(`pay_specific_obligation_failed: ${(error as { message?: string }).message ?? String(error)}`);
  const p = data as { outcome: string; amount_applied?: number; total_to_pool?: number; reason?: string };
  return { outcome: p.outcome, amountApplied: p.amount_applied, totalToPool: p.total_to_pool, reason: p.reason };
}

/**
 * Records a user-confirmed reconciliation adjustment for an obligation.
 * Replaces forceMarkCreditCardObligationPaid: uses a cc_reconciliation_adjustment
 * row instead of directly writing paid_minor, preserving audit trail.
 *
 * The adjustment amount equals (statement_balance_minor - paid_minor) so that
 * remaining_due becomes zero.
 */
export async function markObligationPaidExternally(
  ctx: AuthContext,
  obligationId: string,
  note?: string,
): Promise<{ ok: boolean; reason?: string }> {
  const { data, error } = await ctx.supabase.rpc("mark_obligation_paid_externally", {
    p_user_id:       ctx.userId,
    p_obligation_id: obligationId,
    p_note:          note ?? "Marked paid externally by user",
  });
  if (error) return { ok: false, reason: (error as { message?: string }).message ?? String(error) };
  const r = data as { ok: boolean; reason?: string };
  return { ok: r.ok, reason: r.reason };
}

/**
 * @deprecated Use markObligationPaidExternally instead.
 * Directly setting paid_minor without a link row breaks the allocation engine.
 */
export async function forceMarkCreditCardObligationPaid(
  ctx: AuthContext,
  obligationId: string,
): Promise<{ ok: boolean; reason?: string }> {
  return markObligationPaidExternally(ctx, obligationId);
}

/**
 * Records the issuer-reported minimum amount due for a statement obligation.
 *
 * Pass null to clear a previously stored value. This is the ONLY way to set
 * minimumAmountDueMinor — it is never auto-calculated from any formula.
 * The original issuer value is preserved regardless of payments or reversals.
 */
export async function setObligationMinimumAmountDue(
  ctx: AuthContext,
  obligationId: string,
  minimumAmountDueMinor: number | null,
): Promise<void> {
  const { error } = await ctx.supabase
    .from("credit_card_payment_obligations" as never)
    .update({ minimum_amount_due_minor: minimumAmountDueMinor } as never)
    .eq("id", obligationId)
    .eq("user_id", ctx.userId);
  if (error) throw new Error(`set_minimum_amount_due_failed: ${(error as { message: string }).message}`);
}

async function fetchAdjustmentsMinor(ctx: AuthContext, obligationId: string): Promise<number> {
  const [adjsResult, creditsResult] = await Promise.all([
    (ctx.supabase
      .from("cc_reconciliation_adjustments" as never)
      .select("amount_minor" as never)
      .eq("user_id" as never, ctx.userId as never)
      .eq("obligation_id" as never, obligationId as never)
      .eq("source_evidence" as never, "user_confirmed" as never)) as unknown as { data: { amount_minor: number }[] | null },
    (ctx.supabase
      .from("cc_statement_credit_applications" as never)
      .select("amount_applied_minor" as never)
      .eq("user_id" as never, ctx.userId as never)
      .eq("obligation_id" as never, obligationId as never)
      .is("reversed_at" as never, null)) as unknown as { data: { amount_applied_minor: number }[] | null },
  ]);

  const adjs = (adjsResult as unknown as { data: { amount_minor: number }[] | null }).data;
  const credits = (creditsResult as unknown as { data: { amount_applied_minor: number }[] | null }).data;

  const adjSum = (adjs ?? []).reduce((s, r) => s + r.amount_minor, 0);
  const creditSum = (credits ?? []).reduce((s, r) => s + r.amount_applied_minor, 0);
  return adjSum + creditSum;
}

export async function fetchAdjustmentsMinorBatch(ctx: AuthContext, oblIds: string[]): Promise<Map<string, number>> {
  const map = new Map<string, number>();
  if (oblIds.length === 0) return map;

  const [adjsResult, creditsResult] = await Promise.all([
    (ctx.supabase
      .from("cc_reconciliation_adjustments" as never)
      .select("obligation_id,amount_minor" as never)
      .eq("user_id" as never, ctx.userId as never)
      .eq("source_evidence" as never, "user_confirmed" as never)
      .in("obligation_id" as never, oblIds as never)) as unknown as { data: { obligation_id: string; amount_minor: number }[] | null },
    (ctx.supabase
      .from("cc_statement_credit_applications" as never)
      .select("obligation_id,amount_applied_minor" as never)
      .eq("user_id" as never, ctx.userId as never)
      .is("reversed_at" as never, null)
      .in("obligation_id" as never, oblIds as never)) as unknown as { data: { obligation_id: string; amount_applied_minor: number }[] | null },
  ]);

  const adjs = (adjsResult as unknown as { data: { obligation_id: string; amount_minor: number }[] | null }).data;
  const credits = (creditsResult as unknown as { data: { obligation_id: string; amount_applied_minor: number }[] | null }).data;

  for (const adj of adjs ?? []) {
    map.set(adj.obligation_id, (map.get(adj.obligation_id) ?? 0) + adj.amount_minor);
  }
  for (const credit of credits ?? []) {
    map.set(credit.obligation_id, (map.get(credit.obligation_id) ?? 0) + credit.amount_applied_minor);
  }
  return map;
}

function subtractOneDay(iso: string): string {
  const [y, m, d] = iso.split("-").map(Number) as [number, number, number];
  const dt = new Date(Date.UTC(y, m - 1, d));
  dt.setUTCDate(dt.getUTCDate() - 1);
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, "0")}-${String(dt.getUTCDate()).padStart(2, "0")}`;
}

/**
 * Returns all obligation rows for a credit card account, newest first.
 * Each row is a frozen statement with its payment state. Used for the
 * statement history panel in the account details sheet.
 */
export async function listCardStatements(
  ctx: AuthContext,
  accountId: string,
): Promise<CreditCardObligation[]> {
  const { data: rows } = await ctx.supabase
    .from("credit_card_payment_obligations" as never)
    .select("id, account_id, statement_date, period_start, period_end, statement_balance_minor, paid_minor, status, due_date, minimum_amount_due_minor, created_at")
    .eq("user_id", ctx.userId)
    .eq("account_id", accountId)
    .order("statement_date", { ascending: false });

  const typedRows = (rows ?? []) as Array<{
    id: string; account_id: string; statement_date: string;
    period_start: string; period_end: string;
    statement_balance_minor: number; paid_minor: number;
    status: string; due_date: string | null;
    minimum_amount_due_minor: number | null; created_at: string;
  }>;
  const adjByObl = await fetchAdjustmentsMinorBatch(ctx, typedRows.map(r => r.id));
  return typedRows.map((r) => {
    const adjustmentsMinor = adjByObl.get(r.id) ?? 0;
    return {
      id: r.id,
      accountId: r.account_id,
      statementDate: r.statement_date,
      periodStart: r.period_start,
      periodEnd: r.period_end,
      statementBalanceMinor: r.statement_balance_minor,
      paidMinor: r.paid_minor,
      adjustmentsMinor,
      remainingMinor: remainingStatementPayableMinor({
        statementBalanceMinor: r.statement_balance_minor, appliedCreditsMinor: adjustmentsMinor, cashPaidMinor: r.paid_minor,
      }),
      status: r.status as ObligationStatus,
      dueDate: r.due_date,
      minimumAmountDueMinor: r.minimum_amount_due_minor ?? null,
      generatedAt: r.created_at,
    };
  });
}

/**
 * Loads all obligation rows for multiple credit card accounts in a single
 * database query and groups them by account ID, each list sorted newest-first.
 *
 * Callers should pass account IDs already scoped to the current user (i.e.
 * from a prior listAccounts(ctx) call). The query additionally filters by
 * user_id so a stale or injected account ID cannot surface another user's
 * obligations.
 *
 * Returns an empty Map (without querying the database) when accountIds is empty.
 * Accounts that have no obligations are present in the Map with an empty array.
 */
export async function batchListCardStatements(
  ctx: AuthContext,
  accountIds: string[],
): Promise<Map<string, CreditCardObligation[]>> {
  const result = new Map<string, CreditCardObligation[]>(accountIds.map((id) => [id, []]));
  if (accountIds.length === 0) return result;

  const { data: rows } = await (ctx.supabase
    .from("credit_card_payment_obligations" as never)
    .select("id, account_id, statement_date, period_start, period_end, statement_balance_minor, paid_minor, status, due_date, minimum_amount_due_minor, created_at")
    .eq("user_id", ctx.userId)
    .in("account_id", accountIds)
    .order("statement_date", { ascending: false }) as unknown as Promise<{
      data: Array<{
        id: string; account_id: string; statement_date: string;
        period_start: string; period_end: string;
        statement_balance_minor: number; paid_minor: number;
        status: string; due_date: string | null;
        minimum_amount_due_minor: number | null; created_at: string;
      }> | null;
    }>);

  const typedRows = rows ?? [];
  const adjByObl = await fetchAdjustmentsMinorBatch(ctx, typedRows.map(r => r.id));
  for (const r of typedRows) {
    const arr = result.get(r.account_id);
    // Rows for account IDs not in the input (e.g. from another user slipping
    // through despite the user_id filter) are silently ignored.
    if (arr) {
      const adjustmentsMinor = adjByObl.get(r.id) ?? 0;
      arr.push({
        id: r.id,
        accountId: r.account_id,
        statementDate: r.statement_date,
        periodStart: r.period_start,
        periodEnd: r.period_end,
        statementBalanceMinor: r.statement_balance_minor,
        paidMinor: r.paid_minor,
        adjustmentsMinor,
        remainingMinor: remainingStatementPayableMinor({
          statementBalanceMinor: r.statement_balance_minor, appliedCreditsMinor: adjustmentsMinor, cashPaidMinor: r.paid_minor,
        }),
        status: r.status as ObligationStatus,
        dueDate: r.due_date,
        minimumAmountDueMinor: r.minimum_amount_due_minor ?? null,
        generatedAt: r.created_at,
      });
    }
  }

  return result;
}

export interface StatementTransaction {
  id: string;
  merchant: string | null;
  itemName: string | null;
  kind?: "purchase" | "statement_credit";
  amountMinor: number;
  occurredAt: string;
  categoryId: string | null;
}

/**
 * Returns the transactions that composed a statement via a live date-range query.
 */
export async function getStatementTransactions(
  ctx: AuthContext,
  obligationId: string,
): Promise<StatementTransaction[]> {
  const obligation = await getCreditCardObligation(ctx, obligationId);
  if (!obligation) return [];

  const { data: snapshot, error: snapshotReadError } = await ctx.supabase
    .from("credit_card_statement_snapshots" as never)
    .select("id")
    .eq("user_id", ctx.userId)
    .eq("obligation_id", obligation.id)
    .maybeSingle();
  if (snapshotReadError) throw new Error(`statement_snapshot_read_failed: ${snapshotReadError.message}`);
  if (!snapshot || typeof snapshot !== "object" || !("id" in snapshot)) return [];
  const snapshotId = (snapshot as { id: string }).id;

  const { data: snapshotLines, error: snapshotLinesError } = await ctx.supabase
    .from("credit_card_statement_line_items" as never)
    .select("id, merchant, item_name, amount_minor, occurred_at, category_id")
    .eq("user_id", ctx.userId)
    .eq("snapshot_id", snapshotId)
    .order("occurred_at", { ascending: false });
  if (snapshotLinesError) throw new Error(`statement_snapshot_lines_failed: ${snapshotLinesError.message}`);

  const purchaseLines = ((snapshotLines ?? []) as Array<{
    id: string; merchant: string | null; item_name: string | null;
    amount_minor: number; occurred_at: string; category_id: string | null;
  }>).map((r) => ({
    id: r.id,
    merchant: r.merchant,
    itemName: r.item_name,
    kind: "purchase" as const,
    amountMinor: Math.abs(r.amount_minor),
    occurredAt: r.occurred_at,
    categoryId: r.category_id,
  }));

  const { data: applications, error: applicationsError } = await ctx.supabase
    .from("cc_statement_credit_applications" as never)
    .select("id, credit_id, amount_applied_minor, created_at")
    .eq("user_id", ctx.userId)
    .eq("obligation_id", obligation.id)
    .is("reversed_at", null);
  if (applicationsError) throw new Error(`statement_credits_failed: ${applicationsError.message}`);
  const activeApplications = (applications ?? []) as Array<{
    id: string; credit_id: string; amount_applied_minor: number; created_at: string;
  }>;
  const creditIds = [...new Set(activeApplications.map((application) => application.credit_id))];
  if (creditIds.length === 0) return purchaseLines;

  const { data: credits, error: creditsError } = await ctx.supabase
    .from("cc_statement_credits" as never)
    .select("id, source, note, reversed_at")
    .eq("user_id", ctx.userId)
    .in("id", creditIds)
    .is("reversed_at", null);
  if (creditsError) throw new Error(`statement_credit_sources_failed: ${creditsError.message}`);
  const creditById = new Map(
    ((credits ?? []) as Array<{ id: string; source: string; note: string | null; reversed_at: string | null }>)
      .map((credit) => [credit.id, credit]),
  );
  const creditLines = activeApplications.flatMap((application) => {
    const credit = creditById.get(application.credit_id);
    if (!credit) return [];
    return [{
      id: `credit-${application.id}`,
      merchant: credit.note ?? (credit.source === "refund" ? "Refund credit" : "Statement credit"),
      itemName: null,
      kind: "statement_credit" as const,
      amountMinor: -application.amount_applied_minor,
      occurredAt: application.created_at.slice(0, 10),
      categoryId: null,
    }];
  });

  return [...purchaseLines, ...creditLines].sort((a, b) => b.occurredAt.localeCompare(a.occurredAt));
}

export interface UnbilledCardActivity {
  periodStart: string;
  periodEndExclusive: string;
  transactions: StatementTransaction[];
}

/** Lists expenses in the currently open cycle, separately from billed statement lines. */
export async function getUnbilledCardActivity(
  ctx: AuthContext,
  account: {
    id: string;
    statement_close_day: number | null;
    payment_due_day: number | null;
    due_date_relationship?: "same_month" | "following_month" | null;
  },
  todayIso: string,
): Promise<UnbilledCardActivity | null> {
  const config = billingConfigFromAccount(account);
  if (!config) return null;
  const openCycle = calculateCreditCardBillCycle(todayIso, config).openCycle;
  const { data, error } = await ctx.supabase
    .from("transactions")
    .select("id, merchant, item_name, amount_minor, occurred_at, category_id")
    .eq("user_id", ctx.userId)
    .eq("account_id", account.id)
    .eq("type", "expense")
    .is("refund_event_id", null)
    .is("deleted_at", null)
    .gte("occurred_at", `${openCycle.cycleStart}T00:00:00+05:30`)
    .lt("occurred_at", `${openCycle.cycleEnd}T00:00:00+05:30`)
    .order("occurred_at", { ascending: false });
  if (error) throw new Error(`unbilled_card_activity_failed: ${error.message}`);

  const rows = (data ?? []) as Array<{
    id: string; merchant: string | null; item_name: string | null;
    amount_minor: number; occurred_at: string; category_id: string | null;
  }>;
  return {
    periodStart: openCycle.cycleStart,
    periodEndExclusive: openCycle.cycleEnd,
    transactions: rows.map((row) => ({
      id: row.id,
      merchant: row.merchant,
      itemName: row.item_name,
      amountMinor: Math.abs(row.amount_minor),
      occurredAt: row.occurred_at.slice(0, 10),
      categoryId: row.category_id,
    })),
  };
}

// ── Data integrity ───────────────────────────────────────────────────────────

export interface PaymentLinkInconsistency {
  obligationId: string;
  kind:
    | "paid_minor_mismatch"    // obligation.paid_minor ≠ sum of active links
    | "link_to_deleted_txn"    // link points to a soft-deleted transaction
    | "link_to_missing_txn"    // link points to a transaction row that doesn't exist
    | "duplicate_active_link"; // same (obligation, transaction) has multiple active links
  details: string;
}

/**
 * Scans all obligations and their payment links for data inconsistencies.
 * Does NOT modify any rows — read-only diagnostic.
 *
 * Detects:
 * 1. paid_minor_mismatch: obligation.paid_minor ≠ sum of active (non-reversed) links.
 *    Note: forceMarkCreditCardObligationPaid sets paid_minor with no links — those show
 *    as mismatches here and require manual review.
 * 2. link_to_deleted_txn: active link references a soft-deleted transaction.
 * 3. link_to_missing_txn: active link references a transaction row that no longer exists.
 * 4. duplicate_active_link: same (obligation, transaction) has >1 active link.
 *    Should not occur with the partial unique index from migration 20261108000006, but
 *    detected here as defense-in-depth.
 */
export async function reconcilePaymentAllocations(
  ctx: AuthContext,
): Promise<PaymentLinkInconsistency[]> {
  const issues: PaymentLinkInconsistency[] = [];

  const { data: obligations } = await ctx.supabase
    .from("credit_card_payment_obligations" as never)
    .select("id, paid_minor, statement_balance_minor, status")
    .eq("user_id", ctx.userId);

  if (!obligations) return issues;

  for (const obl of obligations as Array<{ id: string; paid_minor: number; statement_balance_minor: number; status: string }>) {
    const { data: links } = await ctx.supabase
      .from("credit_card_payment_links" as never)
      .select("id, transaction_id, amount_applied_minor, reversed_at")
      .eq("obligation_id", obl.id)
      .eq("user_id", ctx.userId);

    const allLinks = (links ?? []) as Array<{
      id: string; transaction_id: string; amount_applied_minor: number; reversed_at: string | null;
    }>;
    const nonReversed = allLinks.filter((l) => !l.reversed_at);

    // Check 1: paid_minor must equal sum of active links exactly
    const sumFromLinks = nonReversed.reduce((s, l) => s + l.amount_applied_minor, 0);
    if (sumFromLinks !== obl.paid_minor) {
      issues.push({
        obligationId: obl.id,
        kind: "paid_minor_mismatch",
        details: `paid_minor=${obl.paid_minor} but sum of active links=${sumFromLinks}`,
      });
    }

    // Check 4: duplicate active links for the same (obligation, transaction) pair
    const seenTxnIds = new Set<string>();
    for (const link of nonReversed) {
      if (seenTxnIds.has(link.transaction_id)) {
        issues.push({
          obligationId: obl.id,
          kind: "duplicate_active_link",
          details: `Transaction ${link.transaction_id} has multiple active links for this obligation`,
        });
      }
      seenTxnIds.add(link.transaction_id);
    }

    // Checks 2 + 3: active links pointing to deleted or missing transactions
    for (const link of nonReversed) {
      const { data: txn } = await ctx.supabase
        .from("transactions")
        .select("id, deleted_at")
        .eq("id", link.transaction_id)
        .maybeSingle();

      const t = txn as { id: string; deleted_at: string | null } | null;
      if (!t) {
        issues.push({
          obligationId: obl.id,
          kind: "link_to_missing_txn",
          details: `Link ${link.id} references non-existent transaction ${link.transaction_id}`,
        });
      } else if (t.deleted_at) {
        issues.push({
          obligationId: obl.id,
          kind: "link_to_deleted_txn",
          details: `Link ${link.id} references deleted transaction ${link.transaction_id}`,
        });
      }
    }
  }

  return issues;
}

