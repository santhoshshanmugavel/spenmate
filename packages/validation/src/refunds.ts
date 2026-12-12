import { z } from "zod";

/**
 * Refund lifecycle validation schemas.
 *
 * Refund events are the atomic unit of the cancellation/refund lifecycle.
 * Every cancellation, refund, and fee is recorded as one refund event row
 * linked to the original transaction.
 *
 * `feeMinor` does NOT exist as a separate field. For `cancellation_fee`
 * events, `amountMinor` IS the fee amount. For refund events, `amountMinor`
 * IS the amount received. There is no double-representation.
 */

const refundEventTypeSchema = z.enum([
  "full_refund",
  "partial_refund",
  "cancellation_fee",
  "cancellation_no_refund",
]);

const refundEventStatusSchema = z.enum([
  "pending",
  "completed",
  "failed",
  "voided",
]);

const refundDestinationTypeSchema = z.enum([
  "same_account",
  "different_account",
  "statement_credit",
]);

const amountMinorSchema = z
  .number()
  .int("Amount must be a whole number of minor units.")
  .positive("Amount must be greater than zero.");

const occurredAtSchema = z
  .string()
  .transform((v) => (/^\d{4}-\d{2}-\d{2}$/.test(v) ? v + "T00:00:00+05:30" : v))
  .pipe(z.string().refine((v) => !Number.isNaN(Date.parse(v)), "Enter a valid date."));

/**
 * Create a refund event against an original transaction.
 */
export const createRefundEventSchema = z.object({
  originalTransactionId: z.string().uuid(),
  accountId: z.string().uuid(),
  eventType: refundEventTypeSchema,
  amountMinor: z.number().int().nonnegative(),
  status: refundEventStatusSchema.default("pending"),
  destinationType: refundDestinationTypeSchema.default("same_account"),
  occurredAt: occurredAtSchema,
  note: z.string().trim().max(500).nullable().optional(),
}).refine(input => input.eventType === "cancellation_no_refund" ? input.amountMinor === 0 : input.amountMinor > 0,
  { path: ["amountMinor"], message: "Use zero for a cancellation without a refund and a positive amount otherwise." });
export type CreateRefundEventInput = z.infer<typeof createRefundEventSchema>;

/**
 * Update a refund event (PATCH semantics — only supplied fields change).
 */
export const updateRefundEventSchema = z.object({
  refundId: z.string().uuid(),
  status: refundEventStatusSchema.optional(),
  accountId: z.string().uuid().optional(),
  amountMinor: amountMinorSchema.optional(),
  destinationType: refundDestinationTypeSchema.optional(),
  occurredAt: occurredAtSchema.optional(),
  note: z.string().trim().max(500).nullable().optional(),
});
export type UpdateRefundEventInput = z.infer<typeof updateRefundEventSchema>;

/**
 * Delete (soft-delete) a refund event.
 */
export const deleteRefundEventSchema = z.object({
  refundId: z.string().uuid(),
});

/**
 * Transition a refund event's status (for lifecycle progression).
 */
export const transitionRefundEventSchema = z.object({
  refundId: z.string().uuid(),
  newStatus: refundEventStatusSchema,
});

/**
 * Propose-command schemas for Spensa/MCP tools.
 */
export const proposeRecordRefundSchema = createRefundEventSchema;
export type ProposeRecordRefundInput = z.infer<typeof proposeRecordRefundSchema>;

export const proposeUpdateRefundSchema = updateRefundEventSchema;
export type ProposeUpdateRefundInput = z.infer<typeof proposeUpdateRefundSchema>;

export const proposeDeleteRefundSchema = deleteRefundEventSchema;

export const proposeTransitionRefundSchema = transitionRefundEventSchema;
