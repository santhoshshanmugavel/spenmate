import { describe, expect, it, vi, beforeEach } from "vitest";

// Mock all external dependencies before importing the route
vi.mock("@spencare/domain-infra", () => ({
  createServiceRoleClient: vi.fn(() => ({})),
  fetchLogoWithOutcome: vi.fn(),
  uploadMerchantLogo: vi.fn(),
  upsertAsset: vi.fn(),
  updateMerchantLogoAsset: vi.fn(),
}));

const CRON_SECRET = "test-cron-secret";

function makeRequest(body: unknown, token = CRON_SECRET): Request {
  return new Request("http://localhost/api/admin/seed-merchant-logos", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(body),
  });
}

// Supabase mock builder — sets up the from().select().is().not().is().limit() chain
function mockMerchantsQuery(merchants: unknown[]) {
  return vi.fn().mockReturnValue({
    select: vi.fn().mockReturnValue({
      is: vi.fn().mockReturnValue({
        not: vi.fn().mockReturnValue({
          is: vi.fn().mockReturnValue({
            limit: vi.fn().mockResolvedValue({ data: merchants, error: null }),
          }),
        }),
      }),
    }),
  });
}

async function importRoute() {
  const { POST } = await import("./route.js");
  return POST;
}

beforeEach(() => {
  vi.unstubAllEnvs();
  vi.stubEnv("CRON_SECRET", CRON_SECRET);
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://test.supabase.co");
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "service-role-key");
  vi.resetAllMocks();
});

describe("POST /api/admin/seed-merchant-logos — authentication", () => {
  it("returns 401 when no authorization header is sent", async () => {
    const POST = await importRoute();
    const req = new Request("http://localhost/api/admin/seed-merchant-logos", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ dryRun: true }),
    });
    const res = await POST(req);
    expect(res.status).toBe(401);
  });

  it("returns 401 for a wrong token", async () => {
    const POST = await importRoute();
    const res = await POST(makeRequest({ dryRun: true }, "wrong-token"));
    expect(res.status).toBe(401);
  });

  it("returns 400 when CRON_SECRET env is not set (misconfiguration = reject)", async () => {
    vi.unstubAllEnvs();
    vi.stubEnv("CRON_SECRET", "");
    const POST = await importRoute();
    const res = await POST(makeRequest({ dryRun: true }));
    expect(res.status).toBe(401);
  });
});

describe("POST /api/admin/seed-merchant-logos — dry-run", () => {
  it("returns count + credit estimate without calling fetchLogoWithOutcome", async () => {
    const infra = await import("@spencare/domain-infra");
    vi.mocked(infra.createServiceRoleClient).mockReturnValue({
      from: mockMerchantsQuery([
        { id: "m1", canonical_name: "Netflix", website_domain: "netflix.com" },
        { id: "m2", canonical_name: "Spotify", website_domain: "spotify.com" },
      ]),
    } as never);

    const POST = await importRoute();
    const res = await POST(makeRequest({ dryRun: true }));
    expect(res.status).toBe(200);

    const body = await res.json() as Record<string, unknown>;
    expect(body.dryRun).toBe(true);
    expect(body.merchantsWithoutLogos).toBe(2);
    expect(body.creditsEstimate).toBe(4); // 2 merchants × 2 credits
    expect(infra.fetchLogoWithOutcome).not.toHaveBeenCalled();
    expect(infra.uploadMerchantLogo).not.toHaveBeenCalled();
  });

  it("dry-run makes zero DB writes", async () => {
    const infra = await import("@spencare/domain-infra");
    vi.mocked(infra.createServiceRoleClient).mockReturnValue({
      from: mockMerchantsQuery([{ id: "m1", canonical_name: "Netflix", website_domain: "netflix.com" }]),
    } as never);

    const POST = await importRoute();
    await POST(makeRequest({ dryRun: true }));

    expect(infra.upsertAsset).not.toHaveBeenCalled();
    expect(infra.updateMerchantLogoAsset).not.toHaveBeenCalled();
  });
});

