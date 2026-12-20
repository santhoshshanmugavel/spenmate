/**
 * Guarded provider-request factory (SEC-14, Pass 2).
 *
 * Every outbound AI-provider payload is built here, inspected by
 * `classifyAndSanitize` (@spencare/domain-core, SEC-14 Pass 1) and only then
 * handed to an adapter:
 *
 *   block -> typed ProviderBoundaryBlockedError, the adapter is NEVER called
 *   mask  -> only the classifier's `safeValue` is transmitted
 *   allow -> content unchanged (still the classifier's isolated copy)
 *
 * WHAT IS INSPECTED (the data boundary)
 *  - The chat transcript: every ChatMessage (user text, assistant text,
 *    tool-call ids/names) -- persisted or model-generated data.
 *  - Tool results are structured data, not prose: a tool message whose
 *    content is a JSON object/array is parsed, classified as an object (so
 *    `amountMinor`, `balanceMinor`, ... are masked as sensitive KEYS and not
 *    just pattern-matched as text) and re-serialized. Role, toolCallId and
 *    toolName are preserved. Non-JSON tool content is classified as text.
 *  - Attachment METADATA: declared MIME type and encoded length.
 *
 * PRODUCT DECISION PENDING OWNER CONFIRMATION: the default policy masks
 * currency amounts and sensitive financial keys on EVERY provider request,
 * independent of the user's Privacy Mode setting. Privacy Mode is a separate,
 * user-controlled redaction, so "always mask at the boundary" is a product
 * decision, not an implementation detail. It is kept deliberately (do not
 * silently relax it); the product owner must confirm it.
 *
 * WHAT IS NOT INSPECTED, and why
 *  - Binary attachment bytes (base64 image/PDF data). No image/PDF
 *    sanitizer exists in this codebase and a text classifier cannot inspect
 *    opaque binary content; pretending it did would be dishonest. Only the
 *    metadata is classified, the bytes are forwarded unchanged to the
 *    adapter that was explicitly asked to read them.
 *  - Static, repository-authored constants: the system prompt and the tool
 *    JSON schemas. They carry no user data, are identical for every user and
 *    are auditable in git. Masking them protects nothing and measurably
 *    degrades model behavior (e.g. the system prompt's worked examples and a
 *    tool schema's `amountMinor` type descriptor would both be replaced), so
 *    they are passed verbatim. Tool definitions are still never derived from
 *    user input -- `getToolDefinitions()` returns the fixed registry.
 *
 * TRUST BOUNDARY (honest statement)
 *  This is an in-process guard, not a capability sandbox. Code running in the
 *  same process can still import an adapter module directly
 *  (`./adapters/*.js`) and call `chat()` without this factory. The package
 *  index stops exporting concrete adapters to make that harder from outside
 *  the package, and `providerRequest.test.ts` documents/detects the bypass,
 *  but no runtime guarantee can prevent it inside the package. What the
 *  factory does guarantee: for every call that goes through it, a blocked
 *  payload never reaches an adapter and a masked payload is never transmitted
 *  raw.
 *
 * MUTATION: the factory always transmits the classifier's freshly built copy
 * (for allow as well as mask), never the caller's object graph. A caller that
 * mutates its request after the factory returns cannot change what has been
 * transmitted.
 */

import {
  classifyAndSanitize,
  PROVIDER_BOUNDARY_DEFAULTS,
  type BoundaryFinding,
  type ProviderBoundaryPolicy,
  type ProviderBoundaryReason,
} from "@spencare/domain-core";
import {
  MalformedProviderResponseError,
  ProviderAuthenticationError,
  ProviderInvalidRequestError,
  ProviderModelNotFoundError,
  ProviderOutageError,
  ProviderPermissionError,
  ProviderRateLimitError,
  type AiEvent,
  type AiProviderAdapter,
  type ChatMessage,
  type ToolDefinition,
} from "./provider.js";

// ---------------------------------------------------------------------------
// Typed errors
// ---------------------------------------------------------------------------

/**
 * Stable, payload-free block codes. Distinct from provider failures: a
 * boundary block means Spensa refused to send the request, never that the
 * provider was unreachable or rejected it.
 */
