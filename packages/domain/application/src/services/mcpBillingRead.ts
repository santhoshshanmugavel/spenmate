import type { AuthContext } from "../types.js";
import type { CreditCardObligation, ObligationStatus } from "./creditCardPayment.js";

/** Safe to surface as a fixed message; never includes account data or SQL. */
export class CreditCardBillingRefreshRequiredError extends Error {
  constructor() {
    super("Open Spenmate to refresh this card's billing before asking MCP again.");
    this.name = "CreditCardBillingRefreshRequiredError";
  }
}

function unavailable(): never {
  throw new CreditCardBillingRefreshRequiredError();
}

/** Read a session-bound, single-database-snapshot view; never mutate billing. */
export async function readTrustedMcpBilling(
  ctx: AuthContext,
  input: {
    accountId: string;
    statementDate: string;
    periodStart: string;
    periodEnd: string;
    dueDate: string;
    openStart: string;
    openEnd: string;
  },
): Promise<{ obligation: CreditCardObligation; openCycleBalanceMinor: number }> {
  const sessionId = "mcpSessionId" in ctx ? ctx.mcpSessionId : undefined;
  if (typeof sessionId !== "string" || !sessionId) return unavailable();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const response = await Promise.resolve((ctx.supabase as any).rpc("get_mcp_credit_card_billing_snapshot", {
    p_session_id: sessionId,
    p_account_id: input.accountId,
    p_statement_date: input.statementDate,
    p_period_start: input.periodStart,
    p_period_end: input.periodEnd,
    p_due_date: input.dueDate,
    p_open_start: input.openStart,
    p_open_end: input.openEnd,
  })).catch(() => null);
  if (!response) return unavailable();
  const { data: rawData, error } = response;
  const data = rawData as unknown as Record<string, unknown>;
  if (error || !data || typeof data !== "object" || Array.isArray(data)
      || data["available"] !== true || data["user_id"] !== ctx.userId
      || typeof data["open_cycle_balance_minor"] !== "number"
      || !Number.isSafeInteger(data["open_cycle_balance_minor"] as number)
      || (data["open_cycle_balance_minor"] as number) < 0
      || !data["obligation"] || typeof data["obligation"] !== "object" || Array.isArray(data["obligation"])) {
    return unavailable();
  }
  const row = data["obligation"] as Record<string, unknown>;
  if (
    typeof row.id !== "string" || row.account_id !== input.accountId
    || row.statement_date !== input.statementDate || row.period_start !== input.periodStart
    || row.period_end !== input.periodEnd || row.due_date !== input.dueDate
    || typeof row.statement_balance_minor !== "number" || !Number.isSafeInteger(row.statement_balance_minor)
    || typeof row.paid_minor !== "number" || !Number.isSafeInteger(row.paid_minor)
    || typeof row.adjustments_minor !== "number" || !Number.isSafeInteger(row.adjustments_minor)
    || typeof row.remaining_minor !== "number" || !Number.isSafeInteger(row.remaining_minor)
    || (row.status !== "unpaid" && row.status !== "partial" && row.status !== "paid")
  ) return unavailable();
  return {
    openCycleBalanceMinor: data.open_cycle_balance_minor,
    obligation: {
      id: row.id, accountId: input.accountId, statementDate: input.statementDate,
      periodStart: input.periodStart, periodEnd: input.periodEnd, dueDate: input.dueDate,
      statementBalanceMinor: row.statement_balance_minor, paidMinor: row.paid_minor,
      adjustmentsMinor: row.adjustments_minor, remainingMinor: row.remaining_minor,
      status: row.status as ObligationStatus, minimumAmountDueMinor: null,
    },
  };
}
