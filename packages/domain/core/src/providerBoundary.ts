/**
 * Provider boundary classifier (SEC-14, Pass 1).
 *
 * A pure, deterministic inspector for values that are about to cross the
 * Spensa -> external-AI-provider boundary. It never calls a provider, never
 * reads configuration, never touches the network or a database, and never
 * mutates its input -- the same package purity rule every other module in
 * domain-core follows.
 *
 * Contract:
 *  - "allow": every value was inspected and nothing sensitive was found.
 *  - "mask":  every value was inspected and sensitive content was replaced
 *             with fixed, non-reversible tokens.
 *  - "block": safety could not be proven (limit exceeded, unsupported type,
 *             unreadable structure). `safeValue` is null -- no raw content
 *             is ever returned alongside a block, not even a partially
 *             sanitized payload.
 *
 * Findings never carry raw values: only a stable code, a JSON-path-like
 * location built from the *sanitized* key, a category and a severity.
 *
 * Deliberate choices where the brief left room (all documented, all tested):
 *  - True cycles are MASKED as [CIRCULAR] rather than blocked: the circular
 *    edge is identifiable and replacing it is deterministic, while the rest
 *    of the payload stays provably safe. Shared (non-cyclic) references are
 *    allowed and memoized -- aliasing is preserved without walking twice.
 *  - maxDepth bounds CONTAINER nesting only (the root container is depth 0).
 *  - maxNodes counts values actually inspected; memoized repeats are not
 *    re-counted, and masked sensitive-key subtrees are not traversed.
 *  - Limit values are normalized: a non-finite or negative policy value is
 *    treated as 0 (fail closed) instead of silently disabling the check;
 *    fractional values are floored.
 *  - maxTotalCharacters bounds the aggregate characters scanned across all
 *    strings and keys, on top of the per-string maxStringLength.
 *  - Date values are serialized with Date.prototype.toISOString (never an
 *    override) and then classified as a string; an invalid Date is
 *    unsupported.
 *  - Accessor properties are never invoked (that would break purity): they
 *     block with reason "unknown_structure".
 *  - Non-plain objects with no own enumerable data block as "opaque_object":
 *    silently returning {} would lose data and could not be proven safe.
 *  - Own enumerable properties are streamed with for...in and traversal
 *    stops as soon as a limit blocks, so a huge object does not force a full
 *    key array up front. Residual limitation: the runtime's enumeration of
 *    an object's enumerable properties is still O(properties) when nothing
 *    blocks, and a hostile Proxy can make its ownKeys trap expensive.
 *  - Symbol-keyed properties are ignored, exactly like JSON serialization.
 *  - Object keys are classified too and masked in the output; findings use
 *    the masked key, never the raw one. Colliding masked keys get a
 *    deterministic "#2", "#3", ... suffix instead of overwriting data.
 *  - Regexes are bounded (no unbounded nested quantifiers) and text is
 *    normalized 1:1 (Devanagari/fullwidth digits, fullwidth currency signs)
 *    before matching, so spans still map to the original characters.
 *
 * Supported currency markers: ₹ $ € £ ¥ ₩ ₽ ₺ ₴ ₦ ₱ ฿ ₪ ₫ ₡ ₲ ৳ ₨ (plus
 * ＄ ￥ ￡ ￦ normalized to their ASCII forms), "Rs.", a broad ISO-4217 code
 * list (INR USD EUR GBP JPY CHF SGD AUD AED KRW CAD NZD HKD CNY SEK NOK DKK
 * ZAR THB MYR IDR PHP LKR BDT NPT PKR SAR QAR KWD BHD OMR MXN BRL RUB TRY PLN
 * ILS TWD VND NGN KES), the policy's preferredCurrency code, and a small
 * currency-name set (rupee(s), dollar(s), euro(s), pound(s), yen). Bare
 * numbers are NOT financial: a marker must be adjacent.
 *
 * Known PII limitations: names and postal addresses beyond the conservative
 * street-suffix heuristic are not detectable without unacceptable false
 * positives; Aadhaar has no checksum verification here; PAN matches its
 * documented shape only (case-insensitively, which can over-mask ordinary
 * tokens such as "hello1234x"). Bare 12-digit numbers starting 2-9 are
 * treated as Aadhaar candidates and can over-mask identifiers/timestamps.
 */

export type BoundaryAction = "allow" | "mask" | "block";

export type BoundaryCategory = "currency" | "pii" | "structured" | "limit" | "unknown";

/** A finding never contains the raw value it describes -- code + path only. */
export interface BoundaryFinding {
  code: string;
  path: string;
  category: BoundaryCategory;
  severity: "low" | "medium" | "high";
}

export interface ProviderBoundaryPolicy {
  /** ISO 4217 code treated as a currency marker in addition to the built-in set. */
  preferredCurrency?: string;
  /** Non-finite or negative values are normalized to 0 (fail closed); fractions are floored. */
  maxStringLength?: number;
  maxDepth?: number;
  maxArrayLength?: number;
  maxNodes?: number;
  /** Aggregate characters scanned across all strings and keys. Same normalization rules. */
  maxTotalCharacters?: number;
  /** Default true: function/symbol/bigint/undefined/exotic objects block instead of being masked. */
  blockOnUnknown?: boolean;
  /** Extra key-name pattern, tested against the raw key in addition to the built-in list. */
  sensitiveKeys?: RegExp;
}

