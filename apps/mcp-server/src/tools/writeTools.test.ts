import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";

vi.mock("@spencare/domain-application", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@spencare/domain-application")>();
  return {
    ...actual,
  containsSecret: () => false,
  listAccounts: vi.fn(),
  listCategories: vi.fn(),
  listGoals: vi.fn(),
  listBillPredictions: vi.fn(),
  listMcpSessions: vi.fn(),
  listCommitments: vi.fn(),
  getProfile: vi.fn(),
  getTransaction: vi.fn(),
  getTransactionItems: vi.fn(),
  getAccount: vi.fn(),
  getGoal: vi.fn(),

  getGoalContributionPlanById: vi.fn(),
  calculateNextOccurrence: vi.fn(),
  FREQUENCY_LABELS: {},
  getPlan: vi.fn(),
  proposeCommand: vi.fn(),
  confirmCommand: vi.fn(),
  cancelPendingCommand: vi.fn(),
  cancelMcpPendingCommand: vi.fn().mockResolvedValue(true),
  listBudgets: vi.fn().mockResolvedValue([]),
  completeGoal: { execute: vi.fn().mockResolvedValue({ ok: true, value: {} }) },
  deleteGoal: { execute: vi.fn().mockResolvedValue({ ok: true, value: undefined }) },
  deleteBill: { execute: vi.fn().mockResolvedValue({ ok: true, value: undefined }) },
  createVehicle: { execute: vi.fn().mockResolvedValue({ ok: true, value: { id: "v1" } }) },
  updateVehicle: { execute: vi.fn().mockResolvedValue({ ok: true, value: { id: "v1" } }) },
  deleteVehicle: { execute: vi.fn().mockResolvedValue({ ok: true, value: undefined }) },
  createFuelEntry: { execute: vi.fn().mockResolvedValue({ ok: true, value: { id: "fe1" } }) },
  updateFuelEntry: { execute: vi.fn().mockResolvedValue({ ok: true, value: { id: "fe1" } }) },
  deleteFuelEntry: { execute: vi.fn().mockResolvedValue({ ok: true, value: undefined }) },
  createVehicleExpense: { execute: vi.fn().mockResolvedValue({ ok: true, value: { id: "ve1" } }) },
  deleteVehicleExpense: { execute: vi.fn().mockResolvedValue({ ok: true, value: undefined }) },
  createMaintenanceRecord: { execute: vi.fn().mockResolvedValue({ ok: true, value: { id: "mr1" } }) },
  deleteMaintenanceRecord: { execute: vi.fn().mockResolvedValue({ ok: true, value: undefined }) },
  describeAmountForProvider: vi.fn(() => "INR 500"),
  logMcpScopeDenial: vi.fn(),
  };
});

function fakeServer() {
  const tools = new Map<string, (input: unknown) => Promise<{ content: { type: "text"; text: string }[]; isError?: boolean }>>();
  return {
    registerTool: (name: string, _config: unknown, callback: (input: unknown) => Promise<{ content: { type: "text"; text: string }[]; isError?: boolean }>) => {
      tools.set(name, callback);
    },
    call: async (name: string, input: unknown = {}) => {
      const cb = tools.get(name);
      if (!cb) throw new Error(`tool ${name} was not registered`);
      const result = await cb(input);
      return { ...result, data: JSON.parse(result.content[0]!.text) };
    },
  };
}

function ctxWithScopes(scopes: ("read" | "write")[]) {
  return { userId: "u1", email: "", supabase: {} as never, serviceRoleSupabase: {} as never, mcpSessionId: "s1", mcpClientName: "Claude Desktop", mcpScopes: scopes };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("registerWriteTools — scope enforcement", () => {
  it("a read-only session cannot call a write (propose) tool, and the denial is audited", async () => {
    const domainApp = await import("@spencare/domain-application");
    const { registerWriteTools } = await import("./writeTools.js");
    const server = fakeServer();
    registerWriteTools(server as never, ctxWithScopes(["read"]));

    const result = await server.call("proposeAddExpense", { kind: "expense", accountId: "8cad1f12-3b01-4a55-9aa9-3ce1fef58491", categoryId: "289f5e56-21a8-4ee0-865f-c02c11f4d874", amountMinor: 45000, occurredAt: "2026-09-05" });

    expect(result.isError).toBe(true);
    expect(result.data.code).toBe("INSUFFICIENT_SCOPE");
    expect(vi.mocked(domainApp.logMcpScopeDenial)).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ toolName: "proposeAddExpense", requiredScope: "write" }));
    expect(vi.mocked(domainApp.proposeCommand)).not.toHaveBeenCalled();
  });

});

