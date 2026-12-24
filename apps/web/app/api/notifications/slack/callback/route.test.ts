import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createHmac } from "node:crypto";
import { NextRequest } from "next/server";

// ── Mocks ──────────────────────────────────────────────────────────────────────

const mockGetUser = vi.hoisted(() => vi.fn());
const mockSaveChannelConnection = vi.hoisted(() => vi.fn());
const mockFetch = vi.hoisted(() => vi.fn());

vi.mock("@/lib/supabase/server", () => ({
  createServerSupabaseClient: vi.fn(() => ({
    auth: { getUser: mockGetUser },
  })),
}));

vi.mock("@/lib/supabase/service", () => ({
  createServiceRoleSupabaseClient: vi.fn(() => ({})),
}));

vi.mock("@spencare/domain-infra", () => ({
  saveChannelConnection: mockSaveChannelConnection,
  // Pulled in by the domain-application barrel; unused by this route.
  getCategorySpending: vi.fn(),
}));

// Stub global fetch for Slack token exchange
vi.stubGlobal("fetch", mockFetch);

// ── Helpers ───────────────────────────────────────────────────────────────────

const ENC_KEY = "a".repeat(64);
const APP_URL = "https://example.com";

function buildState(userId: string, offsetSecs = 0): string {
  const expiresAt = Math.floor(Date.now() / 1000) + 600 + offsetSecs;
  const payload = `${userId}:${expiresAt}`;
  const sig = createHmac("sha256", Buffer.from(ENC_KEY, "hex")).update(payload).digest("hex");
  return Buffer.from(payload).toString("base64url") + "." + sig;
}

function buildRequest(params: Record<string, string>) {
  const url = new URL("http://localhost/api/notifications/slack/callback");
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  return new NextRequest(url.toString());
}

// Happy-path Slack OAuth v2 response with bot token
const MOCK_SLACK_RESPONSE = {
  ok: true,
  access_token: "xoxb-workspace-bot-token",
  bot_user_id: "U_BOT_123",
  authed_user: { id: "U_INSTALLER_456" },
  team: { id: "T_TEAM_789", name: "Acme Corp" },
};

// ── Tests ──────────────────────────────────────────────────────────────────────

import { GET } from "./route";

describe("GET /api/notifications/slack/callback", () => {
  beforeEach(() => {
    vi.stubEnv("CHANNEL_ENCRYPTION_KEY", ENC_KEY);
    vi.stubEnv("SLACK_CLIENT_ID", "cid");
    vi.stubEnv("SLACK_CLIENT_SECRET", "csec");
    vi.stubEnv("SLACK_REDIRECT_URI", "https://example.com/api/notifications/slack/callback");
    vi.stubEnv("NEXT_PUBLIC_APP_URL", APP_URL);
    mockGetUser.mockResolvedValue({ data: { user: { id: "user-abc" } } });
    mockSaveChannelConnection.mockResolvedValue(undefined);
    mockFetch.mockResolvedValue({
      json: () => Promise.resolve(MOCK_SLACK_RESPONSE),
    });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetAllMocks();
  });

  it("redirects to fail URL when env vars missing", async () => {
    vi.stubEnv("SLACK_CLIENT_SECRET", "");
    const req = buildRequest({ code: "abc", state: buildState("user-abc") });
    const res = await GET(req);
    expect(res.headers.get("location")).toContain("slackError=1");
  });

  it("redirects to fail URL when code is missing", async () => {
    const req = buildRequest({ state: buildState("user-abc") });
    const res = await GET(req);
    expect(res.headers.get("location")).toContain("slackError=1");
  });

  it("redirects to fail URL when error param present (user cancelled)", async () => {
    const req = buildRequest({ error: "access_denied", state: buildState("user-abc") });
    const res = await GET(req);
    expect(res.headers.get("location")).toContain("slackError=1");
  });

  it("redirects to fail URL for invalid state signature", async () => {
    const badState = buildState("user-abc").replace(/\.[0-9a-f]+$/, ".deadbeef");
    const req = buildRequest({ code: "c", state: badState });
    const res = await GET(req);
    expect(res.headers.get("location")).toContain("slackError=1");
  });

  it("redirects to fail URL for expired state", async () => {
    const expiredState = buildState("user-abc", -700); // already expired
    const req = buildRequest({ code: "c", state: expiredState });
    const res = await GET(req);
    expect(res.headers.get("location")).toContain("slackError=1");
  });

  it("redirects to fail URL when session user does not match state userId", async () => {
    mockGetUser.mockResolvedValue({ data: { user: { id: "different-user" } } });
    const req = buildRequest({ code: "c", state: buildState("user-abc") });
    const res = await GET(req);
    expect(res.headers.get("location")).toContain("slackError=1");
  });

  it("redirects to fail URL when Slack token exchange fails", async () => {
    mockFetch.mockResolvedValue({
      json: () => Promise.resolve({ ok: false, error: "invalid_code" }),
    });
    const req = buildRequest({ code: "bad-code", state: buildState("user-abc") });
    const res = await GET(req);
    expect(res.headers.get("location")).toContain("slackError=1");
  });

  it("redirects to fail URL when Slack response missing bot access_token", async () => {
    mockFetch.mockResolvedValue({
      json: () => Promise.resolve({ ok: true, authed_user: { id: "U_INST" }, team: { id: "T", name: "X" } }),
    });
    const req = buildRequest({ code: "c", state: buildState("user-abc") });
    const res = await GET(req);
    expect(res.headers.get("location")).toContain("slackError=1");
  });

  it("saves workspace bot token (not user token) and redirects to success on happy path", async () => {
    const req = buildRequest({ code: "good-code", state: buildState("user-abc") });
    const res = await GET(req);

    expect(mockSaveChannelConnection).toHaveBeenCalledOnce();
    const [, userId, channel, metadata, displayName] = mockSaveChannelConnection.mock.calls[0];
    expect(userId).toBe("user-abc");
    expect(channel).toBe("slack");

    // Verifies workspace bot token is stored (not identity-only user token)
    expect(metadata.bot_token).toBe("xoxb-workspace-bot-token");
    expect(metadata.installer_user_id).toBe("U_INSTALLER_456");
    expect(metadata.bot_user_id).toBe("U_BOT_123");
    expect(metadata.team_id).toBe("T_TEAM_789");
    expect(metadata.team_name).toBe("Acme Corp");
    expect(displayName).toBe("Acme Corp");

    // Legacy user-token fields must NOT exist
    expect((metadata as Record<string, unknown>).access_token).toBeUndefined();

    expect(res.headers.get("location")).toContain("slackConnected=1");
  });

  it("redirects to fail URL when saveChannelConnection throws", async () => {
    mockSaveChannelConnection.mockRejectedValue(new Error("DB down"));
    const req = buildRequest({ code: "c", state: buildState("user-abc") });
    const res = await GET(req);
    expect(res.headers.get("location")).toContain("slackError=1");
  });
});
