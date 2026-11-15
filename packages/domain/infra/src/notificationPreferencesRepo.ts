import type { TypedSupabaseClient } from "./supabaseClients.js";
import type { NotificationChannel } from "./notificationsRepo.js";

export interface NotificationPreferenceRow {
  id: string;
  user_id: string;
  event_type: string | null;
  channel: NotificationChannel;
  enabled: boolean;
  quiet_hours_start: string | null;
  quiet_hours_end: string | null;
  created_at: string;
  updated_at: string;
}

export interface UpsertPreferenceInput {
  userId: string;
  channel: NotificationChannel;
  eventType?: string | null;
  enabled: boolean;
  quietHoursStart?: string | null;
  quietHoursEnd?: string | null;
}

const COLUMNS = "id, user_id, event_type, channel, enabled, quiet_hours_start, quiet_hours_end, created_at, updated_at";

export async function listNotificationPreferences(
  client: TypedSupabaseClient,
  userId: string,
): Promise<NotificationPreferenceRow[]> {
  const { data, error } = await client
    .from("notification_preferences")
    .select(COLUMNS)
    .eq("user_id", userId);

  if (error) throw error;
  return (data ?? []) as NotificationPreferenceRow[];
}

export async function upsertNotificationPreference(
  client: TypedSupabaseClient,
  input: UpsertPreferenceInput,
): Promise<NotificationPreferenceRow> {
  // The unique index on notification_preferences uses coalesce(event_type, ''),
  // which is an expression index that PostgREST cannot reference by column name.
  // Using onConflict: "user_id,channel,event_type" produces error 42P10.
  // Fix: select first, then update or insert.
  const eventType = input.eventType ?? null;

  let findQuery = client
    .from("notification_preferences")
    .select(COLUMNS)
    .eq("user_id", input.userId)
    .eq("channel", input.channel);
  findQuery = eventType === null
    ? findQuery.is("event_type", null)
    : findQuery.eq("event_type", eventType);

  const { data: existing } = await findQuery.maybeSingle();

  if (existing) {
    const { data, error } = await client
      .from("notification_preferences")
      .update({
        enabled: input.enabled,
        quiet_hours_start: input.quietHoursStart ?? null,
        quiet_hours_end: input.quietHoursEnd ?? null,
      })
      .eq("id", (existing as NotificationPreferenceRow).id)
      .select(COLUMNS)
      .single();
    if (error) throw error;
    return data as NotificationPreferenceRow;
  }

  const { data, error } = await client
    .from("notification_preferences")
    .insert({
      user_id: input.userId,
      channel: input.channel,
      event_type: eventType,
      enabled: input.enabled,
      quiet_hours_start: input.quietHoursStart ?? null,
      quiet_hours_end: input.quietHoursEnd ?? null,
    })
    .select(COLUMNS)
    .single();
  if (error) throw error;
  return data as NotificationPreferenceRow;
}

export function isChannelEnabled(
  preferences: NotificationPreferenceRow[],
  channel: NotificationChannel,
): boolean {
  const globalPref = preferences.find(
    (p) => p.channel === channel && p.event_type === null,
  );
  // Channel defaults when no preference row exists:
  //   email:    OFF — user must explicitly opt in (privacy / spam prevention)
  //   slack:    ON  — gated by channel_connection metadata; connecting Slack is sufficient
  //   telegram: ON  — gated by channel_connection metadata; connecting Telegram is sufficient
  //   in_app:   ON  — always available
  if (!globalPref) {
    return channel !== "email";
  }
  return globalPref.enabled;
}

export function isEventTypeEnabled(
  preferences: NotificationPreferenceRow[],
  channel: NotificationChannel,
  eventType: string,
): boolean {
  if (!isChannelEnabled(preferences, channel)) return false;
  // An exact-match row takes precedence. A prefix row (e.g. event_type="BUDGET"
  // matching "BUDGET_80") acts as a category-level toggle so a single preference
  // row can silence an entire family of events.
  const specific = preferences.find(
    (p) =>
      p.channel === channel &&
      p.event_type !== null &&
      (p.event_type === eventType || eventType.startsWith(p.event_type + "_")),
  );
  return specific ? specific.enabled : true;
}

export function getQuietHours(
  preferences: NotificationPreferenceRow[],
  channel: NotificationChannel,
): { start: string; end: string } | null {
  const pref = preferences.find(
    (p) => p.channel === channel && p.event_type === null,
  );
  if (!pref?.quiet_hours_start || !pref?.quiet_hours_end) return null;
  return { start: pref.quiet_hours_start, end: pref.quiet_hours_end };
}

/** Check if current time is within quiet hours. Returns true if quiet hours are active. */
export function isQuietHoursActive(quietHours: { start: string; end: string } | null): boolean {
  if (!quietHours) return false;

  const now = new Date();
  const startParts = quietHours.start.split(":");
  const endParts = quietHours.end.split(":");
  const startH = Number(startParts[0] ?? 0);
  const startM = Number(startParts[1] ?? 0);
  const endH = Number(endParts[0] ?? 0);
  const endM = Number(endParts[1] ?? 0);
  const currentMinutes = now.getHours() * 60 + now.getMinutes();
  const startMinutes = startH * 60 + startM;
  const endMinutes = endH * 60 + endM;

  if (startMinutes <= endMinutes) {
    // Same day: e.g. 09:00 to 18:00
    return currentMinutes >= startMinutes && currentMinutes < endMinutes;
  } else {
    // Overnight: e.g. 22:00 to 07:00
    return currentMinutes >= startMinutes || currentMinutes < endMinutes;
  }
}
