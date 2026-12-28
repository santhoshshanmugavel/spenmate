import type { TypedSupabaseClient } from "./supabaseClients.js";

/**
 * Accounts use the CALLER'S OWN RLS-scoped client throughout -- `accounts`
 * has no revoked columns, so RLS's "own only" policy is the live
 * enforcement layer, with the explicit `.eq('user_id', userId)` below as
 * the required application-layer check alongside it (security-
 * architecture.md §2). Archiving is the one exception: it calls the
 * `archive_account` SECURITY DEFINER RPC so the audit_log write can happen
 * atomically with the mutation (audit_log denies client insert entirely).
 */

export interface AccountRow {
  id: string;
  user_id: string;
  type: "bank" | "cash" | "credit_card" | "investment" | "epfo";
  name: string;
  currency: string;
  balance_minor: number;
  credit_limit_minor: number | null;
  credit_used_minor: number | null;
  market_value_minor: number | null;
  is_archived: boolean;
  created_at: string;
  updated_at: string;
  /** Day of month the credit card billing cycle closes (1-32, 32=last day). Null = not configured. */
  statement_close_day: number | null;
  /** Day of month the credit card payment is due (1-32, 32=last day). Null = not configured. */
  payment_due_day: number | null;
  /** Relationship between statement close and payment due month. Null for legacy single-date accounts. */
  due_date_relationship?: "same_month" | "following_month" | null;
  /** Shared credit-card accounting projection, populated by application queries. */
  credit_relationship_id?: string | null;
  card_debt_minor?: number;
  issuer_credit_balance_minor?: number;
  cash_advance_pool_minor?: number;
  available_credit_minor?: number;
  utilization_percent?: number;
  /** Display name of the issuing institution (e.g. "HDFC Bank"). Required for bank/credit_card; null for legacy/other types. */
  institution: string | null;
  /**
   * Type-specific identifier suffix. For type=bank: the bank ACCOUNT NUMBER suffix
   * ("account ending XXXX" in UPI/NEFT/IMPS notifications). The linked debit card may
   * have a different suffix — debit-card alerts always route to Review (A1-R6; a verified
   * debit-card-to-account association is deferred to Phase A5). For type=credit_card: the
   * CARD NUMBER suffix ("credit card ending XXXX"). Null for legacy records and ineligible
   * account types.
   */
  last4: string | null;
  /** Card payment network (visa, mastercard, amex, rupay, etc.). null for non-credit_card types and legacy rows. */
  card_network: string | null;
}

const ACCOUNT_COLUMNS =
  "id, user_id, type, name, currency, balance_minor, credit_limit_minor, credit_used_minor, market_value_minor, is_archived, created_at, updated_at, statement_close_day, payment_due_day, due_date_relationship, institution, last4, card_network";

export interface CreateAccountPatch {
  type: "bank" | "cash" | "credit_card" | "investment" | "epfo";
  name: string;
  currency: string;
  balanceMinor?: number;
  creditLimitMinor?: number;
  creditUsedMinor?: number;
  marketValueMinor?: number;
  statementCloseDay?: number | null;
  paymentDueDay?: number | null;
  dueDateRelationship?: "same_month" | "following_month" | null;
  /** Issuing institution display name. Required for bank/credit_card via application validation. */
  institution?: string | null;
  /** Type-specific suffix: account number suffix for type=bank, card number suffix for type=credit_card. Required via application validation. */
  last4?: string | null;
  /** Card payment network. Only meaningful for credit_card type; null for all others. */
  cardNetwork?: string | null;
}

export async function createAccount(
  client: TypedSupabaseClient,
  userId: string,
  patch: CreateAccountPatch,
): Promise<AccountRow> {
  const { data, error } = await client
    .from("accounts")
    .insert({
      user_id: userId,
      type: patch.type,
      name: patch.name,
      currency: patch.currency,
      balance_minor: patch.balanceMinor ?? 0,
      credit_limit_minor: patch.creditLimitMinor ?? null,
      credit_used_minor: patch.creditUsedMinor ?? null,
      market_value_minor: patch.marketValueMinor ?? null,
      statement_close_day: patch.statementCloseDay ?? null,
      payment_due_day: patch.paymentDueDay ?? null,
      due_date_relationship: patch.dueDateRelationship ?? null,
      institution: patch.institution ?? null,
      last4: patch.last4 ?? null,
      card_network: patch.cardNetwork ?? null,
    })
    .select(ACCOUNT_COLUMNS)
    .single();
  if (error) throw error;
  return data as AccountRow;
}

