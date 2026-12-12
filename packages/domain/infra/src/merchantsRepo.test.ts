import { describe, expect, it, vi } from "vitest";
import {
  createMerchant,
  getMerchant,
  updateMerchant,
  searchMerchantsIndexed,
  upsertMerchantByNormalizedName,
  appendMerchantAlias,
  findConfirmedMerchantByAlias,
  findVerifiedMerchant,
  type MerchantRow,
} from "./merchantsRepo.js";

const USER_ID = "user-abc";
const MERCHANT_ID = "merchant-123";

describe("findVerifiedMerchant", () => {
  it("uses the common confidence-gated database matcher and scoped merchant read", async () => {
    const rpc = vi.fn().mockResolvedValue({ data: MERCHANT_ID, error: null });
    const client = Object.assign(selectSingleClient(row()) as object, { rpc }) as never;
    const result = await findVerifiedMerchant(client, USER_ID, "SWIGGY INSTAMART");
    expect(result?.id).toBe(MERCHANT_ID);
    expect(rpc).toHaveBeenCalledWith("resolve_merchant_identity", { p_user_id: USER_ID, p_raw_name: "SWIGGY INSTAMART" });
  });
  it("returns null for unknown or ambiguous names without fetching another identity", async () => {
    const from = vi.fn();
    expect(await findVerifiedMerchant({ rpc: async () => ({ data: null, error: null }), from } as never, USER_ID, "Unknown")).toBeNull();
    expect(from).not.toHaveBeenCalled();
  });
  it("propagates lookup errors so recovery jobs can report them", async () => {
    await expect(findVerifiedMerchant({ rpc: async () => ({ data: null, error: new Error("lookup failed") }) } as never, USER_ID, "Instamart")).rejects.toThrow("lookup failed");
  });
});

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

describe("appendMerchantAlias", () => {
  it("appends a new alias to a private merchant", async () => {
    let written: string[] | undefined;
    const client = {
      from: () => ({
        select: () => ({
          eq: () => ({
            eq: () => ({
              maybeSingle: async () => ({ data: { id: MERCHANT_ID, aliases: ["existing"] }, error: null }),
            }),
          }),
        }),
        update: (r: { aliases: string[] }) => {
          written = r.aliases;
          return { eq: () => ({ eq: () => Promise.resolve({ error: null }) }) };
        },
      }),
    } as never;
    await appendMerchantAlias(client, USER_ID, MERCHANT_ID, "swiggy order");
    expect(written).toEqual(["existing", "swiggy order"]);
  });

  it("is idempotent — does not duplicate existing alias", async () => {
    let updateCalled = false;
    const client = {
      from: () => ({
        select: () => ({
          eq: () => ({
            eq: () => ({
              maybeSingle: async () => ({ data: { id: MERCHANT_ID, aliases: ["swiggy order"] }, error: null }),
            }),
          }),
        }),
        update: () => {
          updateCalled = true;
          return { eq: () => ({ eq: () => Promise.resolve({ error: null }) }) };
        },
      }),
    } as never;
    await appendMerchantAlias(client, USER_ID, MERCHANT_ID, "swiggy order");
    expect(updateCalled).toBe(false);
  });

  it("skips shared merchants (user_id IS NULL — data is null)", async () => {
    let updateCalled = false;
    const client = {
      from: () => ({
        select: () => ({
          eq: () => ({
            eq: () => ({
              maybeSingle: async () => ({ data: null, error: null }),
            }),
          }),
        }),
        update: () => {
          updateCalled = true;
          return { eq: () => ({ eq: () => Promise.resolve({ error: null }) }) };
        },
      }),
    } as never;
    await appendMerchantAlias(client, USER_ID, MERCHANT_ID, "some alias");
    expect(updateCalled).toBe(false);
  });

  it("is a no-op for empty alias", async () => {
    let queryCalled = false;
    const client = {
      from: () => {
        queryCalled = true;
        return {};
      },
    } as never;
    await appendMerchantAlias(client, USER_ID, MERCHANT_ID, "");
    expect(queryCalled).toBe(false);
  });
});

describe("findConfirmedMerchantByAlias", () => {
  it("returns merchant matching alias for this user", async () => {
    const r = row({ verification_status: "user_confirmed" });
    const client = {
      from: () => ({
        select: () => ({
          eq: () => ({
            eq: () => ({
              contains: () => ({
                maybeSingle: async () => ({ data: r, error: null }),
              }),
            }),
          }),
        }),
      }),
    } as never;
    const result = await findConfirmedMerchantByAlias(client, USER_ID, "swiggy order");
    expect(result?.id).toBe(MERCHANT_ID);
  });

  it("returns null when no alias match", async () => {
    const client = {
      from: () => ({
        select: () => ({
          eq: () => ({
            eq: () => ({
              contains: () => ({
                maybeSingle: async () => ({ data: null, error: null }),
              }),
            }),
          }),
        }),
      }),
    } as never;
    const result = await findConfirmedMerchantByAlias(client, USER_ID, "unknown");
    expect(result).toBeNull();
  });

  it("returns null for empty alias without querying", async () => {
    let queryCalled = false;
    const client = { from: () => { queryCalled = true; return {}; } } as never;
    const result = await findConfirmedMerchantByAlias(client, USER_ID, "");
    expect(result).toBeNull();
    expect(queryCalled).toBe(false);
  });

  it("user isolation — only queries rows scoped to userId", async () => {
    let capturedUserId: string | undefined;
    const client = {
      from: () => ({
        select: () => ({
          eq: (k: string, v: string) => {
            if (k === "user_id") capturedUserId = v;
            return {
              eq: () => ({
                contains: () => ({
                  maybeSingle: async () => ({ data: null, error: null }),
                }),
              }),
            };
          },
        }),
      }),
    } as never;
    await findConfirmedMerchantByAlias(client, "user-xyz", "swiggy order");
    expect(capturedUserId).toBe("user-xyz");
  });
});
