import { NextResponse, type NextRequest } from "next/server";
import { updateSession } from "@/lib/supabase/middleware";
import { applySecurityHeaders } from "@/lib/security-headers";
import { canonicalOrigin, classifyHost, isAppHost, resolveHostRoute, retiredLegalRedirect } from "@/lib/hosts";
import { hasSupabaseSessionCookie } from "@/lib/session-hint";

/**
 * Next.js 16 renamed the `middleware` file convention to `proxy`; the
 * session implementation stays in lib/supabase/middleware.ts.
 *
 * Host routing runs FIRST so that requests belonging to another canonical
 * host never touch Supabase or the authenticated app. Host-routing redirect
 * targets are constants from lib/hosts.ts; the incoming Host header is only
 * classified, never interpolated into a URL. (The one same-host redirect below,
 * the retired legal URL, reuses the request origin only for localhost/previews.)
 *
 * Security headers are applied to every outcome (redirect, block,
 * pass-through), preserving the Phase 21 behavior.
 */
export async function proxy(request: NextRequest) {
  // Host header in production; nextUrl.host covers runtimes (and tests) that
  // don't materialize Host. X-Forwarded-Host is deliberately never consulted.
  const host = request.headers.get("host") ?? request.nextUrl.host;
  const route = resolveHostRoute(host, request.nextUrl.pathname, request.nextUrl.search, {
    method: request.method,
    // Routing hint for the app root only (see lib/session-hint.ts); not auth.
    hasSessionHint: hasSupabaseSessionCookie(request.cookies.getAll()),
  });

  if (route.type === "block") {
    return applySecurityHeaders(new NextResponse("Not found", { status: 404 }));
  }

  if (route.type === "redirect") {
    const redirect = NextResponse.redirect(route.destination, route.status);
    // Only the 308s (www -> apex, apex -> app) are permanent. A temporary
    // redirect (307/303) can depend on request state (the app root chooses
    // /home vs /login from the session-cookie hint): never let a shared cache
    // store it.
    if (route.status !== 308) redirect.headers.set("Cache-Control", "no-store");
    if (isAppHost(host)) redirect.headers.set("X-Robots-Tag", "noindex, nofollow");
    return applySecurityHeaders(redirect);
  }

  // Retired legal URL -> canonical, on the same (already allowed) host. Next
  // requires an absolute Location here, so production hosts use a constant
  // canonical origin (no request header can influence the destination);
  // localhost/preview hosts fall back to the request origin. Placed after host
  // gating so unknown hosts are still blocked, and before the session
  // pipeline because it is a public, static redirect.
  const canonicalLegalPath = retiredLegalRedirect(request.nextUrl.pathname);
  if (canonicalLegalPath) {
    const origin = canonicalOrigin(classifyHost(host)) ?? request.nextUrl.origin;
    const redirect = NextResponse.redirect(`${origin}${canonicalLegalPath}${request.nextUrl.search}`, 308);
    if (isAppHost(host)) redirect.headers.set("X-Robots-Tag", "noindex, nofollow");
    return applySecurityHeaders(redirect);
  }

  const response = await updateSession(request);
  // Authenticated app responses are never indexed. The legacy host is left
  // unchanged during migration.
  if (isAppHost(host)) response.headers.set("X-Robots-Tag", "noindex, nofollow");
  return applySecurityHeaders(response);
}

export const config = {
  matcher: [
    /*
     * Match every request except static assets/images/favicon, so the
     * session cookie is refreshed on every navigation without doing
     * unnecessary work on asset requests.
     */
    "/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|webp)$).*)",
  ],
};
