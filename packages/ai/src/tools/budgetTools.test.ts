import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthContext } from "@spencare/domain-application";

const mocks = vi.hoisted(() => ({
  proposeRecommendedBudgetCommand: vi.fn(),
  proposeCommand: vi.fn(),
}));

vi.mock("@spencare/domain-application", () => ({
  calculateNextOccurrence: vi.fn(),
  FREQUENCY_LABELS: {},
  getGoalContributionPlanById: vi.fn(),
  listAccounts: vi.fn(),
  listCategories: vi.fn(),
  listGoals: vi.fn(),
  listBillPredictions: vi.fn(),
  proposeRecommendedBudgetCommand: mocks.proposeRecommendedBudgetCommand,
}));

vi.mock("../confirmation.js", () => ({
  proposeCommand: mocks.proposeCommand,
  describeAmountForProvider: vi.fn((amountMinor: number, _currency: string, privateMode: boolean) =>
    privateMode ? "an amount the user has chosen to keep private" : `INR ${amountMinor}`,
  ),
}));

const { WRITE_TOOLS } = await import("./writeTools.js");

function makeCtx(): AuthContext {
  return {
    userId: "user-a",
    email: "a@example.com",
    supabase: {} as AuthContext["supabase"],
    serviceRoleSupabase: {} as AuthContext["serviceRoleSupabase"],
  };
}

describe("proposeRecommendedBudget", () => {
  const categoryId = "289f5e56-21a8-4ee0-865f-c02c11f4d874";

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.proposeRecommendedBudgetCommand.mockResolvedValue({ confirmationId: "proposal-1" });
  });

  it("passes only category and period to the application proposal boundary", async () => {
    const tool = WRITE_TOOLS.find((candidate) => candidate.definition.name === "proposeRecommendedBudget")!;
    await tool.execute(
      { ctx: makeCtx(), privacyModeEnabled: false },
      {
        categoryId,
        periodStart: "2026-11-01",
        amountMinor: 1,
      },
    );

    expect(mocks.proposeRecommendedBudgetCommand).toHaveBeenCalledWith(
      expect.anything(),
      "spensa",
      { categoryId, periodStart: "2026-11-01" },
      false,
    );
    expect(mocks.proposeRecommendedBudgetCommand.mock.calls[0]?.[2]).not.toHaveProperty("amountMinor");
  });

  it("does not expose a raw-amount budget proposal tool to Spensa", () => {
    expect(WRITE_TOOLS.some((candidate) => candidate.definition.name === "proposeCreateBudget")).toBe(false);
  });
});
