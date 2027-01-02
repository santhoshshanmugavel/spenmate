import { describe, expect, it, vi } from "vitest";

/**
 * Remote-transport discovery: unlike route.test.ts, this keeps the REAL
 * server and tool registration and only fakes auth + rate limiting,
 * so it proves what /api/mcp actually lists to a client.
 */
vi.mock("@spencare/mcp-server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@spencare/mcp-server")>();
  return {
    ...actual,
    resolveMcpAuthContextFromToken: vi.fn(async () => ({
      userId: "user-1",
      email: "user@example.test",
      supabase: {},
      serviceRoleSupabase: {},
      mcpSessionId: "session-1",
      mcpClientName: "Discovery Test",
      mcpScopes: ["read", "write"],
    })),
  };
});

vi.mock("@spencare/domain-application", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@spencare/domain-application")>();
  return {
    ...actual,
    checkRateLimit: vi.fn(async () => true),
  };
});

vi.mock("@/lib/supabase/service", () => ({
  createServiceRoleSupabaseClient: vi.fn(() => ({})),
}));

function mcpRequest(body: unknown, authHeader = "Bearer valid-test-token"): Request {
  const headers = new Headers({
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
    authorization: authHeader,
  });
  return new Request("http://localhost:3000/api/mcp", {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
}

const INITIALIZE = {
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: {
    protocolVersion: "2024-11-05",
    capabilities: {},
    clientInfo: { name: "test-client", version: "1.0.0" },
  },
};

const LIST_TOOLS = { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} };

describe("POST /api/mcp tool discovery", () => {
  it("lists every tool with annotations and instructions, and nothing for privacy or sessions", async () => {
    const { POST } = await import("./route.js");

    const initialized = await POST(mcpRequest(INITIALIZE));
    expect(initialized.status).toBe(200);
    const init = (await initialized.json()) as { result?: { instructions?: string } };
    expect(init.result?.instructions).toContain("propose* tools only stage a change");

    const response = await POST(mcpRequest(LIST_TOOLS));
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      result?: { tools?: { name: string; annotations?: { readOnlyHint?: boolean } }[] };
      error?: unknown;
    };
    expect(body.error).toBeUndefined();
    const names = (body.result?.tools ?? []).map((tool) => tool.name);

    for (const expected of ["proposeTransfer", "cancelPendingAction", "proposeAddExpense", "proposeCreateVehicle", "proposeRecordRefund", "getActionStatus", "confirmMcpAction"]) {
      expect(names).toContain(expected);
    }
    // No direct writes, and nothing that changes privacy, sessions or security.
    for (const gone of ["confirmPendingAction", "createVehicle", "deleteGoalPermanently", "proposeUpdatePrivacyMode", "proposeRevokeMcpSession"]) {
      expect(names).not.toContain(gone);
    }
    expect(body.result?.tools?.every((tool) => typeof tool.annotations?.readOnlyHint === "boolean")).toBe(true);
    expect(new Set(names).size).toBe(names.length);
  });
});
