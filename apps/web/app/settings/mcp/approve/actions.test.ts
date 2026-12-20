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
  mintMcpApproval: vi.fn(),
  executeMcpApproval: vi.fn(),
  cancelMcpProposal: vi.fn(),
  executeApprovedMcpTransfer: vi.fn(),
}));
vi.mock("@/lib/supabase/server", () => ({ createServerSupabaseClient: mocks.createClient }));
vi.mock("@/lib/supabase/service", () => ({ createServiceRoleSupabaseClient: mocks.serviceClient }));
vi.mock("next/navigation", () => ({ redirect: mocks.redirect }));
vi.mock("@spencare/domain-application", () => ({
  mintMcpApproval: mocks.mintMcpApproval,
  executeMcpApproval: mocks.executeMcpApproval,
  cancelMcpProposal: mocks.cancelMcpProposal,
  executeApprovedMcpTransfer: mocks.executeApprovedMcpTransfer,
}));

const confirmation = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const session = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const payload = { accountId: "acc-1", amountMinor: 50000, occurredAt: "2026-12-11" };

interface ClientOptions {
  user?: { id: string; email?: string } | null;
  profile?: Record<string, unknown> | null;
  profileError?: { message: string } | null;
  rpcError?: { message: string } | null;
}

function client(options: ClientOptions = {}) {
  const rpc = vi.fn().mockResolvedValue({ error: options.rpcError ?? null });
  return {
    marker: "user-client",
    rpc,
    auth: {
      getUser: vi.fn().mockResolvedValue({
        data: {
          user: options.user === undefined
            ? { id: "user-1", email: "u@example.com" }
            : options.user,
        },
      }),
    },
    from: (name: string) => {
      const query = {
        select: () => query,
        eq: () => query,
        maybeSingle: async () => ({
          data: name === "profiles"
            ? (options.profile === undefined ? { privacy_mode_enabled: false } : options.profile)
            : null,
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
  mocks.mintMcpApproval.mockResolvedValue("2026-12-17T00:00:00Z");
  mocks.executeMcpApproval.mockResolvedValue({ ok: true });
  mocks.cancelMcpProposal.mockResolvedValue(undefined);
});

describe("MCP transfer approval action", () => {
  it("approves the exact displayed payload, then executes the transfer with the service-role client", async () => {
    await approveMcpTransferAction(confirmation, session, payload);
    const userClient = await mocks.createClient.mock.results[0]!.value;
    expect(userClient.rpc).toHaveBeenCalledWith("approve_mcp_transfer", {
      p_confirmation_id: confirmation, p_session_id: session, p_expected_payload: payload,
    });
    expect(mocks.executeApprovedMcpTransfer).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "user-1", supabase: expect.objectContaining({ marker: "service-client" }) }),
      confirmation,
      session,
    );
    expect(mocks.redirect).toHaveBeenCalledWith("/settings/mcp/approve/complete");
    expect(mocks.mintMcpApproval).not.toHaveBeenCalled();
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

  it("rejects transfer approval while Privacy Mode is active", async () => {
    mocks.createClient.mockResolvedValue(client({ profile: { privacy_mode_enabled: true } }));
    await approveMcpTransferAction(confirmation, session, payload);
    const userClient = await mocks.createClient.mock.results[0]!.value;
    expect(userClient.rpc).not.toHaveBeenCalled();
    expect(mocks.executeApprovedMcpTransfer).not.toHaveBeenCalled();
    expect(mocks.redirect).toHaveBeenCalledWith("/settings/mcp/approve/complete?status=error&reason=privacy_mode_enabled");
  });

  it("fails closed when the transfer approval profile read errors", async () => {
    mocks.createClient.mockResolvedValue(client({ profileError: { message: "boom" } }));
    await approveMcpTransferAction(confirmation, session, payload);
    expect(mocks.executeApprovedMcpTransfer).not.toHaveBeenCalled();
    expect(mocks.redirect).toHaveBeenCalledWith("/settings/mcp/approve/complete?status=error&reason=proposal_unavailable");
  });

  it("fails closed when no profile row exists for transfer approval", async () => {
    mocks.createClient.mockResolvedValue(client({ profile: null }));
    await approveMcpTransferAction(confirmation, session, payload);
    expect(mocks.executeApprovedMcpTransfer).not.toHaveBeenCalled();
    expect(mocks.redirect).toHaveBeenCalledWith("/settings/mcp/approve/complete?status=error&reason=proposal_unavailable");
  });

  it("fails closed when the privacy flag is undefined (strict boolean)", async () => {
    mocks.createClient.mockResolvedValue(client({ profile: { privacy_mode_enabled: undefined } }));
    await approveMcpTransferAction(confirmation, session, payload);
    const userClient = await mocks.createClient.mock.results[0]!.value;
    expect(userClient.rpc).not.toHaveBeenCalled();
    expect(mocks.redirect).toHaveBeenCalledWith("/settings/mcp/approve/complete?status=error&reason=privacy_mode_enabled");
  });

  it("does not approve without an authenticated user", async () => {
    mocks.createClient.mockResolvedValue(client({ user: null }));
    await expect(approveMcpTransferAction(confirmation, session, payload)).rejects.toThrow(/Not authenticated/);
    expect(mocks.executeApprovedMcpTransfer).not.toHaveBeenCalled();
  });
});

describe("generic MCP proposal approval action", () => {
  it("mints the exact displayed payload with the authenticated client, then executes with the service-role client", async () => {
    await confirmMcpProposalAction(confirmation, { ...payload, userId: "forged-user" });

    expect(mocks.mintMcpApproval).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "user-1", supabase: expect.objectContaining({ marker: "user-client" }) }),
      confirmation,
      { ...payload, userId: "forged-user" },
    );
    expect(mocks.executeMcpApproval).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "user-1", supabase: expect.objectContaining({ marker: "service-client" }) }),
      confirmation,
    );
    expect(mocks.redirect).toHaveBeenCalledWith("/settings/mcp/approve/complete");
  });

  it("never routes approval through the transfer RPCs", async () => {
    await confirmMcpProposalAction(confirmation, payload);
    expect(mocks.executeApprovedMcpTransfer).not.toHaveBeenCalled();
    expect(mocks.redirect).toHaveBeenCalledWith("/settings/mcp/approve/complete");
  });

  it("rejects approval while Privacy Mode is active", async () => {
    mocks.createClient.mockResolvedValue(client({ profile: { privacy_mode_enabled: true } }));
    await confirmMcpProposalAction(confirmation, payload);
    expect(mocks.mintMcpApproval).not.toHaveBeenCalled();
    expect(mocks.executeMcpApproval).not.toHaveBeenCalled();
    expect(mocks.redirect).toHaveBeenCalledWith("/settings/mcp/approve/complete?status=error&reason=privacy_mode_enabled");
  });

  it("fails closed when the profile read errors", async () => {
    mocks.createClient.mockResolvedValue(client({ profileError: { message: "boom" } }));
    await confirmMcpProposalAction(confirmation, payload);
    expect(mocks.mintMcpApproval).not.toHaveBeenCalled();
    expect(mocks.redirect).toHaveBeenCalledWith("/settings/mcp/approve/complete?status=error&reason=proposal_unavailable");
  });

  it("does not execute when minting the approval fails", async () => {
    mocks.mintMcpApproval.mockRejectedValue(new Error("proposal_changed"));
    await confirmMcpProposalAction(confirmation, payload);
    expect(mocks.executeMcpApproval).not.toHaveBeenCalled();
    expect(mocks.redirect).toHaveBeenCalledWith("/settings/mcp/approve/complete?status=error&reason=proposal_changed");
  });

  it("collapses unrecognized mint errors to a safe reason", async () => {
    mocks.mintMcpApproval.mockRejectedValue(new Error("relation secret_internal does not exist"));
    await confirmMcpProposalAction(confirmation, payload);
    expect(mocks.redirect).toHaveBeenCalledWith("/settings/mcp/approve/complete?status=error&reason=approval_failed");
  });

  it("surfaces a safe error when execution fails after minting", async () => {
    mocks.executeMcpApproval.mockRejectedValue(new Error("confirmation_expired"));
    await confirmMcpProposalAction(confirmation, payload);
    expect(mocks.redirect).toHaveBeenCalledWith("/settings/mcp/approve/complete?status=error&reason=confirmation_expired");
  });

  it("does not mint without an authenticated user", async () => {
    mocks.createClient.mockResolvedValue(client({ user: null }));
    await expect(confirmMcpProposalAction(confirmation, payload)).rejects.toThrow(/Not authenticated/);
    expect(mocks.mintMcpApproval).not.toHaveBeenCalled();
  });
});

describe("cancel MCP proposal action", () => {
  it("cancels the user's own pending proposal through the authenticated client only", async () => {
    await cancelMcpProposalAction(confirmation);
    expect(mocks.cancelMcpProposal).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "user-1", supabase: expect.objectContaining({ marker: "user-client" }) }),
      confirmation,
    );
    expect(mocks.serviceClient).not.toHaveBeenCalled();
    expect(mocks.redirect).toHaveBeenCalledWith("/settings/mcp");
  });

  it("surfaces a safe error when the cancel RPC rejects", async () => {
    mocks.cancelMcpProposal.mockRejectedValue(new Error("confirmation_not_pending"));
    await cancelMcpProposalAction(confirmation);
    expect(mocks.redirect).toHaveBeenCalledWith("/settings/mcp/approve/complete?status=error&reason=cancel_failed");
  });

  it("does not cancel without an authenticated user", async () => {
    mocks.createClient.mockResolvedValue(client({ user: null }));
    await expect(cancelMcpProposalAction(confirmation)).rejects.toThrow(/Not authenticated/);
    expect(mocks.cancelMcpProposal).not.toHaveBeenCalled();
  });
});