describe("registerWriteTools — proposeAddExpense (write-scoped session)", () => {
  it("validates input, builds a preview, and calls proposeCommand with source='mcp' -- never mutating anything itself", async () => {
    const domainApp = await import("@spencare/domain-application");
    vi.mocked(domainApp.getProfile).mockResolvedValue({ privacy_mode_enabled: false } as never);
    vi.mocked(domainApp.listAccounts).mockResolvedValue([{ id: "8cad1f12-3b01-4a55-9aa9-3ce1fef58491", name: "HDFC Bank" }] as never);
    vi.mocked(domainApp.listCategories).mockResolvedValue([{ id: "289f5e56-21a8-4ee0-865f-c02c11f4d874", name: "Dining" }] as never);
    vi.mocked(domainApp.proposeCommand).mockResolvedValue({ confirmationId: "conf-1", summary: "Record...", fields: [], expiresAt: "2026-09-05T00:10:00Z" });

    const { registerWriteTools } = await import("./writeTools.js");
    const server = fakeServer();
    registerWriteTools(server as never, ctxWithScopes(["write"]));

    const result = await server.call("proposeAddExpense", { kind: "expense", accountId: "8cad1f12-3b01-4a55-9aa9-3ce1fef58491", categoryId: "289f5e56-21a8-4ee0-865f-c02c11f4d874", amountMinor: 45000, occurredAt: "2026-09-05" });

    expect(result.isError).toBeUndefined();
    expect(result.data.confirmationId).toBe("conf-1");
    expect(vi.mocked(domainApp.proposeCommand)).toHaveBeenCalledWith(
      expect.anything(),
      "mcp",
      "createTransaction",
      expect.objectContaining({ accountId: "8cad1f12-3b01-4a55-9aa9-3ce1fef58491", type: "expense" }),
      expect.objectContaining({ summary: expect.any(String) }),
    );
  });

  it("rejects invalid input via the shared Zod schema before ever calling proposeCommand", async () => {
    const domainApp = await import("@spencare/domain-application");
    const { registerWriteTools } = await import("./writeTools.js");
    const server = fakeServer();
    registerWriteTools(server as never, ctxWithScopes(["write"]));

    const result = await server.call("proposeAddExpense", { accountId: "a1" }); // missing required fields

    expect(result.isError).toBe(true);
    expect(result.data.code).toBe("VALIDATION_FAILED");
    expect(vi.mocked(domainApp.proposeCommand)).not.toHaveBeenCalled();
  });
});

