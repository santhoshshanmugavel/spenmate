import { beforeEach, describe, expect, it, vi } from "vitest";

// ── hoisted spy declarations (referenced in vi.mock factories below) ───────────
const { cookieGet, cookieDelete, getUser, connectGmail, deliverNotification, fetchMock } =
  vi.hoisted(() => ({
    cookieGet: vi.fn(),
    cookieDelete: vi.fn(),
    getUser: vi.fn(),
    connectGmail: vi.fn(),
    deliverNotification: vi.fn(),
    fetchMock: vi.fn(),
  }));

// ── mocks ─────────────────────────────────────────────────────────────────────
vi.mock("next/headers", () => ({
  cookies: vi.fn(async () => ({ get: cookieGet, delete: cookieDelete, set: vi.fn() })),
}));
vi.mock("@/lib/supabase/server", () => ({
  createServerSupabaseClient: vi.fn(async () => ({ auth: { getUser } })),
}));
vi.mock("@/lib/supabase/service", () => ({
  createServiceRoleSupabaseClient: vi.fn(() => ({})),
}));
vi.mock("@spencare/domain-application", () => ({
  connectGmail,
  hasGmailReadonlyScope: (scope: string | null) =>
    typeof scope === "string" &&
    scope.includes("https://www.googleapis.com/auth/gmail.readonly"),
  parseGrantedGmailScopes: (scope: string | null) => (scope ? scope.split(" ") : []),
}));
vi.mock("@/lib/notifications/engine", () => ({ deliverNotification }));

import { GET } from "./route.js";

// ── helpers ───────────────────────────────────────────────────────────────────
const ORIGIN = "https://app.spenmate.com";
const VALID_STATE = "abc123";
const VALID_STATE_COOKIE = JSON.stringify({
  state: VALID_STATE,
  redirectUri: `${ORIGIN}/auth/gmail/callback`,
});

function makeRequest(params: Record<string, string> = {}, origin = ORIGIN) {
  const url = new URL(`${origin}/auth/gmail/callback`);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  return {
    nextUrl: { searchParams: url.searchParams, origin, clone: () => url },
  } as unknown as import("next/server").NextRequest;
}

function location(res: Response): string {
  return res.headers.get("location") ?? "";
}

const tokenResponse = {
  ok: true,
  json: async () => ({
    refresh_token: "rt-valid",
    access_token: "at-valid",
    scope: "https://www.googleapis.com/auth/gmail.readonly openid email",
  }),
};
const userInfoResponse = {
  ok: true,
  json: async () => ({ email: "user@gmail.com" }),
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();

  vi.stubEnv("VERCEL_ENV", "preview");
  vi.stubEnv("GMAIL_OAUTH_CLIENT_ID", "test-client-id.apps.googleusercontent.com");
  vi.stubEnv("GMAIL_OAUTH_CLIENT_SECRET", "test-client-secret");

  cookieGet.mockReturnValue({ value: VALID_STATE_COOKIE });
  cookieDelete.mockReturnValue(undefined);
  getUser.mockResolvedValue({ data: { user: { id: "user-1", email: "user@example.com" } } });
  connectGmail.mockResolvedValue(undefined);
  deliverNotification.mockResolvedValue(undefined);

  fetchMock.mockImplementation(async (url: string) => {
    if (url.includes("oauth2.googleapis.com/token")) return tokenResponse;
    if (url.includes("userinfo")) return userInfoResponse;
    return { ok: false, json: async () => ({}) };
  });
  vi.stubGlobal("fetch", fetchMock);
});

// ── production gate ───────────────────────────────────────────────────────────
describe("GET /auth/gmail/callback — production gate", () => {
  it("redirects with feature_unavailable error when VERCEL_ENV=production", async () => {
    vi.stubEnv("VERCEL_ENV", "production");
    const res = await GET(makeRequest({ state: VALID_STATE, code: "code123" }));
    expect(location(res)).toMatch(/gmailError=feature_unavailable/);
  });

  it("allows preview environments (VERCEL_ENV=preview is not production)", async () => {
    const res = await GET(makeRequest({ state: VALID_STATE, code: "code123" }));
    expect(location(res)).not.toMatch(/feature_unavailable/);
  });
});

