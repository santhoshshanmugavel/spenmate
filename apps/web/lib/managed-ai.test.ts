import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isManagedAiAvailable } from "./managed-ai";

function setEnv(key: string, provider?: string) {
  vi.stubEnv("SUBQ_API_KEY", key);
  vi.stubEnv("SPENCARE_MANAGED_AI_PROVIDER", provider ?? "");
}

beforeEach(() => setEnv("", ""));
afterEach(() => vi.unstubAllEnvs());

describe("isManagedAiAvailable", () => {
  it("is true when SUBQ_API_KEY is non-blank (no extra flag required)", () => {
    setEnv("subq-key-1234");
    expect(isManagedAiAvailable()).toBe(true);
  });

  it("is false when SUBQ_API_KEY is absent", () => {
    setEnv("");
    expect(isManagedAiAvailable()).toBe(false);
  });

  it("is false when SUBQ_API_KEY is whitespace-only", () => {
    setEnv("   ");
    expect(isManagedAiAvailable()).toBe(false);
  });

  it("accepts an explicit 'subq' provider override", () => {
    setEnv("subq-key-1234", "subq");
    expect(isManagedAiAvailable()).toBe(true);
  });

  it("rejects a non-SubQ provider override (would pair the SubQ key with an incompatible adapter)", () => {
    setEnv("subq-key-1234", "openai");
    expect(isManagedAiAvailable()).toBe(false);
  });

  it("rejects an unimplemented provider override", () => {
    setEnv("subq-key-1234", "openrouter");
    expect(isManagedAiAvailable()).toBe(false);
  });

  it("is false when SUBQ_API_KEY is unset regardless of other env", () => {
    setEnv("", "subq");
    expect(isManagedAiAvailable()).toBe(false);
  });
});
