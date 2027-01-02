import { describe, expect, it, vi } from "vitest";

const reserve = vi.fn();

vi.mock("@spencare/domain-infra", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@spencare/domain-infra")>()),
  callReserveCommitmentOccurrence: (...args: unknown[]) => reserve(...args),
}));

const ctx = { userId: "u1", supabase: {} } as never;

describe("reserveForOccurrence database errors", () => {
  it("turns the balance guard (SQLSTATE P0007, a plain object) into a readable Error", async () => {
    // The shape supabase-js returns from rpc(): not an Error instance.
    reserve.mockRejectedValueOnce({ code: "P0007", message: "commitment reservation would exceed available balance", details: null, hint: null });
    const { reserveForOccurrence } = await import("./plannedCommitments.js");

    const error = await reserveForOccurrence(ctx, "occ-1", 100).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toBe("There isn't enough available balance in the reserve account to protect that amount.");
  });

  it("passes every other database error through unchanged", async () => {
    const other = { code: "P0003", message: "currency mismatch" };
    reserve.mockRejectedValueOnce(other);
    const { reserveForOccurrence } = await import("./plannedCommitments.js");

    await expect(reserveForOccurrence(ctx, "occ-1", 100)).rejects.toBe(other);
  });
});