export type ProviderBoundaryBlockCode =
  | "blocked"
  | "unsupported_structure"
  | "limit_exceeded"
  | "sanitization_failure";

/**
 * Thrown when the boundary refuses a request. Deliberately carries only
 * stable codes -- never the payload, a raw value, an amount, PII or a key.
 */
export class ProviderBoundaryBlockedError extends Error {
  readonly code: ProviderBoundaryBlockCode;
  readonly operation: string;
  /** Deduplicated stable finding codes (e.g. "pii_card"), never paths or values. */
  readonly findingCodes: readonly string[];

  constructor(operation: string, code: ProviderBoundaryBlockCode, findingCodes: readonly string[] = []) {
    super(`Spensa stopped an outbound AI request before it reached the provider (${operation}: ${code}).`);
    this.name = "ProviderBoundaryBlockedError";
    this.code = code;
    this.operation = operation;
    this.findingCodes = Object.freeze([...findingCodes]);
  }
}

/**
 * Normalized provider failure (distinct from a boundary block): an
 * unrecognized error from an adapter is replaced with this fixed, safe
 * message so no provider/SDK error text -- which could echo the request --
 * crosses back to the caller. The existing provider taxonomy
 * (ProviderRateLimitError, ProviderAuthenticationError, ...) is re-thrown
 * unchanged so orchestration retry/status behavior is preserved.
 */
export class ProviderRequestFailureError extends Error {
  constructor() {
    super("Spensa is unavailable right now.");
    this.name = "ProviderRequestFailureError";
  }
}

// ---------------------------------------------------------------------------
// Request shape
// ---------------------------------------------------------------------------

export interface ProviderAttachment {
  /** Declared MIME type -- classified as metadata. */
  mimeType: string;
  /** Base64-encoded bytes. Opaque binary: forwarded, never inspected as text. */
  data: string;
}

export interface ProviderRequest {
  messages: ChatMessage[];
  /** Static registry definitions -- passed verbatim (see the header). */
  tools?: ToolDefinition[];
  /** Static code-authored prompt -- passed verbatim (see the header). */
  system?: string;
  attachments?: ProviderAttachment[];
}

/** What a guarded adapter actually receives: every dynamic value classified. */
export interface SafeProviderRequest {
  messages: ChatMessage[];
  /** Deep copy, deep frozen: the caller cannot mutate what the adapter sees. */
  readonly tools: readonly ToolDefinition[];
  system?: string;
  attachments: ProviderAttachment[];
}

/**
 * Factory-level cap for opaque attachment bytes. The text classifier policy
 * cannot bound binary content (it never inspects it), so the guard bounds it
 * explicitly instead of forwarding arbitrarily large payloads.
 */
export const PROVIDER_ATTACHMENT_MAX_ENCODED_LENGTH = 20_000_000;

/**
 * Raw-byte bound implied by the encoded cap (base64 expands 3 bytes to 4
 * chars). Routes can reject an oversized document BEFORE base64-encoding it,
 * which is the earliest point the bytes are available at all (storage does
 * not expose a trusted size until the object is fetched).
 */
export const PROVIDER_ATTACHMENT_MAX_RAW_BYTES = Math.floor((PROVIDER_ATTACHMENT_MAX_ENCODED_LENGTH * 3) / 4);

/**
 * Policy for provider requests. Limits are deliberately generous enough for a
 * long transcript plus large tool results, while still failing closed on
 * unbounded input. Unknown types block (fail closed).
 */
export const PROVIDER_REQUEST_BOUNDARY_POLICY: ProviderBoundaryPolicy = Object.freeze({
  maxStringLength: 200_000,
  maxDepth: 16,
  maxArrayLength: 2_000,
  maxNodes: 50_000,
  maxTotalCharacters: 2_000_000,
  blockOnUnknown: true,
});

// ---------------------------------------------------------------------------
// The guard
// ---------------------------------------------------------------------------

