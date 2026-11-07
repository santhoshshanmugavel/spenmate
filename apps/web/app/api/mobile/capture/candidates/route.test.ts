import { describe, it, expect, vi, beforeEach } from "vitest";
import { GET, PATCH } from "./route";

// ── Hoisted spies ─────────────────────────────────────────────────────────────

const {
  getUserSpy,
  listCaptureCandidatesQuerySpy,
  editCaptureCandidateSpy,
  dismissCaptureCandidateSpy,
  acceptCaptureCandidateSpy,
  checkRateLimitSpy,
} = vi.hoisted(() => ({
  getUserSpy: vi.fn(),
  listCaptureCandidatesQuerySpy: vi.fn(),
  editCaptureCandidateSpy: vi.fn(),
  dismissCaptureCandidateSpy: vi.fn(),
  acceptCaptureCandidateSpy: vi.fn(),
  checkRateLimitSpy: vi.fn(),
}));

// ── Mocks ─────────────────────────────────────────────────────────────────────

vi.mock("@supabase/supabase-js", () => ({
  createClient: vi.fn(() => ({
    auth: { getUser: getUserSpy },
  })),
}));

vi.mock("@spencare/domain-application", () => ({
  listCaptureCandidatesQuery: listCaptureCandidatesQuerySpy,
  editCaptureCandidate: editCaptureCandidateSpy,
  dismissCaptureCandidate: dismissCaptureCandidateSpy,
  acceptCaptureCandidate: acceptCaptureCandidateSpy,
  checkRateLimit: checkRateLimitSpy,
  RATE_LIMITS: { MOBILE_DATA: "mobile_data" },
}));

vi.mock("@/lib/supabase/service", () => ({
  createServiceRoleSupabaseClient: vi.fn(() => ({})),
}));

// ── Fixtures ──────────────────────────────────────────────────────────────────

const MOCK_USER = { id: "user-abc", email: "test@example.com" };
const CANDIDATE_ID = "550e8400-e29b-41d4-a716-446655440000";

const MOCK_CANDIDATE = {
  id: CANDIDATE_ID,
  user_id: "user-abc",
  capture_event_id: "evt-1",
  direction: "expense" as const,
  amount_minor: 50000,
  currency: "INR",
  occurred_at: "2026-11-07T10:00:00Z",
  merchant: "Swiggy",
  description: null,
  account_id: "acct-1",
  category_id: "cat-1",
  review_status: "pending" as const,
  created_transaction_id: null,
  created_at: "2026-11-07T00:00:00Z",
  updated_at: "2026-11-07T00:00:00Z",
};

const MOCK_TRANSACTION = { id: "txn-1", amount_minor: 50000 };

