"use server";

import { revalidatePath } from "next/cache";
import {
  createCategory,
  createTransaction,
  createItemizedTransaction,
  deleteTransaction,
  listCategories,
  getTransactionItems,
  listTransactionItemSummaries,
  listTransactions,
  searchTransactions,
  transfer,
  updateTransaction,
  updateItemizedTransaction,
  recordItemRefund,
  listCaptureCandidatesQuery,
  editCaptureCandidate,
  dismissCaptureCandidate,
  acceptCaptureCandidate,
  confirmMerchantForTransaction,
  createMerchant,
  getMerchant,
  type AuthContext,
  type SearchTransactionsOptions,
  type SearchTransactionsResult,
  type EditCaptureCandidateInput,
} from "@spencare/domain-application";
import type {
  CreateCategoryInput,
  CreateTransactionInput,
  CreateItemizedExpenseInput,
  UpdateTransactionInput,
} from "@spencare/validation";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import { createServiceRoleSupabaseClient } from "@/lib/supabase/service";
import { getMerchantLogoSignedUrl, getAsset } from "@spencare/domain-infra";
import { buildMerchantById, type MerchantDisplay } from "@/lib/merchant-display";

/** Every transaction action resolves AuthContext from the verified session -- never a client-supplied user id (system model §22, api-architecture.md §1). */
async function requireAuthContext(): Promise<AuthContext> {
  const supabase = await createServerSupabaseClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) throw new Error("Not authenticated.");
  return {
    userId: user.id,
    email: user.email ?? "",
    supabase,
    serviceRoleSupabase: createServiceRoleSupabaseClient(),
  };
}

export async function listTransactionsAction() {
  const ctx = await requireAuthContext();
  return listTransactions(ctx);
}

/**
 * The Transactions page's canonical search entry point. Delegates
 * straight to the user-scoped `searchTransactions` in domain-
 * application (RLS + explicit user_id check) and returns the raw
 * paginated result for the client to merge into its list. Omitting
 * every option returns the newest page of the user's transactions
 * (the un-filtered browsing default); any combination of search,
 * categoryId, accountId, occurredFrom/To, and cursor narrows the
 * same global dataset server-side -- no field can be derived or
 * filtered on the client.
 */
export async function searchTransactionsAction(
  input: SearchTransactionsOptions = {},
): Promise<SearchTransactionsResult & {
  smartSaveBySrcTxId: Record<string, "confirmed" | "pending_cc">;
  merchantById: Record<string, MerchantDisplay>;
  itemSummaryById: Record<string, { itemCount: number; categoryIds: string[] }>;
}> {
  const ctx = await requireAuthContext();
  const result = await searchTransactions(ctx, input);
  const expenseIds = result.transactions.filter((t) => t.type === "expense").map((t) => t.id);
  const [ssAllocations, merchantById, itemSummaries] = await Promise.all([
    listSmartSaveAllocationsByTransactionIds(ctx.supabase, ctx.userId, expenseIds).catch(() => []),
    buildMerchantById(ctx.supabase, ctx.serviceRoleSupabase, ctx.userId, result.transactions).catch(() => ({})),
    listTransactionItemSummaries(ctx, result.transactions.map((t) => t.id)).catch(() => []),
  ]);
  const smartSaveBySrcTxId: Record<string, "confirmed" | "pending_cc"> = {};
  for (const a of ssAllocations) {
    if (a.status === "confirmed" || a.status === "pending_cc") {
      smartSaveBySrcTxId[a.source_transaction_id] = a.status;
    }
  }
  return {
    ...result,
    smartSaveBySrcTxId,
    merchantById,
    itemSummaryById: Object.fromEntries(itemSummaries.map((s) => [
      s.transaction_id,
      { itemCount: s.item_count, categoryIds: s.category_ids },
    ])),
  };
}

export async function listCategoriesAction() {
  const ctx = await requireAuthContext();
  return listCategories(ctx);
}

export async function createTransactionAction(input: CreateTransactionInput) {
  const ctx = await requireAuthContext();
  const result = await createTransaction.execute(ctx, input);
  if (result.ok) {
    revalidatePath("/cash-flow/transactions");
    revalidatePath("/cash-flow");
  }
  return result;
}

export async function createItemizedTransactionAction(input: CreateItemizedExpenseInput) {
  const ctx = await requireAuthContext();
  const result = await createItemizedTransaction.execute(ctx, input);
  if (result.ok) {
    revalidatePath("/cash-flow/transactions");
    revalidatePath("/cash-flow");
    revalidatePath("/home");
  }
  return result;
}

export async function transferAction(input: {
  fromAccountId: string;
  toAccountId: string;
  amountMinor: number;
  description?: string;
  occurredAt: string;
}) {
  const ctx = await requireAuthContext();
  const result = await transfer.execute(ctx, input);
  if (result.ok) {
    revalidatePath("/cash-flow/transactions");
    revalidatePath("/cash-flow");
  }
  return result;
}

