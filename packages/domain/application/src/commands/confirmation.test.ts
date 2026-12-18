import { beforeEach, describe, expect, it, vi } from "vitest";
import { CONFIRMATION_COMMAND_TYPES } from "@spencare/validation";

const budgetMocks = vi.hoisted(() => ({
  currentBudgetPeriodStart: vi.fn(() => "2026-11-01"),
  getBudgetRecommendations: vi.fn(),
  listBudgets: vi.fn(),
}));

const budgetRecommendation = {
  categoryId: "289f5e56-21a8-4ee0-865f-c02c11f4d874",
  categoryName: "Dining",
  periodStart: "2026-11-01",
  eligible: true as const,
  averageSpendMinor: 20_000,
  suggestedLimitMinor: 20_000,
  months: [
    { periodStart: "2026-08-01", expenseMinor: 10_000, refundMinor: 0, spendMinor: 10_000, activityCount: 1 },
    { periodStart: "2026-09-01", expenseMinor: 20_000, refundMinor: 5_000, spendMinor: 15_000, activityCount: 2 },
    { periodStart: "2026-10-01", expenseMinor: 25_000, refundMinor: 0, spendMinor: 25_000, activityCount: 1 },
  ],
};

vi.mock("@spencare/domain-infra", () => ({
  proposeConfirmation: vi.fn(),
  callConfirmCommand: vi.fn(),
  callConfirmApprovedMcpTransfer: vi.fn(),
  cancelConfirmation: vi.fn(),
  mintMcpApproval: vi.fn(),
  executeMcpApproval: vi.fn(),
  cancelMcpProposal: vi.fn(),
  getPendingConfirmation: vi.fn(),
  getPlannedCommitment: vi.fn(),
  getMerchant: vi.fn(),
  getMerchantsByNormalizedNames: vi.fn().mockResolvedValue([]),
  getMerchantsByAliases: vi.fn().mockResolvedValue([]),
}));

vi.mock("../queries/budgetRecommendations.js", () => ({
  currentBudgetPeriodStart: budgetMocks.currentBudgetPeriodStart,
  getBudgetRecommendations: budgetMocks.getBudgetRecommendations,
}));

vi.mock("../queries/budgets.js", () => ({
  listBudgets: budgetMocks.listBudgets,
}));

const ctx = { userId: "u1", email: "a@b.com", supabase: {} as never, serviceRoleSupabase: {} as never };

beforeEach(() => {
  vi.clearAllMocks();
  budgetMocks.currentBudgetPeriodStart.mockReturnValue("2026-11-01");
  budgetMocks.getBudgetRecommendations.mockResolvedValue([budgetRecommendation]);
  budgetMocks.listBudgets.mockResolvedValue([]);
});

