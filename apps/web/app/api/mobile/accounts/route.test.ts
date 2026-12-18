import { describe, it, expect, vi, beforeEach } from "vitest";
import { GET } from "./route";

const { getUserSpy, listAccountsSpy, maybeSingleSpy } = vi.hoisted(() => ({
  getUserSpy: vi.fn(),
  listAccountsSpy: vi.fn(),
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
  listAccounts: listAccountsSpy,
  createAccount: { execute: vi.fn() },
  updateAccount: { execute: vi.fn() },
  archiveAccount: { execute: vi.fn() },
  getAccount: vi.fn(),
  requireCreditCardAccounting: vi.fn(() => ({
    cardDebtMinor: 5_000,
    issuerCreditBalanceMinor: 100,
    cashAdvancePoolMinor: 200,
    availableCreditMinor: 40_000,
    utilizationPercent: 12,
  })),
  checkRateLimit: vi.fn().mockResolvedValue(true),
  RATE_LIMITS: { MOBILE_DATA: { maxAttempts: 300, windowSeconds: 60 } },
}));

vi.mock("@/lib/supabase/service", () => ({
  createServiceRoleSupabaseClient: vi.fn(() => ({})),
}));

const MOCK_USER = { id: "user-1", email: "test@example.com" };
const MOCK_ACCOUNT = {
  id: "acct-1",
  user_id: "user-1",
  name: "HDFC Card",
  type: "credit_card",
  currency: "INR",
  balance_minor: 123_456,
  credit_limit_minor: 50_000,
  credit_used_minor: 0,
  is_archived: false,
};

function buildRequest(token = "valid-token"): Request {
  return new Request("http://localhost:3000/api/mobile/accounts", {
    headers: { Authorization: `Bearer ${token}` },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  getUserSpy.mockResolvedValue({ data: { user: MOCK_USER }, error: null });
  listAccountsSpy.mockResolvedValue([MOCK_ACCOUNT]);
  maybeSingleSpy.mockResolvedValue({ data: { privacy_mode_enabled: false }, error: null });
});

describe("GET /api/mobile/accounts", () => {
  it("returns 401 without an Authorization header", async () => {
    const res = await GET(new Request("http://localhost:3000/api/mobile/accounts"));
    expect(res.status).toBe(401);
  });

  it("returns 401 for an invalid token", async () => {
    getUserSpy.mockResolvedValue({ data: { user: null }, error: { message: "bad token" } });
    const res = await GET(buildRequest("bad-token"));
    expect(res.status).toBe(401);
  });

  it("returns real balances when privacy mode is explicitly disabled", async () => {
    const res = await GET(buildRequest());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.accounts[0].balance_minor).toBe(123_456);
    expect(body.accounts[0].available_credit_minor).toBe(40_000);
    expect(body.accounts[0].card_debt_minor).toBe(5_000);
    expect(body.accounts[0].credit_limit_minor).toBe(50_000);
    expect(body.accounts[0].name).toBe("HDFC Card");
  });

  it("masks balances when privacy mode is enabled", async () => {
    maybeSingleSpy.mockResolvedValue({ data: { privacy_mode_enabled: true }, error: null });
    const res = await GET(buildRequest());
    const body = await res.json();
    expect(body.accounts[0].balance_minor).toBe(0);
    expect(body.accounts[0].available_credit_minor).toBe(0);
    expect(body.accounts[0].card_debt_minor).toBe(0);
    expect(body.accounts[0].credit_limit_minor).toBe(0);
    expect(body.accounts[0].utilization_percent).toBe(0);
    expect(body.accounts[0].name).toBe("HDFC Card");
  });

  it.each([
    ["query error", { data: null, error: { message: "boom" } }],
    ["missing profile", { data: null, error: null }],
    ["null flag", { data: { privacy_mode_enabled: null }, error: null }],
  ])("fails closed on %s", async (_label, profile) => {
    maybeSingleSpy.mockResolvedValue(profile);
    const res = await GET(buildRequest());
    const body = await res.json();
    expect(body.accounts[0].balance_minor).toBe(0);
    expect(body.accounts[0].available_credit_minor).toBe(0);
  });
});