export async function updateTransactionAction(transactionId: string, input: UpdateTransactionInput) {
  const ctx = await requireAuthContext();
  const result = await updateTransaction.execute(ctx, { transactionId, ...input });
  if (result.ok) {
    revalidatePath("/cash-flow/transactions");
    revalidatePath("/cash-flow");
  }
  return result;
}

export async function updateItemizedTransactionAction(
  transactionId: string,
  input: Omit<CreateItemizedExpenseInput, "kind">,
) {
  const ctx = await requireAuthContext();
  const result = await updateItemizedTransaction.execute(ctx, { transactionId, ...input });
  if (result.ok) {
    revalidatePath("/cash-flow/transactions");
    revalidatePath("/cash-flow");
    revalidatePath("/home");
  }
  return result;
}

export async function getTransactionItemsAction(transactionId: string) {
  const ctx = await requireAuthContext();
  return getTransactionItems(ctx, transactionId);
}

export async function recordItemRefundAction(input: {
  transactionId: string;
  itemId: string;
  accountId: string;
  amountMinor: number;
  occurredAt: string;
  description?: string;
}) {
  const ctx = await requireAuthContext();
  const result = await recordItemRefund.execute(ctx, input);
  if (result.ok) {
    revalidatePath("/cash-flow/transactions");
    revalidatePath("/cash-flow");
    revalidatePath("/home");
  }
  return result;
}

export async function deleteTransactionAction(transactionId: string) {
  const ctx = await requireAuthContext();
  const result = await deleteTransaction.execute(ctx, { transactionId });
  if (result.ok) {
    revalidatePath("/cash-flow/transactions");
    revalidatePath("/cash-flow");
  }
  return result;
}

export async function createCategoryAction(input: CreateCategoryInput) {
  const ctx = await requireAuthContext();
  const result = await createCategory.execute(ctx, input);
  if (result.ok) {
    revalidatePath("/cash-flow/transactions");
  }
  return result;
}

// ── Capture candidate review actions ─────────────────────────────────────────

export async function listCaptureCandidatesAction() {
  const ctx = await requireAuthContext();
  return listCaptureCandidatesQuery(ctx, "pending");
}

export async function editCaptureCandidateAction(candidateId: string, input: EditCaptureCandidateInput) {
  const ctx = await requireAuthContext();
  const result = await editCaptureCandidate(ctx, candidateId, input);
  if (result.ok) revalidatePath("/cash-flow/transactions");
  return result;
}

export async function dismissCaptureCandidateAction(candidateId: string) {
  const ctx = await requireAuthContext();
  const result = await dismissCaptureCandidate(ctx, candidateId);
  if (result.ok) revalidatePath("/cash-flow/transactions");
  return result;
}

export async function acceptCaptureCandidateAction(candidateId: string) {
  const ctx = await requireAuthContext();
  const result = await acceptCaptureCandidate(ctx, candidateId);
  if (result.ok) {
    revalidatePath("/cash-flow/transactions");
    revalidatePath("/cash-flow");
    revalidatePath("/home");
  }
  return result;
}

// ── Smart Save transaction actions ────────────────────────────────────────────

import {
  findSmartSaveAllocationByTransaction,
  callReverseSmartSave,
  checkSmartSaveExclusion,
  createSmartSaveExclusion,
  removeSmartSaveExclusion,
  listSmartSaveAllocationsByTransactionIds,
  getTransaction as getTransactionRow,
} from "@spencare/domain-infra";
import type { SmartSaveAllocationRow } from "@spencare/domain-infra";
import { captureExpenseSmartSave, recaptureExpenseSmartSave } from "@spencare/domain-application";

export type SmartSaveTransactionData = {
  allocation: SmartSaveAllocationRow | null;
  excluded: boolean;
};

export async function getSmartSaveAllocationAction(
  transactionId: string,
): Promise<SmartSaveTransactionData> {
  const supabase = await createServerSupabaseClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { allocation: null, excluded: false };

  const [allocation, excluded] = await Promise.all([
    findSmartSaveAllocationByTransaction(supabase, user.id, transactionId),
    checkSmartSaveExclusion(supabase, user.id, transactionId),
  ]);
  return { allocation, excluded };
}

