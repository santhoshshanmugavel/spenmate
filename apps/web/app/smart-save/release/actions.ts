"use server";

import { revalidatePath } from "next/cache";
import { releaseSmartSavings } from "@spencare/domain-application";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import { createServiceRoleSupabaseClient } from "@/lib/supabase/service";
import type { AuthContext } from "@spencare/domain-application";

export async function releaseSmartSaveAction(
  currency: string,
  amountMinor: number,
  idempotencyKey: string,
): Promise<{ ok: true; released_minor: number } | { ok: false; error: string }> {
  try {
    const supabase = await createServerSupabaseClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return { ok: false, error: "Not authenticated." };

    const ctx: AuthContext = {
      userId: user.id,
      email: user.email ?? "",
      supabase,
      serviceRoleSupabase: createServiceRoleSupabaseClient(),
    };

    const result = await releaseSmartSavings(ctx, currency, amountMinor, idempotencyKey);
    revalidatePath("/smart-save");
    revalidatePath("/smart-save/release");
    return { ok: true, released_minor: result.released_minor };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : "Release failed.";
    return { ok: false, error: msg };
  }
}
