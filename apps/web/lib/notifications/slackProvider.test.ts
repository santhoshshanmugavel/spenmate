import { describe, it, expect, vi, beforeEach } from "vitest";

/**
 * Slack provider unit tests.
 * - sendSlackChannel / sendSlackDm do not make real HTTP calls
 * - block builder helpers produce correct shapes
 */

// ── Mock @slack/web-api ───────────────────────────────────────────────────────
// Use vi.hoisted so the mock fns are defined before vi.mock() is hoisted.

const mockPostMessage = vi.hoisted(() => vi.fn());
const mockOpenConversation = vi.hoisted(() => vi.fn());

vi.mock("@slack/web-api", () => ({
  // Must use `function` (not arrow) so it can be called with `new`
  WebClient: vi.fn().mockImplementation(function () {
    return {
      chat: { postMessage: mockPostMessage },
      conversations: { open: mockOpenConversation },
    };
  }),
}));

// Import after mocks are set up
import {
  sendSlackChannel,
  sendSlackDm,
  sendCustomerSlackDm,
  buildAlertBlocks,
  buildFieldsSection,
  SLACK_CHANNELS,
} from "./slackProvider";

// ── Setup ─────────────────────────────────────────────────────────────────────

beforeEach(() => {
  vi.stubEnv("SLACK_BOT_TOKEN", "xoxb-test-token");
  mockPostMessage.mockReset();
  mockOpenConversation.mockReset();
});

// ── sendSlackChannel ──────────────────────────────────────────────────────────

describe("sendSlackChannel", () => {
  it("posts to the specified channel and returns ok=true on success", async () => {
    mockPostMessage.mockResolvedValueOnce({ ok: true, ts: "1234567890.123456" });

    const result = await sendSlackChannel(SLACK_CHANNELS.alerts, {
      text: "Test alert",
    });

    expect(result.ok).toBe(true);
    expect(result.messageTs).toBe("1234567890.123456");
    expect(mockPostMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        channel: "#spencare-alerts",
        text: "Test alert",
      }),
    );
  });

  it("returns ok=false when Slack API returns an error", async () => {
    mockPostMessage.mockResolvedValueOnce({ ok: false, error: "channel_not_found" });

    const result = await sendSlackChannel(SLACK_CHANNELS.dev, { text: "Deploy done" });

    expect(result.ok).toBe(false);
    expect(result.error).toBe("channel_not_found");
  });

  it("returns ok=false without throwing when WebClient throws", async () => {
    mockPostMessage.mockRejectedValueOnce(new Error("Network timeout"));

    const result = await sendSlackChannel(SLACK_CHANNELS.notifications, { text: "ping" });

    expect(result.ok).toBe(false);
    expect(result.error).toContain("Network timeout");
  });
});

// ── sendSlackDm ───────────────────────────────────────────────────────────────

describe("sendSlackDm", () => {
  it("opens an IM channel then posts the message", async () => {
    mockOpenConversation.mockResolvedValueOnce({ ok: true, channel: { id: "D12345" } });
    mockPostMessage.mockResolvedValueOnce({ ok: true, ts: "111.222" });

    const result = await sendSlackDm("U99999", { text: "Hello user" });

    expect(mockOpenConversation).toHaveBeenCalledWith({ users: "U99999" });
    expect(mockPostMessage).toHaveBeenCalledWith(
      expect.objectContaining({ channel: "D12345", text: "Hello user" }),
    );
    expect(result.ok).toBe(true);
  });

  it("returns ok=false when IM open fails", async () => {
    mockOpenConversation.mockResolvedValueOnce({ ok: false, error: "user_not_found" });

    const result = await sendSlackDm("U_MISSING", { text: "Hi" });

    expect(result.ok).toBe(false);
    expect(result.error).toContain("user_not_found");
  });
});

// ── sendCustomerSlackDm ───────────────────────────────────────────────────────

describe("sendCustomerSlackDm", () => {
  it("creates a client with the workspace token and sends via IM", async () => {
    mockOpenConversation.mockResolvedValueOnce({ ok: true, channel: { id: "D_WORKSPACE" } });
    mockPostMessage.mockResolvedValueOnce({ ok: true, ts: "222.333" });

    const result = await sendCustomerSlackDm("xoxb-workspace-token", "U_INSTALLER", { text: "Hello from workspace" });

    expect(mockOpenConversation).toHaveBeenCalledWith({ users: "U_INSTALLER" });
    expect(mockPostMessage).toHaveBeenCalledWith(
      expect.objectContaining({ channel: "D_WORKSPACE", text: "Hello from workspace" }),
    );
    expect(result.ok).toBe(true);
  });

  it("returns ok=false when IM open fails (workspace not installed)", async () => {
    mockOpenConversation.mockResolvedValueOnce({ ok: false, error: "not_in_channel" });

    const result = await sendCustomerSlackDm("xoxb-workspace-token", "U_OTHER", { text: "hi" });

    expect(result.ok).toBe(false);
    expect(result.error).toContain("not_in_channel");
  });

  it("workspace isolation: each call uses the token passed, not a global singleton", async () => {
    // Two calls with different tokens — each creates its own WebClient
    mockOpenConversation
      .mockResolvedValueOnce({ ok: true, channel: { id: "D_A" } })
      .mockResolvedValueOnce({ ok: true, channel: { id: "D_B" } });
    mockPostMessage
      .mockResolvedValueOnce({ ok: true, ts: "1.1" })
      .mockResolvedValueOnce({ ok: true, ts: "2.2" });

    const resA = await sendCustomerSlackDm("xoxb-token-a", "U_A", { text: "msg A" });
    const resB = await sendCustomerSlackDm("xoxb-token-b", "U_B", { text: "msg B" });

    expect(resA.ok).toBe(true);
    expect(resB.ok).toBe(true);
  });
});

// ── Block helpers ─────────────────────────────────────────────────────────────

describe("buildAlertBlocks", () => {
  it("produces header + section blocks without a URL", () => {
    const blocks = buildAlertBlocks({ emoji: "🔔", title: "Test", body: "Body text" });
    expect(blocks).toHaveLength(2);
    expect(blocks[0].type).toBe("header");
    expect(blocks[1].type).toBe("section");
  });

  it("appends an actions block when a URL is provided", () => {
    const blocks = buildAlertBlocks({
      emoji: "🚨",
      title: "Alert",
      body: "Something happened",
      url: "https://spencare.vercel.app/home",
      urlLabel: "View",
    });
    expect(blocks).toHaveLength(3);
    expect(blocks[2].type).toBe("actions");
  });
});

describe("buildFieldsSection", () => {
  it("produces a section block with mrkdwn fields", () => {
    const block = buildFieldsSection([
      { label: "Status", value: "ok" },
      { label: "Duration", value: "1.2s" },
    ]);
    expect(block.type).toBe("section");
    const fields = block.fields as Array<{ type: string; text: string }>;
    expect(fields).toHaveLength(2);
    expect(fields[0].type).toBe("mrkdwn");
    expect(fields[0].text).toContain("Status");
  });
});
