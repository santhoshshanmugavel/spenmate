import type { TypedSupabaseClient } from "./supabaseClients.js";
import { istDateExclusiveUpperBound } from "./istDateRange.js";

/**
 * Every mutation goes through a SECURITY DEFINER RPC (create_transaction/
 * update_transaction/delete_transaction/transfer) so the transaction insert
 * + accounts.balance_minor update + audit_log write happen atomically
 * (api-architecture.md §4). Reads use the caller's own RLS-scoped client
 * with an explicit `.eq('user_id', userId)` alongside RLS, same pattern as
 * accountsRepo.
 */

export interface TransactionRow {
  id: string;
  user_id: string;
  account_id: string;
  type: "income" | "expense" | "transfer" | "goal_contribution" | "goal_withdrawal";
  amount_minor: number;
  currency: string;
  category_id: string | null;
  item_name: string | null;
  merchant: string | null;
  description: string | null;
  occurred_at: string;
  status: "posted" | "pending";
  transfer_pair_id: string | null;
  is_itemized?: boolean;
  refund_of_item_id?: string | null;
  goal_id: string | null;
  bill_prediction_id: string | null;
  /** Plans domain (Gate 1-3) — optional Plan/Plan Item context. Never financial truth; see setTransactionPlanAssociation below. */
  plan_id: string | null;
  plan_item_id: string | null;
  merchant_identity_id: string | null;
  /** Set only on the balance-changing ledger entry for a bank refund. */
  refund_event_id?: string | null;
  refund_status?: string | null;
  refundable_minor?: number | null;
  created_at: string;
  updated_at: string;
}

export interface CategoryRow {
  id: string;
  user_id: string | null;
  name: string;
  icon: string | null;
  is_system: boolean;
}

const TRANSACTION_COLUMNS =
  "id, user_id, account_id, type, amount_minor, currency, category_id, item_name, merchant, description, occurred_at, status, transfer_pair_id, goal_id, bill_prediction_id, plan_id, plan_item_id, merchant_identity_id, is_itemized, refund_of_item_id, refund_event_id, refund_status, refundable_minor, created_at, updated_at";

async function findItemParentTransactionIds(
  client: TypedSupabaseClient,
  userId: string,
  filter: { categoryId?: string; search?: string },
): Promise<string[]> {
  if (!filter.categoryId && !filter.search) return [];
  const ids = new Set<string>();
  let from = 0;
  const pageSize = 1000;
  for (;;) {
    let query = client
      .from("transaction_items")
      .select("transaction_id")
      .eq("user_id", userId)
      .is("deleted_at", null);
    if (filter.categoryId) query = query.eq("category_id", filter.categoryId);
    if (filter.search) {
      const sanitized = filter.search
        .trim()
        .replace(/[\\%_]/g, (c) => "\\" + c)
        .replace(/[(),]/g, " ");
      const pattern = `*${sanitized}*`;
      query = query.or(`item_name.ilike.${pattern},brand.ilike.${pattern}`);
    }
    const { data, error } = await query.range(from, from + pageSize - 1);
    if (error) throw error;
    for (const row of data ?? []) ids.add(row.transaction_id);
    if ((data ?? []).length < pageSize) break;
    from += pageSize;
  }
  return [...ids];
}

function itemCategoryOrFilter(categoryId: string, transactionIds: string[]): string {
  return transactionIds.length
    ? `category_id.eq.${categoryId},id.in.(${transactionIds.join(",")})`
    : `category_id.eq.${categoryId}`;
}

function transactionTextOrFilter(search: string, transactionIds: string[]): string {
  const sanitized = search
    .trim()
    .replace(/[\\%_]/g, (c) => "\\" + c)
    .replace(/[(),]/g, " ");
  const pattern = `*${sanitized}*`;
  const parentFilter = `merchant.ilike.${pattern},item_name.ilike.${pattern},description.ilike.${pattern}`;
  return transactionIds.length ? `${parentFilter},id.in.(${transactionIds.join(",")})` : parentFilter;
}

