import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  approveMcpTransferAction,
  cancelMcpProposalAction,
  confirmMcpProposalAction,
} from "./actions";

const mocks = vi.hoisted(() => ({
  createClient: vi.fn(),
  serviceClient: vi.fn(),
  redirect: vi.fn(),
  confirmCommand: vi.fn(),
  cancelPendingCommand: vi.fn(),
  executeApprovedMcpTransfer: vi.fn(),
}));
vi.mock("@/lib/supabase/server", () => ({ createServerSupabaseClient: mocks.createClient }));
vi.mock("@/lib/supabase/service", () => ({ createServiceRoleSupabaseClient: mocks.serviceClient }));
vi.mock("next/navigation", () => ({ redirect: mocks.redirect }));
vi.mock("@spencare/domain-application", () => ({
  confirmCommand: mocks.confirmCommand,
  cancelPendingCommand: mocks.cancelPendingCommand,
  executeApprovedMcpTransfer: mocks.executeApprovedMcpTransfer,
}));

const confirmation = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const session = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const payload = { accountId: "acc-1", amountMinor: 50000, occurredAt: "2026-12-11" };

interface ClientOptions {
  user?: { id: string } | null;
  proposal?: Record<string, unknown> | null;
  profile?: Record<string, unknown> | null;
  profileError?: { message: string } | null;
  rpcError?: { message: string } | null;
}

function client(options: ClientOptions = {}) {
  const rpc = vi.fn().mockResolvedValue({ error: options.rpcError ?? null });
  const rows: Record<string, unknown> = {
    pending_confirmations: options.proposal === undefined
      ? {
          id: confirmation, user_id: "user-1", source: "mcp", command_type: "createTransaction",
          payload, status: "pending", expires_at: "2999-01-01T00:00:00Z",
        }
      : options.proposal,
    profiles: options.profile === undefined ? { privacy_mode_enabled: false } : options.profile,
  };
  return {
    marker: "user-client",
    rpc,
    auth: { getUser: vi.fn().mockResolvedValue({ data: { user: options.user === undefined ? { id: "user-1", email: "u@example.com" } : options.user } }) },
    from: (name: string) => {
      const query = {
        select: () => query,
        eq: () => query,
        maybeSingle: async () => ({
          data: rows[name],
          error: name === "profiles" ? options.profileError ?? null : null,
        }),
      };
      return query;
    },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.serviceClient.mockReturnValue({ marker: "service-client" });
  mocks.createClient.mockResolvedValue(client());
  mocks.confirmCommand.mockResolvedValue({ ok: true, result: {} });
});

describe("MCP transfer approval action", () => {
  it("approves the exact displayed payload, then executes the transfer with the service-role client", async () => {
    await approveMcpTransferAction(confirmation, session, payload);
    const userClient = await mocks.createClient.mock.results[0].value;
    expect(userClient.rpc).toHaveBeenCalledWith("approve_mcp_transfer", {
      p_confirmation_id: confirmation, p_session_id: session, p_expected_payload: payload,
    });
    expect(mocks.executeApprovedMcpTransfer).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "user-1", supabase: expect.objectContaining({ marker: "service-client" }) }),
      confirmation,
      session,
    );
    expect(mocks.redirect).toHaveBeenCalledWith("/settings/mcp/approve/complete");
    expect(mocks.confirmCommand).not.toHaveBeenCalled();
  });

  it("does not execute when the approval RPC fails", async () => {
    mocks.createClient.mockResolvedValue(client({ rpcError: { message: "proposal_changed" } }));
    await approveMcpTransferAction(confirmation, session, payload);
    expect(mocks.executeApprovedMcpTransfer).not.toHaveBeenCalled();
    expect(mocks.redirect).toHaveBeenCalledWith("/settings/mcp/approve/complete?status=error&reason=proposal_changed");
  });

  it("maps specific approval RPC failures to their safe reasons", async () => {
    mocks.createClient.mockResolvedValue(client({ rpcError: { message: "mcp_session_not_authorized" } }));
    await approveMcpTransferAction(confirmation, session, payload);
    expect(mocks.executeApprovedMcpTransfer).not.toHaveBeenCalled();
    expect(mocks.redirect).toHaveBeenCalledWith("/settings/mcp/approve/complete?status=error&reason=not_authorized");
  });

  it("does not approve without an authenticated user", async () => {
    mocks.createClient.mockResolvedValue(client({ user: null }));
    await expect(approveMcpTransferAction(confirmation, session, payload)).rejects.toThrow(/Not authenticated/);
    expect(mocks.executeApprovedMcpTransfer).not.toHaveBeenCalled();
  });
});

