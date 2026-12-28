/**
 * Bank and financial-institution directory.
 *
 * A curated seed catalogue of major institutions used as the first search
 * tier. Logo.dev is the second tier (live API, see the web institution search
 * route). Neither tier is authoritative directory infrastructure; both are
 * enrichment sources layered on top of the user-entered institution string.
 *
 * Design decisions (from owner scope, Dec 2026):
 * - Institution is a human-readable display name, stored as text on the
 *   accounts row. The UUID on that row is canonical identity.
 * - Logo.dev resolves logos from verified domain mappings; never infer a
 *   mapping from institution name alone.
 * - Manual entry is always permitted when no directory match exists.
 * - Do not claim exhaustive worldwide coverage.
 */

export type InstitutionType = "bank" | "fintech" | "credit_union" | "neobank" | "investment" | "other";

export interface InstitutionEntry {
  /** Stable slug used as the in-process identifier (never stored in DB). */
  id: string;
  /** Canonical display name. */
  name: string;
  /** Country code (ISO 3166-1 alpha-2). */
  country: string;
  /** Category for ranking/filtering. */
  type: InstitutionType;
  /** Verified domain for Logo.dev CDN resolution. null = no verified mapping. */
  logoDomain: string | null;
  /** Lower-cased alternate names and abbreviations for search. */
  aliases: string[];
}

export interface InstitutionSearchResult extends InstitutionEntry {
  /** Confidence in the match: "exact" > "alias" > "prefix" > "contains". */
  matchType: "exact" | "alias" | "prefix" | "contains";
  /** Logo CDN URL, or null when logoDomain is absent or key is missing. */
  logoUrl: string | null;
}

/**
 * Builds a Logo.dev CDN URL for a domain.
 * Returns null when no publishable key is configured (server env only).
 */
export function buildInstitutionLogoUrl(
  logoDomain: string | null,
  publishableKey: string | undefined,
): string | null {
  if (!logoDomain || !publishableKey) return null;
  return `https://img.logo.dev/${encodeURIComponent(logoDomain)}?token=${publishableKey}&format=png&size=128&fallback=404`;
}

/** Collapses a string to lowercase alphanumeric for fuzzy comparison. */
function slug(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]/g, "");
}

/**
 * Search the curated institution catalogue.
 *
 * Ranking: exact name slug > alias slug > name prefix > name/alias contains.
 * Returns at most `limit` entries, ordered by rank.
 *
 * Does NOT call Logo.dev; callers should supplement with the API route for
 * institutions not found here.
 */
export function searchInstitutions(
  query: string,
  options?: { limit?: number; country?: string },
): InstitutionEntry[] {
  const limit = options?.limit ?? 8;
  const countryFilter = options?.country?.toLowerCase() ?? null;
  const q = slug(query);
  if (q.length < 1) return [];

  type Ranked = { entry: InstitutionEntry; matchType: "exact" | "alias" | "prefix" | "contains"; score: number };
  const ranked: Ranked[] = [];

  for (const entry of INSTITUTION_CATALOGUE) {
    if (countryFilter && entry.country.toLowerCase() !== countryFilter) continue;
    const nameSlug = slug(entry.name);
    const allSlugs = [nameSlug, ...entry.aliases.map(slug)];

    let best: Ranked | null = null;
    for (const s of allSlugs) {
      const isName = s === nameSlug;
      let matchType: Ranked["matchType"] | null = null;
      let score = 0;
      if (s === q) { matchType = isName ? "exact" : "alias"; score = isName ? 100 : 90; }
      else if (s.startsWith(q)) { matchType = isName ? "prefix" : "prefix"; score = isName ? 70 : 60; }
      else if (s.includes(q) || q.includes(s)) { matchType = "contains"; score = isName ? 40 : 30; }
      if (matchType && (!best || score > best.score)) {
        best = { entry, matchType, score };
      }
    }
    if (best) ranked.push(best);
  }

  ranked.sort((a, b) => b.score - a.score || a.entry.name.localeCompare(b.entry.name));
  return ranked.slice(0, limit).map(r => r.entry);
}

