import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Regression: production `/` returned 500 with
 * "Failed to load external module pdf-parse: ReferenceError: DOMMatrix is not defined".
 * instrumentation.ts statically imported @/lib/app-url (domain-application
 * barrel -> domain-infra -> pdf-parse -> pdfjs-dist), so the module graph was
 * evaluated BEFORE register() installed the DOMMatrix stub.
 */
const g = globalThis as Record<string, unknown>;

describe("instrumentation register()", () => {
  const originalDomMatrix = g.DOMMatrix;
  const originalRuntime = process.env.NEXT_RUNTIME;
  const originalToken = process.env.TELEGRAM_BOT_TOKEN;

  beforeEach(() => {
    vi.resetModules();
    delete g.DOMMatrix;
    process.env.NEXT_RUNTIME = "nodejs";
    delete process.env.TELEGRAM_BOT_TOKEN;
  });

  afterEach(() => {
    if (originalDomMatrix === undefined) delete g.DOMMatrix;
    else g.DOMMatrix = originalDomMatrix;
    if (originalRuntime === undefined) delete process.env.NEXT_RUNTIME;
    else process.env.NEXT_RUNTIME = originalRuntime;
    if (originalToken === undefined) delete process.env.TELEGRAM_BOT_TOKEN;
    else process.env.TELEGRAM_BOT_TOKEN = originalToken;
    vi.doUnmock("@/lib/app-url");
    vi.unstubAllGlobals();
  });

  it("evaluates nothing that needs DOMMatrix when the module is imported", async () => {
    // Simulates pdfjs-dist: throws on evaluation if DOMMatrix is missing.
    vi.doMock("@/lib/app-url", () => {
      if (typeof g.DOMMatrix === "undefined") {
        throw new ReferenceError("DOMMatrix is not defined");
      }
      return { appBaseUrl: () => "https://app.example.test" };
    });

    // A static top-level import of @/lib/app-url would throw here.
    const instrumentation = await import("./instrumentation");
    expect(typeof g.DOMMatrix).toBe("undefined");

    await instrumentation.register();
    expect(typeof g.DOMMatrix).toBe("function");
  });

  it("loads the real domain graph (pdf-parse) only after the stub is installed", async () => {
    const instrumentation = await import("./instrumentation");
    await instrumentation.register();
    expect(typeof g.DOMMatrix).toBe("function");
    // Same chain as production: app-url -> domain-application -> domain-infra -> pdf-parse.
    const appUrl = await import("@/lib/app-url");
    expect(typeof appUrl.appBaseUrl).toBe("function");
  }, 30_000);

  it("registers the Telegram webhook against the configured app URL", async () => {
    vi.doMock("@/lib/app-url", () => ({ appBaseUrl: () => "https://app.example.test" }));
    process.env.TELEGRAM_BOT_TOKEN = "test-token";
    const calls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: { body?: string }) => {
        calls.push(`${url}|${init?.body ?? ""}`);
        return { json: async () => ({ ok: true, result: { url: "" } }) };
      }),
    );

    const instrumentation = await import("./instrumentation");
    await instrumentation.register();
    await vi.waitFor(() => {
      expect(calls.some((c) => c.includes("setMyCommands"))).toBe(true);
    });
    expect(
      calls.some((c) => c.includes("setWebhook") && c.includes("https://app.example.test/api/telegram/webhook")),
    ).toBe(true);
  });
});
