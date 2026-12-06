import { describe, expect, it } from "vitest";
import {
  createMerchant,
  getMerchant,
  updateMerchant,
  searchMerchantsIndexed,
  upsertMerchantByNormalizedName,
  type MerchantRow,
} from "./merchantsRepo.js";

const USER_ID = "user-abc";
const MERCHANT_ID = "merchant-123";

function row(overrides: Partial<MerchantRow> = {}): MerchantRow {
  return {
    id: MERCHANT_ID,
    user_id: USER_ID,
    canonical_name: "Swiggy",
    normalized_name: "swiggy",
    entity_type: "business",
    aliases: ["swiggy food"],
    website_domain: "swiggy.com",
    verification_status: "unverified",
    identity_source: "inferred",
    logo_asset_id: null,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
    ...overrides,
  };
}

function insertClient(returned: MerchantRow) {
  return {
    from: () => ({
      insert: () => ({ select: () => ({ single: async () => ({ data: returned, error: null }) }) }),
    }),
  } as never;
}

function selectSingleClient(returned: MerchantRow | null) {
  return {
    from: () => ({
      select: () => ({
        eq: () => ({
          or: () => ({ maybeSingle: async () => ({ data: returned, error: null }) }),
        }),
      }),
    }),
  } as never;
}

function updateClient(returned: MerchantRow) {
  return {
    from: () => ({
      update: () => ({
        eq: () => ({
          eq: () => ({ select: () => ({ single: async () => ({ data: returned, error: null }) }) }),
        }),
      }),
    }),
  } as never;
}

describe("createMerchant", () => {
  it("inserts and returns the new merchant", async () => {
    const r = row();
    const result = await createMerchant(insertClient(r), {
      userId: USER_ID,
      canonicalName: "Swiggy",
      normalizedName: "swiggy",
    });
    expect(result.canonical_name).toBe("Swiggy");
  });

  it("throws on DB error", async () => {
    const client = {
      from: () => ({
        insert: () => ({ select: () => ({ single: async () => ({ data: null, error: new Error("DB") }) }) }),
      }),
    } as never;
    await expect(createMerchant(client, { userId: USER_ID, canonicalName: "X", normalizedName: "x" })).rejects.toThrow("DB");
  });
});

describe("getMerchant", () => {
  it("returns merchant when found", async () => {
    const r = row();
    const result = await getMerchant(selectSingleClient(r), USER_ID, MERCHANT_ID);
    expect(result?.id).toBe(MERCHANT_ID);
  });

  it("returns null when not found", async () => {
    const result = await getMerchant(selectSingleClient(null), USER_ID, MERCHANT_ID);
    expect(result).toBeNull();
  });
});

describe("updateMerchant", () => {
  it("applies patch and returns updated merchant", async () => {
    const updated = row({ verification_status: "user_confirmed" });
    const result = await updateMerchant(updateClient(updated), USER_ID, MERCHANT_ID, {
      verificationStatus: "user_confirmed",
    });
    expect(result.verification_status).toBe("user_confirmed");
  });
});

describe("searchMerchantsIndexed", () => {
  it("returns empty array for empty query", async () => {
    const client = { from: () => ({}) } as never;
    const result = await searchMerchantsIndexed(client, USER_ID, "", 10);
    expect(result).toEqual([]);
  });

  it("merges name and alias results, deduplicates by id", async () => {
    const r = row();
    // Both name and alias queries return the same merchant — dedup should give 1
    const client = {
      from: () => ({
        select: () => ({
          ilike: () => ({
            or: () => ({
              limit: () => ({
                order: async () => ({ data: [r], error: null }),
              }),
            }),
          }),
          contains: () => ({
            or: () => ({
              limit: async () => ({ data: [r], error: null }),
            }),
          }),
        }),
      }),
    } as never;
    const result = await searchMerchantsIndexed(client, USER_ID, "swiggy", 10);
    expect(result).toHaveLength(1);
    expect(result[0]!.id).toBe(MERCHANT_ID);
  });
});

describe("upsertMerchantByNormalizedName", () => {
  it("returns existing merchant when found", async () => {
    const r = row();
    const client = {
      from: () => ({
        select: () => ({
          eq: () => ({
            or: () => ({ maybeSingle: async () => ({ data: r, error: null }) }),
          }),
        }),
      }),
    } as never;
    const result = await upsertMerchantByNormalizedName(client, USER_ID, {
      userId: USER_ID,
      canonicalName: "Swiggy",
      normalizedName: "swiggy",
    });
    expect(result.id).toBe(MERCHANT_ID);
  });

  it("creates a new merchant when none found", async () => {
    const r = row();
    const client = {
      from: () => ({
        select: () => ({
          eq: () => ({
            or: () => ({ maybeSingle: async () => ({ data: null, error: null }) }),
          }),
        }),
        insert: () => ({ select: () => ({ single: async () => ({ data: r, error: null }) }) }),
      }),
    } as never;
    const result = await upsertMerchantByNormalizedName(client, USER_ID, {
      userId: USER_ID,
      canonicalName: "Swiggy",
      normalizedName: "swiggy",
    });
    expect(result.id).toBe(MERCHANT_ID);
  });
});
