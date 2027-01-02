import { McpAuthenticationError, McpScopeError } from "./auth.js";

/**
 * Structured MCP error contract (Phase 18 §18). Every tool handler's
 * thrown error is normalized to exactly one of these codes before it ever
 * reaches the MCP client -- raw database errors, stack traces, and
 * provider/credential material are never exposed.
 */
export type McpErrorCode =
  | "AUTHENTICATION_FAILED"
  | "SESSION_EXPIRED"
  | "SESSION_REVOKED"
  | "INSUFFICIENT_SCOPE"
  | "VALIDATION_FAILED"
  | "NOT_FOUND"
  | "CONFLICT"
  | "CONFIRMATION_EXPIRED"
  | "CONFIRMATION_REPLAYED"
  | "BILLING_REFRESH_REQUIRED"
  | "DOMAIN_ERROR"
  | "INTERNAL_ERROR";

export class McpToolError extends Error {
  constructor(
    public readonly code: McpErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "McpToolError";
  }
}

/**
 * The one place every tool handler's catch block routes through. Never
 * passes an arbitrary caught error's `.message` straight through -- only
 * errors already constructed as `McpToolError` (deliberately, with a safe
 * message) keep their text; everything else becomes a generic, safe
 * message so a raw Postgres/SDK exception, stack trace, or unexpected
 * detail can never reach an external MCP client.
 */
export function toSafeToolError(err: unknown): McpToolError {
  if (err instanceof McpToolError) return err;
  if (err instanceof Error && err.name === "CreditCardBillingRefreshRequiredError") {
    return new McpToolError("BILLING_REFRESH_REQUIRED", "Open Spenmate to refresh this card's billing before asking MCP again.");
  }
  if (err instanceof McpAuthenticationError) {
    const code: McpErrorCode = err.reason === "session_expired" ? "SESSION_EXPIRED" : err.reason === "session_revoked" ? "SESSION_REVOKED" : "AUTHENTICATION_FAILED";
    return new McpToolError(code, err.message);
  }
  // Action-registry errors carry messages written to be shown to the user.
  if (err instanceof Error && err.name === "McpActionError") {
    const code = (err as Error & { code?: string }).code;
    return new McpToolError(code === "record_not_found" ? "NOT_FOUND" : code === "validation_error" ? "VALIDATION_FAILED" : "DOMAIN_ERROR", err.message);
  }
  if (err instanceof McpScopeError) return new McpToolError("INSUFFICIENT_SCOPE", err.message);
  if (err && typeof err === "object" && "issues" in err) {
    // Zod validation error shape -- safe to summarize (field paths/expected
    // types), never the raw error object itself.
    return new McpToolError("VALIDATION_FAILED", "That input didn't match the expected shape.");
  }
  return new McpToolError("INTERNAL_ERROR", "Something went wrong. Please try again.");
}
