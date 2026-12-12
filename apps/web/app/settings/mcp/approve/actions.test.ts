import { beforeEach, expect, it, vi } from "vitest";
import { approveMcpTransferAction } from "./actions";

const mocks = vi.hoisted(() => ({ createClient: vi.fn(), redirect: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createServerSupabaseClient: mocks.createClient }));
vi.mock("next/navigation", () => ({ redirect: mocks.redirect }));

beforeEach(() => vi.clearAllMocks());

it("uses the signed-in user client and binds the displayed payload to approval", async () => {
  const rpc = vi.fn().mockResolvedValue({ error: null });
  mocks.createClient.mockResolvedValue({ auth: { getUser: async () => ({ data: { user: { id: "u1" } } }) }, rpc });
  const payload = { amountMinor: 12345, fromAccountId: "a", toAccountId: "b" };
  await approveMcpTransferAction("confirmation", "session", payload);
  expect(rpc).toHaveBeenCalledWith("approve_mcp_transfer", {
    p_confirmation_id: "confirmation", p_session_id: "session", p_expected_payload: payload,
  });
  expect(mocks.redirect).toHaveBeenCalledWith("/settings/mcp/approve/complete");
});

it("does not approve without an authenticated user", async () => {
  const rpc = vi.fn();
  mocks.createClient.mockResolvedValue({ auth: { getUser: async () => ({ data: { user: null } }) }, rpc });
  await expect(approveMcpTransferAction("confirmation", "session", {})).rejects.toThrow(/Not authenticated/);
  expect(rpc).not.toHaveBeenCalled();
});
