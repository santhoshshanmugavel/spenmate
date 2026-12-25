import { describe, expect, it, vi } from "vitest";
import { reserveManagedAiQuota, getManagedAiQuotaUsed } from "./managedAiQuotaRepo.js";

function makeClient(rpcResult: unknown, selectResult: unknown = null) {
  const rpcSpy = vi.fn().mockResolvedValue({ data: rpcResult, error: null });
  const maybeSingleSpy = vi.fn().mockResolvedValue({ data: selectResult, error: null });
  const eqChain = { eq: vi.fn().mockReturnThis(), maybeSingle: maybeSingleSpy };
  return {
    rpc: rpcSpy,
    from: vi.fn().mockReturnValue({ select: vi.fn().mockReturnValue(eqChain) }),
    _rpcSpy: rpcSpy,
    _maybeSingleSpy: maybeSingleSpy,
  };
}

describe("reserveManagedAiQuota", () => {
  it("calls reserve_managed_ai_quota RPC with correct params", async () => {
    const client = makeClient([{ allowed: true, new_used: 1 }]);
    const result = await reserveManagedAiQuota(client as never, "user-1", "2024-12-25", 40);
    expect(client._rpcSpy).toHaveBeenCalledWith("reserve_managed_ai_quota", {
      p_user_id: "user-1",
      p_period_date: "2024-12-25",
      p_limit: 40,
    });
    expect(result).toEqual({ allowed: true, usedCount: 1 });
  });

  it("returns allowed=false when quota is exhausted", async () => {
    const client = makeClient([{ allowed: false, new_used: 40 }]);
    const result = await reserveManagedAiQuota(client as never, "user-1", "2024-12-25", 40);
    expect(result).toEqual({ allowed: false, usedCount: 40 });
  });

  it("returns allowed=true for the final allowed slot (count reaches limit)", async () => {
    const client = makeClient([{ allowed: true, new_used: 40 }]);
    const result = await reserveManagedAiQuota(client as never, "user-1", "2024-12-25", 40);
    expect(result.allowed).toBe(true);
    expect(result.usedCount).toBe(40);
  });

  it("throws when RPC returns an error", async () => {
    const client = makeClient(null);
    const rpcError = new Error("db error");
    client._rpcSpy.mockResolvedValue({ data: null, error: rpcError });
    await expect(reserveManagedAiQuota(client as never, "user-1", "2024-12-25", 40)).rejects.toThrow("db error");
  });

  it("throws when RPC returns no rows", async () => {
    const client = makeClient([]);
    await expect(reserveManagedAiQuota(client as never, "user-1", "2024-12-25", 40)).rejects.toThrow("returned no rows");
  });

  it("isolates different users (bucket key includes userId)", async () => {
    const clientA = makeClient([{ allowed: true, new_used: 1 }]);
    const clientB = makeClient([{ allowed: true, new_used: 1 }]);
    await reserveManagedAiQuota(clientA as never, "user-A", "2024-12-25", 40);
    await reserveManagedAiQuota(clientB as never, "user-B", "2024-12-25", 40);
    expect(clientA._rpcSpy.mock.calls[0]?.[1]).toMatchObject({ p_user_id: "user-A" });
    expect(clientB._rpcSpy.mock.calls[0]?.[1]).toMatchObject({ p_user_id: "user-B" });
  });
});

describe("getManagedAiQuotaUsed", () => {
  it("returns usedCount from the quota row", async () => {
    const client = makeClient(null, { used_count: 15 });
    const result = await getManagedAiQuotaUsed(client as never, "user-1", "2024-12-25");
    expect(result).toBe(15);
  });

  it("returns 0 when no row exists (new day, no usage yet)", async () => {
    const client = makeClient(null, null);
    const result = await getManagedAiQuotaUsed(client as never, "user-1", "2024-12-25");
    expect(result).toBe(0);
  });

  it("throws on DB error", async () => {
    const client = makeClient(null, null);
    client.from.mockReturnValue({
      select: vi.fn().mockReturnValue({
        eq: vi.fn().mockReturnThis(),
        maybeSingle: vi.fn().mockResolvedValue({ data: null, error: new Error("db fail") }),
      }),
    });
    await expect(getManagedAiQuotaUsed(client as never, "user-1", "2024-12-25")).rejects.toThrow("db fail");
  });
});
