"use server";

import { revalidatePath } from "next/cache";
import {
  createCreditRelationship,
  updateCreditRelationship,
  addCardToRelationship,
  removeCardFromRelationship,
  listRelationshipMembers,
  getStatementTransactions,
  getUnbilledCardActivity,
  setObligationMinimumAmountDue,
  type AuthContext,
  type CreditRelationshipInput,
} from "@spencare/domain-application";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import { createServiceRoleSupabaseClient } from "@/lib/supabase/service";

async function requireAuthContext(): Promise<AuthContext> {
  const supabase = await createServerSupabaseClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) throw new Error("Not authenticated.");
  return {
    userId: user.id,
    email: user.email ?? "",
    supabase,
    serviceRoleSupabase: createServiceRoleSupabaseClient(),
  };
}

export async function createRelationshipAction(input: CreditRelationshipInput) {
  const ctx = await requireAuthContext();
  const rel = await createCreditRelationship(ctx, input);
  revalidatePath("/credit-cards");
  return rel;
}

export async function updateRelationshipAction(relationshipId: string, patch: Partial<CreditRelationshipInput>) {
  const ctx = await requireAuthContext();
  const rel = await updateCreditRelationship(ctx, relationshipId, patch);
  revalidatePath("/credit-cards");
  return rel;
}

export async function addCardToRelationshipAction(relationshipId: string, accountId: string) {
  const ctx = await requireAuthContext();
  await addCardToRelationship(ctx, relationshipId, accountId);
  revalidatePath("/credit-cards");
  revalidatePath(`/credit-cards/${accountId}`);
}

export async function removeCardFromRelationshipAction(relationshipId: string, accountId: string) {
  const ctx = await requireAuthContext();
  await removeCardFromRelationship(ctx, relationshipId, accountId);
  revalidatePath("/credit-cards");
  revalidatePath(`/credit-cards/${accountId}`);
}

export async function listRelationshipMembersAction(relationshipId: string) {
  const ctx = await requireAuthContext();
  return listRelationshipMembers(ctx, relationshipId);
}

export async function getStatementTransactionsAction(obligationId: string) {
  const ctx = await requireAuthContext();
  return getStatementTransactions(ctx, obligationId);
}

export async function getUnbilledCardActivityAction(accountId: string) {
  const ctx = await requireAuthContext();
  return getUnbilledCardActivity(ctx, accountId);
}

export async function setMinimumAmountDueAction(
  obligationId: string,
  amountMinor: number | null,
) {
  const ctx = await requireAuthContext();
  await setObligationMinimumAmountDue(ctx, obligationId, amountMinor);
  revalidatePath("/credit-cards");
}