// ── CSRF state validation ─────────────────────────────────────────────────────
describe("GET /auth/gmail/callback — CSRF state", () => {
  it("redirects with session_expired when state cookie is absent", async () => {
    cookieGet.mockReturnValue(undefined);
    const res = await GET(makeRequest({ state: VALID_STATE, code: "code123" }));
    expect(location(res)).toMatch(/gmailError=session_expired/);
  });

  it("redirects with session_expired when state cookie is malformed JSON", async () => {
    cookieGet.mockReturnValue({ value: "not-valid-json{{" });
    const res = await GET(makeRequest({ state: VALID_STATE, code: "code123" }));
    expect(location(res)).toMatch(/gmailError=session_expired/);
  });

  it("redirects with state_mismatch when state param does not match cookie", async () => {
    const res = await GET(makeRequest({ state: "wrong-state", code: "code123" }));
    expect(location(res)).toMatch(/gmailError=state_mismatch/);
  });

  it("clears the state cookie with correct path regardless of outcome (replay prevention)", async () => {
    cookieGet.mockReturnValue(undefined);
    await GET(makeRequest({ state: VALID_STATE, code: "code123" }));
    expect(cookieDelete).toHaveBeenCalledWith(
      expect.objectContaining({ name: "spenmate_gmail_oauth_state", path: "/auth/gmail" }),
    );
  });
});

// ── OAuth error responses ─────────────────────────────────────────────────────
describe("GET /auth/gmail/callback — OAuth error from Google", () => {
  it("redirects with access_denied when Google returns error=access_denied", async () => {
    const res = await GET(makeRequest({ state: VALID_STATE, error: "access_denied" }));
    expect(location(res)).toMatch(/gmailError=access_denied/);
  });

  it("redirects with oauth_error for any other Google error", async () => {
    const res = await GET(makeRequest({ state: VALID_STATE, error: "server_error" }));
    expect(location(res)).toMatch(/gmailError=oauth_error/);
  });

  it("redirects with missing_code when code is absent and no error", async () => {
    const res = await GET(makeRequest({ state: VALID_STATE }));
    expect(location(res)).toMatch(/gmailError=missing_code/);
  });
});

// ── session / auth ────────────────────────────────────────────────────────────
describe("GET /auth/gmail/callback — Supabase session", () => {
  it("redirects to /login?gmailError=session_expired when user session is absent", async () => {
    getUser.mockResolvedValue({ data: { user: null } });
    const res = await GET(makeRequest({ state: VALID_STATE, code: "code123" }));
    expect(location(res)).toMatch(/\/login\?gmailError=session_expired/);
  });
});

// ── configuration ─────────────────────────────────────────────────────────────
describe("GET /auth/gmail/callback — server configuration", () => {
  it("redirects with configuration_error when GMAIL_OAUTH_CLIENT_ID is unset", async () => {
    vi.stubEnv("GMAIL_OAUTH_CLIENT_ID", "");
    const res = await GET(makeRequest({ state: VALID_STATE, code: "code123" }));
    expect(location(res)).toMatch(/gmailError=configuration_error/);
  });

  it("redirects with configuration_error when GMAIL_OAUTH_CLIENT_SECRET is unset", async () => {
    vi.stubEnv("GMAIL_OAUTH_CLIENT_SECRET", "");
    const res = await GET(makeRequest({ state: VALID_STATE, code: "code123" }));
    expect(location(res)).toMatch(/gmailError=configuration_error/);
  });
});