export interface TransactionItemRow {
  id: string;
  transaction_id: string;
  user_id: string;
  item_name: string;
  brand: string | null;
  amount_minor: number;
  category_id: string;
  created_at: string;
  updated_at: string;
}

export interface TransactionItemRefundRow {
  id: string;
  amount_minor: number;
  occurred_at: string;
  account_id: string;
}

export interface TransactionItemDetail extends TransactionItemRow {
  refunded_minor: number;
  refunds: TransactionItemRefundRow[];
}

export interface TransactionItemSummary {
  transaction_id: string;
  item_count: number;
  category_ids: string[];
}

/** List-row projection only: count + category ids, never product metadata or amounts. */
export async function listTransactionItemSummaries(
  client: TypedSupabaseClient,
  userId: string,
  transactionIds: string[],
): Promise<TransactionItemSummary[]> {
  if (transactionIds.length === 0) return [];
  const { data, error } = await client
    .from("transaction_items")
    .select("transaction_id, category_id")
    .eq("user_id", userId)
    .is("deleted_at", null)
    .in("transaction_id", transactionIds);
  if (error) throw error;
  const grouped = new Map<string, { count: number; categoryIds: Set<string> }>();
  for (const row of data ?? []) {
    const summary = grouped.get(row.transaction_id) ?? { count: 0, categoryIds: new Set<string>() };
    summary.count += 1;
    summary.categoryIds.add(row.category_id);
    grouped.set(row.transaction_id, summary);
  }
  return [...grouped].map(([transaction_id, summary]) => ({
    transaction_id,
    item_count: summary.count,
    category_ids: [...summary.categoryIds],
  }));
}

export async function getTransactionItems(
  client: TypedSupabaseClient,
  userId: string,
  transactionId: string,
): Promise<TransactionItemDetail[]> {
  const { data, error } = await client
    .from("transaction_items")
    .select("id, transaction_id, user_id, item_name, brand, amount_minor, category_id, created_at, updated_at")
    .eq("user_id", userId)
    .eq("transaction_id", transactionId)
    .is("deleted_at", null)
    .order("created_at", { ascending: true });
  if (error) throw error;
  const items = (data ?? []) as TransactionItemRow[];
  if (items.length === 0) return [];
  const { data: refundRows, error: refundError } = await client
    .from("transactions")
    .select("id, refund_of_item_id, amount_minor, occurred_at, account_id")
    .eq("user_id", userId)
    .is("deleted_at", null)
    .in("refund_of_item_id", items.map((item) => item.id));
  if (refundError) throw refundError;
  const refundsByItem = new Map<string, TransactionItemRefundRow[]>();
  for (const refund of refundRows ?? []) {
    if (!refund.refund_of_item_id) continue;
    const refunds = refundsByItem.get(refund.refund_of_item_id) ?? [];
    refunds.push({
      id: refund.id,
      amount_minor: refund.amount_minor,
      occurred_at: refund.occurred_at,
      account_id: refund.account_id,
    });
    refundsByItem.set(refund.refund_of_item_id, refunds);
  }
  return items.map((item) => {
    const refunds = refundsByItem.get(item.id) ?? [];
    return {
      ...item,
      refunded_minor: refunds.reduce((sum, refund) => sum + refund.amount_minor, 0),
      refunds,
    };
  });
}

export interface ListTransactionsOptions {
  accountId?: string;
  categoryId?: string;
  type?: TransactionRow["type"] | "refund";
  goalId?: string;
  limit?: number;
  /**
   * Phase 13 (Cash Flow) -- inclusive date-range filter on `occurred_at`,
   * added here rather than as a second query, per the reconnaissance's own
   * "extend, don't duplicate" finding: `getCashFlowOverview`/
   * `getCashFlowByCategory` need a period-scoped read of the same
   * `transactions` table Phase 8 already queries, nothing new about the
   * read itself. Both bounds are plain ISO date strings (`YYYY-MM-DD`),
   * matching `occurred_at`'s own column type.
   */
  occurredFrom?: string;
  occurredTo?: string;
}

