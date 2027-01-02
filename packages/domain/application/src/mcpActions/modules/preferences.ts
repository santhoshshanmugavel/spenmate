import { z } from "zod";
import { profileUpdateSchema } from "@spencare/validation";
import { INR_SMART_SAVE_CONFIG } from "@spencare/domain-core";
import {
  getSmartSaveConfig,
  listSmartSaveConfigs,
  listSmartSaveSelectedAccounts,
  setSmartSaveConfigEnabled,
  upsertSmartSaveConfig,
  type SmartSaveTierJson,
} from "@spencare/domain-infra";
import { markAllNotificationsRead, markNotificationRead, saveNotificationPreference } from "../../commands/notifications.js";
import { updateProfile } from "../../commands/updateProfile.js";
import { getProfile } from "../../queries/getProfile.js";
import { getUnreadCountQuery, listNotificationPreferencesQuery } from "../../queries/notifications.js";
import type { AuthContext } from "../../types.js";
import {
  assertUnchanged,
  currencyCode,
  defineMcpAction,
  McpActionError,
  minorUnits,
  notFound,
  positiveMinorUnits,
  unwrap,
  uuid,
  type AnyMcpAction,
  type PreviewHelpers,
} from "../types.js";

// ---- Smart Save (configuration only; nothing here captures or releases money) ----

/** Every Smart Save configuration with the ids of the accounts it captures from. */
export async function getSmartSaveSettings(ctx: AuthContext) {
  const configs = await listSmartSaveConfigs(ctx.supabase, ctx.userId);
  return Promise.all(
    configs.map(async (config) => ({
      ...config,
      accountIds: (await listSmartSaveSelectedAccounts(ctx.supabase, ctx.userId, config.id)).map((row) => row.account_id),
    })),
  );
}

const tierSchema = z
  .object({
    minAmountMinor: minorUnits,
    maxAmountMinor: minorUnits.nullable(),
    roundUpToMinor: positiveMinorUnits,
    fixedContributionMinor: minorUnits,
    percentageNumerator: z.number().int().min(0).max(1_000_000),
    percentageDenominator: z.number().int().min(1).max(1_000_000),
  })
  .strict();
const tiersSchema = z.array(tierSchema).min(1).max(10);

function checkTiers(tiers: SmartSaveTierJson[] | undefined): void {
  tiers?.forEach((tier, index) => {
    const previous = tiers[index - 1];
    const isLast = index === tiers.length - 1;
    const bad = (message: string) => new McpActionError("validation_error", `tiers.${index}: ${message}`);
    if (isLast !== (tier.maxAmountMinor === null)) throw bad("only the last tier, and always the last tier, has no upper limit (null).");
    if (tier.maxAmountMinor !== null && tier.maxAmountMinor < tier.minAmountMinor) throw bad("the upper limit is below the lower limit.");
    if (previous && previous.maxAmountMinor !== null && tier.minAmountMinor <= previous.maxAmountMinor) {
      throw bad("tiers must be in ascending order and must not overlap.");
    }
    if (tier.percentageNumerator > tier.percentageDenominator) throw bad("the percentage can't exceed 100%.");
  });
}

const defaultTiers = (): SmartSaveTierJson[] =>
  INR_SMART_SAVE_CONFIG.tiers.map((t) => ({
    minAmountMinor: Number(t.minAmountMinor),
    maxAmountMinor: t.maxAmountMinor === null ? null : Number(t.maxAmountMinor),
    roundUpToMinor: Number(t.roundUpToMinor),
    fixedContributionMinor: Number(t.fixedContributionMinor),
    percentageNumerator: Number(t.percentageNumerator),
    percentageDenominator: Number(t.percentageDenominator),
  }));

function tierFields(tiers: SmartSaveTierJson[], currency: string, money: PreviewHelpers["money"]) {
  return tiers.map((tier, index) => ({
    label: `Tier ${index + 1}`,
    value: `${money(tier.minAmountMinor, currency)} to ${tier.maxAmountMinor === null ? "any amount" : money(tier.maxAmountMinor, currency)}: round up to ${money(tier.roundUpToMinor, currency)}, plus ${money(tier.fixedContributionMinor, currency)}, plus ${Math.round((tier.percentageNumerator * 10000) / tier.percentageDenominator) / 100}%`,
  }));
}