describe("registerWriteTools — itemized expense", () => {
  it("preserves existing products and date when only the merchant is updated", async () => {
    const domain = await import("@spencare/domain-application");
    const { registerWriteTools } = await import("./writeTools.js");
    const transactionId = "11111111-1111-4111-8111-111111111111";
    const accountId = "8cad1f12-3b01-4a55-9aa9-3ce1fef58491";
    const categoryId = "289f5e56-21a8-4ee0-865f-c02c11f4d874";
    const itemId = "22222222-2222-4222-8222-222222222222";
    vi.mocked(domain.getProfile).mockResolvedValue({ privacy_mode_enabled: false } as never);
    vi.mocked(domain.getTransaction).mockResolvedValue({
      id: transactionId, is_itemized: true, account_id: accountId,
      amount_minor: 6000, currency: "INR", merchant: "Old store", occurred_at: "2026-12-01T10:00:00Z",
    } as never);
    vi.mocked(domain.getTransactionItems).mockResolvedValue([{
      id: itemId, item_name: "Milk", brand: "Amul", amount_minor: 6000, category_id: categoryId,
    }] as never);
    vi.mocked(domain.listAccounts).mockResolvedValue([{ id: accountId, name: "Bank", currency: "INR" }] as never);
    vi.mocked(domain.listCategories).mockResolvedValue([{ id: categoryId, name: "Groceries" }] as never);
    vi.mocked(domain.proposeCommand).mockResolvedValue({ confirmationId: "conf", summary: "Review", fields: [], expiresAt: "2026-12-01" });
    const server = fakeServer();
    registerWriteTools(server as never, ctxWithScopes(["write"]));
    const result = await server.call("proposeUpdateTransaction", { transactionId, merchant: "New store" });
    expect(result.isError).toBeUndefined();
    expect(domain.proposeCommand).toHaveBeenCalledWith(expect.anything(), "mcp", "updateTransaction",
      expect.objectContaining({
        merchant: "New store", amountMinor: 6000, occurredAt: "2026-12-01T10:00:00Z",
        items: [{ id: itemId, name: "Milk", brand: "Amul", amountMinor: 6000, categoryId }],
      }), expect.anything());
    expect(domain.confirmCommand).not.toHaveBeenCalled();
  });

  it("proposes replacement items with a recalculated total and preserved IDs", async () => {
    const domain = await import("@spencare/domain-application");
    const { registerWriteTools } = await import("./writeTools.js");
    const transactionId = "11111111-1111-4111-8111-111111111111";
    const accountId = "8cad1f12-3b01-4a55-9aa9-3ce1fef58491";
    const categoryId = "289f5e56-21a8-4ee0-865f-c02c11f4d874";
    const itemId = "22222222-2222-4222-8222-222222222222";
    vi.mocked(domain.getProfile).mockResolvedValue({ privacy_mode_enabled: false } as never);
    vi.mocked(domain.getTransaction).mockResolvedValue({
      id: transactionId, is_itemized: true, account_id: accountId, currency: "USD",
      amount_minor: 6000, merchant: "Store", occurred_at: "2026-12-01T10:00:00Z",
    } as never);
    vi.mocked(domain.getTransactionItems).mockResolvedValue([]);
    vi.mocked(domain.listAccounts).mockResolvedValue([{ id: accountId, name: "Bank", currency: "USD" }] as never);
    vi.mocked(domain.listCategories).mockResolvedValue([{ id: categoryId, name: "Groceries" }] as never);
    vi.mocked(domain.proposeCommand).mockResolvedValue({ confirmationId: "conf", summary: "Review", fields: [], expiresAt: "2026-12-01" });
    const items = [
      { id: itemId, name: "Milk", amountMinor: 5000, categoryId },
      { name: "Bread", amountMinor: 2000, categoryId },
    ];
    const server = fakeServer();
    registerWriteTools(server as never, ctxWithScopes(["write"]));
    const result = await server.call("proposeUpdateTransaction", { transactionId, items });
    expect(result.isError).toBeUndefined();
    expect(domain.proposeCommand).toHaveBeenCalledWith(expect.anything(), "mcp", "updateTransaction",
      expect.objectContaining({ amountMinor: 7000, items }), expect.anything());
    expect(domain.describeAmountForProvider).toHaveBeenCalledWith(7000, "USD", false);
    expect(domain.confirmCommand).not.toHaveBeenCalled();
  });

  it("offers one categorized purchase as a pending proposal without confirming", async () => {
    const domain = await import("@spencare/domain-application");
    const { registerWriteTools } = await import("./writeTools.js");
    const accountId = "8cad1f12-3b01-4a55-9aa9-3ce1fef58491";
    const categoryId = "289f5e56-21a8-4ee0-865f-c02c11f4d874";
    vi.mocked(domain.getProfile).mockResolvedValue({ privacy_mode_enabled: false } as never);
    vi.mocked(domain.listAccounts).mockResolvedValue([{ id: accountId, name: "Bank", currency: "INR" }] as never);
    vi.mocked(domain.listCategories).mockResolvedValue([{ id: categoryId, name: "Groceries" }] as never);
    vi.mocked(domain.proposeCommand).mockResolvedValue({ confirmationId: "conf", summary: "Review", fields: [], expiresAt: "2026-12-01" });
    const server = fakeServer();
    registerWriteTools(server as never, ctxWithScopes(["write"]));
    const result = await server.call("proposeAddItemizedExpense", {
      kind: "expense", accountId, amountMinor: 10000, merchant: "Instamart", occurredAt: "2026-12-01",
      items: [{ name: "Milk", amountMinor: 6000, categoryId }, { name: "Tomatoes", amountMinor: 4000, categoryId }],
    });
    expect(result.isError).toBeUndefined();
    expect(vi.mocked(domain.proposeCommand)).toHaveBeenCalledWith(expect.anything(), "mcp", "createItemizedTransaction",
      expect.objectContaining({ amountMinor: 10000, items: expect.arrayContaining([expect.objectContaining({ name: "Milk" })]) }),
      expect.objectContaining({ fields: expect.arrayContaining([expect.objectContaining({ label: "1. Milk" })]) }));
    expect(vi.mocked(domain.confirmCommand)).not.toHaveBeenCalled();
  });
});

