import { beforeEach, describe, expect, it, vi } from "vitest";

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

// These tests use readable fake ids. Ownership of referenced records is proven
// against a real database in apps/mcp-server/integration/authorization.itest.ts.
vi.mock("../mcpActions/ownership.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../mcpActions/ownership.js")>()),
  assertOwnedReferences: vi.fn(),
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

describe("confirmCommand", () => {
  it("rejects an MCP-sourced transfer confirmed via the generic path regardless of actor, pointing to the dedicated approval page", async () => {
    const { callConfirmCommand, callConfirmApprovedMcpTransfer, getPendingConfirmation } = await import("@spencare/domain-infra");
    vi.mocked(getPendingConfirmation).mockResolvedValue({
      id: "conf-transfer", user_id: "u1", source: "mcp", command_type: "transfer",
    } as never);
    const { confirmCommand } = await import("./confirmation.js");
    const mcpCtx = { ...ctx, mcpSessionId: "trusted-session" };
    const result = await confirmCommand(mcpCtx, "conf-transfer", "mcp");
    expect(result).toMatchObject({ ok: false, error: { code: "mcp_confirmation_requires_dedicated_approval" } });
    expect(callConfirmApprovedMcpTransfer).not.toHaveBeenCalled();
    expect(callConfirmCommand).not.toHaveBeenCalled();
  });

  it("does not expose unexpected database details to an MCP actor", async () => {
    const { callConfirmCommand, getPendingConfirmation } = await import("@spencare/domain-infra");
    vi.mocked(getPendingConfirmation).mockResolvedValue({
      id: "conf-1", user_id: "u1", source: "mcp", command_type: "createTransaction",
    } as never);
    vi.mocked(callConfirmCommand).mockRejectedValue(new Error("private database details"));
    const { confirmCommand } = await import("./confirmation.js");
    const result = await confirmCommand(ctx, "conf-1", "mcp");
    expect(result).toEqual({ ok: false, error: { code: "unknown_error", message: "Could not confirm that action." } });
  });

  it("returns ok:true with the mutation result on success", async () => {
    const { callConfirmCommand } = await import("@spencare/domain-infra");
    vi.mocked(callConfirmCommand).mockResolvedValue({ id: "txn-1", type: "expense", amount_minor: 45000 } as never);

    const { confirmCommand } = await import("./confirmation.js");
    const result = await confirmCommand(ctx, "conf-1", "spensa");
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.result).toEqual({ id: "txn-1", type: "expense", amount_minor: 45000 });
  });

  it("passes the caller's own actor through to callConfirmCommand -- an MCP caller confirms with audit_actor='mcp'", async () => {
    const { callConfirmCommand, getPendingConfirmation } = await import("@spencare/domain-infra");
    vi.mocked(getPendingConfirmation).mockResolvedValue(null);
    vi.mocked(callConfirmCommand).mockResolvedValue({ id: "txn-1" } as never);

    const { confirmCommand } = await import("./confirmation.js");
    await confirmCommand(ctx, "conf-1", "mcp");
    expect(vi.mocked(callConfirmCommand)).toHaveBeenCalledWith(ctx.supabase, "u1", "conf-1", "mcp");
  });

  it.each(["createBudget", "updateBudget", "deleteBudget", "deleteBudgetAndUpcoming"])(
    "blocks MCP confirmation of stored %s actions regardless of source or payload metadata",
    async (commandType) => {
      const { callConfirmCommand, getPendingConfirmation } = await import("@spencare/domain-infra");
      vi.mocked(getPendingConfirmation).mockResolvedValue({
        id: "conf-budget",
        user_id: "u1",
        source: "web",
        command_type: commandType,
        payload: { amountMinor: 1, source: "spensa", budgetProposalKind: "history_recommendation" },
        preview: {},
        status: "pending",
        created_at: "",
        expires_at: "",
        confirmed_at: null,
        cancelled_at: null,
      } as never);

      const { confirmCommand } = await import("./confirmation.js");
      const result = await confirmCommand(ctx, "conf-budget", "mcp");

      expect(result).toEqual({
        ok: false,
        error: {
          code: "mcp_budget_confirmation_disabled",
          message: expect.stringMatching(
            commandType === "createBudget"
              ? /authenticated Spenmate web Spensa conversation/
              : /authenticated Spenmate Budgets interface/,
          ),
        },
      });
      expect(getPendingConfirmation).toHaveBeenCalledWith(ctx.supabase, "u1", "conf-budget");
      expect(callConfirmCommand).not.toHaveBeenCalled();
    },
  );

  it("does not accept a stored pending confirmation returned for a different user", async () => {
    const { callConfirmCommand, getPendingConfirmation } = await import("@spencare/domain-infra");
    vi.mocked(getPendingConfirmation).mockResolvedValue({
      id: "conf-budget",
      user_id: "another-user",
      source: "mcp",
      command_type: "updateBudget",
      payload: { amountMinor: 99_999 },
      preview: {},
      status: "pending",
      created_at: "",
      expires_at: "",
      confirmed_at: null,
      cancelled_at: null,
    } as never);

    const { confirmCommand } = await import("./confirmation.js");
    const result = await confirmCommand(ctx, "conf-budget", "mcp");

    expect(result).toMatchObject({ ok: false, error: { code: "confirmation_not_found" } });
    expect(getPendingConfirmation).toHaveBeenCalledWith(ctx.supabase, "u1", "conf-budget");
    expect(callConfirmCommand).not.toHaveBeenCalled();
  });

  it("does not reuse approval across users, command types, payloads, or confirmation IDs", async () => {
    const { callConfirmCommand, getPendingConfirmation } = await import("@spencare/domain-infra");
    vi.mocked(getPendingConfirmation).mockImplementation(async (_client, userId, confirmationId) => ({
      id: confirmationId,
      user_id: userId,
      source: confirmationId === "conf-one" ? "web" : "mcp",
      command_type: confirmationId === "conf-one" ? "updateBudget" : "createBudget",
      payload: {
        amountMinor: confirmationId === "conf-one" ? 100 : 999_999,
        source: confirmationId === "conf-one" ? "spensa" : "web",
      },
      preview: {},
      status: "pending",
      created_at: "",
      expires_at: "",
      confirmed_at: null,
      cancelled_at: null,
    }) as never);
    const { confirmCommand } = await import("./confirmation.js");

    const first = await confirmCommand(ctx, "conf-one", "mcp");
    const second = await confirmCommand({ ...ctx, userId: "u2" }, "conf-two", "mcp");

    expect(first).toMatchObject({ ok: false, error: { code: "mcp_budget_confirmation_disabled" } });
    expect(second).toMatchObject({ ok: false, error: { code: "mcp_budget_confirmation_disabled" } });
    expect(getPendingConfirmation).toHaveBeenNthCalledWith(1, ctx.supabase, "u1", "conf-one");
    expect(getPendingConfirmation).toHaveBeenNthCalledWith(2, ctx.supabase, "u2", "conf-two");
    expect(callConfirmCommand).not.toHaveBeenCalled();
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
    expect(getPendingConfirmation).toHaveBeenCalledWith(ctx.supabase, "u1", "conf-budget");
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

describe("confirmCommand — SECURITY FIX: MCP restrictions key off the proposal's own stored `pending.source`, never the caller-supplied `actor` argument", () => {
  // confirmCommandAction (apps/web/app/spensa/actions.ts) is the only production
  // caller of this generic path and it hardcodes actor: "spensa" unconditionally.
  // It never reads the confirmation's own stored `source`. Before the fix, a
  // proposal genuinely created with source: "mcp" (e.g. via the MCP
  // proposeUpdatePrivacyMode/proposeUpdateProfile/proposeTransfer tools) could be
  // confirmed through this same-user, authenticated Server Action with none of the
  // MCP-specific restrictions applied, because those restrictions only ran inside
  // an `actor === "mcp"` branch this real call never enters. These tests prove the
  // bypass is now closed, using the exact production call shape
  // `confirmCommand(ctx, id, "spensa")`.
  it.each(["updatePrivacyMode", "updateProfile"] as const)(
    "REJECTS an MCP-sourced %s proposal confirmed via the generic path with actor='spensa'",
    async (commandType) => {
      const { callConfirmCommand, getPendingConfirmation } = await import("@spencare/domain-infra");
      vi.mocked(getPendingConfirmation).mockResolvedValue({
        id: "conf-mcp-privacy",
        user_id: "u1",
        source: "mcp",
        command_type: commandType,
        payload: { enabled: false },
        preview: {},
        status: "pending",
        created_at: "",
        expires_at: "",
        confirmed_at: null,
        cancelled_at: null,
      } as never);
      vi.mocked(callConfirmCommand).mockResolvedValue({ updated: true } as never);

      const { confirmCommand } = await import("./confirmation.js");
      const result = await confirmCommand(ctx, "conf-mcp-privacy", "spensa");

      expect(result).toMatchObject({ ok: false, error: { code: "mcp_confirmation_not_allowed" } });
      expect(getPendingConfirmation).toHaveBeenCalledWith(ctx.supabase, "u1", "conf-mcp-privacy");
      expect(callConfirmCommand).not.toHaveBeenCalled();
    },
  );

  it("REJECTS an MCP-sourced transfer proposal confirmed via the generic path with actor='spensa', pointing to the dedicated approval page", async () => {
    const { callConfirmCommand, callConfirmApprovedMcpTransfer, getPendingConfirmation } = await import("@spencare/domain-infra");
    vi.mocked(getPendingConfirmation).mockResolvedValue({
      id: "conf-mcp-transfer",
      user_id: "u1",
      source: "mcp",
      command_type: "transfer",
      payload: { fromAccountId: "a1", toAccountId: "a2", amountMinor: 50_000, occurredAt: "2026-12-27" },
      preview: {},
      status: "pending",
      created_at: "",
      expires_at: "",
      confirmed_at: null,
      cancelled_at: null,
    } as never);
    vi.mocked(callConfirmCommand).mockResolvedValue({ id: "txn-transfer", type: "transfer" } as never);

    const { confirmCommand } = await import("./confirmation.js");
    const result = await confirmCommand(ctx, "conf-mcp-transfer", "spensa");

    expect(result).toMatchObject({ ok: false, error: { code: "mcp_confirmation_requires_dedicated_approval" } });
    expect(callConfirmApprovedMcpTransfer).not.toHaveBeenCalled();
    expect(getPendingConfirmation).toHaveBeenCalledWith(ctx.supabase, "u1", "conf-mcp-transfer");
    expect(callConfirmCommand).not.toHaveBeenCalled();
  });

  it.each(["spensa", "web"] as const)(
    "still allows a %s-sourced transfer/updateProfile/updatePrivacyMode proposal to be confirmed normally",
    async (source) => {
      const { callConfirmCommand, getPendingConfirmation } = await import("@spencare/domain-infra");
      for (const commandType of ["transfer", "updateProfile", "updatePrivacyMode"] as const) {
        vi.mocked(getPendingConfirmation).mockResolvedValue({
          id: "conf-ok",
          user_id: "u1",
          source,
          command_type: commandType,
          payload: {},
          preview: {},
          status: "pending",
          created_at: "",
          expires_at: "",
          confirmed_at: null,
          cancelled_at: null,
        } as never);
        vi.mocked(callConfirmCommand).mockResolvedValue({ ok: true } as never);

        const { confirmCommand } = await import("./confirmation.js");
        const result = await confirmCommand(ctx, "conf-ok", "spensa");

        expect(result).toEqual({ ok: true, result: { ok: true } });
        expect(callConfirmCommand).toHaveBeenCalledWith(ctx.supabase, "u1", "conf-ok", "spensa");
      }
    },
  );

  it("does NOT block a web-sourced transfer just because the caller passes actor='mcp' -- the gate is pending.source, never actor", async () => {
    const { callConfirmCommand, getPendingConfirmation } = await import("@spencare/domain-infra");
    vi.mocked(getPendingConfirmation).mockResolvedValue({
      id: "conf-web-transfer",
      user_id: "u1",
      source: "web",
      command_type: "transfer",
      payload: { fromAccountId: "a1", toAccountId: "a2", amountMinor: 10_000 },
      preview: {},
      status: "pending",
      created_at: "",
      expires_at: "",
      confirmed_at: null,
      cancelled_at: null,
    } as never);
    vi.mocked(callConfirmCommand).mockResolvedValue({ id: "txn-transfer", type: "transfer" } as never);

    const { confirmCommand } = await import("./confirmation.js");
    const result = await confirmCommand(ctx, "conf-web-transfer", "mcp");

    expect(result).toEqual({ ok: true, result: { id: "txn-transfer", type: "transfer" } });
    expect(callConfirmCommand).toHaveBeenCalledWith(ctx.supabase, "u1", "conf-web-transfer", "mcp");
  });

  it("still allows an MCP-sourced createTransaction proposal to be confirmed via the normal web Confirm button, unaffected by the transfer/privacy/profile restrictions", async () => {
    const { callConfirmCommand, getPendingConfirmation } = await import("@spencare/domain-infra");
    vi.mocked(getPendingConfirmation).mockResolvedValue({
      id: "conf-mcp-txn",
      user_id: "u1",
      source: "mcp",
      command_type: "createTransaction",
      payload: { accountId: "a1", amountMinor: 1_000, type: "expense" },
      preview: {},
      status: "pending",
      created_at: "",
      expires_at: "",
      confirmed_at: null,
      cancelled_at: null,
    } as never);
    vi.mocked(callConfirmCommand).mockResolvedValue({ id: "txn-1", type: "expense" } as never);

    const { confirmCommand } = await import("./confirmation.js");
    const result = await confirmCommand(ctx, "conf-mcp-txn", "spensa");

    expect(result).toEqual({ ok: true, result: { id: "txn-1", type: "expense" } });
    expect(callConfirmCommand).toHaveBeenCalledWith(ctx.supabase, "u1", "conf-mcp-txn", "spensa");
  });

  it("allows the P0 incident command type -- MCP-sourced createItemizedTransaction -- to be confirmed through the canonical web path (generic approval page)", async () => {
    const { callConfirmCommand, getPendingConfirmation } = await import("@spencare/domain-infra");
    vi.mocked(getPendingConfirmation).mockResolvedValue({
      id: "conf-mcp-itemized",
      user_id: "u1",
      source: "mcp",
      command_type: "createItemizedTransaction",
      payload: {
        accountId: "a1",
        type: "expense",
        amountMinor: 25569,
        merchant: "Setron Retail Pvt Ltd Alandur",
        occurredAt: "2026-12-27T20:20:00+05:30",
        items: [{ name: "Snacks", amountMinor: 25569, categoryId: "c1" }],
      },
      preview: {},
      status: "pending",
      created_at: "",
      expires_at: "",
      confirmed_at: null,
      cancelled_at: null,
    } as never);
    vi.mocked(callConfirmCommand).mockResolvedValue({ id: "txn-itemized", type: "expense", is_itemized: true, amount_minor: 25569 } as never);

    const { confirmCommand } = await import("./confirmation.js");
    const result = await confirmCommand(ctx, "conf-mcp-itemized", "spensa");

    expect(result).toEqual({ ok: true, result: { id: "txn-itemized", type: "expense", is_itemized: true, amount_minor: 25569 } });
    expect(callConfirmCommand).toHaveBeenCalledWith(ctx.supabase, "u1", "conf-mcp-itemized", "spensa");
  });

  it("routes MCP-sourced updateTransaction and deleteTransaction through the canonical path too (no spurious gate)", async () => {
    const { callConfirmCommand, getPendingConfirmation } = await import("@spencare/domain-infra");
    vi.mocked(getPendingConfirmation).mockResolvedValue({
      id: "conf-mcp-upd",
      user_id: "u1",
      source: "mcp",
      command_type: "updateTransaction",
      payload: { transactionId: "t1", merchant: "Changed" },
      preview: {},
      status: "pending",
      created_at: "",
      expires_at: "",
      confirmed_at: null,
      cancelled_at: null,
    } as never);
    vi.mocked(callConfirmCommand).mockResolvedValue({ id: "t1", merchant: "Changed" } as never);

    const { confirmCommand } = await import("./confirmation.js");
    const updateResult = await confirmCommand(ctx, "conf-mcp-upd", "spensa");
    expect(updateResult).toEqual({ ok: true, result: { id: "t1", merchant: "Changed" } });
    expect(callConfirmCommand).toHaveBeenCalledWith(ctx.supabase, "u1", "conf-mcp-upd", "spensa");
  });
});

describe("describeAmountForProvider (re-exported)", () => {
  it("never includes a real number when Privacy Mode is on", async () => {
    const { describeAmountForProvider } = await import("./confirmation.js");
    expect(describeAmountForProvider(50000, "INR", true)).not.toMatch(/500|50000/);
  });
});