export async function listTransactions(
  client: TypedSupabaseClient,
  userId: string,
  options: ListTransactionsOptions = {},
): Promise<TransactionRow[]> {
  const itemParentIds = options.categoryId
    ? await findItemParentTransactionIds(client, userId, { categoryId: options.categoryId })
    : [];
  let query = client
    .from("transactions")
    .select(TRANSACTION_COLUMNS)
    .eq("user_id", userId)
    .is("deleted_at", null);
  if (options.accountId) query = query.eq("account_id", options.accountId);
  if (options.categoryId) query = query.or(itemCategoryOrFilter(options.categoryId, itemParentIds));
  if (options.type === "refund") {
    query = query
      .eq("type", "income")
      .or("refund_event_id.not.is.null,refund_of_item_id.not.is.null")
      .is("transfer_pair_id", null);
  } else if (options.type === "income") {
    query = query.eq("type", "income").is("refund_event_id", null).is("refund_of_item_id", null);
  } else if (options.type) {
    query = query.eq("type", options.type);
    if (options.type === "expense") query = query.is("transfer_pair_id", null);
  }
  if (options.goalId) query = query.eq("goal_id", options.goalId);
  if (options.occurredFrom) {
    // Date-only strings are IST calendar dates; anchor to IST midnight so timestamps
    // from 00:00 IST (+05:30) onward are included, not just UTC midnight onward.
    const from = /^\d{4}-\d{2}-\d{2}$/.test(options.occurredFrom)
      ? options.occurredFrom + "T00:00:00+05:30"
      : options.occurredFrom;
    query = query.gte("occurred_at", from);
  }
  if (options.occurredTo) {
    const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(options.occurredTo);
    const to = dateOnly ? istDateExclusiveUpperBound(options.occurredTo) : options.occurredTo;
    query = dateOnly ? query.lt("occurred_at", to) : query.lte("occurred_at", to);
  }
  query = query.order("occurred_at", { ascending: false }).order("created_at", { ascending: false });
  if (options.limit) query = query.limit(options.limit);
  const { data, error } = await query;
  if (error) throw error;
  return (data ?? []) as TransactionRow[];
}

/**
 * Server-side search across the user's ENTIRE eligible transaction
 * history. Canonical for every surface that offers transaction
 * discovery: the Transactions page, the Plan "Attach a transaction"
 * picker (via `excludePlanId`), and any future Spensa / linking tool
 * so no feature ever re-implements client-side filtering of a limited
 * window.
 *
 * Deliberately NOT a thin wrapper over listTransactions: a search
 * dataset is "every transaction the user has ever created that
 * matches the filters," not "the first N by date." The earlier Plan
 * picker shipped the mistake of loading 100 recent rows and filtering
 * them in JS, which silently hid every older match; the Transactions
 * page itself was loading EVERY historical row into memory for SSR.
 * This runs the match on the database and keyset-paginates so the
 * list stays bounded regardless of how many transactions exist.
 *
 * User-scope is enforced the same way as every other read in this
 * repo: through the RLS-scoped client plus an explicit `.eq('user_id',
 * userId)` -- defence in depth, not a replacement for RLS. Soft-
 * deleted rows are filtered out. When `excludePlanId` is set,
 * transactions already attached to that plan are excluded so a
 * Plan-attach picker can never offer a duplicate association; general
 * Transactions-page callers simply omit the field.
 */
