import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// ── Mocks ──────────────────────────────────────────────────────────────────────

const mockGetUser = vi.hoisted(() => vi.fn());
const mockSendNotificationEmail = vi.hoisted(() => vi.fn());

vi.mock("@/lib/supabase/server", () => ({
  createServerSupabaseClient: vi.fn(() => ({
    auth: { getUser: mockGetUser },
  })),
}));

vi.mock("@/lib/notifications/emailProvider", () => ({
  sendNotificationEmail: mockSendNotificationEmail,
}));

// ── Tests ──────────────────────────────────────────────────────────────────────

import { POST } from "./route";

describe("POST /api/notifications/email/test", () => {
  beforeEach(() => {
    vi.stubEnv("EMAIL_CHANNEL_ENABLED", "true");
    vi.stubEnv("RESEND_API_KEY", "re_test_key");
    vi.stubEnv("NOTIFICATION_FROM_EMAIL", "santhosh@spenmate.com");
    mockGetUser.mockResolvedValue({ data: { user: { id: "user-xyz", email: "user@example.com" } } });
    mockSendNotificationEmail.mockResolvedValue({ ok: true, messageId: "msg-123" });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetAllMocks();
  });

  it("returns 401 when user is not authenticated", async () => {
    mockGetUser.mockResolvedValue({ data: { user: null } });
    const res = await POST();
    expect(res.status).toBe(401);
  });

  it("returns 503 when EMAIL_CHANNEL_ENABLED is not true", async () => {
    vi.stubEnv("EMAIL_CHANNEL_ENABLED", "false");
    const res = await POST();
    expect(res.status).toBe(503);
    expect(mockSendNotificationEmail).not.toHaveBeenCalled();
  });

  it("returns 503 when EMAIL_CHANNEL_ENABLED is unset", async () => {
    vi.stubEnv("EMAIL_CHANNEL_ENABLED", "");
    const res = await POST();
    expect(res.status).toBe(503);
    expect(mockSendNotificationEmail).not.toHaveBeenCalled();
  });

  it("returns 503 when RESEND_API_KEY is missing", async () => {
    vi.stubEnv("RESEND_API_KEY", "");
    const res = await POST();
    expect(res.status).toBe(503);
    expect(mockSendNotificationEmail).not.toHaveBeenCalled();
  });

  it("returns 422 when user has no email address", async () => {
    mockGetUser.mockResolvedValue({ data: { user: { id: "user-xyz", email: null } } });
    const res = await POST();
    expect(res.status).toBe(422);
    expect(mockSendNotificationEmail).not.toHaveBeenCalled();
  });

  it("sends test email and returns 200 on success", async () => {
    const res = await POST();
    expect(res.status).toBe(200);
    const body = await res.json() as { ok: boolean; messageId: string };
    expect(body.ok).toBe(true);
    expect(mockSendNotificationEmail).toHaveBeenCalledOnce();
    expect(mockSendNotificationEmail).toHaveBeenCalledWith(
      expect.objectContaining({ to: "user@example.com" }),
    );
  });

  it("returns 502 when email provider fails", async () => {
    mockSendNotificationEmail.mockResolvedValue({ ok: false, error: "Delivery failed" });
    const res = await POST();
    expect(res.status).toBe(502);
  });
});