describe("proposeCommand — canonical confirmation cascade (Phase 18: relocated from packages/ai, one implementation shared by Spensa and MCP)", () => {
  it("includes an exact merchant match in an MCP commitment proposal", async () => {
    const infra = await import("@spencare/domain-infra");
    const merchant = { id: "fibe", user_id: null, canonical_name: "Fibe", normalized_name: "fibe",
      aliases: ["fibe loan emi"], verification_status: "curated", website_domain: "fibe.in" };
    vi.mocked(infra.getMerchantsByAliases).mockResolvedValue([merchant as never]);
    vi.mocked(infra.getMerchant).mockResolvedValue(merchant as never);
    vi.mocked(infra.proposeConfirmation).mockResolvedValue({ id: "proposal", expires_at: "" } as never);
    const { proposeCommand } = await import("./confirmation.js");
    await proposeCommand(ctx, "mcp", "createCommitment", { name: "Fibe Loan EMI", amountMinor: 10000 },
      { summary: "Create", fields: [] });
    expect(infra.proposeConfirmation).toHaveBeenCalledWith(ctx.supabase, "u1", expect.objectContaining({
      payload: expect.objectContaining({ merchantIdentityId: "fibe", amountMinor: 10000 }),
      preview: expect.objectContaining({ fields: expect.arrayContaining([{ label: "Merchant", value: "Fibe" }]) }),
    }));
  });

  it("preserves omitted merchant fields on a linked MCP update", async () => {
    const infra = await import("@spencare/domain-infra");
    vi.mocked(infra.getPlannedCommitment).mockResolvedValue({ id: "commitment", name: "Family insurance",
      merchant_identity_id: "star-health" } as never);
    vi.mocked(infra.getMerchant).mockResolvedValue({ id: "star-health", canonical_name: "Star Health" } as never);
    vi.mocked(infra.proposeConfirmation).mockResolvedValue({ id: "proposal", expires_at: "" } as never);
    const { proposeCommand } = await import("./confirmation.js");
    await proposeCommand(ctx, "mcp", "updateCommitment", { commitmentId: "commitment", notes: "Only notes" },
      { summary: "Update", fields: [] });
    const written = vi.mocked(infra.proposeConfirmation).mock.calls[0]![2];
    expect(written.payload).toEqual({ commitmentId: "commitment", notes: "Only notes" });
  });

  it("inserts a pending_confirmations row via the caller's own RLS-scoped client, never a service-role bypass", async () => {
    const { proposeConfirmation } = await import("@spencare/domain-infra");
    vi.mocked(proposeConfirmation).mockResolvedValue({
      id: "conf-1",
      user_id: "u1",
      source: "spensa",
      command_type: "createTransaction",
      payload: {},
      preview: {},
      status: "pending",
      created_at: "",
      expires_at: "2026-01-01T00:10:00Z",
      confirmed_at: null,
      cancelled_at: null,
    } as never);

    const { proposeCommand } = await import("./confirmation.js");
    const result = await proposeCommand(ctx, "spensa", "createTransaction", { accountId: "a1" }, { summary: "Record an expense", fields: [] });

    expect(result.confirmationId).toBe("conf-1");
    expect(vi.mocked(proposeConfirmation)).toHaveBeenCalledWith(
      ctx.supabase, // the user's OWN client, not serviceRoleSupabase
      "u1",
      expect.objectContaining({ source: "spensa", commandType: "createTransaction" }),
    );
  });

  it("passes the caller's own source through unchanged -- an MCP caller gets confirmation_source='mcp', never silently defaulted to 'spensa'", async () => {
    const { proposeConfirmation } = await import("@spencare/domain-infra");
    vi.mocked(proposeConfirmation).mockResolvedValue({
      id: "conf-2",
      user_id: "u1",
      source: "mcp",
      command_type: "createTransaction",
      payload: {},
      preview: {},
      status: "pending",
      created_at: "",
      expires_at: "",
      confirmed_at: null,
      cancelled_at: null,
    } as never);

    const { proposeCommand } = await import("./confirmation.js");
    await proposeCommand(ctx, "mcp", "createTransaction", { accountId: "a1" }, { summary: "Record an expense", fields: [] });

    expect(vi.mocked(proposeConfirmation)).toHaveBeenCalledWith(ctx.supabase, "u1", expect.objectContaining({ source: "mcp" }));
  });

  it("records the token-resolved MCP session on an MCP proposal", async () => {
    const { proposeConfirmation } = await import("@spencare/domain-infra");
    vi.mocked(proposeConfirmation).mockResolvedValue({ id: "proposal", expires_at: "" } as never);
    const { proposeCommand } = await import("./confirmation.js");
    const mcpCtx = { ...ctx, mcpSessionId: "trusted-session" };

    await proposeCommand(mcpCtx, "mcp", "createTransaction", { accountId: "a1" }, { summary: "Record", fields: [] });

    expect(vi.mocked(proposeConfirmation)).toHaveBeenCalledWith(
      ctx.supabase,
      "u1",
      expect.objectContaining({ source: "mcp", sessionId: "trusted-session" }),
    );
  });

  it("records no session for a non-MCP proposal", async () => {
    const { proposeConfirmation } = await import("@spencare/domain-infra");
    vi.mocked(proposeConfirmation).mockResolvedValue({ id: "proposal", expires_at: "" } as never);
    const { proposeCommand } = await import("./confirmation.js");

    await proposeCommand(ctx, "spensa", "createTransaction", { accountId: "a1" }, { summary: "Record", fields: [] });

    const written = vi.mocked(proposeConfirmation).mock.calls[0]![2];
    expect(written.sessionId).toBeUndefined();
  });

  it("rejects generic createBudget proposals so raw model amounts cannot bypass the recommendation builder", async () => {
    const { proposeConfirmation } = await import("@spencare/domain-infra");
    const { proposeCommand } = await import("./confirmation.js");

    await expect(
      proposeCommand(
      ctx,
      "spensa",
      "createBudget",
        { categoryId: budgetRecommendation.categoryId, amountMinor: 1, periodStart: "2026-11-01" },
        { summary: "Custom amount", fields: [] },
      ),
    ).rejects.toThrow(/proposeRecommendedBudgetCommand/);
    expect(vi.mocked(proposeConfirmation)).not.toHaveBeenCalled();
  });

  it.each(["updateBudget", "deleteBudget", "deleteBudgetAndUpcoming"] as const)(
    "rejects generic %s proposals regardless of forged provenance metadata",
    async (commandType) => {
      const { proposeConfirmation } = await import("@spencare/domain-infra");
      const { proposeCommand } = await import("./confirmation.js");

      await expect(
        proposeCommand(
          ctx,
          "mcp",
          commandType,
          {
            budgetId: "budget-1",
            amountMinor: 1,
            source: "web",
            budgetProposalKind: "history_recommendation",
          },
          { summary: "Forged budget action", fields: [] },
        ),
      ).rejects.toThrow(/authenticated Budgets interface/);
      expect(vi.mocked(proposeConfirmation)).not.toHaveBeenCalled();
    },
  );

  it("recomputes a recommended amount at the application boundary and ignores model-supplied amountMinor", async () => {
    const { proposeConfirmation } = await import("@spencare/domain-infra");
    vi.mocked(proposeConfirmation).mockResolvedValue({
      id: "budget-proposal",
      user_id: "u1",
      source: "spensa",
      command_type: "createBudget",
      payload: {},
      preview: {},
      status: "pending",
      created_at: "",
      expires_at: "2026-11-01T00:10:00Z",
      confirmed_at: null,
      cancelled_at: null,
    } as never);

    const { proposeRecommendedBudgetCommand } = await import("./confirmation.js");
    const result = await proposeRecommendedBudgetCommand(
      ctx,
      "spensa",
      {
        categoryId: budgetRecommendation.categoryId,
        periodStart: "2026-11-01",
        amountMinor: 1,
        source: "mcp",
        budgetProposalKind: "manual",
      },
      false,
    );

    expect(result.confirmationId).toBe("budget-proposal");
    expect(budgetMocks.getBudgetRecommendations).toHaveBeenCalledWith(ctx, "2026-11-01", {
      categoryId: budgetRecommendation.categoryId,
    });
    expect(vi.mocked(proposeConfirmation)).toHaveBeenCalledWith(
      ctx.supabase,
      "u1",
      expect.objectContaining({
        source: "spensa",
        commandType: "createBudget",
        payload: {
          categoryId: budgetRecommendation.categoryId,
          amountMinor: 20_000,
          periodStart: "2026-11-01",
          budgetProposalKind: "history_recommendation",
        },
        preview: expect.objectContaining({
          fields: expect.arrayContaining([
            expect.objectContaining({ label: "Method" }),
            expect.objectContaining({ label: "2026-09 net recorded spend" }),
          ]),
        }),
      }),
    );
  });

  it("does not create a pending budget proposal when history is insufficient, even if an amount is supplied", async () => {
    const { proposeConfirmation } = await import("@spencare/domain-infra");
    budgetMocks.getBudgetRecommendations.mockResolvedValue([
      { ...budgetRecommendation, eligible: false, reason: "insufficient_history", observedMonths: 2 },
    ]);
    const { proposeRecommendedBudgetCommand } = await import("./confirmation.js");

    await expect(
      proposeRecommendedBudgetCommand(
        ctx,
        "spensa",
        { categoryId: budgetRecommendation.categoryId, amountMinor: 99_999 },
        false,
      ),
    ).rejects.toThrow(/2 of the 3 completed months/);
    expect(vi.mocked(proposeConfirmation)).not.toHaveBeenCalled();
  });

  it("rejects an unsupported proposal source at the application boundary", async () => {
    const { proposeConfirmation } = await import("@spencare/domain-infra");
    const { proposeRecommendedBudgetCommand } = await import("./confirmation.js");

    await expect(
      proposeRecommendedBudgetCommand(ctx, "web" as never, { categoryId: budgetRecommendation.categoryId }, false),
    ).rejects.toThrow(/Unsupported source/);
    expect(vi.mocked(proposeConfirmation)).not.toHaveBeenCalled();
  });

  it("rejects MCP as a recommendation source even when amount and provenance fields are supplied", async () => {
    const { proposeConfirmation } = await import("@spencare/domain-infra");
    const { proposeRecommendedBudgetCommand } = await import("./confirmation.js");

    await expect(
      proposeRecommendedBudgetCommand(
        ctx,
        "mcp" as never,
        {
          categoryId: budgetRecommendation.categoryId,
          amountMinor: 1,
          source: "spensa",
          budgetProposalKind: "history_recommendation",
        },
        false,
      ),
    ).rejects.toThrow(/Unsupported source/);
    expect(vi.mocked(proposeConfirmation)).not.toHaveBeenCalled();
  });

});

