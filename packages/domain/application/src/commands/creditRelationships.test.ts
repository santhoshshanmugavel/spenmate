import { describe, it, expect, vi } from "vitest";
import type { AuthContext } from "../types.js";
import {
  createCreditRelationship,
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
  accountRow: Record<string, unknown> | null,
  insertError: { message: string } | null = null,
  relationshipCurrency: string | null = "INR",
) {
  const insertResult = { error: insertError };
  const relRow = relationshipCurrency != null ? { currency: relationshipCurrency } : null;
  return fakeCtx({
    from: vi.fn().mockImplementation((table: string) => {
      if (table === "accounts") {
        return {
          select: vi.fn().mockReturnThis(),
          eq:     vi.fn().mockReturnThis(),
          maybeSingle: vi.fn().mockResolvedValue({ data: accountRow, error: null }),
        };
      }
      if (table === "cc_credit_relationships") {
        return {
          select: vi.fn().mockReturnThis(),
          eq:     vi.fn().mockReturnThis(),
          maybeSingle: vi.fn().mockResolvedValue({ data: relRow, error: null }),
        };
      }
      // cc_credit_relationship_members insert
      return { insert: vi.fn().mockResolvedValue(insertResult) };
    }),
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

  it("rejects an INR card in a USD relationship (currency mismatch)", async () => {
    const ctx = makeAddCardCtx(
      { id: "acc-inr", type: "credit_card", user_id: "user-1", currency: "INR" },
      null,
      "USD",
    );
    await expect(addCardToRelationship(ctx, "rel-1", "acc-inr")).rejects.toThrow(
      "cc_relationship_currency_mismatch",
    );
  });

  it("rejects a USD card in an INR relationship (currency mismatch)", async () => {
    const ctx = makeAddCardCtx(
      { id: "acc-usd", type: "credit_card", user_id: "user-1", currency: "USD" },
      null,
      "INR",
    );
    await expect(addCardToRelationship(ctx, "rel-1", "acc-usd")).rejects.toThrow(
      "cc_relationship_currency_mismatch",
    );
  });

  it("rejects when account currency is missing/empty", async () => {
    const ctx = makeAddCardCtx(
      { id: "acc-nocur", type: "credit_card", user_id: "user-1", currency: "" },
      null,
      "INR",
    );
    await expect(addCardToRelationship(ctx, "rel-1", "acc-nocur")).rejects.toThrow(
      "cc_relationship_currency_mismatch",
    );
  });

  it("rejects when relationship is not found (RLS returns null)", async () => {
    const ctx = makeAddCardCtx(
      { id: "acc-cc", type: "credit_card", user_id: "user-1", currency: "INR" },
      null,
      null, // relationship not found
    );
    await expect(addCardToRelationship(ctx, "rel-99", "acc-cc")).rejects.toThrow(
      "relationship_not_found",
    );
  });

  it("rejects an owned bank account", async () => {
    const ctx = makeAddCardCtx({ id: "acc-bank", type: "bank", user_id: "user-1", currency: "INR" });
    await expect(addCardToRelationship(ctx, "rel-1", "acc-bank")).rejects.toThrow(
      "account_not_credit_card",
    );
  });

  it("rejects an owned cash account", async () => {
    const ctx = makeAddCardCtx({ id: "acc-cash", type: "cash", user_id: "user-1", currency: "INR" });
    await expect(addCardToRelationship(ctx, "rel-1", "acc-cash")).rejects.toThrow(
      "account_not_credit_card",
    );
  });

  it("rejects an account belonging to another user (RLS returns null)", async () => {
    // The accounts SELECT uses eq("user_id", ctx.userId), so another user's
    // account is invisible: maybeSingle returns null.
    const ctx = makeAddCardCtx(null);
    await expect(addCardToRelationship(ctx, "rel-1", "acc-other")).rejects.toThrow(
      "account_not_found",
    );
  });

  it("rejects a missing account", async () => {
    const ctx = makeAddCardCtx(null);
    await expect(addCardToRelationship(ctx, "rel-1", "acc-missing")).rejects.toThrow(
      "account_not_found",
    );
  });

  it("propagates a duplicate-membership DB error after validation passes", async () => {
    const ctx = makeAddCardCtx(
      { id: "acc-cc", type: "credit_card", user_id: "user-1", currency: "INR" },
      { message: "duplicate key value violates unique constraint" },
    );
    await expect(addCardToRelationship(ctx, "rel-1", "acc-cc")).rejects.toThrow(
      "add_card_to_relationship_failed",
    );
  });

  it("throws when insert errors after a valid account lookup", async () => {
    const ctx = makeAddCardCtx(
      { id: "acc-cc", type: "credit_card", user_id: "user-1", currency: "INR" },
      { message: "foreign key violation" },
    );
    await expect(addCardToRelationship(ctx, "rel-1", "acc-cc")).rejects.toThrow(
      "add_card_to_relationship_failed",
    );
  });
});

describe("removeCardFromRelationship", () => {
  it("throws when delete errors", async () => {
    const ctx = fakeCtx({
      from: vi.fn().mockReturnValue({
        delete: vi.fn().mockReturnValue({
          eq: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              eq: vi.fn().mockResolvedValue({ error: { message: "db error" } }),
            }),
          }),
        }),
      }),
    });
    await expect(removeCardFromRelationship(ctx, "rel-1", "acc-1")).rejects.toThrow(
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
