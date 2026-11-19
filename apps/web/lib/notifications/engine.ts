/**
 * Notification delivery engine.
 *
 * Knows how to take a notification row and fan it out to each enabled
 * channel the user has configured. Financial values are computed by the
 * caller (rules layer) — this module only delivers.
 */

import {
  createNotification,
  createNotificationDelivery,
  updateNotificationDelivery,
  listNotificationPreferences,
  getChannelConnectionMetadata,
  getProfile,
  isChannelEnabled,
  isEventTypeEnabled,
  isQuietHoursActive,
  getQuietHours,
  type CreateNotificationInput,
} from "@spencare/domain-infra";
import { composeNotificationMessage, type NotificationEventType } from "@spencare/domain-application";
import type { TypedSupabaseClient } from "@spencare/domain-infra";
import { sendNotificationEmail } from "./emailProvider";
import { sendTelegramMessage } from "./telegramProvider";
import { sendCustomerSlackDm, buildAlertBlocks } from "./slackProvider";
import type { SlackMetadata } from "@spencare/domain-infra";

function getEncryptionKey(): string {
  const key = process.env.CHANNEL_ENCRYPTION_KEY;
  if (!key) throw new Error("CHANNEL_ENCRYPTION_KEY is not configured.");
  return key;
}

function getSlackEmoji(eventType: NotificationEventType): string {
  if (eventType.startsWith("BUDGET_")) return "💸";
  if (eventType.startsWith("BALANCE_")) return "🏦";
  if (eventType.startsWith("CREDIT_")) return "💳";
  if (eventType.startsWith("GOAL_")) return "🎯";
  if (eventType.startsWith("BILL_")) return "📋";
  if (eventType.startsWith("COMMITMENT_")) return "🔔";
  if (eventType.startsWith("CC_")) return "💳";
  if (eventType.startsWith("PLAN_")) return "📊";
  if (eventType.startsWith("TRANSACTION_")) return "⚡";
  if (eventType.startsWith("SECURITY_")) return "🔒";
  if (eventType.startsWith("GMAIL_")) return "📧";
  if (eventType.startsWith("MCP_")) return "🔗";
  if (eventType.endsWith("_SUMMARY")) return "📈";
  if (eventType.startsWith("VEHICLE_")) return "🚗";
  return "🔔";
}

function escHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function toAbsoluteUrl(relativeOrAbsolute: string | undefined): string | undefined {
  if (!relativeOrAbsolute) return relativeOrAbsolute;
  if (relativeOrAbsolute.startsWith("http")) return relativeOrAbsolute;
  const base = (process.env.NEXT_PUBLIC_APP_URL ?? "https://spencare.vercel.app").replace(/\/$/, "");
  return `${base}${relativeOrAbsolute}`;
}

export interface NotificationRunStats {
  eventsDetected: number;
  notificationsCreated: number;
  notificationsDeduped: number;
  channelDeliveryFailures: number;
}

export interface DeliverNotificationInput {
  userId: string;
  userEmail: string;
  eventType: NotificationEventType;
  financialContext: Record<string, unknown>;
  category: CreateNotificationInput["category"];
  severity: CreateNotificationInput["severity"];
  entityType?: string;
  entityId?: string;
  actionUrl?: string;
  dedupeKey?: string;
  expiresAt?: string;
}

/**
 * The main entry point for delivering a notification to a user.
 * 1. Compose the Spensa message.
 * 2. Create the notification row (idempotent via dedupe_key).
 * 3. Check preferences for each channel.
 * 4. Deliver and record delivery status.
 */
