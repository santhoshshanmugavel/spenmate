import { describe, it, expect, vi, beforeEach } from "vitest";
import { GET } from "./route";

// ── Hoisted spies ─────────────────────────────────────────────────────────────

const { getUserSpy, listVehicleExpensesSpy, maybeSingleSpy } = vi.hoisted(() => ({
  getUserSpy: vi.fn(),
  listVehicleExpensesSpy: vi.fn(),
  maybeSingleSpy: vi.fn(),
}));

// ── Mocks ─────────────────────────────────────────────────────────────────────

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
  listVehicleExpenses: listVehicleExpensesSpy,
  createVehicleExpense: { execute: vi.fn() },
  checkRateLimit: vi.fn().mockResolvedValue(true),
  RATE_LIMITS: { MOBILE_DATA: { maxAttempts: 300, windowSeconds: 60 } },
}));

vi.mock("@/lib/supabase/service", () => ({
  createServiceRoleSupabaseClient: vi.fn(() => ({})),
}));

// ── Fixtures ──────────────────────────────────────────────────────────────────

const MOCK_USER = { id: "user-abc", email: "test@example.com" };
const VEHICLE_ID = "vehicle-123";

const MOCK_EXPENSES = [
  { id: "exp-1", vehicle_id: VEHICLE_ID, occurred_at: "2026-10-05T00:00:00Z", amount_minor: 5000, currency: "INR", expense_category: "repair", description: "Oil change" },
  { id: "exp-2", vehicle_id: VEHICLE_ID, occurred_at: "2026-10-20T00:00:00Z", amount_minor: 1500, currency: "INR", expense_category: "cleaning", description: null },
];

function buildRequest(vehicleId: string, token = "valid-token"): Request {
  return new Request(`http://localhost:3000/api/mobile/vehicles/${vehicleId}/expenses`, {
    method: "GET",
    headers: { Authorization: `Bearer ${token}` },
  });
}

const PARAMS = Promise.resolve({ id: VEHICLE_ID });

beforeEach(() => {
  vi.clearAllMocks();
  getUserSpy.mockResolvedValue({ data: { user: MOCK_USER }, error: null });
  listVehicleExpensesSpy.mockResolvedValue(MOCK_EXPENSES);
  maybeSingleSpy.mockResolvedValue({ data: { privacy_mode_enabled: false }, error: null });
});

// ── Authentication ────────────────────────────────────────────────────────────

describe("GET /api/mobile/vehicles/[id]/expenses — authentication", () => {
  it("returns 401 when no Authorization header", async () => {
    const req = new Request(`http://localhost:3000/api/mobile/vehicles/${VEHICLE_ID}/expenses`, { method: "GET" });
    const res = await GET(req, { params: PARAMS });
    expect(res.status).toBe(401);
  });

  it("returns 401 when token is invalid", async () => {
    getUserSpy.mockResolvedValue({ data: { user: null }, error: { message: "bad token" } });
    const res = await GET(buildRequest(VEHICLE_ID), { params: PARAMS });
    expect(res.status).toBe(401);
  });
});

// ── Privacy Mode OFF ──────────────────────────────────────────────────────────

describe("GET /api/mobile/vehicles/[id]/expenses — privacy mode off", () => {
  it("returns real amount_minor values", async () => {
    const res = await GET(buildRequest(VEHICLE_ID), { params: PARAMS });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.expenses[0].amount_minor).toBe(5000);
    expect(body.expenses[1].amount_minor).toBe(1500);
  });
});

// ── Privacy Mode ON ───────────────────────────────────────────────────────────

describe("GET /api/mobile/vehicles/[id]/expenses — privacy mode on", () => {
  beforeEach(() => {
    maybeSingleSpy.mockResolvedValue({ data: { privacy_mode_enabled: true }, error: null });
  });

  it("zeros amount_minor for all expenses", async () => {
    const res = await GET(buildRequest(VEHICLE_ID), { params: PARAMS });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.expenses[0].amount_minor).toBe(0);
    expect(body.expenses[1].amount_minor).toBe(0);
  });

  it("preserves non-financial fields in privacy mode", async () => {
    const res = await GET(buildRequest(VEHICLE_ID), { params: PARAMS });
    const body = await res.json();
    expect(body.expenses[0].id).toBe("exp-1");
    expect(body.expenses[0].expense_category).toBe("repair");
    expect(body.expenses[0].description).toBe("Oil change");
  });
});

describe("GET /api/mobile/vehicles/[id]/expenses — privacy mode fails closed", () => {
  it.each([
    ["query error", { data: null, error: { message: "boom" } }],
    ["missing profile", { data: null, error: null }],
    ["null flag", { data: { privacy_mode_enabled: null }, error: null }],
  ])("zeros every amount on %s", async (_label, profile) => {
    maybeSingleSpy.mockResolvedValue(profile);
    const res = await GET(buildRequest(VEHICLE_ID), { params: PARAMS });
    const body = await res.json();
    expect(body.expenses.every((e: { amount_minor: number }) => e.amount_minor === 0)).toBe(true);
  });
});
