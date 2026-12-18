import { describe, it, expect, vi, beforeEach } from "vitest";
import { GET } from "./route";

// ── Hoisted spies ─────────────────────────────────────────────────────────────

const { getUserSpy, listFuelEntriesSpy, maybeSingleSpy } = vi.hoisted(() => ({
  getUserSpy: vi.fn(),
  listFuelEntriesSpy: vi.fn(),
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
  listFuelEntries: listFuelEntriesSpy,
  createFuelEntry: { execute: vi.fn() },
  checkRateLimit: vi.fn().mockResolvedValue(true),
  RATE_LIMITS: { MOBILE_DATA: { maxAttempts: 300, windowSeconds: 60 } },
}));

vi.mock("@/lib/supabase/service", () => ({
  createServiceRoleSupabaseClient: vi.fn(() => ({})),
}));

// ── Fixtures ──────────────────────────────────────────────────────────────────

const MOCK_USER = { id: "user-abc", email: "test@example.com" };
const VEHICLE_ID = "vehicle-123";

const MOCK_ENTRIES = [
  { id: "entry-1", vehicle_id: VEHICLE_ID, occurred_at: "2026-10-01T00:00:00Z", odometer: 50000, fuel_quantity_ml: 30000, price_per_unit_minor: 90, total_cost_minor: 2700, currency: "INR", fuel_type: "petrol", is_full_tank: true },
  { id: "entry-2", vehicle_id: VEHICLE_ID, occurred_at: "2026-10-15T00:00:00Z", odometer: 51000, fuel_quantity_ml: 25000, total_cost_minor: 2500, currency: "INR", fuel_type: "petrol", is_full_tank: false },
];

function buildRequest(vehicleId: string, token = "valid-token"): Request {
  return new Request(`http://localhost:3000/api/mobile/vehicles/${vehicleId}/fuel-entries`, {
    method: "GET",
    headers: { Authorization: `Bearer ${token}` },
  });
}

const PARAMS = Promise.resolve({ id: VEHICLE_ID });

beforeEach(() => {
  vi.clearAllMocks();
  getUserSpy.mockResolvedValue({ data: { user: MOCK_USER }, error: null });
  listFuelEntriesSpy.mockResolvedValue(MOCK_ENTRIES);
  maybeSingleSpy.mockResolvedValue({ data: { privacy_mode_enabled: false }, error: null });
});

// ── Authentication ────────────────────────────────────────────────────────────

describe("GET /api/mobile/vehicles/[id]/fuel-entries — authentication", () => {
  it("returns 401 when no Authorization header", async () => {
    const req = new Request(`http://localhost:3000/api/mobile/vehicles/${VEHICLE_ID}/fuel-entries`, { method: "GET" });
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

describe("GET /api/mobile/vehicles/[id]/fuel-entries — privacy mode off", () => {
  it("returns real total_cost_minor values", async () => {
    const res = await GET(buildRequest(VEHICLE_ID), { params: PARAMS });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.fuel_entries[0].total_cost_minor).toBe(2700);
    expect(body.fuel_entries[1].total_cost_minor).toBe(2500);
  });
});

// ── Privacy Mode ON ───────────────────────────────────────────────────────────

describe("GET /api/mobile/vehicles/[id]/fuel-entries — privacy mode on", () => {
  beforeEach(() => {
    maybeSingleSpy.mockResolvedValue({ data: { privacy_mode_enabled: true }, error: null });
  });

  it("masks total_cost_minor to null for all entries", async () => {
    const res = await GET(buildRequest(VEHICLE_ID), { params: PARAMS });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.fuel_entries[0].total_cost_minor).toBeNull();
    expect(body.fuel_entries[1].total_cost_minor).toBeNull();
    expect(body.fuel_entries[0].price_per_unit_minor).toBeNull();
  });

  it("preserves non-financial fields in privacy mode", async () => {
    const res = await GET(buildRequest(VEHICLE_ID), { params: PARAMS });
    const body = await res.json();
    expect(body.fuel_entries[0].id).toBe("entry-1");
    expect(body.fuel_entries[0].fuel_quantity_ml).toBe(30000);
    expect(body.fuel_entries[0].fuel_type).toBe("petrol");
  });
});

describe("GET /api/mobile/vehicles/[id]/fuel-entries — privacy mode fails closed", () => {
  it.each([
    ["query error", { data: null, error: { message: "boom" } }],
    ["missing profile", { data: null, error: null }],
    ["null flag", { data: { privacy_mode_enabled: null }, error: null }],
  ])("masks every cost on %s", async (_label, profile) => {
    maybeSingleSpy.mockResolvedValue(profile);
    const res = await GET(buildRequest(VEHICLE_ID), { params: PARAMS });
    const body = await res.json();
    expect(body.fuel_entries.every((e: { total_cost_minor: number | null }) => e.total_cost_minor === null)).toBe(true);
    expect(body.fuel_entries.every((e: { price_per_unit_minor: number | null }) => e.price_per_unit_minor === null)).toBe(true);
  });
});