const MCP_CONFIRM_REJECTION = {
  ok: false,
  error: {
    code: "mcp_confirmation_requires_user_approval",
    message:
      "MCP cannot confirm actions. Open the approval link in the authenticated Spencare interface to review and approve this proposal.",
  },
};

function storedProposal(overrides: Record<string, unknown> = {}) {
  return {
    id: "conf-1",
    user_id: "u1",
    source: "mcp",
    command_type: "transfer",
    payload: {},
    preview: {},
    status: "pending",
    created_at: "",
    expires_at: "2999-01-01T00:00:00Z",
    confirmed_at: null,
    cancelled_at: null,
    ...overrides,
  } as never;
}

describe("confirmCommand", () => {
  it.each([...CONFIRMATION_COMMAND_TYPES])(
    "rejects MCP confirmation of %s without reading a proposal or calling any RPC",
    async (commandType) => {
      const { callConfirmCommand, callConfirmApprovedMcpTransfer, getPendingConfirmation } = await import("@spencare/domain-infra");
      vi.mocked(getPendingConfirmation).mockResolvedValue(storedProposal({ command_type: commandType }));
      const { confirmCommand } = await import("./confirmation.js");

      const result = await confirmCommand(ctx, "conf-1", "mcp");

      expect(result).toEqual(MCP_CONFIRM_REJECTION);
      expect(getPendingConfirmation).not.toHaveBeenCalled();
      expect(callConfirmCommand).not.toHaveBeenCalled();
      expect(callConfirmApprovedMcpTransfer).not.toHaveBeenCalled();
    },
  );

  it("rejects MCP confirmation even for a transfer that already has a user approval", async () => {
    const { callConfirmCommand, callConfirmApprovedMcpTransfer, getPendingConfirmation } = await import("@spencare/domain-infra");
    vi.mocked(getPendingConfirmation).mockResolvedValue(
      storedProposal({ id: "conf-transfer", command_type: "transfer", status: "pending" }),
    );
    vi.mocked(callConfirmApprovedMcpTransfer).mockResolvedValue({ transferred: true });
    const { confirmCommand } = await import("./confirmation.js");
    const mcpCtx = { ...ctx, mcpSessionId: "trusted-session" };

    const result = await confirmCommand(mcpCtx, "conf-transfer", "mcp");

    expect(result).toEqual(MCP_CONFIRM_REJECTION);
    expect(getPendingConfirmation).not.toHaveBeenCalled();
    expect(callConfirmApprovedMcpTransfer).not.toHaveBeenCalled();
    expect(callConfirmCommand).not.toHaveBeenCalled();
  });

  it("rejects MCP confirmation of another user's proposal", async () => {
    const { callConfirmCommand, callConfirmApprovedMcpTransfer, getPendingConfirmation } = await import("@spencare/domain-infra");
    vi.mocked(getPendingConfirmation).mockResolvedValue(
      storedProposal({ user_id: "another-user", command_type: "updateBudget" }),
    );
    const { confirmCommand } = await import("./confirmation.js");

    const result = await confirmCommand(ctx, "conf-1", "mcp");

    expect(result).toEqual(MCP_CONFIRM_REJECTION);
    expect(getPendingConfirmation).not.toHaveBeenCalled();
    expect(callConfirmCommand).not.toHaveBeenCalled();
    expect(callConfirmApprovedMcpTransfer).not.toHaveBeenCalled();
  });

  it.each([
    ["missing", null],
    ["expired", storedProposal({ expires_at: "2000-01-01T00:00:00Z" })],
    ["already confirmed", storedProposal({ status: "confirmed", confirmed_at: "2026-01-01T00:00:00Z" })],
  ])("rejects MCP confirmation regardless of proposal state (%s)", async (_label, proposal) => {
    const { callConfirmCommand, callConfirmApprovedMcpTransfer, getPendingConfirmation } = await import("@spencare/domain-infra");
    vi.mocked(getPendingConfirmation).mockResolvedValue(proposal as never);
    const { confirmCommand } = await import("./confirmation.js");

    const result = await confirmCommand(ctx, "conf-1", "mcp");

    expect(result).toEqual(MCP_CONFIRM_REJECTION);
    expect(getPendingConfirmation).not.toHaveBeenCalled();
    expect(callConfirmCommand).not.toHaveBeenCalled();
    expect(callConfirmApprovedMcpTransfer).not.toHaveBeenCalled();
  });

  it("returns ok:true with the mutation result on success", async () => {
    const { callConfirmCommand } = await import("@spencare/domain-infra");
    vi.mocked(callConfirmCommand).mockResolvedValue({ id: "txn-1", type: "expense", amount_minor: 45000 } as never);

    const { confirmCommand } = await import("./confirmation.js");
    const result = await confirmCommand(ctx, "conf-1", "spensa");
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.result).toEqual({ id: "txn-1", type: "expense", amount_minor: 45000 });
  });

  it("passes the caller's own actor through to callConfirmCommand for an authenticated web caller", async () => {
    const { callConfirmCommand } = await import("@spencare/domain-infra");
    vi.mocked(callConfirmCommand).mockResolvedValue({ id: "txn-1" } as never);

    const { confirmCommand } = await import("./confirmation.js");
    await confirmCommand(ctx, "conf-1", "spensa");
    expect(vi.mocked(callConfirmCommand)).toHaveBeenCalledWith(ctx.supabase, "u1", "conf-1", "spensa");
  });

  it.each(["createBudget", "updateBudget", "deleteBudget", "deleteBudgetAndUpcoming"] as const)(
    "rejects MCP confirmation of stored %s actions regardless of source or payload metadata",
    async (commandType) => {
      const { callConfirmCommand, getPendingConfirmation } = await import("@spencare/domain-infra");
      vi.mocked(getPendingConfirmation).mockResolvedValue(
        storedProposal({
          id: "conf-budget",
          source: "web",
          command_type: commandType,
          payload: { amountMinor: 1, source: "spensa", budgetProposalKind: "history_recommendation" },
        }),
      );

      const { confirmCommand } = await import("./confirmation.js");
      const result = await confirmCommand(ctx, "conf-budget", "mcp");

      expect(result).toEqual(MCP_CONFIRM_REJECTION);
      expect(getPendingConfirmation).not.toHaveBeenCalled();
      expect(callConfirmCommand).not.toHaveBeenCalled();
    },
  );

  it("gives the same rejection for a foreign proposal as for a missing one -- no existence oracle", async () => {
    const { callConfirmCommand, getPendingConfirmation } = await import("@spencare/domain-infra");
    const { confirmCommand } = await import("./confirmation.js");

    vi.mocked(getPendingConfirmation).mockResolvedValue(storedProposal({ user_id: "another-user" }));
    const foreign = await confirmCommand(ctx, "conf-1", "mcp");

    vi.mocked(getPendingConfirmation).mockResolvedValue(null);
    const missing = await confirmCommand(ctx, "conf-1", "mcp");

    expect(foreign).toEqual(MCP_CONFIRM_REJECTION);
    expect(foreign).toEqual(missing);
    expect(getPendingConfirmation).not.toHaveBeenCalled();
    expect(callConfirmCommand).not.toHaveBeenCalled();
  });

  it("never reuses an approval: repeated MCP calls across users and confirmation IDs all reject", async () => {
    const { callConfirmCommand, callConfirmApprovedMcpTransfer, getPendingConfirmation } = await import("@spencare/domain-infra");
    const { confirmCommand } = await import("./confirmation.js");

    const first = await confirmCommand(ctx, "conf-one", "mcp");
    const second = await confirmCommand({ ...ctx, userId: "u2" }, "conf-two", "mcp");

    expect(first).toEqual(MCP_CONFIRM_REJECTION);
    expect(second).toEqual(MCP_CONFIRM_REJECTION);
    expect(getPendingConfirmation).not.toHaveBeenCalled();
    expect(callConfirmCommand).not.toHaveBeenCalled();
    expect(callConfirmApprovedMcpTransfer).not.toHaveBeenCalled();
  });

  it("keeps authenticated web confirmation of budget proposals intact", async () => {
    const { callConfirmCommand, getPendingConfirmation } = await import("@spencare/domain-infra");
    vi.mocked(callConfirmCommand).mockResolvedValue({ id: "budget-1", amount_minor: 20_000 } as never);
    vi.mocked(getPendingConfirmation).mockResolvedValue({
      id: "conf-budget",
      user_id: "u1",
      source: "spensa",
      command_type: "createBudget",
      payload: { amountMinor: 20_000, budgetProposalKind: "history_recommendation" },
      preview: {},
      status: "pending",
      created_at: "",
      expires_at: "",
      confirmed_at: null,
      cancelled_at: null,
    } as never);

    const { confirmCommand } = await import("./confirmation.js");
    const result = await confirmCommand(ctx, "conf-budget", "spensa");

    expect(result).toEqual({ ok: true, result: { id: "budget-1", amount_minor: 20_000 } });
    expect(getPendingConfirmation).not.toHaveBeenCalled();
    expect(callConfirmCommand).toHaveBeenCalledWith(ctx.supabase, "u1", "conf-budget", "spensa");
  });

  it("surfaces confirmation_expired as a clear, structured error, never a raw Postgres error", async () => {
    const { callConfirmCommand } = await import("@spencare/domain-infra");
    vi.mocked(callConfirmCommand).mockRejectedValue({ code: "P0001", message: "confirmation_expired", details: null, hint: null });

    const { confirmCommand } = await import("./confirmation.js");
    const result = await confirmCommand(ctx, "conf-1", "spensa");
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("confirmation_expired");
      expect(result.error.message).toMatch(/expired/i);
    }
  });

  it("surfaces confirmation_not_pending (double-confirmation) as a clear error", async () => {
    const { callConfirmCommand } = await import("@spencare/domain-infra");
    vi.mocked(callConfirmCommand).mockRejectedValue({ code: "P0001", message: "confirmation_not_pending" });

    const { confirmCommand } = await import("./confirmation.js");
    const result = await confirmCommand(ctx, "conf-1", "spensa");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("confirmation_not_pending");
  });
});

