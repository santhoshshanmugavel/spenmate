import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";
import { proxy } from "./proxy";

const mocks = vi.hoisted(() => ({ updateSession: vi.fn() }));

vi.mock("@/lib/supabase/middleware", () => ({ updateSession: mocks.updateSession }));

function request(url: string, headers: Record<string, string> = {}) {
  return new NextRequest(url, { headers });
}

beforeEach(() => {
  mocks.updateSession.mockReset();
  mocks.updateSession.mockResolvedValue(NextResponse.next());
});

describe("proxy host routing", () => {
  it("redirects an apex app route to the app host even with a spoofed forwarded host", async () => {
    const response = await proxy(
      request("https://spenmate.com/home", { "x-forwarded-host": "evil.example.com" }),
    );
    expect(response.status).toBe(308);
    expect(response.headers.get("location")).toBe("https://app.spenmate.com/home");
    expect(response.headers.get("content-security-policy")).toContain("default-src 'self'");
    expect(mocks.updateSession).not.toHaveBeenCalled();
  });

  it("redirects www to the apex preserving path and query", async () => {
    const response = await proxy(request("https://www.spenmate.com/privacy-policy?x=1"));
    expect(response.status).toBe(308);
    expect(response.headers.get("location")).toBe("https://spenmate.com/privacy-policy?x=1");
  });

  it("serves apex marketing through the session pipeline", async () => {
    const response = await proxy(request("https://spenmate.com/"));
    expect(response.status).toBe(200);
    expect(response.headers.get("x-robots-tag")).toBeNull();
    expect(mocks.updateSession).toHaveBeenCalledTimes(1);
  });

  it("blocks an unknown host even when x-forwarded-host claims the app host", async () => {
    const response = await proxy(
      request("https://evil.example.com/", { "x-forwarded-host": "app.spenmate.com" }),
    );
    expect(response.status).toBe(404);
    expect(response.headers.get("content-security-policy")).toContain("default-src 'self'");
    expect(mocks.updateSession).not.toHaveBeenCalled();
  });

  it("keeps legacy-host behavior unchanged", async () => {
    const response = await proxy(request("https://spencare.vercel.app/home"));
    expect(response.headers.get("x-robots-tag")).toBeNull();
    expect(mocks.updateSession).toHaveBeenCalledTimes(1);
  });

  it("marks app-host responses noindex", async () => {
    const response = await proxy(request("https://app.spenmate.com/home"));
    expect(response.headers.get("x-robots-tag")).toBe("noindex, nofollow");
  });
});
