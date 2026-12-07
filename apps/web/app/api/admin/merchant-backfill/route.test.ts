import { describe, expect, it, vi, beforeEach } from "vitest";

const mockResolveMerchant = vi.fn();
const mockLinkTransactionMerchant = vi.fn();
const mockUpdateBillDefinition = vi.fn();
const mockUpdatePlannedCommitment = vi.fn();
const mockUpsertMerchantByNormalizedName = vi.fn();

vi.mock("@spencare/domain-infra", () => ({
  createServiceRoleClient: vi.fn(() => ({})),
  linkTransactionMerchant: mockLinkTransactionMerchant,
  updateBillDefinition: mockUpdateBillDefinition,
  updatePlannedCommitment: mockUpdatePlannedCommitment,
  upsertMerchantByNormalizedName: mockUpsertMerchantByNormalizedName,
}));

vi.mock("@spencare/domain-application", () => ({
  resolveMerchant: mockResolveMerchant,
}));

vi.mock("@spencare/domain-core", () => ({
  normalizeMerchantName: (s: string) => s.toLowerCase().trim(),
  levenshteinDistance: (a: string, b: string) => Math.abs(a.length - b.length),
}));

const CRON_SECRET = "test-cron-secret";

function makeAuthHeaders(token = CRON_SECRET) {
  return { "content-type": "application/json", authorization: `Bearer ${token}` };
}

function makeRequest(body: unknown, token = CRON_SECRET): Request {
  return new Request("http://localhost/api/admin/merchant-backfill", {
    method: "POST",
    headers: makeAuthHeaders(token),
    body: JSON.stringify(body),
  });
}

// Supabase chain builder for transactions query
function mockTransactionsQuery(rows: unknown[]) {
  return {
    from: vi.fn().mockReturnValue({
      select: vi.fn().mockReturnValue({
        is: vi.fn().mockReturnValue({
          is: vi.fn().mockReturnValue({
            in: vi.fn().mockReturnValue({
              not: vi.fn().mockReturnValue({
                range: vi.fn().mockResolvedValue({ data: rows, error: null }),
              }),
            }),
          }),
        }),
      }),
    }),
  };
}

async function importRoute() {
  const { POST, GET } = await import("./route.js");
  return { POST, GET };
}

beforeEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.stubEnv("CRON_SECRET", CRON_SECRET);
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://test.supabase.co");
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "service-role-key");
  vi.resetAllMocks();
});

describe("POST /api/admin/merchant-backfill — authentication", () => {
  it("returns 401 with no auth header", async () => {
    const { POST } = await importRoute();
    const req = new Request("http://localhost/api/admin/merchant-backfill", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ dryRun: true }),
    });
    const res = await POST(req);
    expect(res.status).toBe(401);
  });

  it("returns 401 with wrong token", async () => {
    const { POST } = await importRoute();
    const res = await POST(makeRequest({ dryRun: true }, "wrong-token"));
    expect(res.status).toBe(401);
  });
});

describe("POST /api/admin/merchant-backfill — dryRun defaults", () => {
  it("defaults dryRun to true when not provided", async () => {
    const { POST } = await importRoute();
    // Minimal mock: no rows returned, no link calls expected
    const { createServiceRoleClient } = await import("@spencare/domain-infra");
    (createServiceRoleClient as ReturnType<typeof vi.fn>).mockReturnValue({
      from: vi.fn().mockReturnValue({
        select: vi.fn().mockReturnValue({
          is: vi.fn().mockReturnValue({
            is: vi.fn().mockReturnValue({
              in: vi.fn().mockReturnValue({
                not: vi.fn().mockReturnValue({
                  range: vi.fn().mockResolvedValue({ data: [], error: null }),
                }),
              }),
            }),
          }),
        }),
      }),
    });

    const res = await POST(makeRequest({ target: "transactions" }));
    const json = await res.json() as { summary: { dryRun: boolean } };
    expect(json.summary.dryRun).toBe(true);
    expect(mockLinkTransactionMerchant).not.toHaveBeenCalled();
  });
});

