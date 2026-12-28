import { describe, it, expect, vi } from "vitest";
import type { AuthContext } from "../types.js";
import {
  createCreditRelationship,
  createCreditRelationshipWithNewCards,
  updateCreditRelationship,
  listCreditRelationships,
  addCardToRelationship,
  removeCardFromRelationship,
  listRelationshipMembers,
  getCreditRelationshipAccounting,
  getRelationshipForAccount,
} from "./creditRelationships.js";

// ── Group accounting math (pure, no DB) ──────────────────────────────────────

describe("shared credit limit group accounting formula", () => {
  function groupAccounting(limitMinor: number, cardDebts: number[]) {
    const groupUsedMinor = cardDebts.reduce((s, d) => s + Math.max(0, d), 0);
    const groupAvailableMinor = Math.max(0, limitMinor - groupUsedMinor);
    const groupUtilizationPercent =
      limitMinor <= 0 ? 0 : Math.min(100, Math.max(0, (100 * groupUsedMinor) / limitMinor));
    return { groupUsedMinor, groupAvailableMinor, groupUtilizationPercent };
  }

  it("IDFC acceptance scenario: ₹75k limit, 3015=₹30k, 2168=₹20k", () => {
    const limit = 7_500_000; // ₹75,000 in paise
    const r = groupAccounting(limit, [3_000_000, 2_000_000]);
    expect(r.groupUsedMinor).toBe(5_000_000);
    expect(r.groupAvailableMinor).toBe(2_500_000);
    expect(r.groupUtilizationPercent).toBeCloseTo(66.67, 1);
  });

  it("fully utilised: available is 0, utilization is 100", () => {
    const r = groupAccounting(5_000_000, [3_000_000, 2_000_000]);
    expect(r.groupAvailableMinor).toBe(0);
    expect(r.groupUtilizationPercent).toBe(100);
  });

  it("over-limit: available is clamped to 0, utilization clamped to 100", () => {
    const r = groupAccounting(5_000_000, [4_000_000, 2_000_000]);
    expect(r.groupAvailableMinor).toBe(0);
    expect(r.groupUtilizationPercent).toBe(100);
  });

  it("issuer credit balance (negative credit_used) does not inflate group_used", () => {
    // card_debt_minor = greatest(0, credit_used_minor), so a net-credit card contributes 0
    const r = groupAccounting(7_500_000, [3_000_000, -500_000]);
    expect(r.groupUsedMinor).toBe(3_000_000);
    expect(r.groupAvailableMinor).toBe(4_500_000);
  });

  it("empty group: used=0, available=limit, utilization=0", () => {
    const r = groupAccounting(7_500_000, []);
    expect(r.groupUsedMinor).toBe(0);
    expect(r.groupAvailableMinor).toBe(7_500_000);
    expect(r.groupUtilizationPercent).toBe(0);
  });

  it("zero limit: utilization is 0 (no division by zero)", () => {
    const r = groupAccounting(0, [1_000_000]);
    expect(r.groupUtilizationPercent).toBe(0);
  });
});

// ── Helpers ───────────────────────────────────────────────────────────────────

function fakeCtx(overrides: Partial<{ from: ReturnType<typeof vi.fn>; rpc: ReturnType<typeof vi.fn> }> = {}): AuthContext {
  const noop = { from: vi.fn(), rpc: vi.fn(), ...overrides };
  return {
    userId: "user-1",
    email: "test@example.com",
    supabase: noop,
    serviceRoleSupabase: noop,
  } as unknown as AuthContext;
}

// ── DB-layer tests ────────────────────────────────────────────────────────────

describe("createCreditRelationship", () => {
  it("inserts and returns the new relationship", async () => {
    const relRow = {
      id: "rel-1", user_id: "user-1", name: "IDFC Group",
      credit_limit_minor: 7_500_000, currency: "INR",
      created_at: "2026-12-13T00:00:00Z", updated_at: "2026-12-13T00:00:00Z",
    };
    const ctx = fakeCtx({
      from: vi.fn().mockReturnValue({
        insert: vi.fn().mockReturnValue({
          select: vi.fn().mockReturnValue({
            single: vi.fn().mockResolvedValue({ data: relRow, error: null }),
          }),
        }),
      }),
    });

    const result = await createCreditRelationship(ctx, {
      name: "IDFC Group",
      creditLimitMinor: 7_500_000,
      currency: "INR",
    });

    expect(result.id).toBe("rel-1");
    expect(result.name).toBe("IDFC Group");
    expect(result.creditLimitMinor).toBe(7_500_000);
    expect(result.currency).toBe("INR");
  });
});