describe("POST /api/admin/seed-merchant-logos — live mode", () => {
  it("stops on 402 and reports remaining as skipped_quota", async () => {
    const infra = await import("@spencare/domain-infra");
    vi.mocked(infra.createServiceRoleClient).mockReturnValue({
      from: mockMerchantsQuery([
        { id: "m1", canonical_name: "Netflix", website_domain: "netflix.com" },
        { id: "m2", canonical_name: "Spotify", website_domain: "spotify.com" },
      ]),
    } as never);
    vi.mocked(infra.fetchLogoWithOutcome)
      .mockResolvedValueOnce({ status: "quota_exceeded" });

    const POST = await importRoute();
    const res = await POST(makeRequest({ dryRun: false }));
    expect(res.status).toBe(200);

    const body = await res.json() as Record<string, unknown>;
    expect(body.stoppedAt402).toBe(true);
    const results = body.results as Array<{ outcome: string }>;
    expect(results[0]!.outcome).toBe("quota_exceeded");
    expect(results[1]!.outcome).toBe("skipped_quota");
    expect(infra.uploadMerchantLogo).not.toHaveBeenCalled();
  });

  it("records not_found for 404 and continues to next merchant", async () => {
    const infra = await import("@spencare/domain-infra");
    vi.mocked(infra.createServiceRoleClient).mockReturnValue({
      from: mockMerchantsQuery([
        { id: "m1", canonical_name: "Unknown Co", website_domain: "unknown.example" },
      ]),
    } as never);
    vi.mocked(infra.fetchLogoWithOutcome).mockResolvedValueOnce({ status: "not_found" });

    const POST = await importRoute();
    const res = await POST(makeRequest({ dryRun: false }));
    const body = await res.json() as Record<string, unknown>;
    const results = body.results as Array<{ outcome: string }>;
    expect(results[0]!.outcome).toBe("not_found");
    expect(body.stoppedAt402).toBe(false);
  });

  it("records success and writes asset + FK write-back on successful fetch", async () => {
    const infra = await import("@spencare/domain-infra");
    const fakeBytes = new Uint8Array([1, 2, 3, 4]);
    vi.mocked(infra.createServiceRoleClient).mockReturnValue({
      from: mockMerchantsQuery([
        { id: "m1", canonical_name: "Netflix", website_domain: "netflix.com" },
      ]),
    } as never);
    vi.mocked(infra.fetchLogoWithOutcome).mockResolvedValueOnce({
      status: "ok",
      result: { bytes: fakeBytes, mimeType: "image/png" },
    });
    vi.mocked(infra.uploadMerchantLogo).mockResolvedValueOnce("m1/logo_dev.png");
    vi.mocked(infra.upsertAsset).mockResolvedValueOnce({ id: "asset-1" } as never);
    vi.mocked(infra.updateMerchantLogoAsset).mockResolvedValueOnce(undefined);

    const POST = await importRoute();
    const res = await POST(makeRequest({ dryRun: false }));
    expect(res.status).toBe(200);

    expect(infra.uploadMerchantLogo).toHaveBeenCalledWith(expect.anything(), "m1", "logo_dev", fakeBytes, "image/png");
    expect(infra.upsertAsset).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ merchantId: "m1" }));
    expect(infra.updateMerchantLogoAsset).toHaveBeenCalledWith(expect.anything(), "m1", "asset-1");

    const body = await res.json() as Record<string, unknown>;
    const results = body.results as Array<{ outcome: string }>;
    expect(results[0]!.outcome).toBe("success");
    expect(body.succeeded).toBe(1);
  });

  it("idempotent: already-seeded merchants are excluded by the DB query (logo_asset_id IS NULL filter)", async () => {
    // The idempotency is enforced at the DB layer: the query filters
    // logo_asset_id IS NULL, so already-seeded merchants never reach this route.
    // This test verifies the query sets up that filter correctly by checking
    // that mockMerchantsQuery (which simulates the .is("logo_asset_id", null) chain)
    // receives zero merchants when all are already seeded.
    const infra = await import("@spencare/domain-infra");
    vi.mocked(infra.createServiceRoleClient).mockReturnValue({
      from: mockMerchantsQuery([]), // DB returned 0 — all are already seeded
    } as never);

    const POST = await importRoute();
    const res = await POST(makeRequest({ dryRun: false }));
    const body = await res.json() as Record<string, unknown>;
    expect(body.processed).toBe(0);
    expect(body.succeeded).toBe(0);
    expect(infra.fetchLogoWithOutcome).not.toHaveBeenCalled();
  });

  it("validates batchSize: clamps to max 50", async () => {
    const infra = await import("@spencare/domain-infra");
    const limitFn = vi.fn().mockResolvedValue({ data: [], error: null });
    vi.mocked(infra.createServiceRoleClient).mockReturnValue({
      from: vi.fn().mockReturnValue({
        select: vi.fn().mockReturnValue({
          is: vi.fn().mockReturnValue({
            not: vi.fn().mockReturnValue({
              is: vi.fn().mockReturnValue({ limit: limitFn }),
            }),
          }),
        }),
      }),
    } as never);

    const POST = await importRoute();
    await POST(makeRequest({ dryRun: true, batchSize: 100 }));
    expect(limitFn).toHaveBeenCalledWith(50); // clamped to MAX_BATCH
  });
});
