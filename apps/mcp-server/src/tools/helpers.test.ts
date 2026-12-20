import { describe, expect, it, vi } from "vitest";

vi.mock("@spencare/domain-application", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@spencare/domain-application")>();
  return { ...actual, getProfile: vi.fn(), containsSecret: vi.fn(actual.containsSecret) };
});

const app = await import("@spencare/domain-application");
const { isPrivacyModeEnabled, runScopedTool } = await import("./helpers.js");
const ctx = { userId: "u1" } as never;

describe("isPrivacyModeEnabled fails closed", () => {
  it("missing profile -> private", async () => {
    vi.mocked(app.getProfile).mockResolvedValue(null as never);
    expect(await isPrivacyModeEnabled(ctx)).toBe(true);
  });
  it("null privacy value -> private", async () => {
    vi.mocked(app.getProfile).mockResolvedValue({ privacy_mode_enabled: null } as never);
    expect(await isPrivacyModeEnabled(ctx)).toBe(true);
  });
  it("lookup failure -> private", async () => {
    vi.mocked(app.getProfile).mockRejectedValue(new Error("db down"));
    expect(await isPrivacyModeEnabled(ctx)).toBe(true);
  });
  it("malformed value -> private", async () => {
    vi.mocked(app.getProfile).mockResolvedValue({ privacy_mode_enabled: "yes" } as never);
    expect(await isPrivacyModeEnabled(ctx)).toBe(true);
  });
  it("explicit ON stays ON", async () => {
    vi.mocked(app.getProfile).mockResolvedValue({ privacy_mode_enabled: true } as never);
    expect(await isPrivacyModeEnabled(ctx)).toBe(true);
  });
  it("explicit OFF preserved for a valid profile", async () => {
    vi.mocked(app.getProfile).mockResolvedValue({ privacy_mode_enabled: false } as never);
    expect(await isPrivacyModeEnabled(ctx)).toBe(false);
  });
});


describe("runScopedTool scans every MCP envelope (D4)", () => {
  // Synthetic credential, assembled at runtime: this file contains no literal secret.
  const SECRET = ["sk", "-ant-", "A1b2C3d4E5".repeat(4)].join("");
  const readCtx = { userId: "u1", mcpScopes: ["read"] } as never;
  const text = (envelope: { content: { type: "text"; text: string }[] }) => envelope.content[0]!.text;

  it("withholds a success payload that contains a credential, and never echoes it", async () => {
    const result = await runScopedTool(readCtx, "getThing", "read", async () => ({ note: `key ${SECRET}`, count: 2 }));
    expect(result.isError).toBe(true);
    expect(text(result)).toContain("SECRET_BLOCKED");
    expect(text(result)).not.toContain(SECRET);
    expect(text(result)).not.toContain(SECRET.slice(10));
  });

  it("blocks a credential even when Privacy Mode is OFF (the mandatory scan is unconditional)", async () => {
    vi.mocked(app.getProfile).mockResolvedValue({ privacy_mode_enabled: false } as never);
    const result = await runScopedTool(readCtx, "getThing", "read", async () => ({ note: `key ${SECRET}`, count: 2 }));
    expect(result.isError).toBe(true);
    expect(text(result)).toContain("SECRET_BLOCKED");
    expect(text(result)).not.toContain(SECRET);
    vi.mocked(app.getProfile).mockResolvedValue(undefined as never);
  });

  it("withholds a deliberately-safe error whose message still contains a credential", async () => {
    // McpToolError messages are normally preserved verbatim -- the scan is the layer that catches one carrying a secret.
    const { McpToolError } = await import("../errors.js");
    const result = await runScopedTool(readCtx, "getThing", "read", async () => { throw new McpToolError("DOMAIN_ERROR", `provider rejected ${SECRET}`); });
    expect(result.isError).toBe(true);
    expect(text(result)).toContain("SECRET_BLOCKED");
    expect(text(result)).not.toContain(SECRET);
    expect(text(result)).not.toContain(SECRET.slice(10));
  });

  it("keeps the existing safe mapping for an unexpected error (no secret can reach it)", async () => {
    const result = await runScopedTool(readCtx, "getThing", "read", async () => { throw new Error(`provider rejected ${SECRET}`); });
    expect(result.isError).toBe(true);
    expect(text(result)).toContain("INTERNAL_ERROR");
    expect(text(result)).not.toContain(SECRET);
  });

  it("passes ordinary results and ordinary errors through unchanged when Privacy Mode is OFF", async () => {
    vi.mocked(app.getProfile).mockResolvedValue({ privacy_mode_enabled: false } as never);
    const ok = await runScopedTool(readCtx, "getThing", "read", async () => ({ balance: 100, count: 2 }));
    expect(ok.isError).toBeUndefined();
    expect(JSON.parse(text(ok))).toEqual({ balance: 100, count: 2 });
    const denied = await runScopedTool(readCtx, "getThing", "write", async () => ({ never: true }));
    expect(denied.isError).toBe(true);
    expect(text(denied)).toContain("code");
  });

  it("classifies every envelope under Privacy Mode: financial values are masked and unknown nested fields fail closed", async () => {
    vi.mocked(app.getProfile).mockResolvedValue({ privacy_mode_enabled: true } as never);
    const result = await runScopedTool(readCtx, "getThing", "read", async () => ({
      balance: 100,
      count: 2,
      meta: { unannotatedSentinel: "LEAK_CANARY" },
    }));
    const parsed = JSON.parse(text(result));
    expect(parsed.count).toBe(2);
    expect(parsed.balance).toBe("***");
    expect(text(result)).not.toContain("LEAK_CANARY");
    expect(parsed.meta.unannotatedSentinel).toBe("***");
  });
});

