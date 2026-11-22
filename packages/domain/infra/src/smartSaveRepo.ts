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

// ---------------------------------------------------------------------------
// Smart Save config + pool reads (Phase 3C: vertical slice + Safe-to-Spend)
// ---------------------------------------------------------------------------

/** Raw DB shape of a tier from the `tiers` JSONB array — fields are numbers, not bigints. */
export interface SmartSaveTierJson {
  minAmountMinor: number;
  maxAmountMinor: number | null;
  roundUpToMinor: number;
  fixedContributionMinor: number;
  percentageNumerator: number;
  percentageDenominator: number;
}

export interface SmartSaveConfigRow {
  id: string;
  user_id: string;
  currency: string;
  exclusion_threshold_minor: number;
  tiers: SmartSaveTierJson[];
  is_enabled: boolean;
}

/** Returns the user's Smart Save config for a given currency, or null if none exists. */
export async function getSmartSaveConfig(
  client: TypedSupabaseClient,
  userId: string,
  currency: string,
): Promise<SmartSaveConfigRow | null> {
  const { data, error } = await raw(client)
    .from("smart_save_configs")
    .select("id, user_id, currency, exclusion_threshold_minor, tiers, is_enabled")
    .eq("user_id", userId)
    .eq("currency", currency)
    .maybeSingle();
  if (error) throw error;
  return data as SmartSaveConfigRow | null;
}

/** Returns true when the transaction has an active Smart Save exclusion entry. */
export async function checkSmartSaveExclusion(
  client: TypedSupabaseClient,
  userId: string,
  transactionId: string,
): Promise<boolean> {
  const { data, error } = await raw(client)
    .from("smart_save_exclusions")
    .select("id")
    .eq("user_id", userId)
    .eq("transaction_id", transactionId)
    .maybeSingle();
  if (error) throw error;
  return data !== null;
}

/**
 * Returns the confirmed Smart Save reserved amount in minor units for the user's
 * currency pool. Returns 0 when no pool exists (Smart Save not yet activated).
 * confirmed = total_captured - total_released - total_reversed
 */
export async function getSmartSaveConfirmedMinor(
  client: TypedSupabaseClient,
  userId: string,
  currency: string,
): Promise<number> {
  const { data, error } = await raw(client)
    .from("smart_save_pools")
    .select("total_captured_minor, total_released_minor, total_reversed_minor")
    .eq("user_id", userId)
    .eq("currency", currency)
    .maybeSingle();
  if (error) throw error;
  if (!data) return 0;
  return (data.total_captured_minor - data.total_released_minor - data.total_reversed_minor) as number;
}

export interface CallCaptureSmartSaveInput {
  transactionId: string;
  contributionMinor: number;
  configSnapshot: Record<string, unknown>;
  currency: string;
  accountId: string;
  idempotencyKey: string;
}

/** Calls the `capture_smart_save` SECURITY DEFINER RPC to record a virtual allocation. */
export async function callCaptureSmartSave(
  client: TypedSupabaseClient,
  userId: string,
  input: CallCaptureSmartSaveInput,
): Promise<{ allocation_id: string; idempotent: boolean }> {
  const { data, error } = await raw(client).rpc("capture_smart_save", {
    p_user_id: userId,
    p_transaction_id: input.transactionId,
    p_contribution_minor: input.contributionMinor,
    p_config_snapshot: input.configSnapshot,
    p_currency: input.currency,
    p_account_id: input.accountId,
    p_idempotency_key: input.idempotencyKey,
  });
  if (error) throw error;
  return data as { allocation_id: string; idempotent: boolean };
}

/** Logs a failed capture attempt to smart_save_events and enqueues a retry via smart_save_outbox. */
export async function logSmartSaveCaptureFailure(
  client: TypedSupabaseClient,
  userId: string,
  transactionId: string,
  amountMinor: number,
  currency: string,
  accountId: string,
  errorMsg: string,
): Promise<void> {
  const { error } = await raw(client).rpc("log_smart_save_capture_failure", {
    p_user_id:        userId,
    p_transaction_id: transactionId,
    p_amount_minor:   amountMinor,
    p_currency:       currency,
    p_account_id:     accountId,
    p_error_msg:      errorMsg.slice(0, 500),
  });
  if (error) throw error;
}

export interface CaptureRetry {
  transactionId: string;
  accountId: string;
  amountMinor: number;
}

/** Returns failed capture events where no allocation exists yet — these need to be retried. */
export async function getPendingCaptureRetries(
  client: TypedSupabaseClient,
  userId: string,
  currency: string,
): Promise<CaptureRetry[]> {
  const { data, error } = await raw(client).rpc("get_pending_capture_retries", {
    p_user_id:  userId,
    p_currency: currency,
  });
  if (error) throw error;
  return ((data ?? []) as Array<{ transaction_id: string; account_id: string; amount_minor: number }>).map(
    (r) => ({ transactionId: r.transaction_id, accountId: r.account_id, amountMinor: r.amount_minor }),
  );
}

// ─── Outbox claim lifecycle (Phase 3C.6) ────────────────────────────────────

export interface SmartSaveEvent {
  id: string;
  user_id: string;
  event_type: string;
  currency: string;
  metadata: Record<string, unknown>;
}

/** A smart_save_outbox row returned by claim_capture_retries — includes lease fields. */
export interface ClaimedOutboxJob {
  id: string;
  user_id: string;
  event_id: string;
  status: string;
  attempts: number;
  claimed_at: string | null;
  lease_expires_at: string | null;
  claim_token: string | null;
  last_error: string | null;
}

export async function getSmartSaveEvent(
  client: TypedSupabaseClient,
  eventId: string,
): Promise<SmartSaveEvent | null> {
  const { data, error } = await raw(client)
    .from("smart_save_events")
    .select("id, user_id, event_type, currency, metadata")
    .eq("id", eventId)
    .single();
  if (error) return null;
  return data as SmartSaveEvent;
}

export async function claimCaptureRetries(
  client: TypedSupabaseClient,
  batchSize = 50,
  leaseSeconds = 600,
): Promise<ClaimedOutboxJob[]> {
  const { data, error } = await raw(client).rpc("claim_capture_retries", {
    p_batch_size:    batchSize,
    p_lease_seconds: leaseSeconds,
  });
  if (error) throw error;
  return (data ?? []) as ClaimedOutboxJob[];
}

export async function markOutboxDone(
  client: TypedSupabaseClient,
  outboxId: string,
  claimToken: string,
): Promise<void> {
  const { error } = await raw(client).rpc("mark_outbox_done", {
    p_outbox_id:   outboxId,
    p_claim_token: claimToken,
  });
  if (error) throw error;
}

export async function markOutboxDeadLetter(
  client: TypedSupabaseClient,
  outboxId: string,
  claimToken: string,
  errorMessage: string,
): Promise<void> {
  const { error } = await raw(client).rpc("mark_outbox_dead_letter", {
    p_outbox_id:   outboxId,
    p_claim_token: claimToken,
    p_error:       errorMessage.slice(0, 500),
  });
  if (error) throw error;
}

export async function releaseOutboxClaim(
  client: TypedSupabaseClient,
  outboxId: string,
  claimToken: string,
  errorMessage?: string,
): Promise<void> {
  const { error } = await raw(client).rpc("release_outbox_claim", {
    p_outbox_id:   outboxId,
    p_claim_token: claimToken,
    p_error:       errorMessage != null ? errorMessage.slice(0, 500) : null,
  });
  if (error) throw error;
}
