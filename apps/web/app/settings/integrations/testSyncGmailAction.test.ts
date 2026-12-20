/**
 * Tests for testSyncGmailAction — production-deny gate, env-flag gate,
 * and authentication requirements.
 *
 * Task A acceptance criteria:
 *  1. Production environment is denied even when flag is enabled.
 *  2. Staging/local operation is possible when flag is enabled.
 *  3. Missing or malformed flag fails closed.
 *  4. Gate is evaluated server-side only.
 *  5. Auth is required for any non-disabled code path.
 */

import { beforeEach, afterEach, describe, it, expect, vi } from "vitest";

// ---------------------------------------------------------------------------
// Hoisted mocks — must be before imports that read them
// ---------------------------------------------------------------------------
const mocks = vi.hoisted(() => ({
  createServerClient: vi.fn(),
  createServiceClient: vi.fn(),
  syncGmailMessages: vi.fn(),
}));

vi.mock("@/lib/supabase/server", () => ({
  createServerSupabaseClient: mocks.createServerClient,
}));
vi.mock("@/lib/supabase/service", () => ({
  createServiceRoleSupabaseClient: mocks.createServiceClient,
}));
vi.mock("@spencare/domain-application", () => ({
  syncGmailMessages: mocks.syncGmailMessages,
}));

// ---------------------------------------------------------------------------
// Import under test (after mocks)
// ---------------------------------------------------------------------------
import { testSyncGmailAction } from "../actions";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
function authedClient() {
  return {
    auth: { getUser: async () => ({ data: { user: { id: "u1", email: "test@example.com" } } }) },
  };
}
function anonClient() {
  return {
    auth: { getUser: async () => ({ data: { user: null } }) },
  };
}

const happySyncResult = {
  status: "completed" as const,
  messagesScanned: 3,
  candidatesFound: 1,
  newHistoryId: "H99",
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.unstubAllEnvs();
});

afterEach(() => {
  vi.unstubAllEnvs();
});

// ---------------------------------------------------------------------------
// Task A — Production-deny gate
// ---------------------------------------------------------------------------

describe("testSyncGmailAction — production-deny gate (VERCEL_ENV)", () => {
  it("denies when VERCEL_ENV=production even if flag is enabled", async () => {
    vi.stubEnv("VERCEL_ENV", "production");
    vi.stubEnv("GMAIL_SYNC_TEST_ENABLED", "true");

    const result = await testSyncGmailAction();

    expect(result.status).toBe("disabled");
    expect(result.error).toMatch(/production/i);
    expect(mocks.syncGmailMessages).not.toHaveBeenCalled();
    expect(mocks.createServerClient).not.toHaveBeenCalled();
  });

  it("denies when VERCEL_ENV=production even if flag is absent", async () => {
    vi.stubEnv("VERCEL_ENV", "production");
    vi.stubEnv("GMAIL_SYNC_TEST_ENABLED", "");

    const result = await testSyncGmailAction();

    expect(result.status).toBe("disabled");
    expect(mocks.syncGmailMessages).not.toHaveBeenCalled();
  });

  it("allows when VERCEL_ENV=preview and flag is enabled (staging deployment)", async () => {
    vi.stubEnv("VERCEL_ENV", "preview");
    vi.stubEnv("GMAIL_SYNC_TEST_ENABLED", "true");
    mocks.createServerClient.mockResolvedValue(authedClient());
    mocks.createServiceClient.mockReturnValue({});
    mocks.syncGmailMessages.mockResolvedValue(happySyncResult);

    const result = await testSyncGmailAction();

    expect(result.status).toBe("completed");
    expect(mocks.syncGmailMessages).toHaveBeenCalledOnce();
  });

  it("denies when VERCEL_ENV=preview but flag is absent", async () => {
    vi.stubEnv("VERCEL_ENV", "preview");
    vi.stubEnv("GMAIL_SYNC_TEST_ENABLED", "");

    const result = await testSyncGmailAction();

    expect(result.status).toBe("disabled");
    expect(mocks.syncGmailMessages).not.toHaveBeenCalled();
  });

  it("allows when VERCEL_ENV=development and flag is enabled (local via Vercel CLI)", async () => {
    vi.stubEnv("VERCEL_ENV", "development");
    vi.stubEnv("GMAIL_SYNC_TEST_ENABLED", "true");
    mocks.createServerClient.mockResolvedValue(authedClient());
    mocks.createServiceClient.mockReturnValue({});
    mocks.syncGmailMessages.mockResolvedValue(happySyncResult);

    const result = await testSyncGmailAction();

    expect(result.status).toBe("completed");
  });

  it("denies when VERCEL_ENV is absent and NODE_ENV=production (non-Vercel production hosting)", async () => {
    // vi.stubEnv cannot set to undefined; delete the custom env var directly.
    // VERCEL_ENV is not a TypeScript-readonly property (unlike NODE_ENV),
    // so delete is safe. Restore in afterEach via vi.unstubAllEnvs for NODE_ENV.
    const saved = process.env.VERCEL_ENV;
    delete (process.env as Record<string, string | undefined>).VERCEL_ENV;
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("GMAIL_SYNC_TEST_ENABLED", "true");

    try {
      const result = await testSyncGmailAction();

      expect(result.status).toBe("disabled");
      expect(result.error).toMatch(/production/i);
      expect(mocks.syncGmailMessages).not.toHaveBeenCalled();
    } finally {
      if (saved !== undefined) process.env.VERCEL_ENV = saved;
    }
  });
});

