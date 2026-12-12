import { addMonthsToPeriodStart, lastDayOfMonth, type RecurrenceInterval } from "@spencare/domain-core";
import type { TypedSupabaseClient } from "./supabaseClients.js";
import { istDateExclusiveUpperBound } from "./istDateRange.js";

/**
 * Budgets use plain RLS-scoped CRUD throughout -- no SECURITY DEFINER RPC.
 * Per the locked Phase 9 decision: a budget mutation is single-table, has
 * no cross-table balance to keep atomic, and RLS already fully enforces
 * ownership (identical policies to accounts/transactions). `spent` is
 * never stored -- `getCategorySpending` below reads directly from
 * `transactions` (database-architecture.md §6: "computed on demand... no
 * materialized column"), the same table Phase 8 already owns; this repo
 * doesn't duplicate or cache what it reads.
 */

export interface BudgetRow {
  id: string;
  user_id: string;
  category_id: string;
  period_start: string;
  period_end: string;
  amount_minor: number;
  /** Phase 26: true when this row belongs to an ongoing "apply to upcoming months" plan rather than a deliberate one-off/override for this month. See `applyBudgetToUpcomingMonths` below and migration 20260907000002_budget_recurrence.sql. */
  is_recurring: boolean;
  created_at: string;
  updated_at: string;
}

const BUDGET_COLUMNS =
  "id, user_id, category_id, period_start, period_end, amount_minor, is_recurring, created_at, updated_at";

/**
 * How many months forward "apply to upcoming months" actually writes real
 * rows for -- a disclosed, honest bound (not an unlimited promise), chosen
 * to comfortably cover the common "set it and forget it" case. A month
 * beyond this window simply has no budget row yet, same as any month
 * before this feature existed.
 */
export const RECURRING_BUDGET_FORWARD_MONTHS = 24;

export interface CreateBudgetPatch {
  categoryId: string;
  amountMinor: number;
  periodStart: string;
  periodEnd: string;
  isRecurring?: boolean;
}

export async function createBudget(
  client: TypedSupabaseClient,
  userId: string,
  patch: CreateBudgetPatch,
): Promise<BudgetRow> {
  const { data, error } = await client
    .from("budgets")
    .insert({
      user_id: userId,
      category_id: patch.categoryId,
      period_start: patch.periodStart,
      period_end: patch.periodEnd,
      amount_minor: patch.amountMinor,
      is_recurring: patch.isRecurring ?? false,
    })
    .select(BUDGET_COLUMNS)
    .single();
  if (error) throw error;
  return data as BudgetRow;
}

export async function updateBudget(
  client: TypedSupabaseClient,
  userId: string,
  budgetId: string,
  patch: { amountMinor: number; isRecurring?: boolean },
): Promise<BudgetRow> {
  const { data, error } = await client
    .from("budgets")
    .update({
      amount_minor: patch.amountMinor,
      ...(patch.isRecurring !== undefined ? { is_recurring: patch.isRecurring } : {}),
    })
    .eq("id", budgetId)
    .eq("user_id", userId)
    .is("deleted_at", null)
    .select(BUDGET_COLUMNS)
    .single();
  if (error) throw error;
  return data as BudgetRow;
}

export interface ApplyToUpcomingResult {
  /** Period starts ("YYYY-MM-01") that were created or updated to the new amount. */
  updatedPeriods: string[];
  /** Period starts that already had a DELIBERATE month-specific override (`is_recurring = false`) and were left completely untouched. */
  skippedPeriods: string[];
}

/**
 * "Apply to upcoming months" -- writes real `budgets` rows for
 * `fromPeriodStart` and the next `RECURRING_BUDGET_FORWARD_MONTHS`
 * months, for ONE category. This is the entire recurring-budget
 * mechanism (see the migration's own architecture-decision comment): no
 * template table, no read-time resolution, just bounded, explicit writes
 * against the same `budgets` table every other query already reads.
 *
 * A month is:
 *   - INSERTED (marked `is_recurring = true`) if no row exists yet.
 *   - UPDATED to the new amount (staying `is_recurring = true`) if its
 *     existing row is ALSO part of the recurring plan.
 *   - LEFT COMPLETELY UNTOUCHED if its existing row is a deliberate
 *     month-specific override (`is_recurring = false`) -- re-applying the
 *     recurring default must never silently erase an intentional
 *     December-is-different exception.
 *
 * The ONE exception is `fromPeriodStart` itself: checking "apply to
 * upcoming months" on a specific month is an explicit instruction that
 * THIS month is now part of the plan too, even if its row previously held
 * a deliberate override -- so the starting month is always written
 * (`is_recurring` forced to true), and only months AFTER it respect the
 * skip-if-override rule.
 *
 * One SELECT (batched across every candidate month) plus at most one bulk
 * INSERT and a handful of per-row UPDATEs -- never one round trip per
 * month for the common all-new-months case.
 */
