import { describe, expect, it } from "vitest";
import {
  APEX_HOST,
  APP_HOST,
  LEGACY_HOST,
  WWW_HOST,
  classifyHost,
  isApexPublicPath,
  resolveHostRoute,
  retiredLegalRedirect,
  canonicalOrigin,
} from "./hosts";

describe("classifyHost", () => {
  it.each([
    ["spenmate.com", "apex"],
    ["spenmate.com:443", "apex"],
    ["SPENMATE.COM", "apex"],
    ["spenmate.com.", "apex"],
    ["www.spenmate.com", "www"],
    ["app.spenmate.com", "app"],
    ["spencare.vercel.app", "legacy"],
    ["spencare-git-main-team.vercel.app", "preview"],
    ["localhost:3000", "localhost"],
    ["192.168.1.20:3000", "localhost"],
    ["127.0.0.2", "localhost"],
    ["[::1]:3000", "localhost"],
    ["evil.example.com", "unknown"],
    ["evilspenmate.com", "unknown"],
    ["spenmate.com.evil.com", "unknown"],
    ["app.spenmate.com.evil.com", "unknown"],
    ["10.evil.com", "unknown"],
    ["spenmate.com:443.", "apex"],
    ["", "unknown"],
    [null, "unknown"],
  ])("classifies %s as %s", (host, expected) => {
    expect(classifyHost(host)).toBe(expected);
  });

  it("uses only the first host in a comma list", () => {
    expect(classifyHost("app.spenmate.com, proxy.internal")).toBe("app");
  });
});

describe("isApexPublicPath", () => {
  it.each(["/", "/privacy", "/privacy/", "/privacy-policy", "/privacy-policy/", "/terms", "/terms/", "/robots.txt", "/sitemap.xml", "/manifest.webmanifest"])(
    "allows %s",
    (path) => expect(isApexPublicPath(path)).toBe(true),
  );

  it.each(["/login", "/signup", "/home", "/settings/profile", "/api/mcp", "/oauth/authorize", "/.well-known/oauth-authorization-server", "/auth/callback"])(
    "does not allow %s on the apex",
    (path) => expect(isApexPublicPath(path)).toBe(false),
  );
});