async function requireSmartSave(ctx: AuthContext, currency: string) {
  const config = await getSmartSaveConfig(ctx.supabase, ctx.userId, currency);
  if (!config) throw new McpActionError("record_not_found", `Smart Save isn't set up for ${currency}. Use proposeActivateSmartSave.`);
  return config;
}

async function resolveActivation(
  ctx: AuthContext,
  input: { currency: string; tiers?: SmartSaveTierJson[]; exclusionThresholdMinor?: number; reviewedSettings?: unknown },
) {
  const existing = await getSmartSaveConfig(ctx.supabase, ctx.userId, input.currency);
  const tiers = input.tiers ?? existing?.tiers ?? defaultTiers();
  const threshold =
    input.exclusionThresholdMinor ?? existing?.exclusion_threshold_minor ?? Number(INR_SMART_SAVE_CONFIG.exclusionThresholdMinor);
  const resumeOnly = !!existing && input.tiers === undefined && input.exclusionThresholdMinor === undefined;
  const settings = JSON.stringify([tiers, threshold]);
  assertUnchanged(input.reviewedSettings, settings, "Your Smart Save settings");
  return { existing, tiers, threshold, resumeOnly, settings };
}

const proposeActivateSmartSave = defineMcpAction({
  name: "proposeActivateSmartSave",
  description:
    "Propose turning Smart Save on (or resuming it) for a currency. Smart Save is a virtual reservation: no money moves. Without tiers it keeps the existing ones, or uses the default tiers on first setup. It captures only from accounts selected in Settings > Smart Save. Nothing changes until the user approves in Spenmate. See getSmartSaveStatus.",
  shape: { currency: currencyCode, tiers: tiersSchema.optional(), exclusionThresholdMinor: minorUnits.optional() },
  check: (input) => checkTiers(input.tiers),
  pinned: { reviewedSettings: z.string() },
  pin: async (ctx, input) => ({ reviewedSettings: (await resolveActivation(ctx, input)).settings }),
  preview: async (ctx, input, { money }) => {
    const { existing, tiers, threshold, resumeOnly } = await resolveActivation(ctx, input);
    if (existing?.is_enabled && resumeOnly) throw new McpActionError("already_enabled", "Smart Save is already on for that currency.");
    const selected = existing ? await listSmartSaveSelectedAccounts(ctx.supabase, ctx.userId, existing.id) : [];
    return {
      summary: `Turn on Smart Save for ${input.currency}. No money moves.`,
      fields: [
        { label: "Currency", value: input.currency },
        { label: "Skip expenses below", value: money(threshold, input.currency) },
        ...tierFields(tiers, input.currency, money),
        {
          label: "Accounts",
          value: selected.length > 0 ? `${selected.length} selected` : "None selected yet: choose accounts in Settings > Smart Save, or nothing is captured.",
        },
      ],
    };
  },
  execute: async (ctx, input) => {
    const { tiers, threshold, resumeOnly } = await resolveActivation(ctx, input);
    if (resumeOnly) await setSmartSaveConfigEnabled(ctx.supabase, ctx.userId, input.currency, true);
    else await upsertSmartSaveConfig(ctx.supabase, ctx.userId, input.currency, tiers, threshold, true);
    return { currency: input.currency, status: "enabled" };
  },
});

const proposePauseSmartSave = defineMcpAction({
  name: "proposePauseSmartSave",
  description:
    "Propose pausing Smart Save for a currency. New expenses stop being captured; money already reserved stays reserved. Nothing changes until the user approves in Spenmate. See getSmartSaveStatus.",
  shape: { currency: currencyCode },
  preview: async (ctx, input) => {
    const config = await requireSmartSave(ctx, input.currency);
    if (!config.is_enabled) throw new McpActionError("already_paused", "Smart Save is already paused for that currency.");
    return {
      summary: `Pause Smart Save for ${input.currency}. Reserved money stays reserved.`,
      fields: [{ label: "Currency", value: input.currency }],
    };
  },
  execute: async (ctx, input) => {
    await requireSmartSave(ctx, input.currency);
    await setSmartSaveConfigEnabled(ctx.supabase, ctx.userId, input.currency, false);
    return { currency: input.currency, status: "paused" };
  },
});

