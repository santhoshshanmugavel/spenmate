import { NextResponse, type NextRequest } from "next/server";
import { createHmac, timingSafeEqual } from "node:crypto";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import { createServiceRoleSupabaseClient } from "@/lib/supabase/service";
import { saveChannelConnection } from "@spencare/domain-infra";

function verifyState(state: string, keyHex: string): string | null {
  const dotIdx = state.lastIndexOf(".");
  if (dotIdx < 0) return null;

  const payloadB64 = state.slice(0, dotIdx);
  const sig = state.slice(dotIdx + 1);

  let payload: string;
  try {
    payload = Buffer.from(payloadB64, "base64url").toString("utf8");
  } catch {
    return null;
  }

  const expectedSig = createHmac("sha256", Buffer.from(keyHex, "hex"))
    .update(payload)
    .digest("hex");

  try {
    if (!timingSafeEqual(Buffer.from(sig, "hex"), Buffer.from(expectedSig, "hex"))) return null;
  } catch {
    return null;
  }

  const colonIdx = payload.lastIndexOf(":");
  if (colonIdx < 0) return null;
  const userId = payload.slice(0, colonIdx);
  const expiresAt = parseInt(payload.slice(colonIdx + 1), 10);

  if (!userId || isNaN(expiresAt) || Math.floor(Date.now() / 1000) > expiresAt) return null;

  return userId;
}

interface SlackOAuthResponse {
  ok: boolean;
  /** Bot token (xoxb-) installed to the workspace */
  access_token?: string;
  /** Bot's own Slack user ID */
  bot_user_id?: string;
  authed_user?: { id: string };
  team?: { id: string; name: string };
  error?: string;
}

export async function GET(request: NextRequest) {
  const appUrl = process.env.NEXT_PUBLIC_APP_URL ?? "https://spencare.vercel.app";
  const encKey = process.env.CHANNEL_ENCRYPTION_KEY;
  const clientId = process.env.SLACK_CLIENT_ID;
  const clientSecret = process.env.SLACK_CLIENT_SECRET;
  const redirectUri = process.env.SLACK_REDIRECT_URI;

  const failUrl = `${appUrl}/settings/notifications?slackError=1`;

  if (!encKey || !clientId || !clientSecret || !redirectUri) {
    return NextResponse.redirect(failUrl);
  }

  const { searchParams } = request.nextUrl;
  const code = searchParams.get("code");
  const state = searchParams.get("state");
  const oauthError = searchParams.get("error");

  if (oauthError || !code || !state) {
    return NextResponse.redirect(failUrl);
  }

  const stateUserId = verifyState(state, encKey);
  if (!stateUserId) {
    return NextResponse.redirect(failUrl);
  }

  const supabase = await createServerSupabaseClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user || user.id !== stateUserId) {
    return NextResponse.redirect(failUrl);
  }

  const tokenRes = await fetch("https://slack.com/api/oauth.v2.access", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, code, redirect_uri: redirectUri }),
  });

  const tokenData = (await tokenRes.json()) as SlackOAuthResponse;

  if (!tokenData.ok || !tokenData.access_token || !tokenData.authed_user?.id || !tokenData.team) {
    return NextResponse.redirect(failUrl);
  }

  const metadata = {
    bot_token: tokenData.access_token,
    team_id: tokenData.team.id,
    team_name: tokenData.team.name,
    bot_user_id: tokenData.bot_user_id ?? "",
    installer_user_id: tokenData.authed_user.id,
  };

  try {
    await saveChannelConnection(
      createServiceRoleSupabaseClient(),
      user.id,
      "slack",
      metadata,
      tokenData.team.name,
      encKey,
    );
  } catch (err) {
    console.error("[slack/callback] saveChannelConnection failed:", err instanceof Error ? err.message : err);
    return NextResponse.redirect(failUrl);
  }

  return NextResponse.redirect(`${appUrl}/settings/notifications?slackConnected=1`);
}
