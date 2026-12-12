import {
  createTransactionSchema,
  createTransferSchema,
  updateTransactionSchema,
  createItemizedExpenseSchema,
  updateItemizedTransactionSchema,
  recordItemRefundSchema,
  type CreateTransactionInput,
  type CreateItemizedExpenseInput,
  type UpdateTransactionInput,
} from "@spencare/validation";
import {
  callCreateTransaction,
  callCreateItemizedTransaction,
  callDeleteTransaction,
  callTransfer,
  callUpdateTransaction,
  callUpdateItemizedTransaction,
  callRecordItemRefund,
  findSmartSaveAllocationByTransaction,
  callReverseSmartSave,
  logSmartSaveCaptureFailure,
  checkSmartSaveExclusion,
  getTransaction as getTransactionRow,
  linkTransactionMerchant,
  type TransactionRow,
  type TransferResult,
} from "@spencare/domain-infra";
import { err, ok, type AuthContext, type Command, type Result } from "../types.js";
import { captureExpenseSmartSave, recaptureExpenseSmartSave } from "./smartSave.js";
import { resolveMerchant } from "../services/merchantResolver.js";
import { countActiveRefundMoneyEventsForTransaction } from "../services/refundService.js";

/**
 * api-architecture.md §9: "packages/domain/application/transactions.ts
 * exposes exactly: createTransaction, updateTransaction,
 * deleteTransaction, transfer, importTransactions, categorizeTransaction,
 * splitTransaction (feature-flagged off)." This phase implements the
 * first four; importTransactions delegates to the Imports domain (not
 * built -- out of Phase 8 scope), categorizeTransaction is a thin rename
 * of updateTransaction's categoryId field (not a separate mutation worth
 * a second RPC), splitTransaction is explicitly feature-flagged off per
 * system-model CF-09 / design-decision-gate.md §A.
 *
 * All four are `consequential: true` (api-architecture.md §2's explicit
 * table) -- the Web UI satisfies the confirmation cascade via
 * ConsequentialActionPreview, not a server-side pending_confirmations
 * round-trip (see the Command type's own doc comment for why that's
 * deferred, not silently dropped).
 */

export const createTransaction: Command<CreateTransactionInput, TransactionRow> = {
  name: "createTransaction",
  consequential: true,
  async execute(ctx: AuthContext, input: CreateTransactionInput): Promise<Result<TransactionRow>> {
    const parsed = createTransactionSchema.safeParse(input);
    if (!parsed.success) {
      return err({
        code: "validation_error",
        message: parsed.error.issues[0]?.message ?? "Invalid transaction details.",
      });
    }
    if (parsed.data.kind === "transfer") {
      return err({ code: "wrong_command", message: "Use the transfer command for transfers." });
    }
    try {
      const row = await callCreateTransaction(ctx.supabase, ctx.userId, {
        type: parsed.data.kind,
        accountId: parsed.data.accountId,
        categoryId: parsed.data.categoryId,
        amountMinor: parsed.data.amountMinor,
        itemName: parsed.data.itemName,
        merchant: parsed.data.merchant,
        description: parsed.data.description,
        occurredAt: parsed.data.occurredAt,
      });
      // Soft-fire Smart Save for eligible expenses — failure here never fails the transaction.
      // On failure: log to smart_save_events (capture_failed) for lazy retry next time.
      if (row.type === "expense") {
        captureExpenseSmartSave(ctx, row.id, row.account_id, row.amount_minor, row.currency)
          .catch((e: unknown) => {
            logSmartSaveCaptureFailure(
              ctx.supabase, ctx.userId, row.id, row.amount_minor, row.currency, row.account_id,
              e instanceof Error ? e.message : String(e),
            ).catch(() => {});
          });
      }
      // Auto-resolve merchant for high-confidence matches (never blocks the transaction).
      // Only fires when no explicit merchant is linked; the form's confirmMerchantForTransaction
      // call will override this if the user selected a merchant from the autocomplete.
      if (row.merchant && !row.merchant_identity_id) {
        resolveMerchant(ctx.supabase, ctx.userId, { rawName: row.merchant })
          .then((resolution) => {
            if (resolution?.confidence === "high") {
              linkTransactionMerchant(ctx.supabase, ctx.userId, row.id, resolution.merchant.id)
                .catch((e: unknown) => {
                  console.error("[merchant-resolver] link failed", {
                    transactionId: row.id,
                    error: e instanceof Error ? e.message : String(e),
                  });
                });
            }
          })
          .catch((e: unknown) => {
            console.error("[merchant-resolver] resolution failed", {
              transactionId: row.id,
              error: e instanceof Error ? e.message : String(e),
            });
          });
      }
      return ok(row);
    } catch (e) {
      return err({ code: "create_failed", message: mapTransactionError(e, "Couldn't save this transaction. Try again.") });
    }
  },
};