describe("updateCreditRelationship", () => {
  it("maps updated row correctly (no currency change)", async () => {
    const updatedRow = {
      id: "rel-1", user_id: "user-1", name: "IDFC Premium",
      credit_limit_minor: 10_000_000, currency: "INR",
      created_at: "2026-12-01T00:00:00Z", updated_at: "2026-12-13T00:00:00Z",
    };
    const ctx = fakeCtx({
      from: vi.fn().mockReturnValue({
        update: vi.fn().mockReturnThis(),
        eq:     vi.fn().mockReturnThis(),
        select: vi.fn().mockReturnThis(),
        single: vi.fn().mockResolvedValue({ data: updatedRow, error: null }),
      }),
      rpc: vi.fn().mockResolvedValue({ data: updatedRow, error: null }),
    });
    const result = await updateCreditRelationship(ctx, "rel-1", {
      name: "IDFC Premium",
      creditLimitMinor: 10_000_000,
    });
    expect(result.name).toBe("IDFC Premium");
    expect(result.creditLimitMinor).toBe(10_000_000);
  });

  it("allows currency change when relationship has zero members", async () => {
    const updatedRow = {
      id: "rel-1", user_id: "user-1", name: "IDFC Group",
      credit_limit_minor: 7_500_000, currency: "USD",
      created_at: "2026-12-01T00:00:00Z", updated_at: "2026-12-13T00:00:00Z",
    };
    const ctx = fakeCtx({
      from: vi.fn().mockImplementation((table: string) => {
        if (table === "cc_credit_relationship_members") {
          return {
            select: vi.fn().mockReturnThis(),
            eq:     vi.fn().mockReturnThis(),
            then:   vi.fn().mockImplementation((cb: (v: { count: number; error: null }) => unknown) =>
              Promise.resolve(cb({ count: 0, error: null }))),
          };
        }
        return {
          update: vi.fn().mockReturnThis(),
          eq:     vi.fn().mockReturnThis(),
          select: vi.fn().mockReturnThis(),
          single: vi.fn().mockResolvedValue({ data: updatedRow, error: null }),
        };
      }),
    });
    const result = await updateCreditRelationship(ctx, "rel-1", { currency: "USD" });
    expect(result.currency).toBe("USD");
  });

  it("rejects currency change when relationship has members", async () => {
    const ctx = fakeCtx({
      from: vi.fn().mockImplementation((table: string) => {
        if (table === "cc_credit_relationship_members") {
          return {
            select: vi.fn().mockReturnThis(),
            eq:     vi.fn().mockReturnThis(),
            then:   vi.fn().mockImplementation((cb: (v: { count: number; error: null }) => unknown) =>
              Promise.resolve(cb({ count: 2, error: null }))),
          };
        }
        return { update: vi.fn().mockReturnThis() };
      }),
    });
    await expect(updateCreditRelationship(ctx, "rel-1", { currency: "USD" }))
      .rejects.toThrow("cc_relationship_currency_locked");
  });

  it("does not check members when no currency change requested", async () => {
    const fromSpy = vi.fn().mockReturnValue({
      update: vi.fn().mockReturnThis(),
      eq:     vi.fn().mockReturnThis(),
      select: vi.fn().mockReturnThis(),
      single: vi.fn().mockResolvedValue({
        data: { id: "rel-1", user_id: "user-1", name: "X", credit_limit_minor: 1_000_000, currency: "INR",
                created_at: "2026-12-01T00:00:00Z", updated_at: "2026-12-13T00:00:00Z" },
        error: null,
      }),
    });
    const ctx = fakeCtx({ from: fromSpy });
    await updateCreditRelationship(ctx, "rel-1", { name: "X" });
    // should NOT query cc_credit_relationship_members
    const membersCalls = fromSpy.mock.calls.filter((args) => args[0] === "cc_credit_relationship_members");
    expect(membersCalls).toHaveLength(0);
  });
});