// ── token exchange ────────────────────────────────────────────────────────────
describe("GET /auth/gmail/callback — token exchange", () => {
  it("redirects with code_expired when Google returns invalid_grant", async () => {
    fetchMock.mockResolvedValueOnce({ ok: false, json: async () => ({ error: "invalid_grant" }) });
    const res = await GET(makeRequest({ state: VALID_STATE, code: "expired-code" }));
    expect(location(res)).toMatch(/gmailError=code_expired/);
  });

  it("redirects with token_exchange_failed on other token exchange errors", async () => {
    fetchMock.mockResolvedValueOnce({ ok: false, json: async () => ({ error: "server_error" }) });
    const res = await GET(makeRequest({ state: VALID_STATE, code: "code123" }));
    expect(location(res)).toMatch(/gmailError=token_exchange_failed/);
  });

  it("redirects with no_refresh_token when Google omits the refresh token", async () => {
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ access_token: "at-valid", scope: "https://www.googleapis.com/auth/gmail.readonly" }),
    });
    const res = await GET(makeRequest({ state: VALID_STATE, code: "code123" }));
    expect(location(res)).toMatch(/gmailError=no_refresh_token/);
  });

  it("redirects with gmail_scope_missing when gmail.readonly was not granted", async () => {
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ refresh_token: "rt-valid", access_token: "at-valid", scope: "openid email" }),
    });
    const res = await GET(makeRequest({ state: VALID_STATE, code: "code123" }));
    expect(location(res)).toMatch(/gmailError=gmail_scope_missing/);
  });

  it("redirects with token_exchange_failed on network error", async () => {
    fetchMock.mockRejectedValueOnce(new Error("Network error"));
    const res = await GET(makeRequest({ state: VALID_STATE, code: "code123" }));
    expect(location(res)).toMatch(/gmailError=token_exchange_failed/);
  });
});

// ── identity verification ─────────────────────────────────────────────────────
describe("GET /auth/gmail/callback — identity verification", () => {
  it("redirects with identity_verification_failed when userinfo returns non-200", async () => {
    fetchMock
      .mockResolvedValueOnce(tokenResponse)
      .mockResolvedValueOnce({ ok: false, json: async () => ({}) });
    const res = await GET(makeRequest({ state: VALID_STATE, code: "code123" }));
    expect(location(res)).toMatch(/gmailError=identity_verification_failed/);
  });

  it("redirects with identity_verification_failed when email is absent in userinfo", async () => {
    fetchMock
      .mockResolvedValueOnce(tokenResponse)
      .mockResolvedValueOnce({ ok: true, json: async () => ({ sub: "12345" }) });
    const res = await GET(makeRequest({ state: VALID_STATE, code: "code123" }));
    expect(location(res)).toMatch(/gmailError=identity_verification_failed/);
  });
});

// ── connectGmail storage ──────────────────────────────────────────────────────
describe("GET /auth/gmail/callback — connectGmail storage", () => {
  it("redirects with storage_failed when connectGmail throws", async () => {
    connectGmail.mockRejectedValueOnce(new Error("DB connection error"));
    const res = await GET(makeRequest({ state: VALID_STATE, code: "code123" }));
    expect(location(res)).toMatch(/gmailError=storage_failed/);
  });

  it("redirects with gmail_scope_missing when connectGmail throws scope error", async () => {
    connectGmail.mockRejectedValueOnce(new Error("Gmail read-only scope was not granted"));
    const res = await GET(makeRequest({ state: VALID_STATE, code: "code123" }));
    expect(location(res)).toMatch(/gmailError=gmail_scope_missing/);
  });
});

// ── happy path ────────────────────────────────────────────────────────────────
describe("GET /auth/gmail/callback — success", () => {
  it("redirects to /settings/integrations?gmailConnected=1 on a successful connection", async () => {
    const res = await GET(makeRequest({ state: VALID_STATE, code: "code123" }));
    expect(location(res)).toMatch(/\/settings\/integrations\?gmailConnected=1/);
  });

  it("calls connectGmail with the google email and refresh token (never the access token)", async () => {
    await GET(makeRequest({ state: VALID_STATE, code: "code123" }));
    expect(connectGmail).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "user-1" }),
      expect.objectContaining({ googleEmail: "user@gmail.com", refreshToken: "rt-valid" }),
    );
    const callArg = connectGmail.mock.calls[0]?.[1] as Record<string, unknown>;
    expect(callArg).not.toHaveProperty("accessToken");
  });

  it("notification failure does not break a successful connection", async () => {
    deliverNotification.mockRejectedValueOnce(new Error("notification service down"));
    const res = await GET(makeRequest({ state: VALID_STATE, code: "code123" }));
    expect(location(res)).toMatch(/gmailConnected=1/);
  });
});