export const createItemizedTransaction: Command<CreateItemizedExpenseInput, TransactionRow> = {
  name: "createItemizedTransaction",
  consequential: true,
  async execute(ctx: AuthContext, input: CreateItemizedExpenseInput): Promise<Result<TransactionRow>> {
    const parsed = createItemizedExpenseSchema.safeParse(input);
    if (!parsed.success) {
      return err({
        code: "validation_error",
        message: parsed.error.issues[0]?.message ?? "Invalid itemized transaction details.",
      });
    }
    try {
      const row = await callCreateItemizedTransaction(ctx.supabase, ctx.userId, {
        accountId: parsed.data.accountId,
        amountMinor: parsed.data.amountMinor,
        itemName: parsed.data.itemName,
        merchant: parsed.data.merchant,
        description: parsed.data.description,
        occurredAt: parsed.data.occurredAt,
        items: parsed.data.items,
      });
      captureExpenseSmartSave(ctx, row.id, row.account_id, row.amount_minor, row.currency)
        .catch((e: unknown) => {
          logSmartSaveCaptureFailure(
            ctx.supabase, ctx.userId, row.id, row.amount_minor, row.currency, row.account_id,
            e instanceof Error ? e.message : String(e),
          ).catch(() => {});
        });
      if (row.merchant && !row.merchant_identity_id) {
        resolveMerchant(ctx.supabase, ctx.userId, { rawName: row.merchant })
          .then((resolution) => {
            if (resolution?.confidence === "high") {
              linkTransactionMerchant(ctx.supabase, ctx.userId, row.id, resolution.merchant.id)
                .catch(() => {});
            }
          })
          .catch(() => {});
      }
      return ok(row);
    } catch (e) {
      return err({
        code: "create_failed",
        message: mapTransactionError(e, "Couldn't save this itemized transaction. Try again."),
      });
    }
  },
};

export interface TransferCommandInput {
  fromAccountId: string;
  toAccountId: string;
  amountMinor: number;
  description?: string;
  occurredAt: string;
}

export const transfer: Command<TransferCommandInput, TransferResult> = {
  name: "transfer",
  consequential: true,
  async execute(ctx: AuthContext, input: TransferCommandInput): Promise<Result<TransferResult>> {
    const parsed = createTransferSchema.safeParse({ kind: "transfer", ...input });
    if (!parsed.success) {
      return err({
        code: "validation_error",
        message: parsed.error.issues[0]?.message ?? "Invalid transfer details.",
      });
    }
    try {
      const result = await callTransfer(ctx.supabase, ctx.userId, {
        fromAccountId: parsed.data.fromAccountId,
        toAccountId: parsed.data.toAccountId,
        amountMinor: parsed.data.amountMinor,
        description: parsed.data.description,
        occurredAt: parsed.data.occurredAt,
      });
      return ok(result);
    } catch (e) {
      return err({ code: "transfer_failed", message: mapTransactionError(e, "Couldn't complete the transfer. Try again.") });
    }
  },
};

