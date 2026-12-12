import { describe, expect, it } from "vitest";
import { getAsset, upsertAsset, pruneExpiredAssets, officialMerchantAssetUrl, type MerchantAssetRow } from "./merchantAssetsRepo.js";

const MERCHANT_ID = "merchant-123";

describe("officialMerchantAssetUrl", () => {
  it("uses only explicitly approved HTTPS catalogue assets", () => {
    expect(officialMerchantAssetUrl(assetRow({ provider: "official", provider_ref: "https://official.example/instamart.png" }))).toBe("https://official.example/instamart.png");
    expect(officialMerchantAssetUrl(assetRow({ provider_ref: "https://unapproved.example/logo.png" }))).toBeNull();
  });
  it.each(["javascript:alert(1)", "http://insecure.example/logo.png", "https://user:password@example.com/logo.png", "invalid"])("rejects unsafe URL %s", (provider_ref) => {
    expect(officialMerchantAssetUrl(assetRow({ provider: "official", provider_ref }))).toBeNull();
  });
});

function assetRow(overrides: Partial<MerchantAssetRow> = {}): MerchantAssetRow {
  return {
    id: "asset-1",
    merchant_id: MERCHANT_ID,
    provider: "logo_dev",
    provider_ref: "swiggy.com",
    storage_path: "merchant-123/logo_dev.png",
    mime_type: "image/png",
    fetched_at: "2026-01-01T00:00:00Z",
    expires_at: "2026-04-01T00:00:00Z",
    ...overrides,
  };
}

describe("getAsset", () => {
  it("returns existing asset for merchant", async () => {
    const r = assetRow();
    const client = {
      from: () => ({
        select: () => ({
          eq: () => ({
            eq: () => ({ maybeSingle: async () => ({ data: r, error: null }) }),
          }),
        }),
      }),
    } as never;
    const result = await getAsset(client, MERCHANT_ID);
    expect(result?.merchant_id).toBe(MERCHANT_ID);
  });

  it("returns null when no asset found", async () => {
    const client = {
      from: () => ({
        select: () => ({
          eq: () => ({
            eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }),
          }),
        }),
      }),
    } as never;
    const result = await getAsset(client, MERCHANT_ID);
    expect(result).toBeNull();
  });
});

describe("upsertAsset", () => {
  it("upserts and returns the asset row", async () => {
    const r = assetRow();
    const client = {
      from: () => ({
        upsert: () => ({
          select: () => ({ single: async () => ({ data: r, error: null }) }),
        }),
      }),
    } as never;
    const result = await upsertAsset(client, {
      merchantId: MERCHANT_ID,
      providerRef: "swiggy.com",
      storagePath: "merchant-123/logo_dev.png",
      mimeType: "image/png",
    });
    expect(result.storage_path).toBe("merchant-123/logo_dev.png");
  });

  it("throws on DB error", async () => {
    const client = {
      from: () => ({
        upsert: () => ({
          select: () => ({ single: async () => ({ data: null, error: new Error("upsert failed") }) }),
        }),
      }),
    } as never;
    await expect(upsertAsset(client, { merchantId: MERCHANT_ID, providerRef: "x.com" })).rejects.toThrow("upsert failed");
  });
});

describe("pruneExpiredAssets", () => {
  it("calls delete with lt filter", async () => {
    let deleteCalled = false;
    const client = {
      from: () => ({
        delete: () => ({
          lt: async () => {
            deleteCalled = true;
            return { error: null };
          },
        }),
      }),
    } as never;
    await pruneExpiredAssets(client);
    expect(deleteCalled).toBe(true);
  });
});
