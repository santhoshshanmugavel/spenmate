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
  it.each(["/", "/privacy", "/privacy/", "/privacy-policy", "/privacy-policy/", "/terms", "/terms/", "/robots.txt", "/sitemap.xml", "/manifest.webmanifest", "/opengraph-image"])(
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

describe("app host root (application entry, not the marketing page)", () => {
  const redirectTo = (destination: string) => ({ type: "redirect", destination, status: 307 });

  it("sends a visitor without a session hint to the clean sign-in URL", () => {
    expect(resolveHostRoute(APP_HOST, "/", "")).toEqual(redirectTo("https://app.spenmate.com/login"));
    expect(resolveHostRoute(APP_HOST, "/", "", { hasSessionHint: false })).toEqual(
      redirectTo("https://app.spenmate.com/login"),
    );
  });

  it("sends a visitor with a session hint straight to the dashboard entry", () => {
    expect(resolveHostRoute(APP_HOST, "/", "", { hasSessionHint: true })).toEqual(
      redirectTo("https://app.spenmate.com/home"),
    );
  });

  it("uses a temporary 307 (never a cacheable 308) because the destination depends on request state", () => {
    for (const hasSessionHint of [true, false]) {
      expect(resolveHostRoute(APP_HOST, "/", "", { hasSessionHint })).toMatchObject({ status: 307 });
      expect(resolveHostRoute(APP_HOST, "/", "?code=abc", { hasSessionHint })).toMatchObject({ status: 307 });
    }
  });

  it("drops unrelated query strings (no marketing params, no open-redirect surface)", () => {
    expect(resolveHostRoute(APP_HOST, "/", "?utm_source=google&redirect=https://evil.example")).toEqual(
      redirectTo("https://app.spenmate.com/login"),
    );
    expect(resolveHostRoute(APP_HOST, "/", "?redirect=/settings", { hasSessionHint: true })).toEqual(
      redirectTo("https://app.spenmate.com/home"),
    );
  });

  it.each([
    ["?code=abc", "?code=abc"],
    ["?error=access_denied", "?error=access_denied"],
    ["?error=access_denied&error_code=otp_expired", "?error=access_denied&error_code=otp_expired"],
    ["?error_code=otp_expired", "?error_code=otp_expired"],
    ["?error_description=Link+expired", "?error_description=Link+expired"],
  ])("hands the auth-provider fallback %s to /auth/callback instead of dropping it", (search, forwarded) => {
    for (const hasSessionHint of [true, false]) {
      expect(resolveHostRoute(APP_HOST, "/", search, { hasSessionHint })).toEqual(
        redirectTo(`https://app.spenmate.com/auth/callback${forwarded}`),
      );
    }
  });

  it.each([
    ["?code=abc&next=/reset-password", "?code=abc"],
    ["?code=abc&redirect=/settings", "?code=abc"],
    ["?code=abc&redirect=https://evil.example&utm_source=x", "?code=abc"],
    ["?error=access_denied&error_description=Link+expired&utm=1&next=/x", "?error=access_denied&error_description=Link+expired"],
    ["?utm=1&code=abc", "?code=abc"],
    ["?code=a&code=b", "?code=a"],
  ])("forwards ONLY the four auth-fallback parameters: %s -> %s", (search, forwarded) => {
    expect(resolveHostRoute(APP_HOST, "/", search)).toEqual(
      redirectTo(`https://app.spenmate.com/auth/callback${forwarded}`),
    );
  });

  it("re-encodes forwarded values so nothing raw can reach the Location header", () => {
    const route = resolveHostRoute(APP_HOST, "/", "?code=a%0d%0aSet-Cookie:x=1&error_description=%3Cscript%3E");
    expect(route.type).toBe("redirect");
    if (route.type !== "redirect") return;
    expect(route.destination).not.toMatch(/[\r\n<>]/);
    expect(route.destination.startsWith("https://app.spenmate.com/auth/callback?")).toBe(true);
  });

  it.each(["?codex=1", "?my_code=1", "?errors=1", "?next=/reset-password"])(
    "does not mistake %s for an auth fallback",
    (search) => {
      expect(resolveHostRoute(APP_HOST, "/", search)).toEqual(redirectTo("https://app.spenmate.com/login"));
    },
  );

  it("redirects GET/HEAD with a 307 and every other method with a 303 (never the marketing page, never a replayed body)", () => {
    for (const method of ["GET", "get", "HEAD", undefined]) {
      expect(resolveHostRoute(APP_HOST, "/", "", { method })).toMatchObject({ type: "redirect", status: 307 });
    }
    for (const method of ["POST", "PUT", "PATCH", "DELETE", "OPTIONS"]) {
      expect(resolveHostRoute(APP_HOST, "/", "", { method })).toEqual({
        type: "redirect",
        destination: "https://app.spenmate.com/login",
        status: 303,
      });
      expect(resolveHostRoute(APP_HOST, "/", "", { method, hasSessionHint: true })).toMatchObject({
        destination: "https://app.spenmate.com/home",
        status: 303,
      });
    }
  });

  it("never lets an unsafe method reach the marketing page at the app root", () => {
    for (const method of ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS", "TRACE", "CUSTOM"]) {
      expect(resolveHostRoute(APP_HOST, "/", "", { method }).type).toBe("redirect");
    }
  });

  it("leaves unsafe methods on other app-host paths alone", () => {
    for (const path of ["/login", "/home", "/api/mcp", "/auth/callback"]) {
      expect(resolveHostRoute(APP_HOST, path, "", { method: "POST" })).toEqual({ type: "allow" });
    }
  });

  it.each([
    "/home",
    "/login",
    "/signup",
    "/forgot-password",
    "/reset-password",
    "/privacy",
    "/terms",
    "/auth/callback",
    "/verify-2fa",
    "/onboarding",
    "/settings/profile",
    "/api/mcp",
    "/api/cron/daily-summary",
    "/api/telegram/webhook",
    "/oauth/authorize",
    "/.well-known/oauth-authorization-server",
    "/robots.txt",
    "/sitemap.xml",
    "/manifest.webmanifest",
    "/opengraph-image",
  ])("leaves the app host path %s untouched", (path) => {
    expect(resolveHostRoute(APP_HOST, path, "")).toEqual({ type: "allow" });
    expect(resolveHostRoute(APP_HOST, path, "?code=abc", { hasSessionHint: true })).toEqual({ type: "allow" });
  });

  it("is not triggered by look-alike root paths", () => {
    for (const path of ["//evil.example.com", "/index", "/.", "/%2F", "/?"]) {
      expect(resolveHostRoute(APP_HOST, path, "")).toEqual({ type: "allow" });
    }
  });

  it("builds destinations from the constant app origin for every spelling of the app host", () => {
    for (const host of ["app.spenmate.com", "APP.SPENMATE.COM", "app.spenmate.com:443", "app.spenmate.com.", "app.spenmate.com, evil.example.com"]) {
      expect(resolveHostRoute(host, "/", "")).toEqual(redirectTo("https://app.spenmate.com/login"));
    }
  });

  it("can never loop: every destination is a non-root path that the app host serves", () => {
    for (const context of [{ hasSessionHint: true }, { hasSessionHint: false }]) {
      for (const search of ["", "?code=x", "?error=y"]) {
        const route = resolveHostRoute(APP_HOST, "/", search, context);
        expect(route.type).toBe("redirect");
        if (route.type !== "redirect") continue;
        const target = new URL(route.destination);
        expect(target.origin).toBe("https://app.spenmate.com");
        expect(target.pathname).not.toBe("/");
        expect(resolveHostRoute(APP_HOST, target.pathname, target.search, context)).toEqual({ type: "allow" });
      }
    }
  });

  it("does not change any other host's root, even when a session hint is present", () => {
    const context = { hasSessionHint: true };
    expect(resolveHostRoute(APEX_HOST, "/", "", context)).toEqual({ type: "allow" });
    expect(resolveHostRoute(LEGACY_HOST, "/", "", context)).toEqual({ type: "allow" });
    expect(resolveHostRoute("localhost:3000", "/", "", context)).toEqual({ type: "allow" });
    expect(resolveHostRoute("127.0.0.1:3000", "/", "?code=abc", context)).toEqual({ type: "allow" });
    expect(resolveHostRoute("spencare-git-feature-team.vercel.app", "/", "", context)).toEqual({ type: "allow" });
    expect(resolveHostRoute(WWW_HOST, "/", "", context)).toEqual({
      type: "redirect",
      destination: `https://${APEX_HOST}/`,
      status: 308,
    });
    expect(resolveHostRoute("evil.example.com", "/", "", context)).toEqual({ type: "block" });
    expect(resolveHostRoute(null, "/", "", context)).toEqual({ type: "block" });
  });
});
