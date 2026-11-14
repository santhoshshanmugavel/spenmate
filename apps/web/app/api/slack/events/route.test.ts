import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createHmac } from "node:crypto";
import { NextRequest } from "next/server";

/**
 * HTTP route tests for the Slack Events API handler.
 * Does not make real Slack API calls or hit a database.
 *
 * processSlackEvent() runs fire-and-forget (void), so each test that
 * checks side effects must flush the microtask/timer queue with a
 * short setTimeout before asserting on mock calls.
 *
 * processedEventIds is module-scoped and persists across tests in this
 * file. Each test therefore uses a unique event_id to avoid cross-test
 * interference, and the dedup test relies on that same persistence.
 */

// ── Mocks ─────────────────────────────────────────────────────────────────────

const mockSendSlackChannel = vi.hoisted(() => vi.fn());

vi.mock("@/lib/notifications/slackProvider", () => ({
  sendSlackChannel: mockSendSlackChannel,
  buildAlertBlocks: vi.fn().mockReturnValue([]),
  SLACK_CHANNELS: {
    alerts: "#spencare-alerts",
    dev: "#spencare-dev",
    notifications: "#spencare-notifications",
  },
}));

vi.mock("@/lib/supabase/service", () => ({
  createServiceRoleSupabaseClient: vi.fn(() => ({})),
}));

// ── Helpers ───────────────────────────────────────────────────────────────────

const SECRET = "test-slack-signing-secret";

function buildSignedRequest(
  body: object,
  overrides?: { tsOffset?: number; sig?: string; signingSecret?: string },
): NextRequest {
  const rawBody = JSON.stringify(body);
  const ts = Math.floor(Date.now() / 1000) + (overrides?.tsOffset ?? 0);
  const secret = overrides?.signingSecret ?? SECRET;
  const baseString = `v0:${ts}:${rawBody}`;
  const hmac = createHmac("sha256", secret).update(baseString).digest("hex");
  const sig = overrides?.sig ?? `v0=${hmac}`;

  return new NextRequest("http://localhost/api/slack/events", {
    method: "POST",
    body: rawBody,
    headers: {
      "content-type": "application/json",
      "x-slack-request-timestamp": String(ts),
      "x-slack-signature": sig,
    },
  });
}

/** Flush the event loop so fire-and-forget processSlackEvent() can complete. */
function flushAsync(ms = 10): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

// ── Import after mocks ────────────────────────────────────────────────────────

import { POST } from "./route";

// ── Tests ─────────────────────────────────────────────────────────────────────