export async function removeFromSmartSaveExclusionAction(
  transactionId: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    const supabase = await createServerSupabaseClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return { ok: false, error: "Not authenticated." };
    await removeSmartSaveExclusion(supabase, user.id, transactionId);
    const existing = await findSmartSaveAllocationByTransaction(supabase, user.id, transactionId);
    if (!existing) {
      const tx = await getTransactionRow(supabase, user.id, transactionId);
      if (tx && tx.type === "expense") {
        const ctx: AuthContext = {
          userId: user.id,
          email: user.email ?? "",
          supabase,
          serviceRoleSupabase: createServiceRoleSupabaseClient(),
        };
        // Check whether the transaction was previously captured then reversed.
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const { data: reversedRow } = await (supabase as any)
          .from("smart_save_allocations")
          .select("id")
          .eq("source_transaction_id", transactionId)
          .eq("user_id", user.id)
          .eq("status", "reversed")
          .maybeSingle();
        if (reversedRow) {
          await recaptureExpenseSmartSave(ctx, transactionId, tx.account_id, tx.amount_minor, tx.currency).catch(() => {});
        } else {
          await captureExpenseSmartSave(ctx, transactionId, tx.account_id, tx.amount_minor, tx.currency).catch(() => {});
        }
      }
    }
    revalidatePath("/cash-flow/transactions");
    revalidatePath("/smart-save");
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Failed to re-include." };
  }
}

/** Links a transaction to a canonical merchant and marks it user_confirmed. */
export async function confirmMerchantForTransactionAction(
  transactionId: string,
  merchantId: string,
  rawMerchantText?: string | null,
): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    const ctx = await requireAuthContext();
    await confirmMerchantForTransaction(ctx.supabase, ctx.userId, merchantId, transactionId, rawMerchantText);
    revalidatePath("/cash-flow/transactions");
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Failed to link merchant." };
  }
}

/**
 * Returns canonical merchant name and logo URL for a linked merchant.
 * Called client-side when the transaction detail panel opens for a transaction
 * that has merchant_identity_id set. Returns null when no identity is linked.
 */
export async function getMerchantForTransactionAction(
  merchantIdentityId: string,
): Promise<{ canonical_name: string; logo_url: string | null } | null> {
  const ctx = await requireAuthContext();
  const merchant = await getMerchant(ctx.supabase, ctx.userId, merchantIdentityId);
  if (!merchant) return null;
  let logo_url: string | null = null;
  if (merchant.logo_asset_id) {
    const serviceClient = createServiceRoleSupabaseClient();
    const asset = await getAsset(serviceClient, merchant.id).catch(() => null);
    if (asset?.storage_path) {
      logo_url = await getMerchantLogoSignedUrl(serviceClient, asset.storage_path).catch(() => null);
    }
  }
  if (!logo_url && merchant.website_domain && process.env.LOGO_DEV_PUBLISHABLE_KEY) {
    logo_url = `https://img.logo.dev/${encodeURIComponent(merchant.website_domain)}?token=${process.env.LOGO_DEV_PUBLISHABLE_KEY}&format=png&size=128&fallback=404`;
  }
  return { canonical_name: merchant.canonical_name, logo_url };
}

/** Creates a private merchant for the authenticated user. Used by the autocomplete "Create" and Logo.dev candidate flows. */
export async function createPrivateMerchantAction(
  canonicalName: string,
  websiteDomain?: string | null,
): Promise<{ id: string; canonical_name: string; logo_url?: string | null }> {
  const ctx = await requireAuthContext();
  const { normalizeMerchantName } = await import("@spencare/domain-core");
  const normalizedName = normalizeMerchantName(canonicalName) ?? canonicalName.toLowerCase().trim();
  const row = await createMerchant(ctx.supabase, ctx.userId, {
    canonicalName,
    normalizedName,
    entityType: "business",
    identitySource: "user_manual",
    verificationStatus: "user_confirmed",
    websiteDomain: websiteDomain ?? null,
  });
  let logo_url: string | null = null;
  if (row.website_domain && process.env.LOGO_DEV_PUBLISHABLE_KEY) {
    logo_url = `https://img.logo.dev/${encodeURIComponent(row.website_domain)}?token=${process.env.LOGO_DEV_PUBLISHABLE_KEY}&format=png&size=128&fallback=404`;
  }
  return { id: row.id, canonical_name: row.canonical_name, logo_url };
}

export async function excludeFromSmartSaveAction(
  transactionId: string,
  reason?: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    const supabase = await createServerSupabaseClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return { ok: false, error: "Not authenticated." };

    // Reverse any active allocation before recording the exclusion,
    // matching the activity-page path (excludeAllocationAction).
    const ssAlloc = await findSmartSaveAllocationByTransaction(supabase, user.id, transactionId);
    if (ssAlloc && (ssAlloc.status === "confirmed" || ssAlloc.status === "pending_cc")) {
      await callReverseSmartSave(
        supabase, user.id, ssAlloc.id,
        `reverse_on_exclusion:${ssAlloc.id}`,
      );
    }

    await createSmartSaveExclusion(supabase, user.id, transactionId, reason);
    revalidatePath("/cash-flow/transactions");
    revalidatePath("/smart-save");
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Failed to exclude." };
  }
}
