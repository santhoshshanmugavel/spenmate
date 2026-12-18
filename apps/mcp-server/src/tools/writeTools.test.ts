import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@spencare/domain-application", () => ({
  listAccounts: vi.fn(),
  getProfile: vi.fn(),
  proposeCommand: vi.fn(),
  cancelMcpPendingCommand: vi.fn(),
  describeAmountForProvider: vi.fn(() => "INR 500"),
  logMcpScopeDenial: vi.fn(),
}));

function fakeServer() {
  const tools = new Map<
    string,
    (input: unknown) => Promise<{ content: { type: "text"; text: string }[]; isError?: boolean }>
  >();
  return {
    registerTool: (
      name: string,
      _config: unknown,
      callback: (input: unknown) => Promise<{
        content: { type: "text"; text: string }[];
        isError?: boolean;
      }>,
    ) => {
      tools.set(name, callback);
    },
    call: async (name: string, input: unknown = {}) => {
      const cb = tools.get(name);
      if (!cb) throw new Error(`tool ${name} was not registered`);
      const result = await cb(input);
      return { ...result, data: JSON.parse(result.content[0]!.text) };
    },
    names: () => [...tools.keys()].sort(),
  };
}

function ctxWithScopes(scopes: ("read" | "write")[]) {
  return {
    userId: "u1",
    email: "",
    supabase: {} as never,
    serviceRoleSupabase: {} as never,
    mcpSessionId: "s1",
    mcpClientName: "Claude Desktop",
    mcpScopes: scopes,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("registerWriteTools - proposal surface", () => {
  it("a read-only session cannot call proposeTransfer, and the denial is audited", async () => {
    const domainApp = await import("@spencare/domain-application");
    const { registerWriteTools } = await import("./writeTools.js");
    const server = fakeServer();
    registerWriteTools(server as never, ctxWithScopes(["read"]));

    const result = await server.call("proposeTransfer", {
      fromAccountId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      toAccountId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
      amountMinor: 100,
      occurredAt: "2026-12-11",
    });

    expect(result.isError).toBe(true);
    expect(result.data.code).toBe("INSUFFICIENT_SCOPE");
    expect(vi.mocked(domainApp.logMcpScopeDenial)).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ toolName: "proposeTransfer", requiredScope: "write" }),
    );
    expect(vi.mocked(domainApp.proposeCommand)).not.toHaveBeenCalled();
  });

  it("a write session can propose a transfer and gets a session-bound approval path", async () => {
    const domainApp = await import("@spencare/domain-application");
    vi.mocked(domainApp.listAccounts).mockResolvedValue([
      { id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", name: "Bank" },
      { id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", name: "Card" },
    ] as never);
    vi.mocked(domainApp.getProfile).mockResolvedValue({ privacy_mode_enabled: false } as never);
    vi.mocked(domainApp.proposeCommand).mockResolvedValue({
      confirmationId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
      summary: "Transfer",
      fields: [],
      expiresAt: "",
    });

    const { registerWriteTools } = await import("./writeTools.js");
    const server = fakeServer();
    registerWriteTools(server as never, ctxWithScopes(["write"]));

    const result = await server.call("proposeTransfer", {
      fromAccountId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      toAccountId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
      amountMinor: 100,
      occurredAt: "2026-12-11",
    });

    expect(result.isError).toBeUndefined();
    expect(vi.mocked(domainApp.proposeCommand)).toHaveBeenCalledWith(
      expect.anything(),
      "mcp",
      "transfer",
      expect.objectContaining({ amountMinor: 100 }),
      expect.objectContaining({ summary: expect.stringContaining("Transfer") }),
    );
    expect(result.data.approvalPath).toBe(
      "/settings/mcp/approve?confirmation=cccccccc-cccc-4ccc-8ccc-cccccccccccc&session=s1",
    );
  });

  it.each([
    "proposeAddExpense",
    "proposeAddIncome",
    "proposeGoalContribution",
    "proposeCreatePlan",
    "proposeUpdatePrivacyMode",
    "proposeRevokeMcpSession",
    "proposeUpdateProfile",
  ])("%s is not exposed", async (toolName) => {
    const { registerWriteTools } = await import("./writeTools.js");
    const server = fakeServer();
    registerWriteTools(server as never, ctxWithScopes(["write"]));
    await expect(server.call(toolName, {})).rejects.toThrow(/not registered/);
  });

  it("registers exactly the two retained write tools", async () => {
    const { registerWriteTools } = await import("./writeTools.js");
    const server = fakeServer();
    registerWriteTools(server as never, ctxWithScopes(["write"]));
    expect(server.names()).toEqual(["cancelPendingAction", "proposeTransfer"]);
  });

  it("a read-only session cannot cancel a proposal", async () => {
    const { registerWriteTools } = await import("./writeTools.js");
    const server = fakeServer();
    registerWriteTools(server as never, ctxWithScopes(["read"]));
    const result = await server.call("cancelPendingAction", {
      confirmationId: "6a0f2b9a-1111-4a11-8b11-000000000001",
    });
    expect(result.isError).toBe(true);
    expect(result.data.code).toBe("INSUFFICIENT_SCOPE");
  });

  it("confirmPendingAction is not exposed to any session", async () => {
    const { registerWriteTools } = await import("./writeTools.js");
    const server = fakeServer();
    registerWriteTools(server as never, ctxWithScopes(["write"]));
    await expect(
      server.call("confirmPendingAction", { confirmationId: "conf-1" }),
    ).rejects.toThrow(/not registered/);
  });

  it("cancelPendingAction discards an MCP proposal without executing anything", async () => {
    const domainApp = await import("@spencare/domain-application");
    vi.mocked(domainApp.cancelMcpPendingCommand).mockResolvedValue(true);
    const { registerWriteTools } = await import("./writeTools.js");
    const server = fakeServer();
    registerWriteTools(server as never, ctxWithScopes(["write"]));

    const confirmationId = "6a0f2b9a-1111-4a11-8b11-000000000001";
    const result = await server.call("cancelPendingAction", { confirmationId });

    expect(result.data).toEqual({ cancelled: true });
    expect(vi.mocked(domainApp.cancelMcpPendingCommand)).toHaveBeenCalledWith(
      expect.anything(),
      confirmationId,
    );
  });

  it("reports a cancellation no-op as an error instead of success", async () => {
    const domainApp = await import("@spencare/domain-application");
    vi.mocked(domainApp.cancelMcpPendingCommand).mockResolvedValue(false);
    const { registerWriteTools } = await import("./writeTools.js");
    const server = fakeServer();
    registerWriteTools(server as never, ctxWithScopes(["write"]));

    const result = await server.call("cancelPendingAction", {
      confirmationId: "6a0f2b9a-1111-4a11-8b11-000000000001",
    });

    expect(result.isError).toBe(true);
    expect(result.data.code).toBe("NOT_FOUND");
  });
});
