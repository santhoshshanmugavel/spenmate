"use server";

import { revalidatePath } from "next/cache";
import {
  upsertSmartSaveConfig,
  setSmartSaveConfigEnabled,
  type SmartSaveTierJson,
} from "@spencare/domain-infra";
import { createServerSupabaseClient } from "@/lib/supabase/server";

async function requireUserId(): Promise<{ userId: string; supabase: Awaited<ReturnType<typeof createServerSupabaseClient>> }> {
  const supabase = await createServerSupabaseClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) throw new Error("Not authenticated.");
  return { userId: user.id, supabase };
}

export async function activateSmartSave(
  currency: string,
  tiers: SmartSaveTierJson[],
  exclusionThresholdMinor: number,
): Promise<void> {
  const { userId, supabase } = await requireUserId();
  await upsertSmartSaveConfig(supabase, userId, currency, tiers, exclusionThresholdMinor, true);
  revalidatePath("/smart-save");
}

export async function pauseSmartSave(currency: string): Promise<void> {
  const { userId, supabase } = await requireUserId();
  await setSmartSaveConfigEnabled(supabase, userId, currency, false);
  revalidatePath("/smart-save");
}

export async function resumeSmartSave(currency: string): Promise<void> {
  const { userId, supabase } = await requireUserId();
  await setSmartSaveConfigEnabled(supabase, userId, currency, true);
  revalidatePath("/smart-save");
}
