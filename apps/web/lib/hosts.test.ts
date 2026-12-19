import { describe, expect, it } from "vitest";
import {
  APEX_HOST,
  APP_HOST,
  LEGACY_HOST,
  WWW_HOST,
  classifyHost,
  isApexPublicPath,
  resolveHostRoute,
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
    ["evil.example.com", "unknown"],
    [null, "unknown"],
  ])("classifies %s as %s", (host, expected) => {
    expect(classifyHost(host)).toBe(expected);
  });

  it("uses only the first host in a comma list", () => {
    expect(classifyHost("app.spenmate.com, proxy.internal")).toBe("app");
  });
});

describe("isApexPublicPath", () => {
  it.each(["/", "/privacy-policy", "/terms", "/robots.txt", "/sitemap.xml", "/manifest.webmanifest", "/privacy-policy/"])(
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
    expect(resolveHostRoute(APEX_HOST, "/privacy-policy", "")).toEqual({ type: "allow" });
    expect(resolveHostRoute(APEX_HOST, "/terms", "")).toEqual({ type: "allow" });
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
  });

  it("redirects www to the apex preserving path and query", () => {
    expect(resolveHostRoute(WWW_HOST, "/privacy-policy", "?lang=en")).toEqual({
      type: "redirect",
      destination: `https://${APEX_HOST}/privacy-policy?lang=en`,
      status: 308,
    });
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

  it("cannot be turned into an open redirect by a protocol-relative path", () => {
    const route = resolveHostRoute(APEX_HOST, "//evil.example.com", "");
    expect(route.type).toBe("redirect");
    if (route.type === "redirect") {
      expect(new URL(route.destination).host).toBe(APP_HOST);
    }
  });

  it("ignores spoofed forwarded-host style input because it only reads the supplied host", () => {
    // The proxy passes the real Host header; a comma-joined value is reduced
    // to its first entry and an unknown first entry is blocked.
    expect(resolveHostRoute("evil.example.com, app.spenmate.com", "/home", "")).toEqual({
      type: "block",
    });
  });
});