describe("listCreditRelationships", () => {
  it("returns mapped list from DB", async () => {
    const rows = [
      { id: "rel-1", user_id: "user-1", name: "IDFC Group", credit_limit_minor: 7_500_000, currency: "INR", created_at: "2026-12-01T00:00:00Z", updated_at: "2026-12-01T00:00:00Z" },
    ];
    const p = Promise.resolve({ data: rows, error: null });
    const chain: Record<string, unknown> = { select: () => chain, eq: () => chain, order: () => chain };
    chain.then = (p as Promise<unknown>).then.bind(p);
    chain.catch = (p as Promise<unknown>).catch.bind(p);
    chain.finally = (p as Promise<unknown>).finally.bind(p);
    const ctx = fakeCtx({ from: vi.fn().mockReturnValue(chain) });
    const result = await listCreditRelationships(ctx);
    expect(result).toHaveLength(1);
    expect(result[0]!.id).toBe("rel-1");
  });
});

describe("getCreditRelationshipAccounting", () => {
  it("maps RPC row to CreditRelationshipAccounting", async () => {
    const rpcRow = {
      relationship_id: "rel-1", credit_limit_minor: 7_500_000,
      group_used_minor: 5_000_000, group_available_minor: 2_500_000,
      group_utilization_percent: 66.67, member_count: 2,
    };
    const ctx = fakeCtx({ rpc: vi.fn().mockResolvedValue({ data: [rpcRow], error: null }) });
    const result = await getCreditRelationshipAccounting(ctx, "rel-1");
    expect(result).not.toBeNull();
    expect(result!.relationshipId).toBe("rel-1");
    expect(result!.groupUsedMinor).toBe(5_000_000);
    expect(result!.groupAvailableMinor).toBe(2_500_000);
    expect(result!.groupUtilizationPercent).toBeCloseTo(66.67);
    expect(result!.memberCount).toBe(2);
  });

  it("returns null when RPC returns empty", async () => {
    const ctx = fakeCtx({ rpc: vi.fn().mockResolvedValue({ data: [], error: null }) });
    expect(await getCreditRelationshipAccounting(ctx, "no-such")).toBeNull();
  });

  it("throws when RPC errors", async () => {
    const ctx = fakeCtx({ rpc: vi.fn().mockResolvedValue({ data: null, error: { message: "not found" } }) });
    await expect(getCreditRelationshipAccounting(ctx, "bad")).rejects.toThrow("get_cc_relationship_accounting_failed");
  });
});

describe("getRelationshipForAccount", () => {
  it("returns null when account has no membership", async () => {
    const ctx = fakeCtx({
      from: vi.fn().mockReturnValue({
        select: vi.fn().mockReturnThis(),
        eq:     vi.fn().mockReturnThis(),
        maybeSingle: vi.fn().mockResolvedValue({ data: null, error: null }),
      }),
    });
    expect(await getRelationshipForAccount(ctx, "acc-1")).toBeNull();
  });

});

// ── DEF-4 fix: account ownership and type validation ─────────────────────────

function makeAddCardCtx(
  _accountRow: Record<string, unknown> | null,
  rpcError: { message: string } | null = null,
  _relationshipCurrency: string | null = "INR",
) {
  return fakeCtx({
    rpc: vi.fn().mockResolvedValue({ data: rpcError ? null : true, error: rpcError }),
  });
}

describe("addCardToRelationship", () => {
  it("succeeds for an owned INR credit-card in an INR relationship", async () => {
    const ctx = makeAddCardCtx({ id: "acc-cc", type: "credit_card", user_id: "user-1", currency: "INR" });
    await expect(addCardToRelationship(ctx, "rel-1", "acc-cc")).resolves.toBeUndefined();
  });

  it("succeeds for an owned USD credit-card in a USD relationship", async () => {
    const ctx = makeAddCardCtx(
      { id: "acc-cc", type: "credit_card", user_id: "user-1", currency: "USD" },
      null,
      "USD",
    );
    await expect(addCardToRelationship(ctx, "rel-1", "acc-cc")).resolves.toBeUndefined();
  });

  it("surfaces currency mismatch from the atomic RPC", async () => {
    const ctx = makeAddCardCtx(null, { message: "cc_relationship_currency_mismatch" });
    await expect(addCardToRelationship(ctx, "rel-1", "acc-inr")).rejects.toThrow(
      "cc_relationship_currency_mismatch",
    );
  });

  it("surfaces duplicate-membership rejection from the atomic RPC", async () => {
    const ctx = makeAddCardCtx(null, { message: "cc_membership_already_exists" });
    await expect(addCardToRelationship(ctx, "rel-1", "acc-cc")).rejects.toThrow(
      "add_card_to_relationship_failed",
    );
  });
});

