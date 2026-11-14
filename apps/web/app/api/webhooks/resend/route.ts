/**
 * Resend delivery webhook — receives email lifecycle events from Resend
 * and updates notification_deliveries accordingly.
 *
 * Resend uses Svix for webhook delivery + signing.
 * Verification: https://resend.com/docs/dashboard/webhooks/introduction
 *
 * Events handled:
 *   email.sent           → pending → pending (Resend accepted it, not yet delivered)
 *   email.delivered      → pending → delivered
 *   email.delivery_delayed → pending → pending (keep retrying)
 *   email.bounced        → pending → failed
 *   email.complained     → pending → failed
 *   email.failed         → pending → failed
 *
 * Setup:
 *   1. In the Resend dashboard → Webhooks → Add endpoint
 *   2. URL: https://spencare.vercel.app/api/webhooks/resend
 *   3. Select the events above
 *   4. Copy the Signing Secret → set RESEND_WEBHOOK_SECRET env var
 */

import { NextResponse, type NextRequest } from "next/server";
import { createServiceRoleSupabaseClient } from "@/lib/supabase/service";
import { updateNotificationDeliveryByProviderMessageId } from "@spencare/domain-infra";
import type { DeliveryStatus } from "@spencare/domain-infra";
import { createHmac, timingSafeEqual } from "node:crypto";

// ── Svix signature verification ───────────────────────────────────────────────
// Resend uses Svix; the signing format is documented at:
// https://docs.svix.com/receiving/verifying-payloads/how-manual

function verifySvixSignature(
  rawBody: Buffer,
  headers: { msgId?: string | null; timestamp?: string | null; signature?: string | null },
  secret: string,
): boolean {
  const { msgId, timestamp, signature } = headers;
  if (!msgId || !timestamp || !signature) return false;

  // Replay guard: reject events older than 5 minutes
  const now = Math.floor(Date.now() / 1000);
  if (Math.abs(now - Number(timestamp)) > 300) return false;

  // Svix signs: "msg_id.timestamp.body"
  const toSign = `${msgId}.${timestamp}.${rawBody.toString("utf8")}`;

  // Secret may be base64-prefixed "whsec_<base64>" or raw
  const keyBytes = secret.startsWith("whsec_")
    ? Buffer.from(secret.slice("whsec_".length), "base64")
    : Buffer.from(secret, "utf8");

  const computedHmac = createHmac("sha256", keyBytes).update(toSign).digest("base64");
  const computedSig = `v1,${computedHmac}`;

  // Svix sends multiple signatures space-separated; each is "v1,<base64>"
  const sentSigs = signature.split(" ").map((s) => s.trim()).filter(Boolean);
  return sentSigs.some((sig) => {
    try {
      return timingSafeEqual(Buffer.from(sig, "utf8"), Buffer.from(computedSig, "utf8"));
    } catch {
      return false;
    }
  });
}

// ── Event payload types ───────────────────────────────────────────────────────

interface ResendEmailEvent {
  type:
    | "email.sent"
    | "email.delivered"
    | "email.delivery_delayed"
    | "email.bounced"
    | "email.complained"
    | "email.failed";
  data: {
    email_id: string;
    to?: string[];
    subject?: string;
    bounce?: { message?: string };
    error?: { code?: string; message?: string };
  };
}

// ── Route handler ─────────────────────────────────────────────────────────────

export async function POST(request: NextRequest) {
  const webhookSecret = process.env.RESEND_WEBHOOK_SECRET;

  if (!webhookSecret) {
    console.error("[webhooks/resend] RESEND_WEBHOOK_SECRET is not set — rejecting request");
    return NextResponse.json({ error: "Service unavailable" }, { status: 503 });
  }

  const rawBodyBuf = Buffer.from(await request.arrayBuffer());

  const valid = verifySvixSignature(rawBodyBuf, {
    msgId: request.headers.get("svix-id"),
    timestamp: request.headers.get("svix-timestamp"),
    signature: request.headers.get("svix-signature"),
  }, webhookSecret);

  if (!valid) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  let event: ResendEmailEvent;
  try {
    event = JSON.parse(rawBodyBuf.toString("utf8")) as ResendEmailEvent;
  } catch {
    return NextResponse.json({ error: "Bad request" }, { status: 400 });
  }

  await handleResendEvent(event);

  return NextResponse.json({ ok: true });
}

// ── Event processing ──────────────────────────────────────────────────────────

async function handleResendEvent(event: ResendEmailEvent): Promise<void> {
  const emailId = event.data?.email_id;
  if (!emailId) return;

  let status: DeliveryStatus;
  let errorCode: string | undefined;

  switch (event.type) {
    case "email.sent":
      // Resend accepted it — still "pending" until actually delivered
      return; // No DB update needed; it's already in pending state

    case "email.delivered":
      status = "delivered";
      break;

    case "email.delivery_delayed":
      // Still in transit — keep as pending; Resend will retry
      return;

    case "email.bounced":
      status = "failed";
      errorCode = event.data.bounce?.message ?? "bounced";
      break;

    case "email.complained":
      status = "failed";
      errorCode = "spam_complaint";
      break;

    case "email.failed":
      status = "failed";
      errorCode = event.data.error?.code ?? event.data.error?.message ?? "failed";
      break;

    default:
      return; // Unknown event type — ignore
  }

  try {
    const supabase = createServiceRoleSupabaseClient();
    const updated = await updateNotificationDeliveryByProviderMessageId(
      supabase,
      emailId,
      "email",
      { status, errorCode },
    );

    if (!updated) {
      // The email wasn't sent through the notification system (e.g. a test send)
      // — that's fine, just log at debug level
      console.log(`[webhooks/resend] no matching delivery row for email_id=${emailId} event=${event.type}`);
    }
  } catch (err) {
    // Log and return 200 so Resend doesn't retry infinitely for a DB issue
    console.error("[webhooks/resend] DB update failed:", err instanceof Error ? err.message : err);
  }
}
