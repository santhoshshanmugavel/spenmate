import { NextResponse } from "next/server";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import { createServiceRoleSupabaseClient } from "@/lib/supabase/service";
import { getChannelConnectionMetadata } from "@spencare/domain-infra";
import type { SlackMetadata } from "@spencare/domain-infra";
import { sendCustomerSlackDm } from "@/lib/notifications/slackProvider";

export async function POST() {
  const supabase = await createServerSupabaseClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const encKey = process.env.CHANNEL_ENCRYPTION_KEY;
  if (!encKey) return NextResponse.json({ error: "Service unavailable" }, { status: 503 });

  const meta = await getChannelConnectionMetadata<SlackMetadata>(
    createServiceRoleSupabaseClient(),
    user.id,
    "slack",
    encKey,
  );

  if (!meta?.installer_user_id || !meta?.bot_token) {
    return NextResponse.json({ error: "Slack not connected" }, { status: 400 });
  }

  const result = await sendCustomerSlackDm(meta.bot_token, meta.installer_user_id, {
    text: "Spencare test notification: Your Slack connection is working!",
  });

  if (!result.ok) {
    return NextResponse.json({ error: result.error ?? "Delivery failed" }, { status: 502 });
  }

  return NextResponse.json({ ok: true });
}