export interface SearchTransactionsOptions {
  /** Case-insensitive substring; matches merchant OR item_name OR description. Trimmed before query; empty treated as "no text filter." */
  search?: string;
  /** Restricts to transactions in this category. */
  categoryId?: string;
  /** Restricts to transactions on this account. */
  accountId?: string;
  /** Refunds are a domain classification over income ledger rows linked by refund_event_id. */
  type?: "income" | "expense" | "transfer" | "refund";
  /** Inclusive IST calendar-date lower bound on occurred_at. */
  occurredFrom?: string;
  /** Inclusive IST calendar-date upper bound on occurred_at. */
  occurredTo?: string;
  /** When set, transactions already attached to this plan are excluded. Used by the Plan "Attach a transaction" picker; general callers omit it. */
  excludePlanId?: string;
  /** Keyset cursor from the previous page's last row -- {occurredAt, id}. */
  cursor?: { occurredAt: string; id: string };
  /** Page size; capped at 100 by the function so callers can't accidentally request thousands. */
  pageSize?: number;
}

export interface SearchTransactionsResult {
  transactions: TransactionRow[];
  /** When present, pass back as `cursor` to fetch the next page. Null means no more rows. */
  nextCursor: { occurredAt: string; id: string } | null;
}

/** @deprecated Use `SearchTransactionsOptions` + `SearchTransactionsResult`. Alias retained for backward compat with the Plan-picker callers from the earlier commit. */
export type SearchTransactionsForPlanOptions = SearchTransactionsOptions;
/** @deprecated Use `SearchTransactionsResult`. */
export type SearchTransactionsForPlanResult = SearchTransactionsResult;

const DEFAULT_SEARCH_PAGE_SIZE = 50;
const MAX_SEARCH_PAGE_SIZE = 100;

