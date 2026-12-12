import { describe, expect, it, vi, beforeEach } from "vitest";
import {
  resolveMerchant,
  resolveMerchantBatch,
  searchMerchants,
  confirmMerchantForTransaction,
  inferDomainFromRawText,
  type ResolveMerchantInput,
} from "./merchantResolver.js";
import type { MerchantRow } from "@spencare/domain-infra";

const USER_ID = "user-abc";
const MERCHANT_ID = "merchant-123";

function merchant(overrides: Partial<MerchantRow> = {}): MerchantRow {
  return {
    id: MERCHANT_ID,
    user_id: USER_ID,
    canonical_name: "Swiggy",
    normalized_name: "swiggy",
    entity_type: "business",
    aliases: [],
    website_domain: "swiggy.com",
    verification_status: "unverified",
    identity_source: "inferred",
    logo_asset_id: null,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
    ...overrides,
  };
}

vi.mock("@spencare/domain-infra", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@spencare/domain-infra")>();
  return {
    ...actual,
    searchMerchantsIndexed: vi.fn(),
    getMerchantsByNormalizedNames: vi.fn(),
    findVerifiedMerchant: vi.fn(),
    getMerchant: vi.fn(),
    updateMerchant: vi.fn(),
    linkTransactionMerchant: vi.fn(),
    findConfirmedMerchantByNormalizedName: vi.fn(),
    findConfirmedMerchantByAlias: vi.fn(),
    appendMerchantAlias: vi.fn(),
    findMerchantByDomain: vi.fn(),
    getAsset: vi.fn(),
    upsertAsset: vi.fn(),
    uploadMerchantLogo: vi.fn(),
    getMerchantLogoSignedUrl: vi.fn(),
    fetchLogoViaApi: vi.fn(),
    upsertMerchantByNormalizedName: vi.fn(),
    createMerchant: vi.fn(),
  };
});

import * as infraMod from "@spencare/domain-infra";

const mockClient = {} as never;

/** Shorthand: mock all repo calls to return "nothing found" */
function mockNothingFound() {
  vi.mocked(infraMod.getMerchant).mockResolvedValue(null);
  vi.mocked(infraMod.findConfirmedMerchantByNormalizedName).mockResolvedValue(null);
  vi.mocked(infraMod.findConfirmedMerchantByAlias).mockResolvedValue(null);
  vi.mocked(infraMod.searchMerchantsIndexed).mockResolvedValue([]);
  vi.mocked(infraMod.findMerchantByDomain).mockResolvedValue(null);
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(infraMod.getMerchantsByNormalizedNames).mockResolvedValue([]);
  vi.mocked(infraMod.findVerifiedMerchant).mockResolvedValue(null);
});

