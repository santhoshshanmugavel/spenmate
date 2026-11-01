import type { TypedSupabaseClient } from "./supabaseClients.js";

export interface CreditLimitGroupRow {
  id: string;
  user_id: string;
  name: string;
  limit_minor: number;
  created_at: string;
  updated_at: string;
}

export interface CreateCreditLimitGroupPatch {
  name: string;
  limitMinor: number;
}

export async function listCreditLimitGroups(
  client: TypedSupabaseClient,
  userId: string,
): Promise<CreditLimitGroupRow[]> {
  const { data } = await client
    .from("credit_limit_groups" as never)
    .select("id, user_id, name, limit_minor, created_at, updated_at")
    .eq("user_id", userId)
    .order("name");
  return (data ?? []) as CreditLimitGroupRow[];
}

export async function getCreditLimitGroup(
  client: TypedSupabaseClient,
  userId: string,
  groupId: string,
): Promise<CreditLimitGroupRow | null> {
  const { data } = await client
    .from("credit_limit_groups" as never)
    .select("id, user_id, name, limit_minor, created_at, updated_at")
    .eq("user_id", userId)
    .eq("id", groupId)
    .single();
  return (data ?? null) as CreditLimitGroupRow | null;
}

export async function createCreditLimitGroup(
  client: TypedSupabaseClient,
  userId: string,
  patch: CreateCreditLimitGroupPatch,
): Promise<CreditLimitGroupRow> {
  const { data, error } = await client
    .from("credit_limit_groups" as never)
    .insert({ user_id: userId, name: patch.name, limit_minor: patch.limitMinor } as never)
    .select("id, user_id, name, limit_minor, created_at, updated_at")
    .single();
  if (error) throw error;
  return data as CreditLimitGroupRow;
}

export async function updateCreditLimitGroup(
  client: TypedSupabaseClient,
  userId: string,
  groupId: string,
  patch: Partial<CreateCreditLimitGroupPatch>,
): Promise<CreditLimitGroupRow> {
  const updates: Record<string, unknown> = {};
  if (patch.name !== undefined) updates.name = patch.name;
  if (patch.limitMinor !== undefined) updates.limit_minor = patch.limitMinor;
  const { data, error } = await client
    .from("credit_limit_groups" as never)
    .update(updates as never)
    .eq("user_id", userId)
    .eq("id", groupId)
    .select("id, user_id, name, limit_minor, created_at, updated_at")
    .single();
  if (error) throw error;
  return data as CreditLimitGroupRow;
}

export async function deleteCreditLimitGroup(
  client: TypedSupabaseClient,
  userId: string,
  groupId: string,
): Promise<void> {
  const { error } = await client
    .from("credit_limit_groups" as never)
    .delete()
    .eq("user_id", userId)
    .eq("id", groupId);
  if (error) throw error;
}
