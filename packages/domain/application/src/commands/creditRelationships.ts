import { sharedFacilityCardSchema } from "@spencare/validation";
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
  paymentSourceAccountId?: string | null;
  closedAt?: string | null;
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
  payment_source_account_id?: string | null; closed_at?: string | null;
  created_at: string; updated_at: string;
};

function rowToRelationship(r: RelRow): CreditRelationship {
  return {
    id: r.id,
    userId: r.user_id,
    name: r.name,
    creditLimitMinor: r.credit_limit_minor,
    currency: r.currency,
    paymentSourceAccountId: r.payment_source_account_id ?? null,
    closedAt: r.closed_at ?? null,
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
    .select("id, user_id, name, credit_limit_minor, currency, payment_source_account_id, closed_at, created_at, updated_at")
    .single();
  if (error) throw new Error(`create_credit_relationship_failed: ${(error as { message: string }).message}`);
  return rowToRelationship(data as RelRow);
}

export async function createCreditRelationshipWithCards(
  ctx: AuthContext,
  input: CreditRelationshipInput & { accountIds: string[] },
): Promise<CreditRelationship> {
  const accountIds = [...new Set(input.accountIds)];
  if (accountIds.length < 2) throw new Error("shared_relationship_requires_two_cards");
  const { data, error } = await ctx.supabase.rpc("create_cc_relationship_with_cards" as never, {
    p_user_id: ctx.userId,
    p_name: input.name.trim(),
    p_credit_limit_minor: input.creditLimitMinor,
    p_currency: input.currency ?? "INR",
    p_account_ids: accountIds,
  } as never);
  if (error) throw new Error(`create_cc_relationship_with_cards_failed: ${(error as { message: string }).message}`);
  const row = (Array.isArray(data) ? data[0] : data) as RelRow | null;
  if (!row) throw new Error("create_cc_relationship_with_cards_failed: no_relationship_returned");
  return rowToRelationship(row);
}

export interface NewPhysicalCardInput {
  name: string;
  outstandingMinor: number;
  statementCloseDay?: number | null;
  paymentDueDay?: number | null;
  dueDateRelationship?: "same_month" | "following_month" | null;
  institution: string;
  last4: string;
  cardNetwork: string;
}

export interface CreateRelationshipWithNewCardsInput extends CreditRelationshipInput {
  cards: NewPhysicalCardInput[];
  paymentSourceAccountId?: string | null;
}

export async function createCreditRelationshipWithNewCards(
  ctx: AuthContext,
  input: CreateRelationshipWithNewCardsInput,
): Promise<CreditRelationship> {
  if (input.cards.length < 2) throw new Error("shared_relationship_requires_two_cards");
  // Every card is validated against the same schema the wizard's client-side
  // validation and this command share (@spencare/validation's
  // sharedFacilityCardSchema) -- single source of truth, not duplicated
  // per-field checks. Failures are translated to the established
  // cross-layer error codes: "invalid_outstanding" matches the RPC's own
  // defense-in-depth exception name for this field (see
  // create_cc_relationship_with_new_cards), and "invalid_account_identity"
  // matches the existing institution/last4 trigger convention used by
  // createAccount/updateAccount.
  for (const card of input.cards) {
    const parsed = sharedFacilityCardSchema.safeParse(card);
    if (!parsed.success) {
      const field = parsed.error.issues[0]?.path[0];
      if (field === "outstandingMinor") throw new Error("invalid_outstanding");
      if (field === "institution" || field === "last4" || field === "cardNetwork") throw new Error("invalid_account_identity");
      throw new Error(`invalid_card: ${parsed.error.issues[0]?.message ?? "Invalid card details."}`);
    }
  }
  const { data, error } = await ctx.supabase.rpc("create_cc_relationship_with_new_cards" as never, {
    p_user_id: ctx.userId,
    p_name: input.name.trim(),
    p_credit_limit_minor: input.creditLimitMinor,
    p_currency: input.currency ?? "INR",
    p_cards: input.cards.map((c) => ({
      name: c.name,
      outstandingMinor: c.outstandingMinor,
      statementCloseDay: c.statementCloseDay ?? null,
      paymentDueDay: c.paymentDueDay ?? null,
      dueDateRelationship: c.dueDateRelationship ?? "following_month",
      institution: c.institution,
      last4: c.last4,
      cardNetwork: c.cardNetwork,
    })),
    p_payment_source_account_id: input.paymentSourceAccountId ?? null,
  } as never);
  if (error) throw new Error(`create_cc_relationship_with_new_cards_failed: ${(error as { message: string }).message}`);
  const row = (Array.isArray(data) ? data[0] : data) as RelRow | null;
  if (!row) throw new Error("create_cc_relationship_with_new_cards_failed: no_relationship_returned");
  return rowToRelationship(row);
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

  // Metadata (name/currency) uses the restricted direct path; the shared limit
  // is only mutable through the audited SECURITY DEFINER RPC.
  const meta: Record<string, unknown> = {};
  if (patch.name != null) meta.name = patch.name.trim();
  if (patch.currency != null) meta.currency = patch.currency;

  let relationship: CreditRelationship | null = null;

  if (Object.keys(meta).length > 0) {
    meta.updated_at = new Date().toISOString();
    const { data, error } = await ctx.supabase
      .from("cc_credit_relationships" as never)
      .update(meta as never)
      .eq("id", relationshipId)
      .eq("user_id", ctx.userId)
      .select("id, user_id, name, credit_limit_minor, currency, payment_source_account_id, closed_at, created_at, updated_at")
      .single();
    if (error) throw new Error(`update_credit_relationship_failed: ${(error as { message: string }).message}`);
    relationship = rowToRelationship(data as RelRow);
  }

  if (patch.creditLimitMinor != null) {
    const { data, error } = await ctx.supabase.rpc("update_cc_relationship_limit" as never, {
      p_user_id: ctx.userId,
      p_relationship_id: relationshipId,
      p_credit_limit_minor: patch.creditLimitMinor,
      p_actor: "web",
    } as never);
    if (error) throw new Error(`update_credit_relationship_failed: ${(error as { message: string }).message}`);
    const row = (Array.isArray(data) ? data[0] : data) as RelRow | null;
    if (!row) throw new Error("update_credit_relationship_failed: no_relationship_returned");
    relationship = rowToRelationship(row);
  }

  if (relationship) return relationship;

  // Nothing to change: return the current relationship.
  const { data, error } = await ctx.supabase
    .from("cc_credit_relationships" as never)
    .select("id, user_id, name, credit_limit_minor, currency, payment_source_account_id, closed_at, created_at, updated_at")
    .eq("id", relationshipId)
    .eq("user_id", ctx.userId)
    .single();
  if (error) throw new Error(`update_credit_relationship_failed: ${(error as { message: string }).message}`);
  return rowToRelationship(data as RelRow);
}

export async function listCreditRelationships(
  ctx: AuthContext,
): Promise<CreditRelationship[]> {
  const { data, error } = await ctx.supabase
    .from("cc_credit_relationships" as never)
    .select("id, user_id, name, credit_limit_minor, currency, payment_source_account_id, closed_at, created_at, updated_at")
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
    .select("id, user_id, name, credit_limit_minor, currency, payment_source_account_id, closed_at, created_at, updated_at")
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
  const { error } = await ctx.supabase.rpc("add_cc_relationship_member" as never, {
    p_relationship_id: relationshipId,
    p_account_id: accountId,
    p_user_id: ctx.userId,
  } as never);
  if (error) throw new Error(`add_card_to_relationship_failed: ${(error as { message: string }).message}`);
}

export async function removeCardFromRelationship(
  ctx: AuthContext,
  relationshipId: string,
  accountId: string,
  individualLimitMinor: number,
): Promise<void> {
  if (!Number.isSafeInteger(individualLimitMinor) || individualLimitMinor <= 0) {
    throw new Error("remove_card_from_relationship_failed: valid_individual_limit_required");
  }
  const { data, error } = await ctx.supabase.rpc("remove_cc_relationship_member" as never, {
    p_relationship_id: relationshipId,
    p_account_id: accountId,
    p_user_id: ctx.userId,
    p_individual_limit_minor: individualLimitMinor,
  } as never);
  if (error) throw new Error(`remove_card_from_relationship_failed: ${(error as { message: string }).message}`);
  if (!data) throw new Error("remove_card_from_relationship_failed: member_not_found");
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

export async function setRelationshipPaymentSource(
  ctx: AuthContext,
  relationshipId: string,
  accountId: string | null,
): Promise<CreditRelationship> {
  const { data, error } = await ctx.supabase.rpc("set_cc_relationship_payment_source" as never, {
    p_user_id: ctx.userId,
    p_relationship_id: relationshipId,
    p_account_id: accountId,
    p_actor: "web",
  } as never);
  if (error) throw new Error(`set_relationship_payment_source_failed: ${(error as { message: string }).message}`);
  const row = (Array.isArray(data) ? data[0] : data) as RelRow | null;
  if (!row) throw new Error("set_relationship_payment_source_failed: no_relationship_returned");
  return rowToRelationship(row);
}

export async function closeCreditRelationship(
  ctx: AuthContext,
  relationshipId: string,
): Promise<CreditRelationship> {
  const { data, error } = await ctx.supabase.rpc("close_cc_relationship" as never, {
    p_user_id: ctx.userId,
    p_relationship_id: relationshipId,
    p_actor: "web",
  } as never);
  if (error) throw new Error(`close_credit_relationship_failed: ${(error as { message: string }).message}`);
  const row = (Array.isArray(data) ? data[0] : data) as RelRow | null;
  if (!row) throw new Error("close_credit_relationship_failed: no_relationship_returned");
  return rowToRelationship(row);
}