describe("runScopedTool envelope edge cases", () => {
  const readCtx = { userId: "u1", mcpScopes: ["read"] } as never;
  const SECRET = ["sk", "-ant-", "A1b2C3d4E5".repeat(4)].join("");

  it("serialises an undefined result as null", async () => {
    const result = await runScopedTool(readCtx, "getThing", "read", async () => undefined);
    expect(result.content[0]!.text).toBe("null");
  });

  it("blocked envelope carries none of the original payload", async () => {
    const result = await runScopedTool(readCtx, "getThing", "read", async () => ({ note: SECRET, keep: "x", count: 1 }));
    expect(JSON.parse(result.content[0]!.text)).toEqual({
      code: "SECRET_BLOCKED",
      message: "This result was withheld because it contained credential material. Remove it from the underlying data and retry.",
    });
  });
});

describe("runScopedTool is fail-closed when the scanner itself throws", () => {
  const readCtx = { userId: "u1", mcpScopes: ["read"] } as never;

  it("success payload: nothing is forwarded, the client gets a fixed safe envelope", async () => {
    const app = await import("@spencare/domain-application");
    vi.mocked(app.containsSecret)
      .mockImplementationOnce(() => { throw new Error("scanner boom"); })
      .mockImplementationOnce(() => { throw new Error("scanner boom"); });
    const result = await runScopedTool(readCtx, "getThing", "read", async () => ({ note: "payload-fragment", count: 1 }));
    const text = result.content[0]!.text;
    expect(result.isError).toBe(true);
    expect(text).toContain("INTERNAL_ERROR");
    expect(text).not.toContain("payload-fragment");
    expect(text).not.toContain("scanner boom");
    expect(text).not.toContain("count");
  });

  it("error payload: nothing is forwarded, the client gets a fixed safe envelope", async () => {
    const app = await import("@spencare/domain-application");
    const { McpToolError } = await import("../errors.js");
    vi.mocked(app.containsSecret).mockImplementationOnce(() => { throw new Error("scanner boom"); });
    const result = await runScopedTool(readCtx, "getThing", "read", async () => { throw new McpToolError("DOMAIN_ERROR", "error-fragment"); });
    const text = result.content[0]!.text;
    expect(result.isError).toBe(true);
    expect(text).toContain("INTERNAL_ERROR");
    expect(text).not.toContain("error-fragment");
    expect(text).not.toContain("scanner boom");
  });

  it("the real scanner is restored for later calls", async () => {
    const SECRET = ["sk", "-ant-", "A1b2C3d4E5".repeat(4)].join("");
    const result = await runScopedTool(readCtx, "getThing", "read", async () => ({ note: SECRET }));
    expect(result.content[0]!.text).toContain("SECRET_BLOCKED");
    expect(result.content[0]!.text).not.toContain(SECRET);
  });
});