describe("POST /api/admin/merchant-backfill — dry_run mode", () => {
  it("returns dry_run outcome and does not call link functions", async () => {
    const { POST } = await importRoute();
    const { createServiceRoleClient } = await import("@spencare/domain-infra");

    const txnRow = { id: "txn-1", user_id: "user-1", merchant: "Amazon" };
    (createServiceRoleClient as ReturnType<typeof vi.fn>).mockReturnValue({
      from: vi.fn().mockReturnValue({
        select: vi.fn().mockReturnValue({
          is: vi.fn().mockReturnValue({
            is: vi.fn().mockReturnValue({
              in: vi.fn().mockReturnValue({
                not: vi.fn().mockReturnValue({
                  range: vi.fn().mockResolvedValue({ data: [txnRow], error: null }),
                }),
              }),
            }),
          }),
        }),
      }),
    });

    mockResolveMerchant.mockResolvedValue({
      confidence: "high",
      merchant: { id: "merchant-1", canonical_name: "Amazon" },
    });

    const res = await POST(makeRequest({ dryRun: true, target: "transactions" }));
    const json = await res.json() as { summary: { dry_run: number; linked: number } };
    expect(json.summary.dry_run).toBe(1);
    expect(json.summary.linked).toBe(0);
    expect(mockLinkTransactionMerchant).not.toHaveBeenCalled();
  });
});

describe("POST /api/admin/merchant-backfill — live mode", () => {
  it("links high-confidence matches and skips low-confidence", async () => {
    const { POST } = await importRoute();
    const { createServiceRoleClient } = await import("@spencare/domain-infra");

    const rows = [
      { id: "txn-1", user_id: "user-1", merchant: "Amazon" },
      { id: "txn-2", user_id: "user-1", merchant: "SomeUnknownShop" },
    ];
    (createServiceRoleClient as ReturnType<typeof vi.fn>).mockReturnValue({
      from: vi.fn().mockReturnValue({
        select: vi.fn().mockReturnValue({
          is: vi.fn().mockReturnValue({
            is: vi.fn().mockReturnValue({
              in: vi.fn().mockReturnValue({
                not: vi.fn().mockReturnValue({
                  range: vi.fn().mockResolvedValue({ data: rows, error: null }),
                }),
              }),
            }),
          }),
        }),
      }),
    });

    mockResolveMerchant
      .mockResolvedValueOnce({ confidence: "high", merchant: { id: "m-1", canonical_name: "Amazon" } })
      .mockResolvedValueOnce({ confidence: "low", merchant: { id: "m-2", canonical_name: "Some Shop" } });

    mockLinkTransactionMerchant.mockResolvedValue(undefined);

    const res = await POST(makeRequest({ dryRun: false, target: "transactions" }));
    const json = await res.json() as { summary: { linked: number; skipped_low_confidence: number } };
    expect(json.summary.linked).toBe(1);
    expect(json.summary.skipped_low_confidence).toBe(1);
    expect(mockLinkTransactionMerchant).toHaveBeenCalledOnce();
    expect(mockLinkTransactionMerchant).toHaveBeenCalledWith(expect.anything(), "user-1", "txn-1", "m-1");
  });

  it("records error outcome and continues processing remaining rows", async () => {
    const { POST } = await importRoute();
    const { createServiceRoleClient } = await import("@spencare/domain-infra");

    const rows = [
      { id: "txn-fail", user_id: "user-1", merchant: "BrokenMerchant" },
      { id: "txn-ok", user_id: "user-1", merchant: "Amazon" },
    ];
    (createServiceRoleClient as ReturnType<typeof vi.fn>).mockReturnValue({
      from: vi.fn().mockReturnValue({
        select: vi.fn().mockReturnValue({
          is: vi.fn().mockReturnValue({
            is: vi.fn().mockReturnValue({
              in: vi.fn().mockReturnValue({
                not: vi.fn().mockReturnValue({
                  range: vi.fn().mockResolvedValue({ data: rows, error: null }),
                }),
              }),
            }),
          }),
        }),
      }),
    });

    mockResolveMerchant
      .mockRejectedValueOnce(new Error("resolver exploded"))
      .mockResolvedValueOnce({ confidence: "high", merchant: { id: "m-1", canonical_name: "Amazon" } });
    mockLinkTransactionMerchant.mockResolvedValue(undefined);

    const res = await POST(makeRequest({ dryRun: false, target: "transactions" }));
    const json = await res.json() as { summary: { errors: number; linked: number }; audit: { outcome: string }[] };
    expect(json.summary.errors).toBe(1);
    expect(json.summary.linked).toBe(1);
    expect(json.audit[0].outcome).toBe("error");
    expect(json.audit[1].outcome).toBe("linked");
  });
});

