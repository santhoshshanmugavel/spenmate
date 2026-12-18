import { describe, it, expect, vi, beforeEach } from "vitest";
import { GET } from "./route";

// ── Hoisted spies ─────────────────────────────────────────────────────────────

const { getUserSpy, getVehicleDashboardSpy, maybeSingleSpy } = vi.hoisted(() => ({
  getUserSpy: vi.fn(),
  getVehicleDashboardSpy: vi.fn(),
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
  getVehicleDashboard: getVehicleDashboardSpy,
  updateVehicle: { execute: vi.fn() },
  deleteVehicle: { execute: vi.fn() },
  checkRateLimit: vi.fn().mockResolvedValue(true),
  RATE_LIMITS: { MOBILE_DATA: { maxAttempts: 300, windowSeconds: 60 } },
}));

vi.mock("@/lib/supabase/service", () => ({
  createServiceRoleSupabaseClient: vi.fn(() => ({})),
}));

// ── Fixtures ──────────────────────────────────────────────────────────────────

const MOCK_USER = { id: "user-abc", email: "test@example.com" };
const VEHICLE_ID = "vehicle-123";

const MOCK_DASHBOARD = {
  vehicle: { id: VEHICLE_ID, name: "My Car", purchase_amount_minor: 800_000, purchase_currency: "INR" },
  efficiency: 15.2,
  costPerKm: 5,
  monthlyCosts: [
    { month: "2026-10", fuelCostMinor: 3000, otherCostMinor: 1000, totalCostMinor: 4000, currency: "INR", fuelLitresMl: 20000, fuelEntryCount: 2, expenseCount: 1 },
  ],
  totalFuelCostMinor: 3000,
  totalOtherCostMinor: 1000,
  totalCostMinor: 4000,
  currency: "INR",
};

function buildRequest(vehicleId: string, token = "valid-token"): Request {
  return new Request(`http://localhost:3000/api/mobile/vehicles/${vehicleId}`, {
    method: "GET",
    headers: { Authorization: `Bearer ${token}` },
  });
}

const PARAMS = Promise.resolve({ id: VEHICLE_ID });

beforeEach(() => {
  vi.clearAllMocks();
  getUserSpy.mockResolvedValue({ data: { user: MOCK_USER }, error: null });
  getVehicleDashboardSpy.mockResolvedValue(MOCK_DASHBOARD);
  maybeSingleSpy.mockResolvedValue({ data: { privacy_mode_enabled: false }, error: null });
});

// ── Authentication ────────────────────────────────────────────────────────────

describe("GET /api/mobile/vehicles/[id] — authentication", () => {
  it("returns 401 when no Authorization header", async () => {
    const req = new Request(`http://localhost:3000/api/mobile/vehicles/${VEHICLE_ID}`, { method: "GET" });
    const res = await GET(req, { params: PARAMS });
    expect(res.status).toBe(401);
  });

  it("returns 401 when token is invalid", async () => {
    getUserSpy.mockResolvedValue({ data: { user: null }, error: { message: "bad token" } });
    const res = await GET(buildRequest(VEHICLE_ID), { params: PARAMS });
    expect(res.status).toBe(401);
  });

  it("returns 404 when vehicle not found", async () => {
    getVehicleDashboardSpy.mockResolvedValue(null);
    const res = await GET(buildRequest(VEHICLE_ID), { params: PARAMS });
    expect(res.status).toBe(404);
  });
});

// ── Privacy Mode OFF ──────────────────────────────────────────────────────────

describe("GET /api/mobile/vehicles/[id] — privacy mode off", () => {
  it("returns real financial amounts when privacy_mode is false", async () => {
    const res = await GET(buildRequest(VEHICLE_ID), { params: PARAMS });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.total_fuel_cost_minor).toBe(3000);
    expect(body.total_other_cost_minor).toBe(1000);
    expect(body.total_cost_minor).toBe(4000);
    expect(body.cost_per_km).toBe(5);
    expect(body.vehicle.purchase_amount_minor).toBe(800_000);
    expect(body.monthly_costs[0].fuelCostMinor).toBe(3000);
    expect(body.monthly_costs[0].totalCostMinor).toBe(4000);
  });
});

// ── Privacy Mode ON ───────────────────────────────────────────────────────────

describe("GET /api/mobile/vehicles/[id] — privacy mode on", () => {
  beforeEach(() => {
    maybeSingleSpy.mockResolvedValue({ data: { privacy_mode_enabled: true }, error: null });
  });

  it("zeros top-level financial amounts", async () => {
    const res = await GET(buildRequest(VEHICLE_ID), { params: PARAMS });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.total_fuel_cost_minor).toBe(0);
    expect(body.total_other_cost_minor).toBe(0);
    expect(body.total_cost_minor).toBe(0);
    expect(body.cost_per_km).toBe(0);
    expect(body.vehicle.purchase_amount_minor).toBeNull();
    expect(body.vehicle.purchase_currency).toBeNull();
  });

  it("zeros financial amounts within monthly_costs entries", async () => {
    const res = await GET(buildRequest(VEHICLE_ID), { params: PARAMS });
    const body = await res.json();
    const month = body.monthly_costs[0];
    expect(month.fuelCostMinor).toBe(0);
    expect(month.otherCostMinor).toBe(0);
    expect(month.totalCostMinor).toBe(0);
  });

  it("preserves non-financial fields (efficiency, month, counts) in privacy mode", async () => {
    const res = await GET(buildRequest(VEHICLE_ID), { params: PARAMS });
    const body = await res.json();
    expect(body.efficiency).toBe(15.2);
    expect(body.vehicle.id).toBe(VEHICLE_ID);
    const month = body.monthly_costs[0];
    expect(month.month).toBe("2026-10");
    expect(month.fuelEntryCount).toBe(2);
    expect(month.expenseCount).toBe(1);
  });

  it.each([
    ["query error", { data: null, error: { message: "boom" } }],
    ["missing profile", { data: null, error: null }],
    ["null flag", { data: { privacy_mode_enabled: null }, error: null }],
  ])("fails closed on %s", async (_label, profile) => {
    maybeSingleSpy.mockResolvedValue(profile);
    const res = await GET(buildRequest(VEHICLE_ID), { params: PARAMS });
    const body = await res.json();
    expect(body.total_cost_minor).toBe(0);
    expect(body.cost_per_km).toBe(0);
    expect(body.monthly_costs[0].totalCostMinor).toBe(0);
  });
});