export interface UpdateTransactionCommandInput extends UpdateTransactionInput {
  transactionId: string;
}

export const updateTransaction: Command<UpdateTransactionCommandInput, TransactionRow> = {
  name: "updateTransaction",
  consequential: true,
  async execute(ctx: AuthContext, input: UpdateTransactionCommandInput): Promise<Result<TransactionRow>> {
    const { transactionId, ...rest } = input;
    if (!transactionId) {
      return err({ code: "validation_error", message: "Missing transaction id." });
    }
    const parsed = updateTransactionSchema.safeParse(rest);
    if (!parsed.success) {
      return err({
        code: "validation_error",
        message: parsed.error.issues[0]?.message ?? "Invalid transaction details.",
      });
    }
    try {
      const existing = await getTransactionRow(ctx.supabase, ctx.userId, transactionId);

      // Transfers are edited via delete + recreate, not in-place update.
      if (existing?.type === "transfer") {
        return err({ code: "unsupported_operation", message: "Transfers cannot be edited. Delete and recreate instead." });
      }
      if (existing?.is_itemized) {
        return err({ code: "unsupported_operation", message: "Edit the items in this transaction together." });
      }
      if (existing?.refund_of_item_id) {
        return err({ code: "unsupported_operation", message: "Refund entries can only be corrected by deleting and recording the refund again." });
      }

      // Block edits on transactions with active refunds — the refund calculations
      // depend on the original amount being stable. User should create a correction
      // refund event instead of editing the original.
      if (existing?.refund_status != null) {
        return err({
          code: "has_refunds",
          message: "This transaction has refunds. Correct it by managing refund events instead of editing the original transaction.",
        });
      }
      // UpdateTransactionInput excludes type changes — a type change is a different operation.
      const existingIsExpense = existing?.type === "expense";
      const amountChanging =
        parsed.data.amountMinor !== undefined &&
        parsed.data.amountMinor !== existing?.amount_minor;
      const accountChanging =
        parsed.data.accountId !== undefined &&
        parsed.data.accountId !== existing?.account_id;
      const smartSaveRelevantChange = amountChanging || accountChanging;

      let reversalDone = false;

      // Pre-update: reverse any active allocation when amount or account changes —
      // old reservation is stale after either edit.
      if (existingIsExpense && smartSaveRelevantChange) {
        const ssAlloc = await findSmartSaveAllocationByTransaction(ctx.supabase, ctx.userId, transactionId);
        if (ssAlloc && (ssAlloc.status === "confirmed" || ssAlloc.status === "pending_cc")) {
          await callReverseSmartSave(
            ctx.supabase, ctx.userId, ssAlloc.id,
            `reverse_on_update:${ssAlloc.id}:${existing!.amount_minor}`,
          );
          reversalDone = true;
        }
      }

      const row = await callUpdateTransaction(ctx.supabase, ctx.userId, transactionId, parsed.data);

      // Post-update: soft-fire recapture or initial capture after an expense amount/account edit.
      // Failures are non-blocking — logged to the outbox for lazy retry on the next capture.
      if (existingIsExpense && smartSaveRelevantChange) {
        const isExcluded = await checkSmartSaveExclusion(ctx.supabase, ctx.userId, transactionId);
        if (!isExcluded) {
          const task = reversalDone
            ? recaptureExpenseSmartSave(ctx, transactionId, row.account_id, row.amount_minor, row.currency)
            : captureExpenseSmartSave(ctx, transactionId, row.account_id, row.amount_minor, row.currency);
          task.catch((e) => {
            logSmartSaveCaptureFailure(
              ctx.supabase, ctx.userId, transactionId,
              row.amount_minor, row.currency, row.account_id,
              e instanceof Error ? e.message : String(e),
            ).catch(() => {});
          });
        }
      }

      return ok(row);
    } catch (e) {
      return err({ code: "update_failed", message: mapTransactionError(e, "Couldn't save your changes. Try again.") });
    }
  },
};

