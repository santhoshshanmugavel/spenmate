/**
 * Routing HINT: does the request carry a Supabase auth-session cookie?
 *
 * This is NEVER an authentication or authorization decision. It only chooses
 * which of two public, same-origin destinations the app host's root ("/")
 * redirects to (the dashboard entry vs. the sign-in page) so that returning
 * users take one hop and first-time visitors land on a clean `/login` URL.
 * Every destination still runs the full session gate (`updateSession`:
 * getUser() validation, 2FA, onboarding), so a wrong hint in either direction
 * costs at most one extra redirect and never exposes anything:
 *   - hint true but session invalid/expired  -> /home bounces to /login
 *   - hint false but session valid           -> /login bounces to /home
 *
 * Cookie names come from @supabase/ssr: `sb-<project-ref>-auth-token`, chunked
 * as `.0`, `.1`, ... when large. The PKCE verifier cookies
 * (`...-auth-token-code-verifier`, `...-flow-<id>-code-verifier`, ...) are NOT
 * a session and must not match. A test pins this pattern against the real
 * library so a naming change is caught instead of silently degrading.
 */
const SUPABASE_SESSION_COOKIE = /^sb-[a-z0-9-]+-auth-token(?:\.\d+)?$/i;

export function hasSupabaseSessionCookie(cookies: ReadonlyArray<{ name: string }>): boolean {
  return cookies.some((cookie) => SUPABASE_SESSION_COOKIE.test(cookie.name));
}
