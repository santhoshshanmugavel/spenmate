import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// ── Mocks ──────────────────────────────────────────────────────────────────────

const mockGetUser = vi.hoisted(() => vi.fn());
const mockGetChannelConnectionMetadata = vi.hoisted(() => vi.fn());
const mockSendCustomerSlackDm = vi.hoisted(() => vi.fn());

vi.mock("@/lib/supabase/server", () => ({
  createServerSupabaseClient: vi.fn(() => ({
    auth: { getUser: mockGetUser },
  })),
}));

vi.mock("@/lib/supabase/service", () => ({
  createServiceRoleSupabaseClient: vi.fn(() => ({})),
}));

vi.mock("@spencare/domain-infra", () => ({
  getChannelConnectionMetadata: mockGetChannelConnectionMetadata,
}));

vi.mock("@/lib/notifications/slackProvider", () => ({
  sendCustomerSlackDm: mockSendCustomerSlackDm,
}));

// ── Helpers ───────────────────────────────────────────────────────────────────

function makeSlackMeta(overrides?: Partial<Record<string, string>>) {
  return {
    bot_token: "xoxb-workspace-token",
    installer_user_id: "U_INSTALLER_123",
    bot_user_id: "U_BOT_456",
    team_id: "T_TEAM",
    team_name: "Acme Corp",
    ...overrides,
  };
}

// ── Tests ──────────────────────────────────────────────────────────────────────

import { POST } from "./route";

describe("POST /api/notifications/slack/test", () => {
  beforeEach(() => {
    vi.stubEnv("CHANNEL_ENCRYPTION_KEY", "a".repeat(64));
    mockGetUser.mockResolvedValue({ data: { user: { id: "user-xyz" } } });
    mockGetChannelConnectionMetadata.mockResolvedValue(makeSlackMeta());
    mockSendCustomerSlackDm.mockResolvedValue({ ok: true, messageTs: "1234.567" });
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

  it("returns 503 when CHANNEL_ENCRYPTION_KEY is missing", async () => {
    vi.stubEnv("CHANNEL_ENCRYPTION_KEY", "");
    const res = await POST();
    expect(res.status).toBe(503);
  });

  it("returns 400 when Slack is not connected", async () => {
    mockGetChannelConnectionMetadata.mockResolvedValue(null);
    const res = await POST();
    expect(res.status).toBe(400);
  });

  it("returns 400 when metadata has no installer_user_id", async () => {
    mockGetChannelConnectionMetadata.mockResolvedValue(makeSlackMeta({ installer_user_id: "" }));
    const res = await POST();
    expect(res.status).toBe(400);
  });

  it("returns 400 when metadata has no bot_token", async () => {
    mockGetChannelConnectionMetadata.mockResolvedValue(makeSlackMeta({ bot_token: "" }));
    const res = await POST();
    expect(res.status).toBe(400);
  });

  it("returns 502 when sendCustomerSlackDm fails", async () => {
    mockSendCustomerSlackDm.mockResolvedValue({ ok: false, error: "token_revoked" });
    const res = await POST();
    expect(res.status).toBe(502);
  });

  it("sends DM with workspace bot token and returns 200 on success", async () => {
    const res = await POST();
    expect(res.status).toBe(200);
    const body = await res.json() as { ok: boolean };
    expect(body.ok).toBe(true);
    expect(mockSendCustomerSlackDm).toHaveBeenCalledOnce();
    // Must use workspace bot token, not global SLACK_BOT_TOKEN
    expect(mockSendCustomerSlackDm).toHaveBeenCalledWith(
      "xoxb-workspace-token",
      "U_INSTALLER_123",
      expect.objectContaining({ text: expect.stringContaining("test") }),
    );
  });

  it("workspace isolation: uses only the calling user's token", async () => {
    // User A's metadata
    const userAMeta = makeSlackMeta({ bot_token: "xoxb-user-a-token", installer_user_id: "U_A" });
    mockGetChannelConnectionMetadata.mockResolvedValue(userAMeta);

    await POST();

    // Should have called with User A's token only
    expect(mockSendCustomerSlackDm).toHaveBeenCalledWith(
      "xoxb-user-a-token",
      "U_A",
      expect.anything(),
    );
    // Should NOT have used any other token
    expect(mockSendCustomerSlackDm).not.toHaveBeenCalledWith(
      expect.stringContaining("user-b"),
      expect.anything(),
      expect.anything(),
    );
  });
});
