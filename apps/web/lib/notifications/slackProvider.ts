/**
 * Slack provider — outbound messages via Slack Web API.
 *
 * Two delivery modes:
 *   sendSlackChannel()  — post to a named internal channel (ops alerts, deploys)
 *   sendSlackDm()       — post to a Slack user ID (requires users:read + im:write)
 *
 * Both are thin wrappers around the official @slack/web-api WebClient.
 * Business logic lives in the caller (engine.ts or cron routes) — not here.
 *
 * Socket Mode note: Vercel is a serverless platform; Socket Mode requires a
 * persistent process. For production we use the Slack Events API (HTTP webhook)
 * instead. See apps/web/app/api/slack/events/route.ts for inbound handling.
 * A Socket Mode worker is documented in docs/slack-socket-mode.md for local dev.
 */

import { WebClient, type ChatPostMessageArguments } from "@slack/web-api";

// ── Shared channels ────────────────────────────────────────────────────────────

export const SLACK_CHANNELS = {
  alerts: "#spencare-alerts",
  dev: "#spencare-dev",
  notifications: "#spencare-notifications",
} as const;

export type SlackAlertChannel = (typeof SLACK_CHANNELS)[keyof typeof SLACK_CHANNELS];

// ── Types ──────────────────────────────────────────────────────────────────────

export interface SlackDeliveryResult {
  ok: boolean;
  messageTs?: string; // Slack's message timestamp (used as message ID)
  error?: string;
}

export interface SlackBlock {
  type: string;
  [key: string]: unknown;
}

export interface SlackMessageOptions {
  channel: string;
  text: string; // Fallback text for notifications / accessibility
  blocks?: SlackBlock[];
  iconEmoji?: string;
  username?: string;
}

// ── Client factory (lazy singleton per token) ──────────────────────────────────

let _client: WebClient | null = null;

function getClient(): WebClient {
  if (!_client) {
    const token = process.env.SLACK_BOT_TOKEN;
    if (!token) throw new Error("SLACK_BOT_TOKEN is not configured.");
    _client = new WebClient(token, {
      // Vercel serverless: no keep-alive needed; default retries are fine
      retryConfig: { retries: 2 },
    });
  }
  return _client;
}

// ── Low-level send ─────────────────────────────────────────────────────────────

async function post(opts: ChatPostMessageArguments): Promise<SlackDeliveryResult> {
  try {
    const res = await getClient().chat.postMessage(opts);
    if (!res.ok) {
      return { ok: false, error: res.error ?? "Slack API error" };
    }
    return { ok: true, messageTs: typeof res.ts === "string" ? res.ts : undefined };
  } catch (e) {
    const msg = e instanceof Error ? e.message : "Unknown error";
    // token_revoked / not_in_channel should surface; network blips should not crash
    console.warn("[slack] post failed:", msg);
    return { ok: false, error: msg };
  }
}

// ── Public API ─────────────────────────────────────────────────────────────────

/**
 * Post a message to an internal Spencare Slack channel.
 * Use this for operational alerts, deployment notifications, etc.
 */
export async function sendSlackChannel(
  channel: SlackAlertChannel | string,
  opts: Omit<SlackMessageOptions, "channel">,
): Promise<SlackDeliveryResult> {
  return post({
    channel,
    text: opts.text,
    ...(opts.blocks && { blocks: opts.blocks }),
    ...(opts.iconEmoji && { icon_emoji: opts.iconEmoji }),
    ...(opts.username && { username: opts.username }),
  } as ChatPostMessageArguments);
}

/**
 * Post a DM using a customer's workspace-specific bot token.
 * Does NOT use the global SLACK_BOT_TOKEN — isolated per workspace.
 */
export async function sendCustomerSlackDm(
  botToken: string,
  slackUserId: string,
  opts: Omit<SlackMessageOptions, "channel">,
): Promise<SlackDeliveryResult> {
  const client = new WebClient(botToken, { retryConfig: { retries: 2 } });
  try {
    const imRes = await client.conversations.open({ users: slackUserId });
    if (!imRes.ok || !imRes.channel?.id) {
      return { ok: false, error: `Could not open IM channel: ${imRes.error ?? "unknown"}` };
    }
    const res = await client.chat.postMessage({
      channel: imRes.channel.id,
      text: opts.text,
      ...(opts.blocks && { blocks: opts.blocks }),
    } as ChatPostMessageArguments);
    if (!res.ok) return { ok: false, error: res.error ?? "Slack API error" };
    return { ok: true, messageTs: typeof res.ts === "string" ? res.ts : undefined };
  } catch (e) {
    const msg = e instanceof Error ? e.message : "Unknown error";
    console.warn("[slack] sendCustomerSlackDm failed:", msg);
    return { ok: false, error: msg };
  }
}

/**
 * Post a direct message to a Slack user by their Slack user ID.
 * Requires im:write scope. The bot must have opened an IM channel first.
 */
export async function sendSlackDm(
  slackUserId: string,
  opts: Omit<SlackMessageOptions, "channel">,
): Promise<SlackDeliveryResult> {
  // Open IM channel first (idempotent — Slack deduplicates by user)
  try {
    const imRes = await getClient().conversations.open({ users: slackUserId });
    if (!imRes.ok || !imRes.channel?.id) {
      return { ok: false, error: `Could not open IM channel: ${imRes.error ?? "unknown"}` };
    }
    return post({
      channel: imRes.channel.id,
      text: opts.text,
      ...(opts.blocks && { blocks: opts.blocks }),
    } as ChatPostMessageArguments);
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "Unknown error" };
  }
}

// ── Block Kit helpers ──────────────────────────────────────────────────────────

/** Build a simple alert block: header + body text + optional action button */
export function buildAlertBlocks(opts: {
  emoji: string;
  title: string;
  body: string;
  url?: string;
  urlLabel?: string;
}): SlackBlock[] {
  const blocks: SlackBlock[] = [
    {
      type: "header",
      text: { type: "plain_text", text: `${opts.emoji}  ${opts.title}`, emoji: true },
    },
    {
      type: "section",
      text: { type: "mrkdwn", text: opts.body },
    },
  ];

  if (opts.url) {
    blocks.push({
      type: "actions",
      elements: [
        {
          type: "button",
          text: { type: "plain_text", text: opts.urlLabel ?? "Open in Spenmate", emoji: true },
          url: opts.url,
          action_id: "open_spencare",
        },
      ],
    });
  }

  return blocks;
}

/** Build a key-value fields section (e.g. for deployment summaries) */
export function buildFieldsSection(fields: Array<{ label: string; value: string }>): SlackBlock {
  return {
    type: "section",
    fields: fields.map((f) => ({
      type: "mrkdwn",
      text: `*${f.label}*\n${f.value}`,
    })),
  };
}

/** Divider block */
export const DIVIDER: SlackBlock = { type: "divider" };
