import { beforeEach, describe, expect, it, vi } from "vitest";
import { callReserveCommitmentOccurrence, callUnprotectCommitmentOccurrence, getOccurrence } from "@spencare/domain-infra";
import type { AuthContext } from "../types.js";
import { reserveForOccurrence, unprotectForOccurrence } from "./plannedCommitments.js";

vi.mock("@spencare/domain-infra", () => ({
  callReserveCommitmentOccurrence: vi.fn(),
  callUnprotectCommitmentOccurrence: vi.fn(),
  getOccurrence: vi.fn(),
}));

const ctx = { userId: "user-1", supabase: { tag: "session-client" } } as unknown as AuthContext;
const row = { id: "occ-1", reserved_minor: 150000 };

beforeEach(() => vi.resetAllMocks());

describe("reserveForOccurrence", () => {
  it("calls the RPC with the authenticated user's id and the session client, then returns the fresh row", async () => {
    vi.mocked(callReserveCommitmentOccurrence).mockResolvedValue({
      occurrence_id: "occ-1", reserved_minor: 150000, prev_minor: 100000, clamped: false,
    });
    vi.mocked(getOccurrence).mockResolvedValue(row as never);

    await expect(reserveForOccurrence(ctx, "occ-1", 50000)).resolves.toBe(row);
    expect(callReserveCommitmentOccurrence).toHaveBeenCalledWith(ctx.supabase, "user-1", "occ-1", 50000);
  });

  // The database now rejects these cases (they used to be silently accepted or
  // overwritten). The use case must surface the message untouched and must not
  // read back / return a row as if the reservation had happened.
  it.each([
    ["balance guard (P0007), now also for users without a Smart Save pool", "commitment reservation would exceed available balance after existing reservations"],
    ["ineligible occurrence (P0002): paid, skipped or deleted since the page loaded", "occurrence not found or not in upcoming state"],
    ["reserve account unavailable (P0008)", "reserve account unavailable"],
    ["commitment changed concurrently (40001, retryable)", "commitment changed concurrently, retry"],
  ])("propagates a database rejection without reading back: %s", async (_label, message) => {
    vi.mocked(callReserveCommitmentOccurrence).mockRejectedValue(new Error(message));
    await expect(reserveForOccurrence(ctx, "occ-1", 50000)).rejects.toThrow(message);
    expect(getOccurrence).not.toHaveBeenCalled();
  });

  it("fails if the row cannot be read back after a successful RPC", async () => {
    vi.mocked(callReserveCommitmentOccurrence).mockResolvedValue({
      occurrence_id: "occ-1", reserved_minor: 1, prev_minor: 0, clamped: false,
    });
    vi.mocked(getOccurrence).mockResolvedValue(null as never);
    await expect(reserveForOccurrence(ctx, "occ-1", 1)).rejects.toThrow("occurrence_not_found");
  });
});

describe("unprotectForOccurrence", () => {
  it("calls the unprotect RPC with the authenticated user's id (no client read-modify-write) and returns the fresh row", async () => {
    vi.mocked(callUnprotectCommitmentOccurrence).mockResolvedValue({
      occurrence_id: "occ-1", reserved_minor: 70000, prev_minor: 100000, removed_minor: 30000,
    });
    vi.mocked(getOccurrence).mockResolvedValue({ id: "occ-1", reserved_minor: 70000 } as never);

    await expect(unprotectForOccurrence(ctx, "occ-1", 30000)).resolves.toEqual({ id: "occ-1", reserved_minor: 70000 });
    expect(callUnprotectCommitmentOccurrence).toHaveBeenCalledWith(ctx.supabase, "user-1", "occ-1", 30000);
  });

  it("propagates a database rejection without reading back", async () => {
    vi.mocked(callUnprotectCommitmentOccurrence).mockRejectedValue(new Error("occurrence not found or not in upcoming state"));
    await expect(unprotectForOccurrence(ctx, "occ-1", 30000)).rejects.toThrow("not in upcoming state");
    expect(getOccurrence).not.toHaveBeenCalled();
  });
});
