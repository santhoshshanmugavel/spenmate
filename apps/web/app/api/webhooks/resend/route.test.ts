import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createHmac } from "node:crypto";
import { NextRequest } from "next/server";

/**
 * Resend webhook handler tests.
 * Verifies signature validation and delivery status updates.
 */

// ── Mocks ─────────────────────────────────────────────────────────────────────
// vi.hoisted so the references are defined before the hoisted vi.mock factories.

const mockUpdateDelivery = vi.hoisted(() => vi.fn());

vi.mock("@spencare/domain-infra", () => ({
  updateNotificationDeliveryByProviderMessageId: mockUpdateDelivery,
}));

vi.mock("@/lib/supabase/service", () => ({
  createServiceRoleSupabaseClient: vi.fn(() => ({})),
}));

// ── Helpers ───────────────────────────────────────────────────────────────────

const SECRET = "whsec_dGVzdHNlY3JldA=="; // whsec_ + base64("testsecret")

function buildSignedRequest(body: object, overrideTs?: number): NextRequest {
  const rawBody = JSON.stringify(body);
  const msgId = "msg_01HTEST";
  const ts = overrideTs ?? Math.floor(Date.now() / 1000);

  const toSign = `${msgId}.${ts}.${rawBody}`;
  const keyBytes = Buffer.from(SECRET.slice("whsec_".length), "base64");
  const hmac = createHmac("sha256", keyBytes).update(toSign).digest("base64");

  return new NextRequest("http://localhost/api/webhooks/resend", {
    method: "POST",
    body: rawBody,
    headers: {
      "content-type": "application/json",
      "svix-id": msgId,
      "svix-timestamp": String(ts),
      "svix-signature": `v1,${hmac}`,
    },
  });
}

// ── Tests ─────────────────────────────────────────────────────────────────────

describe("POST /api/webhooks/resend", () => {
  beforeEach(() => {
    vi.stubEnv("RESEND_WEBHOOK_SECRET", SECRET);
    mockUpdateDelivery.mockReset();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("returns 503 when RESEND_WEBHOOK_SECRET is not configured", async () => {
    vi.stubEnv("RESEND_WEBHOOK_SECRET", "");
    const { POST } = await import("./route");
    const req = buildSignedRequest({ type: "email.delivered", data: { email_id: "abc" } });
    const res = await POST(req);
    expect(res.status).toBe(503);
    expect(mockUpdateDelivery).not.toHaveBeenCalled();
  });

  it("returns 401 for missing signature headers", async () => {
    const { POST } = await import("./route");
    const req = new NextRequest("http://localhost/api/webhooks/resend", {
      method: "POST",
      body: JSON.stringify({ type: "email.delivered", data: { email_id: "abc" } }),
      headers: { "content-type": "application/json" },
    });
    const res = await POST(req);
    expect(res.status).toBe(401);
  });

  it("returns 401 for a replayed (too-old) request", async () => {
    const { POST } = await import("./route");
    const oldTs = Math.floor(Date.now() / 1000) - 400; // 400s ago > 300s limit
    const req = buildSignedRequest({ type: "email.delivered", data: { email_id: "x" } }, oldTs);
    const res = await POST(req);
    expect(res.status).toBe(401);
  });

  it("updates delivery to 'delivered' on email.delivered event", async () => {
    mockUpdateDelivery.mockResolvedValueOnce(true);
    const { POST } = await import("./route");

    const req = buildSignedRequest({
      type: "email.delivered",
      data: { email_id: "resend-msg-123" },
    });
    const res = await POST(req);

    expect(res.status).toBe(200);
    expect(mockUpdateDelivery).toHaveBeenCalledWith(
      expect.anything(),
      "resend-msg-123",
      "email",
      { status: "delivered", errorCode: undefined },
    );
  });

  it("updates delivery to 'failed' on email.bounced event", async () => {
    mockUpdateDelivery.mockResolvedValueOnce(true);
    const { POST } = await import("./route");

    const req = buildSignedRequest({
      type: "email.bounced",
      data: { email_id: "resend-msg-456", bounce: { message: "mailbox_full" } },
    });
    const res = await POST(req);

    expect(res.status).toBe(200);
    expect(mockUpdateDelivery).toHaveBeenCalledWith(
      expect.anything(),
      "resend-msg-456",
      "email",
      { status: "failed", errorCode: "mailbox_full" },
    );
  });

  it("does not update DB for email.sent (still pending)", async () => {
    const { POST } = await import("./route");

    const req = buildSignedRequest({
      type: "email.sent",
      data: { email_id: "resend-msg-789" },
    });
    const res = await POST(req);

    expect(res.status).toBe(200);
    expect(mockUpdateDelivery).not.toHaveBeenCalled();
  });

  it("returns 200 even when DB update throws (prevents Resend retries)", async () => {
    mockUpdateDelivery.mockRejectedValueOnce(new Error("DB connection lost"));
    const { POST } = await import("./route");

    const req = buildSignedRequest({
      type: "email.delivered",
      data: { email_id: "resend-msg-err" },
    });
    const res = await POST(req);
    expect(res.status).toBe(200);
  });
});
