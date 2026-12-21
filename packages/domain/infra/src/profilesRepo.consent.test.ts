import { describe, expect, it, vi, beforeEach } from "vitest";
import {
  grantSpensaAiConsent,
  revokeSpensaAiConsent,
  SPENSA_AI_CONSENT_VERSION_CURRENT,
} from "./profilesRepo.js";

function makeChain(terminal: { data: unknown; error: unknown }) {
  const chain: Record<string, unknown> = {};
  const noop = () => chain;
  chain.from = vi.fn(noop);
  chain.select = vi.fn(noop);
  chain.update = vi.fn(noop);
  chain.eq = vi.fn(noop);
  chain.single = vi.fn(async () => terminal);
  return chain;
}

beforeEach(() => vi.clearAllMocks());

describe("SPENSA_AI_CONSENT_VERSION_CURRENT", () => {
  it("is a non-empty string", () => {
    expect(typeof SPENSA_AI_CONSENT_VERSION_CURRENT).toBe("string");
    expect(SPENSA_AI_CONSENT_VERSION_CURRENT.length).toBeGreaterThan(0);
  });
});

describe("grantSpensaAiConsent", () => {
  it("calls update with a timestamp and the current consent version", async () => {
    const before = new Date();
    const returned = {
      user_id: "u1",
      privacy_mode_enabled: false,
      spensa_ai_consent_at: new Date().toISOString(),
      spensa_ai_consent_version: SPENSA_AI_CONSENT_VERSION_CURRENT,
    };
    const c = makeChain({ data: returned, error: null });
    const result = await grantSpensaAiConsent(c as never, "u1");
    const after = new Date();

    expect(result).toEqual(returned);

    const updateCall = vi.mocked(c.update as ReturnType<typeof vi.fn>).mock.calls[0]?.[0] as {
      spensa_ai_consent_at: string;
      spensa_ai_consent_version: string;
    };
    expect(updateCall.spensa_ai_consent_version).toBe(SPENSA_AI_CONSENT_VERSION_CURRENT);
    const consentDate = new Date(updateCall.spensa_ai_consent_at);
    expect(consentDate.getTime()).toBeGreaterThanOrEqual(before.getTime() - 1000);
    expect(consentDate.getTime()).toBeLessThanOrEqual(after.getTime() + 1000);
  });

  it("throws when Supabase returns an error", async () => {
    const c = makeChain({ data: null, error: { message: "db error" } });
    await expect(grantSpensaAiConsent(c as never, "u1")).rejects.toMatchObject({ message: "db error" });
  });
});

describe("revokeSpensaAiConsent", () => {
  it("calls update with null for both consent fields", async () => {
    const returned = {
      user_id: "u1",
      privacy_mode_enabled: false,
      spensa_ai_consent_at: null,
      spensa_ai_consent_version: null,
    };
    const c = makeChain({ data: returned, error: null });
    const result = await revokeSpensaAiConsent(c as never, "u1");

    expect(result).toEqual(returned);

    const updateCall = vi.mocked(c.update as ReturnType<typeof vi.fn>).mock.calls[0]?.[0] as {
      spensa_ai_consent_at: null;
      spensa_ai_consent_version: null;
    };
    expect(updateCall.spensa_ai_consent_at).toBeNull();
    expect(updateCall.spensa_ai_consent_version).toBeNull();
  });

  it("throws when Supabase returns an error", async () => {
    const c = makeChain({ data: null, error: { message: "db error" } });
    await expect(revokeSpensaAiConsent(c as never, "u1")).rejects.toMatchObject({ message: "db error" });
  });
});
