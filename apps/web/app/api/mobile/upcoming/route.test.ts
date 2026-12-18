import { describe, it, expect, vi, beforeEach } from "vitest";
import { GET } from "./route";

vi.mock("@supabase/supabase-js", () => ({ createClient: vi.fn() }));
vi.mock("@spencare/domain-application", () => ({
  listCommitments: vi.fn(),
  checkRateLimit: vi.fn().mockResolvedValue(true),
  RATE_LIMITS: { MOBILE_DATA: { maxAttempts: 300, windowSeconds: 60 } },
}));
vi.mock("@/lib/supabase/service", () => ({
  createServiceRoleSupabaseClient: vi.fn(() => ({})),
}));

const { createClient } = await import("@supabase/supabase-js");
const { listCommitments, checkRateLimit } = await import("@spencare/domain-application");

function makeRequest(token?: string): Request {
  const headers: Record<string, string> = {};
  if (token) headers["authorization"] = `Bearer ${token}`;
  return new Request("http://localhost/api/mobile/upcoming", { headers });
}

function makeAnonClient(
  profileResponse: { data: unknown; error: unknown } = { data: { privacy_mode_enabled: false }, error: null },
) {
  return {
    auth: {
      getUser: vi.fn().mockResolvedValue({
        data: { user: { id: "user-1", email: "test@example.com" } },
        error: null,
      }),
    },
    from: vi.fn(() => ({
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      maybeSingle: vi.fn().mockResolvedValue(profileResponse),
    })),
  };
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(checkRateLimit).mockResolvedValue(true as never);
  vi.mocked(createClient).mockReturnValue(makeAnonClient() as never);
  vi.mocked(listCommitments).mockResolvedValue([]);
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://test.supabase.co";
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "test-anon-key";
});

describe("GET /api/mobile/upcoming", () => {
  it("returns 401 when no auth header", async () => {
    vi.mocked(createClient).mockReturnValue({
      auth: { getUser: vi.fn().mockResolvedValue({ data: { user: null }, error: new Error("no token") }) },
    } as never);
    const res = await GET(makeRequest());
    expect(res.status).toBe(401);
  });

  it("returns 401 when token is invalid", async () => {
    vi.mocked(createClient).mockReturnValue({
      auth: { getUser: vi.fn().mockResolvedValue({ data: { user: null }, error: new Error("invalid") }) },
    } as never);
    const res = await GET(makeRequest("bad-token"));
    expect(res.status).toBe(401);
  });

  it("returns empty commitments when none exist", async () => {
    const res = await GET(makeRequest("valid-token"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.commitments).toEqual([]);
  });

  it("filters deleted commitments", async () => {
    vi.mocked(listCommitments).mockResolvedValue([
      { id: "c1", name: "Netflix", amount_minor: 50000, currency: "INR", payment_frequency: "monthly",
        next_payment_date: "2025-11-01", status: "active", category_id: null, auto_pay_enabled: false,
        deleted_at: null } as never,
      { id: "c2", name: "Old", amount_minor: 10000, currency: "INR", payment_frequency: "monthly",
        next_payment_date: "2025-11-01", status: "active", category_id: null, auto_pay_enabled: false,
        deleted_at: "2025-10-01" } as never,
    ]);

    const res = await GET(makeRequest("valid-token"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.commitments).toHaveLength(1);
    expect(body.commitments[0].id).toBe("c1");
  });

  describe("privacy mode fails closed", () => {
    const commitment = {
      id: "c1",
      name: "Netflix",
      amount_minor: 50_000,
      currency: "INR",
      payment_frequency: "monthly",
      next_payment_date: "2025-11-01",
      status: "active",
      category_id: null,
      auto_pay_enabled: false,
      deleted_at: null,
    };

    beforeEach(() => {
      vi.mocked(listCommitments).mockResolvedValue([commitment] as never);
    });

    it("masks amounts when privacy mode is enabled", async () => {
      vi.mocked(createClient).mockReturnValue(
        makeAnonClient({ data: { privacy_mode_enabled: true }, error: null }) as never,
      );
      const res = await GET(makeRequest("valid-token"));
      const body = await res.json();
      expect(body.commitments[0].amount_minor).toBe(0);
    });

    it("returns real amounts only when privacy mode is explicitly disabled", async () => {
      vi.mocked(createClient).mockReturnValue(
        makeAnonClient({ data: { privacy_mode_enabled: false }, error: null }) as never,
      );
      const res = await GET(makeRequest("valid-token"));
      const body = await res.json();
      expect(body.commitments[0].amount_minor).toBe(50_000);
    });

    it.each([
      ["query error", { data: null, error: new Error("boom") }],
      ["missing profile", { data: null, error: null }],
      ["null flag", { data: { privacy_mode_enabled: null }, error: null }],
    ])("masks amounts on %s", async (_label, profile) => {
      vi.mocked(createClient).mockReturnValue(makeAnonClient(profile) as never);
      const res = await GET(makeRequest("valid-token"));
      const body = await res.json();
      expect(body.commitments[0].amount_minor).toBe(0);
    });
  });
});