export type ProviderBoundaryReason = "limit_exceeded" | "unsupported_type" | "unknown_structure";

export type ProviderBoundaryResult = {
  action: BoundaryAction;
  safeValue: unknown;
  findings: BoundaryFinding[];
  reason?: ProviderBoundaryReason;
};

/** Fixed, non-reversible replacement tokens. All occurrences share one token per kind. */
export const MASKED_AMOUNT = "[MASKED_AMOUNT]";
export const MASKED_PII = "[MASKED_PII]";
export const MASKED_VALUE = "[MASKED_VALUE]";
export const MASKED_UNSUPPORTED_TYPE = "[UNSUPPORTED_TYPE]";
export const MASKED_CIRCULAR_REFERENCE = "[CIRCULAR]";

/** Implementation-defined defaults, exported so callers and tests can see them. */
export const PROVIDER_BOUNDARY_DEFAULTS = {
  maxStringLength: 20_000,
  maxDepth: 32,
  maxArrayLength: 10_000,
  maxNodes: 100_000,
  maxTotalCharacters: 1_000_000,
  blockOnUnknown: true,
} as const;

type Severity = BoundaryFinding["severity"];

interface ResolvedPolicy {
  preferredCurrency?: string;
  maxStringLength: number;
  maxDepth: number;
  maxArrayLength: number;
  maxNodes: number;
  maxTotalCharacters: number;
  blockOnUnknown: boolean;
  sensitiveKeys: RegExp | null;
}

interface CurrencyMatchers {
  amount: RegExp;
  marker: RegExp;
}

interface WalkState {
  policy: ResolvedPolicy;
  findings: BoundaryFinding[];
  blocked: ProviderBoundaryReason | null;
  nodeCount: number;
  characterCount: number;
  memo: WeakMap<object, unknown>;
  currency: CurrencyMatchers;
}

interface Span {
  start: number;
  end: number;
}

interface PiiHit extends Span {
  code: string;
  severity: Severity;
}

interface TextCode {
  code: string;
  severity: Severity;
}

// ---------------------------------------------------------------------------
// Public entry point
// ---------------------------------------------------------------------------

/**
 * Inspect `value` and return a deterministically sanitized copy, or a block.
 * Pure: no input mutation, no I/O, no ambient state (all regexes are created
 * per call, so repeated calls with the same arguments are identical).
 */
export function classifyAndSanitize(
  value: unknown,
  policy: ProviderBoundaryPolicy = {},
): ProviderBoundaryResult {
  const resolved = resolvePolicy(policy);
  const state: WalkState = {
    policy: resolved,
    findings: [],
    blocked: null,
    nodeCount: 0,
    characterCount: 0,
    memo: new WeakMap(),
    currency: buildCurrencyMatchers(resolved.preferredCurrency),
  };

  let safeValue: unknown;
  try {
    safeValue = walk(value, "$", 0, new Set<object>(), state);
  } catch {
    // Last-resort guard (e.g. a hostile Proxy throwing from a trap we did not
    // anticipate). Never let a half-inspected payload escape as safe.
    blockAt(state, "$", "unreadable_value", "unknown", "unknown_structure");
    safeValue = null;
  }

  if (state.blocked !== null) {
    return { action: "block", safeValue: null, findings: state.findings, reason: state.blocked };
  }
  return {
    action: state.findings.length > 0 ? "mask" : "allow",
    safeValue,
    findings: state.findings,
  };
}

// ---------------------------------------------------------------------------
// Policy resolution
// ---------------------------------------------------------------------------

/** Counts are floored; a non-finite or negative value becomes 0 (fail closed). */
function normalizeLimit(value: number | undefined, fallback: number): number {
  if (value === undefined) return fallback;
  if (!Number.isFinite(value) || value < 0) return 0;
  return Math.floor(value);
}

function resolvePolicy(policy: ProviderBoundaryPolicy): ResolvedPolicy {
  const preferred =
    policy.preferredCurrency !== undefined && /^[A-Za-z]{3}$/.test(policy.preferredCurrency)
      ? policy.preferredCurrency.toUpperCase()
      : undefined;
  const resolved: ResolvedPolicy = {
    maxStringLength: normalizeLimit(policy.maxStringLength, PROVIDER_BOUNDARY_DEFAULTS.maxStringLength),
    maxDepth: normalizeLimit(policy.maxDepth, PROVIDER_BOUNDARY_DEFAULTS.maxDepth),
    maxArrayLength: normalizeLimit(policy.maxArrayLength, PROVIDER_BOUNDARY_DEFAULTS.maxArrayLength),
    maxNodes: normalizeLimit(policy.maxNodes, PROVIDER_BOUNDARY_DEFAULTS.maxNodes),
    maxTotalCharacters: normalizeLimit(
      policy.maxTotalCharacters,
      PROVIDER_BOUNDARY_DEFAULTS.maxTotalCharacters,
    ),
    blockOnUnknown: policy.blockOnUnknown ?? PROVIDER_BOUNDARY_DEFAULTS.blockOnUnknown,
    sensitiveKeys: null,
  };
  if (preferred !== undefined) resolved.preferredCurrency = preferred;
  if (policy.sensitiveKeys !== undefined) {
    // Clone without g/y so testing a key can never advance shared lastIndex.
    resolved.sensitiveKeys = new RegExp(
      policy.sensitiveKeys.source,
      policy.sensitiveKeys.flags.replace(/[gy]/g, ""),
    );
  }
  return resolved;
}

