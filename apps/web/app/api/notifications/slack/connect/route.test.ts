import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// ── Mocks ──────────────────────────────────────────────────────────────────────

const mockGetUser = vi.hoisted(() => vi.fn());

vi.mock("@/lib/supabase/server", () => ({
  createServerSupabaseClient: vi.fn(() => ({
    auth: { getUser: mockGetUser },
  })),
}));

// ── Tests ──────────────────────────────────────────────────────────────────────

import { GET } from "./route";

describe("GET /api/notifications/slack/connect", () => {
  beforeEach(() => {
    vi.stubEnv("SLACK_CLIENT_ID", "test-client-id");
    vi.stubEnv("SLACK_REDIRECT_URI", "https://example.com/api/notifications/slack/callback");
    vi.stubEnv("CHANNEL_ENCRYPTION_KEY", "a".repeat(64));
    mockGetUser.mockResolvedValue({ data: { user: { id: "user-123" } } });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    mockGetUser.mockReset();
  });

  it("returns 503 when SLACK_CLIENT_ID is missing", async () => {
    vi.stubEnv("SLACK_CLIENT_ID", "");
    const res = await GET();
    expect(res.status).toBe(503);
  });

  it("returns 503 when SLACK_REDIRECT_URI is missing", async () => {
    vi.stubEnv("SLACK_REDIRECT_URI", "");
    const res = await GET();
    expect(res.status).toBe(503);
  });

  it("returns 503 when CHANNEL_ENCRYPTION_KEY is missing", async () => {
    vi.stubEnv("CHANNEL_ENCRYPTION_KEY", "");
    const res = await GET();
    expect(res.status).toBe(503);
  });

  it("returns 401 when user is not authenticated", async () => {
    mockGetUser.mockResolvedValue({ data: { user: null } });
    const res = await GET();
    expect(res.status).toBe(401);
  });

  it("redirects to Slack OAuth URL with bot scopes and signed state", async () => {
    const res = await GET();
    expect(res.status).toBe(307);
    const location = res.headers.get("location");
    expect(location).toMatch(/^https:\/\/slack\.com\/oauth\/v2\/authorize/);
    const url = new URL(location!);
    expect(url.searchParams.get("client_id")).toBe("test-client-id");
    // Bot scopes for workspace installation
    expect(url.searchParams.get("scope")).toBe("chat:write,im:write");
    // User scope for installer identity
    expect(url.searchParams.get("user_scope")).toBe("identity.basic");
    expect(url.searchParams.get("redirect_uri")).toBe(
      "https://example.com/api/notifications/slack/callback",
    );
    // state must be present and have two parts separated by "."
    const state = url.searchParams.get("state");
    expect(state).toBeTruthy();
    expect(state!.includes(".")).toBe(true);
  });
});