describe("registerWriteTools — proposeCreateAccount (identity preview fields)", () => {
  it("includes Institution and Last 4 digits preview fields for a bank account", async () => {
    const domainApp = await import("@spencare/domain-application");
    vi.mocked(domainApp.proposeCommand).mockResolvedValue({ confirmationId: "conf-1", summary: "Create...", fields: [], expiresAt: "2026-12-26T00:10:00Z" });

    const { registerWriteTools } = await import("./writeTools.js");
    const server = fakeServer();
    registerWriteTools(server as never, ctxWithScopes(["write"]));

    const result = await server.call("proposeCreateAccount", {
      type: "bank",
      name: "HDFC Savings",
      currency: "INR",
      balanceMinor: 500000,
      institution: "HDFC Bank",
      last4: "4242",
    });

    expect(result.isError).toBeUndefined();
    expect(vi.mocked(domainApp.proposeCommand)).toHaveBeenCalledWith(
      expect.anything(),
      "mcp",
      "createAccount",
      expect.objectContaining({ type: "bank", institution: "HDFC Bank", last4: "4242" }),
      expect.objectContaining({
        fields: expect.arrayContaining([
          { label: "Institution", value: "HDFC Bank" },
          { label: "Last 4 digits", value: "4242" },
        ]),
      }),
    );
  });

  it("includes Institution and Last 4 digits preview fields for a credit_card account", async () => {
    const domainApp = await import("@spencare/domain-application");
    vi.mocked(domainApp.proposeCommand).mockResolvedValue({ confirmationId: "conf-2", summary: "Create...", fields: [], expiresAt: "2026-12-26T00:10:00Z" });

    const { registerWriteTools } = await import("./writeTools.js");
    const server = fakeServer();
    registerWriteTools(server as never, ctxWithScopes(["write"]));

    const result = await server.call("proposeCreateAccount", {
      type: "credit_card",
      name: "ICICI Amazon Pay",
      currency: "INR",
      creditLimitMinor: 100000,
      creditUsedMinor: 25000,
      institution: "ICICI Bank",
      last4: "7777",
      cardNetwork: "visa",
    });

    expect(result.isError).toBeUndefined();
    expect(vi.mocked(domainApp.proposeCommand)).toHaveBeenCalledWith(
      expect.anything(),
      "mcp",
      "createAccount",
      expect.objectContaining({ type: "credit_card" }),
      expect.objectContaining({
        fields: expect.arrayContaining([
          { label: "Institution", value: "ICICI Bank" },
          { label: "Last 4 digits", value: "7777" },
          { label: "Card network", value: "visa" },
        ]),
      }),
    );
  });

  it.each(["cash", "investment", "epfo"] as const)("omits Institution/Last 4 digits preview fields for a %s account", async (type) => {
    const domainApp = await import("@spencare/domain-application");
    vi.mocked(domainApp.proposeCommand).mockResolvedValue({ confirmationId: "conf-3", summary: "Create...", fields: [], expiresAt: "2026-12-26T00:10:00Z" });

    const { registerWriteTools } = await import("./writeTools.js");
    const server = fakeServer();
    registerWriteTools(server as never, ctxWithScopes(["write"]));

    const extra = type === "investment" ? { marketValueMinor: 100000 } : { balanceMinor: 100000 };
    const result = await server.call("proposeCreateAccount", {
      type,
      name: `Test ${type} account`,
      currency: "INR",
      ...extra,
    });

    expect(result.isError).toBeUndefined();
    expect(vi.mocked(domainApp.proposeCommand)).toHaveBeenCalledWith(
      expect.anything(),
      "mcp",
      "createAccount",
      expect.anything(),
      expect.objectContaining({
        fields: expect.not.arrayContaining([expect.objectContaining({ label: "Institution" })]),
      }),
    );
    const call = vi.mocked(domainApp.proposeCommand).mock.calls[0]!;
    const preview = call[4] as { fields: { label: string }[] };
    expect(preview.fields.some((f) => f.label === "Institution" || f.label === "Last 4 digits")).toBe(false);
  });

  it("rejects a bank account proposal missing institution/last4 via the shared Zod schema before calling proposeCommand", async () => {
    const domainApp = await import("@spencare/domain-application");
    const { registerWriteTools } = await import("./writeTools.js");
    const server = fakeServer();
    registerWriteTools(server as never, ctxWithScopes(["write"]));

    const result = await server.call("proposeCreateAccount", { type: "bank", name: "No identity", currency: "INR" });

    expect(result.isError).toBe(true);
    expect(result.data.code).toBe("VALIDATION_FAILED");
    expect(vi.mocked(domainApp.proposeCommand)).not.toHaveBeenCalled();
  });
});