describe("POST /api/slack/events", () => {
  beforeEach(() => {
    vi.stubEnv("SLACK_SIGNING_SECRET", SECRET);
    mockSendSlackChannel.mockReset();
    mockSendSlackChannel.mockResolvedValue({ ok: true, messageTs: "123.456" });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  // 1. Missing signing secret
  it("returns 401 when SLACK_SIGNING_SECRET is not configured", async () => {
    vi.stubEnv("SLACK_SIGNING_SECRET", "");
    const req = buildSignedRequest({ type: "url_verification", challenge: "ch" });
    const res = await POST(req);
    expect(res.status).toBe(401);
    expect(mockSendSlackChannel).not.toHaveBeenCalled();
  });

  // 2. Invalid signature
  it("returns 401 for an invalid Slack signature", async () => {
    const req = buildSignedRequest(
      { type: "url_verification", challenge: "ch" },
      { sig: "v0=invalidsignature000" },
    );
    const res = await POST(req);
    expect(res.status).toBe(401);
  });

  it("returns 401 for a replayed (too-old) timestamp", async () => {
    const req = buildSignedRequest(
      { type: "url_verification", challenge: "ch" },
      { tsOffset: -400 }, // 400 s ago exceeds the 300 s replay window
    );
    const res = await POST(req);
    expect(res.status).toBe(401);
  });

  // 3. URL verification challenge
  it("responds to url_verification with the challenge token", async () => {
    const req = buildSignedRequest({ type: "url_verification", challenge: "abc123" });
    const res = await POST(req);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { challenge: string };
    expect(body.challenge).toBe("abc123");
    expect(mockSendSlackChannel).not.toHaveBeenCalled();
  });

  // 4. Valid app_mention
  it("acknowledges an app_mention and posts a reply to the same channel", async () => {
    const req = buildSignedRequest({
      type: "event_callback",
      event_id: "Ev_MENTION_A",
      event: { type: "app_mention", text: "hello bot", channel: "C_MENTION", user: "U1" },
    });
    const res = await POST(req);
    expect(res.status).toBe(200);

    await flushAsync();

    expect(mockSendSlackChannel).toHaveBeenCalledOnce();
    expect(mockSendSlackChannel).toHaveBeenCalledWith(
      "C_MENTION",
      expect.objectContaining({ text: expect.any(String) }),
    );
  });

  it("replies with help text when mention contains 'help'", async () => {
    const req = buildSignedRequest({
      type: "event_callback",
      event_id: "Ev_MENTION_HELP",
      event: { type: "app_mention", text: "help please", channel: "C_HELP", user: "U2" },
    });
    await POST(req);
    await flushAsync();

    const [, opts] = mockSendSlackChannel.mock.calls[0]!;
    expect((opts as { text: string }).text).toContain("Help");
  });

  // 5. Bot-generated messages (loop prevention)
  it("ignores events that have a bot_id (bot loop prevention)", async () => {
    const req = buildSignedRequest({
      type: "event_callback",
      event_id: "Ev_BOT_ID",
      event: { type: "message", bot_id: "B_SELF", text: "I am a bot", channel: "D_BOT" },
    });
    const res = await POST(req);
    expect(res.status).toBe(200);
    await flushAsync();
    expect(mockSendSlackChannel).not.toHaveBeenCalled();
  });

  it("ignores events with subtype bot_message", async () => {
    const req = buildSignedRequest({
      type: "event_callback",
      event_id: "Ev_BOT_MSG",
      event: { type: "message", subtype: "bot_message", text: "automated", channel: "D_BOT2" },
    });
    const res = await POST(req);
    expect(res.status).toBe(200);
    await flushAsync();
    expect(mockSendSlackChannel).not.toHaveBeenCalled();
  });

  // 6. Duplicate event IDs
  it("processes a duplicate event_id only once", async () => {
    const payload = {
      type: "event_callback",
      event_id: "Ev_DEDUP_UNIQUE_XYZ",
      event: { type: "app_mention", text: "hi", channel: "C_DEDUP", user: "U3" },
    };
    const [res1, res2] = await Promise.all([
      POST(buildSignedRequest(payload)),
      POST(buildSignedRequest(payload)),
    ]);

    expect(res1.status).toBe(200);
    expect(res2.status).toBe(200);

    // Allow both fire-and-forget processSlackEvent calls to settle
    await flushAsync(20);

    // Despite two concurrent requests, sendSlackChannel must fire exactly once
    expect(mockSendSlackChannel).toHaveBeenCalledOnce();
  });

  // 7. Unsupported event types
  it("acknowledges unsupported event types without calling Slack", async () => {
    const req = buildSignedRequest({
      type: "event_callback",
      event_id: "Ev_UNKNOWN",
      event: { type: "some_future_event_type", user: "U4" },
    });
    const res = await POST(req);
    expect(res.status).toBe(200);
    await flushAsync();
    expect(mockSendSlackChannel).not.toHaveBeenCalled();
  });

  it("acknowledges app_home_opened without calling Slack (not implemented in Phase 1)", async () => {
    const req = buildSignedRequest({
      type: "event_callback",
      event_id: "Ev_HOME_OPENED",
      event: { type: "app_home_opened", user: "U5" },
    });
    const res = await POST(req);
    expect(res.status).toBe(200);
    await flushAsync();
    expect(mockSendSlackChannel).not.toHaveBeenCalled();
  });
});