// ---------------------------------------------------------------------------
// Character normalization (length-preserving, so match spans map 1:1 back)
// ---------------------------------------------------------------------------

const DEVANAGARI_DIGIT_ZERO = 0x0966;
const FULLWIDTH_DIGIT_ZERO = 0xff10;

function normalizeForMatching(text: string): string {
  let output = "";
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    if (code >= DEVANAGARI_DIGIT_ZERO && code <= DEVANAGARI_DIGIT_ZERO + 9) {
      output += String(code - DEVANAGARI_DIGIT_ZERO);
    } else if (code >= FULLWIDTH_DIGIT_ZERO && code <= FULLWIDTH_DIGIT_ZERO + 9) {
      output += String(code - FULLWIDTH_DIGIT_ZERO);
    } else if (code === 0xff04) {
      output += "$";
    } else if (code === 0xffe5) {
      output += "¥";
    } else if (code === 0xffe1) {
      output += "£";
    } else if (code === 0xffe6) {
      output += "₩";
    } else {
      output += char;
    }
  }
  return output;
}

// ---------------------------------------------------------------------------
// Currency detection
// ---------------------------------------------------------------------------

const CURRENCY_SYMBOL_CLASS = "[₹$€£¥₩₽₺₴₦₱฿₪₫₡₲৳₨]";
const CURRENCY_ISO_CODES: readonly string[] = [
  "INR", "USD", "EUR", "GBP", "JPY", "CHF", "SGD", "AUD", "AED", "KRW",
  "CAD", "NZD", "HKD", "CNY", "SEK", "NOK", "DKK", "ZAR", "THB", "MYR",
  "IDR", "PHP", "LKR", "BDT", "NPT", "PKR", "SAR", "QAR", "KWD", "BHD",
  "OMR", "MXN", "BRL", "RUB", "PLN", "ILS", "TWD", "VND", "NGN",
  "KES",
];
const CURRENCY_NAME_SOURCE = "rupees?|dollars?|euros?|pounds?|yen";

/** Normal space (U+0020), no-break space (U+00A0) and thin space (U+202F). */
const GROUP_SPACE_SOURCE = "[ \\u00A0\\u202F]";

/**
 * Number shapes, most specific first:
 *  1. comma-grouped (Indian 1,25,000 or international 1,250,000), optional decimal
 *  2. dot-grouped European (2.450,75)
 *  3. space-grouped (1 250 000 / 12 34 567), optional decimal
 *  4. ungrouped, optional decimal
 * Every repetition is bounded: a 20k-digit "amount" is not an amount, and
 * unbounded groups would let the matcher backtrack quadratically.
 */
const AMOUNT_NUMBER_SOURCE = [
  "\\d{1,3}(?:,\\d{2,3}){1,12}(?:\\.\\d{1,10})?",
  "\\d{1,3}(?:\\.\\d{3}){1,12}(?:,\\d{1,10})?",
  `\\d{1,3}(?:${GROUP_SPACE_SOURCE}\\d{2,3}){1,12}(?:[.,]\\d{1,10})?(?!\\d)`,
  "\\d{1,20}(?:[.,]\\d{1,10})?",
].join("|");
const SIGN_SOURCE = "[-−]?";

function buildCurrencyMatchers(preferredCurrency?: string): CurrencyMatchers {
  const codes = [...CURRENCY_ISO_CODES];
  if (preferredCurrency !== undefined && !codes.includes(preferredCurrency)) {
    codes.push(preferredCurrency);
  }

  const marker = [
    CURRENCY_SYMBOL_CLASS,
    "\\bRs\\.?",
    `\\b(?:${codes.join("|")})(?![A-Za-z])`,
    `\\b(?:${CURRENCY_NAME_SOURCE})(?![A-Za-z])`,
  ].join("|");
  const number = `(?:${AMOUNT_NUMBER_SOURCE})`;

  // A "marked" token always contains a currency marker, either before or
  // after the number. A marker used as a suffix must not be immediately
  // followed by a digit -- otherwise "2024-2025 ₹500" would bind the marker
  // to the year and leave the real amount's digits exposed.
  const marked = `(?:\\(\\s*)?${SIGN_SOURCE}(?:(?:${marker})\\s*${SIGN_SOURCE}${number}|${SIGN_SOURCE}${number}\\s*(?:${marker})(?!\\d))(?:\\s*\\))?`;
  const plain = `(?:\\(\\s*)?${SIGN_SOURCE}${number}(?:\\s*\\))?`;
  const qualifier = "(?:~|approximately|approx\\.?|about|around)\\s*";

  const branches = [
    // Ranges first so the whole span is masked as one token.
    `between\\s+${marked}\\s+and\\s+${marked}`,
    `between\\s+${marked}\\s+and\\s+${plain}`,
    `between\\s+${plain}\\s+and\\s+${marked}`,
    `${marked}\\s*(?:-|–|—|to)\\s*${marked}`,
    `${marked}\\s*(?:-|–|—|to)\\s*${plain}`,
    `${plain}\\s*(?:-|–|—|to)\\s*${marked}`,
    `${qualifier}${marked}`,
    marked,
  ];
  return {
    amount: new RegExp(branches.join("|"), "gi"),
    // Cheap pre-filter: without a marker the expensive matcher cannot match.
    marker: new RegExp(marker, "i"),
  };
}