const proposeUpdateSmartSaveTiers = defineMcpAction({
  name: "proposeUpdateSmartSaveTiers",
  description:
    "Propose replacing the Smart Save contribution tiers (and optionally the minimum expense) for a currency. Supply the complete tier list in ascending order; the last tier has maxAmountMinor null. Applies to future expenses only; on/paused stays as is. Nothing changes until the user approves in Spenmate. Read current tiers with getSmartSaveStatus.",
  shape: { currency: currencyCode, tiers: tiersSchema, exclusionThresholdMinor: minorUnits.optional() },
  check: (input) => checkTiers(input.tiers),
  pin: async (ctx, input) => ({
    exclusionThresholdMinor: input.exclusionThresholdMinor ?? (await requireSmartSave(ctx, input.currency)).exclusion_threshold_minor,
  }),
  preview: async (ctx, input, { money }) => {
    const config = await requireSmartSave(ctx, input.currency);
    return {
      summary: `Replace the Smart Save tiers for ${input.currency}.`,
      fields: [
        { label: "Currency", value: input.currency },
        { label: "Skip expenses below", value: money(input.exclusionThresholdMinor ?? config.exclusion_threshold_minor, input.currency) },
        ...tierFields(input.tiers, input.currency, money),
      ],
    };
  },
  execute: async (ctx, input) => {
    const config = await requireSmartSave(ctx, input.currency);
    await upsertSmartSaveConfig(
      ctx.supabase,
      ctx.userId,
      input.currency,
      input.tiers,
      input.exclusionThresholdMinor ?? config.exclusion_threshold_minor,
      config.is_enabled,
    );
    return { currency: input.currency, updated: true };
  },
});

// ---- Profile (name, timezone, currency only) ----

const proposeUpdateProfile = defineMcpAction({
  name: "proposeUpdateProfile",
  description:
    "Propose changing the user's display name, timezone or preferred currency. Supply only what should change. Amounts are not converted when the currency changes. Nothing changes until the user approves in Spenmate. Read current values with getProfile.",
  shape: {
    displayName: profileUpdateSchema.shape.displayName,
    preferredCurrency: profileUpdateSchema.shape.preferredCurrency.optional(),
    timezone: profileUpdateSchema.shape.timezone.optional(),
  },
  check: (input) => {
    if (input.displayName === undefined && input.preferredCurrency === undefined && input.timezone === undefined) {
      throw new McpActionError("validation_error", "Supply at least one of displayName, preferredCurrency or timezone.");
    }
  },
  preview: async (ctx, input) => {
    const profile = await getProfile(ctx);
    if (!profile) throw notFound("profile");
    const fields: { label: string; value: string }[] = [];
    if (input.displayName !== undefined) fields.push({ label: "Display name", value: input.displayName || "(clear)" });
    if (input.preferredCurrency !== undefined) {
      fields.push({ label: "Currency", value: `${profile.preferred_currency} to ${input.preferredCurrency}` });
    }
    if (input.timezone !== undefined) fields.push({ label: "Timezone", value: `${profile.timezone} to ${input.timezone}` });
    return { summary: "Update your profile settings.", fields };
  },
  execute: async (ctx, input) => {
    const profile = await getProfile(ctx);
    if (!profile) throw notFound("profile");
    // The canonical schema is a whole-form save, so unchanged values are carried over.
    unwrap(
      await updateProfile.execute(ctx, {
        displayName: input.displayName,
        preferredCurrency: input.preferredCurrency ?? profile.preferred_currency,
        timezone: input.timezone ?? profile.timezone,
      }),
    );
    return { updated: true };
  },
});

// ---- Notifications ----

async function requireNotification(ctx: AuthContext, notificationId: string) {
  const { data, error } = await ctx.supabase
    .from("notifications")
    .select("id, title, read_at")
    .eq("id", notificationId)
    .eq("user_id", ctx.userId)
    .maybeSingle();
  if (error) throw error;
  if (!data) throw notFound("notification");
  return data as { id: string; title: string | null; read_at: string | null };
}