export interface UpdateItemizedTransactionCommandInput {
  transactionId: string;
  accountId: string;
  amountMinor: number;
  itemName?: string;
  merchant?: string;
  description?: string;
  occurredAt: string;
  items: CreateItemizedExpenseInput["items"];
}

export const updateItemizedTransaction: Command<UpdateItemizedTransactionCommandInput, TransactionRow> = {
  name: "updateItemizedTransaction",
  consequential: true,
  async execute(ctx: AuthContext, input: UpdateItemizedTransactionCommandInput): Promise<Result<TransactionRow>> {
    const { transactionId, ...rest } = input;
    if (!transactionId) return err({ code: "validation_error", message: "Missing transaction id." });
    const parsed = updateItemizedTransactionSchema.safeParse(rest);
    if (!parsed.success) {
      return err({
        code: "validation_error",
        message: parsed.error.issues[0]?.message ?? "Invalid itemized transaction details.",
      });
    }
    try {
      const existing = await getTransactionRow(ctx.supabase, ctx.userId, transactionId);
      if (!existing) return err({ code: "not_found", message: "That transaction no longer exists." });
      if (!existing.is_itemized || existing.type !== "expense") {
        return err({ code: "unsupported_operation", message: "This transaction is not itemized." });
      }

      const amountChanging = parsed.data.amountMinor !== existing.amount_minor;
      const accountChanging = parsed.data.accountId !== existing.account_id;
      let reversalDone = false;
      if (amountChanging || accountChanging) {
        const allocation = await findSmartSaveAllocationByTransaction(ctx.supabase, ctx.userId, transactionId);
        if (allocation && (allocation.status === "confirmed" || allocation.status === "pending_cc")) {
          await callReverseSmartSave(
            ctx.supabase, ctx.userId, allocation.id,
            `reverse_on_itemized_update:${allocation.id}:${existing.amount_minor}`,
          );
          reversalDone = true;
        }
      }
      const row = await callUpdateItemizedTransaction(ctx.supabase, ctx.userId, {
        transactionId,
        ...parsed.data,
      });
      if (amountChanging || accountChanging) {
        const excluded = await checkSmartSaveExclusion(ctx.supabase, ctx.userId, transactionId);
        if (!excluded) {
          const capture = reversalDone
            ? recaptureExpenseSmartSave(ctx, transactionId, row.account_id, row.amount_minor, row.currency)
            : captureExpenseSmartSave(ctx, transactionId, row.account_id, row.amount_minor, row.currency);
          capture.catch((e) => {
            logSmartSaveCaptureFailure(
              ctx.supabase, ctx.userId, transactionId,
              row.amount_minor, row.currency, row.account_id,
              e instanceof Error ? e.message : String(e),
            ).catch(() => {});
          });
        }
      }
      return ok(row);
    } catch (e) {
      return err({
        code: "update_failed",
        message: mapTransactionError(e, "Couldn't save your item changes. Try again."),
      });
    }
  },
};

export interface RecordItemRefundCommandInput {
  transactionId: string;
  itemId: string;
  accountId: string;
  amountMinor: number;
  occurredAt: string;
  description?: string;
}

export const recordItemRefund: Command<RecordItemRefundCommandInput, TransactionRow> = {
  name: "recordItemRefund",
  consequential: true,
  async execute(ctx: AuthContext, input: RecordItemRefundCommandInput): Promise<Result<TransactionRow>> {
    const parsed = recordItemRefundSchema.safeParse(input);
    if (!parsed.success) {
      return err({
        code: "validation_error",
        message: parsed.error.issues[0]?.message ?? "Enter a valid refund amount.",
      });
    }
    try {
      const row = await callRecordItemRefund(ctx.supabase, ctx.userId, parsed.data);
      return ok(row);
    } catch (e) {
      return err({
        code: "refund_failed",
        message: mapTransactionError(e, "Couldn't record this refund. Try again."),
      });
    }
  },
};

