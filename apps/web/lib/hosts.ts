/**
 * Host-aware routing for the approved Spenmate domain architecture.
 *
 *   spenmate.com        public marketing + legal
 *   www.spenmate.com     permanent redirect to the apex
 *   app.spenmate.com     the application (its root "/" is the app entry, never
 *                        the marketing page) + machine endpoints
 *   spencare.vercel.app  legacy host, deliberately unchanged during migration
 *                        (previews and localhost behave like the legacy host:
 *                        "/" is the marketing page for signed-out visitors)
 *
 * Incoming Host headers are classified against an exact allowlist. They are
 * never used to build a redirect target: every destination below is a
 * constant origin plus the already-parsed pathname/search, so a spoofed Host
 * (or X-Forwarded-Host, which this module never reads) cannot cause an open
 * redirect or change OAuth/canonical origins.
 */

export const APEX_HOST = "spenmate.com";
export const WWW_HOST = "www.spenmate.com";
export const APP_HOST = "app.spenmate.com";
export const LEGACY_HOST = "spencare.vercel.app";

export type HostKind = "apex" | "www" | "app" | "legacy" | "localhost" | "preview" | "unknown";

/** Lowercase hostname without port, comma list, or trailing dot. */
export function parseHost(hostHeader: string | null): string {
  if (!hostHeader) return "";
  const first = hostHeader.split(",")[0]?.trim().toLowerCase() ?? "";
  // Normalize a trailing root dot before and after removing the port so both
  // "example.com." and "example.com:443." resolve.
  return first.replace(/\.$/, "").replace(/:\d+$/, "").replace(/\.$/, "");
}

/** Loopback, RFC1918 and link-local IPv4, plus localhost and IPv6 loopback. */
function isLocalOrPrivateHost(host: string): boolean {
  if (host === "localhost" || host === "[::1]" || host.endsWith(".localhost")) return true;
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!ipv4) return false;
  const a = Number(ipv4[1]);
  const b = Number(ipv4[2]);
  return (
    a === 127 ||
    a === 10 ||
    (a === 192 && b === 168) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 169 && b === 254)
  );
}

export function classifyHost(hostHeader: string | null): HostKind {
  const host = parseHost(hostHeader);
  if (host === APEX_HOST) return "apex";
  if (host === WWW_HOST) return "www";
  if (host === APP_HOST) return "app";
  if (host === LEGACY_HOST) return "legacy";
  if (isLocalOrPrivateHost(host)) return "localhost";
  // Any other Vercel deployment hostname keeps working (previews). Exact
  // legacy host was matched above.
  if (host.endsWith(".vercel.app")) return "preview";
  return "unknown";
}

/** Paths the public apex may serve. Everything else moves to the app host. */
const APEX_PUBLIC_PATHS = new Set([
  "/",
  "/privacy",
  // Retired URL. The proxy redirects it to /privacy on the SAME host (see
  // retiredLegalRedirect); it must stay allowed here so the apex never bounces
  // it to the app host first.
  "/privacy-policy",
  "/terms",
  "/robots.txt",
  "/sitemap.xml",
  "/manifest.webmanifest",
  "/opengraph-image",
]);

function normalizePath(pathname: string): string {
  if (!pathname || pathname === "/") return "/";
  return pathname.replace(/\/+$/, "") || "/";
}

export function isApexPublicPath(pathname: string): boolean {
  const path = normalizePath(pathname);
  if (path.startsWith("/_vercel/") || path === "/monitoring") return true;
  return APEX_PUBLIC_PATHS.has(path);
}

export type HostRoute =
  | { type: "allow" }
  | { type: "redirect"; destination: string; status: 303 | 307 | 308 }
  | { type: "block" };

/** Request facts the pure router may use. Both are optional and default safely. */
export interface HostRouteContext {
  /**
   * HTTP method. At the app root, GET/HEAD get a 307 and every other method a
   * 303 See Other (which becomes a GET and drops the body, so nothing is ever
   * replayed).
   */
  method?: string;
  /**
   * True when the request carries a Supabase session cookie (see
   * lib/session-hint.ts). A routing HINT only -- never an authorization
   * decision; every destination still runs the full session gate.
   */
  hasSessionHint?: boolean;
}