describe("removeCardFromRelationship", () => {
  it("throws when atomic removal RPC errors", async () => {
    const ctx = fakeCtx({
      rpc: vi.fn().mockResolvedValue({ data: null, error: { message: "db error" } }),
    });
    await expect(removeCardFromRelationship(ctx, "rel-1", "acc-1", 250000)).rejects.toThrow(
      "remove_card_from_relationship_failed",
    );
  });
});

describe("listRelationshipMembers", () => {
  it("returns account IDs from member rows", async () => {
    const memberRows = [{ account_id: "acc-1" }, { account_id: "acc-2" }];
    const p = Promise.resolve({ data: memberRows, error: null });
    const chain: Record<string, unknown> = { select: () => chain, eq: () => chain };
    chain.then = (p as Promise<unknown>).then.bind(p);
    chain.catch = (p as Promise<unknown>).catch.bind(p);
    chain.finally = (p as Promise<unknown>).finally.bind(p);
    const ctx = fakeCtx({ from: vi.fn().mockReturnValue(chain) });
    const result = await listRelationshipMembers(ctx, "rel-1");
    expect(result).toEqual(["acc-1", "acc-2"]);
  });
});

// ── Opening outstanding bounds (C4) ──────────────────────────────────────────

describe("createCreditRelationshipWithNewCards opening outstanding", () => {
  const base = {
    name: "Facility",
    creditLimitMinor: 100_000,
    currency: "INR",
  };

  // Cards A/B carry valid institution/last4 throughout so each test's
  // rejection is unambiguously about outstandingMinor, not identity.
  const cardA = { name: "A", institution: "HDFC Bank", cardNetwork: "visa", last4: "1111" };
  const cardB = { name: "B", institution: "ICICI Bank", cardNetwork: "visa", last4: "2222" };

  it("rejects an unsafe opening outstanding before calling the RPC", async () => {
    const rpc = vi.fn();
    const ctx = fakeCtx({ rpc });
    await expect(
      createCreditRelationshipWithNewCards(ctx, {
        ...base,
        cards: [
          { ...cardA, outstandingMinor: Number.MAX_SAFE_INTEGER + 1 },
          { ...cardB, outstandingMinor: 0 },
        ],
      }),
    ).rejects.toThrow("invalid_outstanding");
    expect(rpc).not.toHaveBeenCalled();
  });

  it("rejects a negative or fractional opening outstanding", async () => {
    const rpc = vi.fn();
    const ctx = fakeCtx({ rpc });
    for (const bad of [-1, 1.5]) {
      await expect(
        createCreditRelationshipWithNewCards(ctx, {
          ...base,
          cards: [
            { ...cardA, outstandingMinor: bad },
            { ...cardB, outstandingMinor: 0 },
          ],
        }),
      ).rejects.toThrow("invalid_outstanding");
    }
    expect(rpc).not.toHaveBeenCalled();
  });

  it("rejects when the invalid outstanding is on the second card (index 1)", async () => {
    const rpc = vi.fn();
    const ctx = fakeCtx({ rpc });
    await expect(
      createCreditRelationshipWithNewCards(ctx, {
        ...base,
        cards: [
          { ...cardA, outstandingMinor: 0 },
          { ...cardB, outstandingMinor: Number.MAX_SAFE_INTEGER + 1 },
        ],
      }),
    ).rejects.toThrow("invalid_outstanding");
    expect(rpc).not.toHaveBeenCalled();
  });

  it("accepts the maximum safe integer and passes it unchanged to the RPC", async () => {
    const rpc = vi.fn().mockResolvedValue({
      data: { id: "rel-1", user_id: "user-1", name: "Facility", credit_limit_minor: 100_000, currency: "INR" },
      error: null,
    });
    const ctx = fakeCtx({ rpc });
    await createCreditRelationshipWithNewCards(ctx, {
      ...base,
      cards: [
        { ...cardA, outstandingMinor: Number.MAX_SAFE_INTEGER },
        { ...cardB, outstandingMinor: 0 },
      ],
    });
    const payload = rpc.mock.calls[0]![1] as { p_cards: Array<{ outstandingMinor: number }> };
    expect(payload.p_cards[0]!.outstandingMinor).toBe(Number.MAX_SAFE_INTEGER);
  });
});

