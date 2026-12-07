import { levenshteinDistance } from "@spencare/domain-core";

/** Collapses a name to lowercase alphanumeric for identity comparison. */
function slugify(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]/g, "");
}

/** Basic domain format guard. Does not verify DNS resolution. */
export function isValidDomain(domain: string): boolean {
  return (
    typeof domain === "string" &&
    domain.length >= 4 &&
    domain.length <= 253 &&
    /^[a-z0-9][a-z0-9\-.]+\.[a-z]{2,}$/i.test(domain)
  );
}

/**
 * Single-token slugs too generic to auto-link in backfill.
 * Checked against the ENTIRE slugified candidate name, not individual tokens,
 * so "googlepay" is allowed while "pay" alone is rejected.
 */
const AMBIGUOUS_SLUGS = new Set([
  "store", "shop", "market", "pay", "wallet", "app", "web",
  "online", "express", "india", "digital", "services",
]);

/**
 * Returns true when a Logo.dev search candidate is a high-confidence match
 * for the query merchant name. Conservative by design — auto-backfill only
 * links when names are effectively identical. Manual review handles uncertain
 * cases.
 *
 * Rules (all must pass):
 *  1. Domain passes basic format validation.
 *  2. Both slugified names are ≥3 chars.
 *  3. Candidate slug is not a known generic/ambiguous single-word term.
 *  4. Exact slug match, OR Levenshtein ≤1 with BOTH slugs ≥5 chars.
 *     (The length guard blocks short pairs like "jio" vs "bio" from fuzzy-matching.)
 */
export function logoDevCandidateMatches(
  queryName: string,
  candidateName: string,
  candidateDomain: string,
): boolean {
  if (!isValidDomain(candidateDomain)) return false;

  const qSlug = slugify(queryName);
  const cSlug = slugify(candidateName);

  if (qSlug.length < 3 || cSlug.length < 3) return false;
  if (AMBIGUOUS_SLUGS.has(cSlug)) return false;

  if (qSlug === cSlug) return true;

  // Allow exactly one-edit distance only when both slugs are ≥5 chars.
  if (qSlug.length >= 5 && cSlug.length >= 5) {
    return levenshteinDistance(qSlug, cSlug, 1) <= 1;
  }

  return false;
}
