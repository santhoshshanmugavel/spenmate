import { describe, it, expect, vi, beforeEach } from "vitest";
import type { NextRequest } from "next/server";
import { POST } from "./route";

vi.mock("@spencare/domain-application", () => ({
  processTelegramUpdate: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@spencare/domain-infra", () => ({}));
vi.mock("@/lib/supabase/service", () => ({
  createServiceRoleSupabaseClient: vi.fn(() => ({})),
}));

function makeRequest(body: unknown, secretHeader?: string): Request {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (secretHeader !== undefined) headers["x-telegram-bot-api-secret-token"] = secretHeader;
  return new Request("http://localhost/api/telegram/webhook", {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
}

describe("Telegram webhook secret validation", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns 401 when secret header is absent and env var is set", async () => {
    const originalEnv = process.env.TELEGRAM_WEBHOOK_SECRET;
    process.env.TELEGRAM_WEBHOOK_SECRET = "real-secret";
    try {
      const request = makeRequest({ update_id: 1 });
      const res = await POST(request as unknown as NextRequest);
      expect(res.status).toBe(401);
    } finally {
      process.env.TELEGRAM_WEBHOOK_SECRET = originalEnv;
    }
  });

  it("returns 401 when secret header is wrong", async () => {
    const originalEnv = process.env.TELEGRAM_WEBHOOK_SECRET;
    process.env.TELEGRAM_WEBHOOK_SECRET = "real-secret";
    try {
      const request = makeRequest({ update_id: 1 }, "wrong-secret");
      const res = await POST(request as unknown as NextRequest);
      expect(res.status).toBe(401);
    } finally {
      process.env.TELEGRAM_WEBHOOK_SECRET = originalEnv;
    }
  });

  it("returns 401 when TELEGRAM_WEBHOOK_SECRET env var is unset (fail-closed)", async () => {
    const originalEnv = process.env.TELEGRAM_WEBHOOK_SECRET;
    delete process.env.TELEGRAM_WEBHOOK_SECRET;
    try {
      const request = makeRequest({ update_id: 1 }, "any-value");
      const res = await POST(request as unknown as NextRequest);
      expect(res.status).toBe(401);
    } finally {
      process.env.TELEGRAM_WEBHOOK_SECRET = originalEnv;
    }
  });

  it("returns 200 when secret header matches env var", async () => {
    const originalEnv = process.env.TELEGRAM_WEBHOOK_SECRET;
    process.env.TELEGRAM_WEBHOOK_SECRET = "real-secret";
    try {
      const request = makeRequest({ update_id: 1 }, "real-secret");
      const res = await POST(request as unknown as NextRequest);
      expect(res.status).toBe(200);
    } finally {
      process.env.TELEGRAM_WEBHOOK_SECRET = originalEnv;
    }
  });
});