/**
 * Auth-provider fallbacks that can land on the app root ("/") when Supabase
 * cannot honor the requested redirect and uses its Site URL instead
 * (`/?code=...` for a PKCE exchange, `/?error=...` for a failed link). Only
 * these four parameters are handed to /auth/callback -- everything else on the
 * root URL (including any `redirect`/`next`) is dropped -- so the root can never
 * be used to smuggle extra parameters into the callback.
 */
const AUTH_FALLBACK_PARAMS = ["code", "error", "error_code", "error_description"] as const;

/** `?code=...` style query containing ONLY the allowed auth-fallback params, or "". */
function authFallbackQuery(search: string): string {
  const incoming = new URLSearchParams(search);
  const forwarded = new URLSearchParams();
  for (const name of AUTH_FALLBACK_PARAMS) {
    const value = incoming.get(name);
    if (value !== null) forwarded.set(name, value);
  }
  const query = forwarded.toString();
  return query ? `?${query}` : "";
}

function isGetOrHead(method: string | undefined): boolean {
  const normalized = (method ?? "GET").toUpperCase();
  return normalized === "GET" || normalized === "HEAD";
}

/**
 * The app host's root is the application entry, never a second marketing page,
 * for every request method. It temporarily (never cached) sends the visitor to
 * a CONSTANT same-host destination: the dashboard entry when a session cookie
 * is present (the existing gate then applies 2FA/onboarding), otherwise the
 * sign-in page. The query string is dropped, except the auth-provider
 * fallbacks (see above). GET/HEAD get a 307; any other method gets a 303 so the
 * follow-up is a bodyless GET and nothing is replayed.
 */
function resolveAppRoot(pathname: string, search: string, context: HostRouteContext): HostRoute {
  if (normalizePath(pathname) !== "/") return { type: "allow" };
  const fallbackQuery = authFallbackQuery(search);
  const destination = fallbackQuery
    ? `https://${APP_HOST}/auth/callback${fallbackQuery}`
    : `https://${APP_HOST}${context.hasSessionHint ? "/home" : "/login"}`;
  return { type: "redirect", destination, status: isGetOrHead(context.method) ? 307 : 303 };
}

/**
 * Pure routing decision. `pathname` and `search` come from the parsed request
 * URL, never from a raw header, and destinations are constant origins.
 */
export function resolveHostRoute(
  hostHeader: string | null,
  pathname: string,
  search: string,
  context: HostRouteContext = {},
): HostRoute {
  const kind = classifyHost(hostHeader);

  if (kind === "www") {
    return { type: "redirect", destination: `https://${APEX_HOST}${pathname}${search}`, status: 308 };
  }

  if (kind === "apex") {
    if (isApexPublicPath(pathname)) return { type: "allow" };
    return { type: "redirect", destination: `https://${APP_HOST}${pathname}${search}`, status: 308 };
  }

  if (kind === "app") return resolveAppRoot(pathname, search, context);

  // Legacy, localhost and previews serve the combined app (marketing page at "/"
  // for signed-out visitors).
  if (kind === "legacy" || kind === "localhost" || kind === "preview") {
    return { type: "allow" };
  }

  return { type: "block" };
}

/**
 * Retired public legal URLs and their canonical replacements. Exact match
 * only. Owned by the proxy (not next.config.ts redirects) so the redirect runs
 * AFTER host gating and its response carries the security headers (HSTS, CSP).
 */
const RETIRED_LEGAL_REDIRECTS: Readonly<Record<string, string>> = {
  "/privacy-policy": "/privacy",
};

/** Canonical path for a retired legal URL, or null. */
export function retiredLegalRedirect(pathname: string): string | null {
  return RETIRED_LEGAL_REDIRECTS[pathname] ?? null;
}

/**
 * Constant canonical origin for the production host kinds, or null for hosts
 * whose origin legitimately varies (localhost, previews). Next's proxy adapter
 * requires an ABSOLUTE redirect Location (a relative value throws
 * "Invalid URL"), so same-host redirects use these constants, never the
 * incoming Host header.
 */
export function canonicalOrigin(kind: HostKind): string | null {
  if (kind === "apex") return `https://${APEX_HOST}`;
  if (kind === "app") return `https://${APP_HOST}`;
  if (kind === "legacy") return `https://${LEGACY_HOST}`;
  return null;
}

export function isAppHost(hostHeader: string | null): boolean {
  return classifyHost(hostHeader) === "app";
}
