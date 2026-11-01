import {
  createCreditLimitGroup,
  updateCreditLimitGroup,
  deleteCreditLimitGroup,
  type CreditLimitGroupRow,
} from "@spencare/domain-infra";
import type { AuthContext } from "../types.js";

export async function createLimitGroup(
  ctx: AuthContext,
  input: { name: string; limitMinor: number },
): Promise<CreditLimitGroupRow> {
  return createCreditLimitGroup(ctx.supabase, ctx.userId, {
    name: input.name,
    limitMinor: input.limitMinor,
  });
}

export async function updateLimitGroup(
  ctx: AuthContext,
  groupId: string,
  input: { name?: string; limitMinor?: number },
): Promise<CreditLimitGroupRow> {
  return updateCreditLimitGroup(ctx.supabase, ctx.userId, groupId, input);
}

export async function deleteLimitGroup(ctx: AuthContext, groupId: string): Promise<void> {
  return deleteCreditLimitGroup(ctx.supabase, ctx.userId, groupId);
}

/** Assign a credit card to a shared limit group (pass null to remove from group). */
export async function setAccountLimitGroup(
  ctx: AuthContext,
  accountId: string,
  groupId: string | null,
): Promise<void> {
  const { error } = await ctx.supabase
    .from("accounts")
    .update({ limit_group_id: groupId } as never)
    .eq("user_id", ctx.userId)
    .eq("id", accountId)
    .eq("type", "credit_card");
  if (error) throw error;
}