function toBlockCode(reason: ProviderBoundaryReason | undefined): ProviderBoundaryBlockCode {
  switch (reason) {
    case "limit_exceeded":
      return "limit_exceeded";
    case "unsupported_type":
    case "unknown_structure":
      return "unsupported_structure";
    default:
      return "blocked";
  }
}

function findingCodes(findings: readonly BoundaryFinding[]): string[] {
  return [...new Set(findings.map((finding) => finding.code))].sort().slice(0, 25);
}

function sanitizationFailure(operation: string): ProviderBoundaryBlockedError {
  return new ProviderBoundaryBlockedError(operation, "sanitization_failure");
}

/** Only defined string fields are kept: JSON serialization would drop them anyway. */
function normalizeMessage(message: ChatMessage, operation: string): ChatMessage {
  if (message === null || typeof message !== "object") throw sanitizationFailure(operation);
  const normalized: ChatMessage = { role: message.role, content: message.content };
  if (typeof message.toolCallId === "string") normalized.toolCallId = message.toolCallId;
  if (typeof message.toolName === "string") normalized.toolName = message.toolName;
  return normalized;
}

/** Mirrors the classifier's own normalization: non-finite/negative fail closed. */
function effectiveMaxStringLength(policy: ProviderBoundaryPolicy): number {
  const value = policy.maxStringLength;
  if (value === undefined) return PROVIDER_BOUNDARY_DEFAULTS.maxStringLength;
  if (!Number.isFinite(value) || value < 0) return 0;
  return Math.floor(value);
}

/**
 * Tool results are JSON data, not prose. Returns the parsed object/array for
 * tool messages, or undefined when the content is not a JSON container (then
 * it is classified as ordinary text).
 *
 * PARSE-BEFORE-LIMIT (SEC-14 Pass 3): never JSON.parse a string the policy
 * would reject anyway -- an oversized payload is left as text so the
 * classifier blocks it on max_string_length, instead of forcing an unbounded
 * parse/allocation first. Malformed JSON stays text and is still inspected by
 * the text classifier; deep or large JSON is bounded by the classifier's own
 * maxDepth/maxArrayLength/maxNodes checks after parsing.
 */
function parseStructuredToolContent(message: ChatMessage, maxStringLength: number): unknown {
  if (message.role !== "tool" || typeof message.content !== "string") return undefined;
  if (message.content.length > maxStringLength) return undefined;
  const trimmed = message.content.trim();
  if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) return undefined;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    return parsed !== null && typeof parsed === "object" ? parsed : undefined;
  } catch {
    return undefined;
  }
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Object.keys(value as object)) {
      deepFreeze((value as Record<string, unknown>)[key]);
    }
  }
  return value;
}

/**
 * Tools are static registry constants, not classified (see the file header),
 * but they are copied and frozen so a caller mutating its own request after
 * the factory returns cannot change what the adapter sees.
 */
function copyAndFreezeTools(tools: ToolDefinition[], operation: string): readonly ToolDefinition[] {
  try {
    return deepFreeze(structuredClone(tools));
  } catch {
    throw sanitizationFailure(operation);
  }
}

function readSafeMessages(value: unknown, operation: string): ChatMessage[] {
  if (!Array.isArray(value)) throw sanitizationFailure(operation);
  return value.map((entry): ChatMessage => {
    if (entry === null || typeof entry !== "object" || Array.isArray(entry)) {
      throw sanitizationFailure(operation);
    }
    const row = entry as Record<string, unknown>;
    const role = row.role;
    if (role !== "user" && role !== "assistant" && role !== "tool") throw sanitizationFailure(operation);
    let content: string;
    if (typeof row.content === "string") {
      content = row.content;
    } else if (row.content !== null && typeof row.content === "object") {
      // A structured (parsed) tool result: re-serialize the classified copy
      // so the provider wire format stays a string.
      content = JSON.stringify(row.content);
    } else {
      throw sanitizationFailure(operation);
    }
    const message: ChatMessage = { role, content };
    if (row.toolCallId !== undefined) {
      if (typeof row.toolCallId !== "string") throw sanitizationFailure(operation);
      message.toolCallId = row.toolCallId;
    }
    if (row.toolName !== undefined) {
      if (typeof row.toolName !== "string") throw sanitizationFailure(operation);
      message.toolName = row.toolName;
    }
    return message;
  });
}

