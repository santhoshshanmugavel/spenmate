import { describe, it, expect, vi, beforeEach } from "vitest";
import { GET } from "./route";

const { getUserSpy, listBillPredictionsSpy, maybeSingleSpy } = vi.hoisted(() => ({
  getUserSpy: vi.fn(),
  listBillPredictionsSpy: vi.fn(),
  maybeSingleSpy: vi.fn(),
}));

vi.mock("@supabase/supabase-js", () => ({
  createClient: vi.fn(() => ({
    auth: { getUser: getUserSpy },
    from: vi.fn(() => ({
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      maybeSingle: maybeSingleSpy,
    })),
  })),
}));

vi.mock("@spencare/domain-application", () => ({
  listBillPredictions: listBillPredictionsSpy,
  createBill: { execute: vi.fn() },
  updateBill: { execute: vi.fn() },
  deleteBill: { execute: vi.fn() },
  markPaid: { execute: vi.fn() },
  checkRateLimit: vi.fn().mockResolvedValue(true),
  RATE_LIMITS: { MOBILE_DATA: { maxAttempts: 300, windowSeconds: 60 } },
}));

vi.mock("@/lib/supabase/service", () => ({
  createServiceRoleSupabaseClient: vi.fn(() => ({})),
}));

const MOCK_USER = { id: "user-1", email: "test@example.com" };
const MOCK_PREDICTION = {
  id: "pred-1",
  bill_definition_id: "def-1",
  expected_date: "2026-12-20",
  expected_amount_minor: 45_000,
  status: "open",
  matched_at: "2026-12-21T00:00:00Z",
  matched_transaction: { amount_minor: 45_000 },
  bill_definitions: { merchant_pattern: "Netflix", recurrence_interval: "monthly", category_id: null },
};

function buildRequest(token = "valid-token"): Request {
  return new Request("http://localhost:3000/api/mobile/bills", {
    headers: { Authorization: `Bearer ${token}` },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  getUserSpy.mockResolvedValue({ data: { user: MOCK_USER }, error: null });
  listBillPredictionsSpy.mockResolvedValue([MOCK_PREDICTION]);
  maybeSingleSpy.mockResolvedValue({ data: { privacy_mode_enabled: false }, error: null });
});

describe("GET /api/mobile/bills", () => {
  it("returns 401 without an Authorization header", async () => {
    const res = await GET(new Request("http://localhost:3000/api/mobile/bills"));
    expect(res.status).toBe(401);
  });

  it("returns 401 for an invalid token", async () => {
    getUserSpy.mockResolvedValue({ data: { user: null }, error: { message: "bad token" } });
    const res = await GET(buildRequest("bad-token"));
    expect(res.status).toBe(401);
  });

  it("returns real amounts when privacy mode is explicitly disabled", async () => {
    const res = await GET(buildRequest());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.bills[0].expected_amount_minor).toBe(45_000);
    expect(body.bills[0].actual_amount_minor).toBe(45_000);
    expect(body.bills[0].name).toBe("Netflix");
  });

  it("masks amounts when privacy mode is enabled", async () => {
    maybeSingleSpy.mockResolvedValue({ data: { privacy_mode_enabled: true }, error: null });
    const res = await GET(buildRequest());
    const body = await res.json();
    expect(body.bills[0].expected_amount_minor).toBe(0);
    expect(body.bills[0].actual_amount_minor).toBeNull();
    expect(body.bills[0].name).toBe("Netflix");
  });

  it.each([
    ["query error", { data: null, error: { message: "boom" } }],
    ["missing profile", { data: null, error: null }],
    ["null flag", { data: { privacy_mode_enabled: null }, error: null }],
  ])("fails closed on %s", async (_label, profile) => {
    maybeSingleSpy.mockResolvedValue(profile);
    const res = await GET(buildRequest());
    const body = await res.json();
    expect(body.bills[0].expected_amount_minor).toBe(0);
    expect(body.bills[0].actual_amount_minor).toBeNull();
  });
});
