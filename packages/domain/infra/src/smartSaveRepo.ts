// Smart Save repo — wrappers for the five SECURITY DEFINER RPCs.

import type { TypedSupabaseClient } from "./supabaseClients.js";

export type SmartSaveAllocationStatus = "confirmed" | "pending_cc" | "released" | "reversed";

// shortcut: status union narrowed from string once generated types regenerated
export interface SmartSaveAllocationRow {
  id: string;
  user_id: string;
  currency: string;
  source_transaction_id: string;
  contribution_minor: number;
  config_snapshot: Record<string, unknown>;
  status: SmartSaveAllocationStatus;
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

/** Returns the allocation ID for a reversed allocation row, or null if none exists. */
export async function findReversedSmartSaveAllocationId(
  client: TypedSupabaseClient,
  userId: string,
  transactionId: string,
): Promise<string | null> {
  const { data, error } = await raw(client)
    .from("smart_save_allocations")
    .select("id")
    .eq("source_transaction_id", transactionId)
    .eq("user_id", userId)
    .eq("status", "reversed")
    .maybeSingle();
  if (error) throw error;
  return (data as { id: string } | null)?.id ?? null;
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

/**
 * Lowers an upcoming occurrence's reservation under the occurrence row lock (no read-modify-write in the
 * client) and writes the audit row. Owner-authorized (auth.uid() must equal userId).
 */
export async function callUnprotectCommitmentOccurrence(
  client: TypedSupabaseClient,
  userId: string,
  occurrenceId: string,
  amountMinor: number,
): Promise<{ occurrence_id: string; reserved_minor: number; prev_minor: number; removed_minor: number }> {
  const { data, error } = await raw(client).rpc("unprotect_commitment_occurrence", {
    p_user_id: userId,
    p_occurrence_id: occurrenceId,
    p_amount_minor: amountMinor,
  });
  if (error) throw error;
  return data as { occurrence_id: string; reserved_minor: number; prev_minor: number; removed_minor: number };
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

// ─── Pool + UI reads (Phase MP14: Web UX) ───────────────────────────────────

export interface SmartSavePoolRow {
  id: string;
  user_id: string;
  currency: string;
  total_captured_minor: number;
  total_pending_cc_minor: number;
  total_released_minor: number;
  total_reversed_minor: number;
}

export async function getSmartSavePool(
  client: TypedSupabaseClient,
  userId: string,
  currency: string,
): Promise<SmartSavePoolRow | null> {
  const { data, error } = await raw(client)
    .from("smart_save_pools")
    .select("id, user_id, currency, total_captured_minor, total_pending_cc_minor, total_released_minor, total_reversed_minor")
    .eq("user_id", userId)
    .eq("currency", currency)
    .maybeSingle();
  if (error) throw error;
  return data as SmartSavePoolRow | null;
}

export async function listSmartSaveConfigs(
  client: TypedSupabaseClient,
  userId: string,
): Promise<SmartSaveConfigRow[]> {
  const { data, error } = await raw(client)
    .from("smart_save_configs")
    .select("id, user_id, currency, exclusion_threshold_minor, tiers, is_enabled")
    .eq("user_id", userId)
    .order("currency");
  if (error) throw error;
  return (data ?? []) as SmartSaveConfigRow[];
}

export interface SmartSaveAllocationListRow {
  id: string;
  currency: string;
  source_transaction_id: string;
  contribution_minor: number;
  status: SmartSaveAllocationStatus;
  created_at: string;
}

/** Allocation row joined with its source transaction fields — for the Activity ledger. */
export interface SmartSaveActivityRow {
  id: string;
  currency: string;
  source_transaction_id: string;
  contribution_minor: number;
  status: SmartSaveAllocationStatus;
  captured_at: string;
  created_at: string;
  transaction: {
    description: string | null;
    occurred_at: string;
    amount_minor: number;
    account_id: string;
    merchant: string | null;
    item_name: string | null;
    type: string;
  } | null;
}

export async function listSmartSaveAllocations(
  client: TypedSupabaseClient,
  userId: string,
  currency?: string,
  limit = 20,
): Promise<SmartSaveAllocationListRow[]> {
  let q = raw(client)
    .from("smart_save_allocations")
    .select("id, currency, source_transaction_id, contribution_minor, status, created_at")
    .eq("user_id", userId)
    .neq("status", "reversed")
    .order("created_at", { ascending: false })
    .limit(limit);
  if (currency) q = q.eq("currency", currency);
  const { data, error } = await q;
  if (error) throw error;
  return (data ?? []) as SmartSaveAllocationListRow[];
}

/** Batch-fetches active (non-reversed) allocations for a specific set of transaction IDs. */
export async function listSmartSaveAllocationsByTransactionIds(
  client: TypedSupabaseClient,
  userId: string,
  transactionIds: string[],
): Promise<SmartSaveAllocationListRow[]> {
  if (transactionIds.length === 0) return [];
  const { data, error } = await raw(client)
    .from("smart_save_allocations")
    .select("id, currency, source_transaction_id, contribution_minor, status, created_at")
    .eq("user_id", userId)
    .in("source_transaction_id", transactionIds)
    .neq("status", "reversed");
  if (error) throw error;
  return (data ?? []) as SmartSaveAllocationListRow[];
}

/** Lists allocations joined with their source transaction for the Activity ledger. */
export async function listSmartSaveActivity(
  client: TypedSupabaseClient,
  userId: string,
  opts: {
    currency?: string;
    status?: SmartSaveAllocationStatus | "all";
    capturedBefore?: string;
    limit?: number;
  } = {},
): Promise<{ items: SmartSaveActivityRow[]; nextCursor: string | null }> {
  const limit = opts.limit ?? 20;

  let q = raw(client)
    .from("smart_save_allocations")
    .select(`
      id, currency, source_transaction_id, contribution_minor, status, captured_at, created_at,
      transaction:transactions!source_transaction_id(description, occurred_at, amount_minor, account_id, merchant, item_name, type)
    `)
    .eq("user_id", userId)
    .order("captured_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(limit + 1);

  if (opts.currency) q = q.eq("currency", opts.currency);
  if (opts.status && opts.status !== "all") q = q.eq("status", opts.status);
  if (opts.capturedBefore) {
    // Cursor format: "${captured_at}|${id}" for compound tie-breaker.
    // Falls back to plain timestamp for backward compat.
    const sep = opts.capturedBefore.indexOf("|");
    if (sep !== -1) {
      const ts = opts.capturedBefore.slice(0, sep);
      const id = opts.capturedBefore.slice(sep + 1);
      q = q.or(`captured_at.lt.${ts},and(captured_at.eq.${ts},id.lt.${id})`);
    } else {
      q = q.lt("captured_at", opts.capturedBefore);
    }
  }

  const { data, error } = await q;
  if (error) throw error;

  const rows = (data ?? []) as SmartSaveActivityRow[];
  const hasMore = rows.length > limit;
  if (hasMore) rows.pop();

  const last = rows[rows.length - 1];
  return {
    items: rows,
    nextCursor: hasMore && last ? `${last.captured_at}|${last.id}` : null,
  };
}

/** Marks a transaction as excluded from Smart Save — prevents future recapture. */
export async function createSmartSaveExclusion(
  client: TypedSupabaseClient,
  userId: string,
  transactionId: string,
  reason?: string,
): Promise<void> {
  const { error } = await raw(client)
    .from("smart_save_exclusions")
    .insert({ user_id: userId, transaction_id: transactionId, reason: reason ?? null });
  if (error && error.code !== "23505") throw error; // 23505 = already excluded, idempotent
}

/** Removes a Smart Save exclusion — the transaction is eligible for future contributions again. */
export async function removeSmartSaveExclusion(
  client: TypedSupabaseClient,
  userId: string,
  transactionId: string,
): Promise<void> {
  const { error } = await raw(client)
    .from("smart_save_exclusions")
    .delete()
    .eq("user_id", userId)
    .eq("transaction_id", transactionId);
  if (error) throw error;
}

/** Create or replace the Smart Save config for a currency. Used during activation. */
export async function upsertSmartSaveConfig(
  client: TypedSupabaseClient,
  userId: string,
  currency: string,
  tiers: SmartSaveTierJson[],
  exclusionThresholdMinor: number,
  isEnabled: boolean,
): Promise<SmartSaveConfigRow> {
  const { data, error } = await raw(client)
    .from("smart_save_configs")
    .upsert(
      { user_id: userId, currency, tiers, exclusion_threshold_minor: exclusionThresholdMinor, is_enabled: isEnabled },
      { onConflict: "user_id,currency" },
    )
    .select("id, user_id, currency, exclusion_threshold_minor, tiers, is_enabled")
    .single();
  if (error) throw error;
  return data as SmartSaveConfigRow;
}

/** Flip is_enabled on an existing config (pause / resume). No-op if config doesn't exist. */
export async function setSmartSaveConfigEnabled(
  client: TypedSupabaseClient,
  userId: string,
  currency: string,
  isEnabled: boolean,
): Promise<void> {
  const { error } = await raw(client)
    .from("smart_save_configs")
    .update({ is_enabled: isEnabled })
    .eq("user_id", userId)
    .eq("currency", currency);
  if (error) throw error;
}

/**
 * Returns the count of 'reversed' events for a given allocation.
 * Used by the caller to build the idempotency key: `recapture:{txId}:{count}`.
 */
export async function countReversedSmartSaveEvents(
  client: TypedSupabaseClient,
  userId: string,
  allocationId: string,
): Promise<number> {
  const { count, error } = await raw(client)
    .from("smart_save_events")
    .select("id", { count: "exact", head: true })
    .eq("user_id", userId)
    .eq("allocation_id", allocationId)
    .eq("event_type", "reversed");
  if (error) throw error;
  return count ?? 0;
}

export interface CallRecaptureSmartSaveInput {
  transactionId: string;
  contributionMinor: number;
  configSnapshot: Record<string, unknown>;
  currency: string;
  idempotencyKey: string;
}

/** Calls the `recapture_smart_save` RPC for a previously-reversed allocation. */
export async function callRecaptureSmartSave(
  client: TypedSupabaseClient,
  userId: string,
  input: CallRecaptureSmartSaveInput,
): Promise<{ allocation_id: string; idempotent: boolean }> {
  const { data, error } = await raw(client).rpc("recapture_smart_save", {
    p_user_id:            userId,
    p_transaction_id:     input.transactionId,
    p_contribution_minor: input.contributionMinor,
    p_config_snapshot:    input.configSnapshot,
    p_currency:           input.currency,
    p_idempotency_key:    input.idempotencyKey,
  });
  if (error) throw error;
  return data as { allocation_id: string; idempotent: boolean };
}

/**
 * Calls the `release_smart_save` SECURITY DEFINER RPC to release virtual allocation.
 * Does NOT transfer money; only reduces the pool's total_released_minor.
 */
export async function callReleaseSmartSave(
  client: TypedSupabaseClient,
  userId: string,
  amountMinor: number,
  currency: string,
  idempotencyKey: string,
): Promise<{ event_id: string; released_minor: number; idempotent: boolean }> {
  const { data, error } = await raw(client).rpc("release_smart_save", {
    p_user_id:         userId,
    p_amount_minor:    amountMinor,
    p_currency:        currency,
    p_idempotency_key: idempotencyKey,
  });
  if (error) throw error;
  return data as { event_id: string; released_minor: number; idempotent: boolean };
}

// ── Account selection (Phase 1) ───────────────────────────────────────────────

export type SmartSaveConfigAccountRow = {
  id: string;
  config_id: string;
  account_id: string;
  currency: string;
  created_at: string;
};

export async function isAccountSelectedForSmartSave(
  client: TypedSupabaseClient,
  userId: string,
  accountId: string,
  configId: string,
): Promise<boolean> {
  const { data, error } = await raw(client)
    .from("smart_save_config_accounts")
    .select("id")
    .eq("account_id", accountId)
    .eq("config_id", configId)
    .maybeSingle();
  if (error) throw error;
  return data !== null;
}

export async function listSmartSaveSelectedAccounts(
  client: TypedSupabaseClient,
  userId: string,
  configId: string,
): Promise<SmartSaveConfigAccountRow[]> {
  const { data, error } = await raw(client)
    .from("smart_save_config_accounts")
    .select("*")
    .eq("config_id", configId)
    .order("created_at", { ascending: true });
  if (error) throw error;
  return (data ?? []) as SmartSaveConfigAccountRow[];
}

export async function addSmartSaveSelectedAccount(
  client: TypedSupabaseClient,
  userId: string,
  configId: string,
  accountId: string,
  currency: string,
): Promise<SmartSaveConfigAccountRow> {
  const { data, error } = await raw(client)
    .from("smart_save_config_accounts")
    .insert({ config_id: configId, account_id: accountId, currency })
    .select()
    .single();
  if (error) throw error;
  return data as SmartSaveConfigAccountRow;
}

export async function removeSmartSaveSelectedAccount(
  client: TypedSupabaseClient,
  userId: string,
  configId: string,
  accountId: string,
): Promise<void> {
  const { error } = await raw(client)
    .from("smart_save_config_accounts")
    .delete()
    .eq("config_id", configId)
    .eq("account_id", accountId);
  if (error) throw error;
}
