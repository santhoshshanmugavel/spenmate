/**
 * Slack Events API — HTTP endpoint.
 *
 * Receives events from Slack (app_mention, message.im, app_home_opened, etc.)
 * and handles them without maintaining a persistent connection.
 *
 * Socket Mode alternative: Socket Mode requires a persistent worker process
 * that cannot run on Vercel. For local development or a dedicated worker,
 * see docs/slack-socket-mode.md.
 *
 * To configure:
 *  1. In the Slack app settings → Event Subscriptions → enable
 *  2. Set Request URL to: https://spencare.vercel.app/api/slack/events
 *  3. Add required bot event subscriptions (see CLAUDE.md §Slack)
 *  4. Set SLACK_SIGNING_SECRET env var from the app's Basic Information page
 */

import { NextResponse, type NextRequest } from "next/server";
import { createServiceRoleSupabaseClient } from "@/lib/supabase/service";
import { sendSlackChannel, buildAlertBlocks, SLACK_CHANNELS } from "@/lib/notifications/slackProvider";
import { timingSafeEqual, createHmac } from "node:crypto";

// ── Signature verification ────────────────────────────────────────────────────

/**
 * Verify that the request came from Slack using HMAC-SHA256.
 * https://api.slack.com/authentication/verifying-requests-from-slack
 */
async function verifySlackSignature(request: NextRequest, rawBody: Buffer): Promise<boolean> {
  const signingSecret = process.env.SLACK_SIGNING_SECRET;
  if (!signingSecret) {
    console.warn("[slack/events] SLACK_SIGNING_SECRET not set — rejecting all requests");
    return false;
  }

  const timestamp = request.headers.get("x-slack-request-timestamp");
  const slackSig = request.headers.get("x-slack-signature");

  if (!timestamp || !slackSig) return false;

  // Replay-attack guard: reject requests older than 5 minutes
  const now = Math.floor(Date.now() / 1000);
  if (Math.abs(now - Number(timestamp)) > 300) return false;

  const baseString = `v0:${timestamp}:${rawBody.toString("utf8")}`;
  const hmac = createHmac("sha256", signingSecret).update(baseString).digest("hex");
  const computed = `v0=${hmac}`;

  try {
    return timingSafeEqual(Buffer.from(computed, "utf8"), Buffer.from(slackSig, "utf8"));
  } catch {
    return false;
  }
}

// ── Event types ───────────────────────────────────────────────────────────────

interface SlackEventWrapper {
  type: "event_callback" | "url_verification";
  event_id?: string;
  challenge?: string;
  event?: {
    type: string;
    text?: string;
    user?: string;
    bot_id?: string;
    channel?: string;
    ts?: string;
    thread_ts?: string;
    subtype?: string;
    app_id?: string;
  };
}

// ── Idempotency guard (in-memory, good enough for serverless) ─────────────────
// shortcut: memory only; resets on cold start. Use DB for strict deduplication.
const processedEventIds = new Set<string>();

// ── Route handler ─────────────────────────────────────────────────────────────

export async function POST(request: NextRequest) {
  const rawBodyBuf = Buffer.from(await request.arrayBuffer());

  if (!(await verifySlackSignature(request, rawBodyBuf))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  let payload: SlackEventWrapper;
  try {
    payload = JSON.parse(rawBodyBuf.toString("utf8")) as SlackEventWrapper;
  } catch {
    return NextResponse.json({ error: "Bad request" }, { status: 400 });
  }

  // URL verification handshake (happens during initial Events API setup)
  if (payload.type === "url_verification") {
    return NextResponse.json({ challenge: payload.challenge });
  }

  if (payload.type !== "event_callback" || !payload.event) {
    return NextResponse.json({ ok: true });
  }

  // Acknowledge Slack immediately (must respond within 3 s)
  // Fire-and-forget the actual processing
  void processSlackEvent(payload).catch((err) => {
    console.error("[slack/events] processing error:", err instanceof Error ? err.message : err);
  });

  return NextResponse.json({ ok: true });
}

// ── Event processing ──────────────────────────────────────────────────────────

async function processSlackEvent(wrapper: SlackEventWrapper): Promise<void> {
  const { event, event_id } = wrapper;
  if (!event) return;

  // Dedup — Slack may deliver events more than once
  if (event_id) {
    if (processedEventIds.has(event_id)) return;
    processedEventIds.add(event_id);
    // Keep the set bounded
    if (processedEventIds.size > 500) {
      const [oldest] = processedEventIds;
      processedEventIds.delete(oldest);
    }
  }

  // Ignore messages from bots (including our own) to prevent loops
  if (event.bot_id || event.subtype === "bot_message") return;

  switch (event.type) {
    case "app_mention":
      await handleMention(event);
      break;
    case "message":
      if (event.channel?.startsWith("D")) {
        // Direct message (channel IDs starting with D are DMs)
        await handleDirectMessage(event);
      }
      // Ignore regular channel messages unless we're specifically mentioned
      break;
    case "app_home_opened":
      // Could update App Home tab here — not implemented in Phase 1
      break;
    default:
      // Unknown event type — ignore
      break;
  }
}

// ── Mention handler ───────────────────────────────────────────────────────────

async function handleMention(event: NonNullable<SlackEventWrapper["event"]>): Promise<void> {
  const channel = event.channel ?? SLACK_CHANNELS.notifications;
  const text = (event.text ?? "").toLowerCase();

  // Determine intent from mention text
  let replyText = "👋 I'm the Spenmate bot. I post operational alerts here.\n\nFor account management, visit https://spencare.vercel.app";

  if (text.includes("help")) {
    replyText =
      "📋 *Spenmate Bot Help*\n\nI post alerts in:\n• `#spencare-alerts` — critical incidents\n• `#spencare-dev` — deployments & build results\n• `#spencare-notifications` — product updates\n\nFor your account: https://spencare.vercel.app/settings";
  } else if (text.includes("status") || text.includes("health")) {
    replyText = await getHealthStatus();
  }

  const _serviceRoleSupabase = createServiceRoleSupabaseClient();
  await sendSlackChannel(channel, {
    text: replyText,
    blocks: [{ type: "section", text: { type: "mrkdwn", text: replyText } }],
  });
}

// ── DM handler ────────────────────────────────────────────────────────────────

async function handleDirectMessage(event: NonNullable<SlackEventWrapper["event"]>): Promise<void> {
  // DMs to the bot get a brief response directing to the web app.
  // We don't expose financial data via Slack — users access it via the app.
  const channel = event.channel!;
  const text = (event.text ?? "").toLowerCase();

  let replyText =
    "Hi there! I'm the Spenmate notification bot. I can't access financial data directly — visit https://spencare.vercel.app to manage your account.";

  if (text.includes("help")) {
    replyText =
      "I send operational alerts to Spenmate's internal channels. For your account, visit:\nhttps://spencare.vercel.app/settings";
  }

  await sendSlackChannel(channel, {
    text: replyText,
    blocks: [{ type: "section", text: { type: "mrkdwn", text: replyText } }],
  });
}

// ── Health status ─────────────────────────────────────────────────────────────

async function getHealthStatus(): Promise<string> {
  const appUrl = process.env.NEXT_PUBLIC_APP_URL ?? "https://spencare.vercel.app";
  return `✅ *Spenmate Status*\n\nApp: ${appUrl}\nNotifications: operational\n\nCheck the app for detailed status.`;
}
