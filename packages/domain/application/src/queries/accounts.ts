import { getAccount as getAccountRow, listAccounts as listAccountsRow, getCreditCardAccounting, type AccountRow } from "@spencare/domain-infra";
import { billingConfigFromAccount, getCurrentBillCycle, getCurrentStatementPeriod, resolvePaymentDueDate, formatAccountDisplayName } from "@spencare/domain-core";
import type { AuthContext } from "../types.js";

export async function listAccounts(
  ctx: AuthContext,
  options: { includeArchived?: boolean } = {},
): Promise<AccountRow[]> {
  const accounts = await listAccountsRow(ctx.supabase, ctx.userId, options);
  const accounted = await ensureCreditCardAccounting(ctx, accounts);
  return attachRelationshipMembership(ctx, accounted);
}

export async function getAccount(ctx: AuthContext, accountId: string): Promise<AccountRow | null> {
  const account = await getAccountRow(ctx.supabase, ctx.userId, accountId);
  if (!account) return null;
  const accounted = await ensureCreditCardAccounting(ctx, [account]);
  return (await attachRelationshipMembership(ctx, accounted))[0] ?? account;
}

async function attachRelationshipMembership(
  ctx: AuthContext,
  accounts: AccountRow[],
): Promise<AccountRow[]> {
  const cards = accounts.filter((a) => a.type === "credit_card");
  if (cards.length === 0) return accounts;
  return ensureCreditCardAccounting(ctx, accounts);
}

export async function ensureCreditCardAccounting(ctx: AuthContext, accounts: AccountRow[]): Promise<AccountRow[]> {
  const cards = accounts.filter((a) => a.type === "credit_card");
  const missingProjection = cards.filter((a) =>
    a.card_debt_minor === undefined ||
    a.issuer_credit_balance_minor === undefined ||
    a.cash_advance_pool_minor === undefined ||
    a.available_credit_minor === undefined ||
    a.utilization_percent === undefined,
  );
  const [positions, memberships] = await Promise.all([
    Promise.all(missingProjection.map((a) => getCreditCardAccounting(ctx.supabase, ctx.userId, a.id))),
    typeof (ctx.supabase as { from?: unknown }).from === "function"
      ? Promise.all(cards.map(async (account) => {
      const { data, error } = await ctx.supabase
        .from("cc_credit_relationship_members" as never)
        .select("relationship_id")
        .eq("account_id", account.id)
        .eq("user_id", ctx.userId)
        .maybeSingle();
      if (error) throw new Error(`credit_card_membership_lookup_failed: ${(error as { message: string }).message}`);
      return [account.id, (data as { relationship_id: string } | null)?.relationship_id ?? null] as const;
      }))
      : Promise.resolve(cards.map((account) => [account.id, account.credit_relationship_id ?? null] as const)),
  ]);
  const relationshipByAccount = new Map(memberships);
  const projectionById = new Map(positions.filter((p): p is NonNullable<typeof p> => p !== null).map((p) => [p.account_id, p]));
  if (missingProjection.length === 0) {
    return accounts.map((a) => a.type === "credit_card"
      ? {
          ...a,
          credit_relationship_id: relationshipByAccount.get(a.id) ?? null,
          ...(projectionById.has(a.id) ? {
            credit_limit_minor: relationshipByAccount.get(a.id) ? null : projectionById.get(a.id)!.credit_limit_minor,
            card_debt_minor: projectionById.get(a.id)!.card_debt_minor,
            issuer_credit_balance_minor: projectionById.get(a.id)!.issuer_credit_balance_minor,
            cash_advance_pool_minor: projectionById.get(a.id)!.cash_advance_pool_minor,
            available_credit_minor: relationshipByAccount.get(a.id) ? 0 : projectionById.get(a.id)!.available_credit_minor,
            utilization_percent: relationshipByAccount.get(a.id) ? 0 : projectionById.get(a.id)!.utilization_percent,
          } : {}),
        }
      : a);
  }
  const byId = new Map(positions.filter((p): p is NonNullable<typeof p> => p !== null).map((p) => [p.account_id, p]));
  return accounts.map((a) => {
    const p = byId.get(a.id);
    if (a.type === "credit_card" && !p) {
      if (
        a.card_debt_minor !== undefined &&
        a.issuer_credit_balance_minor !== undefined &&
        a.cash_advance_pool_minor !== undefined &&
        a.available_credit_minor !== undefined &&
        a.utilization_percent !== undefined
      ) return a;
      throw new Error(`Credit-card accounting projection unavailable for account ${a.id}`);
    }
    if (!p) return a.type === "credit_card"
      ? { ...a, credit_relationship_id: relationshipByAccount.get(a.id) ?? null }
      : a;
    return {
      ...a,
      credit_relationship_id: relationshipByAccount.get(a.id) ?? null,
      credit_limit_minor: relationshipByAccount.get(a.id) ? null : p.credit_limit_minor,
      card_debt_minor: p.card_debt_minor,
      issuer_credit_balance_minor: p.issuer_credit_balance_minor,
      cash_advance_pool_minor: p.cash_advance_pool_minor,
      available_credit_minor: relationshipByAccount.get(a.id) ? 0 : p.available_credit_minor,
      utilization_percent: relationshipByAccount.get(a.id) ? 0 : p.utilization_percent,
    };
  });
}

