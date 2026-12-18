/**
 * Operational alert helpers for Slack.
 *
 * These are fire-and-forget helpers called from cron routes and event handlers
 * to post structured alerts to Spenmate's internal Slack channels.
 *
 * All helpers return void and swallow errors — a Slack outage must not
 * interrupt the calling process.
 */

import {
  sendSlackChannel,
  buildAlertBlocks,
  buildFieldsSection,
  DIVIDER,
  SLACK_CHANNELS,
} from "./slackProvider";

const APP_URL = process.env.NEXT_PUBLIC_APP_URL ?? "https://spencare.vercel.app";

// ── Shared guard ──────────────────────────────────────────────────────────────

function isSlackConfigured(): boolean {
  return Boolean(process.env.SLACK_BOT_TOKEN);
}

// ── Generic critical alert ────────────────────────────────────────────────────

export async function alertCritical(opts: {
  title: string;
  body: string;
  url?: string;
}): Promise<void> {
  if (!isSlackConfigured()) return;
  await sendSlackChannel(SLACK_CHANNELS.alerts, {
    text: `🚨 ${opts.title}: ${opts.body}`,
    blocks: buildAlertBlocks({ emoji: "🚨", title: opts.title, body: opts.body, url: opts.url }),
  }).catch(() => undefined);
}

// ── Cron job result ───────────────────────────────────────────────────────────

export async function alertCronResult(opts: {
  job: string;
  status: "ok" | "partial" | "failed";
  details: string;
  stats?: Record<string, string | number>;
}): Promise<void> {
  if (!isSlackConfigured()) return;

  const emoji = opts.status === "ok" ? "✅" : opts.status === "partial" ? "⚠️" : "❌";
  const channel =
    opts.status === "failed" ? SLACK_CHANNELS.alerts : SLACK_CHANNELS.dev;

  const blocks = [
    ...buildAlertBlocks({ emoji, title: `Cron: ${opts.job}`, body: opts.details }),
    ...(opts.stats
      ? [
          DIVIDER,
          buildFieldsSection(
            Object.entries(opts.stats).map(([k, v]) => ({ label: k, value: String(v) })),
          ),
        ]
      : []),
  ];

  await sendSlackChannel(channel, {
    text: `${emoji} Cron ${opts.job}: ${opts.details}`,
    blocks,
  }).catch(() => undefined);
}

// ── Deployment notification ───────────────────────────────────────────────────

export async function alertDeployment(opts: {
  environment: string;
  status: "started" | "succeeded" | "failed";
  commit?: string;
  url?: string;
}): Promise<void> {
  if (!isSlackConfigured()) return;

  const emoji =
    opts.status === "succeeded" ? "🚀" : opts.status === "failed" ? "💥" : "🔄";
  const title = `Deploy ${opts.status}: ${opts.environment}`;

  const fields = [{ label: "Environment", value: opts.environment }];
  if (opts.commit) fields.push({ label: "Commit", value: opts.commit });
  if (opts.url) fields.push({ label: "URL", value: opts.url });

  const blocks = [
    ...buildAlertBlocks({ emoji, title, body: "", url: opts.url ?? APP_URL }),
    buildFieldsSection(fields),
  ];

  await sendSlackChannel(SLACK_CHANNELS.dev, {
    text: `${emoji} ${title}`,
    blocks,
  }).catch(() => undefined);
}

// ── Integration failure ───────────────────────────────────────────────────────

export async function alertIntegrationFailure(opts: {
  integration: string;
  error: string;
  userId?: string;
}): Promise<void> {
  if (!isSlackConfigured()) return;

  const body = `Integration \`${opts.integration}\` failed: ${opts.error}`;
  const fields = [{ label: "Integration", value: opts.integration }];
  // Note: never log user email or PII in Slack — only user IDs if needed for ops
  if (opts.userId) fields.push({ label: "User ID", value: opts.userId });

  const blocks = [
    ...buildAlertBlocks({ emoji: "⚠️", title: "Integration Failure", body }),
    buildFieldsSection(fields),
  ];

  await sendSlackChannel(SLACK_CHANNELS.alerts, {
    text: `⚠️ Integration failure: ${opts.integration}`,
    blocks,
  }).catch(() => undefined);
}

// ── Product notification (general) ───────────────────────────────────────────

export async function alertProductEvent(opts: {
  title: string;
  body: string;
  url?: string;
}): Promise<void> {
  if (!isSlackConfigured()) return;
  await sendSlackChannel(SLACK_CHANNELS.notifications, {
    text: `📢 ${opts.title}: ${opts.body}`,
    blocks: buildAlertBlocks({
      emoji: "📢",
      title: opts.title,
      body: opts.body,
      url: opts.url ?? APP_URL,
    }),
  }).catch(() => undefined);
}
