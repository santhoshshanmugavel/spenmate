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
  remainingMinor: number;
  status: ObligationStatus;
  dueDate: string | null;
  finalizedAt: string | null;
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
      remainingMinor: statementBalanceMinor,
      status: "unpaid",
      dueDate,
      finalizedAt: null,
    };
  }

  // Row already exists (or INSERT failed for another reason): fetch it and update.
  const { data: existing } = await ctx.supabase
    .from("credit_card_payment_obligations" as never)
    .select("id, paid_minor, status, finalized_at, statement_balance_minor")
    .eq("user_id", ctx.userId)
    .eq("account_id", accountId)
    .eq("statement_date", statementDate)
    .maybeSingle();

  const existingRow = existing as {
    id: string; paid_minor: number; status: string;
    finalized_at: string | null; statement_balance_minor: number;
  } | null;

  if (!existingRow) {
    throw new Error(`Failed to create obligation: ${insertError?.message}`);
  }

  // Once finalized, the balance is frozen: never overwrite it.
  const isFinalized = existingRow.finalized_at != null;
  const canonicalBalance = isFinalized ? existingRow.statement_balance_minor : statementBalanceMinor;
  const paidMinor = existingRow.paid_minor ?? 0;
  const remaining = Math.max(0, canonicalBalance - paidMinor);
  const status: ObligationStatus =
    remaining === 0 ? "paid" : paidMinor > 0 ? "partial" : "unpaid";

  if (!isFinalized) {
    await ctx.supabase
      .from("credit_card_payment_obligations" as never)
      .update({
        statement_balance_minor: canonicalBalance,
        period_start: periodStart,
        period_end: periodEnd,
        due_date: dueDate,
        status,
        updated_at: new Date().toISOString(),
      } as never)
      .eq("id", existingRow.id);
  }

  return {
    id: existingRow.id,
    accountId,
    statementDate,
    periodStart,
    periodEnd,
    statementBalanceMinor: canonicalBalance,
    paidMinor,
    remainingMinor: remaining,
    status,
    dueDate,
    finalizedAt: existingRow.finalized_at ?? null,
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
    .select("id, account_id, statement_date, period_start, period_end, statement_balance_minor, paid_minor, status, due_date, finalized_at")
    .eq("id", obligationId)
    .eq("user_id", ctx.userId)
    .maybeSingle();

  if (!row) return null;
  const r = row as {
    id: string; account_id: string; statement_date: string;
    period_start: string; period_end: string;
    statement_balance_minor: number; paid_minor: number;
    status: string; due_date: string | null; finalized_at: string | null;
  };
  const remaining = Math.max(0, r.statement_balance_minor - r.paid_minor);
  return {
    id: r.id,
    accountId: r.account_id,
    statementDate: r.statement_date,
    periodStart: r.period_start,
    periodEnd: r.period_end,
    statementBalanceMinor: r.statement_balance_minor,
    paidMinor: r.paid_minor,
    remainingMinor: remaining,
    status: r.status as ObligationStatus,
    dueDate: r.due_date,
    finalizedAt: r.finalized_at,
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
    .select("id, account_id, statement_date, period_start, period_end, statement_balance_minor, paid_minor, status, due_date, finalized_at")
    .eq("user_id", ctx.userId)
    .eq("account_id", accountId)
    .eq("statement_date", statementDate)
    .maybeSingle();

  if (!row) return null;
  const r = row as {
    id: string; account_id: string; statement_date: string;
    period_start: string; period_end: string;
    statement_balance_minor: number; paid_minor: number;
    status: string; due_date: string | null; finalized_at: string | null;
  };
  return {
    id: r.id,
    accountId: r.account_id,
    statementDate: r.statement_date,
    periodStart: r.period_start,
    periodEnd: r.period_end,
    statementBalanceMinor: r.statement_balance_minor,
    paidMinor: r.paid_minor,
    remainingMinor: Math.max(0, r.statement_balance_minor - r.paid_minor),
    status: r.status as ObligationStatus,
    dueDate: r.due_date,
    finalizedAt: r.finalized_at,
  };
}

/**
 * Attempts to match a specific transfer transaction to an obligation.
 *
 * Matching rules:
 * - Transaction must be type=transfer, account_id=credit_card
 * - Must belong to the same user as the obligation
 * - Transaction must not already be applied to this obligation
 * - Amount applied must not exceed obligation remaining
 */
export async function applyPaymentToObligation(
  ctx: AuthContext,
  obligationId: string,
  transactionId: string,
  preloadedObligation?: CreditCardObligation,
): Promise<PaymentMatchResult> {
  // Load obligation — use the pre-loaded value when the caller already holds it
  // to avoid a redundant DB round-trip.
  const obligation = preloadedObligation ?? await getCreditCardObligation(ctx, obligationId);
  if (!obligation) {
    return { outcome: "unmatched", reason: "Obligation not found." };
  }

  if (obligation.status === "paid") {
    return { outcome: "already_paid", obligationId, remainingMinor: 0 };
  }

  // Load transaction and verify it belongs to the correct user + account
  const { data: txnRow } = await ctx.supabase
    .from("transactions")
    .select("id, user_id, account_id, type, amount_minor")
    .eq("id", transactionId)
    .eq("user_id", ctx.userId)
    .eq("account_id", obligation.accountId)
    .eq("type", "transfer")
    .is("deleted_at", null)
    .maybeSingle();

  if (!txnRow) {
    return { outcome: "unmatched", reason: "Transaction not found or does not match obligation account." };
  }

  const txn = txnRow as { id: string; user_id: string; account_id: string; type: string; amount_minor: number };

  // Check existing link for this obligation+transaction pair
  const { data: existingLink } = await ctx.supabase
    .from("credit_card_payment_links" as never)
    .select("id, amount_applied_minor")
    .eq("obligation_id", obligationId)
    .eq("transaction_id", transactionId)
    .maybeSingle();

  if (existingLink) {
    return { outcome: "already_paid", obligationId, reason: "Transaction already applied to this obligation." };
  }

  const amountToApply = Math.min(txn.amount_minor, obligation.remainingMinor);
  if (amountToApply <= 0) {
    return { outcome: "already_paid", obligationId, remainingMinor: 0 };
  }

  // Insert payment link
  const { data: linkRow, error: linkError } = await ctx.supabase
    .from("credit_card_payment_links" as never)
    .insert({
      user_id: ctx.userId,
      obligation_id: obligationId,
      transaction_id: transactionId,
      amount_applied_minor: amountToApply,
    } as never)
    .select("id")
    .single();

  if (linkError || !linkRow) {
    return { outcome: "unmatched", reason: `Failed to create payment link: ${linkError?.message}` };
  }

  // Update obligation paid_minor + status
  const newPaidMinor = obligation.paidMinor + amountToApply;
  const newRemaining = Math.max(0, obligation.statementBalanceMinor - newPaidMinor);
  const newStatus: ObligationStatus =
    newRemaining === 0 ? "paid" : "partial";

  await ctx.supabase
    .from("credit_card_payment_obligations" as never)
    .update({ paid_minor: newPaidMinor, status: newStatus, updated_at: new Date().toISOString() } as never)
    .eq("id", obligationId);

  return {
    outcome: "matched",
    obligationId,
    linkId: (linkRow as { id: string }).id,
    amountAppliedMinor: amountToApply,
    newStatus,
    remainingMinor: newRemaining,
  };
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

  // Exclude already-applied transactions for this obligation
  const { data: alreadyLinked } = await ctx.supabase
    .from("credit_card_payment_links" as never)
    .select("transaction_id")
    .eq("obligation_id", obligationId);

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
 * Single-date billing model (Slice B): the user configures ONE
 * `bill due day` -- stored in payment_due_day -- and the cycle, due
 * date, and status all derive from that. `statement_close_day` is
 * deprecated and ignored. Returns null when the card has no bill due
 * day configured.
 */
export async function getCreditCardBillingStatus(
  ctx: AuthContext,
  account: { id: string; statement_close_day: number | null; payment_due_day: number | null },
  todayIso: string,
): Promise<CreditCardBillingStatus | null> {
  const config = billingConfigFromAccount(account);
  if (!config) return null;

  const snapshot = calculateCreditCardBillCycle(todayIso, config);

  const cycleStart = snapshot.mostRecentClosedCycle.cycleStart;
  const cycleEndExclusive = snapshot.mostRecentClosedCycle.cycleEnd;
  const periodEndInclusive = subtractOneDay(cycleEndExclusive);

  const openCycleBalanceMinor = await computeStatementBalanceForPeriod(
    ctx, account.id, snapshot.openCycle.cycleStart, subtractOneDay(snapshot.openCycle.cycleEnd),
  );

  // statementBalanceMinor: 0 is a placeholder; finalizeStatement sets the
  // canonical value derived from the captured line items.
  let obligation = await upsertCreditCardObligation(ctx, {
    accountId: account.id,
    statementDate: cycleEndExclusive,
    periodStart: cycleStart,
    periodEnd: periodEndInclusive,
    statementBalanceMinor: 0,
    dueDate: snapshot.mostRecentClosedCycle.dueDate,
  });

  const finalized = await finalizeStatement(ctx, obligation.id, account.id, cycleStart, periodEndInclusive);
  if (!finalized.alreadyFinalized) {
    obligation = { ...obligation, statementBalanceMinor: finalized.balanceMinor, remainingMinor: Math.max(0, finalized.balanceMinor - obligation.paidMinor) };
  }
  const statementBalanceMinor = obligation.statementBalanceMinor;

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
    dueDate: snapshot.mostRecentClosedCycle.dueDate,
    obligationStatus: obligation.status,
    statementBalanceMinor: obligation.statementBalanceMinor,
  });

  return { snapshot, statementBalanceMinor, openCycleBalanceMinor, obligation, paymentStatus };
}