interface SafeAttachmentMetadata {
  mimeType: string;
  encodedLength: number;
}

function readSafeAttachmentMetadata(value: unknown, expectedLength: number, operation: string): SafeAttachmentMetadata[] {
  if (!Array.isArray(value) || value.length !== expectedLength) throw sanitizationFailure(operation);
  return value.map((entry): SafeAttachmentMetadata => {
    if (entry === null || typeof entry !== "object" || Array.isArray(entry)) {
      throw sanitizationFailure(operation);
    }
    const row = entry as Record<string, unknown>;
    if (typeof row.mimeType !== "string" || typeof row.encodedLength !== "number") {
      throw sanitizationFailure(operation);
    }
    return { mimeType: row.mimeType, encodedLength: row.encodedLength };
  });
}

/**
 * Classifies a single value (e.g. model-extracted document text) with the
 * shared classifier. Returns the sanitized value; blocks with a typed,
 * payload-free error.
 */
export function guardProviderValue(
  value: unknown,
  policy: ProviderBoundaryPolicy = PROVIDER_REQUEST_BOUNDARY_POLICY,
  operation = "provider_value",
): unknown {
  const result = classifyAndSanitize(value, policy);
  if (result.action === "block") {
    throw new ProviderBoundaryBlockedError(operation, toBlockCode(result.reason), findingCodes(result.findings));
  }
  return result.safeValue;
}

/**
 * Truncates on code-point boundaries so a multibyte character is never split
 * into a lone surrogate fragment.
 */
function sliceSafely(text: string, maxLength: number): string {
  if (maxLength >= text.length) return text;
  if (maxLength <= 0) return "";
  const code = text.charCodeAt(maxLength - 1);
  const isHighSurrogate = code >= 0xd800 && code <= 0xdbff;
  return text.slice(0, isHighSurrogate ? maxLength - 1 : maxLength);
}

/**
 * Classifies a text value and ONLY THEN applies an optional length cap
 * (SEC-14 Pass 5, truncation safety): the classifier always sees the complete
 * text, so a token can never be split by truncation into an uninspected raw
 * fragment. Never truncate first and classify afterwards.
 */
export function guardProviderText(
  text: string,
  policy: ProviderBoundaryPolicy = PROVIDER_REQUEST_BOUNDARY_POLICY,
  operation = "provider_text",
  maxLength?: number,
): string {
  const safe = guardProviderValue(text, policy, operation);
  if (typeof safe !== "string") throw new ProviderBoundaryBlockedError(operation, "sanitization_failure");
  return maxLength === undefined ? safe : sliceSafely(safe, maxLength);
}

/**
 * Normalizes an adapter failure: the existing provider taxonomy is preserved
 * (retry/status behavior depends on it), anything unrecognized becomes a
 * fixed, payload-free typed failure -- never a raw SDK/exception message.
 */
export function normalizeProviderFailure(err: unknown): Error {
  return normalizeProviderError(err) as Error;
}

/**
 * Builds the exact outbound payload, classifies it and returns the version an
 * adapter is allowed to send. Throws ProviderBoundaryBlockedError on block.
 */
