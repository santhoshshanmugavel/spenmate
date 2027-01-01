import { beforeEach, expect, it, vi } from "vitest";
import { approveMcpTransferAction, confirmMcpProposalAction, cancelMcpProposalAction } from "./actions";

const mocks = vi.hoisted(() => ({
  createClient: vi.fn(),
  createServiceClient: vi.fn(),
  confirmApprovedTransfer: vi.fn(),
  confirmCommand: vi.fn(),
  cancelMcpPendingCommand: vi.fn(),
  redirect: vi.fn(),
  revalidatePath: vi.fn(),
}));

vi.mock("@/lib/supabase/server", () => ({ createServerSupabaseClient: mocks.createClient }));
vi.mock("@/lib/supabase/service", () => ({
  createServiceRoleSupabaseClient: mocks.createServiceClient,
}));
vi.mock("@spencare/domain-infra", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@spencare/domain-infra")>();
  return {
    ...actual,
    callConfirmApprovedMcpTransfer: mocks.confirmApprovedTransfer,
  };
});
vi.mock("@spencare/ai", () => ({
  confirmCommand: mocks.confirmCommand,
}));
vi.mock("@spencare/domain-application", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@spencare/domain-application")>();
  return { ...actual, cancelMcpPendingCommand: mocks.cancelMcpPendingCommand };
});
vi.mock("next/navigation", () => ({ redirect: mocks.redirect }));
vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidatePath }));

beforeEach(() => vi.clearAllMocks());

function signedInClient(rpc: ReturnType<typeof vi.fn> = vi.fn().mockResolvedValue({ error: null })) {
  return {
    auth: { getUser: async () => ({ data: { user: { id: "u1", email: "u1@example.com" } } }) },
    rpc,
  };
}

// ── Transfer action (unchanged behavior) ─────────────────────────────────────

it("approves the displayed payload, then records the exact approved transfer server-side", async () => {
  const rpc = vi.fn().mockResolvedValue({ error: null });
  mocks.createClient.mockResolvedValue(signedInClient(rpc));
  const service = { service: true };
  mocks.createServiceClient.mockReturnValue(service);
  mocks.confirmApprovedTransfer.mockResolvedValue({ ok: true });

  const payload = { amountMinor: 12345, fromAccountId: "a", toAccountId: "b" };
  await approveMcpTransferAction("confirmation", "session", payload);

  expect(rpc).toHaveBeenCalledWith("approve_mcp_transfer", {
    p_confirmation_id: "confirmation",
    p_session_id: "session",
    p_expected_payload: payload,
  });
  expect(mocks.confirmApprovedTransfer).toHaveBeenCalledWith(service, "confirmation", "session");
  expect(mocks.redirect).toHaveBeenCalledWith("/settings/mcp/approve/complete");
});

it("does not approve without an authenticated user", async () => {
  const rpc = vi.fn();
  mocks.createClient.mockResolvedValue({
    auth: { getUser: async () => ({ data: { user: null } }) },
    rpc,
  });
  await expect(approveMcpTransferAction("confirmation", "session", {})).rejects.toThrow(
    /Not authenticated/,
  );
  expect(rpc).not.toHaveBeenCalled();
});

it("does not execute the transfer when the approval write fails", async () => {
  const rpc = vi.fn().mockResolvedValue({ error: { message: "confirmation_not_pending" } });
  mocks.createClient.mockResolvedValue(signedInClient(rpc));
  mocks.createServiceClient.mockReturnValue({});

  await expect(approveMcpTransferAction("confirmation", "session", {})).rejects.toThrow(
    /could not be approved/i,
  );
  expect(mocks.confirmApprovedTransfer).not.toHaveBeenCalled();
  expect(mocks.redirect).not.toHaveBeenCalled();
});

it("reports a safe error and does not redirect when recording fails after approval", async () => {
  mocks.createClient.mockResolvedValue(signedInClient());
  mocks.createServiceClient.mockReturnValue({});
  mocks.confirmApprovedTransfer.mockRejectedValue(new Error("raw database detail"));

  await expect(approveMcpTransferAction("confirmation", "session", {})).rejects.toThrow(
    /approved but could not be recorded/i,
  );
  expect(mocks.redirect).not.toHaveBeenCalled();
});

// ── Generic MCP proposal actions ─────────────────────────────────────────────

it("confirms an MCP proposal through the canonical spensa-actor path and redirects on success", async () => {
  mocks.createClient.mockResolvedValue(signedInClient());
  mocks.createServiceClient.mockReturnValue({});
  mocks.confirmCommand.mockResolvedValue({ ok: true, result: { id: "txn-1" } });

  const outcome = await confirmMcpProposalAction("confirmation");

  expect(outcome).toEqual({ ok: true, result: { id: "txn-1" } });
  // Actor is deliberately "spensa": restrictions key off the stored proposal
  // source, and the audit label is the web approval surface, not MCP itself.
  expect(mocks.confirmCommand).toHaveBeenCalledWith(
    expect.objectContaining({ userId: "u1" }),
    "confirmation",
    "spensa",
  );
  expect(mocks.redirect).toHaveBeenCalledWith("/settings/mcp/approve/complete");
  for (const path of ["/cash-flow", "/goals", "/home", "/plans", "/settings/mcp"]) {
    expect(mocks.revalidatePath).toHaveBeenCalledWith(path);
  }
});

it("returns the structured failure (never a redirect) when the confirm RPC rejects", async () => {
  mocks.createClient.mockResolvedValue(signedInClient());
  mocks.createServiceClient.mockReturnValue({});
  mocks.confirmCommand.mockResolvedValue({
    ok: false,
    error: { code: "confirmation_not_pending", message: "That proposal was already confirmed, cancelled, or has expired." },
  });

  const outcome = await confirmMcpProposalAction("confirmation");

  expect(outcome).toEqual({
    ok: false,
    error: {
      code: "confirmation_not_pending",
      message: "That proposal was already confirmed, cancelled, or has expired.",
    },
  });
  expect(mocks.redirect).not.toHaveBeenCalled();
  expect(mocks.revalidatePath).not.toHaveBeenCalled();
});

it("throws when an unauthenticated session tries to confirm", async () => {
  mocks.createClient.mockResolvedValue({
    auth: { getUser: async () => ({ data: { user: null } }) },
    rpc: vi.fn(),
  });
  await expect(confirmMcpProposalAction("confirmation")).rejects.toThrow(/Not authenticated/);
  expect(mocks.confirmCommand).not.toHaveBeenCalled();
});

it("cancels a pending MCP proposal from the user's own page", async () => {
  mocks.createClient.mockResolvedValue(signedInClient());
  mocks.createServiceClient.mockReturnValue({});
  mocks.cancelMcpPendingCommand.mockResolvedValue(undefined);

  const outcome = await cancelMcpProposalAction("confirmation");

  expect(outcome).toEqual({ ok: true });
  expect(mocks.cancelMcpPendingCommand).toHaveBeenCalledWith(
    expect.objectContaining({ userId: "u1" }),
    "confirmation",
  );
  expect(mocks.revalidatePath).toHaveBeenCalledWith("/settings/mcp");
});
