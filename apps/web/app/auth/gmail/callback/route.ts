import { NextResponse, type NextRequest } from "next/server";
import { cookies } from "next/headers";
import {
  connectGmail,
  hasGmailReadonlyScope,
  parseGrantedGmailScopes,
  type AuthContext,
} from "@spencare/domain-application";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import { createServiceRoleSupabaseClient } from "@/lib/supabase/service";
import { deliverNotification } from "@/lib/notifications/engine";

/** Cookie that carries the CSRF state and redirect URI from initiation. */
const STATE_COOKIE = "spenmate_gmail_oauth_state";

const GOOGLE_TOKEN_ENDPOINT = "https://oauth2.googleapis.com/token";
const GOOGLE_USERINFO_ENDPOINT = "https://www.googleapis.com/oauth2/v2/userinfo";

interface StateCookie {
  state: string;
  redirectUri: string;
}

function errorRedirect(request: NextRequest, reason: string): NextResponse {
  const url = request.nextUrl.clone();
  url.pathname = "/settings/integrations";
  url.search = `?gmailError=${encodeURIComponent(reason)}`;
  return NextResponse.redirect(url);
}

/**
 * Google OAuth callback for Gmail read-only connection.
 *
 * Security requirements implemented here:
 * - Production environment is denied before any state is read.
 * - State cookie validated before any Google API call.
 * - State cookie cleared with matching path — prevents replay regardless of outcome.
 * - Supabase session verified independently (never trusts client-supplied userId).
 * - Redirect URI read from the state cookie — not the current request URL.
 * - No token value appears in any redirect URL, HTML, or log entry.
 * - Code exchange errors redirect to the integrations page with a safe error code.
 */
