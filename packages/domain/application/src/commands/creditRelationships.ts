import type { AuthContext } from "../types.js";

export interface CreditRelationshipInput {
  name: string;
  creditLimitMinor: number;
  currency?: string;
}

export interface CreditRelationship {
  id: string;
  userId: string;
  name: string;
  creditLimitMinor: number;
  currency: string;
  createdAt: string;
  updatedAt: string;
}

export interface CreditRelationshipAccounting {
  relationshipId: string;
  creditLimitMinor: number;
  groupUsedMinor: number;
  groupAvailableMinor: number;
  groupUtilizationPercent: number;
  memberCount: number;
}

type RelRow = {
  id: string; user_id: string; name: string;
  credit_limit_minor: number; currency: string;
  created_at: string; updated_at: string;
};

function rowToRelationship(r: RelRow): CreditRelationship {
  return {
    id: r.id,
    userId: r.user_id,
    name: r.name,
    creditLimitMinor: r.credit_limit_minor,
    currency: r.currency,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

export async function createCreditRelationship(
  ctx: AuthContext,
  input: CreditRelationshipInput,
): Promise<CreditRelationship> {
  const { data, error } = await ctx.supabase
    .from("cc_credit_relationships" as never)
    .insert({
      user_id: ctx.userId,
      name: input.name.trim(),
      credit_limit_minor: input.creditLimitMinor,
      currency: input.currency ?? "INR",
    } as never)
    .select("id, user_id, name, credit_limit_minor, currency, created_at, updated_at")
    .single();
  if (error) throw new Error(`create_credit_relationship_failed: ${(error as { message: string }).message}`);
  return rowToRelationship(data as RelRow);
}

export async function updateCreditRelationship(
  ctx: AuthContext,
  relationshipId: string,
  patch: Partial<CreditRelationshipInput>,
): Promise<CreditRelationship> {
  if (patch.currency != null) {
    const { count, error: countError } = await ctx.supabase
      .from("cc_credit_relationship_members" as never)
      .select("*", { count: "exact", head: true } as never)
      .eq("relationship_id", relationshipId)
      .eq("user_id", ctx.userId) as unknown as { count: number | null; error: { message: string } | null };
    if (countError) throw new Error(`update_credit_relationship_failed: ${countError.message}`);
    if ((count ?? 0) > 0) throw new Error("update_credit_relationship_failed: cc_relationship_currency_locked");
  }

  const update: Record<string, unknown> = { updated_at: new Date().toISOString() };
  if (patch.name != null) update.name = patch.name.trim();
  if (patch.creditLimitMinor != null) update.credit_limit_minor = patch.creditLimitMinor;
  if (patch.currency != null) update.currency = patch.currency;

  const { data, error } = await ctx.supabase
    .from("cc_credit_relationships" as never)
    .update(update as never)
    .eq("id", relationshipId)
    .eq("user_id", ctx.userId)
    .select("id, user_id, name, credit_limit_minor, currency, created_at, updated_at")
    .single();
  if (error) throw new Error(`update_credit_relationship_failed: ${(error as { message: string }).message}`);
  return rowToRelationship(data as RelRow);
}

export async function listCreditRelationships(
  ctx: AuthContext,
): Promise<CreditRelationship[]> {
  const { data, error } = await ctx.supabase
    .from("cc_credit_relationships" as never)
    .select("id, user_id, name, credit_limit_minor, currency, created_at, updated_at")
    .eq("user_id", ctx.userId)
    .order("name", { ascending: true });
  if (error) throw new Error(`list_credit_relationships_failed: ${(error as { message: string }).message}`);
  return ((data ?? []) as RelRow[]).map(rowToRelationship);
}

export async function getRelationshipForAccount(
  ctx: AuthContext,
  accountId: string,
): Promise<CreditRelationship | null> {
  const { data: member } = await ctx.supabase
    .from("cc_credit_relationship_members" as never)
    .select("relationship_id")
    .eq("account_id", accountId)
    .eq("user_id", ctx.userId)
    .maybeSingle();
  if (!member) return null;
  const m = member as { relationship_id: string };

  const { data, error } = await ctx.supabase
    .from("cc_credit_relationships" as never)
    .select("id, user_id, name, credit_limit_minor, currency, created_at, updated_at")
    .eq("id", m.relationship_id)
    .eq("user_id", ctx.userId)
    .maybeSingle();
  if (error || !data) return null;
  return rowToRelationship(data as RelRow);
}

export async function addCardToRelationship(
  ctx: AuthContext,
  relationshipId: string,
  accountId: string,
): Promise<void> {
  const { data: account, error: accountError } = await ctx.supabase
    .from("accounts" as never)
    .select("id, type, user_id, currency")
    .eq("id", accountId)
    .eq("user_id", ctx.userId)
    .maybeSingle();
  if (accountError) throw new Error(`add_card_to_relationship_failed: ${(accountError as { message: string }).message}`);
  if (!account) throw new Error("add_card_to_relationship_failed: account_not_found");
  const acc = account as { id: string; type: string; user_id: string; currency: string };
  if (acc.type !== "credit_card") throw new Error(`add_card_to_relationship_failed: account_not_credit_card`);

  const { data: rel, error: relError } = await ctx.supabase
    .from("cc_credit_relationships" as never)
    .select("currency")
    .eq("id", relationshipId)
    .eq("user_id", ctx.userId)
    .maybeSingle();
  if (relError) throw new Error(`add_card_to_relationship_failed: ${(relError as { message: string }).message}`);
  if (!rel) throw new Error("add_card_to_relationship_failed: relationship_not_found");
  const relationship = rel as { currency: string };

  const accCurrency = (acc.currency ?? "").trim().toUpperCase();
  const relCurrency = (relationship.currency ?? "").trim().toUpperCase();
  if (!accCurrency || !relCurrency || accCurrency !== relCurrency) {
    throw new Error(`add_card_to_relationship_failed: cc_relationship_currency_mismatch`);
  }

  const { error } = await ctx.supabase
    .from("cc_credit_relationship_members" as never)
    .insert({
      relationship_id: relationshipId,
      account_id: accountId,
      user_id: ctx.userId,
    } as never);
  if (error) throw new Error(`add_card_to_relationship_failed: ${(error as { message: string }).message}`);
}

export async function removeCardFromRelationship(
  ctx: AuthContext,
  relationshipId: string,
  accountId: string,
): Promise<void> {
  const { error } = await ctx.supabase
    .from("cc_credit_relationship_members" as never)
    .delete()
    .eq("relationship_id", relationshipId)
    .eq("account_id", accountId)
    .eq("user_id", ctx.userId);
  if (error) throw new Error(`remove_card_from_relationship_failed: ${(error as { message: string }).message}`);
}

export async function listRelationshipMembers(
  ctx: AuthContext,
  relationshipId: string,
): Promise<string[]> {
  const { data, error } = await ctx.supabase
    .from("cc_credit_relationship_members" as never)
    .select("account_id")
    .eq("relationship_id", relationshipId)
    .eq("user_id", ctx.userId);
  if (error) throw new Error(`list_relationship_members_failed: ${(error as { message: string }).message}`);
  return ((data ?? []) as Array<{ account_id: string }>).map((r) => r.account_id);
}

export async function getCreditRelationshipAccounting(
  ctx: AuthContext,
  relationshipId: string,
): Promise<CreditRelationshipAccounting | null> {
  const { data, error } = await ctx.supabase.rpc("get_cc_relationship_accounting" as never, {
    p_user_id:         ctx.userId,
    p_relationship_id: relationshipId,
  } as never);
  if (error) throw new Error(`get_cc_relationship_accounting_failed: ${(error as { message: string }).message}`);
  const row = Array.isArray(data) ? (data as unknown[])[0] : data;
  if (!row) return null;
  const r = row as {
    relationship_id: string;
    credit_limit_minor: number;
    group_used_minor: number;
    group_available_minor: number;
    group_utilization_percent: number;
    member_count: number;
  };
  return {
    relationshipId: r.relationship_id,
    creditLimitMinor: r.credit_limit_minor,
    groupUsedMinor: r.group_used_minor,
    groupAvailableMinor: r.group_available_minor,
    groupUtilizationPercent: r.group_utilization_percent,
    memberCount: r.member_count,
  };
}
