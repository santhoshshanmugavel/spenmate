import { describe, expect, it, vi, beforeEach } from "vitest";

const mockRpc = vi.fn();

vi.mock("@spencare/domain-infra", () => ({
  createServiceRoleClient: vi.fn(() => ({ rpc: mockRpc })),
}));

const CRON_SECRET = "test-cron-secret";

function makeRequest(method: "GET" | "POST" = "GET"): Request {
  return new Request("http://localhost/api/cron/merchant-resolve-recovery", {
    method,
    headers: { authorization: `Bearer ${CRON_SECRET}` },
  });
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
  vi.clearAllMocks();
  mockRpc.mockReset();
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
  it("advances batches and stops at the end of a cycle", async () => {
    const { GET } = await importRoute();
    mockRpc
      .mockResolvedValueOnce({ data: { scanned: 200, linked: 5, unresolved: 194, errors: 1, cycle_finished: false }, error: null })
      .mockResolvedValueOnce({ data: { scanned: 2, linked: 1, unresolved: 1, errors: 0, cycle_finished: true }, error: null });

    const res = await GET(makeRequest());
    expect(await res.json()).toEqual({ claimed: 202, linked: 6, skipped: 195, errors: 1, cycleFinished: true });
    expect(mockRpc).toHaveBeenCalledTimes(2);
    expect(mockRpc).toHaveBeenCalledWith("run_merchant_backfill_batch", { p_limit: 200 });
  });

  it("limits work per invocation, leaving the checkpoint for the next run", async () => {
    const { POST } = await importRoute();
    mockRpc.mockResolvedValue({ data: { scanned: 200, linked: 0, unresolved: 200, errors: 0, cycle_finished: false }, error: null });
    const res = await POST(makeRequest("POST"));
    expect(await res.json()).toEqual({ claimed: 1000, linked: 0, skipped: 1000, errors: 0, cycleFinished: false });
    expect(mockRpc).toHaveBeenCalledTimes(5);
  });

  it("returns a generic failure when a batch fails", async () => {
    const { GET } = await importRoute();
    mockRpc.mockResolvedValue({ data: null, error: { message: "private database error" } });
    const res = await GET(makeRequest());
    expect(res.status).toBe(500);
    expect(JSON.stringify(await res.json())).not.toContain("private database error");
  });
});