export async function deliverNotification(
  serviceRoleSupabase: TypedSupabaseClient,
  input: DeliverNotificationInput,
  _stats?: NotificationRunStats,
): Promise<{ notificationId: string | null; channels: string[] }> {
  // Privacy Mode (Spec Phase 0.1-0.3): the engine loads profile truth
  // ONCE and passes it to the composer so that both in-app and Telegram
  // receive the same privacy-safe payload. Templates never check privacy
  // themselves. If the profile read fails we default to privacy ON --
  // safer to under-disclose than to leak amounts on a bad read.
  let privacyMode = false;
  try {
    const profile = await getProfile(serviceRoleSupabase, input.userId);
    privacyMode = profile?.privacy_mode_enabled ?? false;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.warn("[notifications/engine] privacy mode read failed, defaulting to ON:", msg);
    privacyMode = true;
  }

  const message = composeNotificationMessage(input.eventType, input.financialContext, { privacyMode });

  // Create notification row
  const notification = await createNotification(serviceRoleSupabase, {
    userId: input.userId,
    eventType: input.eventType,
    severity: input.severity,
    category: input.category,
    title: message.title,
    body: message.body,
    entityType: input.entityType,
    entityId: input.entityId,
    financialContext: input.financialContext,
    actionUrl: input.actionUrl,
    dedupeKey: input.dedupeKey,
    expiresAt: input.expiresAt,
  });

  // Dedupe: notification already existed
  if (!notification) {
    if (_stats) { _stats.eventsDetected++; _stats.notificationsDeduped++; }
    return { notificationId: null, channels: [] };
  }

  const notificationId = notification.id;
  if (_stats) { _stats.eventsDetected++; _stats.notificationsCreated++; }

  // Load preferences
  const preferences = await listNotificationPreferences(serviceRoleSupabase, input.userId);

  const deliveredChannels: string[] = [];

  // in_app is always created (the row is the delivery) — mark delivered immediately
  if (isEventTypeEnabled(preferences, "in_app", input.eventType)) {
    await createNotificationDelivery(serviceRoleSupabase, {
      notificationId,
      channel: "in_app",
      status: "delivered",
    });
    deliveredChannels.push("in_app");
  }

  // email — disabled until email delivery is production-ready
  // Re-enable by setting EMAIL_CHANNEL_ENABLED=true in Vercel env
  const emailEnabled = process.env.EMAIL_CHANNEL_ENABLED === "true";
  if (
    emailEnabled &&
    isEventTypeEnabled(preferences, "email", input.eventType) &&
    !isQuietHoursActive(getQuietHours(preferences, "email"))
  ) {
    const del = await createNotificationDelivery(serviceRoleSupabase, {
      notificationId,
      channel: "email",
      status: "pending",
    });

    const result = await sendNotificationEmail({
      to: input.userEmail,
      title: message.title,
      body: message.body,
      actionUrl: input.actionUrl,
      eventType: input.eventType,
      financialContext: input.financialContext,
      emailSubject: message.emailSubject,
    });

    if (del) {
      await updateNotificationDelivery(serviceRoleSupabase, notificationId, "email", {
        status: result.ok ? "delivered" : "failed",
        providerMessageId: result.messageId,
        errorCode: result.error,
      });
    }

    if (result.ok) deliveredChannels.push("email");
    else if (_stats) _stats.channelDeliveryFailures++;
  }

  // telegram
  if (
    isChannelEnabled(preferences, "telegram") &&
    isEventTypeEnabled(preferences, "telegram", input.eventType) &&
    !isQuietHoursActive(getQuietHours(preferences, "telegram"))
  ) {
    try {
      const meta = await getChannelConnectionMetadata<{ chat_id: string }>(
        serviceRoleSupabase,
        input.userId,
        "telegram",
        getEncryptionKey(),
      );

      if (meta?.chat_id) {
        const del = await createNotificationDelivery(serviceRoleSupabase, {
          notificationId,
          channel: "telegram",
          status: "pending",
        });

        const telegramText = message.telegramBody ?? `<b>${escHtml(message.title)}</b>\n\n${message.body}`;
        const result = await sendTelegramMessage(meta.chat_id, telegramText);

        if (del) {
          await updateNotificationDelivery(serviceRoleSupabase, notificationId, "telegram", {
            status: result.ok ? "delivered" : "failed",
            providerMessageId: result.messageId?.toString(),
            errorCode: result.error,
          });
        }

        if (result.ok) deliveredChannels.push("telegram");
        else if (_stats) _stats.channelDeliveryFailures++;
      }
    } catch (err) {
      // Telegram delivery errors must not interrupt the engine
      const msg = err instanceof Error ? err.message : String(err);
      console.warn("[notifications/engine] Telegram delivery skipped:", msg);
      if (_stats) _stats.channelDeliveryFailures++;
    }
  }

  // slack — user-linked workspace DM (requires user to have connected Slack)
  if (
    isChannelEnabled(preferences, "slack") &&
    isEventTypeEnabled(preferences, "slack", input.eventType) &&
    !isQuietHoursActive(getQuietHours(preferences, "slack"))
  ) {
    try {
      const meta = await getChannelConnectionMetadata<SlackMetadata>(
        serviceRoleSupabase,
        input.userId,
        "slack",
        getEncryptionKey(),
      );

      if (meta?.installer_user_id && meta?.bot_token) {
        const del = await createNotificationDelivery(serviceRoleSupabase, {
          notificationId,
          channel: "slack",
          status: "pending",
        });

        const blocks = buildAlertBlocks({
          emoji: getSlackEmoji(input.eventType),
          title: message.title,
          body: message.slackBody ?? message.body,
          url: toAbsoluteUrl(input.actionUrl),
        });
        const result = await sendCustomerSlackDm(meta.bot_token, meta.installer_user_id, {
          text: `${message.title}: ${message.body}`,
          blocks,
        });

        if (del) {
          await updateNotificationDelivery(serviceRoleSupabase, notificationId, "slack", {
            status: result.ok ? "delivered" : "failed",
            providerMessageId: result.messageTs,
            errorCode: result.error,
          });
        }

        if (result.ok) deliveredChannels.push("slack");
        else if (_stats) _stats.channelDeliveryFailures++;
      }
    } catch (err) {
      // Slack delivery errors must not interrupt the engine
      const msg = err instanceof Error ? err.message : String(err);
      console.warn("[notifications/engine] Slack delivery skipped:", msg);
      if (_stats) _stats.channelDeliveryFailures++;
    }
  }

  return { notificationId, channels: deliveredChannels };
}