describe("resolveHostRoute", () => {
  it("serves marketing and legal on the apex", () => {
    expect(resolveHostRoute(APEX_HOST, "/", "")).toEqual({ type: "allow" });
    expect(resolveHostRoute(APEX_HOST, "/privacy", "")).toEqual({ type: "allow" });
    expect(resolveHostRoute(APEX_HOST, "/privacy", "?utm_source=google")).toEqual({ type: "allow" });
    expect(resolveHostRoute(APEX_HOST, "/privacy-policy", "")).toEqual({ type: "allow" });
    expect(resolveHostRoute(APEX_HOST, "/terms", "")).toEqual({ type: "allow" });
  });

  it("does not treat look-alike legal paths as public on the apex", () => {
    for (const path of ["/Privacy", "/privacy/anything", "/privacy.html", "/terms/x", "/settings/privacy"]) {
      expect(resolveHostRoute(APEX_HOST, path, "")).toEqual({
        type: "redirect",
        destination: `https://${APP_HOST}${path}`,
        status: 308,
      });
    }
  });

  it("serves legal pages unchanged on app, legacy, preview and localhost hosts", () => {
    for (const host of [APP_HOST, LEGACY_HOST, "spencare-git-x-team.vercel.app", "localhost:3000"]) {
      for (const path of ["/privacy", "/privacy-policy", "/terms"]) {
        expect(resolveHostRoute(host, path, "")).toEqual({ type: "allow" });
      }
    }
  });

  it("blocks legal paths on unknown hosts", () => {
    for (const path of ["/privacy", "/privacy-policy", "/terms"]) {
      expect(resolveHostRoute("evil.example.com", path, "")).toEqual({ type: "block" });
    }
  });

  it("moves apex app and machine routes to the app host, preserving path and query", () => {
    expect(resolveHostRoute(APEX_HOST, "/login", "")).toEqual({
      type: "redirect",
      destination: `https://${APP_HOST}/login`,
      status: 308,
    });
    expect(resolveHostRoute(APEX_HOST, "/signup", "?plan=pro")).toEqual({
      type: "redirect",
      destination: `https://${APP_HOST}/signup?plan=pro`,
      status: 308,
    });
    expect(resolveHostRoute(APEX_HOST, "/api/mcp", "")).toMatchObject({
      type: "redirect",
      destination: `https://${APP_HOST}/api/mcp`,
    });
    expect(resolveHostRoute(APEX_HOST, "/.well-known/oauth-authorization-server", "")).toMatchObject({
      type: "redirect",
      destination: `https://${APP_HOST}/.well-known/oauth-authorization-server`,
    });
    for (const machinePath of [
      "/api/cron/notifications",
      "/api/cron/daily-summary",
      "/api/telegram/webhook",
      "/api/slack/events",
      "/api/webhooks/resend",
      "/oauth/token",
      "/oauth/authorize",
      "/auth/callback",
      "/auth/gmail/callback",
      "/settings/mcp/approve",
    ]) {
      expect(resolveHostRoute(APEX_HOST, machinePath, ""), machinePath).toMatchObject({
        type: "redirect",
        destination: `https://${APP_HOST}${machinePath}`,
      });
    }
  });

  it("redirects www to the apex preserving path and query", () => {
    expect(resolveHostRoute(WWW_HOST, "/privacy", "?lang=en")).toEqual({
      type: "redirect",
      destination: `https://${APEX_HOST}/privacy?lang=en`,
      status: 308,
    });
    expect(resolveHostRoute(WWW_HOST, "/terms", "")).toEqual({
      type: "redirect",
      destination: `https://${APEX_HOST}/terms`,
      status: 308,
    });
  });

  it("routes a www machine path through apex to the app host in two hops", () => {
    const first = resolveHostRoute(WWW_HOST, "/api/mcp", "");
    expect(first).toMatchObject({ destination: `https://${APEX_HOST}/api/mcp` });
    const second = resolveHostRoute(APEX_HOST, "/api/mcp", "");
    expect(second).toMatchObject({ destination: `https://${APP_HOST}/api/mcp` });
  });

  it("never redirects www to itself (no loop)", () => {
    const route = resolveHostRoute(WWW_HOST, "/", "");
    expect(route.type).toBe("redirect");
    if (route.type === "redirect") expect(new URL(route.destination).host).toBe(APEX_HOST);
    expect(resolveHostRoute(APEX_HOST, "/", "").type).toBe("allow");
  });

  it("allows the app, legacy, localhost and preview hosts unchanged", () => {
    for (const host of [APP_HOST, LEGACY_HOST, "localhost:3000", "preview-abc.vercel.app"]) {
      expect(resolveHostRoute(host, "/home", "")).toEqual({ type: "allow" });
    }
  });

  it("blocks unknown production hosts", () => {
    expect(resolveHostRoute("evil.example.com", "/", "")).toEqual({ type: "block" });
  });

  it.each(["//evil.example.com", "/\\evil.example.com", "/%2F%2Fevil.example.com", "/..//evil.example.com"])(
    "cannot be turned into an open redirect by path %s",
    (path) => {
      const route = resolveHostRoute(APEX_HOST, path, "");
      expect(route.type).toBe("redirect");
      if (route.type === "redirect") {
        expect(new URL(route.destination).host).toBe(APP_HOST);
        expect(route.destination.startsWith(`https://${APP_HOST}`)).toBe(true);
      }
    },
  );

  it("ignores spoofed forwarded-host style input because it only reads the supplied host", () => {
    // The proxy passes the real Host header; a comma-joined value is reduced
    // to its first entry and an unknown first entry is blocked.
    expect(resolveHostRoute("evil.example.com, app.spenmate.com", "/home", "")).toEqual({
      type: "block",
    });
  });
});

describe("retiredLegalRedirect", () => {
  it("maps only the retired privacy URL to the canonical /privacy", () => {
    expect(retiredLegalRedirect("/privacy-policy")).toBe("/privacy");
  });

  it.each(["/privacy", "/terms", "/", "/Privacy-Policy", "/privacy-policy/x", "/privacy-policy.html", "//privacy-policy", "/settings/privacy-policy"])(
    "does not redirect %s",
    (path) => expect(retiredLegalRedirect(path)).toBeNull(),
  );

  it("never maps a canonical path onto itself (no loop)", () => {
    for (const path of ["/privacy-policy"]) {
      expect(retiredLegalRedirect(path)).not.toBe(path);
      expect(retiredLegalRedirect(retiredLegalRedirect(path)!)).toBeNull();
    }
  });
});

describe("canonicalOrigin", () => {
  it("returns constant https origins for production host kinds", () => {
    expect(canonicalOrigin("apex")).toBe("https://spenmate.com");
    expect(canonicalOrigin("app")).toBe("https://app.spenmate.com");
    expect(canonicalOrigin("legacy")).toBe("https://spencare.vercel.app");
  });

  it("returns null where the origin legitimately varies or must not be used", () => {
    for (const kind of ["www", "localhost", "preview", "unknown"] as const) {
      expect(canonicalOrigin(kind)).toBeNull();
    }
  });
});
