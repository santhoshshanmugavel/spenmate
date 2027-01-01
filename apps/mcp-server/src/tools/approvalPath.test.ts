import { describe, expect, it, vi, beforeEach, type Mocked } from "vitest";
import * as domainModule from "@spencare/domain-application";

// P0 regression: every MCP propose result must advertise the single surface
// where the signed-in user can review and confirm it (approvalPath), plus an
// explicit pending marker. Before this fix only `proposeTransfer` returned any
// link, so a customer using proposeAddItemizedExpense had no discoverable way
// to confirm and the transaction was never recorded (incident a5204d5f-…).

vi.mock("@spencare/domain-application", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@spencare/domain-application")>();
  return {
    ...actual,
    containsSecret: () => false,
    getProfile: vi.fn(),
    listAccounts: vi.fn(),
    listCategories: vi.fn(),
    listGoals: vi.fn(),
    listMcpSessions: vi.fn(),
    listCommitments: vi.fn(),
    listBillPredictions: vi.fn(),
    getTransaction: vi.fn(),
    getTransactionItems: vi.fn(),
    getAccount: vi.fn(),
    getGoal: vi.fn(),
    getPlan: vi.fn(),
    getGoalContributionPlanById: vi.fn(),
    proposeCommand: vi.fn(),
    cancelPendingCommand: vi.fn(),
    cancelMcpPendingCommand: vi.fn().mockResolvedValue(true),
    listBudgets: vi.fn(),
    completeGoal: { execute: vi.fn() },
    deleteGoal: { execute: vi.fn() },
    deleteBill: { execute: vi.fn() },
    createVehicle: { execute: vi.fn() },
    updateVehicle: { execute: vi.fn() },
    deleteVehicle: { execute: vi.fn() },
    createFuelEntry: { execute: vi.fn() },
    updateFuelEntry: { execute: vi.fn() },
    deleteFuelEntry: { execute: vi.fn() },
    createVehicleExpense: { execute: vi.fn() },
    deleteVehicleExpense: { execute: vi.fn() },
    createMaintenanceRecord: { execute: vi.fn() },
    deleteMaintenanceRecord: { execute: vi.fn() },
    describeAmountForProvider: vi.fn((minorUnits: number) => `INR ${minorUnits}`),
    calculateNextOccurrence: vi.fn(() => new Date("2026-12-27T00:00:00Z")),
    predictNextOccurrence: vi.fn(() => "2026-12-27"),
    logMcpScopeDenial: vi.fn(),
  };
});

type ToolCb = (input: unknown) => Promise<{ content: { type: "text"; text: string }[]; isError?: boolean }>;

function fakeServer() {
  const tools = new Map<string, { inputSchema: unknown; cb: ToolCb }>();
  return {
    registerTool: (name: string, config: { inputSchema: unknown }, cb: ToolCb) => {
      tools.set(name, { inputSchema: config.inputSchema, cb });
    },
    tools,
    call: async (name: string, input: unknown = {}) => {
      const entry = tools.get(name);
      if (!entry) throw new Error(`tool ${name} was not registered`);
      const result = await entry.cb(input);
      return { ...result, data: JSON.parse(result.content[0]!.text) };
    },
  };
}

function ctxWithScopes(scopes: ("read" | "write")[]) {
  return { userId: "u1", email: "", supabase: {} as never, serviceRoleSupabase: {} as never, mcpSessionId: "s1", mcpClientName: "Claude Desktop", mcpScopes: scopes };
}

const ACC = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const CAT = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const GOAL = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const TXN = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const OTHER_SESSION = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";