/**
 * Directly marks an obligation as fully paid without requiring a transfer
 * transaction. Use when the user has paid outside Spencare (bank transfer,
 * UPI, NEFT) and wants to clear the overdue status without double-recording
 * the transaction.
 *
 * Idempotent: returns ok=true silently when the obligation is already paid.
 */
export async function forceMarkCreditCardObligationPaid(
  ctx: AuthContext,
  obligationId: string,
): Promise<{ ok: boolean; reason?: string }> {
  const obligation = await getCreditCardObligation(ctx, obligationId);
  if (!obligation) return { ok: false, reason: "Obligation not found." };
  if (obligation.status === "paid") return { ok: true };

  const { error } = await ctx.supabase
    .from("credit_card_payment_obligations" as never)
    .update({
      paid_minor: obligation.statementBalanceMinor,
      status: "paid",
      updated_at: new Date().toISOString(),
    } as never)
    .eq("id", obligationId)
    .eq("user_id", ctx.userId);

  if (error) return { ok: false, reason: error.message };
  return { ok: true };
}

function subtractOneDay(iso: string): string {
  const [y, m, d] = iso.split("-").map(Number) as [number, number, number];
  const dt = new Date(Date.UTC(y, m - 1, d));
  dt.setUTCDate(dt.getUTCDate() - 1);
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, "0")}-${String(dt.getUTCDate()).padStart(2, "0")}`;
}

interface FinalizeResult { ok: boolean; alreadyFinalized: boolean; balanceMinor: number; }

/**
 * Atomically captures line items and freezes the statement balance via the
 * finalize_cc_statement PostgreSQL function. Idempotent: a second call
 * returns the already-frozen balance without any writes.
 *
 * Propagates errors: unlike the previous snapshotStatementLineItems, failures
 * here are not silently swallowed because the caller depends on the returned
 * balance.
 */
async function finalizeStatement(
  ctx: AuthContext,
  obligationId: string,
  accountId: string,
  periodStart: string,
  periodEnd: string,
): Promise<FinalizeResult> {
  type RpcFn = (name: string, params: Record<string, unknown>) => Promise<{
    data: { ok: boolean; already_finalized: boolean; balance_minor: number } | null;
    error: { message: string } | null;
  }>;
  const { data, error } = await (ctx.supabase.rpc as unknown as RpcFn)('finalize_cc_statement', {
    p_obligation_id: obligationId,
    p_user_id: ctx.userId,
    p_account_id: accountId,
    p_period_start: periodStart,
    p_period_end: periodEnd,
  });
  if (error || !data) throw new Error(`Statement finalization failed: ${error?.message ?? 'no data'}`);
  return { ok: data.ok, alreadyFinalized: data.already_finalized, balanceMinor: data.balance_minor };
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
    .select("id, account_id, statement_date, period_start, period_end, statement_balance_minor, paid_minor, status, due_date, finalized_at")
    .eq("user_id", ctx.userId)
    .eq("account_id", accountId)
    .order("statement_date", { ascending: false });

  return ((rows ?? []) as Array<{
    id: string; account_id: string; statement_date: string;
    period_start: string; period_end: string;
    statement_balance_minor: number; paid_minor: number;
    status: string; due_date: string | null; finalized_at: string | null;
  }>).map((r) => ({
    id: r.id,
    accountId: r.account_id,
    statementDate: r.statement_date,
    periodStart: r.period_start,
    periodEnd: r.period_end,
    statementBalanceMinor: r.statement_balance_minor,
    paidMinor: r.paid_minor,
    remainingMinor: Math.max(0, r.statement_balance_minor - r.paid_minor),
    status: r.status as ObligationStatus,
    dueDate: r.due_date,
    finalizedAt: r.finalized_at,
  }));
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
    .select("id, account_id, statement_date, period_start, period_end, statement_balance_minor, paid_minor, status, due_date, finalized_at")
    .eq("user_id", ctx.userId)
    .in("account_id", accountIds)
    .order("statement_date", { ascending: false }) as unknown as Promise<{
      data: Array<{
        id: string; account_id: string; statement_date: string;
        period_start: string; period_end: string;
        statement_balance_minor: number; paid_minor: number;
        status: string; due_date: string | null; finalized_at: string | null;
      }> | null;
    }>);

  for (const r of rows ?? []) {
    const arr = result.get(r.account_id);
    // Rows for account IDs not in the input (e.g. from another user slipping
    // through despite the user_id filter) are silently ignored.
    if (arr) {
      arr.push({
        id: r.id,
        accountId: r.account_id,
        statementDate: r.statement_date,
        periodStart: r.period_start,
        periodEnd: r.period_end,
        statementBalanceMinor: r.statement_balance_minor,
        paidMinor: r.paid_minor,
        remainingMinor: Math.max(0, r.statement_balance_minor - r.paid_minor),
        status: r.status as ObligationStatus,
        dueDate: r.due_date,
        finalizedAt: r.finalized_at,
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
 * Returns the transactions that composed a statement, reading from the frozen
 * snapshot in credit_card_statement_line_items when available. Falls back to
 * a live date-range query for obligations created before snapshotting was
 * introduced (backward compatibility).
 *
 * The snapshot path is historically stable: later edits or soft-deletions of
 * source transactions do not change the returned list or its total.
 */
export async function getStatementTransactions(
  ctx: AuthContext,
  obligationId: string,
): Promise<StatementTransaction[]> {
  // Try the frozen snapshot first.
  const { data: snapRows } = await ctx.supabase
    .from("credit_card_statement_line_items" as never)
    .select("transaction_id, amount_minor, merchant, item_name, occurred_at, category_id")
    .eq("user_id", ctx.userId)
    .eq("obligation_id", obligationId)
    .order("occurred_at", { ascending: false });

  if (snapRows && (snapRows as unknown[]).length > 0) {
    return (snapRows as Array<{
      transaction_id: string | null; amount_minor: number; merchant: string | null;
      item_name: string | null; occurred_at: string; category_id: string | null;
    }>).map((r) => ({
      id: r.transaction_id ?? obligationId, // line items with null txn_id (hard-deleted source)
      merchant: r.merchant,
      itemName: r.item_name,
      amountMinor: r.amount_minor, // already positive (snapshot stores abs value)
      occurredAt: r.occurred_at.slice(0, 10),
      categoryId: r.category_id,
    }));
  }

  // Fallback: live query for pre-snapshot obligations.
  const obligation = await getCreditCardObligation(ctx, obligationId);
  if (!obligation) return [];

  const { data: liveRows } = await ctx.supabase
    .from("transactions")
    .select("id, merchant, item_name, amount_minor, occurred_at, category_id")
    .eq("user_id", ctx.userId)
    .eq("account_id", obligation.accountId)
    .eq("type", "expense")
    .gte("occurred_at", obligation.periodStart + "T00:00:00Z")
    .lte("occurred_at", obligation.periodEnd + "T23:59:59Z")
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

/**
 * Idempotently generates (or refreshes) the obligation row for the most
 * recently closed statement of a credit card account. Safe to call
 * explicitly from a server action or trigger -- the underlying
 * upsertCreditCardObligation is already idempotent. Returns null when the
 * card has no bill due day configured.
 */
export async function generateStatementForAccount(
  ctx: AuthContext,
  account: { id: string; statement_close_day: number | null; payment_due_day: number | null },
  todayIso: string,
): Promise<CreditCardObligation | null> {
  const config = billingConfigFromAccount(account);
  if (!config) return null;
  const snapshot = calculateCreditCardBillCycle(todayIso, config);
  const cycleStart = snapshot.mostRecentClosedCycle.cycleStart;
  const periodEnd = subtractOneDay(snapshot.mostRecentClosedCycle.cycleEnd);
  let obligation = await upsertCreditCardObligation(ctx, {
    accountId: account.id,
    statementDate: snapshot.mostRecentClosedCycle.cycleEnd,
    periodStart: cycleStart,
    periodEnd,
    statementBalanceMinor: 0,
    dueDate: snapshot.mostRecentClosedCycle.dueDate,
  });
  const finalized = await finalizeStatement(ctx, obligation.id, account.id, cycleStart, periodEnd);
  if (!finalized.alreadyFinalized) {
    obligation = { ...obligation, statementBalanceMinor: finalized.balanceMinor, remainingMinor: Math.max(0, finalized.balanceMinor - obligation.paidMinor) };
  }
  return obligation;
}