/** Return only fields supplied by the shared database accounting projection. */
export function requireCreditCardAccounting(account: AccountRow): {
  cardDebtMinor: number;
  issuerCreditBalanceMinor: number;
  cashAdvancePoolMinor: number;
  availableCreditMinor: number;
  utilizationPercent: number;
} {
  if (account.type !== "credit_card") throw new Error("Credit-card accounting requested for a non-card account");
  const {
    card_debt_minor,
    issuer_credit_balance_minor,
    cash_advance_pool_minor,
    available_credit_minor,
    utilization_percent,
  } = account;
  if (
    card_debt_minor === undefined ||
    issuer_credit_balance_minor === undefined ||
    cash_advance_pool_minor === undefined ||
    available_credit_minor === undefined ||
    utilization_percent === undefined
  ) {
    throw new Error(`Credit-card accounting projection missing for account ${account.id}`);
  }
  return {
    cardDebtMinor: card_debt_minor,
    issuerCreditBalanceMinor: issuer_credit_balance_minor,
    cashAdvancePoolMinor: cash_advance_pool_minor,
    availableCreditMinor: available_credit_minor,
    utilizationPercent: utilization_percent,
  };
}

/**
 * Type-appropriate derived balance figures ONLY -- never a cross-account
 * aggregate. Phase 7 §8/§9: an account's balance is not Safe to Spend,
 * Budget Remaining, Goal Reserved, or any other cross-account concept;
 * `availableCreditMinor` is read from the shared credit-card accounting
 * projection, not independently recomputed by this query.
 */
export type AccountBalance =
  | { type: "bank" | "cash"; currency: string; balanceMinor: number }
  | {
      type: "credit_card";
      currency: string;
      creditLimitMinor: number;
      cardDebtMinor: number;
      availableCreditMinor: number;
      /** Refund-derived issuer credit, distinct from cash advances. */
      issuerCreditBalanceMinor: number;
      cashAdvancePoolMinor: number;
      utilizationPercent: number;
    }
  | { type: "investment"; currency: string; marketValueMinor: number }
  // EPFO: totalMinor is derived from the EPFO ledger (never from a cached
  // column on `accounts`). This mapper returns zero -- the real value
  // flows from the Phase 2 getNetWorth path (which calls getEpfoBalance
  // directly) and from the Phase 11 Spensa mapping. UI consumers that
  // need the real EPFO balance call getEpfoBalance via its ledger query.
  | { type: "epfo"; currency: string; totalMinor: number };

export interface CreditCardStatementSummary {
  accountId: string;
  accountName: string;
  currency: string;
  periodStart: string;
  periodEnd: string;
  statementDate: string;
  statementBalanceMinor: number;
  paymentDueDate: string | null;
}

/**
 * Sums expenses minus linked refunds credited to the card within an arbitrary,
 * caller-supplied date range (inclusive both ends, matching the period
 * convention documented on getCurrentStatementPeriod). Used both for "the
 * currently open cycle's balance so far" (getCreditCardStatementSummary)
 * and for a specific, already-closed historical cycle's frozen balance
 * (getCreditCardBillingStatus in creditCardPayment.ts) -- the single
 * canonical query so both never drift apart.
 */
export async function computeStatementBalanceForPeriod(
  ctx: AuthContext,
  accountId: string,
  periodStart: string,
  periodEnd: string,
): Promise<number> {
  const { data: txns, error: expenseError } = await ctx.supabase
    .from("transactions")
    .select("amount_minor")
    .eq("user_id", ctx.userId)
    .eq("account_id", accountId)
    .eq("type", "expense")
    .is("refund_event_id", null)
    .gte("occurred_at", periodStart + "T00:00:00+05:30")
    .lte("occurred_at", periodEnd + "T23:59:59+05:30")
    .is("deleted_at", null);
  if (expenseError) throw expenseError;
  const { data: refunds, error: refundError } = await ctx.supabase
    .from("transactions")
    .select("amount_minor")
    .eq("user_id", ctx.userId)
    .eq("account_id", accountId)
    .eq("type", "income")
    .not("refund_of_item_id", "is", null)
    .gte("occurred_at", periodStart + "T00:00:00+05:30")
    .lte("occurred_at", periodEnd + "T23:59:59+05:30")
    .is("deleted_at", null);
  if (refundError) throw refundError;
  return (txns ?? []).reduce((sum, t) => sum + Math.abs(t.amount_minor ?? 0), 0)
    - (refunds ?? []).reduce((sum, t) => sum + Math.abs(t.amount_minor ?? 0), 0);
}

