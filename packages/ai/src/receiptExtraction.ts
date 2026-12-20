/**
 * Receipt/document extraction via the user's configured AI provider.
 *
 * Uses the same key resolver as Spensa chat. Only extracts -- never writes.
 * The caller must pipe the structured result through the existing proposal /
 * confirmation flow before any transaction is created.
 *
 * Currently Anthropic-only for vision; other providers get a clear capability
 * error instead of a fabricated result.
 */

import Anthropic from "@anthropic-ai/sdk";
import { containsSecret } from "@spencare/domain-core";
import { decryptSecret, getActiveEncryptedCredential } from "@spencare/domain-infra";
import type { AuthContext } from "@spencare/domain-application";
import { NoProviderConfiguredError } from "./provider.js";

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

export class ReceiptExtractionCapabilityError extends Error {
  constructor(provider: string) {
    super(`Receipt extraction is not yet supported for provider '${provider}'. Connect an Anthropic provider to use this feature.`);
    this.name = "ReceiptExtractionCapabilityError";
  }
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

/**
 * Thrown when the mandatory-security scan finds credential material in a
 * receipt payload. The message never contains the matched value.
 */
export class ReceiptExtractionBlockedError extends Error {
  constructor() {
    super("This document can't be sent for extraction because it contains something that looks like a credential or secret. Remove it and try again.");
    this.name = "ReceiptExtractionBlockedError";
  }
}

export async function extractReceiptFromImage(
  ctx: AuthContext,
  imageBase64: string,
  mimeType: "image/png" | "image/jpeg" | "image/webp" | "image/gif" | "application/pdf",
): Promise<ReceiptExtraction> {
  const credential = await getActiveEncryptedCredential(ctx.serviceRoleSupabase, ctx.userId);
  if (!credential) throw new NoProviderConfiguredError();

  if (credential.provider !== "anthropic") {
    throw new ReceiptExtractionCapabilityError(credential.provider);
  }

  const apiKey = decryptSecret(credential.encryptedApiKey, process.env.AI_PROVIDER_ENCRYPTION_KEY);
  const client = new Anthropic({ apiKey });

  // D4 mandatory-security scan: always on, independent of Privacy Mode. The
  // provider receives the prompt plus the document bytes, so both are
  // inspected: the prompt as text, and the base64 document decoded back to its
  // bytes (latin1 keeps every byte inspectable, so an uncompressed PDF text
  // layer or any embedded ASCII credential is visible). Raster pixel data is
  // opaque to a text scanner -- documented limitation, not a silent pass.
  const documentBytes = Buffer.from(imageBase64, "base64");
  // Every textual view of the same bytes: latin1 (1:1 byte view), UTF-16LE and
  // its byte-swapped form (UTF-16BE), so a UTF-16 text layer cannot hide.
  // swap16 throws on an odd length, so the big-endian view drops a stray byte.
  const evenLength = documentBytes.length - (documentBytes.length % 2);
  const decodedDocument = [
    documentBytes.toString("latin1"),
    documentBytes.toString("utf16le"),
    Buffer.from(documentBytes.subarray(0, evenLength)).swap16().toString("utf16le"),
  ].join("\n");
  let scanBlocked = true;
  try {
    scanBlocked = containsSecret(`${EXTRACTION_PROMPT}\n${decodedDocument}`);
  } catch {
    // The scanner itself failing must never let the document through: treat it
    // exactly like a hit and return the same safe application error.
    scanBlocked = true;
  }
  if (scanBlocked) {
    throw new ReceiptExtractionBlockedError();
  }

  const response = await client.messages.create({
    model: "claude-haiku-4-5-20251001",
    max_tokens: 2500,
    messages: [
      {
        role: "user",
        content: [
          mimeType === "application/pdf"
            ? { type: "document", source: { type: "base64", media_type: mimeType, data: imageBase64 } }
            : { type: "image", source: { type: "base64", media_type: mimeType, data: imageBase64 } },
          {
            type: "text",
            text: EXTRACTION_PROMPT,
          },
        ],
      },
    ],
  });

  const textBlock = response.content.find((b) => b.type === "text");
  if (!textBlock || textBlock.type !== "text") {
    return {
      documentKind: "unknown",
      merchantName: null, itemName: null, amountMinor: null, currency: null,
      occurredAt: null, categorySuggestion: null, confidence: "low", rawText: null, items: [],
    };
  }

  try {
    const raw = textBlock.text.trim().replace(/^```json\n?/, "").replace(/\n?```$/, "");
    const parsed = JSON.parse(raw) as Partial<ReceiptExtraction>;
    const documentKind = parsed.documentKind === "receipt" || parsed.documentKind === "statement"
      ? parsed.documentKind : "unknown";
    return {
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
      items: documentKind === "statement" || (mimeType === "application/pdf" && documentKind !== "receipt")
        ? [] : normalizeReceiptItems(parsed.items),
    };
  } catch {
    return {
      merchantName: null, itemName: null, amountMinor: null, currency: null,
      occurredAt: null, categorySuggestion: null, confidence: "low",
      rawText: textBlock.text.slice(0, 500), items: [],
    };
  }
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
    const text = (v: unknown, max: number) =>
      typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null;
    const name = text(row.name, 200);
    const amountMinor = validMinor(row.amountMinor);
    if (name === null && amountMinor === null) return [];
    return [{ name, brand: text(row.brand, 120), amountMinor, categorySuggestion: text(row.categorySuggestion, 100) }];
  });
}
