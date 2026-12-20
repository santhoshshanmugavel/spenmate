import { beforeEach, describe, expect, it, vi } from "vitest";
import type { McpAuthContext } from "@spencare/domain-application";
import * as domainApp from "@spencare/domain-application";
import { isPrivacyModeEnabled } from "./helpers.js";

vi.mock("@spencare/domain-application", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@spencare/domain-application")>();
  return { ...actual, getProfile: vi.fn() };
});

const ctx = {} as unknown as McpAuthContext;

beforeEach(() => {
  vi.clearAllMocks();
});

/**
 * SEC-14 P7: privacy resolution is fail-closed. Whenever the profile or its
 * flag cannot be authoritatively read as `false`, financial figures must be
 * treated as private (redacted). These tests guard the default so a revert
 * to `?? false` fails loudly.
 */
describe("isPrivacyModeEnabled (SEC-14 P7 fail-closed)", () => {
  it("treats a null profile as private", async () => {
    vi.mocked(domainApp.getProfile).mockResolvedValue(null as never);

    await expect(isPrivacyModeEnabled(ctx)).resolves.toBe(true);
  });

  it("treats an undefined privacy flag as private", async () => {
    vi.mocked(domainApp.getProfile).mockResolvedValue({ privacy_mode_enabled: undefined } as never);

    await expect(isPrivacyModeEnabled(ctx)).resolves.toBe(true);
  });

  it("honors an explicit false flag (figures may be shown)", async () => {
    vi.mocked(domainApp.getProfile).mockResolvedValue({ privacy_mode_enabled: false } as never);

    await expect(isPrivacyModeEnabled(ctx)).resolves.toBe(false);
  });

  it("honors an explicit true flag", async () => {
    vi.mocked(domainApp.getProfile).mockResolvedValue({ privacy_mode_enabled: true } as never);

    await expect(isPrivacyModeEnabled(ctx)).resolves.toBe(true);
  });
});
