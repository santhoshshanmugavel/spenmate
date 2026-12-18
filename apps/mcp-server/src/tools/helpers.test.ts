import { describe, expect, it, vi } from "vitest";

vi.mock("@spencare/domain-application", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@spencare/domain-application")>();
  return { ...actual, getProfile: vi.fn() };
});

const app = await import("@spencare/domain-application");
const { isPrivacyModeEnabled } = await import("./helpers.js");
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