describe("registerWriteTools — budget tools enabled in MCP", () => {
  it("proposeRecommendedBudget calls proposeCommand when budgets are enabled", async () => {
    const domainApp = await import("@spencare/domain-application");
    vi.mocked(domainApp.proposeCommand).mockResolvedValue({
      confirmationId: "budget-conf", summary: "Create budget", fields: [], expiresAt: "2999-01-01T00:00:00Z",
    } as never);
    vi.mocked(domainApp.listBudgets as ReturnType<typeof vi.fn>).mockResolvedValue([]);
    const { registerWriteTools } = await import("./writeTools.js");
    const server = fakeServer();
    registerWriteTools(server as never, ctxWithScopes(["write"]));

    const result = await server.call("proposeRecommendedBudget", {
      categoryId: "289f5e56-21a8-4ee0-865f-c02c11f4d874",
    });

    expect(result.isError).toBeUndefined();
    expect(vi.mocked(domainApp.proposeCommand)).toHaveBeenCalled();
  });

  it("proposeUpdateBudget stages a budget limit change", async () => {
    const domainApp = await import("@spencare/domain-application");
    vi.mocked(domainApp.proposeCommand).mockResolvedValue({
      confirmationId: "budget-conf", summary: "Update budget", fields: [], expiresAt: "2999-01-01T00:00:00Z",
    } as never);
    const { registerWriteTools } = await import("./writeTools.js");
    const server = fakeServer();
    registerWriteTools(server as never, ctxWithScopes(["write"]));

    const result = await server.call("proposeUpdateBudget", {
      budgetId: "289f5e56-21a8-4ee0-865f-c02c11f4d874",
      amountMinor: 50000,
    });

    expect(result.isError).toBeUndefined();
    expect(vi.mocked(domainApp.proposeCommand)).toHaveBeenCalledWith(
      expect.anything(), "mcp", "updateBudget",
      expect.objectContaining({ budgetId: "289f5e56-21a8-4ee0-865f-c02c11f4d874", amountMinor: 50000 }),
      expect.anything(),
    );
  });

  it("proposeDeleteBudget stages budget deletion", async () => {
    const domainApp = await import("@spencare/domain-application");
    vi.mocked(domainApp.proposeCommand).mockResolvedValue({
      confirmationId: "budget-conf", summary: "Delete budget", fields: [], expiresAt: "2999-01-01T00:00:00Z",
    } as never);
    const { registerWriteTools } = await import("./writeTools.js");
    const server = fakeServer();
    registerWriteTools(server as never, ctxWithScopes(["write"]));

    const result = await server.call("proposeDeleteBudget", {
      budgetId: "289f5e56-21a8-4ee0-865f-c02c11f4d874",
    });

    expect(result.isError).toBeUndefined();
    expect(vi.mocked(domainApp.proposeCommand)).toHaveBeenCalledWith(
      expect.anything(), "mcp", "deleteBudget",
      expect.objectContaining({ budgetId: "289f5e56-21a8-4ee0-865f-c02c11f4d874" }),
      expect.anything(),
    );
  });

  it("does not register the former arbitrary-amount create proposal tool", async () => {
    const { registerWriteTools } = await import("./writeTools.js");
    const server = fakeServer();
    registerWriteTools(server as never, ctxWithScopes(["write"]));

    await expect(
      server.call("proposeCreateBudget", {
        categoryId: "289f5e56-21a8-4ee0-865f-c02c11f4d874",
        amountMinor: 1,
        periodStart: "2026-11-01",
      }),
    ).rejects.toThrow("tool proposeCreateBudget was not registered");
  });
});
describe("registerWriteTools — refund-event deletion", () => {
  it("proposes the established refund reversal workflow instead of deleting its ledger row", async () => {
    const domain = await import("@spencare/domain-application");
    vi.mocked(domain.getTransaction).mockResolvedValue({
      id: "11111111-1111-4111-8111-111111111111",
      refund_event_id: "refund-event",
      merchant: "Instamart",
      item_name: null,
      occurred_at: "2026-12-01T10:00:00Z",
    } as never);
    vi.mocked(domain.proposeCommand).mockResolvedValue({
      confirmationId: "confirmation",
      summary: "Reverse refund",
      fields: [],
      expiresAt: "2026-12-01T11:00:00Z",
    });
    const { registerWriteTools } = await import("./writeTools.js");
    const server = fakeServer();
    registerWriteTools(server as never, ctxWithScopes(["write"]));

    const result = await server.call("proposeDeleteTransaction", { transactionId: "11111111-1111-4111-8111-111111111111" });

    expect(result.isError).toBeUndefined();
    expect(vi.mocked(domain.proposeCommand)).toHaveBeenCalledWith(
      expect.anything(),
      "mcp",
      "reverseRefund",
      expect.objectContaining({ refundId: "refund-event" }),
      expect.objectContaining({ summary: expect.stringContaining("Reverse refund") }),
    );
  });
});


