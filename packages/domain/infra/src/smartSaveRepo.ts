// Smart Save repo — wrappers for the five SECURITY DEFINER RPCs.
//
// smart_save_* tables and RPCs are not yet in generated/database.types.ts
// (regenerate with Supabase MCP after next prod apply). Until then, every
// call that hits these tables uses `(client as any)` to bypass type-checks.
// Logic is correct; types will narrow once the generated types are refreshed.

import type { TypedSupabaseClient } from "./supabaseClients.js";

// shortcut: status union narrowed from string once generated types regenerated
export interface SmartSaveAllocationRow {
  id: string;
  user_id: string;
  currency: string;
  source_transaction_id: string;
  contribution_minor: number;
  config_snapshot: Record<string, unknown>;
  status: "confirmed" | "pending_cc" | "reversed";
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function raw(client: TypedSupabaseClient) { return client as any; }

export async function findSmartSaveAllocationByTransaction(
  client: TypedSupabaseClient,
  userId: string,
  transactionId: string,
): Promise<SmartSaveAllocationRow | null> {
  const { data, error } = await raw(client)
    .from("smart_save_allocations")
    .select("id, user_id, currency, source_transaction_id, contribution_minor, config_snapshot, status")
    .eq("source_transaction_id", transactionId)
    .eq("user_id", userId)
    .neq("status", "reversed")
    .maybeSingle();
  if (error) throw error;
  return data as SmartSaveAllocationRow | null;
}

export async function callReverseSmartSave(
  client: TypedSupabaseClient,
  userId: string,
  allocationId: string,
  idempotencyKey: string,
): Promise<{ allocation_id: string; idempotent: boolean; status: string }> {
  const { data, error } = await raw(client).rpc("reverse_smart_save", {
    p_user_id: userId,
    p_allocation_id: allocationId,
    p_idempotency_key: idempotencyKey,
  });
  if (error) throw error;
  return data as { allocation_id: string; idempotent: boolean; status: string };
}

export async function callReserveCommitmentOccurrence(
  client: TypedSupabaseClient,
  userId: string,
  occurrenceId: string,
  additionalMinor: number,
): Promise<{ occurrence_id: string; reserved_minor: number; prev_minor: number; clamped: boolean }> {
  const { data, error } = await raw(client).rpc("reserve_commitment_occurrence", {
    p_user_id: userId,
    p_occurrence_id: occurrenceId,
    p_additional_minor: additionalMinor,
  });
  if (error) throw error;
  return data as { occurrence_id: string; reserved_minor: number; prev_minor: number; clamped: boolean };
}
