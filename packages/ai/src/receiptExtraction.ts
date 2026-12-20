/**
 * Receipt/document extraction via the user's configured AI provider.
 *
 * SCOPE: this path is intentionally BYOK-only and outside the managed
 * provider-source contract (`resolveProviderSource`). It reads the user's own
 * stored credential directly -- managed (platform-funded) AI is never used
 * here, with no fallback in either direction. Extending it to managed would be
 * a deliberate product/security decision, not an implicit consequence of
 * enabling managed AI for chat.
 *
 * Only extracts -- never writes. The caller must pipe the structured result
 * through the existing proposal / confirmation flow before any transaction is
 * created.
 *
 * Currently Anthropic-only for vision; other providers get a clear capability
 * error instead of a fabricated result.
 */

import { decryptSecret, getActiveEncryptedCredential } from "@spencare/domain-infra";
import type { AuthContext } from "@spencare/domain-application";
import { NoProviderConfiguredError } from "./provider.js";
import { guardProviderRequest, guardProviderText, guardProviderValue, normalizeProviderFailure, ProviderBoundaryBlockedError, PROVIDER_REQUEST_BOUNDARY_POLICY } from "./providerRequest.js";
// The Anthropic SDK stays in adapters/ (ai-provider-sdk-only-in-adapters):
// document extraction is not expressible through AiProviderAdapter's
// text-only ChatMessage contract, so the provider-specific call lives there.
import { extractDocumentText } from "./adapters/anthropicAdapter.js";

export interface ReceiptExtraction {
  documentKind?: "receipt" | "statement" | "unknown";
  merchantName: string | null;
  itemName: string | null;
  amountMinor: number | null;
  currency: string | null;
  occurredAt: string | null;
  categorySuggestion: string | null;
  confidence: "high" | "medium" | "low";
  rawText: string | null;
  /** Unverified extraction candidates. Missing values must be reviewed, never guessed. */
  items: ReceiptItemExtraction[];
}

export interface ReceiptItemExtraction {
  name: string | null;
  brand: string | null;
  amountMinor: number | null;
  categorySuggestion: string | null;
}

/**
 * Document types this operation can build a provider content block for.
 * Validated at runtime (never asserted): the guard hands back a classified
 * `string`, and the route's own allowlist is not a proof about every caller.
 */
const SUPPORTED_DOCUMENT_MIME_TYPES = [
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
  "application/pdf",
] as const;

export class ReceiptExtractionCapabilityError extends Error {
  constructor(provider: string) {
    super(`Receipt extraction is not yet supported for provider '${provider}'. Connect an Anthropic provider to use this feature.`);
    this.name = "ReceiptExtractionCapabilityError";
  }
}

/**
 * The document type isn't one this operation can send. Carries no payload
 * (not even the rejected MIME string) and is handled as a 415 by the route,
 * never a generic 500.
 */
export class ReceiptExtractionUnsupportedDocumentError extends Error {
  constructor() {
    super("This file type isn't supported for receipt extraction. Use a PNG, JPEG, WebP or GIF image, or a PDF.");
    this.name = "ReceiptExtractionUnsupportedDocumentError";
  }
}

/**
 * PRODUCT DECISION PENDING OWNER CONFIRMATION: Privacy Mode blocks external
 * document extraction. The existing Privacy Mode semantics already block
 * agent-driven external actions (MCP proposal approval redirects with
 * "Turn off Privacy Mode...") and redact every financial value before it
 * reaches a provider -- a receipt image/PDF cannot be redacted, so sending it
 * would silently weaken that protection. Conservative default: refuse.
 */
export class ReceiptExtractionPrivacyModeError extends Error {
  constructor() {
    super("Turn off Privacy Mode to extract a receipt. The document is sent to your AI provider and can't be redacted.");
    this.name = "ReceiptExtractionPrivacyModeError";
  }
}

/**
 * SEC-14 Pass 5: `privacyModeEnabled` is REQUIRED -- there is deliberately no
 * default meaning "disabled". Callers must resolve the policy explicitly
 * (route: fail-closed profile read; orchestrator: shared privacyMode.ts).
 */
export interface ReceiptExtractionOptions {
  /** Resolved Privacy Mode snapshot for this request. */
  privacyModeEnabled: boolean;
}

