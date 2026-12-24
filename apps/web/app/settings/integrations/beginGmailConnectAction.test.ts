/**
 * Tests for beginGmailConnectAction — production-deny gate and
 * GMAIL_CONNECT_ENABLED flag gate.
 *
 * Scope C acceptance criteria:
 *  1. Production environment is denied even when flag is enabled.
 *  2. Missing or false flag denies in non-production environments.
 *  3. Flag=true + non-production + authenticated → allowed.
 *  4. GMAIL_CONNECT_ENABLED and GMAIL_SYNC_TEST_ENABLED are independent.
 */

import { beforeEach, afterEach, describe, it, expect, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  createServerClient: vi.fn(),
  createServiceClient: vi.fn(),
  randomBytes: vi.fn(),
  headers: vi.fn(),
  cookies: vi.fn(),
}));

vi.mock("@/lib/supabase/server", () => ({
  createServerSupabaseClient: mocks.createServerClient,
}));
vi.mock("@/lib/supabase/service", () => ({
  createServiceRoleSupabaseClient: mocks.createServiceClient,
}));
vi.mock("next/headers", () => ({
  headers: mocks.headers,
  cookies: mocks.cookies,
}));

import { beginGmailConnectAction } from "../actions";

function authedClient() {
  return {
    auth: { getUser: async () => ({ data: { user: { id: "u1", email: "test@example.com" } } }) },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.unstubAllEnvs();
});
afterEach(() => {
  vi.unstubAllEnvs();
});

describe("beginGmailConnectAction — production-deny gate", () => {
  it("throws in VERCEL_ENV=production even when flag is enabled", async () => {
    vi.stubEnv("VERCEL_ENV", "production");
    vi.stubEnv("GMAIL_CONNECT_ENABLED", "true");

    await expect(beginGmailConnectAction()).rejects.toThrow(/production/i);
  });

  it("throws in VERCEL_ENV=production when flag is absent", async () => {
    vi.stubEnv("VERCEL_ENV", "production");
    vi.stubEnv("GMAIL_CONNECT_ENABLED", "");

    await expect(beginGmailConnectAction()).rejects.toThrow(/production/i);
  });
});

describe("beginGmailConnectAction — flag gate (non-production)", () => {
  beforeEach(() => {
    vi.stubEnv("VERCEL_ENV", "preview");
  });

  it("throws when GMAIL_CONNECT_ENABLED is absent", async () => {
    vi.stubEnv("GMAIL_CONNECT_ENABLED", "");

    await expect(beginGmailConnectAction()).rejects.toThrow(/not enabled/i);
  });

  it("throws when GMAIL_CONNECT_ENABLED is 'false'", async () => {
    vi.stubEnv("GMAIL_CONNECT_ENABLED", "false");

    await expect(beginGmailConnectAction()).rejects.toThrow(/not enabled/i);
  });

  it("throws when GMAIL_CONNECT_ENABLED is 'TRUE' (case-sensitive)", async () => {
    vi.stubEnv("GMAIL_CONNECT_ENABLED", "TRUE");

    await expect(beginGmailConnectAction()).rejects.toThrow(/not enabled/i);
  });
});

describe("beginGmailConnectAction — allowed path (preview env, flag enabled)", () => {
  beforeEach(() => {
    vi.stubEnv("VERCEL_ENV", "preview");
    vi.stubEnv("GMAIL_CONNECT_ENABLED", "true");
    vi.stubEnv("GMAIL_OAUTH_CLIENT_ID", "fake-client-id");
    mocks.createServerClient.mockResolvedValue(authedClient());
    mocks.createServiceClient.mockReturnValue({});
    mocks.headers.mockResolvedValue(new Map([["host", "preview.spencare.vercel.app"]]));
    const jar = { set: vi.fn(), get: vi.fn(), delete: vi.fn() };
    mocks.cookies.mockResolvedValue(jar);
  });

  it("returns an authUrl when environment and flag allow it", async () => {
    const result = await beginGmailConnectAction();
    expect(result.authUrl).toMatch(/accounts\.google\.com.*gmail\.readonly/);
  });

  it("authUrl contains the correct Gmail scope", async () => {
    const result = await beginGmailConnectAction();
    expect(result.authUrl).toContain(encodeURIComponent("https://www.googleapis.com/auth/gmail.readonly"));
  });

  it("GMAIL_SYNC_TEST_ENABLED does not affect connect eligibility (flags are independent)", async () => {
    vi.stubEnv("GMAIL_SYNC_TEST_ENABLED", "");
    const result = await beginGmailConnectAction();
    expect(result.authUrl).toBeTruthy();
  });

  it("sets the OAuth state cookie at path=/auth/gmail so the callback deletion matches", async () => {
    // A6 regression: the deletion in the callback uses path:"/auth/gmail"; if the
    // set path ever changes, this test fails and the mismatch is caught immediately.
    const jar = { set: vi.fn(), get: vi.fn(), delete: vi.fn() };
    mocks.cookies.mockResolvedValue(jar);

    await beginGmailConnectAction();

    expect(jar.set).toHaveBeenCalledOnce();
    const [, , cookieOptions] = jar.set.mock.calls[0] as [string, string, Record<string, unknown>];
    expect(cookieOptions).toMatchObject({ path: "/auth/gmail", httpOnly: true });
  });
});
