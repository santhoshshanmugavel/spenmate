import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isManagedAiAvailable, isManagedAiEnabled } from "./managed-ai";

function setEnv(flag: string, key: string, provider?: string) {
  vi.stubEnv("MANAGED_AI_ENABLED", flag);
  vi.stubEnv("SPENCARE_MANAGED_AI_API_KEY", key);
  vi.stubEnv("SPENCARE_MANAGED_AI_PROVIDER", provider ?? "");
}

beforeEach(() => setEnv("", "", ""));
afterEach(() => vi.unstubAllEnvs());

describe("isManagedAiEnabled", () => {
  it("is off when unset", () => {
    expect(isManagedAiEnabled()).toBe(false);
  });

  it("accepts only the exact string \"true\"", () => {
    for (const flag of ["1", "TRUE", "True", "yes", "false"]) {
      setEnv(flag, "key");
      expect(isManagedAiEnabled(), flag).toBe(false);
    }
    setEnv("true", "key");
    expect(isManagedAiEnabled()).toBe(true);
  });
});

describe("isManagedAiAvailable", () => {
  it("requires the flag, a non-blank key and an implemented provider", () => {
    setEnv("true", "key");
    expect(isManagedAiAvailable()).toBe(true);

    setEnv("true", "   ");
    expect(isManagedAiAvailable()).toBe(false);

    setEnv("false", "key");
    expect(isManagedAiAvailable()).toBe(false);

    // The resolver would reject this provider, so the UI must not claim availability.
    setEnv("true", "key", "openrouter");
    expect(isManagedAiAvailable()).toBe(false);

    setEnv("true", "key", "openai");
    expect(isManagedAiAvailable()).toBe(true);
  });
});