function buildRequest(url: string, method: string, body?: unknown, token = "valid-token"): Request {
  return new Request(url, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
}

const BASE = "http://localhost:3000/api/mobile/capture/candidates";

beforeEach(() => {
  vi.clearAllMocks();
  getUserSpy.mockResolvedValue({ data: { user: MOCK_USER }, error: null });
  checkRateLimitSpy.mockResolvedValue(true); // allow by default
  listCaptureCandidatesQuerySpy.mockResolvedValue([MOCK_CANDIDATE]);
  editCaptureCandidateSpy.mockResolvedValue({ ok: true, value: MOCK_CANDIDATE });
  dismissCaptureCandidateSpy.mockResolvedValue({ ok: true, value: undefined });
  acceptCaptureCandidateSpy.mockResolvedValue({ ok: true, value: MOCK_TRANSACTION });
});

// ── GET — authentication ──────────────────────────────────────────────────────

describe("GET /api/mobile/capture/candidates — authentication", () => {
  it("returns 401 when no Authorization header", async () => {
    const req = new Request(BASE);
    const res = await GET(req);
    expect(res.status).toBe(401);
  });

  it("returns 401 when token is invalid", async () => {
    getUserSpy.mockResolvedValue({ data: { user: null }, error: { message: "bad token" } });
    const res = await GET(buildRequest(BASE, "GET"));
    expect(res.status).toBe(401);
  });

  it("returns 429 when rate limited", async () => {
    checkRateLimitSpy.mockResolvedValue(false);
    const res = await GET(buildRequest(BASE, "GET"));
    expect(res.status).toBe(429);
  });
});

// ── GET — query params ────────────────────────────────────────────────────────

describe("GET /api/mobile/capture/candidates — query params", () => {
  it("defaults to status=pending and returns candidates array", async () => {
    const req = new Request(BASE, { headers: { Authorization: "Bearer valid-token" } });
    const res = await GET(req);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(Array.isArray(body.candidates)).toBe(true);
    expect(listCaptureCandidatesQuerySpy).toHaveBeenCalledWith(
      expect.anything(),
      "pending",
    );
  });

  it("accepts explicit status=edited", async () => {
    const req = new Request(`${BASE}?status=edited`, {
      headers: { Authorization: "Bearer valid-token" },
    });
    const res = await GET(req);
    expect(res.status).toBe(200);
    expect(listCaptureCandidatesQuerySpy).toHaveBeenCalledWith(expect.anything(), "edited");
  });

  it("returns 400 for invalid status value", async () => {
    const req = new Request(`${BASE}?status=unknown`, {
      headers: { Authorization: "Bearer valid-token" },
    });
    const res = await GET(req);
    expect(res.status).toBe(400);
  });
});

// ── PATCH — authentication ────────────────────────────────────────────────────

describe("PATCH /api/mobile/capture/candidates — authentication", () => {
  it("returns 401 with no token", async () => {
    const req = new Request(BASE, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "dismiss", candidate_id: CANDIDATE_ID }),
    });
    const res = await PATCH(req);
    expect(res.status).toBe(401);
  });
});

// ── PATCH — validation ────────────────────────────────────────────────────────

describe("PATCH /api/mobile/capture/candidates — validation", () => {
  it("returns 400 for invalid JSON", async () => {
    const req = new Request(BASE, {
      method: "PATCH",
      headers: { Authorization: "Bearer valid-token", "Content-Type": "application/json" },
      body: "not{json",
    });
    const res = await PATCH(req);
    expect(res.status).toBe(400);
  });

  it("returns 400 when candidate_id is missing", async () => {
    const res = await PATCH(buildRequest(BASE, "PATCH", { action: "dismiss" }));
    expect(res.status).toBe(400);
  });

  it("returns 400 when candidate_id is not a UUID", async () => {
    const res = await PATCH(buildRequest(BASE, "PATCH", { action: "dismiss", candidate_id: "not-a-uuid" }));
    expect(res.status).toBe(400);
  });

  it("returns 400 when action is unknown", async () => {
    const res = await PATCH(buildRequest(BASE, "PATCH", { action: "approve", candidate_id: CANDIDATE_ID }));
    expect(res.status).toBe(400);
  });
});

// ── PATCH dismiss ─────────────────────────────────────────────────────────────

describe("PATCH /api/mobile/capture/candidates — action=dismiss", () => {
  it("returns 204 on success", async () => {
    const res = await PATCH(buildRequest(BASE, "PATCH", { action: "dismiss", candidate_id: CANDIDATE_ID }));
    expect(res.status).toBe(204);
    expect(dismissCaptureCandidateSpy).toHaveBeenCalledWith(expect.anything(), CANDIDATE_ID);
  });

  it("returns 404 when candidate not found", async () => {
    dismissCaptureCandidateSpy.mockResolvedValue({
      ok: false,
      error: { code: "not_found", message: "Candidate not found." },
    });
    const res = await PATCH(buildRequest(BASE, "PATCH", { action: "dismiss", candidate_id: CANDIDATE_ID }));
    expect(res.status).toBe(404);
  });

  it("returns 422 for wrong status", async () => {
    dismissCaptureCandidateSpy.mockResolvedValue({
      ok: false,
      error: { code: "wrong_status", message: "Cannot dismiss an accepted candidate." },
    });
    const res = await PATCH(buildRequest(BASE, "PATCH", { action: "dismiss", candidate_id: CANDIDATE_ID }));
    expect(res.status).toBe(422);
  });
});

// ── PATCH edit ────────────────────────────────────────────────────────────────