const EXTRACTION_PROMPT = `You are a receipt parser. Extract structured information from the provided receipt, invoice, or financial document.

Return ONLY a JSON object with these fields:
{
  "documentKind": "receipt" for an individual purchase receipt or invoice, "statement" for an account/card statement listing transactions, otherwise "unknown",
  "merchantName": string or null,
  "itemName": string or null (main item/service if identifiable),
  "amountMinor": integer in the smallest currency unit (e.g. paise for INR, cents for USD) or null,
  "currency": 3-letter ISO code or null,
  "occurredAt": ISO date string YYYY-MM-DD or null,
  "categorySuggestion": one of "food", "transport", "entertainment", "shopping", "utilities", "health", "education", "travel" or null,
  "items": an array of clearly visible purchased products/services, each
    {"name": string or null, "brand": string or null, "amountMinor": integer or null, "categorySuggestion": string or null},
  "confidence": "high", "medium", or "low",
  "rawText": the main text you can read from the image or null
}

Rules:
- Never invent values. Use null when uncertain.
- Only include products actually printed on a receipt or invoice; a bank statement
  total is not a list of products. If there are no visible item details, return [].
- Do not treat merchant names as product brands. Do not invent taxes, delivery fees
  or discounts as products. Preserve uncertain prices as null for user review.
- The total may differ from the sum of items; never alter prices to make them match.
- amountMinor: convert to integer minor units (multiply by 100 for INR/USD). If the receipt shows ₹420, return 42000.
- occurredAt: extract the date the purchase occurred, not the statement date.
- confidence: "high" if you can read most fields clearly, "medium" if some are ambiguous, "low" if the image is unclear.
- Return ONLY the JSON object, no explanation.`;

export async function extractReceiptFromImage(
  ctx: AuthContext,
  imageBase64: string,
  mimeType: "image/png" | "image/jpeg" | "image/webp" | "image/gif" | "application/pdf",
  options: ReceiptExtractionOptions,
): Promise<ReceiptExtraction> {
  // Checked before any credential is read or provider request is built.
  // Fail closed at runtime too: only an explicit `false` permits the send.
  if (options?.privacyModeEnabled !== false) throw new ReceiptExtractionPrivacyModeError();

  const credential = await getActiveEncryptedCredential(ctx.serviceRoleSupabase, ctx.userId);
  if (!credential) throw new NoProviderConfiguredError();

  if (credential.provider !== "anthropic") {
    throw new ReceiptExtractionCapabilityError(credential.provider);
  }

  const apiKey = decryptSecret(credential.encryptedApiKey, process.env.AI_PROVIDER_ENCRYPTION_KEY);

  // SEC-14: the outbound payload goes through the same guarded
  // provider-request factory as chat before the client is called. The
  // document bytes are opaque binary -- only their metadata (MIME type,
  // encoded length) can be inspected by the text classifier -- so they are
  // forwarded unchanged while the metadata is classified. A block throws a
  // typed ProviderBoundaryBlockedError and the provider is never called.
  const guarded = guardProviderRequest(
    { messages: [], attachments: [{ mimeType, data: imageBase64 }] },
    PROVIDER_REQUEST_BOUNDARY_POLICY,
    "receipt_extraction",
  );
  const attachment = guarded.attachments[0];
  if (!attachment) {
    // guardProviderRequest always returns one attachment per input; this is
    // a defensive shape check, never a silently fabricated request.
    throw new ProviderBoundaryBlockedError("receipt_extraction", "sanitization_failure");
  }
  // Runtime validation instead of a type assertion: an unsupported document
  // type is a boundary rejection, never silently coerced into an image block.
  const safeMimeType = SUPPORTED_DOCUMENT_MIME_TYPES.find(
    (supported) => supported === attachment.mimeType,
  );
  if (safeMimeType === undefined) {
    // A 4xx-safe outcome (415 in the route), not a generic boundary failure.
    throw new ReceiptExtractionUnsupportedDocumentError();
  }

  let extractedText: string | null;
  try {
    extractedText = await extractDocumentText({
      apiKey,
      mimeType: safeMimeType,
      data: attachment.data,
      prompt: EXTRACTION_PROMPT,
    });
  } catch (err) {
    // Unknown provider/SDK failures are normalized to a stable, payload-free
    // typed error; the known taxonomy (auth, rate limit, outage, ...) is
    // preserved so route semantics stay intact.
    throw normalizeProviderFailure(err);
  }

  if (extractedText === null) {
    return guardExtractionResult({
      documentKind: "unknown",
      merchantName: null, itemName: null, amountMinor: null, currency: null,
      occurredAt: null, categorySuggestion: null, confidence: "low", rawText: null, items: [],
    });
  }

  // The try covers ONLY parsing: a boundary block raised while building the
  // result (e.g. by normalizeReceiptItems' classify-before-truncate pass) must
  // propagate as a block -- it must never be downgraded to the low-confidence
  // fallback below.
  let parsed: Partial<ReceiptExtraction>;
  try {
    const raw = extractedText.trim().replace(/^```json\n?/, "").replace(/\n?```$/, "");
    parsed = JSON.parse(raw) as Partial<ReceiptExtraction>;
  } catch {
    return guardExtractionResult({
      merchantName: null, itemName: null, amountMinor: null, currency: null,
      occurredAt: null, categorySuggestion: null, confidence: "low",
      // Classify the COMPLETE text first, truncate only the safe result: a
      // token split by the 500-char cap can never leave a raw fragment.
      rawText: guardProviderText(extractedText, PROVIDER_REQUEST_BOUNDARY_POLICY, "receipt_extraction_text", 500),
      items: [],
    });
  }

  const documentKind = parsed.documentKind === "receipt" || parsed.documentKind === "statement"
    ? parsed.documentKind : "unknown";
  return guardExtractionResult({
    documentKind,
    merchantName: typeof parsed.merchantName === "string" ? parsed.merchantName : null,
    itemName: typeof parsed.itemName === "string" ? parsed.itemName : null,
    amountMinor: validMinor(parsed.amountMinor),
    currency: typeof parsed.currency === "string" && /^[A-Z]{3}$/.test(parsed.currency) ? parsed.currency : null,
    occurredAt: typeof parsed.occurredAt === "string" ? parsed.occurredAt : null,
    categorySuggestion: typeof parsed.categorySuggestion === "string" ? parsed.categorySuggestion : null,
    confidence: (["high", "medium", "low"] as const).includes(parsed.confidence as never)
      ? (parsed.confidence as "high" | "medium" | "low")
      : "low",
    rawText: typeof parsed.rawText === "string" ? parsed.rawText : null,
    items: documentKind === "statement" || (safeMimeType === "application/pdf" && documentKind !== "receipt")
      ? [] : normalizeReceiptItems(parsed.items),
  });
}