const proposeMarkNotificationRead = defineMcpAction({
  name: "proposeMarkNotificationRead",
  description:
    "Propose marking one notification as read. Nothing changes until the user approves in Spenmate. Get notificationId from listNotifications.",
  shape: { notificationId: uuid },
  preview: async (ctx, input) => {
    const notification = await requireNotification(ctx, input.notificationId);
    if (notification.read_at) throw new McpActionError("already_read", "That notification is already read.");
    return {
      summary: "Mark one notification as read.",
      fields: [{ label: "Notification", value: notification.title ?? "Notification" }],
    };
  },
  execute: async (ctx, input) => {
    await markNotificationRead(ctx, input.notificationId);
    return { notificationId: input.notificationId, status: "read" };
  },
});

const proposeMarkAllNotificationsRead = defineMcpAction({
  name: "proposeMarkAllNotificationsRead",
  description: "Propose marking every unread notification as read. Nothing changes until the user approves in Spenmate.",
  shape: {},
  preview: async (ctx) => {
    const unread = await getUnreadCountQuery(ctx);
    if (unread === 0) throw new McpActionError("nothing_unread", "There are no unread notifications.");
    return {
      summary: `Mark all ${unread} unread notifications as read.`,
      fields: [{ label: "Unread notifications", value: String(unread) }],
    };
  },
  execute: async (ctx) => {
    await markAllNotificationsRead(ctx);
    return { allRead: true };
  },
});

/** Alert families that may never be switched off from an MCP client. */
const PROTECTED_ALERTS = ["SECURITY", "GMAIL", "MCP"];
const ALERT_TYPES = ["BUDGET", "BALANCE", "CREDIT", "COMMITMENT", "BILL", "GOAL", "PLAN", "DAILY_SUMMARY", "VEHICLE", ...PROTECTED_ALERTS] as const;

const proposeSaveNotificationPreference = defineMcpAction({
  name: "proposeSaveNotificationPreference",
  description:
    "Propose a notification setting. With eventType (channel in_app only) turn one alert category on or off; security and connection alerts cannot be turned off. Without eventType, turn the email, telegram or slack channel ON; a whole channel can only be switched off in Settings > Notifications because that also stops security alerts. Nothing changes until the user approves in Spenmate. See listNotifications for current settings.",
  shape: {
    channel: z.enum(["in_app", "email", "telegram", "slack"]),
    eventType: z.enum(ALERT_TYPES as unknown as [string, ...string[]]).optional(),
    enabled: z.boolean(),
  },
  check: (input) => {
    const fail = (message: string) => new McpActionError("validation_error", message);
    if (input.eventType) {
      if (input.channel !== "in_app") throw fail("Alert categories are set on the in_app channel.");
      if (!input.enabled && PROTECTED_ALERTS.includes(input.eventType)) throw fail("Security and connection alerts can't be turned off.");
    } else {
      if (input.channel === "in_app") throw fail("In-app notifications are always on.");
      if (!input.enabled) throw fail("Turn a whole channel off in Settings > Notifications; it also stops security alerts.");
    }
  },
  preview: async (_ctx, input) => {
    const target = input.eventType ? `${input.eventType.toLowerCase().replace(/_/g, " ")} alerts (in app)` : `${input.channel} notifications`;
    return {
      summary: `Turn ${input.enabled ? "on" : "off"} ${target}.`,
      fields: [
        { label: "Setting", value: target },
        { label: "New value", value: input.enabled ? "On" : "Off" },
      ],
    };
  },
  execute: async (ctx, input) => {
    // The upsert overwrites quiet hours, so carry the saved ones over.
    const existing = (await listNotificationPreferencesQuery(ctx)).find(
      (p) => p.channel === input.channel && p.event_type === (input.eventType ?? null),
    );
    await saveNotificationPreference(ctx, {
      channel: input.channel,
      eventType: input.eventType ?? null,
      enabled: input.enabled,
      quietHoursStart: existing?.quiet_hours_start ?? null,
      quietHoursEnd: existing?.quiet_hours_end ?? null,
    });
    return { updated: true };
  },
});

export const preferenceActions: AnyMcpAction[] = [
  proposeActivateSmartSave,
  proposePauseSmartSave,
  proposeUpdateSmartSaveTiers,
  proposeUpdateProfile,
  proposeMarkNotificationRead,
  proposeMarkAllNotificationsRead,
  proposeSaveNotificationPreference,
];
