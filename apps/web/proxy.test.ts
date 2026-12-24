import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";
import { proxy } from "./proxy";

const mocks = vi.hoisted(() => ({ updateSession: vi.fn() }));

vi.mock("@/lib/supabase/middleware", () => ({ updateSession: mocks.updateSession }));

function request(url: string, headers: Record<string, string> = {}) {
  return new NextRequest(url, { headers });
}

function requestWith(url: string, init: { method?: string; headers?: Record<string, string> }) {
  return new NextRequest(url, init);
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
    ["app host root (entry redirect)", "https://app.spenmate.com/"],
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

describe("proxy app host root is the application entry (not the marketing page)", () => {
  const SESSION_COOKIE = "sb-wjaxxoselhlbjrtuhqlq-auth-token";

  it("sends a visitor without a session cookie to a clean /login with a temporary, uncacheable redirect", async () => {
    const response = await proxy(request("https://app.spenmate.com/"));
    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe("https://app.spenmate.com/login");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("x-robots-tag")).toBe("noindex, nofollow");
    expect(response.headers.get("strict-transport-security")).toBe("max-age=86400");
    expect(response.headers.get("content-security-policy")).toContain("default-src 'self'");
    expect(mocks.updateSession).not.toHaveBeenCalled();
  });

  it.each([
    ["a session cookie", `${SESSION_COOKIE}=base64-value`],
    ["a chunked session cookie", `${SESSION_COOKIE}.0=chunk0; ${SESSION_COOKIE}.1=chunk1`],
    ["a session cookie among others", `theme=dark; ${SESSION_COOKIE}=v; other=1`],
  ])("sends a visitor with %s straight to /home (one hop)", async (_label, cookie) => {
    const response = await proxy(request("https://app.spenmate.com/", { cookie }));
    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe("https://app.spenmate.com/home");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(mocks.updateSession).not.toHaveBeenCalled();
  });

  it.each([
    ["only a PKCE verifier cookie", `${SESSION_COOKIE}-code-verifier=abc`],
    ["only the MFA-pending cookie", "spencare_mfa_pending=1"],
    ["only unrelated cookies", "theme=dark; _ga=1"],
  ])("does not treat %s as a session", async (_label, cookie) => {
    const response = await proxy(request("https://app.spenmate.com/", { cookie }));
    expect(response.headers.get("location")).toBe("https://app.spenmate.com/login");
  });

  it("drops marketing/unrelated query parameters", async () => {
    const response = await proxy(request("https://app.spenmate.com/?utm_source=google&redirect=https://evil.example"));
    expect(response.headers.get("location")).toBe("https://app.spenmate.com/login");
  });

  it.each([
    ["?code=abc123", "?code=abc123"],
    ["?code=abc123&next=/reset-password", "?code=abc123"],
    ["?code=abc123&redirect=https://evil.example&utm=1", "?code=abc123"],
    [
      "?error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid",
      "?error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid",
    ],
  ])("hands the auth-provider fallback %s to the callback on the constant app origin, forwarding only the allowed params", async (search, forwarded) => {
    const response = await proxy(request(`https://app.spenmate.com/${search}`, { cookie: `${SESSION_COOKIE}=v` }));
    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe(`https://app.spenmate.com/auth/callback${forwarded}`);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("x-robots-tag")).toBe("noindex, nofollow");
  });

  it("builds the destination from the constant origin even if the request URL origin differs", async () => {
    const response = await proxy(request("http://internal.invalid:8080/", { host: "app.spenmate.com" }));
    expect(response.headers.get("location")).toBe("https://app.spenmate.com/login");
    const hinted = await proxy(
      request("http://internal.invalid/", { host: "app.spenmate.com", cookie: `${SESSION_COOKIE}=v` }),
    );
    expect(hinted.headers.get("location")).toBe("https://app.spenmate.com/home");
  });

  it("ignores X-Forwarded-Host in both directions", async () => {
    const spoofedOnApp = await proxy(request("https://app.spenmate.com/", { "x-forwarded-host": "evil.example.com" }));
    expect(spoofedOnApp.headers.get("location")).toBe("https://app.spenmate.com/login");
    const claimsAppOnUnknown = await proxy(
      request("https://evil.example.com/", { "x-forwarded-host": "app.spenmate.com" }),
    );
    expect(claimsAppOnUnknown.status).toBe(404);
    expect(claimsAppOnUnknown.headers.get("location")).toBeNull();
  });

  it("redirects HEAD like GET (307) and every other method with a 303 See Other, never serving the marketing page or replaying a body", async () => {
    const head = await proxy(requestWith("https://app.spenmate.com/", { method: "HEAD" }));
    expect(head.status).toBe(307);
    expect(head.headers.get("location")).toBe("https://app.spenmate.com/login");
    for (const method of ["POST", "PUT", "PATCH", "DELETE", "OPTIONS"]) {
      mocks.updateSession.mockClear();
      const response = await proxy(requestWith("https://app.spenmate.com/", { method }));
      expect(response.status).toBe(303);
      expect(response.headers.get("location")).toBe("https://app.spenmate.com/login");
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(response.headers.get("x-robots-tag")).toBe("noindex, nofollow");
      expect(response.headers.get("strict-transport-security")).toBe("max-age=86400");
      expect(mocks.updateSession).not.toHaveBeenCalled();
    }
    const withSession = await proxy(
      requestWith("https://app.spenmate.com/", { method: "POST", headers: { cookie: `${SESSION_COOKIE}=v` } }),
    );
    expect(withSession.status).toBe(303);
    expect(withSession.headers.get("location")).toBe("https://app.spenmate.com/home");
  });

  it("does not touch unsafe methods on other app-host paths", async () => {
    for (const path of ["/login", "/api/mcp", "/auth/callback"]) {
      mocks.updateSession.mockClear();
      const response = await proxy(requestWith(`https://app.spenmate.com${path}`, { method: "POST" }));
      expect(response.headers.get("location")).toBeNull();
      expect(mocks.updateSession).toHaveBeenCalledTimes(1);
    }
  });

  it("does not touch any other app-host path: they still reach the session pipeline", async () => {
    for (const path of ["/home", "/login", "/signup", "/auth/callback", "/privacy", "/terms", "/onboarding"]) {
      mocks.updateSession.mockClear();
      const response = await proxy(request(`https://app.spenmate.com${path}`, { cookie: `${SESSION_COOKIE}=v` }));
      expect(response.headers.get("location")).toBeNull();
      expect(response.headers.get("x-robots-tag")).toBe("noindex, nofollow");
      expect(mocks.updateSession).toHaveBeenCalledTimes(1);
    }
  });

  it.each([
    ["legacy host", "https://spencare.vercel.app/"],
    ["preview host", "https://spencare-git-feature-team.vercel.app/"],
    ["localhost", "http://localhost:3000/"],
    ["apex", "https://spenmate.com/"],
  ])("keeps the %s root on the combined app (marketing page, no redirect)", async (_label, url) => {
    const response = await proxy(request(url, { cookie: `${SESSION_COOKIE}=v` }));
    expect(response.status).toBe(200);
    expect(response.headers.get("location")).toBeNull();
    expect(response.headers.get("cache-control")).not.toBe("no-store");
    expect(mocks.updateSession).toHaveBeenCalledTimes(1);
  });

  it("keeps the legacy and apex roots indexable-by-header (no X-Robots-Tag)", async () => {
    for (const url of ["https://spencare.vercel.app/", "https://spenmate.com/"]) {
      const response = await proxy(request(url));
      expect(response.headers.get("x-robots-tag")).toBeNull();
    }
  });

  it("serves apex /opengraph-image and answers HEAD on the apex and www like GET", async () => {
    mocks.updateSession.mockClear();
    const og = await proxy(request("https://spenmate.com/opengraph-image"));
    expect(og.status).toBe(200);
    expect(og.headers.get("location")).toBeNull();
    const apexHead = await proxy(requestWith("https://spenmate.com/", { method: "HEAD" }));
    expect(apexHead.status).toBe(200);
    const wwwHead = await proxy(requestWith("https://www.spenmate.com/", { method: "HEAD" }));
    expect(wwwHead.status).toBe(308);
    expect(wwwHead.headers.get("location")).toBe("https://spenmate.com/");
  });

  it("still sends www to the apex permanently (no no-store, no app-host behavior)", async () => {
    const response = await proxy(request("https://www.spenmate.com/", { cookie: `${SESSION_COOKIE}=v` }));
    expect(response.status).toBe(308);
    expect(response.headers.get("location")).toBe("https://spenmate.com/");
    expect(response.headers.get("cache-control")).toBeNull();
  });

  it("still blocks unknown hosts at the root", async () => {
    const response = await proxy(request("https://evil.example.com/", { cookie: `${SESSION_COOKIE}=v` }));
    expect(response.status).toBe(404);
    expect(mocks.updateSession).not.toHaveBeenCalled();
  });

  it("does not add no-store to the permanent apex/www redirects", async () => {
    const apexToApp = await proxy(request("https://spenmate.com/home"));
    expect(apexToApp.status).toBe(308);
    expect(apexToApp.headers.get("cache-control")).toBeNull();
  });
});