export async function applyBudgetToUpcomingMonths(
  client: TypedSupabaseClient,
  userId: string,
  input: { categoryId: string; fromPeriodStart: string; amountMinor: number; monthsAhead?: number },
): Promise<ApplyToUpcomingResult> {
  const monthsAhead = input.monthsAhead ?? RECURRING_BUDGET_FORWARD_MONTHS;
  const periods: string[] = [];
  for (let i = 0; i <= monthsAhead; i++) {
    periods.push(addMonthsToPeriodStart(input.fromPeriodStart, i));
  }

  const { data: existingRows, error: selectError } = await client
    .from("budgets")
    .select("id, period_start, is_recurring")
    .eq("user_id", userId)
    .eq("category_id", input.categoryId)
    .in("period_start", periods)
    .is("deleted_at", null);
  if (selectError) throw selectError;

  const existingByPeriod = new Map(
    (existingRows ?? []).map((r) => [r.period_start as string, { id: r.id as string, is_recurring: r.is_recurring as boolean }]),
  );

  const updatedPeriods: string[] = [];
  const skippedPeriods: string[] = [];
  const toInsert: { period_start: string; period_end: string }[] = [];

  for (const period of periods) {
    const isStartingMonth = period === input.fromPeriodStart;
    const existing = existingByPeriod.get(period);
    if (!existing) {
      toInsert.push({ period_start: period, period_end: lastDayOfMonth(period) });
      updatedPeriods.push(period);
    } else if (existing.is_recurring || isStartingMonth) {
      const { error: updateError } = await client
        .from("budgets")
        .update({ amount_minor: input.amountMinor, is_recurring: true })
        .eq("id", existing.id)
        .eq("user_id", userId)
        .is("deleted_at", null);
      if (updateError) throw updateError;
      updatedPeriods.push(period);
    } else {
      skippedPeriods.push(period);
    }
  }

  if (toInsert.length > 0) {
    const { error: insertError } = await client.from("budgets").insert(
      toInsert.map((p) => ({
        user_id: userId,
        category_id: input.categoryId,
        period_start: p.period_start,
        period_end: p.period_end,
        amount_minor: input.amountMinor,
        is_recurring: true,
      })),
    );
    if (insertError) throw insertError;
  }

  return { updatedPeriods, skippedPeriods };
}

/** Looks up the single row for one category+month -- used after `applyBudgetToUpcomingMonths` to return the (already-written) row for the month the caller is actually acting on, since that bulk operation itself returns only period-start strings, not full rows. */
export async function getBudgetByCategoryAndPeriod(
  client: TypedSupabaseClient,
  userId: string,
  categoryId: string,
  periodStart: string,
): Promise<BudgetRow | null> {
  const { data, error } = await client
    .from("budgets")
    .select(BUDGET_COLUMNS)
    .eq("user_id", userId)
    .eq("category_id", categoryId)
    .eq("period_start", periodStart)
    .is("deleted_at", null)
    .maybeSingle();
  if (error) throw error;
  return data as BudgetRow | null;
}

/** Soft delete (`deleted_at`) -- frees the (user_id, category_id, period_start) slot for a future budget, per the partial unique index's own design intent. Never a hard DELETE. */
export async function deleteBudget(client: TypedSupabaseClient, userId: string, budgetId: string): Promise<void> {
  const { error } = await client
    .from("budgets")
    .update({ deleted_at: new Date().toISOString() })
    .eq("id", budgetId)
    .eq("user_id", userId)
    .is("deleted_at", null);
  if (error) throw error;
}

/**
 * Soft-deletes the given budget AND all future months for the same
 * category (period_start >= the given row's period_start). Historical
 * months (earlier period_start) are never touched.
 */
export async function deleteBudgetAndUpcoming(
  client: TypedSupabaseClient,
  userId: string,
  budgetId: string,
): Promise<void> {
  const { data: row, error: selectError } = await client
    .from("budgets")
    .select("category_id, period_start")
    .eq("id", budgetId)
    .eq("user_id", userId)
    .is("deleted_at", null)
    .single();
  if (selectError) throw selectError;
  const { error } = await client
    .from("budgets")
    .update({ deleted_at: new Date().toISOString() })
    .eq("user_id", userId)
    .eq("category_id", row.category_id)
    .gte("period_start", row.period_start)
    .is("deleted_at", null);
  if (error) throw error;
}