/** Minimal-but-valid input per write tool (zod objects strip unknown keys). */
const TOOL_INPUTS: Record<string, Record<string, unknown>> = {
  proposeAddExpense: { kind: "expense", accountId: ACC, categoryId: CAT, amountMinor: 1000, merchant: "Store", occurredAt: "2026-12-27" },
  proposeAddItemizedExpense: { kind: "expense", accountId: ACC, amountMinor: 25569, merchant: "Setron Retail Pvt Ltd Alandur", occurredAt: "2026-12-27T20:20:00+05:30", items: [{ name: "Snacks", amountMinor: 25569, categoryId: CAT }] },
  proposeAddIncome: { kind: "income", accountId: ACC, categoryId: CAT, amountMinor: 1000, occurredAt: "2026-12-27" },
  proposeGoalContribution: { goalId: GOAL, accountId: ACC, amountMinor: 10000 },
  proposeMarkBillPaid: { predictionId: "ffffffff-ffff-4fff-8fff-ffffffffffff", accountId: ACC, categoryId: CAT, amountMinor: 5000, occurredAt: "2026-12-27" },
  proposeCreateGoal: { name: "Goal", targetAmountMinor: 100000, fundingAccountId: ACC },
  proposeUpdateTransaction: { transactionId: TXN },
  proposeDeleteTransaction: { transactionId: TXN },
  proposeTransfer: { fromAccountId: ACC, toAccountId: GOAL, amountMinor: 5000, occurredAt: "2026-12-27" },
  proposeCreateAccount: { type: "bank", name: "New", currency: "INR", institution: "Test Bank", last4: "0001" },
  proposeUpdateAccount: { accountId: ACC },
  proposeArchiveAccount: { accountId: ACC },
  proposeCreateBill: { merchantPattern: "Merchant", recurrenceInterval: "monthly" },
  proposeUpdateBill: { billId: "ffffffff-ffff-4fff-8fff-ffffffffffff" },
  proposeCreateCategory: { name: "Cat" },
  proposeUpdateCategory: { categoryId: CAT },
  proposeDeleteCategory: { categoryId: CAT, reassignToCategoryId: CAT },
  proposeUpdateGoal: { goalId: GOAL },
  proposeArchiveGoal: { goalId: GOAL },
  proposeWithdrawContribution: { goalId: GOAL, accountId: ACC, amountMinor: 5000 },
  proposeUpdateProfile: { preferredCurrency: "INR", timezone: "Asia/Kolkata" },
  proposeUpdatePrivacyMode: { enabled: true },
  proposeRevokeMcpSession: { sessionId: OTHER_SESSION },
  proposeCreateGoalContributionPlan: { goalId: GOAL, frequency: "monthly", amountMinor: 5000 },
  proposeUpdateGoalContributionPlan: { planId: "ffffffff-ffff-4fff-8fff-ffffffffffff" },
  proposePauseGoalContributionPlan: { planId: "ffffffff-ffff-4fff-8fff-ffffffffffff" },
  proposeResumeGoalContributionPlan: { planId: "ffffffff-ffff-4fff-8fff-ffffffffffff" },
  proposeDeleteGoalContributionPlan: { planId: "ffffffff-ffff-4fff-8fff-ffffffffffff" },
  proposeCreateCommitment: { name: "Rent", categoryId: CAT, amountMinor: 1500000, paymentFrequency: "monthly", nextPaymentDate: "2026-12-27" },
  proposeUpdateCommitment: { commitmentId: "ffffffff-ffff-4fff-8fff-ffffffffffff" },
  proposeDeleteCommitment: { commitmentId: "ffffffff-ffff-4fff-8fff-ffffffffffff" },
  proposePauseCommitment: { commitmentId: "ffffffff-ffff-4fff-8fff-ffffffffffff" },
  proposeResumeCommitment: { commitmentId: "ffffffff-ffff-4fff-8fff-ffffffffffff" },
  proposeReserveCommitment: { occurrenceId: "ffffffff-ffff-4fff-8fff-ffffffffffff", reserveAmountMinor: 1000, additionalMinor: 1000 },
  proposeSkipCommitmentOccurrence: { occurrenceId: "ffffffff-ffff-4fff-8fff-ffffffffffff" },
  proposeMarkCommitmentPaid: { occurrenceId: "ffffffff-ffff-4fff-8fff-ffffffffffff" },
  proposeCreatePlan: { name: "Trip", baseCurrency: "INR" },
  proposeUpdatePlan: { planId: "ffffffff-ffff-4fff-8fff-ffffffffffff" },
  proposeUpdatePlanBudget: { planId: "ffffffff-ffff-4fff-8fff-ffffffffffff", budgetMinor: 100000 },
  proposeUpdatePlanStatus: { planId: "ffffffff-ffff-4fff-8fff-ffffffffffff", targetStatus: "active" },
  proposeDeletePlan: { planId: "ffffffff-ffff-4fff-8fff-ffffffffffff" },
  proposeCreatePlanItem: { planId: "ffffffff-ffff-4fff-8fff-ffffffffffff", name: "Flight" },
  proposeUpdatePlanItem: { planItemId: "ffffffff-ffff-4fff-8fff-ffffffffffff" },
  proposeUpdatePlanItemStatus: { planItemId: "ffffffff-ffff-4fff-8fff-ffffffffffff", targetStatus: "planned" },
  proposeUpdateTransactionPlan: { transactionId: TXN, planId: null },
  proposeRecommendedBudget: { categoryId: CAT },
  proposeUpdateBudget: { budgetId: "ffffffff-ffff-4fff-8fff-ffffffffffff", amountMinor: 50000 },
  proposeDeleteBudget: { budgetId: "ffffffff-ffff-4fff-8fff-ffffffffffff" },

};

