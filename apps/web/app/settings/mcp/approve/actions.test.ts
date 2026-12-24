import { beforeEach, expect, it, vi } from "vitest";
import { approveMcpTransferAction } from "./actions";

const mocks = vi.hoisted(() => ({
  createClient: vi.fn(),
  createServiceClient: vi.fn(),
  confirmApprovedTransfer: vi.fn(),
  redirect: vi.fn(),
}));

vi.mock("@/lib/supabase/server", () => ({ createServerSupabaseClient: mocks.createClient }));
vi.mock("@/lib/supabase/service", () => ({
  createServiceRoleSupabaseClient: mocks.createServiceClient,
}));
vi.mock("@spencare/domain-infra", () => ({
  callConfirmApprovedMcpTransfer: mocks.confirmApprovedTransfer,
}));
vi.mock("next/navigation", () => ({ redirect: mocks.redirect }));

beforeEach(() => vi.clearAllMocks());

function signedInClient(rpc: ReturnType<typeof vi.fn>) {
  return { auth: { getUser: async () => ({ data: { user: { id: "u1" } } }) }, rpc };
}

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
  expect(mocks.confirmApprovedTransfer).not.toHaveBeenCalled();
});

it("does not execute the transfer when the approval write fails", async () => {
  const rpc = vi.fn().mockResolvedValue({ error: { message: "confirmation_not_pending" } });
  mocks.createClient.mockResolvedValue(signedInClient(rpc));

  await expect(approveMcpTransferAction("confirmation", "session", {})).rejects.toThrow(
    /could not be approved/i,
  );
  expect(mocks.confirmApprovedTransfer).not.toHaveBeenCalled();
  expect(mocks.redirect).not.toHaveBeenCalled();
});

it("reports a safe error and does not redirect when recording fails after approval", async () => {
  const rpc = vi.fn().mockResolvedValue({ error: null });
  mocks.createClient.mockResolvedValue(signedInClient(rpc));
  mocks.createServiceClient.mockReturnValue({});
  mocks.confirmApprovedTransfer.mockRejectedValue(new Error("raw database detail"));

  await expect(approveMcpTransferAction("confirmation", "session", {})).rejects.toThrow(
    /approved but could not be recorded/i,
  );
  expect(mocks.redirect).not.toHaveBeenCalled();
});