describe("registerWriteTools — financial Plan propose tools (Gate 11, write-scoped session)", () => {
  it("proposeCreatePlan validates input, builds a preview, and calls proposeCommand with source='mcp' and commandType='createPlan' -- never mutating anything itself", async () => {
    const domainApp = await import("@spencare/domain-application");
    vi.mocked(domainApp.proposeCommand).mockResolvedValue({ confirmationId: "conf-1", summary: "Create...", fields: [], expiresAt: "2026-09-05T00:10:00Z" });

    const { registerWriteTools } = await import("./writeTools.js");
    const server = fakeServer();
    registerWriteTools(server as never, ctxWithScopes(["write"]));

    const result = await server.call("proposeCreatePlan", { name: "Thailand Trip", baseCurrency: "INR" });

    expect(result.isError).toBeUndefined();
    expect(result.data.confirmationId).toBe("conf-1");
    expect(vi.mocked(domainApp.proposeCommand)).toHaveBeenCalledWith(
      expect.anything(),
      "mcp",
      "createPlan",
      expect.objectContaining({ name: "Thailand Trip", baseCurrency: "INR" }),
      expect.objectContaining({ summary: expect.any(String) }),
    );
  });

  it("proposeCreatePlan rejects invalid input via the shared Zod schema before ever calling proposeCommand", async () => {
    const domainApp = await import("@spencare/domain-application");
    const { registerWriteTools } = await import("./writeTools.js");
    const server = fakeServer();
    registerWriteTools(server as never, ctxWithScopes(["write"]));

    const result = await server.call("proposeCreatePlan", { baseCurrency: "INR" }); // missing required name

    expect(result.isError).toBe(true);
    expect(vi.mocked(domainApp.proposeCommand)).not.toHaveBeenCalled();
  });

  it("proposeUpdatePlanStatus calls proposeCommand with commandType='updatePlanStatus', never executing the transition itself", async () => {
    const domainApp = await import("@spencare/domain-application");
    vi.mocked(domainApp.getPlan).mockResolvedValue({ id: "plan-1", name: "Thailand Trip" } as never);
    vi.mocked(domainApp.proposeCommand).mockResolvedValue({ confirmationId: "conf-2", summary: "Move...", fields: [], expiresAt: "2026-09-05T00:10:00Z" });

    const { registerWriteTools } = await import("./writeTools.js");
    const server = fakeServer();
    registerWriteTools(server as never, ctxWithScopes(["write"]));

    const result = await server.call("proposeUpdatePlanStatus", { planId: "plan-1", targetStatus: "archived" });

    expect(result.isError).toBeUndefined();
    expect(vi.mocked(domainApp.proposeCommand)).toHaveBeenCalledWith(
      expect.anything(),
      "mcp",
      "updatePlanStatus",
      { planId: "plan-1", targetStatus: "archived" },
      expect.objectContaining({ summary: expect.any(String) }),
    );
  });

  it("proposeDeletePlan calls proposeCommand with commandType='deletePlan', never deleting anything itself", async () => {
    const domainApp = await import("@spencare/domain-application");
    vi.mocked(domainApp.getPlan).mockResolvedValue({ id: "plan-1", name: "Empty Draft" } as never);
    vi.mocked(domainApp.proposeCommand).mockResolvedValue({ confirmationId: "conf-3", summary: "Delete...", fields: [], expiresAt: "2026-09-05T00:10:00Z" });

    const { registerWriteTools } = await import("./writeTools.js");
    const server = fakeServer();
    registerWriteTools(server as never, ctxWithScopes(["write"]));

    const result = await server.call("proposeDeletePlan", { planId: "plan-1" });

    expect(result.isError).toBeUndefined();
    expect(vi.mocked(domainApp.proposeCommand)).toHaveBeenCalledWith(expect.anything(), "mcp", "deletePlan", { planId: "plan-1" }, expect.anything());
  });
  it("proposeUpdateTransactionPlan calls proposeCommand with commandType='setTransactionPlan', never touching the transaction's own amount/type/account", async () => {
    const domainApp = await import("@spencare/domain-application");
    const planId = "8cad1f12-3b01-4a55-9aa9-3ce1fef58491";
    const transactionId = "6a0f2b9a-1111-4a11-8b11-000000000001";
    vi.mocked(domainApp.getPlan).mockResolvedValue({ id: planId, name: "Thailand Trip" } as never);
    vi.mocked(domainApp.proposeCommand).mockResolvedValue({ confirmationId: "conf-5", summary: "Attach...", fields: [], expiresAt: "2026-09-05T00:10:00Z" });

    const { registerWriteTools } = await import("./writeTools.js");
    const server = fakeServer();
    registerWriteTools(server as never, ctxWithScopes(["write"]));

    const result = await server.call("proposeUpdateTransactionPlan", { transactionId, planId, planItemId: null });

    expect(result.isError).toBeUndefined();
    expect(vi.mocked(domainApp.proposeCommand)).toHaveBeenCalledWith(
      expect.anything(),
      "mcp",
      "setTransactionPlan",
      { transactionId, planId, planItemId: null },
      expect.anything(),
    );
  });

  it("a read-only session cannot call any financial Plan propose tool", async () => {
    const domainApp = await import("@spencare/domain-application");
    const { registerWriteTools } = await import("./writeTools.js");
    const server = fakeServer();
    registerWriteTools(server as never, ctxWithScopes(["read"]));

    const result = await server.call("proposeCreatePlan", { name: "Thailand Trip", baseCurrency: "INR" });

    expect(result.isError).toBe(true);
    expect(result.data.code).toBe("INSUFFICIENT_SCOPE");
    expect(vi.mocked(domainApp.proposeCommand)).not.toHaveBeenCalled();
  });
});