export async function listBudgets(
  client: TypedSupabaseClient,
  userId: string,
  options: { periodStart?: string } = {},
): Promise<BudgetRow[]> {
  let query = client.from("budgets").select(BUDGET_COLUMNS).eq("user_id", userId).is("deleted_at", null);
  if (options.periodStart) query = query.eq("period_start", options.periodStart);
  const { data, error } = await query.order("created_at", { ascending: true });
  if (error) throw error;
  return (data ?? []) as BudgetRow[];
}

export async function getBudget(client: TypedSupabaseClient, userId: string, budgetId: string): Promise<BudgetRow | null> {
  const { data, error } = await client
    .from("budgets")
    .select(BUDGET_COLUMNS)
    .eq("id", budgetId)
    .eq("user_id", userId)
    .is("deleted_at", null)
    .maybeSingle();
  if (error) throw error;
  return data as BudgetRow | null;
}

/**
 * spent = SUM(expense transactions for category, within [periodStart,
 * periodEnd]) -- invariant #4/#5 (transfers, goal movements) are already
 * structurally excluded, since neither type can carry a category_id at
 * all (transactions_category_required_for_income_expense /
 * transactions_goal_required_for_goal_movement check constraints). Income
 * is excluded here by the explicit `type=expense` filter. Reads the
 * caller's own RLS-scoped `transactions` rows -- no cross-user leak
 * possible even if this function were called with the wrong category ids.
 */
export async function getCategorySpending(
  client: TypedSupabaseClient,
  userId: string,
  options: { categoryIds: string[]; periodStart: string; periodEnd: string },
): Promise<Record<string, number>> {
  const totals: Record<string, number> = {};
  const [rows, refundEvents] = await Promise.all([
    listCategoryExpenseTransactions(client, userId, options),
    listCategoryRefundTransactions(client, userId, options),
  ]);
  for (const row of rows) {
    totals[row.category_id] = (totals[row.category_id] ?? 0) + row.amount_minor;
  }
  for (const refund of refundEvents) {
    totals[refund.category_id] = (totals[refund.category_id] ?? 0) - refund.amount_minor;
  }
  return totals;
}

/**
 * Row-level counterpart to `getCategorySpending`. Returns the raw
 * expense transactions in a period/category instead of pre-summing
 * them, so the application layer can apply the commitment-aware
 * calculation (`calculateCommitmentAwareSpend`) that replaces a
 * matched quarterly transaction with its monthly share allocation
 * rather than counting the full lump as this month's spend.
 *
 * Kept alongside `getCategorySpending` rather than replacing it:
 * other callers that genuinely want "pure actual spending" (dashboard
 * cash-flow aggregates, category donut charts) must stay unchanged.
 */
export interface CategoryExpenseTransactionRow {
  /** Parent transaction id for purchases; refund transaction id for a refund. */
  id: string;
  category_id: string;
  /** Negative for a linked refund so budget actuals are net of returns. */
  amount_minor: number;
}

