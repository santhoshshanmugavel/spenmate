import {
  createRefundEventSchema,
  updateRefundEventSchema,
  deleteRefundEventSchema,
  transitionRefundEventSchema,
  type CreateRefundEventInput,
  type UpdateRefundEventInput,
} from "@spencare/validation";
import {
  getRefundEvent,
  type TransactionRefundRow,
} from "@spencare/domain-infra";
import { err, ok, type AuthContext, type Command, type Result } from "../types.js";
import {
  createRefund as createRefundViaService,
  updateRefundAndRecalculate,
  deleteRefundAndRecalculate,
  reverseRefund as reverseRefundViaService,
} from "../services/refundService.js";

// ── Create refund event ─────────────────────────────────────────────────────

export const recordRefund: Command<CreateRefundEventInput, {
  refund: TransactionRefundRow;
  newTransactionRefundStatus: string | null;
  summary: string;
}> = {
  name: "recordRefund",
  consequential: true,
  async execute(ctx: AuthContext, input: CreateRefundEventInput): Promise<Result<{
    refund: TransactionRefundRow;
    newTransactionRefundStatus: string | null;
    summary: string;
  }>> {
    const parsed = createRefundEventSchema.safeParse(input);
    if (!parsed.success) {
      return err({
        code: "validation_error",
        message: parsed.error.issues[0]?.message ?? "Invalid refund details.",
      });
    }
    try {
      const result = await createRefundViaService(ctx, parsed.data);
      return ok(result);
    } catch (e) {
      return err({
        code: "refund_failed",
        message: e instanceof Error ? e.message : "Couldn't record the refund.",
      });
    }
  },
};

// ── Update refund event ─────────────────────────────────────────────────────

export interface UpdateRefundCommandInput extends UpdateRefundEventInput {
  refundId: string;
}

export const updateRefund: Command<UpdateRefundCommandInput, {
  refund: TransactionRefundRow;
  newTransactionRefundStatus: string | null;
}> = {
  name: "updateRefund",
  consequential: true,
  async execute(ctx: AuthContext, input: UpdateRefundCommandInput): Promise<Result<{
    refund: TransactionRefundRow;
    newTransactionRefundStatus: string | null;
  }>> {
    const { refundId, ...rest } = input;
    if (!refundId) {
      return err({ code: "validation_error", message: "Missing refund id." });
    }
    const parsed = updateRefundEventSchema.safeParse({ ...rest, refundId });
    if (!parsed.success) {
      return err({
        code: "validation_error",
        message: parsed.error.issues[0]?.message ?? "Invalid refund details.",
      });
    }
    try {
      const result = await updateRefundAndRecalculate(ctx, refundId, {
        status: parsed.data.status,
        accountId: parsed.data.accountId,
        amountMinor: parsed.data.amountMinor,
        destinationType: parsed.data.destinationType,
        occurredAt: parsed.data.occurredAt,
        note: parsed.data.note,
      });
      return ok(result);
    } catch (e) {
      return err({
        code: "update_refund_failed",
        message: e instanceof Error ? e.message : "Couldn't update the refund.",
      });
    }
  },
};

// ── Delete (soft-delete) refund event ───────────────────────────────────────

export interface DeleteRefundInput {
  refundId: string;
}

export const deleteRefund: Command<DeleteRefundInput, {
  newTransactionRefundStatus: string | null;
}> = {
  name: "deleteRefund",
  consequential: true,
  async execute(ctx: AuthContext, input: DeleteRefundInput): Promise<Result<{
    newTransactionRefundStatus: string | null;
  }>> {
    if (!input.refundId) {
      return err({ code: "validation_error", message: "Missing refund id." });
    }
    try {
      const result = await deleteRefundAndRecalculate(ctx, input.refundId);
      return ok(result);
    } catch (e) {
      return err({
        code: "delete_refund_failed",
        message: e instanceof Error ? e.message : "Couldn't delete the refund.",
      });
    }
  },
};

// ── Transition refund status ────────────────────────────────────────────────

export const transitionRefund: Command<{
  refundId: string;
  newStatus: string;
}, {
  refund: TransactionRefundRow;
  newTransactionRefundStatus: string | null;
}> = {
  name: "transitionRefund",
  consequential: true,
  async execute(ctx: AuthContext, input: { refundId: string; newStatus: string }): Promise<Result<{
    refund: TransactionRefundRow;
    newTransactionRefundStatus: string | null;
  }>> {
    const parsed = transitionRefundEventSchema.safeParse(input);
    if (!parsed.success) {
      return err({
        code: "validation_error",
        message: parsed.error.issues[0]?.message ?? "Invalid status transition.",
      });
    }
    try {
      const { refund, newTransactionRefundStatus } = await updateRefundAndRecalculate(
        ctx,
        parsed.data.refundId,
        { status: parsed.data.newStatus },
      );
      return ok({ refund, newTransactionRefundStatus });
    } catch (e) {
      return err({
        code: "transition_refund_failed",
        message: e instanceof Error ? e.message : "Couldn't update refund status.",
      });
    }
  },
};

export const reverseRefund: Command<{ refundId: string; note?: string | null }, { reversed: true }> = {
  name: "reverseRefund",
  consequential: true,
  async execute(ctx, input): Promise<Result<{ reversed: true }>> {
    if (!input.refundId) return err({ code: "validation_error", message: "Missing refund id." });
    try {
      await reverseRefundViaService(ctx, input.refundId, input.note);
      return ok({ reversed: true });
    } catch (e) {
      return err({
        code: "reverse_refund_failed",
        message: e instanceof Error ? e.message : "Couldn't reverse the refund.",
      });
    }
  },
};