/**
 * Attachment content policy: every free-text field produced from the document
 * passes the shared classifier before it can enter UI, storage or (in a future
 * flow) conversation/provider context. Numeric fields are separately
 * validated (`validMinor`) and enum fields are allowlisted; the opaque binary
 * document itself was never treated as safe just because its metadata passed.
 * A classifier block throws a typed, payload-free boundary error.
 *
 * TWO classification passes are deliberate, not redundant:
 *  1. `normalizeReceiptItems` classifies BEFORE truncating -- the only way to
 *     guarantee a token split by the 200/120/100-char caps never leaves a raw
 *     fragment;
 *  2. this pass classifies the exact final field set that leaves the function
 *     (defense in depth: it also covers merchantName/rawText and would catch a
 *     future field added without its own guard).
 */
function guardExtractionResult(result: ReceiptExtraction): ReceiptExtraction {
  const guarded = guardProviderValue(
    {
      merchantName: result.merchantName,
      itemName: result.itemName,
      categorySuggestion: result.categorySuggestion,
      occurredAt: result.occurredAt,
      rawText: result.rawText,
      items: result.items.map((item) => ({ name: item.name, brand: item.brand, categorySuggestion: item.categorySuggestion })),
    },
    PROVIDER_REQUEST_BOUNDARY_POLICY,
    "receipt_extraction_text",
  ) as {
    merchantName: string | null;
    itemName: string | null;
    categorySuggestion: string | null;
    occurredAt: string | null;
    rawText: string | null;
    items: { name: string | null; brand: string | null; categorySuggestion: string | null }[];
  };

  return {
    ...result,
    merchantName: guarded.merchantName,
    itemName: guarded.itemName,
    categorySuggestion: guarded.categorySuggestion,
    occurredAt: guarded.occurredAt,
    rawText: guarded.rawText,
    items: result.items.map((item, index) => ({ ...item, ...guarded.items[index] })),
  };
}

function validMinor(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 && value <= 1_000_000_000_000
    ? value : null;
}

/** Sanitize untrusted model output without manufacturing product information. */
export function normalizeReceiptItems(value: unknown): ReceiptItemExtraction[] {
  if (!Array.isArray(value)) return [];
  return value.slice(0, 50).flatMap((item: unknown) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) return [];
    const row = item as Record<string, unknown>;
    const text = (v: unknown, max: number): string | null => {
      if (typeof v !== "string" || !v.trim()) return null;
      // Classify before truncating (see providerRequest.guardProviderText).
      return guardProviderText(v, PROVIDER_REQUEST_BOUNDARY_POLICY, "receipt_item_text", max).trim();
    };
    const name = text(row.name, 200);
    const amountMinor = validMinor(row.amountMinor);
    if (name === null && amountMinor === null) return [];
    return [{ name, brand: text(row.brand, 120), amountMinor, categorySuggestion: text(row.categorySuggestion, 100) }];
  });
}