export async function searchTransactions(
  client: TypedSupabaseClient,
  userId: string,
  options: SearchTransactionsOptions = {},
): Promise<SearchTransactionsResult> {
  const pageSize = Math.min(
    Math.max(1, options.pageSize ?? DEFAULT_SEARCH_PAGE_SIZE),
    MAX_SEARCH_PAGE_SIZE,
  );

  let query = client
    .from("transactions")
    .select(TRANSACTION_COLUMNS)
    .eq("user_id", userId)
    .is("deleted_at", null);

  if (options.accountId) query = query.eq("account_id", options.accountId);
  const [itemCategoryParentIds, itemTextParentIds] = await Promise.all([
    options.categoryId
      ? findItemParentTransactionIds(client, userId, { categoryId: options.categoryId })
      : Promise.resolve([]),
    options.search?.trim()
      ? findItemParentTransactionIds(client, userId, { search: options.search })
      : Promise.resolve([]),
  ]);
  if (options.categoryId) {
    query = query.or(itemCategoryOrFilter(options.categoryId, itemCategoryParentIds));
  }
  if (options.type === "refund") {
    query = query
      .eq("type", "income")
      .or("refund_event_id.not.is.null,refund_of_item_id.not.is.null")
      .is("transfer_pair_id", null);
  } else if (options.type === "income") {
    query = query.eq("type", "income").is("refund_event_id", null).is("refund_of_item_id", null);
  } else if (options.type) {
    query = query.eq("type", options.type);
    if (options.type === "expense") query = query.is("transfer_pair_id", null);
  }

  if (options.occurredFrom) {
    const from = /^\d{4}-\d{2}-\d{2}$/.test(options.occurredFrom)
      ? options.occurredFrom + "T00:00:00+05:30"
      : options.occurredFrom;
    query = query.gte("occurred_at", from);
  }
  if (options.occurredTo) {
    const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(options.occurredTo);
    const to = dateOnly ? istDateExclusiveUpperBound(options.occurredTo) : options.occurredTo;
    query = dateOnly ? query.lt("occurred_at", to) : query.lte("occurred_at", to);
  }

  if (options.excludePlanId) {
    // "Not this plan" -- transactions attached to a DIFFERENT plan still
    // surface (with their attached-elsewhere badge) so the user can
    // deliberately move them; only this plan's own associations are
    // suppressed so no duplicate can be created.
    query = query.or(`plan_id.is.null,plan_id.neq.${options.excludePlanId}`);
  }

  if (options.search && options.search.trim() !== "") {
    // Supabase's .or() takes a comma-separated list of
    // `<column>.<op>.<value>` predicates. Commas and parentheses inside
    // the value would re-split the expression, so they are stripped
    // from the search token before being embedded. ILIKE pattern
    // metacharacters (%, _, \) are escaped so a query of "100%" stays
    // literal rather than becoming "match anything after 100".
    query = query.or(transactionTextOrFilter(options.search, itemTextParentIds));
  }

  if (options.cursor) {
    // Keyset pagination over the composite (occurred_at DESC, id DESC)
    // ordering below. "Give me rows strictly OLDER than the last one on
    // the previous page, breaking ties by id." Expressed as:
    //   occurred_at < cursor.occurredAt
    //   OR (occurred_at = cursor.occurredAt AND id < cursor.id)
    const occurredAt = options.cursor.occurredAt;
    const id = options.cursor.id;
    query = query.or(
      `occurred_at.lt.${occurredAt},and(occurred_at.eq.${occurredAt},id.lt.${id})`,
    );
  }

  query = query
    .order("occurred_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(pageSize + 1); // +1 to detect whether another page exists

  const { data, error } = await query;
  if (error) throw error;
  const rows = (data ?? []) as TransactionRow[];

  const hasMore = rows.length > pageSize;
  const page = hasMore ? rows.slice(0, pageSize) : rows;
  const last = page[page.length - 1];
  const nextCursor = hasMore && last ? { occurredAt: last.occurred_at, id: last.id } : null;

  return { transactions: page, nextCursor };
}

/** @deprecated Use `searchTransactions`. Alias retained for backward compat with the Plan-picker call sites from the earlier commit; both go through the same implementation. */
export const searchTransactionsForPlanAttachment = searchTransactions;

export async function getTransaction(
  client: TypedSupabaseClient,
  userId: string,
  transactionId: string,
): Promise<TransactionRow | null> {
  const { data, error } = await client
    .from("transactions")
    .select(TRANSACTION_COLUMNS)
    .eq("id", transactionId)
    .eq("user_id", userId)
    .is("deleted_at", null)
    .maybeSingle();
  if (error) throw error;
  return data as TransactionRow | null;
}

export async function listCategories(client: TypedSupabaseClient, userId: string): Promise<CategoryRow[]> {
  const { data, error } = await client
    .from("categories")
    .select("id, user_id, name, icon, is_system")
    .or(`user_id.is.null,user_id.eq.${userId}`)
    .is("archived_at", null)
    .order("name", { ascending: true });
  if (error) throw error;
  return (data ?? []) as CategoryRow[];
}

/** Single-category ownership lookup (Gate 3 — Plan Item category validation). Same own-or-system rule as listCategories, scoped to one id. */
export async function getCategory(
  client: TypedSupabaseClient,
  userId: string,
  categoryId: string,
): Promise<CategoryRow | null> {
  const { data, error } = await client
    .from("categories")
    .select("id, user_id, name, icon, is_system")
    .eq("id", categoryId)
    .or(`user_id.is.null,user_id.eq.${userId}`)
    .is("archived_at", null)
    .maybeSingle();
  if (error) throw error;
  return data as CategoryRow | null;
}

export interface CreateCategoryPatch {
  name: string;
  icon?: string | null;
}

export async function createCategory(
  client: TypedSupabaseClient,
  userId: string,
  patch: CreateCategoryPatch,
): Promise<CategoryRow> {
  const { data, error } = await client
    .from("categories")
    .insert({ user_id: userId, name: patch.name, icon: patch.icon ?? null, is_system: false })
    .select("id, user_id, name, icon, is_system")
    .single();
  if (error) throw error;
  return data as CategoryRow;
}

export interface UpdateCategoryPatch {
  name?: string;
  icon?: string | null;
}

export async function updateCategory(
  client: TypedSupabaseClient,
  userId: string,
  categoryId: string,
  patch: UpdateCategoryPatch,
): Promise<CategoryRow> {
  const { data, error } = await client
    .from("categories")
    .update({ ...(patch.name !== undefined && { name: patch.name }), ...(patch.icon !== undefined && { icon: patch.icon }) })
    .eq("id", categoryId)
    .eq("user_id", userId)
    .eq("is_system", false)
    .select("id, user_id, name, icon, is_system")
    .single();
  if (error) throw error;
  return data as CategoryRow;
}

export async function archiveCategory(
  client: TypedSupabaseClient,
  userId: string,
  categoryId: string,
): Promise<void> {
  const { error } = await client
    .from("categories")
    .update({ archived_at: new Date().toISOString() })
    .eq("id", categoryId)
    .eq("user_id", userId)
    .eq("is_system", false);
  if (error) throw error;
}

export async function reassignCategoryInTransactions(
  client: TypedSupabaseClient,
  userId: string,
  fromCategoryId: string,
  toCategoryId: string,
): Promise<void> {
  const { error } = await client
    .from("transactions")
    .update({ category_id: toCategoryId })
    .eq("user_id", userId)
    .eq("category_id", fromCategoryId)
    .is("deleted_at", null);
  if (error) throw error;
}

export async function countTransactionsForCategory(
  client: TypedSupabaseClient,
  userId: string,
  categoryId: string,
): Promise<number> {
  const { count, error } = await client
    .from("transactions")
    .select("id", { count: "exact", head: true })
    .eq("user_id", userId)
    .eq("category_id", categoryId)
    .is("deleted_at", null);
  if (error) throw error;
  return count ?? 0;
}

export interface CreateExpenseOrIncomePatch {
  type: "income" | "expense";
  accountId: string;
  categoryId: string;
  amountMinor: number;
  itemName?: string;
  merchant?: string;
  description?: string;
  occurredAt: string;
}

export interface TransactionItemPatch {
  id?: string;
  name: string;
  brand?: string;
  amountMinor: number;
  categoryId: string;
}

export interface CreateItemizedExpensePatch {
  accountId: string;
  amountMinor: number;
  itemName?: string;
  merchant?: string;
  description?: string;
  occurredAt: string;
  items: TransactionItemPatch[];
}

export async function callCreateItemizedTransaction(
  client: TypedSupabaseClient,
  userId: string,
  patch: CreateItemizedExpensePatch,
): Promise<TransactionRow> {
  const { data, error } = await client.rpc("create_itemized_transaction", {
    p_user_id: userId,
    p_account_id: patch.accountId,
    p_amount_minor: patch.amountMinor,
    p_item_name: patch.itemName ?? null,
    p_merchant: patch.merchant ?? null,
    p_description: patch.description ?? null,
    p_occurred_at: patch.occurredAt,
    p_items: patch.items.map((item) => ({
      name: item.name,
      brand: item.brand ?? null,
      amountMinor: item.amountMinor,
      categoryId: item.categoryId,
    })),
    p_actor: "web",
  });
  if (error) throw error;
  return data as TransactionRow;
}

export interface UpdateItemizedExpensePatch extends CreateItemizedExpensePatch {
  transactionId: string;
}

export async function callUpdateItemizedTransaction(
  client: TypedSupabaseClient,
  userId: string,
  patch: UpdateItemizedExpensePatch,
): Promise<TransactionRow> {
  const { data, error } = await client.rpc("update_itemized_transaction", {
    p_user_id: userId,
    p_transaction_id: patch.transactionId,
    p_account_id: patch.accountId,
    p_amount_minor: patch.amountMinor,
    p_item_name: patch.itemName ?? null,
    p_merchant: patch.merchant ?? null,
    p_description: patch.description ?? null,
    p_occurred_at: patch.occurredAt,
    p_items: patch.items.map((item) => ({
      ...(item.id ? { id: item.id } : {}),
      name: item.name,
      brand: item.brand ?? null,
      amountMinor: item.amountMinor,
      categoryId: item.categoryId,
    })),
    p_actor: "web",
  } as never);
  if (error) throw error;
  return data as TransactionRow;
}

export async function callRecordItemRefund(
  client: TypedSupabaseClient,
  userId: string,
  input: {
    transactionId: string;
    itemId: string;
    accountId: string;
    amountMinor: number;
    occurredAt: string;
    description?: string;
  },
): Promise<TransactionRow> {
  const { data, error } = await client.rpc("record_item_refund", {
    p_user_id: userId,
    p_transaction_id: input.transactionId,
    p_item_id: input.itemId,
    p_account_id: input.accountId,
    p_amount_minor: input.amountMinor,
    p_occurred_at: input.occurredAt,
    p_description: input.description,
    p_actor: "web",
  });
  if (error) throw error;
  return data as TransactionRow;
}

export async function callCreateTransaction(
  client: TypedSupabaseClient,
  userId: string,
  patch: CreateExpenseOrIncomePatch,
): Promise<TransactionRow> {
  const { data, error } = await client.rpc("create_transaction", {
    p_user_id: userId,
    p_account_id: patch.accountId,
    p_type: patch.type,
    p_amount_minor: patch.amountMinor,
    p_category_id: patch.categoryId,
    p_item_name: patch.itemName ?? undefined,
    p_merchant: patch.merchant ?? undefined,
    p_description: patch.description ?? undefined,
    p_occurred_at: patch.occurredAt,
    p_actor: "web",
  });
  if (error) throw error;
  return data as TransactionRow;
}

export interface TransferPatch {
  fromAccountId: string;
  toAccountId: string;
  amountMinor: number;
  description?: string;
  occurredAt: string;
}

export interface TransferResult {
  fromLeg: TransactionRow;
  toLeg: TransactionRow;
}

export async function callTransfer(
  client: TypedSupabaseClient,
  userId: string,
  patch: TransferPatch,
): Promise<TransferResult> {
  const { data, error } = await client.rpc("transfer", {
    p_user_id: userId,
    p_from_account_id: patch.fromAccountId,
    p_to_account_id: patch.toAccountId,
    p_amount_minor: patch.amountMinor,
    p_description: patch.description ?? undefined,
    p_occurred_at: patch.occurredAt,
    p_actor: "web",
  });
  if (error) throw error;
  const row = (Array.isArray(data) ? data[0] : data) as { from_leg: TransactionRow; to_leg: TransactionRow };
  return { fromLeg: row.from_leg, toLeg: row.to_leg };
}

export interface UpdateTransactionPatch {
  accountId: string;
  categoryId: string;
  amountMinor: number;
  itemName?: string;
  merchant?: string;
  description?: string;
  occurredAt: string;
}

export async function callUpdateTransaction(
  client: TypedSupabaseClient,
  userId: string,
  transactionId: string,
  patch: UpdateTransactionPatch,
): Promise<TransactionRow> {
  const { data, error } = await client.rpc("update_transaction", {
    p_user_id: userId,
    p_transaction_id: transactionId,
    p_account_id: patch.accountId,
    p_amount_minor: patch.amountMinor,
    p_category_id: patch.categoryId,
    p_item_name: patch.itemName ?? undefined,
    p_merchant: patch.merchant ?? undefined,
    p_description: patch.description ?? undefined,
    p_occurred_at: patch.occurredAt,
    p_actor: "web",
  });
  if (error) throw error;
  return data as TransactionRow;
}

export async function callDeleteTransaction(
  client: TypedSupabaseClient,
  userId: string,
  transactionId: string,
  mode: {
    isItemized?: boolean;
    refundOfItemId?: string | null;
    refundEventId?: string | null;
  } = {},
): Promise<void> {
  if (mode.isItemized) {
    const { error } = await client.rpc("delete_itemized_transaction", {
      p_user_id: userId,
      p_transaction_id: transactionId,
      p_actor: "web",
    });
    if (error) throw error;
    return;
  }
  if (mode.refundOfItemId) {
    const { error } = await client.rpc("delete_item_refund", {
      p_user_id: userId,
      p_transaction_id: transactionId,
      p_actor: "web",
    });
    if (error) throw error;
    return;
  }
  if (mode.refundEventId) {
    const { error } = await client.rpc("reverse_refund", {
      p_user_id: userId,
      p_refund_id: mode.refundEventId,
      p_note: "Refund reversal requested from transaction history",
    });
    if (error) throw error;
    return;
  }
  const { error } = await client.rpc("delete_transaction", {
    p_user_id: userId,
    p_transaction_id: transactionId,
    p_actor: "web",
  });
  if (error) throw error;
}

// ── Plans domain association (Gate 3) ───────────────────────────────────
//
// Deliberately a plain RLS-scoped update, NOT the update_transaction RPC:
// that RPC exists to make a FINANCIAL field change (amount/category/
// occurred_at/merchant/description) atomic with its audit_log write
// (api-architecture.md §4) -- attaching Plan context is not a financial
// mutation (Gate 1 Invariant 2/3, Gate 2 §14/§37's documented strategy),
// so it doesn't need that RPC's guarantees, and extending the RPC's
// signature would require a schema change Gate 3 has no reason to make.
// The live production RLS policies on `transactions` (migration
// 20260926000001) already verify both `plan_id`/`plan_item_id` targets
// belong to the caller before allowing this UPDATE to succeed -- this
// function's own `.eq("user_id", userId)` is defense in depth alongside
// that, not the only check.

export interface TransactionPlanAssociationPatch {
  /** `null` detaches the transaction from any Plan. */
  planId: string | null;
  /** `null` detaches from any Plan Item; must be `null` whenever `planId` is `null` (mirrors the `transactions_plan_item_requires_plan` DB constraint). */
  planItemId: string | null;
}

export async function setTransactionPlanAssociation(
  client: TypedSupabaseClient,
  userId: string,
  transactionId: string,
  patch: TransactionPlanAssociationPatch,
): Promise<TransactionRow> {
  const { data, error } = await client
    .from("transactions")
    .update({ plan_id: patch.planId, plan_item_id: patch.planItemId })
    .eq("id", transactionId)
    .eq("user_id", userId)
    .is("deleted_at", null)
    .select(TRANSACTION_COLUMNS)
    .single();
  if (error) throw error;
  return data as TransactionRow;
}

/** Plan-scoped transaction read (Gate 3 §14/§24) -- never loads a user's full transaction history merely to render one Plan. */
export async function listTransactionsForPlan(
  client: TypedSupabaseClient,
  userId: string,
  planId: string,
): Promise<TransactionRow[]> {
  const { data, error } = await client
    .from("transactions")
    .select(TRANSACTION_COLUMNS)
    .eq("user_id", userId)
    .eq("plan_id", planId)
    .is("deleted_at", null)
    .order("occurred_at", { ascending: false });
  if (error) throw error;
  return (data ?? []) as TransactionRow[];
}

/**
 * Gate 4 addition: every transaction associated with ANY of the caller's
 * Plans, in one query. Needed so the /plans list page can compute each
 * Plan's actual spend without calling listTransactionsForPlan once per Plan
 * (N+1). The caller groups rows by `plan_id`.
 */
export async function listTransactionsForUserPlans(
  client: TypedSupabaseClient,
  userId: string,
): Promise<TransactionRow[]> {
  const { data, error } = await client
    .from("transactions")
    .select(TRANSACTION_COLUMNS)
    .eq("user_id", userId)
    .not("plan_id", "is", null)
    .is("deleted_at", null)
    .order("occurred_at", { ascending: false });
  if (error) throw error;
  return (data ?? []) as TransactionRow[];
}
