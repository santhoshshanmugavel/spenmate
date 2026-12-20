import { containsSecret, getProfile, type McpAuthContext, type McpScope, serializeForProvider, PROVIDER_FIELD_POLICY, PROVIDER_SENSITIVE_GROUPS } from "@spencare/domain-application";
import { requireScope } from "../auth.js";
import { logMcpScopeDenial } from "@spencare/domain-application";
import { toSafeToolError } from "../errors.js";

/**
 * Shared per-tool-call wiring: scope enforcement (with audit logging on
 * denial) -> the tool's own body -> uniform JSON text result -> uniform
 * safe error mapping. Every read/write/confirm tool in this server goes
 * through this one function, so none of that discipline can be
 * accidentally skipped by a future tool added without it.
 */
/**
 * The envelope returned instead of any payload that contains credential
 * material. Fixed text: nothing from the blocked payload (not even a fragment
 * of the matched value) is included.
 */
const SECRET_BLOCKED_ENVELOPE = {
  code: "SECRET_BLOCKED",
  message: "This result was withheld because it contained credential material. Remove it from the underlying data and retry.",
} as const;

function envelope(payload: unknown, isError: boolean | undefined, privacyMode: boolean): { content: { type: "text"; text: string }[]; isError?: boolean } {
  // R1 provider-boundary classification (SEC-14/R1 v2.1): every envelope that
  // crosses the MCP boundary is normalized, classified against the canonical
  // policy and serialized once. Unknown fields fail closed (masked) under
  // Privacy ON; Privacy OFF disables optional masking only.
  const text = serializeForProvider(payload, {
    privacyMode,
    policy: PROVIDER_FIELD_POLICY,
    groups: PROVIDER_SENSITIVE_GROUPS,
  });
  // D4 mandatory-security scan: every envelope that crosses the MCP boundary
  // is inspected, independent of Privacy Mode. A hit replaces the payload
  // with a fixed safe envelope -- the scanner never forwards, and never
  // echoes, the matched value.
  if (typeof text === "string" && containsSecret(text)) {
    return { content: [{ type: "text", text: JSON.stringify(SECRET_BLOCKED_ENVELOPE) }], isError: true };
  }
  return isError ? { content: [{ type: "text", text: text ?? "null" }], isError: true } : { content: [{ type: "text", text: text ?? "null" }] };
}

export async function runScopedTool<T>(ctx: McpAuthContext, toolName: string, requiredScope: McpScope, body: (privacyMode: boolean) => Promise<T>): Promise<{ content: { type: "text"; text: string }[]; isError?: boolean }> {
  // Privacy is resolved exactly once per tool call and reused for the success
  // and error envelopes. Fail closed on any lookup problem (see
  // isPrivacyModeEnabled). Bodies may use the value instead of re-fetching it.
  const privacyMode = await isPrivacyModeEnabled(ctx);
  try {
    if (!ctx.mcpScopes.includes(requiredScope)) {
      await logMcpScopeDenial(ctx, { toolName, requiredScope, sessionScopes: ctx.mcpScopes });
      requireScope(ctx, requiredScope); // throws McpScopeError with the standard message
    }
    const result = await body(privacyMode);
    return envelope(result, undefined, privacyMode);
  } catch (err) {
    const safe = toSafeToolError(err);
    try {
      return envelope({ code: safe.code, message: safe.message }, true, privacyMode);
    } catch {
      // Fail closed even if the scanner itself throws: a fixed safe envelope.
      return { content: [{ type: "text", text: JSON.stringify({ code: "INTERNAL_ERROR", message: "Something went wrong." }) }], isError: true };
    }
  }
}

/** Every read/write tool needs this to decide whether to redact monetary figures -- fetched fresh per call, never cached, matching Spensa's own "never reuse a stale privacy setting" discipline. */
export async function isPrivacyModeEnabled(ctx: McpAuthContext): Promise<boolean> {
  // Fail closed: only an explicit boolean false (a valid profile that chose
  // OFF) disables optional masking. Missing/null/malformed profile data or a
  // lookup error must never silently turn Privacy Mode off.
  try {
    const profile = await getProfile(ctx);
    const value = profile?.privacy_mode_enabled;
    return typeof value === "boolean" ? value : true;
  } catch {
    return true;
  }
}
