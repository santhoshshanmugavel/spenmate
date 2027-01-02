import { z } from "zod";
import { describeAmountForProvider } from "@spencare/domain-core";
import type { AuthContext, Result } from "../types.js";

/**
 * MCP actions: the single contract for every MCP write that is not one of the
 * SQL-routed `confirm_command` types.
 *
 * Lifecycle: an MCP client can only PROPOSE an action (`proposeMcpAction`).
 * Execution (`executeMcpAction`) happens in the web approval step, with the
 * signed-in user's own Supabase session, so row-level security and every
 * `auth.uid()` guard in the canonical RPCs apply. There is deliberately no
 * service-role execution path for these actions.
 */

export interface McpActionPreview {
  summary: string;
  fields: { label: string; value: string }[];
}

/** A failure whose message is safe to show to the user and the MCP client. */
export class McpActionError extends Error {
  constructor(
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "McpActionError";
  }
}

export interface PreviewHelpers {
  /** Formats integer minor units; masked when Privacy Mode is on. */
  money: (amountMinor: number | null | undefined, currency?: string) => string;
}

/** Tool input plus whatever `pin` stored with it. */
export type StoredInput<Shape extends z.ZodRawShape> = z.infer<z.ZodObject<Shape>> & Record<string, unknown>;

export interface McpActionDefinition<Shape extends z.ZodRawShape = z.ZodRawShape> {
  /** MCP tool name, always `propose...`. Also identifies the stored proposal. */
  name: string;
  /** Tool description shown to MCP clients. Say what approving it does. */
  description: string;
  /** Tool input. Amounts are integer minor units. Never accept a user id. */
  shape: Shape;
  /**
   * Values the action would otherwise re-read at execution are resolved when it
   * is proposed and stored with the payload, so what runs is what was reviewed.
   * `pinned` declares payload keys that are never tool input.
   */
  pin?: (ctx: AuthContext, input: z.infer<z.ZodObject<Shape>>) => Promise<Record<string, unknown>>;
  pinned?: z.ZodRawShape;
  /** True when approving removes data or cannot be undone. */
  destructive?: boolean;
  /**
   * Extra id fields to ownership-check, beyond the common names handled by
   * `assertOwnedReferences` (for example `{ entryId: "vehicle_fuel_entries" }`).
   */
  refs?: Record<string, string>;
  /** Cross-field validation, run after the shape. Throw McpActionError. */
  check?: (input: z.infer<z.ZodObject<Shape>>) => void;
  /**
   * Builds what the user reads before approving. Use names, not raw ids, and
   * throw McpActionError("record_not_found", ...) for a missing record.
   */
  preview: (ctx: AuthContext, input: StoredInput<Shape>, helpers: PreviewHelpers) => Promise<McpActionPreview>;
  /** Runs the canonical application command. Throw McpActionError on failure. */
  execute: (ctx: AuthContext, input: StoredInput<Shape>) => Promise<unknown>;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type AnyMcpAction = McpActionDefinition<any>;

export function defineMcpAction<Shape extends z.ZodRawShape>(definition: McpActionDefinition<Shape>): McpActionDefinition<Shape> {
  return definition;
}

export function previewHelpers(privacyModeEnabled: boolean): PreviewHelpers {
  return {
    money: (amountMinor, currency = "INR") =>
      amountMinor === null || amountMinor === undefined ? "Not set" : describeAmountForProvider(amountMinor, currency, privacyModeEnabled),
  };
}

/** Unwraps a canonical command `Result`, keeping its user-safe error message. */
export function unwrap<T>(result: Result<T>): T {
  if (!result.ok) throw new McpActionError(result.error.code, result.error.message);
  return result.value;
}

/** Refuses to run when a value the user reviewed no longer matches the records. */
export function assertUnchanged(reviewed: unknown, current: unknown, what: string): void {
  if (reviewed !== undefined && reviewed !== current) {
    throw new McpActionError("proposal_out_of_date", `${what} changed after this was proposed. Propose it again to review the current figures.`);
  }
}

export function notFound(what: string): McpActionError {
  return new McpActionError("record_not_found", `That ${what} wasn't found, or belongs to someone else.`);
}

export const uuid = z.string().uuid();
export const minorUnits = z.number().int().nonnegative().safe();
export const positiveMinorUnits = z.number().int().positive().safe();
export const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD.");
export const isoDateOrDateTime = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2}))?$/, "Use YYYY-MM-DD, or ISO 8601 with a timezone offset.");
export const currencyCode = z.string().regex(/^[A-Z]{3}$/, "Use a three-letter currency code.");
