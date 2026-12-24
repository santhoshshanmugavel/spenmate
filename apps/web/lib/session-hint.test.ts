import { createServerClient } from "@supabase/ssr";
import { afterEach, describe, expect, it, vi } from "vitest";
import { hasSupabaseSessionCookie } from "./session-hint";

const names = (...list: string[]) => list.map((name) => ({ name }));

describe("hasSupabaseSessionCookie", () => {
  it.each([
    ["sb-wjaxxoselhlbjrtuhqlq-auth-token"],
    ["sb-wjaxxoselhlbjrtuhqlq-auth-token.0"],
    ["sb-wjaxxoselhlbjrtuhqlq-auth-token.12"],
    ["sb-127-auth-token"],
    ["SB-ABC-AUTH-TOKEN"],
  ])("recognizes the session cookie %s", (name) => {
    expect(hasSupabaseSessionCookie(names(name))).toBe(true);
  });

  it.each([
    ["sb-wjaxxoselhlbjrtuhqlq-auth-token-code-verifier"],
    ["sb-wjaxxoselhlbjrtuhqlq-auth-token-flow-abcdefgh12-code-verifier"],
    ["sb-wjaxxoselhlbjrtuhqlq-auth-token-flows-code-verifier"],
    ["sb-wjaxxoselhlbjrtuhqlq-auth-token-user"],
    ["sb-wjaxxoselhlbjrtuhqlq-auth-token.abc"],
    ["sb--auth-token"],
    ["spencare_mfa_pending"],
    ["theme"],
    ["x-sb-abc-auth-token"],
    ["sb-abc-auth-token.0.1"],
    [""],
  ])("does not treat %j as a session", (name) => {
    expect(hasSupabaseSessionCookie(names(name))).toBe(false);
  });

  it("is true when any cookie in the jar matches and false for an empty jar", () => {
    expect(hasSupabaseSessionCookie(names("theme", "sb-abc-auth-token.1", "x"))).toBe(true);
    expect(hasSupabaseSessionCookie([])).toBe(false);
  });
});

/**
 * Drift guard: derive the cookie names from the REAL installed @supabase/ssr
 * (a mocked password sign-in against a placeholder project URL) and require the
 * hint to recognize every session cookie it writes and ignore the PKCE ones.
 */
describe("hasSupabaseSessionCookie against the real @supabase/ssr cookie names", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function fakeJwt(): string {
    const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
    const now = Math.floor(Date.now() / 1000);
    return `${encode({ alg: "HS256", typ: "JWT" })}.${encode({ sub: "user-1", exp: now + 3600, aud: "authenticated", role: "authenticated" })}.signature`;
  }

  it("matches the session cookies the library writes and not its code-verifier cookies", async () => {
    const written: Array<{ name: string; value: string }> = [];
    const session = {
      access_token: fakeJwt(),
      token_type: "bearer",
      expires_in: 3600,
      expires_at: Math.floor(Date.now() / 1000) + 3600,
      refresh_token: "refresh-token",
      user: { id: "user-1", aud: "authenticated", role: "authenticated", email: "a@b.test", app_metadata: {}, user_metadata: {}, created_at: new Date().toISOString() },
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify(session), { status: 200, headers: { "content-type": "application/json" } })),
    );

    const client = createServerClient("https://exampleprojectref.supabase.co", "anon-key", {
      cookies: {
        getAll: () => [],
        setAll: (cookiesToSet) => {
          for (const { name, value } of cookiesToSet) written.push({ name, value });
        },
      },
    });
    const { error } = await client.auth.signInWithPassword({ email: "a@b.test", password: "pw" });
    expect(error).toBeNull();

    const sessionCookies = written.filter((cookie) => cookie.value !== "");
    expect(sessionCookies.length).toBeGreaterThan(0);
    // The library derives the cookie name from the project ref in the URL.
    expect(sessionCookies.every((cookie) => cookie.name.startsWith("sb-exampleprojectref-auth-token"))).toBe(true);
    expect(hasSupabaseSessionCookie(sessionCookies)).toBe(true);

    // And the PKCE verifier names this library version defines are never a session.
    for (const verifier of [
      "sb-exampleprojectref-auth-token-code-verifier",
      "sb-exampleprojectref-auth-token-flow-AbCdEfGh1234-code-verifier",
      "sb-exampleprojectref-auth-token-flows-code-verifier",
    ]) {
      expect(hasSupabaseSessionCookie(names(verifier))).toBe(false);
    }
  });
});
