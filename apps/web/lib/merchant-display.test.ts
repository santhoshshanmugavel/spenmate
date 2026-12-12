import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { displaysFromRows, buildMerchantById } from "./merchant-display";
import * as infra from "@spencare/domain-infra";

vi.mock("@spencare/domain-infra", async (importOriginal) => ({
  ...await importOriginal<typeof import("@spencare/domain-infra")>(),
  getMerchantsByIds: vi.fn(),
  getMerchantsByNormalizedNames: vi.fn(),
  getMerchantsByAliases: vi.fn(),
  getMerchantAssetsByIds: vi.fn(),
  batchGetMerchantLogoSignedUrls: vi.fn(),
}));

const client = {} as never;
const merchant = { id: "instamart", canonical_name: "Instamart", normalized_name: "instamart", logo_asset_id: "official-asset", website_domain: "instamart.in", verification_status: "curated", user_id: null };
const official = { id: "official-asset", merchant_id: "instamart", provider: "official", provider_ref: "https://mcp.swiggy.com/builders/_next/static/media/instamart-square.b2c390b5.jpg", storage_path: null, mime_type: "image/jpeg", fetched_at: "", expires_at: null };

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(infra.getMerchantAssetsByIds).mockResolvedValue([official]);
  vi.mocked(infra.getMerchantsByIds).mockResolvedValue([merchant as never]);
  vi.mocked(infra.getMerchantsByNormalizedNames).mockResolvedValue([]);
  vi.mocked(infra.getMerchantsByAliases).mockResolvedValue([]);
  vi.stubEnv("LOGO_DEV_PUBLISHABLE_KEY", "test-public-key");
});
afterEach(() => vi.unstubAllEnvs());

describe("canonical merchant display", () => {
  it("prefers the selected official Instamart asset over a domain-derived logo", async () => {
    const result = await displaysFromRows(client, [merchant]);
    expect(result.get("instamart")?.logo_url).toBe(official.provider_ref);
    expect(infra.batchGetMerchantLogoSignedUrls).not.toHaveBeenCalled();
  });

  it("signs the actual stored PNG/SVG path rather than guessing a logo_dev filename", async () => {
    vi.mocked(infra.getMerchantAssetsByIds).mockResolvedValue([{ ...official, storage_path: "instamart/approved.svg" }]);
    vi.mocked(infra.batchGetMerchantLogoSignedUrls).mockResolvedValue(new Map([["instamart/approved.svg", "https://signed.example/approved.svg"]]));
    const result = await displaysFromRows(client, [merchant]);
    expect(infra.batchGetMerchantLogoSignedUrls).toHaveBeenCalledWith(client, ["instamart/approved.svg"]);
    expect(result.get("instamart")?.logo_url).toBe("https://signed.example/approved.svg");
  });

  it("supplies one consistent logo across eight transaction rows", async () => {
    const transactions = Array.from({ length: 8 }, (_, i) => ({ id: `tx-${i}`, merchant: "Instamart", merchant_identity_id: "instamart" }));
    const result = await buildMerchantById(client, client, "user", transactions as never);
    expect(Object.keys(result)).toHaveLength(8);
    expect(new Set(Object.values(result).map(d => d.logo_url))).toEqual(new Set([official.provider_ref]));
    expect(infra.getMerchantAssetsByIds).toHaveBeenCalledTimes(1);
  });

  it("leaves unknown merchants without another brand's logo", async () => {
    const result = await buildMerchantById(client, client, "user", [{ id: "unknown", merchant: "Instamart Pharmacy", merchant_identity_id: null }] as never);
    expect(result).toEqual({});
  });
  it("does not show a known logo for an unrelated website with the same normalized name", async () => {
    vi.mocked(infra.getMerchantsByNormalizedNames).mockResolvedValue([merchant as never]);
    const result = await buildMerchantById(client, client, "user", [{ id: "unknown-domain", merchant: "instamart.biz", merchant_identity_id: null }] as never);
    expect(result).toEqual({});
  });
  it("does not sign or render an asset belonging to a different merchant", async () => {
    vi.mocked(infra.getMerchantAssetsByIds).mockResolvedValue([{ ...official, merchant_id: "other-private-merchant", storage_path: "other-private-merchant/logo.png" }]);
    const result = await displaysFromRows(client, [merchant]);
    expect(result.get("instamart")?.logo_url).not.toBe(official.provider_ref);
    expect(infra.batchGetMerchantLogoSignedUrls).not.toHaveBeenCalled();
  });

  it("resolves historical aliases and capitalization to the same stable identity across accounts and dates", async () => {
    vi.mocked(infra.getMerchantsByNormalizedNames).mockResolvedValue([merchant as never]);
    vi.mocked(infra.getMerchantsByAliases).mockResolvedValue([{ ...merchant, aliases: ["swiggy instamart"] } as never]);
    const transactions = [
      { id: "old-income", type: "income", account_id: "bank", occurred_at: "2024-01-01", merchant: "  INSTAMART  ", merchant_identity_id: null },
      { id: "card-expense", type: "expense", account_id: "card", occurred_at: "2026-12-10", merchant: "Swiggy Instamart", merchant_identity_id: null },
      { id: "linked", merchant: "unrelated payment description", merchant_identity_id: merchant.id },
    ];
    const result = await buildMerchantById(client, client, "user", transactions as never);
    expect(Object.values(result)).toHaveLength(3);
    expect(new Set(Object.values(result).map(d => d.logo_url))).toEqual(new Set([official.provider_ref]));
  });

  it("does not arbitrarily select an ambiguous alias", async () => {
    vi.mocked(infra.getMerchantsByAliases).mockResolvedValue([
      { ...merchant, aliases: ["ambiguous"] },
      { ...merchant, id: "other", aliases: ["ambiguous"] },
    ] as never);
    expect(await buildMerchantById(client, client, "user", [{ id: "tx", merchant: "ambiguous", merchant_identity_id: null }] as never)).toEqual({});
  });

  it.each(["first-user", "future-user"])("uses shared curated merchants for %s without mutating historical data", async (userId) => {
    vi.mocked(infra.getMerchantsByNormalizedNames).mockResolvedValue([merchant as never]);
    const result = await buildMerchantById(client, client, userId, [{ id: "old", merchant: "Instamart", merchant_identity_id: null }] as never);
    expect(result.old?.logo_url).toBe(official.provider_ref);
    expect(infra.getMerchantsByNormalizedNames).toHaveBeenCalledWith(client, userId, ["instamart"]);
  });
});
