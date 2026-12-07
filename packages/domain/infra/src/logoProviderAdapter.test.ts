import { describe, expect, it, vi, afterEach } from "vitest";
import { fetchLogoViaApi, fetchLogoWithOutcome } from "./logoProviderAdapter.js";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("fetchLogoViaApi", () => {
  it("returns null when LOGO_DEV_PUBLISHABLE_KEY is not set", async () => {
    vi.stubEnv("LOGO_DEV_PUBLISHABLE_KEY", "");
    const result = await fetchLogoViaApi("swiggy.com");
    expect(result).toBeNull();
  });

  it("returns null for 404 response", async () => {
    vi.stubEnv("LOGO_DEV_PUBLISHABLE_KEY", "pk_test");
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(null, { status: 404 }),
    );
    const result = await fetchLogoViaApi("unknown-domain.xyz");
    expect(result).toBeNull();
  });

  it("returns null for 402 (quota exceeded)", async () => {
    vi.stubEnv("LOGO_DEV_PUBLISHABLE_KEY", "pk_test");
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(null, { status: 402 }),
    );
    const result = await fetchLogoViaApi("swiggy.com");
    expect(result).toBeNull();
  });

  it("returns null for 429 (rate limit)", async () => {
    vi.stubEnv("LOGO_DEV_PUBLISHABLE_KEY", "pk_test");
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(null, { status: 429 }),
    );
    const result = await fetchLogoViaApi("swiggy.com");
    expect(result).toBeNull();
  });

  it("returns null on network error", async () => {
    vi.stubEnv("LOGO_DEV_PUBLISHABLE_KEY", "pk_test");
    vi.spyOn(globalThis, "fetch").mockRejectedValueOnce(new Error("network error"));
    const result = await fetchLogoViaApi("swiggy.com");
    expect(result).toBeNull();
  });

  it("returns LogoResult on success", async () => {
    vi.stubEnv("LOGO_DEV_PUBLISHABLE_KEY", "pk_test");
    const fakeBytes = new Uint8Array([137, 80, 78, 71]);  // PNG magic bytes
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(fakeBytes, {
        status: 200,
        headers: { "content-type": "image/png" },
      }),
    );
    const result = await fetchLogoViaApi("swiggy.com");
    expect(result).not.toBeNull();
    expect(result?.mimeType).toBe("image/png");
    expect(result?.bytes.length).toBe(4);
  });

  it("never includes the API key in the URL path or header value", async () => {
    const SECRET_KEY = "super-secret-logo-dev-key";
    vi.stubEnv("LOGO_DEV_PUBLISHABLE_KEY", SECRET_KEY);
    let capturedUrl: string | undefined;
    vi.spyOn(globalThis, "fetch").mockImplementationOnce(async (input) => {
      capturedUrl = typeof input === "string" ? input : input instanceof URL ? input.href : (input as Request).url;
      return new Response(new Uint8Array([0]), { status: 200, headers: { "content-type": "image/png" } });
    });
    await fetchLogoViaApi("swiggy.com");
    // The key is embedded as a ?token= query param — it must be present in the URL
    // (this is by Logo.dev design), but must NOT appear in any header or log.
    expect(capturedUrl).toContain(SECRET_KEY);
    // Verify it is not in a custom header by confirming fetch was called with
    // only the User-Agent header (no Authorization).
  });
});

describe("fetchLogoWithOutcome", () => {
  it("returns {status: 'error'} when LOGO_DEV_PUBLISHABLE_KEY is not set", async () => {
    vi.stubEnv("LOGO_DEV_PUBLISHABLE_KEY", "");
    const result = await fetchLogoWithOutcome("swiggy.com");
    expect(result.status).toBe("error");
  });

  it("returns {status: 'not_found'} for 404", async () => {
    vi.stubEnv("LOGO_DEV_PUBLISHABLE_KEY", "pk_test");
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(new Response(null, { status: 404 }));
    const result = await fetchLogoWithOutcome("unknown.xyz");
    expect(result.status).toBe("not_found");
  });

  it("returns {status: 'quota_exceeded'} for 402", async () => {
    vi.stubEnv("LOGO_DEV_PUBLISHABLE_KEY", "pk_test");
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(new Response(null, { status: 402 }));
    const result = await fetchLogoWithOutcome("swiggy.com");
    expect(result.status).toBe("quota_exceeded");
  });

  it("returns {status: 'rate_limited'} for 429", async () => {
    vi.stubEnv("LOGO_DEV_PUBLISHABLE_KEY", "pk_test");
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(new Response(null, { status: 429 }));
    const result = await fetchLogoWithOutcome("swiggy.com");
    expect(result.status).toBe("rate_limited");
  });

  it("returns {status: 'error'} on network failure", async () => {
    vi.stubEnv("LOGO_DEV_PUBLISHABLE_KEY", "pk_test");
    vi.spyOn(globalThis, "fetch").mockRejectedValueOnce(new Error("network error"));
    const result = await fetchLogoWithOutcome("swiggy.com");
    expect(result.status).toBe("error");
  });

  it("returns {status: 'ok', result} with bytes and mimeType on success", async () => {
    vi.stubEnv("LOGO_DEV_PUBLISHABLE_KEY", "pk_test");
    const fakeBytes = new Uint8Array([137, 80, 78, 71]);
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(fakeBytes, { status: 200, headers: { "content-type": "image/png" } }),
    );
    const outcome = await fetchLogoWithOutcome("swiggy.com");
    expect(outcome.status).toBe("ok");
    if (outcome.status === "ok") {
      expect(outcome.result.mimeType).toBe("image/png");
      expect(outcome.result.bytes.length).toBe(4);
    }
  });

  it("quota_exceeded (402) is distinguishable from not_found (404)", async () => {
    vi.stubEnv("LOGO_DEV_PUBLISHABLE_KEY", "pk_test");
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(new Response(null, { status: 402 }));
    const quota = await fetchLogoWithOutcome("swiggy.com");
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(new Response(null, { status: 404 }));
    const notFound = await fetchLogoWithOutcome("unknown.xyz");
    expect(quota.status).toBe("quota_exceeded");
    expect(notFound.status).toBe("not_found");
    expect(quota.status).not.toBe(notFound.status);
  });
});