/**
 * After a match, absorb any immediately following digits / grouped digits so
 * a fragment of a longer number can never survive outside the mask.
 */
function extendSpanEnd(text: string, end: number): number {
  let cursor = end;
  const consumeDigits = (): void => {
    while (cursor < text.length && text.charCodeAt(cursor) >= 48 && text.charCodeAt(cursor) <= 57) {
      cursor += 1;
    }
  };
  consumeDigits();
  for (;;) {
    const next = text.charCodeAt(cursor);
    const isSeparator = next === 46 || next === 44; // "." or ","
    if (isSeparator) {
      let probe = cursor + 1;
      if (probe < text.length && text.charCodeAt(probe) >= 48 && text.charCodeAt(probe) <= 57) {
        cursor = probe;
        consumeDigits();
        continue;
      }
      break;
    }
    // Space / NBSP / thin space followed by a digit: keep masking.
    const isGroupSpace = next === 32 || next === 0xa0 || next === 0x202f;
    if (!isGroupSpace) break;
    let probe = cursor + 1;
    while (probe < text.length && (text.charCodeAt(probe) === 32 || text.charCodeAt(probe) === 0xa0 || text.charCodeAt(probe) === 0x202f)) {
      probe += 1;
    }
    if (probe >= text.length || text.charCodeAt(probe) < 48 || text.charCodeAt(probe) > 57) break;
    cursor = probe;
    consumeDigits();
  }
  return cursor;
}

function maskCurrency(text: string, matchers: CurrencyMatchers): { value: string; masked: boolean } {
  const normalized = normalizeForMatching(text);
  matchers.marker.lastIndex = 0;
  if (!matchers.marker.test(normalized)) return { value: text, masked: false };

  const spans: Span[] = [];
  matchers.amount.lastIndex = 0;
  let match = matchers.amount.exec(normalized);
  while (match !== null) {
    if (match[0].length === 0) {
      matchers.amount.lastIndex += 1;
    } else {
      const start = match.index;
      spans.push({ start, end: extendSpanEnd(normalized, start + match[0].length) });
    }
    match = matchers.amount.exec(normalized);
  }
  if (spans.length === 0) return { value: text, masked: false };
  return { value: replaceSpans(text, spans, MASKED_AMOUNT), masked: true };
}

/** Shared span replacement: every non-overlapping span becomes one fixed token. */
function replaceSpans(text: string, spans: Span[], token: string): string {
  let output = "";
  let cursor = 0;
  for (const span of spans) {
    output += text.slice(cursor, span.start) + token;
    cursor = span.end;
  }
  output += text.slice(cursor);
  return output;
}

// ---------------------------------------------------------------------------
// PII detection
// ---------------------------------------------------------------------------

function execAll(text: string, pattern: RegExp, onMatch: (match: RegExpExecArray) => void): void {
  pattern.lastIndex = 0;
  let match = pattern.exec(text);
  while (match !== null) {
    if (match[0].length === 0) {
      pattern.lastIndex += 1;
    } else {
      onMatch(match);
    }
    match = pattern.exec(text);
  }
}

function maskPii(text: string): { value: string; codes: TextCode[] } {
  const normalized = normalizeForMatching(text);
  const candidates: PiiHit[] = [];
  collectEmailHits(normalized, candidates);
  collectCardHits(normalized, candidates);
  collectIbanHits(normalized, candidates);
  collectAadhaarHits(normalized, candidates);
  collectPanHits(normalized, candidates);
  collectAddressHits(normalized, candidates);
  collectPhoneHits(normalized, candidates);
  if (candidates.length === 0) return { value: text, codes: [] };

  // Every candidate already passed its own validation (Luhn, mod-97, ...), so
  // overlapping candidates are merged into their UNION rather than letting a
  // "winner" discard a loser whole -- discarding would leave the uncovered
  // tail of the loser (e.g. the street name after a card number) unmasked.
  // Sorting by start (longest first on ties) makes the merge deterministic.
  const ordered = [...candidates].sort((a, b) => a.start - b.start || b.end - a.end);
  const unions: Array<{ start: number; end: number; members: PiiHit[] }> = [];
  for (const candidate of ordered) {
    const current = unions[unions.length - 1];
    if (current !== undefined && candidate.start < current.end) {
      current.end = Math.max(current.end, candidate.end);
      current.members.push(candidate);
    } else {
      unions.push({ start: candidate.start, end: candidate.end, members: [candidate] });
    }
  }

  const codes: TextCode[] = [];
  const seenCodes = new Set<string>();
  for (const union of unions) {
    for (const member of union.members) {
      if (seenCodes.has(member.code)) continue;
      seenCodes.add(member.code);
      codes.push({ code: member.code, severity: member.severity });
    }
  }

  return { value: replaceSpans(text, unions, MASKED_PII), codes };
}