describe("registerWriteTools — proposeCreateBill (initialExpectedDate)", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("computes initialExpectedDate from today's date via the same predictNextOccurrence used by the direct web path", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-27T10:00:00Z"));
    const domainApp = await import("@spencare/domain-application");
    vi.mocked(domainApp.proposeCommand).mockResolvedValue({ confirmationId: "conf-1", summary: "Create...", fields: [], expiresAt: "2026-12-27T00:10:00Z" });

    const { registerWriteTools } = await import("./writeTools.js");
    const server = fakeServer();
    registerWriteTools(server as never, ctxWithScopes(["write"]));

    const result = await server.call("proposeCreateBill", {
      merchantPattern: "Netflix",
      recurrenceInterval: "monthly",
      expectedAmountMinor: 65000,
    });

    expect(result.isError).toBeUndefined();
    expect(vi.mocked(domainApp.proposeCommand)).toHaveBeenCalledWith(
      expect.anything(),
      "mcp",
      "createBill",
      expect.objectContaining({ merchantPattern: "Netflix", recurrenceInterval: "monthly", initialExpectedDate: "2027-01-27" }),
      expect.anything(),
    );
  });

  it("sends a null initialExpectedDate for an irregular bill, never fabricating a first occurrence", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-27T10:00:00Z"));
    const domainApp = await import("@spencare/domain-application");
    vi.mocked(domainApp.proposeCommand).mockResolvedValue({ confirmationId: "conf-2", summary: "Create...", fields: [], expiresAt: "2026-12-27T00:10:00Z" });

    const { registerWriteTools } = await import("./writeTools.js");
    const server = fakeServer();
    registerWriteTools(server as never, ctxWithScopes(["write"]));

    const result = await server.call("proposeCreateBill", {
      merchantPattern: "Electricity",
      recurrenceInterval: "irregular",
    });

    expect(result.isError).toBeUndefined();
    expect(vi.mocked(domainApp.proposeCommand)).toHaveBeenCalledWith(
      expect.anything(),
      "mcp",
      "createBill",
      expect.objectContaining({ merchantPattern: "Electricity", recurrenceInterval: "irregular", initialExpectedDate: null }),
      expect.anything(),
    );
  });
});

