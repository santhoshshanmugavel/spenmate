/**
 * Host-aware routing for the approved Spenmate domain architecture.
 *
 *   spenmate.com        public marketing + legal
 *   www.spenmate.com     permanent redirect to the apex
 *   app.spenmate.com     authenticated application + machine endpoints
 *   spencare.vercel.app  legacy host, deliberately unchanged during migration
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
  return first.replace(/:\d+$/, "").replace(/\.$/, "");
}

export function classifyHost(hostHeader: string | null): HostKind {
  const host = parseHost(hostHeader);
  if (host === APEX_HOST) return "apex";
  if (host === WWW_HOST) return "www";
  if (host === APP_HOST) return "app";
  if (host === LEGACY_HOST) return "legacy";
  if (
    host === "localhost" ||
    host === "127.0.0.1" ||
    host === "[::1]" ||
    host.endsWith(".localhost") ||
    /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host)
  ) {
    return "localhost";
  }
  // Any other Vercel deployment hostname keeps working (previews). Exact
  // legacy host was matched above.
  if (host.endsWith(".vercel.app")) return "preview";
  return "unknown";
}

/** Paths the public apex may serve. Everything else moves to the app host. */
const APEX_PUBLIC_PATHS = new Set([
  "/",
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
  | { type: "redirect"; destination: string; status: 308 }
  | { type: "block" };

/**
 * Pure routing decision. `pathname` and `search` come from the parsed request
 * URL, never from a raw header, and destinations are constant origins.
 */
export function resolveHostRoute(
  hostHeader: string | null,
  pathname: string,
  search: string,
): HostRoute {
  const kind = classifyHost(hostHeader);

  if (kind === "www") {
    return { type: "redirect", destination: `https://${APEX_HOST}${pathname}${search}`, status: 308 };
  }

  if (kind === "apex") {
    if (isApexPublicPath(pathname)) return { type: "allow" };
    return { type: "redirect", destination: `https://${APP_HOST}${pathname}${search}`, status: 308 };
  }

  if (kind === "app" || kind === "legacy" || kind === "localhost" || kind === "preview") {
    return { type: "allow" };
  }

  return { type: "block" };
}

export function isAppHost(hostHeader: string | null): boolean {
  return classifyHost(hostHeader) === "app";
}
