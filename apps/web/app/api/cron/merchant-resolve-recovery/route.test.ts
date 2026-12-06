import { describe, expect, it, vi, beforeEach } from "vitest";

const mockResolveMerchant = vi.fn();
const mockLinkTransactionMerchant = vi.fn();

vi.mock("@spencare/domain-infra", () => ({
  createServiceRoleClient: vi.fn(() => ({})),
  linkTransactionMerchant: mockLinkTransactionMerchant,
}));

vi.mock("@spencare/domain-application", () => ({
  resolveMerchant: mockResolveMerchant,
}));

const CRON_SECRET = "test-cron-secret";

function makeRequest(method: "GET" | "POST" = "GET"): Request {
  return new Request("http://localhost/api/cron/merchant-resolve-recovery", {
    method,
    headers: { authorization: `Bearer ${CRON_SECRET}` },
  });
}

// Build a Supabase chain mock returning the given rows
function mockTxnQuery(rows: unknown[]) {
  return {
    from: vi.fn().mockReturnValue({
      select: vi.fn().mockReturnValue({
        is: vi.fn().mockReturnValue({
          is: vi.fn().mockReturnValue({
            in: vi.fn().mockReturnValue({
              not: vi.fn().mockReturnValue({
                order: vi.fn().mockReturnValue({
                  limit: vi.fn().mockResolvedValue({ data: rows, error: null }),
                }),
              }),
            }),
          }),
        }),
      }),
    }),
  };
}

async function importRoute() {
  const { GET, POST } = await import("./route.js");
  return { GET, POST };
}

beforeEach(() => {
  vi.unstubAllEnvs();
  vi.stubEnv("CRON_SECRET", CRON_SECRET);
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://test.supabase.co");
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "service-role-key");
  vi.resetAllMocks();
});

describe("merchant-resolve-recovery — authentication", () => {
  it("returns 401 with no auth header on GET", async () => {
    const { GET } = await importRoute();
    const req = new Request("http://localhost/api/cron/merchant-resolve-recovery");
    const res = await GET(req);
    expect(res.status).toBe(401);
  });

  it("returns 401 with wrong token on POST", async () => {
    const { POST } = await importRoute();
    const req = new Request("http://localhost/api/cron/merchant-resolve-recovery", {
      method: "POST",
      headers: { authorization: "Bearer wrong" },
    });
    const res = await POST(req);
    expect(res.status).toBe(401);
  });
});

describe("merchant-resolve-recovery — recovery logic", () => {
  it("links high-confidence matches and skips low-confidence", async () => {
    const { GET } = await importRoute();
    const { createServiceRoleClient } = await import("@spencare/domain-infra");

    const rows = [
      { id: "txn-1", user_id: "u-1", merchant: "Amazon" },
      { id: "txn-2", user_id: "u-1", merchant: "UnknownStore" },
    ];
    (createServiceRoleClient as ReturnType<typeof vi.fn>).mockReturnValue(mockTxnQuery(rows));

    mockResolveMerchant
      .mockResolvedValueOnce({ confidence: "high", merchant: { id: "m-1", canonical_name: "Amazon" } })
      .mockResolvedValueOnce(null);
    mockLinkTransactionMerchant.mockResolvedValue(undefined);

    const res = await GET(makeRequest());
    const json = await res.json() as { claimed: number; linked: number; skipped: number; errors: number };
    expect(json.claimed).toBe(2);
    expect(json.linked).toBe(1);
    expect(json.skipped).toBe(1);
    expect(json.errors).toBe(0);
    expect(mockLinkTransactionMerchant).toHaveBeenCalledOnce();
  });

  it("counts errors and continues on resolver failure", async () => {
    const { POST } = await importRoute();
    const { createServiceRoleClient } = await import("@spencare/domain-infra");

    const rows = [
      { id: "txn-fail", user_id: "u-1", merchant: "Broken" },
      { id: "txn-ok", user_id: "u-1", merchant: "Amazon" },
    ];
    (createServiceRoleClient as ReturnType<typeof vi.fn>).mockReturnValue(mockTxnQuery(rows));

    mockResolveMerchant
      .mockRejectedValueOnce(new Error("resolver error"))
      .mockResolvedValueOnce({ confidence: "high", merchant: { id: "m-1", canonical_name: "Amazon" } });
    mockLinkTransactionMerchant.mockResolvedValue(undefined);

    const res = await POST(makeRequest("POST"));
    const json = await res.json() as { errors: number; linked: number };
    expect(json.errors).toBe(1);
    expect(json.linked).toBe(1);
  });

  it("returns claimed=0 when no unresolved transactions exist", async () => {
    const { GET } = await importRoute();
    const { createServiceRoleClient } = await import("@spencare/domain-infra");

    (createServiceRoleClient as ReturnType<typeof vi.fn>).mockReturnValue(mockTxnQuery([]));

    const res = await GET(makeRequest());
    const json = await res.json() as { claimed: number; linked: number };
    expect(json.claimed).toBe(0);
    expect(json.linked).toBe(0);
    expect(mockLinkTransactionMerchant).not.toHaveBeenCalled();
  });
});