export function guardProviderRequest(
  request: ProviderRequest,
  policy: ProviderBoundaryPolicy = PROVIDER_REQUEST_BOUNDARY_POLICY,
  operation = "provider_request",
): SafeProviderRequest {
  if (!Array.isArray(request.messages)) throw sanitizationFailure(operation);
  const attachments = request.attachments ?? [];
  if (!Array.isArray(attachments)) throw sanitizationFailure(operation);
  for (const attachment of attachments) {
    // Bytes are excluded from text classification, so their runtime type and
    // size are checked here: a non-string payload must never be forwarded
    // unguarded, and opaque bytes are bounded explicitly because the text
    // classifier policy cannot bound what it does not inspect.
    if (attachment === null || typeof attachment !== "object" || typeof attachment.data !== "string") {
      throw sanitizationFailure(operation);
    }
    if (attachment.data.length > PROVIDER_ATTACHMENT_MAX_ENCODED_LENGTH) {
      throw new ProviderBoundaryBlockedError(operation, "limit_exceeded");
    }
  }

  const maxStringLength = effectiveMaxStringLength(policy);
  const inspected = {
    messages: request.messages.map((message) => {
      const normalized = normalizeMessage(message, operation);
      const structured = parseStructuredToolContent(normalized, maxStringLength);
      return structured === undefined ? normalized : { ...normalized, content: structured };
    }),
    // Bytes are opaque; only metadata crosses the text classifier.
    attachmentMetadata: attachments.map((attachment) => ({
      mimeType: attachment.mimeType,
      encodedLength: attachment.data.length,
    })),
  };

  const result = classifyAndSanitize(inspected, policy);
  if (result.action === "block") {
    throw new ProviderBoundaryBlockedError(operation, toBlockCode(result.reason), findingCodes(result.findings));
  }

  const safe = result.safeValue;
  if (safe === null || typeof safe !== "object" || Array.isArray(safe)) {
    throw sanitizationFailure(operation);
  }
  const record = safe as Record<string, unknown>;
  const messages = readSafeMessages(record.messages, operation);
  const metadata = readSafeAttachmentMetadata(record.attachmentMetadata, attachments.length, operation);

  const safeRequest: SafeProviderRequest = {
    messages,
    tools: copyAndFreezeTools(request.tools ?? [], operation),
    attachments: attachments.map((attachment, index) => ({
      mimeType: metadata[index]!.mimeType,
      // Bytes are forwarded unchanged; they were never part of `inspected`.
      data: attachment.data,
    })),
  };
  if (request.system !== undefined) safeRequest.system = request.system;
  return safeRequest;
}

// ---------------------------------------------------------------------------
// Chat execution
// ---------------------------------------------------------------------------

function isKnownProviderError(err: unknown): boolean {
  return (
    err instanceof ProviderOutageError ||
    err instanceof ProviderRateLimitError ||
    err instanceof MalformedProviderResponseError ||
    err instanceof ProviderAuthenticationError ||
    err instanceof ProviderPermissionError ||
    err instanceof ProviderModelNotFoundError ||
    err instanceof ProviderInvalidRequestError
  );
}

function normalizeProviderError(err: unknown): unknown {
  // Preserve the existing taxonomy (orchestration retry and status depend on
  // it); anything unrecognized becomes a fixed, payload-free failure.
  if (isKnownProviderError(err) || err instanceof ProviderBoundaryBlockedError) return err;
  return new ProviderRequestFailureError();
}

async function* normalizedEvents(events: AsyncIterable<AiEvent>): AsyncGenerator<AiEvent> {
  try {
    yield* events;
  } catch (err) {
    throw normalizeProviderError(err);
  }
}

export interface GuardedProviderRequestOptions {
  adapter: AiProviderAdapter;
  request: ProviderRequest;
  policy?: ProviderBoundaryPolicy;
  /** Stable, non-sensitive operation label used in error messages. */
  operation: string;
}

/**
 * The one sanctioned way to call an adapter for chat. Sanitization completes
 * synchronously before `adapter.chat()` is invoked -- a stream is only ever
 * created from an already-safe payload. Returns the adapter's events.
 */
export function executeGuardedProviderRequest(options: GuardedProviderRequestOptions): AsyncIterable<AiEvent> {
  const safe = guardProviderRequest(options.request, options.policy ?? PROVIDER_REQUEST_BOUNDARY_POLICY, options.operation);

  let events: AsyncIterable<AiEvent>;
  try {
    // AiProviderAdapter's pre-existing contract takes a mutable array; the
    // value is a deep-frozen copy, so the adapter can only read it. The cast
    // bridges that old signature without weakening the runtime guarantee.
    events = options.adapter.chat(safe.messages, safe.tools as ToolDefinition[], safe.system);
  } catch (err) {
    throw normalizeProviderError(err);
  }
  return normalizedEvents(events);
}