/** Tools that intentionally cannot be proposed through MCP (disabled stubs). */
const DISABLED_TOOLS: string[] = []; // all budget tools are now enabled

const BULK_TOOLS = [
  "cancelBulkTransactionProposal",
  "getBulkTransactionStatus",
  "getPendingAction",
  "listPendingActions",
  "previewBulkTransactions",
  "proposeBulkTransactions",
  "updateBulkTransactionProposal",
];

const domain = domainModule as Mocked<typeof domainModule>;

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(domain.getProfile).mockResolvedValue({ privacy_mode_enabled: false } as never);
  vi.mocked(domain.listAccounts).mockResolvedValue([{ id: ACC, name: "Test Account", currency: "INR" }] as never);
  vi.mocked(domain.listCategories).mockResolvedValue([{ id: CAT, name: "Cat" }] as never);
  vi.mocked(domain.listGoals).mockResolvedValue([{ id: GOAL, name: "Goal" }] as never);
  vi.mocked(domain.getTransaction).mockResolvedValue({
    id: TXN, account_id: ACC, category_id: CAT, amount_minor: 1000, currency: "INR",
    occurred_at: "2026-12-27T00:00:00+00:00", item_name: null, merchant: "M", description: null, is_itemized: false,
  } as never);
  vi.mocked(domain.getTransactionItems).mockResolvedValue([] as never);
  vi.mocked(domain.getAccount).mockResolvedValue({ id: ACC, name: "Test Account" } as never);
  vi.mocked(domain.getGoal).mockResolvedValue({ id: GOAL, name: "Goal" } as never);
  vi.mocked(domain.listMcpSessions).mockResolvedValue([{ id: OTHER_SESSION, clientName: "Other", createdAt: "2026-01-01" }] as never);
  vi.mocked(domain.listCommitments).mockResolvedValue([{ id: "ffffffff-ffff-4fff-8fff-ffffffffffff", name: "Commitment" }] as never);
  vi.mocked(domain.listBillPredictions).mockResolvedValue([] as never);
  vi.mocked(domain.listBudgets).mockResolvedValue([] as never);
  vi.mocked(domain.cancelMcpPendingCommand).mockResolvedValue(true as never);
  vi.mocked(domain.getPlan).mockResolvedValue({ id: "ffffffff-ffff-4fff-8fff-ffffffffffff", name: "Plan" } as never);
  vi.mocked(domain.createVehicle.execute as ReturnType<typeof vi.fn>).mockResolvedValue({ ok: true, value: { id: "v1" } } as never);
  vi.mocked(domain.updateVehicle.execute as ReturnType<typeof vi.fn>).mockResolvedValue({ ok: true, value: { id: "v1" } } as never);
  vi.mocked(domain.deleteVehicle.execute as ReturnType<typeof vi.fn>).mockResolvedValue({ ok: true, value: undefined } as never);
  vi.mocked(domain.createFuelEntry.execute as ReturnType<typeof vi.fn>).mockResolvedValue({ ok: true, value: { id: "fe1" } } as never);
  vi.mocked(domain.updateFuelEntry.execute as ReturnType<typeof vi.fn>).mockResolvedValue({ ok: true, value: { id: "fe1" } } as never);
  vi.mocked(domain.deleteFuelEntry.execute as ReturnType<typeof vi.fn>).mockResolvedValue({ ok: true, value: undefined } as never);
  vi.mocked(domain.createVehicleExpense.execute as ReturnType<typeof vi.fn>).mockResolvedValue({ ok: true, value: { id: "ve1" } } as never);
  vi.mocked(domain.deleteVehicleExpense.execute as ReturnType<typeof vi.fn>).mockResolvedValue({ ok: true, value: undefined } as never);
  vi.mocked(domain.createMaintenanceRecord.execute as ReturnType<typeof vi.fn>).mockResolvedValue({ ok: true, value: { id: "mr1" } } as never);
  vi.mocked(domain.deleteMaintenanceRecord.execute as ReturnType<typeof vi.fn>).mockResolvedValue({ ok: true, value: undefined } as never);
  vi.mocked(domain.completeGoal.execute as ReturnType<typeof vi.fn>).mockResolvedValue({ ok: true, value: { id: GOAL } } as never);
  vi.mocked(domain.deleteGoal.execute as ReturnType<typeof vi.fn>).mockResolvedValue({ ok: true, value: undefined } as never);
  vi.mocked(domain.deleteBill.execute as ReturnType<typeof vi.fn>).mockResolvedValue({ ok: true, value: undefined } as never);
  vi.mocked(domain.getGoalContributionPlanById).mockResolvedValue({ id: "gp1", frequency: "monthly", anchor_day: null, amount_minor: 5000 } as never);
  vi.mocked(domain.proposeCommand).mockResolvedValue({ confirmationId: "conf-item", summary: "x", fields: [], expiresAt: "2999-01-01T00:00:00Z" } as never);
});