describe("PATCH /api/mobile/capture/candidates — action=edit", () => {
  it("returns 200 with updated candidate", async () => {
    const res = await PATCH(buildRequest(BASE, "PATCH", {
      action: "edit",
      candidate_id: CANDIDATE_ID,
      amount_minor: 75000,
      occurred_at: "2026-11-07T12:00:00Z",
    }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.candidate).toBeDefined();
  });

  it("passes all optional fields to editCaptureCandidate", async () => {
    await PATCH(buildRequest(BASE, "PATCH", {
      action: "edit",
      candidate_id: CANDIDATE_ID,
      direction: "income",
      amount_minor: 100000,
      occurred_at: "2026-11-07T00:00:00Z",
      merchant: "HDFC Bank",
      account_id: "550e8400-e29b-41d4-a716-446655440001",
      category_id: "550e8400-e29b-41d4-a716-446655440002",
    }));
    expect(editCaptureCandidateSpy).toHaveBeenCalledWith(
      expect.anything(),
      CANDIDATE_ID,
      expect.objectContaining({
        direction: "income",
        amountMinor: 100000,
        occurredAt: "2026-11-07T00:00:00Z",
        merchant: "HDFC Bank",
      }),
    );
  });

  it("returns 404 when candidate not found", async () => {
    editCaptureCandidateSpy.mockResolvedValue({
      ok: false,
      error: { code: "not_found", message: "Candidate not found." },
    });
    const res = await PATCH(buildRequest(BASE, "PATCH", {
      action: "edit",
      candidate_id: CANDIDATE_ID,
    }));
    expect(res.status).toBe(404);
  });
});

// ── PATCH accept ──────────────────────────────────────────────────────────────

describe("PATCH /api/mobile/capture/candidates — action=accept", () => {
  it("returns 200 with ok:true and transaction", async () => {
    const res = await PATCH(buildRequest(BASE, "PATCH", {
      action: "accept",
      candidate_id: CANDIDATE_ID,
    }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.transaction).toBeDefined();
  });

  it("calls acceptCaptureCandidate with the candidate id", async () => {
    await PATCH(buildRequest(BASE, "PATCH", { action: "accept", candidate_id: CANDIDATE_ID }));
    expect(acceptCaptureCandidateSpy).toHaveBeenCalledWith(expect.anything(), CANDIDATE_ID);
  });

  it("returns 422 when candidate is incomplete (occurred_at null)", async () => {
    acceptCaptureCandidateSpy.mockResolvedValue({
      ok: false,
      error: { code: "incomplete", message: "Edit to fill in the missing amount or date before confirming." },
    });
    const res = await PATCH(buildRequest(BASE, "PATCH", {
      action: "accept",
      candidate_id: CANDIDATE_ID,
    }));
    expect(res.status).toBe(422);
    const body = await res.json();
    expect(body.error).toContain("missing");
  });

  it("returns 404 when candidate not found", async () => {
    acceptCaptureCandidateSpy.mockResolvedValue({
      ok: false,
      error: { code: "not_found", message: "Candidate not found." },
    });
    const res = await PATCH(buildRequest(BASE, "PATCH", {
      action: "accept",
      candidate_id: CANDIDATE_ID,
    }));
    expect(res.status).toBe(404);
  });
});

// ── Cross-user isolation (structural) ─────────────────────────────────────────

describe("cross-user isolation", () => {
  it("resolveUser derives userId from verified token, not request body", async () => {
    // The route never reads user_id from the body — it comes from getUser(token).
    // A body with a different user_id is simply ignored.
    const res = await PATCH(buildRequest(BASE, "PATCH", {
      action: "dismiss",
      candidate_id: CANDIDATE_ID,
      user_id: "attacker-user-id",   // must be ignored
    }));
    // 400 (extra field) or 204 (ignored field); either way, dismissCandidateSpy
    // is called with the token-derived ctx, not an injected user_id.
    expect([204, 400]).toContain(res.status);
    if (dismissCaptureCandidateSpy.mock.calls.length > 0) {
      const ctx = dismissCaptureCandidateSpy.mock.calls[0][0] as { userId: string };
      expect(ctx.userId).toBe(MOCK_USER.id);
    }
  });
});
