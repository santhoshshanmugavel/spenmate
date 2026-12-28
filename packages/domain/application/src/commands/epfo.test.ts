import { describe, expect, it, vi } from "vitest";
import type { AuthContext } from "../types.js";

vi.mock("@spencare/domain-infra", () => ({
  callCreateEpfoAccount: vi.fn(async (_client: unknown, userId: string, input: Record<string, unknown>) => ({
    id: "epfo-1",
    user_id: userId,
    type: "epfo",
    name: input.name as string,
    currency: input.currency as string,
    balance_minor: (input.openingBalanceMinor as number) ?? 0,
    credit_limit_minor: null,
    credit_used_minor: null,
    market_value_minor: null,
    is_archived: false,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
    institution: null,
    last4: null,
  card_network: null,
  })),
}));

const { createEpfoAccount } = await import("./epfo.js");

function makeCtx(userId = "user-a"): AuthContext {
  return {
    userId,
    email: "a@example.com",
    supabase: {} as AuthContext["supabase"],
    serviceRoleSupabase: {} as AuthContext["serviceRoleSupabase"],
  };
}

// ── createEpfoAccount — institution/last4-free by construction ───────────
// EPFO is a separate schema/command path from createAccount
// (packages/validation/src/epfo.ts has no institution/last4 fields at
// all) and must never be made to require them -- migration
// 20261225000002's own comment lists epfo alongside cash/investment as
// "account types that have no issuing institution". This locks in that
// contract at the command-execution layer.
describe("createEpfoAccount — never requires institution/last4", () => {
  it("creates a valid EPFO account without institution or last4 in the input or the returned row", async () => {
    const result = await createEpfoAccount.execute(makeCtx(), {
      name: "EPFO",
      currency: "INR",
      openingBalanceMinor: 100000,
      asOf: new Date().toISOString(),
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.type).toBe("epfo");
      expect(result.value.institution).toBeNull();
      expect(result.value.last4).toBeNull();
    }
  });
});
