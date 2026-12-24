import { appBaseUrl } from "@/lib/app-url";
import { NextResponse } from "next/server";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import { sendNotificationEmail } from "@/lib/notifications/emailProvider";

export async function POST() {
  const supabase = await createServerSupabaseClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const email = user.email;
  if (!email) return NextResponse.json({ error: "No email address on account" }, { status: 422 });

  if (process.env.EMAIL_CHANNEL_ENABLED !== "true") {
    return NextResponse.json({ error: "Email delivery is not enabled" }, { status: 503 });
  }

  if (!process.env.RESEND_API_KEY) {
    return NextResponse.json({ error: "Email delivery is not configured yet" }, { status: 503 });
  }

  const fromEmail = process.env.NOTIFICATION_FROM_EMAIL ?? "santhosh@spenmate.com";
  const maskedEmail = email.replace(/^(.).*@/, "$1***@");
  console.log("[email/test] sending to:", maskedEmail, "from:", fromEmail);

  const result = await sendNotificationEmail({
    to: email,
    title: "Spenmate email notifications are working",
    body: "This is a test from Spenmate. You'll receive important financial updates here when something needs your attention.",
    actionUrl: `${appBaseUrl()}/settings/notifications`,
  });

  if (!result.ok) {
    console.error("[email/test] delivery failed:", result.error);
    const status = result.error?.includes("API key") ? 503
      : result.error?.includes("domain") || result.error?.includes("sender") || result.error?.includes("authorized") ? 422
      : 502;
    return NextResponse.json({ error: result.error ?? "Delivery failed" }, { status });
  }

  console.log("[email/test] accepted by provider, messageId:", result.messageId);
  return NextResponse.json({ ok: true, messageId: result.messageId });
}
