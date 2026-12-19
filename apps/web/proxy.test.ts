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
    const response = await proxy(request("https://www.spenmate.com/privacy?x=1"));
    expect(response.status).toBe(308);
    expect(response.headers.get("location")).toBe("https://spenmate.com/privacy?x=1");
  });

  it.each(["/privacy", "/terms"])(
    "serves apex %s through the session pipeline, indexable, without leaving the apex",
    async (path) => {
      const response = await proxy(request(`https://spenmate.com${path}`));
      expect(response.status).toBe(200);
      expect(response.headers.get("location")).toBeNull();
      expect(response.headers.get("x-robots-tag")).toBeNull();
      expect(mocks.updateSession).toHaveBeenCalledTimes(1);
    },
  );

  it.each(["/privacy", "/terms"])("keeps %s on the app host noindex and not redirected", async (path) => {
    const response = await proxy(request(`https://app.spenmate.com${path}`));
    expect(response.status).toBe(200);
    expect(response.headers.get("location")).toBeNull();
    expect(response.headers.get("x-robots-tag")).toBe("noindex, nofollow");
  });

  it.each(["/privacy", "/terms"])("keeps %s on the legacy host unchanged", async (path) => {
    const response = await proxy(request(`https://spencare.vercel.app${path}`));
    expect(response.status).toBe(200);
    expect(response.headers.get("x-robots-tag")).toBeNull();
  });

  describe("retired /privacy-policy redirect (proxy-owned)", () => {
    it.each([
      ["apex", "https://spenmate.com/privacy-policy", "https://spenmate.com/privacy"],
      ["app host", "https://app.spenmate.com/privacy-policy", "https://app.spenmate.com/privacy"],
      ["legacy host", "https://spencare.vercel.app/privacy-policy", "https://spencare.vercel.app/privacy"],
      ["localhost", "http://localhost:3000/privacy-policy", "http://localhost:3000/privacy"],
    ])("308s %s to an absolute /privacy on the same host with security headers and no session lookup", async (_label, url, expected) => {
      const response = await proxy(request(url));
      expect(response.status).toBe(308);
      expect(response.headers.get("location")).toBe(expected);
      expect(response.headers.get("strict-transport-security")).toBe("max-age=86400");
      expect(response.headers.get("content-security-policy")).toContain("default-src 'self'");
      expect(mocks.updateSession).not.toHaveBeenCalled();
    });

    it.each([
      "https://spenmate.com/privacy-policy",
      "https://app.spenmate.com/privacy-policy?x=1",
      "https://spencare.vercel.app/privacy-policy",
      "https://www.spenmate.com/privacy-policy",
      "http://localhost:3000/privacy-policy",
      "https://spenmate.com/home",
    ])("emits an absolute, parseable Location (Next's proxy adapter throws 'Invalid URL' on relative values): %s", async (url) => {
      const response = await proxy(request(url));
      const location = response.headers.get("location");
      expect(location).not.toBeNull();
      expect(() => new URL(location!)).not.toThrow();
    });

    it("uses the constant canonical origin for production hosts even when the request URL origin differs", async () => {
      // The Host header (classified) decides the origin; the URL's own origin must not leak into Location.
      const apex = await proxy(request("http://internal.invalid:8080/privacy-policy", { host: "spenmate.com" }));
      expect(apex.headers.get("location")).toBe("https://spenmate.com/privacy");
      const app = await proxy(request("http://internal.invalid/privacy-policy?x=1", { host: "app.spenmate.com" }));
      expect(app.headers.get("location")).toBe("https://app.spenmate.com/privacy?x=1");
      const legacy = await proxy(request("http://internal.invalid/privacy-policy", { host: "spencare.vercel.app" }));
      expect(legacy.headers.get("location")).toBe("https://spencare.vercel.app/privacy");
    });

    it("preserves the query string", async () => {
      const response = await proxy(request("https://spenmate.com/privacy-policy?utm_source=google&x=1"));
      expect(response.headers.get("location")).toBe("https://spenmate.com/privacy?utm_source=google&x=1");
    });

    it("keeps app-host redirects noindex and indexable hosts without X-Robots-Tag", async () => {
      const app = await proxy(request("https://app.spenmate.com/privacy-policy"));
      expect(app.headers.get("x-robots-tag")).toBe("noindex, nofollow");
      const apex = await proxy(request("https://spenmate.com/privacy-policy"));
      expect(apex.headers.get("x-robots-tag")).toBeNull();
    });

    it("never builds the destination from forwarded or spoofed headers", async () => {
      const response = await proxy(
        request("https://spenmate.com/privacy-policy", { "x-forwarded-host": "evil.example.com" }),
      );
      expect(response.headers.get("location")).toBe("https://spenmate.com/privacy");
      const spoofedHost = await proxy(
        request("https://spenmate.com/privacy-policy", { host: "spenmate.com", "x-forwarded-proto": "http" }),
      );
      expect(spoofedHost.headers.get("location")).toBe("https://spenmate.com/privacy");
    });

    it("still blocks an unknown host before redirecting (host gate first)", async () => {
      const response = await proxy(request("https://evil.example.com/privacy-policy"));
      expect(response.status).toBe(404);
      expect(response.headers.get("location")).toBeNull();
      expect(response.headers.get("strict-transport-security")).toBe("max-age=86400");
    });

    it("sends www to the apex first, then the apex redirect applies (two hops, no loop)", async () => {
      const first = await proxy(request("https://www.spenmate.com/privacy-policy"));
      expect(first.status).toBe(308);
      expect(first.headers.get("location")).toBe("https://spenmate.com/privacy-policy");
      const second = await proxy(request("https://spenmate.com/privacy-policy"));
      expect(second.headers.get("location")).toBe("https://spenmate.com/privacy");
    });

    it("does not redirect the canonical path or look-alikes", async () => {
      for (const path of ["/privacy", "/privacy-policy/extra", "/Privacy-Policy"]) {
        const response = await proxy(request(`https://spencare.vercel.app${path}`));
        expect(response.headers.get("location")).toBeNull();
      }
    });
  });

  it("blocks /privacy on an unknown host", async () => {
    const response = await proxy(request("https://evil.example.com/privacy"));
    expect(response.status).toBe(404);
    expect(mocks.updateSession).not.toHaveBeenCalled();
  });

  it.each(["/login", "/signup", "/home", "/api/mcp", "/auth/callback", "/oauth/authorize"])(
    "still moves apex %s to the app host",
    async (path) => {
      const response = await proxy(request(`https://spenmate.com${path}`));
      expect(response.status).toBe(308);
      expect(response.headers.get("location")).toBe(`https://app.spenmate.com${path}`);
    },
  );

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

  it.each([
    ["apex page", "https://spenmate.com/privacy"],
    ["apex redirect", "https://spenmate.com/home"],
    ["www redirect", "https://www.spenmate.com/"],
    ["app host", "https://app.spenmate.com/login"],
    ["legacy host", "https://spencare.vercel.app/login"],
    ["unknown host 404", "https://evil.example.com/"],
  ])("serves the conservative HSTS policy on every proxy outcome: %s", async (_label, url) => {
    const response = await proxy(request(url));
    expect(response.headers.get("strict-transport-security")).toBe("max-age=86400");
  });

  it("marks app-host responses noindex", async () => {
    const response = await proxy(request("https://app.spenmate.com/home"));
    expect(response.headers.get("x-robots-tag")).toBe("noindex, nofollow");
  });
});
