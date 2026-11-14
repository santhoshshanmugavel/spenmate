import { NextResponse } from "next/server";
import { createHmac } from "node:crypto";
import { createServerSupabaseClient } from "@/lib/supabase/server";

function buildState(userId: string, keyHex: string): string {
  const expiresAt = Math.floor(Date.now() / 1000) + 600; // 10 min
  const payload = `${userId}:${expiresAt}`;
  const sig = createHmac("sha256", Buffer.from(keyHex, "hex")).update(payload).digest("hex");
  return Buffer.from(payload).toString("base64url") + "." + sig;
}

export async function GET() {
  const clientId = process.env.SLACK_CLIENT_ID;
  const redirectUri = process.env.SLACK_REDIRECT_URI;
  const encKey = process.env.CHANNEL_ENCRYPTION_KEY;

  if (!clientId || !redirectUri || !encKey) {
    return NextResponse.json({ error: "Slack OAuth is not configured" }, { status: 503 });
  }

  const supabase = await createServerSupabaseClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const state = buildState(user.id, encKey);

  const url = new URL("https://slack.com/oauth/v2/authorize");
  url.searchParams.set("client_id", clientId);
  url.searchParams.set("scope", "chat:write,im:write");
  url.searchParams.set("user_scope", "identity.basic");
  url.searchParams.set("redirect_uri", redirectUri);
  url.searchParams.set("state", state);

  return NextResponse.redirect(url.toString());
}