// ---------------------------------------------------------------------------
// Feature-flag gate (non-production environment)
// ---------------------------------------------------------------------------

describe("testSyncGmailAction — feature-flag gate", () => {
  beforeEach(() => {
    // Run as a Vercel preview environment for all tests in this group.
    vi.stubEnv("VERCEL_ENV", "preview");
  });

  it("denies when flag is absent (empty stubbed value)", async () => {
    vi.stubEnv("GMAIL_SYNC_TEST_ENABLED", "");

    const result = await testSyncGmailAction();

    expect(result.status).toBe("disabled");
    expect(result.error).toMatch(/not enabled/i);
    expect(mocks.syncGmailMessages).not.toHaveBeenCalled();
  });

  it("denies when flag is 'false'", async () => {
    vi.stubEnv("GMAIL_SYNC_TEST_ENABLED", "false");

    const result = await testSyncGmailAction();

    expect(result.status).toBe("disabled");
    expect(mocks.syncGmailMessages).not.toHaveBeenCalled();
  });

  it("denies when flag is '1' (not exactly 'true')", async () => {
    vi.stubEnv("GMAIL_SYNC_TEST_ENABLED", "1");

    const result = await testSyncGmailAction();

    expect(result.status).toBe("disabled");
    expect(mocks.syncGmailMessages).not.toHaveBeenCalled();
  });

  it("denies when flag is 'TRUE' (must be exactly lowercase 'true')", async () => {
    vi.stubEnv("GMAIL_SYNC_TEST_ENABLED", "TRUE");

    const result = await testSyncGmailAction();

    expect(result.status).toBe("disabled");
    expect(mocks.syncGmailMessages).not.toHaveBeenCalled();
  });

  it("denies when flag is 'enabled' (not 'true')", async () => {
    vi.stubEnv("GMAIL_SYNC_TEST_ENABLED", "enabled");

    const result = await testSyncGmailAction();

    expect(result.status).toBe("disabled");
    expect(mocks.syncGmailMessages).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// Authentication and result forwarding
// ---------------------------------------------------------------------------

describe("testSyncGmailAction — authentication (preview env, flag enabled)", () => {
  beforeEach(() => {
    vi.stubEnv("VERCEL_ENV", "preview");
    vi.stubEnv("GMAIL_SYNC_TEST_ENABLED", "true");
  });

  it("throws when user is not authenticated", async () => {
    mocks.createServerClient.mockResolvedValue(anonClient());
    mocks.createServiceClient.mockReturnValue({});

    await expect(testSyncGmailAction()).rejects.toThrow(/not authenticated/i);
    expect(mocks.syncGmailMessages).not.toHaveBeenCalled();
  });

  it("forwards the sync result with status/counts (no credentials or message content)", async () => {
    mocks.createServerClient.mockResolvedValue(authedClient());
    mocks.createServiceClient.mockReturnValue({});
    mocks.syncGmailMessages.mockResolvedValue(happySyncResult);

    const result = await testSyncGmailAction();

    expect(result.status).toBe("completed");
    expect(result.messagesScanned).toBe(3);
    expect(result.candidatesFound).toBe(1);
    expect(result.newHistoryId).toBe("H99");
    // No tokens or message content in the result.
    const json = JSON.stringify(result);
    expect(json).not.toMatch(/token|refresh|accessToken|bodyText|Bearer/i);
  });

  it("forwards error field from sync without exposing credentials", async () => {
    mocks.createServerClient.mockResolvedValue(authedClient());
    mocks.createServiceClient.mockReturnValue({});
    mocks.syncGmailMessages.mockResolvedValue({
      status: "auth_error",
      messagesScanned: 0,
      candidatesFound: 0,
      newHistoryId: null,
      error: "Token refresh failed.",
    });

    const result = await testSyncGmailAction();

    expect(result.status).toBe("auth_error");
    expect(result.error).toBe("Token refresh failed.");
    expect(JSON.stringify(result)).not.toMatch(/eyJ|Bearer|refresh_token/);
  });
});