/**
 * Computes the current (open, not-yet-closed) billing cycle for a credit
 * card account using its configured statement close day (falling back to
 * payment_due_day for legacy single-date accounts), then
 * sums expenses that have landed in that cycle so far. Returns null when
 * the card has no bill_due_day configured.
 *
 * This is deliberately the OPEN cycle's running total, not a frozen
 * "bill amount" for a closed cycle -- see getCreditCardBillingStatus in
 * creditCardPayment.ts for the most-recently-closed cycle's frozen bill
 * plus payment status.
 *
 * The returned shape retains the historical `statementDate` /
 * `periodStart` / `periodEnd` / `statementBalanceMinor` names for
 * backward-compat with callers that haven't been renamed yet; the
 * semantics map onto the configured billing model: statementDate IS the
 * next statement close date, period bounds are the open cycle's bounds
 * [cycleStart, cycleEnd), and paymentDueDate is the configured due date.
 */
export async function getCreditCardStatementSummary(
  ctx: AuthContext,
  accountId: string,
): Promise<CreditCardStatementSummary | null> {
  const account = await getAccountRow(ctx.supabase, ctx.userId, accountId);
  if (!account || account.type !== "credit_card") return null;

  const config = billingConfigFromAccount(account);
  if (!config) return null;

  // IST date: UTC+5:30. Using UTC date here causes a 5h30m drift window where
  // the wrong cycle is selected near midnight IST.
  const nowIST = new Date(Date.now() + 5.5 * 60 * 60 * 1000);
  const todayIso = nowIST.toISOString().slice(0, 10);

  let openStart: string;
  let openEndExclusive: string; // statement close date
  let paymentDueDate: string;

  if (config.statementCloseDay != null) {
    // Two-date model: cycle closes on statementCloseDay, payment due on billDueDay.
    const open = getCurrentStatementPeriod(todayIso, config.statementCloseDay);
    openStart = open.periodStart;
    openEndExclusive = open.statementDate;
    paymentDueDate = resolvePaymentDueDate(open.statementDate, config.billDueDay);
  } else {
    // Single-date model.
    const open = getCurrentBillCycle(todayIso, config.billDueDay);
    openStart = open.cycleStart;
    openEndExclusive = open.cycleEnd;
    paymentDueDate = open.cycleEnd;
  }

  const periodEndInclusive = subtractOneDay(openEndExclusive);
  const statementBalanceMinor = await computeStatementBalanceForPeriod(
    ctx,
    accountId,
    openStart,
    periodEndInclusive,
  );

  return {
    accountId,
    accountName: formatAccountDisplayName(account),
    currency: account.currency,
    periodStart: openStart,
    periodEnd: periodEndInclusive,
    statementDate: openEndExclusive,
    statementBalanceMinor,
    paymentDueDate,
  };
}

function subtractOneDay(iso: string): string {
  const [y, m, d] = iso.split("-").map(Number) as [number, number, number];
  const dt = new Date(Date.UTC(y, m - 1, d));
  dt.setUTCDate(dt.getUTCDate() - 1);
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, "0")}-${String(dt.getUTCDate()).padStart(2, "0")}`;
}

export async function getAccountBalance(
  ctx: AuthContext,
  accountId: string,
): Promise<AccountBalance | null> {
  const account = await getAccount(ctx, accountId);
  if (!account) return null;

  if (account.type === "credit_card") {
    const limit = account.credit_limit_minor ?? 0;
    const accounting = requireCreditCardAccounting(account);
    return {
      type: "credit_card",
      currency: account.currency,
      creditLimitMinor: limit,
      cardDebtMinor: accounting.cardDebtMinor,
      availableCreditMinor: accounting.availableCreditMinor,
      issuerCreditBalanceMinor: accounting.issuerCreditBalanceMinor,
      cashAdvancePoolMinor: accounting.cashAdvancePoolMinor,
      utilizationPercent: accounting.utilizationPercent,
    };
  }
  if (account.type === "investment") {
    return {
      type: "investment",
      currency: account.currency,
      marketValueMinor: account.market_value_minor ?? 0,
    };
  }
  if (account.type === "epfo") {
    return { type: "epfo", currency: account.currency, totalMinor: 0 };
  }
  return { type: account.type, currency: account.currency, balanceMinor: account.balance_minor };
}

