import { describe, expect, it } from "vitest";
import nextConfig from "./next.config.js";
import { STRICT_TRANSPORT_SECURITY } from "./lib/hsts";

/**
 * Regression coverage for the Phase 26 fix: Next.js Server Actions default
 * to a 1MB body limit, which silently blocks any real avatar or goal-image
 * upload between 1MB-5MB (both features validate up to 5MB) with a
 * generic 500, never reaching the friendly application-level error
 * message. This guards against that override being accidentally removed
 * or shrunk back below the 5MB validation ceiling.
 */
describe("next.config.ts — Server Actions body size limit", () => {
  it("overrides the default 1MB limit to something above the 5MB upload validation ceiling", () => {
    const limit = nextConfig.experimental?.serverActions?.bodySizeLimit;
    expect(limit).toBeDefined();
    // Accept either a numeric byte count or a "Nmb"/"Nkb" string, per
    // Next.js's own `bytes`-library-backed config format.
    const bytes =
      typeof limit === "number"
        ? limit
        : Number(String(limit).toLowerCase().replace("mb", "")) * 1024 * 1024;
    expect(bytes).toBeGreaterThan(5 * 1024 * 1024);
  });
});

describe("next.config.ts — retired legal URL redirect ownership", () => {
  it("does not own the /privacy-policy redirect (the proxy does, after host gating and with security headers)", async () => {
    const redirects = (await nextConfig.redirects?.()) ?? [];
    expect(redirects.map((redirect) => redirect.source)).not.toContain("/privacy-policy");
    expect(redirects.map((redirect) => redirect.source)).not.toContain("/privacy");
    expect(redirects.map((redirect) => redirect.source)).not.toContain("/terms");
  });
});

describe("next.config.ts — HSTS policy (asset routes the proxy matcher excludes)", () => {
  it("serves exactly the shared conservative policy on every path", async () => {
    const rules = (await nextConfig.headers?.()) ?? [];
    const catchAll = rules.find((rule) => rule.source === "/(.*)");
    const hsts = catchAll?.headers.find((header) => header.key === "Strict-Transport-Security");
    expect(hsts?.value).toBe(STRICT_TRANSPORT_SECURITY);
    expect(hsts?.value).toBe("max-age=86400");
  });

  it("never enables includeSubDomains or preload", async () => {
    const rules = (await nextConfig.headers?.()) ?? [];
    for (const rule of rules) {
      for (const header of rule.headers) {
        if (header.key.toLowerCase() === "strict-transport-security") {
          expect(header.value).not.toMatch(/includeSubDomains/i);
          expect(header.value).not.toMatch(/preload/i);
        }
      }
    }
  });
});