describe("generic MCP proposal approval action", () => {
  it("confirms the proposal as the authenticated web user", async () => {
    await confirmMcpProposalAction(confirmation, payload);
    expect(mocks.confirmCommand).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "user-1", supabase: expect.objectContaining({ marker: "user-client" }) }),
      confirmation,
      "web",
    );
    expect(mocks.serviceClient).not.toHaveBeenCalled();
    expect(mocks.redirect).toHaveBeenCalledWith("/settings/mcp/approve/complete");
  });

  it("rejects approval while Privacy Mode is active", async () => {
    mocks.createClient.mockResolvedValue(client({ profile: { privacy_mode_enabled: true } }));
    await confirmMcpProposalAction(confirmation, payload);
    expect(mocks.confirmCommand).not.toHaveBeenCalled();
    expect(mocks.redirect).toHaveBeenCalledWith("/settings/mcp/approve/complete?status=error&reason=privacy_mode_enabled");
  });

  it("fails closed when the profile read errors", async () => {
    mocks.createClient.mockResolvedValue(client({ profileError: { message: "boom" } }));
    await confirmMcpProposalAction(confirmation, payload);
    expect(mocks.confirmCommand).not.toHaveBeenCalled();
    expect(mocks.redirect).toHaveBeenCalledWith("/settings/mcp/approve/complete?status=error&reason=proposal_unavailable");
  });

  it("rejects a payload that differs from the stored proposal", async () => {
    await confirmMcpProposalAction(confirmation, { ...payload, amountMinor: 999999 });
    expect(mocks.confirmCommand).not.toHaveBeenCalled();
    expect(mocks.redirect).toHaveBeenCalledWith("/settings/mcp/approve/complete?status=error&reason=proposal_changed");
  });

  it("does not confirm a proposal twice", async () => {
    mocks.createClient.mockResolvedValue(client({
      proposal: {
        id: confirmation, user_id: "user-1", source: "mcp", command_type: "createTransaction",
        payload, status: "confirmed", expires_at: "2999-01-01T00:00:00Z",
      },
    }));
    await confirmMcpProposalAction(confirmation, payload);
    expect(mocks.confirmCommand).not.toHaveBeenCalled();
    expect(mocks.redirect).toHaveBeenCalledWith("/settings/mcp/approve/complete?status=error&reason=confirmation_not_pending");
  });

  it("surfaces a safe error when the domain rejects the confirmation", async () => {
    mocks.confirmCommand.mockResolvedValue({ ok: false, error: { code: "confirmation_expired", message: "raw" } });
    await confirmMcpProposalAction(confirmation, payload);
    expect(mocks.redirect).toHaveBeenCalledWith("/settings/mcp/approve/complete?status=error&reason=confirmation_expired");
  });

  it("never routes a transfer through the generic confirmation path", async () => {
    mocks.createClient.mockResolvedValue(client({
      proposal: {
        id: confirmation, user_id: "user-1", source: "mcp", command_type: "transfer",
        payload, status: "pending", expires_at: "2999-01-01T00:00:00Z",
      },
    }));
    await confirmMcpProposalAction(confirmation, payload);
    expect(mocks.confirmCommand).not.toHaveBeenCalled();
    expect(mocks.redirect).toHaveBeenCalledWith("/settings/mcp/approve/complete?status=error&reason=not_authorized");
  });
});

describe("cancel MCP proposal action", () => {
  it("cancels the user's pending proposal", async () => {
    await cancelMcpProposalAction(confirmation);
    expect(mocks.cancelPendingCommand).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "user-1" }),
      confirmation,
    );
    expect(mocks.serviceClient).not.toHaveBeenCalled();
    expect(mocks.redirect).toHaveBeenCalledWith("/settings/mcp");
  });

  it("does not cancel an already handled proposal", async () => {
    mocks.createClient.mockResolvedValue(client({
      proposal: { id: confirmation, source: "mcp", status: "cancelled" },
    }));
    await cancelMcpProposalAction(confirmation);
    expect(mocks.cancelPendingCommand).not.toHaveBeenCalled();
  });

  it("does not cancel a proposal that did not come from MCP", async () => {
    mocks.createClient.mockResolvedValue(client({
      proposal: { id: confirmation, source: "spensa", status: "pending" },
    }));
    await cancelMcpProposalAction(confirmation);
    expect(mocks.cancelPendingCommand).not.toHaveBeenCalled();
    expect(mocks.redirect).toHaveBeenCalledWith("/settings/mcp/approve/complete?status=error&reason=not_authorized");
  });
});