describe("verified catalogue matching", () => {
  it.each(["Instamart", "SWIGGY INSTAMART", "instamart", "Swiggy Instamart Online", "Instamart order #261211IMALR00409"])(
    "accepts the shared verified match for %s at high confidence",
    async (rawName) => {
      const canonical = merchant({ id: "instamart", canonical_name: "Instamart", normalized_name: "instamart", user_id: null, verification_status: "curated" });
      vi.mocked(infraMod.findVerifiedMerchant).mockResolvedValue(canonical);
      const result = await resolveMerchant(mockClient, USER_ID, { rawName });
      expect(result).toEqual({ merchant: canonical, confidence: "high", tier: 2 });
      expect(infraMod.findVerifiedMerchant).toHaveBeenCalledWith(mockClient, USER_ID, rawName);
    },
  );

  it("resolves one invoice merchant once and reuses it across all eight splits", async () => {
    vi.mocked(infraMod.findVerifiedMerchant).mockResolvedValue(merchant({ id: "instamart", user_id: null, verification_status: "curated" }));
    const results = await resolveMerchantBatch(mockClient, USER_ID, Array.from({ length: 8 }, (_, i) => ({ id: `line-${i}`, rawName: i % 2 ? "INSTAMART" : "Instamart", rawDescription: `Invoice item ${i}` })));
    expect(results.size).toBe(8);
    expect(new Set([...results.values()].map(r => r?.merchant.id))).toEqual(new Set(["instamart"]));
    expect(infraMod.findVerifiedMerchant).toHaveBeenCalledTimes(1);
  });

  it("never reuses a verified name for an unrelated domain with the same normalized name", async () => {
    mockNothingFound();
    vi.mocked(infraMod.findVerifiedMerchant).mockImplementation(async (_client, _user, rawName) =>
      rawName === "Instamart" ? merchant({ id: "instamart", user_id: null, verification_status: "curated" }) : null,
    );
    const results = await resolveMerchantBatch(mockClient, USER_ID, [
      { id: "verified", rawName: "Instamart" },
      { id: "unknown-domain", rawName: "instamart.biz" },
    ]);
    expect(results.get("verified")?.merchant.id).toBe("instamart");
    expect(results.get("unknown-domain")).toBeNull();
  });

  it("propagates catalogue lookup errors for the caller to log rather than silently returning no match", async () => {
    vi.mocked(infraMod.findVerifiedMerchant).mockRejectedValue(new Error("catalogue unavailable"));
    await expect(resolveMerchant(mockClient, USER_ID, { rawName: "Instamart" })).rejects.toThrow("catalogue unavailable");
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Tier 1 — existing user-confirmed merchant_identity_id on this transaction
// ─────────────────────────────────────────────────────────────────────────────
describe("Tier 1 — existing user-confirmed merchant", () => {
  it("returns high confidence when existingMerchantId is user_confirmed", async () => {
    const confirmed = merchant({ verification_status: "user_confirmed" });
    vi.mocked(infraMod.getMerchant).mockResolvedValueOnce(confirmed);

    const result = await resolveMerchant(mockClient, USER_ID, {
      rawName: "Swiggy",
      existingMerchantId: MERCHANT_ID,
    });

    expect(result?.tier).toBe(1);
    expect(result?.confidence).toBe("high");
    expect(result?.merchant.id).toBe(MERCHANT_ID);
  });

  it("falls through when existingMerchantId is unverified", async () => {
    const unverified = merchant({ verification_status: "unverified" });
    vi.mocked(infraMod.getMerchant).mockResolvedValueOnce(unverified);
    // Tier 2+: nothing else found
    vi.mocked(infraMod.findConfirmedMerchantByNormalizedName).mockResolvedValue(null);
    vi.mocked(infraMod.searchMerchantsIndexed).mockResolvedValue([]);
    vi.mocked(infraMod.findMerchantByDomain).mockResolvedValue(null);

    const result = await resolveMerchant(mockClient, USER_ID, {
      rawName: "Swiggy",
      existingMerchantId: MERCHANT_ID,
    });

    expect(result).toBeNull();
  });

  it("falls through when existingMerchantId not found in DB", async () => {
    vi.mocked(infraMod.getMerchant).mockResolvedValueOnce(null);
    vi.mocked(infraMod.findConfirmedMerchantByNormalizedName).mockResolvedValue(null);
    vi.mocked(infraMod.searchMerchantsIndexed).mockResolvedValue([]);
    vi.mocked(infraMod.findMerchantByDomain).mockResolvedValue(null);

    const result = await resolveMerchant(mockClient, USER_ID, {
      rawName: "Swiggy",
      existingMerchantId: "ghost-id",
    });

    expect(result).toBeNull();
  });

  it("does not call tier 2+ when tier 1 matches", async () => {
    const confirmed = merchant({ verification_status: "user_confirmed" });
    vi.mocked(infraMod.getMerchant).mockResolvedValueOnce(confirmed);

    await resolveMerchant(mockClient, USER_ID, {
      rawName: "Swiggy",
      existingMerchantId: MERCHANT_ID,
    });

    expect(vi.mocked(infraMod.findConfirmedMerchantByNormalizedName)).not.toHaveBeenCalled();
    expect(vi.mocked(infraMod.searchMerchantsIndexed)).not.toHaveBeenCalled();
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Tier 2 — user-confirmed private merchant with same normalized name
// ─────────────────────────────────────────────────────────────────────────────
describe("Tier 2 — user-confirmed private match", () => {
  it("returns high confidence for user-confirmed private merchant", async () => {
    const confirmed = merchant({ verification_status: "user_confirmed" });
    vi.mocked(infraMod.findConfirmedMerchantByNormalizedName).mockResolvedValueOnce(confirmed);

    const result = await resolveMerchant(mockClient, USER_ID, { rawName: "Swiggy" });

    expect(result?.tier).toBe(2);
    expect(result?.confidence).toBe("high");
  });

  it("normalizes UPI prefix before tier 2 lookup", async () => {
    vi.mocked(infraMod.findConfirmedMerchantByNormalizedName).mockResolvedValue(null);
    vi.mocked(infraMod.searchMerchantsIndexed).mockResolvedValue([]);
    vi.mocked(infraMod.findMerchantByDomain).mockResolvedValue(null);

    await resolveMerchant(mockClient, USER_ID, { rawName: "UPI/SWIGGY/9876543210" });

    expect(vi.mocked(infraMod.findConfirmedMerchantByNormalizedName)).toHaveBeenCalledWith(
      mockClient, USER_ID, "swiggy",
    );
  });

  it("falls through when no confirmed match", async () => {
    vi.mocked(infraMod.findConfirmedMerchantByNormalizedName).mockResolvedValue(null);
    vi.mocked(infraMod.searchMerchantsIndexed).mockResolvedValue([]);
    vi.mocked(infraMod.findMerchantByDomain).mockResolvedValue(null);

    const result = await resolveMerchant(mockClient, USER_ID, { rawName: "Some unknown shop" });

    expect(result).toBeNull();
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Tier 3 — bill/commitment merchant hint
// ─────────────────────────────────────────────────────────────────────────────
describe("Tier 3 — bill/commitment merchant hint", () => {
  it("returns medium confidence when billMerchantId resolves", async () => {
    vi.mocked(infraMod.findConfirmedMerchantByNormalizedName).mockResolvedValue(null);
    const billMerchant = merchant({ id: "bill-m-1", canonical_name: "Netflix" });
    vi.mocked(infraMod.getMerchant).mockResolvedValueOnce(billMerchant);

    const result = await resolveMerchant(mockClient, USER_ID, {
      rawName: "NETFLIX",
      billMerchantId: "bill-m-1",
    });

    expect(result?.tier).toBe(3);
    expect(result?.confidence).toBe("medium");
    expect(result?.merchant.canonical_name).toBe("Netflix");
  });

  it("falls through when billMerchantId not found", async () => {
    vi.mocked(infraMod.findConfirmedMerchantByNormalizedName).mockResolvedValue(null);
    vi.mocked(infraMod.getMerchant).mockResolvedValueOnce(null);
    vi.mocked(infraMod.searchMerchantsIndexed).mockResolvedValue([]);
    vi.mocked(infraMod.findMerchantByDomain).mockResolvedValue(null);

    const result = await resolveMerchant(mockClient, USER_ID, {
      rawName: "NETFLIX",
      billMerchantId: "missing-id",
    });

    expect(result).toBeNull();
  });

  it("does not reach tier 3 if tier 2 matched", async () => {
    const confirmed = merchant({ verification_status: "user_confirmed" });
    vi.mocked(infraMod.findConfirmedMerchantByNormalizedName).mockResolvedValueOnce(confirmed);

    await resolveMerchant(mockClient, USER_ID, {
      rawName: "Swiggy",
      billMerchantId: "bill-id",
    });

    // getMerchant should not be called for the bill lookup
    expect(vi.mocked(infraMod.getMerchant)).not.toHaveBeenCalled();
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Tier 4 — import/statement merchant hint
// ─────────────────────────────────────────────────────────────────────────────
describe("Tier 4 — import/statement merchant hint", () => {
  it("returns medium confidence when importMerchantId resolves", async () => {
    vi.mocked(infraMod.findConfirmedMerchantByNormalizedName).mockResolvedValue(null);
    const importM = merchant({ id: "import-m-1", canonical_name: "Zomato" });
    vi.mocked(infraMod.getMerchant).mockResolvedValueOnce(importM);

    const result = await resolveMerchant(mockClient, USER_ID, {
      rawName: "ZOMATO FOOD",
      importMerchantId: "import-m-1",
    });

    expect(result?.tier).toBe(4);
    expect(result?.confidence).toBe("medium");
  });

  it("falls through when importMerchantId not found", async () => {
    vi.mocked(infraMod.findConfirmedMerchantByNormalizedName).mockResolvedValue(null);
    vi.mocked(infraMod.getMerchant).mockResolvedValueOnce(null);
    vi.mocked(infraMod.searchMerchantsIndexed).mockResolvedValue([]);
    vi.mocked(infraMod.findMerchantByDomain).mockResolvedValue(null);

    const result = await resolveMerchant(mockClient, USER_ID, {
      rawName: "ZOMATO FOOD",
      importMerchantId: "missing-id",
    });

    expect(result).toBeNull();
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Tier 5 — receipt extraction with high confidence
// ─────────────────────────────────────────────────────────────────────────────
describe("Tier 5 — receipt extraction high confidence", () => {
  it("returns medium confidence when receipt is high and merchant exists", async () => {
    vi.mocked(infraMod.findConfirmedMerchantByNormalizedName).mockResolvedValue(null);
    const receiptMerchant = merchant({ canonical_name: "Swiggy", normalized_name: "swiggy" });
    vi.mocked(infraMod.getMerchantsByNormalizedNames).mockResolvedValueOnce([receiptMerchant]);

    const result = await resolveMerchant(mockClient, USER_ID, {
      rawName: "SWG/UPI/123",
      receiptMerchantName: "Swiggy",
      receiptConfidence: "high",
    });

    expect(result?.tier).toBe(5);
    expect(result?.confidence).toBe("medium");
    expect(result?.merchant.canonical_name).toBe("Swiggy");
  });

  it("skips tier 5 when confidence is medium (not high)", async () => {
    vi.mocked(infraMod.findConfirmedMerchantByNormalizedName).mockResolvedValue(null);
    vi.mocked(infraMod.searchMerchantsIndexed).mockResolvedValue([]);
    vi.mocked(infraMod.findMerchantByDomain).mockResolvedValue(null);

    const result = await resolveMerchant(mockClient, USER_ID, {
      rawName: "SWG/UPI/123",
      receiptMerchantName: "Swiggy",
      receiptConfidence: "medium",
    });

    expect(result).toBeNull();
  });

  it("skips tier 5 when receipt merchant not found in registry", async () => {
    vi.mocked(infraMod.findConfirmedMerchantByNormalizedName).mockResolvedValue(null);
    // First call (tier 5): no exact match for receipt name
    vi.mocked(infraMod.searchMerchantsIndexed).mockResolvedValueOnce([]);
    // Second call (tier 6): no fuzzy candidates either
    vi.mocked(infraMod.searchMerchantsIndexed).mockResolvedValueOnce([]);
    vi.mocked(infraMod.findMerchantByDomain).mockResolvedValue(null);

    const result = await resolveMerchant(mockClient, USER_ID, {
      rawName: "SWG/UPI/123",
      receiptMerchantName: "Swiggy",
      receiptConfidence: "high",
    });

    expect(result).toBeNull();
  });

  it("requires exact normalized name match (not prefix) for tier 5", async () => {
    vi.mocked(infraMod.findConfirmedMerchantByNormalizedName).mockResolvedValue(null);
    // Returns "swiggy foods" which does NOT exactly equal "swiggy"
    const different = merchant({ normalized_name: "swiggy foods" });
    vi.mocked(infraMod.getMerchantsByNormalizedNames).mockResolvedValueOnce([different]);
    // Tier 6 fallback: no fuzzy candidates
    vi.mocked(infraMod.searchMerchantsIndexed).mockResolvedValueOnce([]);
    vi.mocked(infraMod.findMerchantByDomain).mockResolvedValue(null);

    const result = await resolveMerchant(mockClient, USER_ID, {
      rawName: "SWG",
      receiptMerchantName: "Swiggy",
      receiptConfidence: "high",
    });

    expect(result).toBeNull();
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Tier 6 — fuzzy Levenshtein ≤ 2 match
// ─────────────────────────────────────────────────────────────────────────────
describe("Tier 6 — fuzzy normalized-name match", () => {
  it("returns low confidence for Levenshtein distance 1 (single char diff)", async () => {
    vi.mocked(infraMod.findConfirmedMerchantByNormalizedName).mockResolvedValue(null);
    // No receipt input → Tier 5 is skipped; first searchMerchantsIndexed call is Tier 6
    const fuzzy = merchant({ normalized_name: "swiggy" });
    vi.mocked(infraMod.searchMerchantsIndexed).mockResolvedValueOnce([fuzzy]);

    const result = await resolveMerchant(mockClient, USER_ID, { rawName: "Swiggz" });

    expect(result?.tier).toBe(6);
    expect(result?.confidence).toBe("low");
  });

  it("returns low confidence for Levenshtein distance 2", async () => {
    vi.mocked(infraMod.findConfirmedMerchantByNormalizedName).mockResolvedValue(null);
    // No receipt input → Tier 5 skipped; first call is Tier 6
    const fuzzy = merchant({ normalized_name: "amazon" });
    vi.mocked(infraMod.searchMerchantsIndexed).mockResolvedValueOnce([fuzzy]);

    // "amazin" → distance 2 from "amazon" (n→z, o→n... actually let me check)
    // "amazin" vs "amazon": a-m-a-z-i-n vs a-m-a-z-o-n → 1 substitution (i↔o)
    // Let me use "amaazon" vs "amazon" → distance 1
    // Use "amaz" vs "amazon" → distance 2 (insert o, insert n)
    const result = await resolveMerchant(mockClient, USER_ID, { rawName: "Amaz" });

    expect(result?.tier).toBe(6);
    expect(result?.confidence).toBe("low");
  });

  it("does not match when Levenshtein distance > 2", async () => {
    vi.mocked(infraMod.findConfirmedMerchantByNormalizedName).mockResolvedValue(null);
    vi.mocked(infraMod.searchMerchantsIndexed).mockResolvedValueOnce([]);  // tier 5
    const distant = merchant({ normalized_name: "swiggy" });
    vi.mocked(infraMod.searchMerchantsIndexed).mockResolvedValueOnce([distant]);
    vi.mocked(infraMod.findMerchantByDomain).mockResolvedValue(null);

    // "netfli" vs "swiggy" → distance 6
    const result = await resolveMerchant(mockClient, USER_ID, { rawName: "Netfli" });

    expect(result).toBeNull();
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Tier 7 — domain/keyword inference
// ─────────────────────────────────────────────────────────────────────────────
describe("Tier 7 — domain inference", () => {
  it("returns low confidence when domain found in rawDescription", async () => {
    vi.mocked(infraMod.findConfirmedMerchantByNormalizedName).mockResolvedValue(null);
    vi.mocked(infraMod.searchMerchantsIndexed).mockResolvedValue([]);
    const domainMerchant = merchant({ website_domain: "swiggy.com" });
    vi.mocked(infraMod.findMerchantByDomain).mockResolvedValueOnce(domainMerchant);

    const result = await resolveMerchant(mockClient, USER_ID, {
      rawName: "SWG/UPI/123",
      rawDescription: "Order from swiggy.com confirmation",
    });

    expect(result?.tier).toBe(7);
    expect(result?.confidence).toBe("low");
    expect(vi.mocked(infraMod.findMerchantByDomain)).toHaveBeenCalledWith(
      mockClient, USER_ID, "swiggy.com",
    );
  });

  it("extracts domain from rawName when no rawDescription", async () => {
    vi.mocked(infraMod.findConfirmedMerchantByNormalizedName).mockResolvedValue(null);
    vi.mocked(infraMod.searchMerchantsIndexed).mockResolvedValue([]);
    const domainMerchant = merchant({ website_domain: "netflix.com" });
    vi.mocked(infraMod.findMerchantByDomain).mockResolvedValueOnce(domainMerchant);

    const result = await resolveMerchant(mockClient, USER_ID, {
      rawName: "netflix.com subscription",
    });

    expect(result?.tier).toBe(7);
    expect(result?.confidence).toBe("low");
  });

  it("returns null when domain not found in registry", async () => {
    vi.mocked(infraMod.findConfirmedMerchantByNormalizedName).mockResolvedValue(null);
    vi.mocked(infraMod.searchMerchantsIndexed).mockResolvedValue([]);
    vi.mocked(infraMod.findMerchantByDomain).mockResolvedValue(null);

    const result = await resolveMerchant(mockClient, USER_ID, {
      rawName: "Pay to unknown.com",
    });

    expect(result).toBeNull();
  });

  it("returns null when no domain hint extractable", async () => {
    vi.mocked(infraMod.findConfirmedMerchantByNormalizedName).mockResolvedValue(null);
    vi.mocked(infraMod.searchMerchantsIndexed).mockResolvedValue([]);
    // findMerchantByDomain should not be called
    vi.mocked(infraMod.findMerchantByDomain).mockResolvedValue(null);

    const result = await resolveMerchant(mockClient, USER_ID, {
      rawName: "HDFC/IMPS/123456",
    });

    expect(result).toBeNull();
    expect(vi.mocked(infraMod.findMerchantByDomain)).not.toHaveBeenCalled();
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Edge cases and confidence outcomes
// ─────────────────────────────────────────────────────────────────────────────
describe("Edge cases", () => {
  it("returns null for empty rawName", async () => {
    const result = await resolveMerchant(mockClient, USER_ID, { rawName: "" });
    expect(result).toBeNull();
  });

  it("returns null for whitespace-only rawName", async () => {
    const result = await resolveMerchant(mockClient, USER_ID, { rawName: "   " });
    expect(result).toBeNull();
  });

  it("returns null when every tier misses", async () => {
    mockNothingFound();
    const result = await resolveMerchant(mockClient, USER_ID, {
      rawName: "COMPLETELY UNKNOWN PAYEE XYZ",
    });
    expect(result).toBeNull();
  });

  it("user-confirmed identity is never overwritten — tier 1 stops the chain", async () => {
    const confirmed = merchant({ verification_status: "user_confirmed" });
    vi.mocked(infraMod.getMerchant).mockResolvedValueOnce(confirmed);

    // Even if tier 2 would find a different merchant, tier 1 wins
    const differentMerchant = merchant({ id: "other-id", canonical_name: "Other" });
    vi.mocked(infraMod.findConfirmedMerchantByNormalizedName).mockResolvedValue(differentMerchant);

    const result = await resolveMerchant(mockClient, USER_ID, {
      rawName: "Swiggy",
      existingMerchantId: MERCHANT_ID,
    });

    expect(result?.tier).toBe(1);
    expect(result?.merchant.id).toBe(MERCHANT_ID);
    // tier 2 and beyond were never called
    expect(vi.mocked(infraMod.findConfirmedMerchantByNormalizedName)).not.toHaveBeenCalled();
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// resolveMerchantBatch
// ─────────────────────────────────────────────────────────────────────────────
describe("resolveMerchantBatch", () => {
  it("returns a Map with one entry per input item", async () => {
    const m = merchant({ verification_status: "user_confirmed" });
    vi.mocked(infraMod.getMerchant).mockResolvedValueOnce(m);

    const results = await resolveMerchantBatch(mockClient, USER_ID, [
      { id: "tx-1", rawName: "Swiggy", existingMerchantId: MERCHANT_ID },
    ]);

    expect(results.size).toBe(1);
    expect(results.get("tx-1")?.tier).toBe(1);
  });

  it("returns null for unresolvable items", async () => {
    mockNothingFound();

    const results = await resolveMerchantBatch(mockClient, USER_ID, [
      { id: "tx-99", rawName: "UNKNOWN XYZ" },
    ]);

    expect(results.get("tx-99")).toBeNull();
  });

  it("resolves each item independently (batch of 2)", async () => {
    // First item: user-confirmed
    const confirmedM = merchant({ id: "m-1", verification_status: "user_confirmed" });
    // Second item: no match
    vi.mocked(infraMod.getMerchant)
      .mockResolvedValueOnce(confirmedM);  // tier 1 for item 1 only (item 2 has no existingMerchantId)
    vi.mocked(infraMod.findConfirmedMerchantByNormalizedName)
      .mockResolvedValueOnce(null);        // tier 2 for item 2
    vi.mocked(infraMod.searchMerchantsIndexed).mockResolvedValue([]);
    vi.mocked(infraMod.findMerchantByDomain).mockResolvedValue(null);

    const results = await resolveMerchantBatch(mockClient, USER_ID, [
      { id: "tx-1", rawName: "Swiggy", existingMerchantId: "m-1" },
      { id: "tx-2", rawName: "Unknown Co" },
    ]);

    expect(results.get("tx-1")?.tier).toBe(1);
    expect(results.get("tx-2")).toBeNull();
  });

  it("returns empty map for empty input", async () => {
    const results = await resolveMerchantBatch(mockClient, USER_ID, []);
    expect(results.size).toBe(0);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// searchMerchants
// ─────────────────────────────────────────────────────────────────────────────
describe("searchMerchants", () => {
  it("delegates to searchMerchantsIndexed", async () => {
    const m = merchant();
    vi.mocked(infraMod.searchMerchantsIndexed).mockResolvedValueOnce([m]);
    const result = await searchMerchants(mockClient, USER_ID, "swi");
    expect(result).toHaveLength(1);
    expect(result[0]!.canonical_name).toBe("Swiggy");
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// confirmMerchantForTransaction
// ─────────────────────────────────────────────────────────────────────────────
describe("confirmMerchantForTransaction", () => {
  it("updates to user_confirmed and links transaction for private merchant", async () => {
    const existing = merchant({ user_id: USER_ID });
    const updated = merchant({ verification_status: "user_confirmed" });
    vi.mocked(infraMod.getMerchant).mockResolvedValueOnce(existing);
    vi.mocked(infraMod.updateMerchant).mockResolvedValueOnce(updated);
    vi.mocked(infraMod.linkTransactionMerchant).mockResolvedValueOnce(undefined);
    const result = await confirmMerchantForTransaction(
      mockClient, USER_ID, MERCHANT_ID, "tx-999",
    );
    expect(result.verification_status).toBe("user_confirmed");
    expect(vi.mocked(infraMod.linkTransactionMerchant)).toHaveBeenCalledWith(
      mockClient, USER_ID, "tx-999", MERCHANT_ID,
    );
  });

  it("links transaction without updating status for shared merchant (user_id IS NULL)", async () => {
    const shared = merchant({ user_id: null });
    vi.mocked(infraMod.getMerchant).mockResolvedValueOnce(shared);
    vi.mocked(infraMod.linkTransactionMerchant).mockResolvedValueOnce(undefined);
    const result = await confirmMerchantForTransaction(
      mockClient, USER_ID, MERCHANT_ID, "tx-999",
    );
    expect(vi.mocked(infraMod.updateMerchant)).not.toHaveBeenCalled();
    expect(vi.mocked(infraMod.linkTransactionMerchant)).toHaveBeenCalledWith(
      mockClient, USER_ID, "tx-999", MERCHANT_ID,
    );
    expect(result.id).toBe(MERCHANT_ID);
  });

  it("throws when merchant not found", async () => {
    vi.mocked(infraMod.getMerchant).mockResolvedValueOnce(null);
    await expect(
      confirmMerchantForTransaction(mockClient, USER_ID, "ghost-id", "tx-999"),
    ).rejects.toThrow("not found");
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// inferDomainFromRawText
// ─────────────────────────────────────────────────────────────────────────────
describe("inferDomainFromRawText", () => {
  it("extracts .com domain", () => {
    expect(inferDomainFromRawText("Payment to swiggy.com")).toBe("swiggy.com");
  });

  it("strips www. prefix", () => {
    expect(inferDomainFromRawText("www.netflix.com")).toBe("netflix.com");
  });

  it("returns null when no domain present", () => {
    expect(inferDomainFromRawText("HDFC/IMPS/123456")).toBeNull();
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Correctness review — additional edge-case tests
// ─────────────────────────────────────────────────────────────────────────────

// Gap E — Tier 1: curated status is not user_confirmed and must fall through
describe("Tier 1 — curated status falls through (not user_confirmed)", () => {
  it("falls through for curated verification status", async () => {
    const curated = merchant({ verification_status: "curated" });
    vi.mocked(infraMod.getMerchant).mockResolvedValueOnce(curated);
    vi.mocked(infraMod.findConfirmedMerchantByNormalizedName).mockResolvedValue(null);
    vi.mocked(infraMod.searchMerchantsIndexed).mockResolvedValue([]);
    vi.mocked(infraMod.findMerchantByDomain).mockResolvedValue(null);

    const result = await resolveMerchant(mockClient, USER_ID, {
      rawName: "Swiggy",
      existingMerchantId: MERCHANT_ID,
    });

    // curated is not user_confirmed — resolver continues to lower tiers
    expect(result).toBeNull();
    expect(vi.mocked(infraMod.findConfirmedMerchantByNormalizedName)).toHaveBeenCalled();
  });
});

// Gap F — Tiers 3/4: shared/curated merchants (user_id=null) are valid hints
describe("Tiers 3–4 — shared curated merchant via bill/import hint", () => {
  it("returns shared curated merchant from billMerchantId", async () => {
    vi.mocked(infraMod.findConfirmedMerchantByNormalizedName).mockResolvedValue(null);
    // Shared merchant has user_id: null
    const sharedM = merchant({ id: "shared-1", user_id: null, verification_status: "curated" });
    vi.mocked(infraMod.getMerchant).mockResolvedValueOnce(sharedM);

    const result = await resolveMerchant(mockClient, USER_ID, {
      rawName: "NETFLIX",
      billMerchantId: "shared-1",
    });

    expect(result?.tier).toBe(3);
    expect(result?.merchant.user_id).toBeNull();
    expect(result?.confidence).toBe("medium");
  });

  it("returns shared curated merchant from importMerchantId", async () => {
    vi.mocked(infraMod.findConfirmedMerchantByNormalizedName).mockResolvedValue(null);
    const sharedM = merchant({ id: "shared-2", user_id: null, verification_status: "curated" });
    vi.mocked(infraMod.getMerchant).mockResolvedValueOnce(sharedM);

    const result = await resolveMerchant(mockClient, USER_ID, {
      rawName: "AMAZON",
      importMerchantId: "shared-2",
    });

    expect(result?.tier).toBe(4);
    expect(result?.merchant.user_id).toBeNull();
  });
});

// Bug A — Tier 6: short inputs (< 3 chars) must skip to avoid false positives
describe("Tier 6 — short input skips fuzzy match", () => {
  it("skips tier 6 and falls to tier 7 when normalizedInput is 2 chars", async () => {
    vi.mocked(infraMod.findConfirmedMerchantByNormalizedName).mockResolvedValue(null);
    // "Am" normalizes to "am" (2 chars) — Tier 6 must NOT fire
    const domainM = merchant({ website_domain: "am.co" });
    vi.mocked(infraMod.findMerchantByDomain).mockResolvedValueOnce(domainM);

    // searchMerchantsIndexed should NOT be called for Tier 6
    const result = await resolveMerchant(mockClient, USER_ID, {
      rawName: "Am",
      rawDescription: "am.co payment",
    });

    expect(vi.mocked(infraMod.searchMerchantsIndexed)).not.toHaveBeenCalled();
    // Result comes from Tier 7 (domain match), not Tier 6
    expect(result?.tier).toBe(7);
  });

  it("skips tier 6 for 1-char normalized input", async () => {
    vi.mocked(infraMod.findConfirmedMerchantByNormalizedName).mockResolvedValue(null);
    vi.mocked(infraMod.findMerchantByDomain).mockResolvedValue(null);

    // "X" normalizes to "x" (1 char)
    const result = await resolveMerchant(mockClient, USER_ID, { rawName: "X" });

    expect(vi.mocked(infraMod.searchMerchantsIndexed)).not.toHaveBeenCalled();
    expect(result).toBeNull();
  });

  it("fires tier 6 normally for 3-char normalized input", async () => {
    vi.mocked(infraMod.findConfirmedMerchantByNormalizedName).mockResolvedValue(null);
    // "ola" (3 chars) — Tier 6 fires
    const fuzzy = merchant({ normalized_name: "ola" });
    vi.mocked(infraMod.searchMerchantsIndexed).mockResolvedValueOnce([fuzzy]);

    const result = await resolveMerchant(mockClient, USER_ID, { rawName: "Ola" });

    // distance("ola", "ola") = 0 ≤ 2 → tier 6 fires
    expect(result?.tier).toBe(6);
    expect(vi.mocked(infraMod.searchMerchantsIndexed)).toHaveBeenCalled();
  });
});

// Tier 6 — unique closest match semantics
describe("Tier 6 — unique closest match", () => {
  it("returns the single closest candidate when it is uniquely closest", async () => {
    vi.mocked(infraMod.findConfirmedMerchantByNormalizedName).mockResolvedValue(null);
    // Input "SWIGGY" → normalized "swiggy" (6 chars)
    // "swigy" (5 chars): one deletion → dist 1
    // "swiy"  (4 chars): two deletions → dist 2
    // farther is listed first to prove we select by distance, not list order
    const closer  = merchant({ id: "m-closer",  normalized_name: "swigy" }); // dist 1
    const farther = merchant({ id: "m-farther", normalized_name: "swiy" });  // dist 2
    vi.mocked(infraMod.searchMerchantsIndexed).mockResolvedValueOnce([farther, closer]);

    const result = await resolveMerchant(mockClient, USER_ID, { rawName: "SWIGGY" });

    expect(result?.tier).toBe(6);
    expect(result?.merchant.id).toBe("m-closer");
  });

  it("returns unresolved when multiple candidates share the minimum distance", async () => {
    vi.mocked(infraMod.findConfirmedMerchantByNormalizedName).mockResolvedValue(null);
    vi.mocked(infraMod.findMerchantByDomain).mockResolvedValue(null);
    // Both "netflux" and "netflix" are distance 1 from "netflx" — ambiguous
    const a = merchant({ id: "m-a", normalized_name: "netflux", website_domain: null });
    const b = merchant({ id: "m-b", normalized_name: "netflix", website_domain: null });
    vi.mocked(infraMod.searchMerchantsIndexed).mockResolvedValueOnce([a, b]);

    const result = await resolveMerchant(mockClient, USER_ID, { rawName: "Netflx" });

    expect(result).toBeNull();
  });

  it("returns unresolved when no candidate is within the distance threshold", async () => {
    vi.mocked(infraMod.findConfirmedMerchantByNormalizedName).mockResolvedValue(null);
    vi.mocked(infraMod.findMerchantByDomain).mockResolvedValue(null);
    // "netflXYZ" is distance 3 from "netflix" — exceeds threshold
    const far = merchant({ id: "m-far", normalized_name: "netflxyz", website_domain: null });
    vi.mocked(infraMod.searchMerchantsIndexed).mockResolvedValueOnce([far]);

    const result = await resolveMerchant(mockClient, USER_ID, { rawName: "Netflix" });

    expect(result).toBeNull();
  });

  it("accepts a candidate at exactly distance 2 (threshold boundary)", async () => {
    vi.mocked(infraMod.findConfirmedMerchantByNormalizedName).mockResolvedValue(null);
    // "swiggy" vs "swigXX" — two substitutions, exactly distance 2
    const atBoundary = merchant({ id: "m-boundary", normalized_name: "swiggy" });
    vi.mocked(infraMod.searchMerchantsIndexed).mockResolvedValueOnce([atBoundary]);

    const result = await resolveMerchant(mockClient, USER_ID, { rawName: "swigXX" });

    expect(result?.tier).toBe(6);
    expect(result?.merchant.id).toBe("m-boundary");
  });

  it("rejects a candidate at distance 3 (one above threshold)", async () => {
    vi.mocked(infraMod.findConfirmedMerchantByNormalizedName).mockResolvedValue(null);
    vi.mocked(infraMod.findMerchantByDomain).mockResolvedValue(null);
    // Input "XWIXXY" → normalized "xwixxy" (6 chars)
    // "swiggy" (6 chars): x→s, x→g, x→g = 3 substitutions. Distance 3 > threshold 2.
    const tooFar = merchant({ id: "m-toofar", normalized_name: "swiggy", website_domain: null });
    vi.mocked(infraMod.searchMerchantsIndexed).mockResolvedValueOnce([tooFar]);

    const result = await resolveMerchant(mockClient, USER_ID, { rawName: "XWIXXY" });

    expect(result).toBeNull();
  });
});

// Bug B — Tier 7: private-first fallback when domain exists in both scopes
describe("Tier 7 — private merchant preferred over shared for same domain", () => {
  it("calls findMerchantByDomain and returns its result", async () => {
    vi.mocked(infraMod.findConfirmedMerchantByNormalizedName).mockResolvedValue(null);
    vi.mocked(infraMod.searchMerchantsIndexed).mockResolvedValue([]);
    // The infra function (findMerchantByDomain) now handles private-first internally;
    // here we verify that the resolver passes userId correctly
    const privateMerchant = merchant({ id: "private-domain-m", user_id: USER_ID });
    vi.mocked(infraMod.findMerchantByDomain).mockResolvedValueOnce(privateMerchant);

    const result = await resolveMerchant(mockClient, USER_ID, {
      rawName: "Pay swiggy.com",
    });

    expect(result?.tier).toBe(7);
    expect(result?.merchant.id).toBe("private-domain-m");
    expect(vi.mocked(infraMod.findMerchantByDomain)).toHaveBeenCalledWith(
      mockClient, USER_ID, "swiggy.com",
    );
  });
});

// Gap G — Tier 7: rawDescription takes priority over rawName for domain hint
describe("Tier 7 — rawDescription priority over rawName for domain hint", () => {
  it("uses rawDescription domain when both rawDescription and rawName have domains", async () => {
    vi.mocked(infraMod.findConfirmedMerchantByNormalizedName).mockResolvedValue(null);
    vi.mocked(infraMod.searchMerchantsIndexed).mockResolvedValue([]);
    const descDomainM = merchant({ id: "desc-domain", website_domain: "swiggy.com" });
    vi.mocked(infraMod.findMerchantByDomain).mockResolvedValueOnce(descDomainM);

    await resolveMerchant(mockClient, USER_ID, {
      rawName: "zomato.com order",          // rawName has "zomato.com"
      rawDescription: "swiggy.com receipt", // rawDescription has "swiggy.com"
    });

    // rawDescription ?? rawName → rawDescription wins, so "swiggy.com" is extracted
    expect(vi.mocked(infraMod.findMerchantByDomain)).toHaveBeenCalledWith(
      mockClient, USER_ID, "swiggy.com",
    );
  });

  it("falls back to rawName domain when rawDescription is absent", async () => {
    vi.mocked(infraMod.findConfirmedMerchantByNormalizedName).mockResolvedValue(null);
    vi.mocked(infraMod.searchMerchantsIndexed).mockResolvedValue([]);
    const nameDomainM = merchant({ id: "name-domain", website_domain: "zomato.com" });
    vi.mocked(infraMod.findMerchantByDomain).mockResolvedValueOnce(nameDomainM);

    await resolveMerchant(mockClient, USER_ID, {
      rawName: "zomato.com order",
    });

    expect(vi.mocked(infraMod.findMerchantByDomain)).toHaveBeenCalledWith(
      mockClient, USER_ID, "zomato.com",
    );
  });
});

// Gap H — Tier 5: receipt name noise-token stripping
describe("Tier 5 — receipt name normalization strips noise tokens", () => {
  it("matches when receipt name has noise tokens that normalize away", async () => {
    vi.mocked(infraMod.findConfirmedMerchantByNormalizedName).mockResolvedValue(null);
    // "Amazon Ltd" normalizes to "amazon"; registry entry has normalized_name "amazon"
    const amazonM = merchant({ canonical_name: "Amazon", normalized_name: "amazon" });
    vi.mocked(infraMod.getMerchantsByNormalizedNames).mockResolvedValueOnce([amazonM]);

    const result = await resolveMerchant(mockClient, USER_ID, {
      rawName: "AMZ/UPI/987654",
      receiptMerchantName: "Amazon Ltd",
      receiptConfidence: "high",
    });

    expect(result?.tier).toBe(5);
    expect(result?.merchant.canonical_name).toBe("Amazon");
  });
});

// Gap D — Batch: duplicate IDs last-wins (documented behavior)
describe("resolveMerchantBatch — duplicate IDs last-wins", () => {
  it("last item with duplicate id overwrites first (caller must deduplicate)", async () => {
    const firstM = merchant({ id: "m-first", canonical_name: "Swiggy", verification_status: "user_confirmed" });
    const secondM = merchant({ id: "m-second", canonical_name: "Netflix", verification_status: "user_confirmed" });

    vi.mocked(infraMod.getMerchant)
      .mockResolvedValueOnce(firstM)   // first "tx-dup" call → Swiggy
      .mockResolvedValueOnce(secondM); // second "tx-dup" call → Netflix

    const results = await resolveMerchantBatch(mockClient, USER_ID, [
      { id: "tx-dup", rawName: "Swiggy",  existingMerchantId: "m-first" },
      { id: "tx-dup", rawName: "Netflix", existingMerchantId: "m-second" },
    ]);

    // Map has one entry — last write (Netflix) wins
    expect(results.size).toBe(1);
    expect(results.get("tx-dup")?.merchant.canonical_name).toBe("Netflix");
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Tiers 3–4 — cross-user isolation: another user's private merchant must not resolve
// ─────────────────────────────────────────────────────────────────────────────
describe("Tiers 3–4 — cross-user isolation", () => {
  it("Tier 3: returns unresolved when billMerchantId belongs to a different user", async () => {
    vi.mocked(infraMod.findConfirmedMerchantByNormalizedName).mockResolvedValue(null);
    // getMerchant enforces .or('user_id.is.null,user_id.eq.{userId}') — a foreign
    // private merchant returns null, so the resolver falls through without matching.
    vi.mocked(infraMod.getMerchant).mockResolvedValueOnce(null);
    vi.mocked(infraMod.searchMerchantsIndexed).mockResolvedValue([]);
    vi.mocked(infraMod.findMerchantByDomain).mockResolvedValue(null);

    const result = await resolveMerchant(mockClient, USER_ID, {
      rawName: "Some Merchant",
      billMerchantId: "foreign-merchant-id", // belongs to a different user
    });

    expect(result).toBeNull();
    expect(vi.mocked(infraMod.getMerchant)).toHaveBeenCalledWith(
      mockClient, USER_ID, "foreign-merchant-id",
    );
  });

  it("Tier 4: returns unresolved when importMerchantId belongs to a different user", async () => {
    vi.mocked(infraMod.findConfirmedMerchantByNormalizedName).mockResolvedValue(null);
    vi.mocked(infraMod.getMerchant).mockResolvedValueOnce(null);
    vi.mocked(infraMod.searchMerchantsIndexed).mockResolvedValue([]);
    vi.mocked(infraMod.findMerchantByDomain).mockResolvedValue(null);

    const result = await resolveMerchant(mockClient, USER_ID, {
      rawName: "Some Merchant",
      importMerchantId: "foreign-merchant-id",
    });

    expect(result).toBeNull();
    expect(vi.mocked(infraMod.getMerchant)).toHaveBeenCalledWith(
      mockClient, USER_ID, "foreign-merchant-id",
    );
  });
});
