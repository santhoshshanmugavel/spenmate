import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

/**
 * End-to-end redirect-chain simulation for the app host's root. Runs the REAL
 * proxy() and the REAL updateSession() (host routing, session hint, 2FA and
 * onboarding gates); only the Supabase client is stubbed. For every
 * authentication state it follows redirects exactly like a browser (same
 * cookies, host-only) and proves the chain terminates on the right page, never
 * loops, and never ends on the marketing page at "/".
 */
const auth = vi.hoisted(() => ({
  user: null as { id: string } | null,
  onboardingCompletedAt: null as string | null,
}));

vi.mock("@supabase/ssr", () => ({
  createServerClient: vi.fn(() => ({
    auth: { getUser: vi.fn(async () => ({ data: { user: auth.user } })) },
    from: vi.fn(() => ({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => ({ data: { onboarding_completed_at: auth.onboardingCompletedAt } }),
        }),
      }),
    })),
  })),
}));

import { proxy } from "./proxy";

const APP = "https://app.spenmate.com";
const SESSION_COOKIE = "sb-wjaxxoselhlbjrtuhqlq-auth-token=base64-session";

interface Hop {
  url: string;
  status: number;
}

/** Follow redirects like a browser on one host. Returns every hop and the terminal response. */
async function browse(start: string, cookie: string, maxHops = 8): Promise<{ hops: Hop[]; terminal: Hop }> {
  const hops: Hop[] = [];
  let current = start;
  for (let i = 0; i <= maxHops; i += 1) {
    const response = await proxy(
      new NextRequest(current, { headers: { host: new URL(current).host, ...(cookie ? { cookie } : {}) } }),
    );
    const hop = { url: current, status: response.status };
    const location = response.headers.get("location");
    if (response.status >= 300 && response.status < 400 && location) {
      hops.push(hop);
      current = new URL(location, current).toString();
      continue;
    }
    return { hops, terminal: hop };
  }
  throw new Error(`redirect chain did not terminate within ${maxHops} hops from ${start}`);
}

const path = (url: string) => {
  const parsed = new URL(url);
  return parsed.pathname + parsed.search;
};

beforeEach(() => {
  auth.user = null;
  auth.onboardingCompletedAt = null;
});