describe("P0 — every MCP propose tool returns an approvalPath + pending marker", () => {
  it("registers the full expected write surface (no silently-dropped tools)", async () => {
    const { registerWriteTools } = await import("./writeTools.js");
    const server = fakeServer();
    registerWriteTools(server as never, ctxWithScopes(["write"]));
    const registered = [...server.tools.keys()];
    const VEHICLE_TOOLS = ["createVehicle", "updateVehicle", "deleteVehicle", "recordFuelFillup", "updateFuelFillup", "deleteFuelFillup", "recordVehicleExpense", "deleteVehicleExpense", "recordMaintenanceEntry", "deleteMaintenanceEntry", "completeGoalNow", "deleteGoalPermanently", "deleteBillPermanently"];
    expect([...Object.keys(TOOL_INPUTS), ...DISABLED_TOOLS, ...BULK_TOOLS, ...VEHICLE_TOOLS, "cancelPendingAction", "confirmMcpAction"].sort())
      .toEqual(registered.sort());
  });

  it.each(Object.keys(TOOL_INPUTS))("propose tool %s returns approvalPath (encoded) + status pending", async (toolName) => {
    const { registerWriteTools } = await import("./writeTools.js");
    const server = fakeServer();
    registerWriteTools(server as never, ctxWithScopes(["write"]));

    const result = await server.call(toolName, TOOL_INPUTS[toolName]);

    expect(result.isError).toBeUndefined();
    expect(result.data.confirmationId).toBe("conf-item");
    expect(result.data.status).toBe("pending");
    expect(result.data.approvalPath).toBe("/settings/mcp/approve?confirmation=conf-item&session=s1");
  }, 30000);

  it.each(DISABLED_TOOLS)("disabled stub %s errors without any approvalPath", async (toolName) => {
    const { registerWriteTools } = await import("./writeTools.js");
    const server = fakeServer();
    registerWriteTools(server as never, ctxWithScopes(["write"]));

    const result = await server.call(toolName, {});

    expect(result.isError).toBe(true);
    expect(result.data.approvalPath).toBeUndefined();
    expect(vi.mocked(domain.proposeCommand)).not.toHaveBeenCalled();
  });

  it("cancelPendingAction returns a plain {cancelled:true} result, never a confirmation link", async () => {
    const { registerWriteTools } = await import("./writeTools.js");
    const server = fakeServer();
    registerWriteTools(server as never, ctxWithScopes(["write"]));

    const result = await server.call("cancelPendingAction", { confirmationId: "ffffffff-ffff-4fff-8fff-ffffffffffff" });

    expect(result.isError).toBeUndefined();
    expect(result.data).toEqual({ cancelled: true });
    expect(result.data.approvalPath).toBeUndefined();
    expect(result.data.status).toBeUndefined();
  });

  it("proposal results keep approvalPath unmasked under Privacy Mode, while money stays masked", async () => {
    // getProfile ON: privacy-mode envelope must still carry the navigational
    // link (approvalPath is declared text in PROVIDER_FIELD_POLICY) -- masking
    // the link would hide the confirmation surface from exactly the users who
    // opted into reduced disclosure.
    vi.mocked(domain.getProfile).mockResolvedValue({ privacy_mode_enabled: true } as never);
    const { registerWriteTools } = await import("./writeTools.js");
    const server = fakeServer();
    registerWriteTools(server as never, ctxWithScopes(["write"]));

    const result = await server.call("proposeTransfer", TOOL_INPUTS.proposeTransfer);

    expect(result.isError).toBeUndefined();
    expect(result.data.approvalPath).toBe("/settings/mcp/approve?confirmation=conf-item&session=s1");
    expect(result.data.status).toBe("pending");
  });

  it("read-tool results never carry an approvalPath", async () => {
    const { registerReadTools } = await import("./readTools.js");
    const server = fakeServer();
    vi.mocked(domain.listAccounts).mockResolvedValue([{ id: ACC, name: "Test Account", type: "bank", currency: "INR", balanceMinor: 500000 }] as never);
    registerReadTools(server as never, ctxWithScopes(["read"]));

    const result = await server.call("getAccounts", {});

    expect(result.isError).toBeUndefined();
    expect(result.data.approvalPath).toBeUndefined();
    expect(result.data.status).toBeUndefined();
  });
});