describe("registerWriteTools — cancelPendingAction", () => {
  it("calls cancelMcpPendingCommand (MCP-scoped) and never touches confirmCommand", async () => {
    const domainApp = await import("@spencare/domain-application");
    const { registerWriteTools } = await import("./writeTools.js");
    const server = fakeServer();
    registerWriteTools(server as never, ctxWithScopes(["write"]));

    vi.mocked(domainApp.cancelMcpPendingCommand as ReturnType<typeof vi.fn>).mockResolvedValue(true);
    const result = await server.call("cancelPendingAction", { confirmationId: "6a0f2b9a-1111-4a11-8b11-000000000001" });

    expect(vi.mocked(domainApp.cancelMcpPendingCommand as ReturnType<typeof vi.fn>)).toHaveBeenCalled();
    expect(vi.mocked(domainApp.confirmCommand)).not.toHaveBeenCalled();
    expect(result.data).toEqual({ cancelled: true });
  });
});

describe("registerWriteTools — no MCP confirmation authority", () => {
  it("does not register confirmPendingAction for any scope combination", async () => {
    const { registerWriteTools } = await import("./writeTools.js");
    const server = fakeServer();
    registerWriteTools(server as never, ctxWithScopes(["read", "write"]));
    await expect(
      server.call("confirmPendingAction", { confirmationId: "6a0f2b9a-1111-4a11-8b11-000000000001" }),
    ).rejects.toThrow(/not registered/);
  });
});