describe("app host root redirect chains (real proxy + real session gate)", () => {
  it("signed out: one hop to a clean /login", async () => {
    const { hops, terminal } = await browse(`${APP}/`, "");
    expect(hops.map((hop) => path(hop.url))).toEqual(["/"]);
    expect(path(terminal.url)).toBe("/login");
    expect(terminal.status).toBe(200);
  });

  it("signed in, onboarding complete: one hop to the dashboard, no login flash", async () => {
    auth.user = { id: "u1" };
    auth.onboardingCompletedAt = "2026-01-01T00:00:00Z";
    const { hops, terminal } = await browse(`${APP}/`, SESSION_COOKIE);
    expect(hops.map((hop) => path(hop.url))).toEqual(["/"]);
    expect(path(terminal.url)).toBe("/home");
    expect(terminal.status).toBe(200);
  });

  it("signed in, onboarding incomplete: lands on onboarding through the existing gate", async () => {
    auth.user = { id: "u1" };
    auth.onboardingCompletedAt = null;
    const { terminal } = await browse(`${APP}/`, SESSION_COOKIE);
    expect(path(terminal.url)).toBe("/onboarding");
    expect(terminal.status).toBe(200);
  });

  it("2FA pending: lands on the verification screen through the existing gate", async () => {
    auth.user = { id: "u1" };
    auth.onboardingCompletedAt = "2026-01-01T00:00:00Z";
    const { terminal } = await browse(`${APP}/`, `${SESSION_COOKIE}; spencare_mfa_pending=1`);
    expect(path(terminal.url)).toBe("/verify-2fa");
    expect(terminal.status).toBe(200);
  });

  it("stale or expired session cookie (hint true, no valid user): ends on /login, no loop", async () => {
    const { hops, terminal } = await browse(`${APP}/`, SESSION_COOKIE);
    expect(hops.map((hop) => path(hop.url))).toEqual(["/", "/home"]);
    expect(path(terminal.url)).toBe("/login?redirect=%2Fhome");
    expect(terminal.status).toBe(200);
  });

  it("valid session the hint cannot see (renamed cookie): /login bounces to /home, no loop", async () => {
    auth.user = { id: "u1" };
    auth.onboardingCompletedAt = "2026-01-01T00:00:00Z";
    const { hops, terminal } = await browse(`${APP}/`, "unrecognised-session-cookie=1");
    expect(hops.map((hop) => path(hop.url))).toEqual(["/", "/login"]);
    expect(path(terminal.url)).toBe("/home");
  });

  it("session cookie + 2FA-pending cookie but no valid user: ends on /login, ignoring the stale MFA state", async () => {
    auth.user = null;
    const { hops, terminal } = await browse(`${APP}/`, `${SESSION_COOKIE}; spencare_mfa_pending=1`);
    expect(hops.map((hop) => path(hop.url))).toEqual(["/", "/home"]);
    expect(path(terminal.url)).toBe("/login?redirect=%2Fhome");
    expect(terminal.status).toBe(200);
  });

  it("2FA pending AND onboarding incomplete: the 2FA gate wins and the chain terminates there", async () => {
    auth.user = { id: "u1" };
    auth.onboardingCompletedAt = null;
    const { hops, terminal } = await browse(`${APP}/`, `${SESSION_COOKIE}; spencare_mfa_pending=1`);
    expect(path(terminal.url)).toBe("/verify-2fa");
    expect(hops.length).toBeLessThanOrEqual(3);
    expect(terminal.status).toBe(200);
  });

  it("sign-in round trip with ?redirect=/ (post-login target is the root) terminates on the dashboard", async () => {
    auth.user = { id: "u1" };
    auth.onboardingCompletedAt = "2026-01-01T00:00:00Z";
    const { hops, terminal } = await browse(`${APP}/login?redirect=%2F`, SESSION_COOKIE);
    expect(hops.length).toBeLessThanOrEqual(3);
    expect(path(terminal.url)).toBe("/home");
  });

  it("a POST to the root never serves the marketing page: 303 to the entry, then the normal chain", async () => {
    const response = await proxy(
      new NextRequest(`${APP}/`, { method: "POST", headers: { host: "app.spenmate.com" } }),
    );
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe(`${APP}/login`);
  });

  it("an auth-provider fallback at the root reaches the callback on the app origin (never dropped)", async () => {
    const response = await proxy(
      new NextRequest(`${APP}/?code=abc123`, { headers: { host: "app.spenmate.com" } }),
    );
    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe(`${APP}/auth/callback?code=abc123`);

    const withExtras = await proxy(
      new NextRequest(`${APP}/?code=abc123&redirect=https://evil.example&next=/x`, { headers: { host: "app.spenmate.com" } }),
    );
    expect(withExtras.headers.get("location")).toBe(`${APP}/auth/callback?code=abc123`);
  });

  it.each([
    ["signed out", { user: null, completed: null as string | null, cookie: "" }],
    ["signed in", { user: { id: "u1" }, completed: "2026-01-01T00:00:00Z" as string | null, cookie: SESSION_COOKIE }],
    ["onboarding incomplete", { user: { id: "u1" }, completed: null as string | null, cookie: SESSION_COOKIE }],
    ["2FA pending", { user: { id: "u1" }, completed: "2026-01-01T00:00:00Z" as string | null, cookie: `${SESSION_COOKIE}; spencare_mfa_pending=1` }],
    ["stale cookie", { user: null, completed: null as string | null, cookie: SESSION_COOKIE }],
  ])("%s: never loops, never exceeds 3 hops, never ends on the marketing root", async (_label, state) => {
    auth.user = state.user;
    auth.onboardingCompletedAt = state.completed;
    const { hops, terminal } = await browse(`${APP}/`, state.cookie);
    const visited = [...hops.map((hop) => hop.url), terminal.url];
    expect(new Set(visited).size).toBe(visited.length);
    expect(hops.length).toBeLessThanOrEqual(3);
    expect(path(terminal.url)).not.toBe("/");
    expect(terminal.status).toBe(200);
  });

  it("the legacy host root is unchanged: signed-out visitors still get the combined app's landing page", async () => {
    const { hops, terminal } = await browse("https://spencare.vercel.app/", "");
    expect(hops).toEqual([]);
    expect(path(terminal.url)).toBe("/");
    expect(terminal.status).toBe(200);
  });
});