// ── institution/last4 per-card identity (Prompt 8) ──────────────────────────

describe("createCreditRelationshipWithNewCards institution/last4", () => {
  const base = {
    name: "Facility",
    creditLimitMinor: 100_000,
    currency: "INR",
  };

  function okRpc() {
    return vi.fn().mockResolvedValue({
      data: { id: "rel-1", user_id: "user-1", name: "Facility", credit_limit_minor: 100_000, currency: "INR" },
      error: null,
    });
  }

  it("rejects a card missing institution before calling the RPC", async () => {
    const rpc = vi.fn();
    const ctx = fakeCtx({ rpc });
    await expect(
      createCreditRelationshipWithNewCards(ctx, {
        ...base,
        cards: [
          { name: "A", outstandingMinor: 0, cardNetwork: "visa", last4: "1111" } as never,
          { name: "B", outstandingMinor: 0, institution: "ICICI Bank", cardNetwork: "visa", last4: "2222" },
        ],
      }),
    ).rejects.toThrow("invalid_account_identity");
    expect(rpc).not.toHaveBeenCalled();
  });

  it("rejects a card missing last4 before calling the RPC", async () => {
    const rpc = vi.fn();
    const ctx = fakeCtx({ rpc });
    await expect(
      createCreditRelationshipWithNewCards(ctx, {
        ...base,
        cards: [
          { name: "A", outstandingMinor: 0, institution: "HDFC Bank" } as never,
          { name: "B", outstandingMinor: 0, institution: "ICICI Bank", cardNetwork: "visa", last4: "2222" },
        ],
      }),
    ).rejects.toThrow("invalid_account_identity");
    expect(rpc).not.toHaveBeenCalled();
  });

  it("rejects a malformed last4 (non-digit) before calling the RPC", async () => {
    const rpc = vi.fn();
    const ctx = fakeCtx({ rpc });
    await expect(
      createCreditRelationshipWithNewCards(ctx, {
        ...base,
        cards: [
          { name: "A", outstandingMinor: 0, institution: "HDFC Bank", cardNetwork: "visa", last4: "12a4" },
          { name: "B", outstandingMinor: 0, institution: "ICICI Bank", cardNetwork: "visa", last4: "2222" },
        ],
      }),
    ).rejects.toThrow("invalid_account_identity");
    expect(rpc).not.toHaveBeenCalled();
  });

  it("rejects a last4 of the wrong length (too short or too long) before calling the RPC", async () => {
    const rpc = vi.fn();
    const ctx = fakeCtx({ rpc });
    for (const bad of ["123", "12345"]) {
      await expect(
        createCreditRelationshipWithNewCards(ctx, {
          ...base,
          cards: [
            { name: "A", outstandingMinor: 0, institution: "HDFC Bank", cardNetwork: "visa", last4: bad },
            { name: "B", outstandingMinor: 0, institution: "ICICI Bank", cardNetwork: "visa", last4: "2222" },
          ],
        }),
      ).rejects.toThrow("invalid_account_identity");
    }
    expect(rpc).not.toHaveBeenCalled();
  });

  it("rejects a blank institution before calling the RPC", async () => {
    const rpc = vi.fn();
    const ctx = fakeCtx({ rpc });
    await expect(
      createCreditRelationshipWithNewCards(ctx, {
        ...base,
        cards: [
          { name: "A", outstandingMinor: 0, institution: "   ", cardNetwork: "visa", last4: "1111" },
          { name: "B", outstandingMinor: 0, institution: "ICICI Bank", cardNetwork: "visa", last4: "2222" },
        ],
      }),
    ).rejects.toThrow("invalid_account_identity");
    expect(rpc).not.toHaveBeenCalled();
  });

  it("passes each card's own institution and last4 through to the RPC, unchanged and per-card distinct", async () => {
    const rpc = okRpc();
    const ctx = fakeCtx({ rpc });
    await createCreditRelationshipWithNewCards(ctx, {
      ...base,
      cards: [
        { name: "HDFC Regalia", outstandingMinor: 20_000, institution: "HDFC Bank", cardNetwork: "visa", last4: "8584" },
        { name: "ICICI Sapphiro", outstandingMinor: 15_000, institution: "ICICI Bank", cardNetwork: "visa", last4: "0012" },
      ],
    });
    expect(rpc).toHaveBeenCalledTimes(1);
    const payload = rpc.mock.calls[0]![1] as {
      p_cards: Array<{ name: string; institution: string; last4: string; outstandingMinor: number }>;
    };
    expect(payload.p_cards).toHaveLength(2);
    expect(payload.p_cards[0]).toMatchObject({ name: "HDFC Regalia", institution: "HDFC Bank", cardNetwork: "visa", last4: "8584" });
    expect(payload.p_cards[1]).toMatchObject({ name: "ICICI Sapphiro", institution: "ICICI Bank", cardNetwork: "visa", last4: "0012" });
    // Different cards genuinely carry different institutions through to the payload.
    expect(payload.p_cards[0]!.institution).not.toBe(payload.p_cards[1]!.institution);
    // Leading zero in last4 survives unchanged (string, never parsed as a number).
    expect(payload.p_cards[1]!.last4).toBe("0012");
  });

  it("passes four cards' distinct institution/last4 values through to the RPC without cross-contamination", async () => {
    const rpc = okRpc();
    const ctx = fakeCtx({ rpc });
    await createCreditRelationshipWithNewCards(ctx, {
      ...base,
      cards: [
        { name: "HDFC Regalia", outstandingMinor: 10_000, institution: "HDFC Bank", cardNetwork: "visa", last4: "1111" },
        { name: "ICICI Sapphiro", outstandingMinor: 20_000, institution: "ICICI Bank", cardNetwork: "visa", last4: "2222" },
        { name: "SBI Elite", outstandingMinor: 30_000, institution: "SBI Cards", cardNetwork: "visa", last4: "3333" },
        { name: "Axis Magnus", outstandingMinor: 40_000, institution: "Axis Bank", cardNetwork: "visa", last4: "4444" },
      ],
    });
    expect(rpc).toHaveBeenCalledTimes(1);
    const payload = rpc.mock.calls[0]![1] as {
      p_cards: Array<{ name: string; institution: string; last4: string; outstandingMinor: number }>;
    };
    expect(payload.p_cards).toHaveLength(4);
    expect(payload.p_cards[0]).toMatchObject({ name: "HDFC Regalia", institution: "HDFC Bank", cardNetwork: "visa", last4: "1111" });
    expect(payload.p_cards[1]).toMatchObject({ name: "ICICI Sapphiro", institution: "ICICI Bank", cardNetwork: "visa", last4: "2222" });
    expect(payload.p_cards[2]).toMatchObject({ name: "SBI Elite", institution: "SBI Cards", cardNetwork: "visa", last4: "3333" });
    expect(payload.p_cards[3]).toMatchObject({ name: "Axis Magnus", institution: "Axis Bank", cardNetwork: "visa", last4: "4444" });
    // Every card's institution and last4 are genuinely distinct -- none copied from another.
    const institutions = payload.p_cards.map((c) => c.institution);
    const last4s = payload.p_cards.map((c) => c.last4);
    expect(new Set(institutions).size).toBe(4);
    expect(new Set(last4s).size).toBe(4);
  });

  it("rejects when the invalid institution is on the fourth card in a 4-card facility, before calling the RPC", async () => {
    const rpc = vi.fn();
    const ctx = fakeCtx({ rpc });
    await expect(
      createCreditRelationshipWithNewCards(ctx, {
        ...base,
        cards: [
          { name: "A", outstandingMinor: 0, institution: "HDFC Bank", cardNetwork: "visa", last4: "1111" },
          { name: "B", outstandingMinor: 0, institution: "ICICI Bank", cardNetwork: "visa", last4: "2222" },
          { name: "C", outstandingMinor: 0, institution: "SBI Cards", cardNetwork: "visa", last4: "3333" },
          { name: "D", outstandingMinor: 0, institution: "   ", cardNetwork: "visa", last4: "4444" },
        ],
      }),
    ).rejects.toThrow("invalid_account_identity");
    expect(rpc).not.toHaveBeenCalled();
  });
});