describe("executeApprovedMcpTransfer", () => {
  it("calls the approved-transfer RPC with the user's own client, confirmation ID and MCP session ID", async () => {
    const { callConfirmApprovedMcpTransfer } = await import("@spencare/domain-infra");
    vi.mocked(callConfirmApprovedMcpTransfer).mockResolvedValue({ transferred: true });
    const { executeApprovedMcpTransfer } = await import("./confirmation.js");

    const result = await executeApprovedMcpTransfer(ctx, "conf-transfer", "session-1");

    expect(result).toEqual({ transferred: true });
    expect(callConfirmApprovedMcpTransfer).toHaveBeenCalledWith(ctx.supabase, "conf-transfer", "session-1");
  });

  it("propagates approved-transfer RPC errors to the caller", async () => {
    const { callConfirmApprovedMcpTransfer } = await import("@spencare/domain-infra");
    vi.mocked(callConfirmApprovedMcpTransfer).mockRejectedValue(new Error("human_approval_expired"));
    const { executeApprovedMcpTransfer } = await import("./confirmation.js");

    await expect(executeApprovedMcpTransfer(ctx, "conf-transfer", "session-1")).rejects.toThrow(
      "human_approval_expired",
    );
  });
});

describe("MCP approval wrappers", () => {
  it("mints an approval through the caller's own client with the exact payload", async () => {
    const infra = await import("@spencare/domain-infra");
    vi.mocked(infra.mintMcpApproval).mockResolvedValue("2026-12-17T00:00:00Z");
    const { mintMcpApproval } = await import("./confirmation.js");

    const result = await mintMcpApproval(ctx, "conf-1", { amountMinor: 100 });

    expect(result).toBe("2026-12-17T00:00:00Z");
    expect(infra.mintMcpApproval).toHaveBeenCalledWith(ctx.supabase, "conf-1", { amountMinor: 100 });
  });

  it("executes an approval through ctx.supabase and returns the RPC result", async () => {
    const infra = await import("@spencare/domain-infra");
    vi.mocked(infra.executeMcpApproval).mockResolvedValue({ id: "txn-1" });
    const { executeMcpApproval } = await import("./confirmation.js");

    const result = await executeMcpApproval(ctx, "conf-1");

    expect(result).toEqual({ id: "txn-1" });
    expect(infra.executeMcpApproval).toHaveBeenCalledWith(ctx.supabase, "conf-1");
  });

  it("propagates execution errors instead of reporting success", async () => {
    const infra = await import("@spencare/domain-infra");
    vi.mocked(infra.executeMcpApproval).mockRejectedValue(new Error("human_approval_expired"));
    const { executeMcpApproval } = await import("./confirmation.js");

    await expect(executeMcpApproval(ctx, "conf-1")).rejects.toThrow("human_approval_expired");
  });

  it("cancels a proposal through ctx.supabase", async () => {
    const infra = await import("@spencare/domain-infra");
    vi.mocked(infra.cancelMcpProposal).mockResolvedValue(undefined);
    const { cancelMcpProposal } = await import("./confirmation.js");

    await cancelMcpProposal(ctx, "conf-1");

    expect(infra.cancelMcpProposal).toHaveBeenCalledWith(ctx.supabase, "conf-1");
  });
});

describe("describeAmountForProvider (re-exported)", () => {
  it("never includes a real number when Privacy Mode is on", async () => {
    const { describeAmountForProvider } = await import("./confirmation.js");
    expect(describeAmountForProvider(50000, "INR", true)).not.toMatch(/500|50000/);
  });
});