/** Metadata-only patch — financial fields removed (security baseline H migration 20261215000003). */
export interface UpdateAccountPatch {
  name?: string;
  statementCloseDay?: number | null;
  paymentDueDay?: number | null;
  dueDateRelationship?: "same_month" | "following_month" | null;
  /** Issuing institution display name. Only valid for bank/credit_card accounts; enforced at command layer. */
  institution?: string | null;
  /** Type-specific suffix: account number for type=bank, card number for type=credit_card. Only valid for bank/credit_card; enforced at command layer. */
  last4?: string | null;
  /** Card payment network. Only valid for credit_card accounts; enforced at command layer. */
  cardNetwork?: string | null;
}

export async function updateAccount(
  client: TypedSupabaseClient,
  userId: string,
  accountId: string,
  patch: UpdateAccountPatch,
): Promise<AccountRow> {
  const { data, error } = await client
    .from("accounts")
    .update({
      ...(patch.name !== undefined ? { name: patch.name } : {}),
      ...(patch.statementCloseDay !== undefined ? { statement_close_day: patch.statementCloseDay } : {}),
      ...(patch.paymentDueDay !== undefined ? { payment_due_day: patch.paymentDueDay } : {}),
      ...(patch.dueDateRelationship !== undefined ? { due_date_relationship: patch.dueDateRelationship } : {}),
      ...(patch.institution !== undefined ? { institution: patch.institution } : {}),
      ...(patch.last4 !== undefined ? { last4: patch.last4 } : {}),
      ...(patch.cardNetwork !== undefined ? { card_network: patch.cardNetwork } : {}),
    })
    .eq("id", accountId)
    .eq("user_id", userId)
    .select(ACCOUNT_COLUMNS)
    .single();
  if (error) throw error;
  return data as AccountRow;
}

export async function correctAccountBalance(
  client: TypedSupabaseClient,
  userId: string,
  accountId: string,
  newBalanceMinor: number,
): Promise<AccountRow> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { data, error } = await (client.rpc as any)("correct_account_balance", {
    p_user_id: userId,
    p_account_id: accountId,
    p_balance_minor: newBalanceMinor,
    p_actor: "web",
  });
  if (error) throw error;
  return data as unknown as AccountRow;
}

export async function updateCreditUsed(
  client: TypedSupabaseClient,
  userId: string,
  accountId: string,
  newCreditUsedMinor: number,
): Promise<AccountRow> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { data, error } = await (client.rpc as any)("update_credit_used", {
    p_user_id: userId,
    p_account_id: accountId,
    p_credit_used_minor: newCreditUsedMinor,
    p_actor: "web",
  });
  if (error) throw error;
  return data as unknown as AccountRow;
}

export async function updateStandaloneCreditLimit(
  client: TypedSupabaseClient,
  userId: string,
  accountId: string,
  newCreditLimitMinor: number,
): Promise<AccountRow> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { data, error } = await (client.rpc as any)("update_standalone_credit_limit", {
    p_user_id: userId,
    p_account_id: accountId,
    p_credit_limit_minor: newCreditLimitMinor,
    p_actor: "web",
  });
  if (error) throw error;
  return data as unknown as AccountRow;
}

export async function updateInvestmentMarketValue(
  client: TypedSupabaseClient,
  userId: string,
  accountId: string,
  newMarketValueMinor: number,
): Promise<AccountRow> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { data, error } = await (client.rpc as any)("update_investment_market_value", {
    p_user_id: userId,
    p_account_id: accountId,
    p_market_value_minor: newMarketValueMinor,
    p_actor: "web",
  });
  if (error) throw error;
  return data as unknown as AccountRow;
}

export async function listAccounts(
  client: TypedSupabaseClient,
  userId: string,
  options: { includeArchived?: boolean } = {},
): Promise<AccountRow[]> {
  let query = client.from("accounts").select(ACCOUNT_COLUMNS).eq("user_id", userId);
  if (!options.includeArchived) query = query.eq("is_archived", false);
  const { data, error } = await query.order("created_at", { ascending: true });
  if (error) throw error;
  return (data ?? []) as AccountRow[];
}

export async function getAccount(
  client: TypedSupabaseClient,
  userId: string,
  accountId: string,
): Promise<AccountRow | null> {
  const { data, error } = await client
    .from("accounts")
    .select(ACCOUNT_COLUMNS)
    .eq("id", accountId)
    .eq("user_id", userId)
    .maybeSingle();
  if (error) throw error;
  return data as AccountRow | null;
}

/** Calls the archive_account SECURITY DEFINER RPC -- atomic mutation + audit_log write. */
export async function callArchiveAccount(
  client: TypedSupabaseClient,
  userId: string,
  accountId: string,
): Promise<AccountRow> {
  const { data, error } = await client.rpc("archive_account", {
    p_user_id: userId,
    p_account_id: accountId,
    p_actor: "web",
  });
  if (error) throw error;
  return data as unknown as AccountRow;
}
