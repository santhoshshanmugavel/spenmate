import { describe, expect, it, vi } from "vitest";
import type { AuthContext } from "../types.js";
import { readTrustedMcpBilling } from "./mcpBillingRead.js";

const input = {
  accountId: "card", statementDate: "2026-12-10", periodStart: "2026-11-10",
  periodEnd: "2026-12-09", dueDate: "2026-12-20", openStart: "2026-12-10", openEnd: "2027-01-09",
};
const snapshot = {
  available: true, user_id: "user-1", open_cycle_balance_minor: 200,
  obligation: {
    id: "obligation", account_id: "card", statement_date: input.statementDate,
    period_start: input.periodStart, period_end: input.periodEnd, due_date: input.dueDate,
    statement_balance_minor: 1000, paid_minor: 300, adjustments_minor: 200,
    remaining_minor: 500, status: "partial",
  },
};

function makeContext(rpc: ReturnType<typeof vi.fn>, sessionId: string | undefined = "session-1"): AuthContext {
  return { userId: "user-1", email: "", supabase: { rpc }, serviceRoleSupabase: {}, mcpSessionId: sessionId } as unknown as AuthContext;
}

describe("readTrustedMcpBilling", () => {
  it("uses only the verified session and a database snapshot", async () => {
    const rpc = vi.fn().mockResolvedValue({ data: snapshot, error: null });
    const result = await readTrustedMcpBilling(makeContext(rpc), input);
    expect(result.obligation.remainingMinor).toBe(500);
    expect(rpc).toHaveBeenCalledWith("get_mcp_credit_card_billing_snapshot", {
      p_session_id: "session-1", p_account_id: "card", p_statement_date: input.statementDate,
      p_period_start: input.periodStart, p_period_end: input.periodEnd, p_due_date: input.dueDate,
      p_open_start: input.openStart, p_open_end: input.openEnd,
    });
  });

  it.each([
    { ...snapshot, available: false },
    { ...snapshot, user_id: "other-user" },
    { ...snapshot, obligation: { ...snapshot.obligation, account_id: "other-card" } },
    { ...snapshot, obligation: { ...snapshot.obligation, remaining_minor: Number.MAX_SAFE_INTEGER + 1 } },
  ])("fails closed for unavailable or untrusted snapshots", async (data) => {
    const rpc = vi.fn().mockResolvedValue({ data, error: null });
    await expect(readTrustedMcpBilling(makeContext(rpc), input))
      .rejects.toMatchObject({ name: "CreditCardBillingRefreshRequiredError" });
  });

  it("fails closed for database and transport errors or a missing MCP session", async () => {
    const failing = vi.fn().mockRejectedValue(new Error("private connection details"));
    await expect(readTrustedMcpBilling(makeContext(failing), input))
      .rejects.toMatchObject({ name: "CreditCardBillingRefreshRequiredError" });
    const unused = vi.fn();
    await expect(readTrustedMcpBilling(makeContext(unused, ""), input))
      .rejects.toMatchObject({ name: "CreditCardBillingRefreshRequiredError" });
    expect(unused).not.toHaveBeenCalled();
  });
});
