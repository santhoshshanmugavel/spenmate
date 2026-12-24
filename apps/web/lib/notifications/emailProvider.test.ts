import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

/**
 * Email provider tests.
 * Uses dynamic import after vi.resetModules() so the _resend singleton
 * re-initialises against the mock on every test.
 */

// ── Mock Resend ───────────────────────────────────────────────────────────────
// vi.hoisted so mockSend is defined before the hoisted vi.mock factory runs.

const mockSend = vi.hoisted(() => vi.fn());

vi.mock("resend", () => ({
  // Must use `function` (not arrow) so it can be called with `new`
  Resend: vi.fn().mockImplementation(function () {
    return { emails: { send: mockSend } };
  }),
}));

// ── Tests ─────────────────────────────────────────────────────────────────────

describe("sendNotificationEmail", () => {
  beforeEach(() => {
    vi.stubEnv("RESEND_API_KEY", "re_test_123");
    vi.stubEnv("NOTIFICATION_FROM_EMAIL", "notifications@spencare.santhoshdesign.com");
    vi.stubEnv("NOTIFICATION_FROM_NAME", "Spenmate");
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://app.example.test");
    mockSend.mockReset();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it("sends an email with correct from, subject, html and text", async () => {
    mockSend.mockResolvedValueOnce({ data: { id: "msg-abc" }, error: null });

    const { sendNotificationEmail } = await import("./emailProvider");
    const result = await sendNotificationEmail({
      to: "user@example.com",
      title: "Budget alert",
      body: "You've used 80% of your Food budget.",
      actionUrl: "https://app.example.test/cash-flow/budgets",
    });

    expect(result.ok).toBe(true);
    expect(result.messageId).toBe("msg-abc");

    const callArg = mockSend.mock.calls[0][0] as {
      from: string;
      to: string;
      subject: string;
      html: string;
      text: string;
    };
    expect(callArg.from).toContain("Spenmate");
    expect(callArg.from).toContain("notifications@spencare.santhoshdesign.com");
    expect(callArg.to).toBe("user@example.com");
    expect(callArg.subject).toBe("Budget alert");
    expect(callArg.html).toContain("Budget alert");
    expect(callArg.html).toContain("https://app.example.test/cash-flow/budgets");
    expect(callArg.text).toContain("Budget alert");
    expect(callArg.text).toContain("You've used 80% of your Food budget.");
  });

  it("returns ok=false when Resend returns an error", async () => {
    mockSend.mockResolvedValueOnce({
      data: null,
      error: { message: "Invalid API key", name: "validation_error" },
    });

    const { sendNotificationEmail } = await import("./emailProvider");
    const result = await sendNotificationEmail({
      to: "user@example.com",
      title: "Test",
      body: "Test body",
    });

    expect(result.ok).toBe(false);
    expect(result.error).toContain("Invalid API key");
  });

  it("returns ok=false when RESEND_API_KEY is missing", async () => {
    vi.stubEnv("RESEND_API_KEY", "");
    const { sendNotificationEmail } = await import("./emailProvider");

    const result = await sendNotificationEmail({ to: "x@y.com", title: "T", body: "B" });
    expect(result.ok).toBe(false);
    expect(result.error).toContain("RESEND_API_KEY");
  });

  it("HTML does not include javascript: protocol in href", async () => {
    mockSend.mockResolvedValueOnce({ data: { id: "id-safe" }, error: null });

    const { sendNotificationEmail } = await import("./emailProvider");
    await sendNotificationEmail({
      to: "user@example.com",
      title: "Test",
      body: "Body",
      actionUrl: "https://app.example.test/home",
    });

    const html = (mockSend.mock.calls[0][0] as { html: string }).html;
    expect(html).not.toContain('href="javascript:');
    expect(html).toContain("https://app.example.test/home");
  });
});