export async function listCategoryExpenseTransactions(
  client: TypedSupabaseClient,
  userId: string,
  options: { categoryIds: string[]; periodStart: string; periodEnd: string },
): Promise<CategoryExpenseTransactionRow[]> {
  if (options.categoryIds.length === 0) return [];
  const from = /^\d{4}-\d{2}-\d{2}$/.test(options.periodStart)
    ? options.periodStart + "T00:00:00+05:30" : options.periodStart;
  const to = /^\d{4}-\d{2}-\d{2}$/.test(options.periodEnd)
    ? options.periodEnd + "T23:59:59.999+05:30" : options.periodEnd;
  const [legacyResult, itemResult, itemRefundResult] = await Promise.all([
    client
    .from("transactions")
    .select("id, category_id, amount_minor")
    .eq("user_id", userId)
    .eq("type", "expense")
    .eq("is_itemized", false)
    .in("category_id", options.categoryIds)
    .gte("occurred_at", from)
    .lt("occurred_at", istDateExclusiveUpperBound(options.periodEnd))
    .is("transfer_pair_id", null)
    .is("deleted_at", null),
    client
      .from("transaction_items")
      .select("transaction_id, category_id, amount_minor, transactions!transaction_items_parent_owner_fk!inner(id, user_id, type, occurred_at, transfer_pair_id, deleted_at)")
      .eq("user_id", userId)
      .in("category_id", options.categoryIds)
      .eq("transactions.user_id", userId)
      .eq("transactions.type", "expense")
      .gte("transactions.occurred_at", from)
      .lt("transactions.occurred_at", istDateExclusiveUpperBound(options.periodEnd))
      .is("transactions.transfer_pair_id", null)
      .is("transactions.deleted_at", null)
      .is("deleted_at", null),
    client
      .from("transactions")
      .select("id, category_id, amount_minor")
      .eq("user_id", userId)
      .eq("type", "income")
      .not("refund_of_item_id", "is", null)
      .in("category_id", options.categoryIds)
      .gte("occurred_at", from)
      .lt("occurred_at", istDateExclusiveUpperBound(options.periodEnd))
      .is("transfer_pair_id", null)
      .is("deleted_at", null),
  ]);
  if (legacyResult.error) throw legacyResult.error;
  if (itemResult.error) throw itemResult.error;
  if (itemRefundResult.error) throw itemRefundResult.error;
  const legacy = (legacyResult.data ?? []) as CategoryExpenseTransactionRow[];
  const items = ((itemResult.data ?? []) as Array<{
    transaction_id: string;
    category_id: string;
    amount_minor: number;
  }>).map((item) => ({
    id: item.transaction_id,
    category_id: item.category_id,
    amount_minor: item.amount_minor,
  }));
  const refunds = ((itemRefundResult.data ?? []) as Array<{
    id: string;
    category_id: string | null;
    amount_minor: number;
  }>).flatMap((refund) => refund.category_id ? [{
    id: refund.id,
    category_id: refund.category_id,
    amount_minor: -refund.amount_minor,
  }] : []);
  return [...legacy, ...items, ...refunds];
}

/**
 * Refund-event ledger rows for budget reporting. The caller subtracts these
 * from item/legacy spending; item-linked refunds are already included as
 * negative rows by `listCategoryExpenseTransactions`.
 */
export async function listCategoryRefundTransactions(
  client: TypedSupabaseClient,
  userId: string,
  options: { categoryIds: string[]; periodStart: string; periodEnd: string },
): Promise<CategoryExpenseTransactionRow[]> {
  if (options.categoryIds.length === 0) return [];
  const from = /^\d{4}-\d{2}-\d{2}$/.test(options.periodStart)
    ? options.periodStart + "T00:00:00+05:30" : options.periodStart;
  const to = /^\d{4}-\d{2}-\d{2}$/.test(options.periodEnd)
    ? istDateExclusiveUpperBound(options.periodEnd) : options.periodEnd;
  const { data, error } = await client
    .from("transactions")
    .select("id, category_id, amount_minor")
    .eq("user_id", userId)
    .eq("type", "income")
    .not("refund_event_id", "is", null)
    .in("category_id", options.categoryIds)
    .is("transfer_pair_id", null)
    .gte("occurred_at", from)
    .lt("occurred_at", to)
    .is("deleted_at", null);
  if (error) throw error;
  return (data ?? []) as CategoryExpenseTransactionRow[];
}

export interface CashFlowCategoryTransactionRow {
  category_id: string | null;
  amount_minor: number;
}

