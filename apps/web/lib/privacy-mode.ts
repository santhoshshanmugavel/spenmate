import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * Reads the caller's Privacy Mode preference and fails closed.
 *
 * The preference lives on `profiles.privacy_mode_enabled`, keyed by `user_id`.
 * When it cannot be read -- query error, missing row, null flag -- this returns
 * `true` so financial values are masked rather than disclosed.
 *
 * This is the single shared helper for mobile API routes; do not re-implement
 * the query per route.
 */
export async function isPrivacyModeEnabled(client: SupabaseClient, userId: string): Promise<boolean> {
  const { data, error } = await client
    .from("profiles")
    .select("privacy_mode_enabled")
    .eq("user_id", userId)
    .maybeSingle();
  const enabled = (data as { privacy_mode_enabled?: boolean | null } | null)?.privacy_mode_enabled;
  return error != null || enabled !== false;
}
