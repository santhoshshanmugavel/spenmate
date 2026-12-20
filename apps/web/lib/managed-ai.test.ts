import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isManagedAiAvailable, isManagedAiEnabled } from "./managed-ai";

function setEnv(flag: string, key: string, provider?: string) {
  vi.stubEnv("MANAGED_AI_ENABLED", flag);
  vi.stubEnv("SUBQ_API_KEY", key);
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
  it("is true when flag=true and SUBQ_API_KEY is set (default subq provider)", () => {
    setEnv("true", "subq-key-1234");
    expect(isManagedAiAvailable()).toBe(true);
  });

  it("is false when SUBQ_API_KEY is blank", () => {
    setEnv("true", "   ");
    expect(isManagedAiAvailable()).toBe(false);
  });

  it("is false when flag is not exactly 'true'", () => {
    setEnv("false", "subq-key-1234");
    expect(isManagedAiAvailable()).toBe(false);
    setEnv("1", "subq-key-1234");
    expect(isManagedAiAvailable()).toBe(false);
  });

  it("accepts an explicit 'subq' provider override", () => {
    setEnv("true", "subq-key-1234", "subq");
    expect(isManagedAiAvailable()).toBe(true);
  });

  it("accepts an explicit BYOK provider override when it has a real adapter", () => {
    setEnv("true", "subq-key-1234", "openai");
    expect(isManagedAiAvailable()).toBe(true);
  });

  it("rejects an unimplemented provider override", () => {
    setEnv("true", "subq-key-1234", "openrouter");
    expect(isManagedAiAvailable()).toBe(false);
  });

  it("requires the flag to be off when MANAGED_AI_ENABLED is unset", () => {
    setEnv("", "subq-key-1234");
    expect(isManagedAiAvailable()).toBe(false);
  });
});