function pushHit(
  out: PiiHit[],
  match: RegExpExecArray,
  code: string,
  severity: Severity,
  end = match.index + match[0].length,
): void {
  out.push({ start: match.index, end, code, severity });
}

function collectEmailHits(text: string, out: PiiHit[]): void {
  // Cheap fast path, then a bounded matcher: every quantifier is capped, so a
  // 20k-digit run costs O(n * constant) instead of quadratic backtracking.
  if (!text.includes("@")) return;
  const pattern =
    /[A-Za-z0-9._%+'-]{1,64}@[A-Za-z0-9-]{1,63}(?:\.[A-Za-z0-9-]{1,63}){0,8}\.[A-Za-z]{2,24}/g;
  execAll(text, pattern, (match) => pushHit(out, match, "pii_email", "medium"));
}

function collectCardHits(text: string, out: PiiHit[]): void {
  // 13-19 digits, allowing repeated spaces/tabs/dashes between digits, Luhn-checked.
  const pattern = /(?<!\d)\d(?:[ \t-]*\d){12,18}(?!\d)/g;
  execAll(text, pattern, (match) => {
    const digits = match[0].replace(/[ \t-]/g, "");
    if (digits.length < 13 || digits.length > 19) return;
    if (!passesLuhn(digits)) return;
    pushHit(out, match, "pii_card", "high");
  });
}

function collectIbanHits(text: string, out: PiiHit[]): void {
  // Spaces or hyphens between groups; validated by mod-97 after stripping.
  const pattern = /\b[A-Z]{2}\d{2}(?:[ -]?[A-Z0-9]{1,4}){2,8}\b/g;
  execAll(text, pattern, (match) => {
    const compact = match[0].replace(/[ -]/g, "");
    if (!isValidIban(compact)) return;
    pushHit(out, match, "pii_iban", "high");
  });
}

function collectAadhaarHits(text: string, out: PiiHit[]): void {
  // UIDAI never issues numbers starting with 0 or 1.
  //  - grouped 4-4-4 with spaces/hyphens
  //  - ungrouped 12 digits, bounded so it cannot be a fragment of a longer run
  const grouped = /(?<!\d)[2-9]\d{3}[ -]\d{4}[ -]\d{4}(?!\d)/g;
  execAll(text, grouped, (match) => pushHit(out, match, "pii_aadhaar", "high"));
  const ungrouped = /(?<![\d-])[2-9]\d{11}(?![\d-])/g;
  execAll(text, ungrouped, (match) => pushHit(out, match, "pii_aadhaar", "high"));
}

function collectPanHits(text: string, out: PiiHit[]): void {
  // Indian PAN shape: 5 letters, 4 digits, 1 letter. Case-insensitive so
  // lowercased evasions are still caught (documented over-masking risk).
  const pattern = /\b[A-Z]{5}\d{4}[A-Z]\b/gi;
  execAll(text, pattern, (match) => pushHit(out, match, "pii_pan", "high"));
}

function collectAddressHits(text: string, out: PiiHit[]): void {
  // Conservative street-suffix heuristic -- no arbitrary-name detection.
  // Word runs are bounded so a 20k-letter token cannot backtrack quadratically.
  const pattern =
    /\b\d{1,5}\s+(?:[A-Z][A-Za-z.'-]{0,40}\s+){0,4}(?:Street|St|Road|Rd|Avenue|Ave|Lane|Ln|Boulevard|Blvd|Drive|Dr|Nagar|Colony|Sector|Layout|Cross)\b/g;
  execAll(text, pattern, (match) => pushHit(out, match, "pii_address", "medium"));
}

function collectPhoneHits(text: string, out: PiiHit[]): void {
  const pattern = new RegExp(
    [
      "(?:\\+|00)\\d{1,3}[\\s.-]?(?:\\(?\\d{1,5}\\)?[\\s.-]?){1,5}\\d{1,5}",
      "\\(\\d{1,5}\\)[\\s.-]?\\d{2,5}(?:[\\s.-]\\d{2,5}){1,4}",
      "(?<!\\d)\\d{2,5}(?:[ -]\\d{2,5}){1,4}(?!\\d)",
    ].join("|"),
    "g",
  );
  execAll(text, pattern, (match) => {
    const candidate = trimPhoneToMaxDigits(match[0]);
    if (!isPhoneLike(candidate)) return;
    pushHit(out, match, "pii_phone", "medium", match.index + candidate.length);
  });

  // Bare Indian mobile: exactly 10 digits starting 6-9.
  const mobile = /(?<!\d)[6-9]\d{9}(?!\d)/g;
  execAll(text, mobile, (match) => pushHit(out, match, "pii_phone", "medium"));
}

function digitCount(value: string): number {
  let count = 0;
  for (const char of value) {
    if (char >= "0" && char <= "9") count += 1;
  }
  return count;
}

/** Greedy matching can swallow the next number; keep at most 15 digits (E.164). */
function trimPhoneToMaxDigits(raw: string): string {
  let candidate = raw.trimEnd();
  while (digitCount(candidate) > 15) {
    const next = candidate.replace(/[\s.-]?\d+$/, "").trimEnd();
    if (next === candidate || next.length === 0) break;
    candidate = next;
  }
  return candidate;
}

function isPhoneLike(candidate: string): boolean {
  const digits = digitCount(candidate);
  if (digits < 8 || digits > 15) return false;
  if (candidate.startsWith("+") || candidate.startsWith("00")) return true;
  if (candidate.includes("(")) return true;
  if (candidate.includes(" ")) return digits >= 10;
  const groups = candidate.split(/[^\d]+/).filter((group) => group.length > 0).length;
  return groups >= 3 && groups <= 4 && digits >= 10;
}

function passesLuhn(digits: string): boolean {
  let sum = 0;
  let double = false;
  for (let index = digits.length - 1; index >= 0; index -= 1) {
    let digit = digits.charCodeAt(index) - 48;
    if (double) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    sum += digit;
    double = !double;
  }
  return sum % 10 === 0;
}

function isValidIban(compact: string): boolean {
  if (compact.length < 15 || compact.length > 34) return false;
  const rearranged = compact.slice(4) + compact.slice(0, 4);
  let remainder = 0;
  for (const char of rearranged) {
    const value = char >= "0" && char <= "9" ? char : String(char.charCodeAt(0) - 55);
    for (const digit of value) {
      remainder = (remainder * 10 + Number(digit)) % 97;
    }
  }
  return remainder === 1;
}

// ---------------------------------------------------------------------------
// Structured traversal
// ---------------------------------------------------------------------------

const EXOTIC_OBJECT_TAGS = new Set([
  "[object Map]",
  "[object Set]",
  "[object WeakMap]",
  "[object WeakSet]",
  "[object RegExp]",
  "[object Promise]",
  "[object Error]",
  "[object ArrayBuffer]",
  "[object SharedArrayBuffer]",
  "[object DataView]",
  "[object String]",
  "[object Number]",
  "[object Boolean]",
  "[object Symbol]",
]);

const SENSITIVE_KEY_EXACT = new Set([
  "amount",
  "amounts",
  "amountminor",
  "amountminorunits",
  "balance",
  "balances",
  "balanceminor",
  "card",
  "cardnumber",
  "creditcard",
  "creditcardnumber",
  "accountnumber",
  "accountno",
  "ssn",
  "socialsecuritynumber",
  "aadhaar",
  "aadhaarnumber",
  "adhar",
  "pan",
  "pannumber",
  "iban",
  "ifsc",
  "upi",
  "upiid",
  "phone",
  "phonenumber",
  "mobile",
  "mobilenumber",
  "email",
  "emailaddress",
  "cvv",
  "cvc",
  "pin",
  "password",
  "passcode",
  "secret",
  "token",
  "salary",
  "creditlimit",
  "availablecredit",
  "outstanding",
  "debt",
  "due",
  "dues",
  "minimumdue",
  "routingnumber",
  "taxid",
  "passport",
  "passportnumber",
  "dob",
  "dateofbirth",
  "address",
  "postaladdress",
]);

const SENSITIVE_KEY_SUFFIXES = [
  "amount",
  "amountminor",
  "amountminorunits",
  "balance",
  "balanceminor",
  "cardnumber",
  "accountnumber",
  "phonenumber",
  "mobilenumber",
  "emailaddress",
  "token",
  "secret",
  "password",
  "apikey",
  "creditlimit",
  "availablecredit",
];

function isSensitiveKey(key: string, extra: RegExp | null): boolean {
  const normalized = key.toLowerCase().replace(/[^a-z0-9]/g, "");
  if (normalized.length > 0) {
    if (SENSITIVE_KEY_EXACT.has(normalized)) return true;
    if (SENSITIVE_KEY_SUFFIXES.some((suffix) => normalized.endsWith(suffix))) return true;
  }
  if (extra !== null) return extra.test(key);
  return false;
}

const IDENTIFIER_KEY = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

function appendKey(path: string, key: string): string {
  return IDENTIFIER_KEY.test(key) ? `${path}.${key}` : `${path}[${JSON.stringify(key)}]`;
}

const MAX_ARRAY_INDEX = 4294967295;

function isArrayIndex(key: string): boolean {
  if (!/^\d+$/.test(key)) return false;
  const index = Number(key);
  return index >= 0 && index < MAX_ARRAY_INDEX && String(index) === key;
}

/** Never `target[key] = value`: an own "__proto__" key must not set the prototype. */
function defineOwn(target: object, key: string, value: unknown): void {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    configurable: true,
    writable: true,
  });
}

/**
 * Masked keys can collide; a deterministic suffix keeps both values instead
 * of overwriting. `counters` remembers the last suffix used per base key, so
 * k colliding keys cost O(k) amortized instead of rescanning from #2 each time.
 */
function uniqueKey(target: object, counters: Map<string, number>, key: string): string {
  let counter = counters.get(key) ?? 1; // 1 == the base key itself
  let candidate = key;
  while (Object.prototype.hasOwnProperty.call(target, candidate)) {
    counter += 1;
    candidate = `${key}#${counter}`;
  }
  counters.set(key, counter);
  return candidate;
}

function pushFinding(
  state: WalkState,
  code: string,
  path: string,
  category: BoundaryCategory,
  severity: Severity,
): void {
  state.findings.push({ code, path, category, severity });
}

function blockAt(
  state: WalkState,
  path: string,
  code: string,
  category: BoundaryCategory,
  reason: ProviderBoundaryReason,
): void {
  pushFinding(state, code, path, category, "high");
  if (state.blocked === null) state.blocked = reason;
}

function handleUnsupported(path: string, state: WalkState): unknown {
  if (state.policy.blockOnUnknown) {
    blockAt(state, path, "unsupported_type", "unknown", "unsupported_type");
    return null;
  }
  pushFinding(state, "unsupported_type", path, "unknown", "medium");
  return MASKED_UNSUPPORTED_TYPE;
}

function walk(
  value: unknown,
  path: string,
  depth: number,
  ancestors: Set<object>,
  state: WalkState,
): unknown {
  if (state.blocked !== null) return null;

  if (typeof value === "object" && value !== null) {
    const objectValue = value;
    if (ancestors.has(objectValue)) {
      pushFinding(state, "circular_reference", path, "structured", "low");
      return MASKED_CIRCULAR_REFERENCE;
    }
    if (state.memo.has(objectValue)) return state.memo.get(objectValue);
  }

  state.nodeCount += 1;
  if (state.nodeCount > state.policy.maxNodes) {
    blockAt(state, path, "max_nodes", "limit", "limit_exceeded");
    return null;
  }

  if (value === null) return null;

  switch (typeof value) {
    case "string":
      return classifyString(value, path, state);
    case "number":
      return Number.isFinite(value) ? value : handleUnsupported(path, state);
    case "boolean":
      return value;
    case "undefined":
    case "bigint":
    case "symbol":
    case "function":
      return handleUnsupported(path, state);
    case "object":
      return walkObject(value, path, depth, ancestors, state);
  }
}

function walkObject(
  objectValue: object,
  path: string,
  depth: number,
  ancestors: Set<object>,
  state: WalkState,
): unknown {
  let tag: string;
  try {
    tag = Object.prototype.toString.call(objectValue);
  } catch {
    blockAt(state, path, "unreadable_value", "unknown", "unknown_structure");
    return null;
  }

  if (tag === "[object Date]") {
    // Call the real prototype methods: a subclass may override them.
    const time = Date.prototype.getTime.call(objectValue as Date);
    if (!Number.isFinite(time)) return handleUnsupported(path, state);
    return classifyString(Date.prototype.toISOString.call(objectValue as Date), path, state);
  }

  if (EXOTIC_OBJECT_TAGS.has(tag) || ArrayBuffer.isView(objectValue)) {
    return handleUnsupported(path, state);
  }

  if (depth > state.policy.maxDepth) {
    blockAt(state, path, "max_depth", "limit", "limit_exceeded");
    return null;
  }

  if (Array.isArray(objectValue)) {
    return walkArray(objectValue, path, depth, ancestors, state);
  }
  return walkRecord(objectValue, path, depth, ancestors, state);
}

function walkArray(
  array: unknown[],
  path: string,
  depth: number,
  ancestors: Set<object>,
  state: WalkState,
): unknown {
  if (array.length > state.policy.maxArrayLength) {
    blockAt(state, path, "max_array_length", "limit", "limit_exceeded");
    return null;
  }

  ancestors.add(array);
  const result: unknown[] = new Array(array.length);
  for (let index = 0; index < array.length; index += 1) {
    if (state.blocked !== null) break;
    const indexPath = `${path}[${index}]`;
    let descriptor: PropertyDescriptor | undefined;
    try {
      descriptor = Object.getOwnPropertyDescriptor(array, String(index));
    } catch {
      blockAt(state, indexPath, "unreadable_value", "unknown", "unknown_structure");
      break;
    }
    if (descriptor === undefined) {
      // Sparse hole: JSON serialization represents it as null.
      result[index] = null;
    } else if (descriptor.get !== undefined || descriptor.set !== undefined) {
      blockAt(state, indexPath, "accessor_property", "unknown", "unknown_structure");
      break;
    } else {
      result[index] = walk(descriptor.value, indexPath, depth + 1, ancestors, state);
    }
  }

  // Extra enumerable array properties (e.g. arr.note = "₹500") are data too;
  // dropping them uninspected would leak them through any serializer that
  // keeps own properties. They are inspected and preserved on the copy.
  const extraKeyCounters = new Map<string, number>();
  try {
    for (const key in array) {
      if (state.blocked !== null) break;
      if (!Object.prototype.hasOwnProperty.call(array, key)) continue;
      if (isArrayIndex(key)) continue;
      walkOwnProperty(
        array,
        key,
        path,
        depth,
        ancestors,
        state,
        result as unknown as Record<string, unknown>,
        extraKeyCounters,
      );
    }
  } catch {
    blockAt(state, path, "unreadable_value", "unknown", "unknown_structure");
  }

  ancestors.delete(array);
  if (state.blocked !== null) return null;
  state.memo.set(array, result);
  return result;
}

function walkRecord(
  record: object,
  path: string,
  depth: number,
  ancestors: Set<object>,
  state: WalkState,
): unknown {
  let prototype: object | null;
  try {
    prototype = Object.getPrototypeOf(record);
  } catch {
    blockAt(state, path, "unreadable_value", "unknown", "unknown_structure");
    return null;
  }
  const isPlain = prototype === null || prototype === Object.prototype;

  ancestors.add(record);
  const result: Record<string, unknown> = {};
  const keyCounters = new Map<string, number>();
  let sawOwnKey = false;
  try {
    // Streaming keys instead of Object.keys: the loop stops as soon as a
    // limit blocks, so a huge object never forces a full key array first.
    for (const key in record) {
      if (state.blocked !== null) break;
      if (!Object.prototype.hasOwnProperty.call(record, key)) continue;
      sawOwnKey = true;
      walkOwnProperty(record, key, path, depth, ancestors, state, result, keyCounters);
    }
  } catch {
    blockAt(state, path, "unreadable_value", "unknown", "unknown_structure");
  }
  ancestors.delete(record);

  if (state.blocked !== null) return null;
  if (!isPlain && !sawOwnKey) {
    // A class instance whose data lives in private fields or on the
    // prototype: copying it as {} would silently lose information.
    blockAt(state, path, "opaque_object", "unknown", "unknown_structure");
    return null;
  }
  state.memo.set(record, result);
  return result;
}

function walkOwnProperty(
  source: object,
  rawKey: string,
  path: string,
  depth: number,
  ancestors: Set<object>,
  state: WalkState,
  target: Record<string, unknown>,
  keyCounters: Map<string, number>,
): void {
  if (rawKey.length > state.policy.maxStringLength) {
    blockAt(state, path, "max_string_length", "limit", "limit_exceeded");
    return;
  }
  state.characterCount += rawKey.length;
  if (state.characterCount > state.policy.maxTotalCharacters) {
    blockAt(state, path, "max_total_characters", "limit", "limit_exceeded");
    return;
  }

  // Keys are classified like values: a key can itself be an email or an amount.
  const sanitizedKey = sanitizeText(rawKey, state);
  const safeKey = sanitizedKey.value;
  const finalKey = uniqueKey(target, keyCounters, safeKey);
  const keyPath = appendKey(path, finalKey);
  for (const code of sanitizedKey.codes) {
    pushFinding(state, code.code, keyPath, code.code === "currency_amount" ? "currency" : "pii", code.severity);
  }
  if (state.blocked !== null) return;

  let descriptor: PropertyDescriptor | undefined;
  try {
    descriptor = Object.getOwnPropertyDescriptor(source, rawKey);
  } catch {
    blockAt(state, keyPath, "unreadable_value", "unknown", "unknown_structure");
    return;
  }
  if (descriptor === undefined) return;
  if (descriptor.get !== undefined || descriptor.set !== undefined) {
    // Invoking a getter would be a side effect -- purity wins.
    blockAt(state, keyPath, "accessor_property", "unknown", "unknown_structure");
    return;
  }

  if (isSensitiveKey(rawKey, state.policy.sensitiveKeys)) {
    const sensitiveValue = descriptor.value;
    if (sensitiveValue === null || sensitiveValue === undefined) {
      defineOwn(target, finalKey, null);
    } else {
      pushFinding(state, "sensitive_key", keyPath, "structured", "high");
      defineOwn(target, finalKey, MASKED_VALUE);
    }
  } else {
    defineOwn(target, finalKey, walk(descriptor.value, keyPath, depth + 1, ancestors, state));
  }
}

// ---------------------------------------------------------------------------
// String classification
// ---------------------------------------------------------------------------

/** Currency first, then PII on what remains (masked tokens contain no digits). */
function sanitizeText(text: string, state: WalkState): { value: string; codes: TextCode[] } {
  const currency = maskCurrency(text, state.currency);
  const pii = maskPii(currency.value);
  const codes: TextCode[] = [];
  if (currency.masked) codes.push({ code: "currency_amount", severity: "medium" });
  codes.push(...pii.codes);
  return { value: pii.value, codes };
}

function classifyString(text: string, path: string, state: WalkState): string {
  if (text.length > state.policy.maxStringLength) {
    blockAt(state, path, "max_string_length", "limit", "limit_exceeded");
    return "";
  }
  state.characterCount += text.length;
  if (state.characterCount > state.policy.maxTotalCharacters) {
    blockAt(state, path, "max_total_characters", "limit", "limit_exceeded");
    return "";
  }

  const sanitized = sanitizeText(text, state);
  for (const code of sanitized.codes) {
    pushFinding(state, code.code, path, code.code === "currency_amount" ? "currency" : "pii", code.severity);
  }
  return sanitized.value;
}
