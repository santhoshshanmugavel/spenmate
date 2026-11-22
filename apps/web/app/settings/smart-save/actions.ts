"use server";

import { revalidatePath } from "next/cache";
import { upsertSmartSaveConfig, setSmartSaveConfigEnabled } from "@spencare/domain-infra";
import type { SmartSaveTierJson } from "@spencare/domain-infra";
import { createServerSupabaseClient } from "@/lib/supabase/server";

type Result = { ok: true } | { ok: false; error: string };

export async function saveSmartSaveConfigAction(
  currency: string,
  exclusionThresholdMinor: number,
  tiers: SmartSaveTierJson[],
  isEnabled: boolean,
): Promise<Result> {
  try {
    const supabase = await createServerSupabaseClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return { ok: false, error: "Not authenticated." };

    await upsertSmartSaveConfig(supabase, user.id, currency, tiers, exclusionThresholdMinor, isEnabled);
    revalidatePath("/settings/smart-save");
    revalidatePath("/smart-save");
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Save failed." };
  }
}

export async function toggleSmartSaveEnabledAction(
  currency: string,
  isEnabled: boolean,
): Promise<Result> {
  try {
    const supabase = await createServerSupabaseClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return { ok: false, error: "Not authenticated." };

    await setSmartSaveConfigEnabled(supabase, user.id, currency, isEnabled);
    revalidatePath("/settings/smart-save");
    revalidatePath("/smart-save");
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Update failed." };
  }
}
