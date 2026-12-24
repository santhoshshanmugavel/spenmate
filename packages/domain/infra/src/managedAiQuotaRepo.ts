import type { TypedSupabaseClient } from "./supabaseClients.js";

export interface ManagedAiQuotaReserveResult {
  /** True if the reservation succeeded and the provider call may proceed. */
  allowed: boolean;
  /** Usage count after this reservation attempt. */
  usedCount: number;
}

/**
 * Atomically reserve one unit of the managed AI daily quota.
 *
 * Called from the resolver (service-role client) BEFORE dispatching any
 * managed OpenCode Console provider call. Calls the `reserve_managed_ai_quota`
 * SECURITY DEFINER RPC (migration 20261224000001).
 *
 * Concurrency guarantee: two concurrent requests at the final slot each
 * attempt the atomic conditional UPDATE; PostgreSQL row-level locking
 * ensures only one succeeds. The other receives allowed=false.
 *
 * @param client       service-role client (bypasses RLS)
 * @param userId       authenticated user ID (from JWT, never client-supplied)
 * @param periodDate   local calendar date string "YYYY-MM-DD"
 * @param limit        configured daily message limit
 */
export async function reserveManagedAiQuota(
  client: TypedSupabaseClient,
  userId: string,
  periodDate: string,
  limit: number,
): Promise<ManagedAiQuotaReserveResult> {
  const { data, error } = await client.rpc("reserve_managed_ai_quota" as never, {
    p_user_id: userId,
    p_period_date: periodDate,
    p_limit: limit,
  } as never);
  if (error) throw error;
  const row = (data as { allowed: boolean; new_used: number }[])?.[0];
  if (!row) throw new Error("reserve_managed_ai_quota returned no rows");
  return { allowed: row.allowed, usedCount: row.new_used };
}

/**
 * Release one previously reserved unit of the managed AI daily quota.
 *
 * Called from server-side code when a managed OpenCode Console provider call
 * fails before a successful customer-visible response is delivered. The
 * reservation was optimistically incremented by reserveManagedAiQuota;
 * this undoes that increment so the customer is not charged for a failed
 * request.
 *
 * Idempotent: a double-release cannot produce a negative value (SQL
 * function floors at 0, WHERE used_count > 0 guard prevents underflow).
 * Non-fatal callers should catch errors — a failed release is logged but
 * must never surface to the customer as a new error.
 *
 * @param client       service-role client (bypasses RLS)
 * @param userId       authenticated user ID (from JWT, never client-supplied)
 * @param periodDate   local calendar date string "YYYY-MM-DD"
 */
export async function releaseManagedAiQuota(
  client: TypedSupabaseClient,
  userId: string,
  periodDate: string,
): Promise<void> {
  const { error } = await client.rpc("release_managed_ai_quota" as never, {
    p_user_id: userId,
    p_period_date: periodDate,
  } as never);
  if (error) throw error;
}

export interface ManagedAiQuotaStatusResult {
  usedCount: number;
}

/**
 * Read the current usage count for a user's quota period (non-incrementing).
 *
 * Called from the quota status API endpoint. Uses the service-role client
 * for a direct SELECT (bypasses RLS; userId is validated by the authenticated
 * session before this is called).
 *
 * @param client     service-role client
 * @param userId     authenticated user ID
 * @param periodDate local calendar date string "YYYY-MM-DD"
 */
export async function getManagedAiQuotaUsed(
  client: TypedSupabaseClient,
  userId: string,
  periodDate: string,
): Promise<number> {
  const { data, error } = await client
    .from("managed_ai_daily_quota" as never)
    .select("used_count")
    .eq("user_id" as never, userId)
    .eq("period_date" as never, periodDate)
    .maybeSingle();
  if (error) throw error;
  const row = data as { used_count: number } | null;
  return row?.used_count ?? 0;
}