/** Category-donut projection: legacy parent categories, child allocations and both refund models. */
export async function listCashFlowCategoryTransactions(
  client: TypedSupabaseClient,
  userId: string,
  options: { periodStart: string; periodEnd: string; accountId?: string; mode: "expense" | "income" },
): Promise<CashFlowCategoryTransactionRow[]> {
  const type = options.mode === "expense" ? "expense" : "income";
  const from = /^\d{4}-\d{2}-\d{2}$/.test(options.periodStart)
    ? options.periodStart + "T00:00:00+05:30" : options.periodStart;
  const to = /^\d{4}-\d{2}-\d{2}$/.test(options.periodEnd)
    ? istDateExclusiveUpperBound(options.periodEnd) : options.periodEnd;

  let legacyQuery = client
    .from("transactions")
    .select("category_id, amount_minor")
    .eq("user_id", userId)
    .eq("type", type)
    .eq("is_itemized", false)
    .gte("occurred_at", from)
    .lt("occurred_at", to)
    .is("transfer_pair_id", null)
    .is("deleted_at", null);
  if (options.mode === "income") {
    legacyQuery = legacyQuery.is("refund_of_item_id", null).is("refund_event_id", null);
  }
  if (options.accountId) legacyQuery = legacyQuery.eq("account_id", options.accountId);
  if (options.mode === "income") {
    const { data, error } = await legacyQuery;
    if (error) throw error;
    return (data ?? []) as CashFlowCategoryTransactionRow[];
  }

  let itemQuery = client
    .from("transaction_items")
    .select("category_id, amount_minor, transactions!transaction_items_parent_owner_fk!inner(user_id, account_id, type, occurred_at, transfer_pair_id, deleted_at)")
    .eq("user_id", userId)
    .eq("transactions.user_id", userId)
    .eq("transactions.type", "expense")
    .gte("transactions.occurred_at", from)
    .lt("transactions.occurred_at", to)
    .is("transactions.transfer_pair_id", null)
    .is("transactions.deleted_at", null)
    .is("deleted_at", null);
  let itemRefundQuery = client
    .from("transactions")
    .select("category_id, amount_minor")
    .eq("user_id", userId)
    .eq("type", "income")
    .not("refund_of_item_id", "is", null)
    .gte("occurred_at", from)
    .lt("occurred_at", to)
    .is("transfer_pair_id", null)
    .is("deleted_at", null);
  let eventRefundQuery = client
    .from("transactions")
    .select("category_id, amount_minor")
    .eq("user_id", userId)
    .eq("type", "income")
    .not("refund_event_id", "is", null)
    .gte("occurred_at", from)
    .lt("occurred_at", to)
    .is("transfer_pair_id", null)
    .is("deleted_at", null);
  if (options.accountId) {
    itemQuery = itemQuery.eq("transactions.account_id", options.accountId);
    itemRefundQuery = itemRefundQuery.eq("account_id", options.accountId);
    eventRefundQuery = eventRefundQuery.eq("account_id", options.accountId);
  }

  const [legacyResult, itemResult, itemRefundResult, eventRefundResult] = await Promise.all([
    legacyQuery, itemQuery, itemRefundQuery, eventRefundQuery,
  ]);
  if (legacyResult.error) throw legacyResult.error;
  if (itemResult.error) throw itemResult.error;
  if (itemRefundResult.error) throw itemRefundResult.error;
  if (eventRefundResult.error) throw eventRefundResult.error;
  const legacy = (legacyResult.data ?? []) as CashFlowCategoryTransactionRow[];
  const items = (itemResult.data ?? []) as Array<{ category_id: string; amount_minor: number }>;
  const refunds = [
    ...((itemRefundResult.data ?? []) as CashFlowCategoryTransactionRow[]),
    ...((eventRefundResult.data ?? []) as CashFlowCategoryTransactionRow[]),
  ].flatMap((refund) => refund.category_id
    ? [{ category_id: refund.category_id, amount_minor: -refund.amount_minor }]
    : []);
  return [...legacy, ...items, ...refunds];
}

/**
 * Resolves which of the supplied transaction ids are the realization
 * of a planned-commitment occurrence, and returns the parent
 * commitment's amount and payment frequency alongside each. The
 * commitment-aware budget calculator uses the frequency to decide
 * whether the budget contribution is a smoothed monthly share (quarterly
 * and longer) or the raw transaction amount (monthly / sub-monthly /
 * one-time).
 */
export interface MatchedCommitmentForTransactionRow {
  matched_transaction_id: string;
  commitment_id: string;
  category_id: string | null;
  amount_minor: number;
  payment_frequency: RecurrenceInterval | string;
}

export async function listCommitmentsMatchedToTransactions(
  client: TypedSupabaseClient,
  userId: string,
  transactionIds: string[],
): Promise<MatchedCommitmentForTransactionRow[]> {
  if (transactionIds.length === 0) return [];
  const { data, error } = await client
    .from("planned_commitment_occurrences")
    .select(
      "matched_transaction_id, commitment_id, planned_commitments(category_id, amount_minor, payment_frequency, deleted_at)",
    )
    .eq("user_id", userId)
    .in("matched_transaction_id", transactionIds);
  if (error) throw error;
  const rows = (data ?? []) as Array<{
    matched_transaction_id: string | null;
    commitment_id: string;
    planned_commitments:
      | { category_id: string | null; amount_minor: number; payment_frequency: string; deleted_at: string | null }
      | null;
  }>;
  return rows
    .filter(
      (r) =>
        r.matched_transaction_id != null &&
        r.planned_commitments != null &&
        r.planned_commitments.deleted_at == null,
    )
    .map((r) => ({
      matched_transaction_id: r.matched_transaction_id as string,
      commitment_id: r.commitment_id,
      category_id: r.planned_commitments!.category_id,
      amount_minor: r.planned_commitments!.amount_minor,
      payment_frequency: r.planned_commitments!.payment_frequency,
    }));
}