export async function GET(request: NextRequest): Promise<NextResponse> {
  // Defense-in-depth production gate: the upstream beginGmailConnectAction is
  // the primary control (it refuses to generate a state cookie in production),
  // but mirror the check here so the callback itself is also fail-closed.
  const vercelEnv = process.env.VERCEL_ENV;
  const isProduction =
    vercelEnv !== undefined ? vercelEnv === "production" : process.env.NODE_ENV === "production";
  if (isProduction) {
    return errorRedirect(request, "feature_unavailable");
  }

  const jar = await cookies();
  const rawStateCookie = jar.get(STATE_COOKIE)?.value ?? null;

  // Clear state cookie with matching path — delete must specify the same path
  // as the set call (path: "/auth/gmail") or the browser treats them as different
  // cookies and the original persists for its full 10-minute lifetime.
  jar.delete({ name: STATE_COOKIE, path: "/auth/gmail" });

  // 1. Validate CSRF state before touching anything else.
  const { searchParams } = request.nextUrl;
  const receivedState = searchParams.get("state");
  const code = searchParams.get("code");
  const oauthError = searchParams.get("error");

  if (!rawStateCookie) {
    return errorRedirect(request, "session_expired");
  }

  let stateCookieData: StateCookie;
  try {
    stateCookieData = JSON.parse(rawStateCookie) as StateCookie;
  } catch {
    return errorRedirect(request, "session_expired");
  }

  if (!receivedState || receivedState !== stateCookieData.state) {
    return errorRedirect(request, "state_mismatch");
  }

  // 2. Handle explicit OAuth denial or errors from Google.
  if (oauthError) {
    if (oauthError === "access_denied") return errorRedirect(request, "access_denied");
    return errorRedirect(request, "oauth_error");
  }

  if (!code) {
    return errorRedirect(request, "missing_code");
  }

  // 3. Verify the authenticated Spenmate session (independent of OAuth state).
  const supabase = await createServerSupabaseClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return NextResponse.redirect(
      new URL("/login?gmailError=session_expired", request.nextUrl.origin),
    );
  }

  // 4. Exchange authorization code for tokens using the redirect URI from the cookie.
  const clientId = process.env.GMAIL_OAUTH_CLIENT_ID;
  const clientSecret = process.env.GMAIL_OAUTH_CLIENT_SECRET;
  if (!clientId || !clientSecret) {
    console.error("[gmail/callback] GMAIL_OAUTH_CLIENT_ID or GMAIL_OAUTH_CLIENT_SECRET not configured.");
    return errorRedirect(request, "configuration_error");
  }

  let refreshToken: string;
  let accessToken: string;
  let grantedScopes: string[];
  try {
    const tokenResponse = await fetch(GOOGLE_TOKEN_ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        code,
        client_id: clientId,
        client_secret: clientSecret,
        redirect_uri: stateCookieData.redirectUri,
        grant_type: "authorization_code",
      }).toString(),
      signal: AbortSignal.timeout(15_000),
    });

    if (!tokenResponse.ok) {
      const body = await tokenResponse.json().catch(() => ({})) as Record<string, unknown>;
      const googleError = body?.error as string | undefined;
      console.warn("[gmail/callback] token exchange failed:", tokenResponse.status, googleError ?? "unknown");
      if (googleError === "invalid_grant") return errorRedirect(request, "code_expired");
      return errorRedirect(request, "token_exchange_failed");
    }

    const tokenData = await tokenResponse.json() as Record<string, unknown>;
    const rawRefreshToken = tokenData?.refresh_token;
    const rawAccessToken = tokenData?.access_token;
    const grantedScope = typeof tokenData?.scope === "string" ? tokenData.scope : null;

    if (typeof rawRefreshToken !== "string" || !rawRefreshToken) {
      // No refresh token: user may have already authorized once and
      // Google did not re-issue one. Caller should use prompt=consent.
      return errorRedirect(request, "no_refresh_token");
    }
    if (typeof rawAccessToken !== "string" || !rawAccessToken) {
      return errorRedirect(request, "token_exchange_failed");
    }
    // Google's granular consent lets the user decline individual scopes.
    // A connection without gmail.readonly cannot do anything useful and
    // must not be stored as if read access had been granted.
    if (!hasGmailReadonlyScope(grantedScope)) {
      return errorRedirect(request, "gmail_scope_missing");
    }

    refreshToken = rawRefreshToken;
    accessToken = rawAccessToken;
    grantedScopes = parseGrantedGmailScopes(grantedScope);
  } catch (err) {
    console.warn("[gmail/callback] token exchange network error:", err instanceof Error ? err.message : "unknown");
    return errorRedirect(request, "token_exchange_failed");
  }

  // 5. Resolve Google identity — validate that this is a real Google account.
  let googleEmail: string;
  try {
    const userInfoResponse = await fetch(GOOGLE_USERINFO_ENDPOINT, {
      headers: { Authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(10_000),
    });
    if (!userInfoResponse.ok) {
      return errorRedirect(request, "identity_verification_failed");
    }
    const userInfo = await userInfoResponse.json() as Record<string, unknown>;
    const email = userInfo?.email;
    if (typeof email !== "string" || !email) {
      return errorRedirect(request, "identity_verification_failed");
    }
    googleEmail = email;
  } catch (err) {
    console.warn("[gmail/callback] userinfo fetch error:", err instanceof Error ? err.message : "unknown");
    return errorRedirect(request, "identity_verification_failed");
  }

  // 6. Encrypt and persist the connection via the application layer.
  const ctx: AuthContext = {
    userId: user.id,
    email: user.email ?? "",
    supabase,
    serviceRoleSupabase: createServiceRoleSupabaseClient(),
  };

  try {
    await connectGmail(ctx, { googleEmail, refreshToken, grantedScopes });
  } catch (err) {
    const message = err instanceof Error ? err.message : "unknown";
    const code = (err as Record<string, unknown>)?.code;
    const details = (err as Record<string, unknown>)?.details;
    const hint = (err as Record<string, unknown>)?.hint;
    console.error("[gmail/callback] connectGmail failed:", { message, code, details, hint });
    if (message.includes("Gmail read-only scope was not granted")) {
      return errorRedirect(request, "gmail_scope_missing");
    }
    return errorRedirect(request, "storage_failed");
  }

  // 7. Deliver in-app notification.
  try {
    const serviceRoleSupabase = createServiceRoleSupabaseClient();
    await deliverNotification(serviceRoleSupabase, {
      userId: user.id,
      userEmail: user.email ?? "",
      eventType: "GMAIL_CONNECTED",
      severity: "info",
      category: "security",
      financialContext: {},
      actionUrl: "/settings/integrations",
      dedupeKey: `gmail_connected:${user.id}:${new Date().toISOString().slice(0, 10)}`,
    });
  } catch (err) {
    // Non-fatal: a notification failure must not block the successful connection.
    console.warn("[gmail/callback] notification delivery failed:", err instanceof Error ? err.message : "unknown");
  }

  // 8. Redirect to the integrations page with success indicator.
  const destination = new URL("/settings/integrations", request.nextUrl.origin);
  destination.searchParams.set("gmailConnected", "1");
  return NextResponse.redirect(destination);
}