export interface DeleteTransactionInput {
  transactionId: string;
}

/**
 * "Delete" here always means the DB's `deleted_at` soft-delete inside
 * delete_transaction (reverses the balance effect exactly, invariant
 * #11) -- the UI offers Undo (SP-094's proven pattern) by calling
 * createTransaction/transfer again with the snapshotted field values the
 * client already holds from before the delete, per api-architecture.md
 * §14: "undo... executes that inverse through the normal command path...
 * it's a fully-validated, fully-cascaded command like any other." There
 * is no separate undoDeleteTransaction RPC.
 */
export const deleteTransaction: Command<DeleteTransactionInput, void> = {
  name: "deleteTransaction",
  consequential: true,
  async execute(ctx: AuthContext, input: DeleteTransactionInput): Promise<Result<void>> {
    if (!input.transactionId) {
      return err({ code: "validation_error", message: "Missing transaction id." });
    }
    const existing = await getTransactionRow(ctx.supabase, ctx.userId, input.transactionId);
    if (!existing) {
      return err({ code: "not_found", message: "That transaction no longer exists." });
    }
    try {
      // Block deletion if there are active refund events against this transaction.
      const activeRefunds = await countActiveRefundMoneyEventsForTransaction(ctx, input.transactionId);
      if (activeRefunds > 0) {
        return err({
          code: "has_refunds",
          message: "This transaction has refunds. Delete the refunds first before deleting the transaction.",
        });
      }

      // Card-payment allocations are reversed in the same delete_transaction
      // database transaction as the transfer ledger/balance soft-delete.
      // Reverse any Smart Save allocation tied to this transaction.
      // Idempotency key is deterministic: safe to retry on failure.
      const ssAlloc = await findSmartSaveAllocationByTransaction(
        ctx.supabase, ctx.userId, input.transactionId,
      );
      if (ssAlloc) {
        await callReverseSmartSave(
          ctx.supabase, ctx.userId, ssAlloc.id,
          `reverse_on_delete:${input.transactionId}`,
        );
      }
      await callDeleteTransaction(ctx.supabase, ctx.userId, input.transactionId, {
        isItemized: existing.is_itemized,
        refundOfItemId: existing.refund_of_item_id,
        refundEventId: existing.refund_event_id,
      });
      return ok(undefined);
    } catch (e) {
      return err({ code: "delete_failed", message: mapTransactionError(e, "Couldn't delete this transaction. Try again.") });
    }
  },
};

function mapTransactionError(e: unknown, fallback: string): string {
  const msg = e instanceof Error ? e.message : String(e);
  if (msg.includes("account_not_eligible")) return "That account can't be used for this transaction.";
  if (msg.includes("category_not_found") || msg.includes("category_required")) return "Choose a valid category.";
  if (msg.includes("invalid_amount")) return "Enter a valid amount.";
  if (msg.includes("same_account")) return "Choose two different accounts.";
  if (msg.includes("currency_mismatch")) return "Both accounts must use the same currency.";
  if (msg.includes("transaction_not_found")) return "That transaction no longer exists.";
  if (msg.includes("item_total_mismatch")) return "The total must equal the sum of the item amounts.";
  if (msg.includes("refund_exceeds_item_amount")) return "The refund is greater than the item's remaining refundable amount.";
  if (msg.includes("item_has_refunds")) return "This item has a refund. Delete the refund before changing or removing this item.";
  if (msg.includes("transaction_item_not_found")) return "That item no longer exists.";
  if (msg.includes("duplicate_item_id")) return "An item was included more than once.";
  if (msg.includes("not_authorized")) return "You don't have permission to do that.";
  if (msg.includes("reversal_failed")) return "Couldn't undo the payment link. The transaction was not changed.";
  return fallback;
}
