import { describe, expect, it, vi, beforeEach } from "vitest";

vi.mock("@/lib/supabase/server", () => ({
  createServerSupabaseClient: vi.fn(),
}));
vi.mock("@/lib/supabase/service", () => ({
  createServiceRoleSupabaseClient: vi.fn(() => ({})),
}));
vi.mock("@spencare/domain-application", () => ({
  searchMerchants: vi.fn(),
}));
vi.mock("@spencare/domain-infra", () => ({
  getMerchantLogoSignedUrl: vi.fn(),
}));

async function importRoute() {
  const { GET } = await import("./route.js");
  return GET;
}

function makeRequest(q: string, limit?: string): Request {
  const url = new URL("http://localhost/api/merchants/search");
  url.searchParams.set("q", q);
  if (limit) url.searchParams.set("limit", limit);
  return new Request(url.toString());
}

beforeEach(() => {
  vi.resetAllMocks();
});

describe("GET /api/merchants/search — authentication", () => {
  it("returns 401 when no session", async () => {
    const { createServerSupabaseClient } = await import("@/lib/supabase/server");
    vi.mocked(createServerSupabaseClient).mockResolvedValue({
      auth: { getUser: vi.fn().mockResolvedValue({ data: { user: null } }) },
    } as never);

    const GET = await importRoute();
    const res = await GET(makeRequest("swiggy"));
    expect(res.status).toBe(401);
  });
});

describe("GET /api/merchants/search — logo_url", () => {
  async function setupAuth() {
    const { createServerSupabaseClient } = await import("@/lib/supabase/server");
    vi.mocked(createServerSupabaseClient).mockResolvedValue({
      auth: { getUser: vi.fn().mockResolvedValue({ data: { user: { id: "user-1" } } }) },
    } as never);
  }

  it("returns cached signed URL when merchant has logo_asset_id", async () => {
    await setupAuth();
    const { searchMerchants } = await import("@spencare/domain-application");
    const { getMerchantLogoSignedUrl } = await import("@spencare/domain-infra");

    vi.mocked(searchMerchants).mockResolvedValue([
      { id: "m1", canonical_name: "Netflix", entity_type: "business", verification_status: "curated", logo_asset_id: "asset-1" } as never,
    ]);
    vi.mocked(getMerchantLogoSignedUrl).mockResolvedValue("https://signed.url/m1/logo_dev.png");

    const GET = await importRoute();
    const res = await GET(makeRequest("netflix"));
    expect(res.status).toBe(200);

    const body = await res.json() as { merchants: Array<{ logo_url: string | null }> };
    expect(body.merchants[0]!.logo_url).toBe("https://signed.url/m1/logo_dev.png");
    expect(getMerchantLogoSignedUrl).toHaveBeenCalledWith(expect.anything(), "m1/logo_dev.png");
  });

  it("returns null logo_url when merchant has no logo_asset_id", async () => {
    await setupAuth();
    const { searchMerchants } = await import("@spencare/domain-application");
    const { getMerchantLogoSignedUrl } = await import("@spencare/domain-infra");

    vi.mocked(searchMerchants).mockResolvedValue([
      { id: "m2", canonical_name: "Unknown Co", entity_type: "business", verification_status: "curated", logo_asset_id: null } as never,
    ]);

    const GET = await importRoute();
    const res = await GET(makeRequest("unknown"));
    expect(res.status).toBe(200);

    const body = await res.json() as { merchants: Array<{ logo_url: string | null }> };
    expect(body.merchants[0]!.logo_url).toBeNull();
    // Must NOT call getMerchantLogoSignedUrl — cache-first, no Logo.dev calls
    expect(getMerchantLogoSignedUrl).not.toHaveBeenCalled();
  });

  it("returns null for empty query without calling searchMerchants", async () => {
    await setupAuth();
    const { searchMerchants } = await import("@spencare/domain-application");

    const GET = await importRoute();
    const res = await GET(makeRequest(""));
    expect(res.status).toBe(200);
    expect(searchMerchants).not.toHaveBeenCalled();
  });
});
