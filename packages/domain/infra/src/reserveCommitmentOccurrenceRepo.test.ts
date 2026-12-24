import { describe, expect, it, vi } from "vitest";
import { callReserveCommitmentOccurrence, callUnprotectCommitmentOccurrence } from "./smartSaveRepo.js";
import { createPlannedCommitment } from "./plannedCommitmentsRepo.js";
import type { TypedSupabaseClient } from "./supabaseClients.js";

function clientWith(result: { data: unknown; error: unknown }) {
  const rpc = vi.fn().mockResolvedValue(result);
  return { client: { rpc } as unknown as TypedSupabaseClient, rpc };
}

describe("callReserveCommitmentOccurrence", () => {
  it("sends the caller's user id, occurrence id and integer minor-unit amount to the RPC", async () => {
    const out = { occurrence_id: "o", reserved_minor: 5, prev_minor: 0, clamped: false };
    const { client, rpc } = clientWith({ data: out, error: null });
    await expect(callReserveCommitmentOccurrence(client, "u1", "o", 5)).resolves.toEqual(out);
    expect(rpc).toHaveBeenCalledWith("reserve_commitment_occurrence", {
      p_user_id: "u1", p_occurrence_id: "o", p_additional_minor: 5,
    });
  });

  it("throws the database error object itself so callers can read its message and code", async () => {
    const dbError = { message: "reserve account unavailable", code: "P0008" };
    const { client } = clientWith({ data: null, error: dbError });
    await expect(callReserveCommitmentOccurrence(client, "u1", "o", 5)).rejects.toBe(dbError);
  });
});

describe("callUnprotectCommitmentOccurrence", () => {
  it("sends the caller's user id, occurrence id and integer minor-unit amount to the RPC", async () => {
    const out = { occurrence_id: "o", reserved_minor: 70, prev_minor: 100, removed_minor: 30 };
    const { client, rpc } = clientWith({ data: out, error: null });
    await expect(callUnprotectCommitmentOccurrence(client, "u1", "o", 30)).resolves.toEqual(out);
    expect(rpc).toHaveBeenCalledWith("unprotect_commitment_occurrence", {
      p_user_id: "u1", p_occurrence_id: "o", p_amount_minor: 30,
    });
  });

  it("throws the database error object itself", async () => {
    const dbError = { message: "occurrence not found or not in upcoming state", code: "P0002" };
    const { client } = clientWith({ data: null, error: dbError });
    await expect(callUnprotectCommitmentOccurrence(client, "u1", "o", 30)).rejects.toBe(dbError);
  });
});

// createPlannedCommitment must never write reserved_minor directly: it inserts the first occurrence at 0
// and reserves through the guarded RPC; a refused reservation leaves nothing behind.
describe("createPlannedCommitment reservation path", () => {
  const patch = {
    name: "Rent", merchantIdentityId: null, categoryId: "cat", amountMinor: 500000, amountIsEstimate: false,
    currency: "INR", paymentFrequency: "monthly", nextPaymentDate: "2027-03-01", savingCadence: null,
    savingAmountMinor: null, firstSavingDate: null, paymentAccountId: "acc", reserveAccountId: "acc",
    tenureType: "indefinite", tenurePayments: null, tenureEndDate: null, notes: null,
    initialOccurrenceDate: "2027-03-01", alreadyReservedMinor: null,
  } as never;

  function build(opts: { rpcError?: unknown } = {}) {
    const occInsert = vi.fn();
    const deletes: string[] = [];
    const rpc = vi.fn().mockResolvedValue(opts.rpcError
      ? { data: null, error: opts.rpcError }
      : { data: { occurrence_id: "occ-1", reserved_minor: 500000, prev_minor: 0, clamped: false }, error: null });
    const client = {
      rpc,
      from: (table: string) => {
        if (table === "planned_commitments") {
          return {
            insert: () => ({ select: () => ({ single: async () => ({ data: { id: "c-1" }, error: null }) }) }),
            delete: () => ({ eq: () => ({ eq: async () => { deletes.push("commitment"); return { error: null }; } }) }),
          };
        }
        return {
          insert: (row: Record<string, unknown>) => { occInsert(row); return { select: () => ({ single: async () => ({ data: { id: "occ-1" }, error: null }) }) }; },
          delete: () => ({ eq: () => ({ eq: async () => { deletes.push("occurrence"); return { error: null }; } }) }),
        };
      },
    } as unknown as TypedSupabaseClient;
    return { client, rpc, occInsert, deletes };
  }

  it("inserts the occurrence with reserved_minor 0 and reserves the full amount through the RPC", async () => {
    const { client, rpc, occInsert } = build();
    await createPlannedCommitment(client, "u1", patch);
    expect(occInsert).toHaveBeenCalledWith(expect.objectContaining({ reserved_minor: 0, amount_minor: 500000 }));
    expect(rpc).toHaveBeenCalledWith("reserve_commitment_occurrence", { p_user_id: "u1", p_occurrence_id: "occ-1", p_additional_minor: 500000 });
  });

  it("caps alreadyReservedMinor at the amount", async () => {
    const { client, rpc } = build();
    await createPlannedCommitment(client, "u1", { ...(patch as object), alreadyReservedMinor: 900000 } as never);
    expect(rpc).toHaveBeenCalledWith("reserve_commitment_occurrence", expect.objectContaining({ p_additional_minor: 500000 }));
  });

  it("does not call the RPC when nothing is to be reserved (saving schedule, or card commitment)", async () => {
    for (const extra of [{ savingAmountMinor: 100000 }, { reserveAccountId: null }]) {
      const { client, rpc } = build();
      await createPlannedCommitment(client, "u1", { ...(patch as object), ...extra } as never);
      expect(rpc).not.toHaveBeenCalled();
    }
  });

  it("when the balance cannot cover the reservation (P0007) the commitment is still created with nothing reserved", async () => {
    const dbError = { message: "commitment reservation would exceed available balance after existing reservations", code: "P0007" };
    const { client, deletes } = build({ rpcError: dbError });
    await expect(createPlannedCommitment(client, "u1", patch)).resolves.toMatchObject({ id: "c-1" });
    expect(deletes).toEqual([]);
  });

  it("when the reservation is refused for any other reason it removes the new occurrence and commitment and rethrows", async () => {
    const dbError = { message: "reserve account unavailable", code: "P0008" };
    const { client, deletes } = build({ rpcError: dbError });
    await expect(createPlannedCommitment(client, "u1", patch)).rejects.toBe(dbError);
    expect(deletes).toEqual(["occurrence", "commitment"]);
  });
});