describe("POST /api/admin/merchant-backfill — idempotency", () => {
  it("does not overwrite already-linked records (WHERE merchant_identity_id IS NULL enforced by DB)", async () => {
    // The query filters merchant_identity_id IS NULL at the DB level, so this test
    // verifies that if the DB returns zero rows (all already linked), no link calls are made.
    const { POST } = await importRoute();
    const { createServiceRoleClient } = await import("@spencare/domain-infra");

    (createServiceRoleClient as ReturnType<typeof vi.fn>).mockReturnValue({
      from: vi.fn().mockReturnValue({
        select: vi.fn().mockReturnValue({
          is: vi.fn().mockReturnValue({
            is: vi.fn().mockReturnValue({
              in: vi.fn().mockReturnValue({
                not: vi.fn().mockReturnValue({
                  range: vi.fn().mockResolvedValue({ data: [], error: null }),
                }),
              }),
            }),
          }),
        }),
      }),
    });

    const res = await POST(makeRequest({ dryRun: false, target: "transactions" }));
    const json = await res.json() as { summary: { linked: number; total: number } };
    expect(json.summary.total).toBe(0);
    expect(json.summary.linked).toBe(0);
    expect(mockLinkTransactionMerchant).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// Logo.dev search path — dry-run zero-write guarantee
// ---------------------------------------------------------------------------

async function mockTxnClient(rows: unknown[]) {
  const { createServiceRoleClient } = await import("@spencare/domain-infra");
  (createServiceRoleClient as ReturnType<typeof vi.fn>).mockReturnValue({
    from: vi.fn().mockReturnValue({
      select: vi.fn().mockReturnValue({
        is: vi.fn().mockReturnValue({
          is: vi.fn().mockReturnValue({
            in: vi.fn().mockReturnValue({
              not: vi.fn().mockReturnValue({
                range: vi.fn().mockResolvedValue({ data: rows, error: null }),
              }),
            }),
          }),
        }),
      }),
    }),
  });
}

function mockLogoDevFetch(candidateName: string, candidateDomain: string) {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue({
    ok: true,
    json: () => Promise.resolve({ data: [{ name: candidateName, domain: candidateDomain }] }),
  }));
}

// Bills query chain: from -> select -> is -> is -> not -> range (no .in() step)
async function mockBillsClient(rows: unknown[]) {
  const { createServiceRoleClient } = await import("@spencare/domain-infra");
  (createServiceRoleClient as ReturnType<typeof vi.fn>).mockReturnValue({
    from: vi.fn().mockReturnValue({
      select: vi.fn().mockReturnValue({
        is: vi.fn().mockReturnValue({
          is: vi.fn().mockReturnValue({
            not: vi.fn().mockReturnValue({
              range: vi.fn().mockResolvedValue({ data: rows, error: null }),
            }),
          }),
        }),
      }),
    }),
  });
}

// Commitments query chain: same structure as bills
async function mockCommitmentsClient(rows: unknown[]) {
  const { createServiceRoleClient } = await import("@spencare/domain-infra");
  (createServiceRoleClient as ReturnType<typeof vi.fn>).mockReturnValue({
    from: vi.fn().mockReturnValue({
      select: vi.fn().mockReturnValue({
        is: vi.fn().mockReturnValue({
          is: vi.fn().mockReturnValue({
            not: vi.fn().mockReturnValue({
              range: vi.fn().mockResolvedValue({ data: rows, error: null }),
            }),
          }),
        }),
      }),
    }),
  });
}

describe("POST /api/admin/merchant-backfill — useLogoSearch dry-run writes nothing", () => {
  it("does NOT call upsertMerchantByNormalizedName or linkTransactionMerchant when dryRun=true", async () => {
    vi.stubEnv("LOGO_DEV_API_KEY", "sk_test");
    mockLogoDevFetch("Blinkit", "blinkit.com");
    await mockTxnClient([{ id: "txn-1", user_id: "user-1", merchant: "Blinkit" }]);
    mockResolveMerchant.mockResolvedValue(null);

    const { POST } = await importRoute();
    const res = await POST(makeRequest({ dryRun: true, target: "transactions", useLogoSearch: true }));
    const json = await res.json() as { summary: { dry_run: number; linked: number } };

    expect(json.summary.dry_run).toBe(1);
    expect(json.summary.linked).toBe(0);
    expect(mockUpsertMerchantByNormalizedName).not.toHaveBeenCalled();
    expect(mockLinkTransactionMerchant).not.toHaveBeenCalled();
  });

  it("reports logodev:<domain> as resolution in dry-run", async () => {
    vi.stubEnv("LOGO_DEV_API_KEY", "sk_test");
    mockLogoDevFetch("Swiggy", "swiggy.com");
    await mockTxnClient([{ id: "txn-2", user_id: "user-2", merchant: "Swiggy" }]);
    mockResolveMerchant.mockResolvedValue(null);

    const { POST } = await importRoute();
    const res = await POST(makeRequest({ dryRun: true, target: "transactions", useLogoSearch: true }));
    const json = await res.json() as { audit: Array<{ resolution: string; outcome: string }> };

    expect(json.audit[0].outcome).toBe("dry_run");
    expect(json.audit[0].resolution).toBe("logodev:swiggy.com");
  });
});

describe("POST /api/admin/merchant-backfill — useLogoSearch live mode writes", () => {
  it("calls upsertMerchantByNormalizedName then links when dryRun=false", async () => {
    vi.stubEnv("LOGO_DEV_API_KEY", "sk_test");
    mockLogoDevFetch("Blinkit", "blinkit.com");
    await mockTxnClient([{ id: "txn-3", user_id: "user-3", merchant: "Blinkit" }]);
    mockResolveMerchant.mockResolvedValue(null);
    mockUpsertMerchantByNormalizedName.mockResolvedValue({ id: "new-m-1", canonical_name: "Blinkit" });
    mockLinkTransactionMerchant.mockResolvedValue(undefined);

    const { POST } = await importRoute();
    const res = await POST(makeRequest({ dryRun: false, target: "transactions", useLogoSearch: true }));
    const json = await res.json() as { summary: { linked: number } };

    expect(json.summary.linked).toBe(1);
    expect(mockUpsertMerchantByNormalizedName).toHaveBeenCalledOnce();
    expect(mockLinkTransactionMerchant).toHaveBeenCalledOnce();
    expect(mockLinkTransactionMerchant).toHaveBeenCalledWith(
      expect.anything(), "user-3", "txn-3", "new-m-1",
    );
  });

  it("skips upsert and link when Logo.dev returns no matching candidate", async () => {
    vi.stubEnv("LOGO_DEV_API_KEY", "sk_test");
    // Logo.dev returns a name that does NOT match the query
    mockLogoDevFetch("SomeOtherBrand", "other.com");
    await mockTxnClient([{ id: "txn-4", user_id: "user-4", merchant: "Zepto" }]);
    mockResolveMerchant.mockResolvedValue(null);

    const { POST } = await importRoute();
    const res = await POST(makeRequest({ dryRun: false, target: "transactions", useLogoSearch: true }));
    const json = await res.json() as { summary: { linked: number; skipped_no_match: number } };

    expect(json.summary.linked).toBe(0);
    expect(json.summary.skipped_no_match).toBe(1);
    expect(mockUpsertMerchantByNormalizedName).not.toHaveBeenCalled();
    expect(mockLinkTransactionMerchant).not.toHaveBeenCalled();
  });

  it("skips Logo.dev when API key is absent", async () => {
    // No LOGO_DEV_API_KEY env var — fetch should never be called
    const mockFetch = vi.fn();
    vi.stubGlobal("fetch", mockFetch);
    await mockTxnClient([{ id: "txn-5", user_id: "user-5", merchant: "Blinkit" }]);
    mockResolveMerchant.mockResolvedValue(null);

    const { POST } = await importRoute();
    await POST(makeRequest({ dryRun: false, target: "transactions", useLogoSearch: true }));

    expect(mockFetch).not.toHaveBeenCalled();
    expect(mockUpsertMerchantByNormalizedName).not.toHaveBeenCalled();
  });

  it("degrades gracefully when Logo.dev returns HTTP 429", async () => {
    vi.stubEnv("LOGO_DEV_API_KEY", "sk_test");
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false, status: 429 }));
    await mockTxnClient([{ id: "txn-6", user_id: "user-6", merchant: "Zomato" }]);
    mockResolveMerchant.mockResolvedValue(null);

    const { POST } = await importRoute();
    const res = await POST(makeRequest({ dryRun: false, target: "transactions", useLogoSearch: true }));
    const json = await res.json() as { summary: { skipped_no_match: number } };

    expect(json.summary.skipped_no_match).toBe(1);
    expect(mockUpsertMerchantByNormalizedName).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// Logo.dev dry-run zero-write guarantee — BILLS
// ---------------------------------------------------------------------------

describe("POST /api/admin/merchant-backfill — useLogoSearch dry-run writes nothing (bills)", () => {
  it("does NOT call upsertMerchantByNormalizedName or updateBillDefinition when dryRun=true", async () => {
    vi.stubEnv("LOGO_DEV_API_KEY", "sk_test");
    mockLogoDevFetch("Netflix", "netflix.com");
    await mockBillsClient([{ id: "bill-1", user_id: "user-1", merchant_pattern: "Netflix" }]);
    mockResolveMerchant.mockResolvedValue(null);

    const { POST } = await importRoute();
    const res = await POST(makeRequest({ dryRun: true, target: "bills", useLogoSearch: true }));
    const json = await res.json() as { summary: { dry_run: number; linked: number } };

    expect(json.summary.dry_run).toBe(1);
    expect(json.summary.linked).toBe(0);
    expect(mockUpsertMerchantByNormalizedName).not.toHaveBeenCalled();
    expect(mockUpdateBillDefinition).not.toHaveBeenCalled();
  });

  it("reports logodev:<domain> as resolution in dry-run for bills", async () => {
    vi.stubEnv("LOGO_DEV_API_KEY", "sk_test");
    mockLogoDevFetch("Spotify", "spotify.com");
    await mockBillsClient([{ id: "bill-2", user_id: "user-2", merchant_pattern: "Spotify" }]);
    mockResolveMerchant.mockResolvedValue(null);

    const { POST } = await importRoute();
    const res = await POST(makeRequest({ dryRun: true, target: "bills", useLogoSearch: true }));
    const json = await res.json() as { audit: Array<{ resolution: string; outcome: string }> };

    expect(json.audit[0].outcome).toBe("dry_run");
    expect(json.audit[0].resolution).toBe("logodev:spotify.com");
  });
});

// ---------------------------------------------------------------------------
// Logo.dev dry-run zero-write guarantee — COMMITMENTS
// ---------------------------------------------------------------------------

describe("POST /api/admin/merchant-backfill — useLogoSearch dry-run writes nothing (commitments)", () => {
  it("does NOT call upsertMerchantByNormalizedName or updatePlannedCommitment when dryRun=true", async () => {
    vi.stubEnv("LOGO_DEV_API_KEY", "sk_test");
    mockLogoDevFetch("Airtel", "airtel.in");
    await mockCommitmentsClient([{ id: "cmt-1", user_id: "user-1", name: "Airtel" }]);
    mockResolveMerchant.mockResolvedValue(null);

    const { POST } = await importRoute();
    const res = await POST(makeRequest({ dryRun: true, target: "commitments", useLogoSearch: true }));
    const json = await res.json() as { summary: { dry_run: number; linked: number } };

    expect(json.summary.dry_run).toBe(1);
    expect(json.summary.linked).toBe(0);
    expect(mockUpsertMerchantByNormalizedName).not.toHaveBeenCalled();
    expect(mockUpdatePlannedCommitment).not.toHaveBeenCalled();
  });

  it("reports logodev:<domain> as resolution in dry-run for commitments", async () => {
    vi.stubEnv("LOGO_DEV_API_KEY", "sk_test");
    mockLogoDevFetch("Jio", "jio.com");
    await mockCommitmentsClient([{ id: "cmt-2", user_id: "user-2", name: "Jio" }]);
    mockResolveMerchant.mockResolvedValue(null);

    const { POST } = await importRoute();
    const res = await POST(makeRequest({ dryRun: true, target: "commitments", useLogoSearch: true }));
    const json = await res.json() as { audit: Array<{ resolution: string; outcome: string }> };

    expect(json.audit[0].outcome).toBe("dry_run");
    expect(json.audit[0].resolution).toBe("logodev:jio.com");
  });
});
