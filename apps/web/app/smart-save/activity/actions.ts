"use server";

import {
  getSmartSaveActivity,
  type SmartSaveActivityFilter,
  type SmartSaveActivityRow,
} from "@spencare/domain-application";
import {
  callReverseSmartSave,
  createSmartSaveExclusion,
} from "@spencare/domain-infra";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import { createServiceRoleSupabaseClient } from "@/lib/supabase/service";

async function requireAuth() {
  const supabase = await createServerSupabaseClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) throw new Error("Not authenticated");
  return { supabase, serviceRoleSupabase: createServiceRoleSupabaseClient(), userId: user.id, email: user.email ?? "" };
}

export async function listSmartSaveActivityAction(
  filter: SmartSaveActivityFilter,
): Promise<{ items: SmartSaveActivityRow[]; nextCursor: string | null }> {
  const ctx = await requireAuth();
  return getSmartSaveActivity(ctx, filter);
}

export async function excludeAllocationAction(
  allocationId: string,
  transactionId: string,
): Promise<{ ok: boolean; error?: string }> {
  const ctx = await requireAuth();
  try {
    await callReverseSmartSave(ctx.serviceRoleSupabase, ctx.userId, allocationId, `user-exclude:${allocationId}`);
    await createSmartSaveExclusion(ctx.supabase, ctx.userId, transactionId, "user_excluded");
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Failed to exclude" };
  }
}
