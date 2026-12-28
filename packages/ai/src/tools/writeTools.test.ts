import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthContext } from "@spencare/domain-application";
import { WRITE_TOOLS } from "./writeTools.js";

// Prompt 9 (Financial Identity Privacy) — QA cross-cutting regression.
//
// This file (`packages/ai/src/tools/writeTools.ts`) had no dedicated test
// file before this task. Its proposal-confirmation summaries for EXISTING
// accounts (goal contributions, expenses, income, bill payments) flow
// through orchestrator.ts's `serializeForProvider` as tool-call results, so
// any "•••• LAST4" suffix here reaches the AI provider exactly like a
// tool-result leak would. These tests assert the account identity shown in
// a proposal preview is the account's own name only, never the suffix
// `formatAccountDisplayName` appends for in-app display.

const { propose, accounts, goals } = vi.hoisted(() => ({
  propose: vi.fn(), accounts: vi.fn(), goals: vi.fn(),
}));
vi.mock("@spencare/domain-application", async (importOriginal) => ({
  ...await importOriginal<typeof import("@spencare/domain-application")>(),
  listAccounts: accounts,
  listGoals: goals,
  proposeCommand: propose,
}));

const accountId = "10000000-0000-4000-8000-000000000001";
const goalId = "30000000-0000-4000-8000-000000000001";
const ctx = {} as AuthContext;

const accountWithSuffix = {
  id: accountId,
  name: "HDFC Savings Account",
  institution: "HDFC Bank",
  last4: "8584",
  currency: "INR",
};

describe("WRITE_TOOLS — proposeGoalContribution (existing-account identity preview)", () => {
  beforeEach(() => {
    propose.mockClear();
    accounts.mockClear();
    goals.mockClear();
  });

  it("never includes the last4 suffix for an account that has one set", async () => {
    accounts.mockResolvedValue([accountWithSuffix]);
    goals.mockResolvedValue([{ id: goalId, name: "Emergency Fund" }]);
    propose.mockResolvedValue({ confirmationId: "conf-1" });

    const tool = WRITE_TOOLS.find((t) => t.definition.name === "proposeGoalContribution")!;
    await tool.execute({ ctx, privacyModeEnabled: false }, { goalId, accountId, amountMinor: 50000 });

    expect(propose).toHaveBeenCalledWith(
      ctx, "spensa", "addContribution", expect.anything(),
      expect.objectContaining({
        summary: expect.stringContaining("HDFC Savings Account"),
        fields: expect.arrayContaining([{ label: "From account", value: "HDFC Savings Account" }]),
      }),
    );
    const call = propose.mock.calls[0]!;
    const preview = call[4] as { summary: string; fields: { label: string; value: string }[] };
    expect(preview.summary).not.toContain("••••");
    expect(preview.summary).not.toContain("8584");
    for (const f of preview.fields) {
      expect(f.value).not.toContain("••••");
      expect(f.value).not.toContain("8584");
    }
  });

  it("falls back to the generic placeholder (no leak) when the account cannot be resolved", async () => {
    accounts.mockResolvedValue([]);
    goals.mockResolvedValue([{ id: goalId, name: "Emergency Fund" }]);
    propose.mockResolvedValue({ confirmationId: "conf-2" });

    const tool = WRITE_TOOLS.find((t) => t.definition.name === "proposeGoalContribution")!;
    await tool.execute({ ctx, privacyModeEnabled: false }, { goalId, accountId, amountMinor: 50000 });

    const call = propose.mock.calls[0]!;
    const preview = call[4] as { fields: { label: string; value: string }[] };
    expect(preview.fields.find((f) => f.label === "From account")?.value).toBe("the selected account");
  });
});
