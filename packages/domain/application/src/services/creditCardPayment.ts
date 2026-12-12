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
  deriveCreditCardPaymentStatus,
  type CreditCardBillSnapshot,
  type CreditCardPaymentStatus,
} from "@spencare/domain-core";
import { computeStatementBalanceForPeriod } from "../queries/accounts.js";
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
    dueDate: string | null;
  },
): Promise<CreditCardObligation> {
  const { accountId, statementDate, periodStart, periodEnd, statementBalanceMinor, dueDate } = input;

  // Optimistic INSERT: avoids SELECT→INSERT TOCTOU race where two concurrent
  // renders both see no row, both INSERT, and the second throws 23505. On any
  // error (including 23505) we fall through to fetch-then-update.
  const { data: inserted, error: insertError } = await ctx.supabase
    .from("credit_card_payment_obligations" as never)
    .insert({
      user_id: ctx.userId,
      account_id: accountId,
      statement_date: statementDate,
      period_start: periodStart,
      period_end: periodEnd,
      statement_balance_minor: statementBalanceMinor,
      paid_minor: 0,
      status: "unpaid",
      due_date: dueDate,
    } as never)
    .select("id")
    .single();

  if (!insertError && inserted) {
    return {
      id: (inserted as { id: string }).id,
      accountId,
      statementDate,
      periodStart,
      periodEnd,
      statementBalanceMinor,
      paidMinor: 0,
      adjustmentsMinor: 0,
      remainingMinor: statementBalanceMinor,
      status: "unpaid",
      dueDate,
    };
  }

  // Row already exists (or INSERT failed for another reason): fetch it and update.
  const { data: existing } = await ctx.supabase
    .from("credit_card_payment_obligations" as never)
    .select("id, paid_minor, status, statement_balance_minor, original_statement_balance_minor, due_date")
    .eq("user_id", ctx.userId)
    .eq("account_id", accountId)
    .eq("statement_date", statementDate)
    .maybeSingle();

  const existingRow = existing as {
    id: string; paid_minor: number; status: string;
    statement_balance_minor: number;
    original_statement_balance_minor: number | null;
    due_date: string | null;
  } | null;

  if (!existingRow) {
    throw new Error(`Failed to create obligation: ${insertError?.message}`);
  }

  const paidMinor = existingRow.paid_minor ?? 0;
  // If frozen OR already fully paid, preserve existing statement_balance_minor.
  // Updating the balance on a fully-paid obligation would retroactively create
  // artificial debt when spending in the same billing period is recomputed after
  // a config change (e.g. switching to two-date billing model).
  const isFullyPaid = existingRow.status === "paid";
  // For frozen or paid obligations, preserve the stored balance.
  // Null-coalesce to paidMinor as a safety net when statement_balance_minor is
  // absent (can happen for legacy force_mark rows that pre-date the column).
  const frozenBalance = existingRow.original_statement_balance_minor != null || isFullyPaid
    ? (existingRow.statement_balance_minor ?? paidMinor)
    : statementBalanceMinor;
  const adjustmentsMinor = await fetchAdjustmentsMinor(ctx, existingRow.id);
  const remaining = Math.max(0, frozenBalance - paidMinor - adjustmentsMinor);
  const status: ObligationStatus =
    remaining === 0 ? "paid" : paidMinor > 0 ? "partial" : "unpaid";

  if (existingRow.original_statement_balance_minor == null && !isFullyPaid) {
    // Not yet frozen and not fully paid: safe to update mutable fields.
    await ctx.supabase
      .from("credit_card_payment_obligations" as never)
      .update({
        statement_balance_minor: statementBalanceMinor,
        period_start: periodStart,
        period_end: periodEnd,
        due_date: dueDate,
        status,
        updated_at: new Date().toISOString(),
      } as never)
      .eq("id", existingRow.id);
  }

  // When frozen, return the persisted due_date from DB — never the caller's
  // current config value, which may have changed since the statement was closed.
  const effectiveDueDate = existingRow.original_statement_balance_minor != null
    ? existingRow.due_date
    : dueDate;

  return {
    id: existingRow.id,
    accountId,
    statementDate,
    periodStart,
    periodEnd,
    statementBalanceMinor: frozenBalance,
    paidMinor,
    adjustmentsMinor,
    remainingMinor: remaining,
    status,
    dueDate: effectiveDueDate,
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
    .select("id, account_id, statement_date, period_start, period_end, statement_balance_minor, paid_minor, status, due_date")
    .eq("id", obligationId)
    .eq("user_id", ctx.userId)
    .maybeSingle();

  if (!row) return null;
  const r = row as {
    id: string; account_id: string; statement_date: string;
    period_start: string; period_end: string;
    statement_balance_minor: number; paid_minor: number;
    status: string; due_date: string | null;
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
    remainingMinor: Math.max(0, r.statement_balance_minor - r.paid_minor - adjustmentsMinor),
    status: r.status as ObligationStatus,
    dueDate: r.due_date,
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
    .select("id, account_id, statement_date, period_start, period_end, statement_balance_minor, paid_minor, status, due_date")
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
    remainingMinor: Math.max(0, r.statement_balance_minor - r.paid_minor - adjustmentsMinor),
    status: r.status as ObligationStatus,
    dueDate: r.due_date,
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
  const { data, error } = await (ctx.supabase as unknown as {
    rpc: (fn: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>;
  }).rpc("apply_payment_to_obligation", {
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
  const { data, error } = await (ctx.supabase as unknown as {
    rpc: (fn: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>;
  }).rpc("reverse_payment_allocation_v2", {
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
 * a deterministic payment status.
 *
 * Supports both billing models:
 * - Single-date: payment_due_day only (cycle closes = day bill is due)
 * - Two-date: statement_close_day + payment_due_day (cycle closes on close day, bill due on due day)
 * Returns null when the card has no payment_due_day configured.
 */
export async function getCreditCardBillingStatus(
  ctx: AuthContext,
  account: { id: string; statement_close_day: number | null; payment_due_day: number | null },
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

  const openCycleBalanceMinor = await computeStatementBalanceForPeriod(
    ctx, account.id, openCycleStart, subtractOneDay(openCycleEnd),
  );

  const statementBalanceMinor = Math.max(0, await computeStatementBalanceForPeriod(
    ctx, account.id, closedCycleStart, periodEndInclusive,
  ));

  let obligation = await upsertCreditCardObligation(ctx, {
    accountId: account.id,
    statementDate: closedCycleEnd,
    periodStart: closedCycleStart,
    periodEnd: periodEndInclusive,
    statementBalanceMinor,
    dueDate: closedDueDate,
  });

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
  if (obligation.status !== "paid") {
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
  });

  return { snapshot, statementBalanceMinor, openCycleBalanceMinor, obligation, paymentStatus };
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
  const { data, error } = await (ctx.supabase as unknown as {
    rpc: (fn: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>;
  }).rpc("allocate_cc_transfer", {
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
  const { data, error } = await (ctx.supabase as unknown as {
    rpc: (fn: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>;
  }).rpc("pay_specific_obligation", {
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
  const { data, error } = await (ctx.supabase as unknown as {
    rpc: (fn: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>;
  }).rpc("mark_obligation_paid_externally", {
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

async function fetchAdjustmentsMinor(ctx: AuthContext, obligationId: string): Promise<number> {
  const { data: adjs } = await (ctx.supabase
    .from("cc_reconciliation_adjustments" as never)
    .select("amount_minor" as never)
    .eq("user_id" as never, ctx.userId as never)
    .eq("obligation_id" as never, obligationId as never)
    .eq("source_evidence" as never, "user_confirmed" as never)) as unknown as {
    data: { amount_minor: number }[] | null;
  };
  return (adjs ?? []).reduce((s, r) => s + r.amount_minor, 0);
}

async function fetchAdjustmentsMinorBatch(ctx: AuthContext, oblIds: string[]): Promise<Map<string, number>> {
  const map = new Map<string, number>();
  if (oblIds.length === 0) return map;
  const { data: adjs } = await (ctx.supabase
    .from("cc_reconciliation_adjustments" as never)
    .select("obligation_id,amount_minor" as never)
    .eq("user_id" as never, ctx.userId as never)
    .eq("source_evidence" as never, "user_confirmed" as never)
    .in("obligation_id" as never, oblIds as never)) as unknown as {
    data: { obligation_id: string; amount_minor: number }[] | null;
  };
  for (const adj of adjs ?? []) {
    map.set(adj.obligation_id, (map.get(adj.obligation_id) ?? 0) + adj.amount_minor);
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
    .select("id, account_id, statement_date, period_start, period_end, statement_balance_minor, paid_minor, status, due_date")
    .eq("user_id", ctx.userId)
    .eq("account_id", accountId)
    .order("statement_date", { ascending: false });

  const typedRows = (rows ?? []) as Array<{
    id: string; account_id: string; statement_date: string;
    period_start: string; period_end: string;
    statement_balance_minor: number; paid_minor: number;
    status: string; due_date: string | null;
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
      remainingMinor: Math.max(0, r.statement_balance_minor - r.paid_minor - adjustmentsMinor),
      status: r.status as ObligationStatus,
      dueDate: r.due_date,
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
    .select("id, account_id, statement_date, period_start, period_end, statement_balance_minor, paid_minor, status, due_date")
    .eq("user_id", ctx.userId)
    .in("account_id", accountIds)
    .order("statement_date", { ascending: false }) as unknown as Promise<{
      data: Array<{
        id: string; account_id: string; statement_date: string;
        period_start: string; period_end: string;
        statement_balance_minor: number; paid_minor: number;
        status: string; due_date: string | null;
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
        remainingMinor: Math.max(0, r.statement_balance_minor - r.paid_minor - adjustmentsMinor),
        status: r.status as ObligationStatus,
        dueDate: r.due_date,
      });
    }
  }

  return result;
}

export interface StatementTransaction {
  id: string;
  merchant: string | null;
  itemName: string | null;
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

  const { data: liveRows } = await ctx.supabase
    .from("transactions")
    .select("id, merchant, item_name, amount_minor, occurred_at, category_id")
    .eq("user_id", ctx.userId)
    .eq("account_id", obligation.accountId)
    .eq("type", "expense")
    .gte("occurred_at", obligation.periodStart + "T00:00:00+05:30")
    .lte("occurred_at", obligation.periodEnd + "T23:59:59+05:30")
    .is("deleted_at", null)
    .order("occurred_at", { ascending: false });

  return ((liveRows ?? []) as Array<{
    id: string; merchant: string | null; item_name: string | null;
    amount_minor: number; occurred_at: string; category_id: string | null;
  }>).map((r) => ({
    id: r.id,
    merchant: r.merchant,
    itemName: r.item_name,
    amountMinor: Math.abs(r.amount_minor),
    occurredAt: r.occurred_at.slice(0, 10),
    categoryId: r.category_id,
  }));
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