// ---------------------------------------------------------------------------
// Curated seed catalogue
// Covers major Indian banks (priority) + selected global institutions.
// Domains are verified against publicly known primary web domains.
// ---------------------------------------------------------------------------
export const INSTITUTION_CATALOGUE: InstitutionEntry[] = [
  // ── India — public-sector banks ──────────────────────────────────────────
  {
    id: "sbi",
    name: "State Bank of India",
    country: "IN",
    type: "bank",
    logoDomain: "sbi.co.in",
    aliases: ["sbi", "state bank", "statebankofindia"],
  },
  {
    id: "pnb",
    name: "Punjab National Bank",
    country: "IN",
    type: "bank",
    logoDomain: "pnbindia.in",
    aliases: ["pnb", "punjab national"],
  },
  {
    id: "bank-of-baroda",
    name: "Bank of Baroda",
    country: "IN",
    type: "bank",
    logoDomain: "bankofbaroda.in",
    aliases: ["bob", "bankofbaroda"],
  },
  {
    id: "canara-bank",
    name: "Canara Bank",
    country: "IN",
    type: "bank",
    logoDomain: "canarabank.in",
    aliases: ["canara", "canarabank"],
  },
  {
    id: "union-bank",
    name: "Union Bank of India",
    country: "IN",
    type: "bank",
    logoDomain: "unionbankofindia.co.in",
    aliases: ["union bank", "ubi", "unionbank"],
  },
  {
    id: "bank-of-india",
    name: "Bank of India",
    country: "IN",
    type: "bank",
    logoDomain: "bankofindia.co.in",
    aliases: ["boi", "bankofindia"],
  },
  {
    id: "central-bank",
    name: "Central Bank of India",
    country: "IN",
    type: "bank",
    logoDomain: "centralbankofindia.co.in",
    aliases: ["central bank", "cbi"],
  },
  {
    id: "indian-bank",
    name: "Indian Bank",
    country: "IN",
    type: "bank",
    logoDomain: "indianbank.in",
    aliases: ["indian bank"],
  },
  // ── India — private-sector banks ─────────────────────────────────────────
  {
    id: "hdfc",
    name: "HDFC Bank",
    country: "IN",
    type: "bank",
    logoDomain: "hdfcbank.com",
    aliases: ["hdfc", "hdfcbank", "housing development finance"],
  },
  {
    id: "icici",
    name: "ICICI Bank",
    country: "IN",
    type: "bank",
    logoDomain: "icicibank.com",
    aliases: ["icici", "icicibank", "industrial credit and investment"],
  },
  {
    id: "axis",
    name: "Axis Bank",
    country: "IN",
    type: "bank",
    logoDomain: "axisbank.com",
    aliases: ["axis", "axisbank", "utv bank"],
  },
  {
    id: "kotak",
    name: "Kotak Mahindra Bank",
    country: "IN",
    type: "bank",
    logoDomain: "kotak.com",
    aliases: ["kotak", "kotakbank", "kotak mahindra"],
  },
  {
    id: "idfc-first",
    name: "IDFC FIRST Bank",
    country: "IN",
    type: "bank",
    logoDomain: "idfcfirstbank.com",
    aliases: ["idfc", "idfcfirst", "idfc first", "idfcfirstbank"],
  },
  {
    id: "yes-bank",
    name: "Yes Bank",
    country: "IN",
    type: "bank",
    logoDomain: "yesbank.in",
    aliases: ["yes", "yesbank"],
  },
  {
    id: "indusind",
    name: "IndusInd Bank",
    country: "IN",
    type: "bank",
    logoDomain: "indusind.com",
    aliases: ["indusind", "induslnd"],
  },
  {
    id: "federal-bank",
    name: "Federal Bank",
    country: "IN",
    type: "bank",
    logoDomain: "federalbank.co.in",
    aliases: ["federal", "federalbank"],
  },
  {
    id: "rbl",
    name: "RBL Bank",
    country: "IN",
    type: "bank",
    logoDomain: "rblbank.com",
    aliases: ["rbl", "ratnakar", "rblbank"],
  },
  {
    id: "bandhan",
    name: "Bandhan Bank",
    country: "IN",
    type: "bank",
    logoDomain: "bandhanbank.com",
    aliases: ["bandhan", "bandhanbank"],
  },
  {
    id: "karur-vysya",
    name: "Karur Vysya Bank",
    country: "IN",
    type: "bank",
    logoDomain: "kvb.co.in",
    aliases: ["kvb", "karurvysya"],
  },
  {
    id: "south-indian-bank",
    name: "South Indian Bank",
    country: "IN",
    type: "bank",
    logoDomain: "southindianbank.com",
    aliases: ["sib", "south indian"],
  },
  {
    id: "city-union-bank",
    name: "City Union Bank",
    country: "IN",
    type: "bank",
    logoDomain: "cityunionbank.com",
    aliases: ["cub", "city union"],
  },
  // ── India — small finance banks ───────────────────────────────────────────
  {
    id: "au-small-finance",
    name: "AU Small Finance Bank",
    country: "IN",
    type: "bank",
    logoDomain: "aubank.in",
    aliases: ["au", "au bank", "au small finance"],
  },
  {
    id: "jana-small-finance",
    name: "Jana Small Finance Bank",
    country: "IN",
    type: "bank",
    logoDomain: "janabank.in",
    aliases: ["jana", "jana bank"],
  },
  {
    id: "ujjivan",
    name: "Ujjivan Small Finance Bank",
    country: "IN",
    type: "bank",
    logoDomain: "ujjivansfb.in",
    aliases: ["ujjivan"],
  },
  // ── India — payments banks ─────────────────────────────────────────────────
  {
    id: "airtel-payments",
    name: "Airtel Payments Bank",
    country: "IN",
    type: "bank",
    logoDomain: "airtel.in",
    aliases: ["airtel payments", "airtelbank"],
  },
  {
    id: "jio-payments",
    name: "Jio Payments Bank",
    country: "IN",
    type: "bank",
    logoDomain: "jio.com",
    aliases: ["jio payments", "jiobank"],
  },
  {
    id: "india-post-payments",
    name: "India Post Payments Bank",
    country: "IN",
    type: "bank",
    logoDomain: "ippbonline.com",
    aliases: ["ippb", "india post bank", "post office bank"],
  },
  // ── India — fintechs / neo-banks ──────────────────────────────────────────
  {
    id: "fi-money",
    name: "Fi Money",
    country: "IN",
    type: "neobank",
    logoDomain: "fi.money",
    aliases: ["fi", "fimoney"],
  },
  {
    id: "niyo",
    name: "Niyo",
    country: "IN",
    type: "neobank",
    logoDomain: "goniyo.com",
    aliases: ["niyo"],
  },
  {
    id: "freo",
    name: "Freo (MoneyTap)",
    country: "IN",
    type: "neobank",
    logoDomain: "moneytap.com",
    aliases: ["freo", "moneytap"],
  },
  // ── India — DBS ───────────────────────────────────────────────────────────
  {
    id: "dbs-india",
    name: "DBS Bank India",
    country: "IN",
    type: "bank",
    logoDomain: "dbs.com",
    aliases: ["dbs", "dbs india", "development bank of singapore"],
  },
  {
    id: "standard-chartered-india",
    name: "Standard Chartered India",
    country: "IN",
    type: "bank",
    logoDomain: "sc.com",
    aliases: ["standard chartered", "stanchart", "scb"],
  },
  {
    id: "hsbc-india",
    name: "HSBC India",
    country: "IN",
    type: "bank",
    logoDomain: "hsbc.co.in",
    aliases: ["hsbc india", "hongkong and shanghai"],
  },
  {
    id: "citi-india",
    name: "Citibank India",
    country: "IN",
    type: "bank",
    logoDomain: "online.citibank.co.in",
    aliases: ["citi india", "citibank india"],
  },
  // ── Global — USA ──────────────────────────────────────────────────────────
  {
    id: "jpmorgan-chase",
    name: "JPMorgan Chase",
    country: "US",
    type: "bank",
    logoDomain: "jpmorganchase.com",
    aliases: ["chase", "jpmorgan", "jp morgan"],
  },
  {
    id: "bank-of-america",
    name: "Bank of America",
    country: "US",
    type: "bank",
    logoDomain: "bankofamerica.com",
    aliases: ["bofa", "boa", "bankofamerica"],
  },
  {
    id: "wells-fargo",
    name: "Wells Fargo",
    country: "US",
    type: "bank",
    logoDomain: "wellsfargo.com",
    aliases: ["wells fargo", "wellsfargo"],
  },
  {
    id: "citibank-us",
    name: "Citibank",
    country: "US",
    type: "bank",
    logoDomain: "citi.com",
    aliases: ["citi", "citibank"],
  },
  {
    id: "us-bank",
    name: "U.S. Bank",
    country: "US",
    type: "bank",
    logoDomain: "usbank.com",
    aliases: ["us bank", "usbank", "usbanks"],
  },
  {
    id: "ally",
    name: "Ally Bank",
    country: "US",
    type: "neobank",
    logoDomain: "ally.com",
    aliases: ["ally", "ally bank"],
  },
  // ── Global — UK ───────────────────────────────────────────────────────────
  {
    id: "barclays",
    name: "Barclays",
    country: "GB",
    type: "bank",
    logoDomain: "barclays.co.uk",
    aliases: ["barclays", "barclays bank"],
  },
  {
    id: "lloyds",
    name: "Lloyds Bank",
    country: "GB",
    type: "bank",
    logoDomain: "lloydsbank.com",
    aliases: ["lloyds", "lloyds bank"],
  },
  {
    id: "natwest",
    name: "NatWest",
    country: "GB",
    type: "bank",
    logoDomain: "natwest.com",
    aliases: ["natwest", "national westminster"],
  },
  {
    id: "hsbc-uk",
    name: "HSBC UK",
    country: "GB",
    type: "bank",
    logoDomain: "hsbc.co.uk",
    aliases: ["hsbc uk", "hsbc"],
  },
  {
    id: "monzo",
    name: "Monzo",
    country: "GB",
    type: "neobank",
    logoDomain: "monzo.com",
    aliases: ["monzo"],
  },
  {
    id: "revolut",
    name: "Revolut",
    country: "GB",
    type: "neobank",
    logoDomain: "revolut.com",
    aliases: ["revolut"],
  },
  // ── Global — Switzerland ──────────────────────────────────────────────────
  {
    id: "ubs",
    name: "UBS",
    country: "CH",
    type: "bank",
    logoDomain: "ubs.com",
    aliases: ["ubs", "union bank switzerland"],
  },
  {
    id: "credit-suisse",
    name: "Credit Suisse",
    country: "CH",
    type: "bank",
    logoDomain: "credit-suisse.com",
    aliases: ["credit suisse", "creditsuisse", "cs"],
  },
  {
    id: "postfinance",
    name: "PostFinance",
    country: "CH",
    type: "bank",
    logoDomain: "postfinance.ch",
    aliases: ["postfinance", "post finance"],
  },
  // ── Global — Singapore ────────────────────────────────────────────────────
  {
    id: "dbs-sg",
    name: "DBS Bank",
    country: "SG",
    type: "bank",
    logoDomain: "dbs.com",
    aliases: ["dbs", "development bank of singapore"],
  },
  {
    id: "ocbc",
    name: "OCBC Bank",
    country: "SG",
    type: "bank",
    logoDomain: "ocbc.com",
    aliases: ["ocbc", "oversea-chinese banking"],
  },
  {
    id: "uob",
    name: "UOB",
    country: "SG",
    type: "bank",
    logoDomain: "uob.com.sg",
    aliases: ["uob", "united overseas bank"],
  },
  // ── Global — Australia ────────────────────────────────────────────────────
  {
    id: "commonwealth",
    name: "Commonwealth Bank",
    country: "AU",
    type: "bank",
    logoDomain: "commbank.com.au",
    aliases: ["cba", "commonwealth", "commbank"],
  },
  {
    id: "anz",
    name: "ANZ",
    country: "AU",
    type: "bank",
    logoDomain: "anz.com",
    aliases: ["anz", "australia and new zealand"],
  },
  {
    id: "westpac",
    name: "Westpac",
    country: "AU",
    type: "bank",
    logoDomain: "westpac.com.au",
    aliases: ["westpac"],
  },
  {
    id: "nab-au",
    name: "National Australia Bank",
    country: "AU",
    type: "bank",
    logoDomain: "nab.com.au",
    aliases: ["nab", "national australia"],
  },
];
