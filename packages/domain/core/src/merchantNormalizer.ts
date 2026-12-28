/**
 * Pure merchant name normalizer — no I/O, no side effects.
 * Used by the resolver, seed imports, and the autocomplete search path.
 * See SPENMATE_MERCHANT_IDENTITY_SPEC.md §7.
 */

// Corporate suffix noise tokens. Deliberately narrow — geographic and industry
// terms (india, pay, digital) are intentionally excluded because they are part
// of legitimate merchant names (State Bank of India, Google Pay, Paytm Digital).
const NOISE_TOKENS = new Set([
  "ltd", "limited", "pvt", "private", "inc", "corp", "corporation",
  "technologies", "technology", "solutions", "services", "systems",
  "enterprises", "ventures",
]);

// UPI/bank descriptor prefixes to strip (e.g. "UPI/SWIGGY/123" → "swiggy")
const UPI_PREFIX_RE = /^(?:upi[-/]?|imps[-/]?|neft[-/]?|rtgs[-/]?)/i;
// UPI transaction reference suffix (numeric/alphanumeric id after the merchant)
const UPI_SUFFIX_RE = /[-/][A-Z0-9]{6,}$/i;

/**
 * Normalizes a raw merchant string to a consistent lowercase, punctuation-
 * stripped form used for fuzzy matching and de-duplication.
 *
 * Rules applied in order:
 * 1. Strip UPI/IMPS/NEFT/RTGS prefix
 * 2. Take the first segment before "/" (UPI reference separators)
 * 3. Strip UPI transaction reference suffix
 * 4. Strip trailing top-level domain suffixes (.in, .com, .co, .org, etc.)
 * 5. Lowercase
 * 6. Remove all punctuation except hyphens between word chars
 * 7. Collapse whitespace
 * 8. Remove trailing noise tokens (ltd, pvt, etc.)
 */
export function normalizeMerchantName(raw: string): string {
  if (!raw || !raw.trim()) return "";

  let s = raw.trim();

  // Strip UPI/IMPS/NEFT prefix
  s = s.replace(UPI_PREFIX_RE, "");

  // Take only the first "/" segment (e.g. "SWIGGY/9876543210/FOOD" → "SWIGGY")
  const slashIdx = s.indexOf("/");
  if (slashIdx > 0) s = s.slice(0, slashIdx);

  // Strip trailing reference IDs
  s = s.replace(UPI_SUFFIX_RE, "");
  // Only explicit order/reference descriptors or long numeric IDs are noise.
  // Never truncate a merchant to its first word or use substring brand matching.
  s = s.replace(/\s+(?:order|ref|reference|txn|transaction)\s*[:#-]?\s*[A-Z0-9-]*\d[A-Z0-9-]*$/i, "");
  s = s.replace(/\s+#?\d{6,}$/, "");

  // Lowercase early so domain-strip regexes are case-insensitive naturally
  s = s.toLowerCase();

  // Strip trailing domain suffixes (must run before punctuation stripping because
  // the dot is the separator we're matching). Handles "district.in", "swiggy.com",
  // "amazon.in", etc. Only strips standalone TLD suffixes — "foo.in" → "foo",
  // but "foo.india" → stays "foo.india" (not a real TLD pattern).
  s = s.replace(/\.[a-z]{2,3}(?:\.[a-z]{2})?$/i, "");

  // Remove punctuation except hyphens between word characters
  s = s.replace(/[^\w\s-]/g, " ");
  s = s.replace(/(?<!\w)-(?!\w)/g, " ");  // leading/trailing hyphens → space

  // Collapse whitespace
  s = s.replace(/\s+/g, " ").trim();

  // Remove trailing noise tokens
  const parts = s.split(" ");
  while (parts.length > 1 && NOISE_TOKENS.has(parts[parts.length - 1]!)) {
    parts.pop();
  }

  return parts.join(" ").trim();
}

/**
 * Classic single-row Wagner-Fischer Levenshtein distance.
 * Both strings should already be normalized before calling.
 * Short-circuits when |a|-|b| > maxDistance.
 */
export function levenshteinDistance(a: string, b: string, maxDistance = Infinity): number {
  if (a === b) return 0;
  if (Math.abs(a.length - b.length) > maxDistance) return maxDistance + 1;
  const m = a.length, n = b.length;
  let prev = Array.from({ length: n + 1 }, (_, i) => i);
  for (let i = 1; i <= m; i++) {
    const curr: number[] = [i];
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(curr[j - 1]! + 1, prev[j]! + 1, prev[j - 1]! + cost);
    }
    prev = curr;
  }
  return prev[n]!;
}

/**
 * Extracts a domain hint from raw text. Used for Tier 7 resolution.
 * Returns the first plausible domain-like token (e.g. "swiggy.com").
 * Returns null when no domain-like token is found.
 */
export function extractDomainHint(text: string): string | null {
  if (!text) return null;
  // Simple heuristic: find foo.tld or www.foo.tld patterns.
  // Bounded label run: an unbounded `[a-z0-9-]+` followed by a required "."
  // that may be entirely absent backtracks quadratically over a long,
  // dot-free run (same root cause as the fixes in gmailEmail/parse.ts and
  // amount.ts). Capped at 63 chars, the real DNS label length limit
  // (RFC 1035) — every legitimate domain label is already far under this.
  // Every current caller passes already length-capped text (merchantSchema
  // caps raw names at 120 chars), so this is defense-in-depth, not a live
  // production exploit.
  const match = text.match(/(?:www\.)?([a-z0-9-]{1,63}\.[a-z]{2,}(?:\.[a-z]{2})?)/i);
  return match ? match[0]!.toLowerCase().replace(/^www\./, "") : null;
}
