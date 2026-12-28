/**
 * Credit card product catalogue and network registry.
 *
 * Owner-approved network list (Dec 2026 scope):
 * Visa, Mastercard, American Express, Discover, Diners Club, JCB,
 * UnionPay, RuPay, Interac, eftpos, Cartes Bancaires, Elo, NETS,
 * plus an extensible regional/other path.
 *
 * Design decisions:
 * - Card PRODUCT is distinct from card NETWORK. A bank-only result is not
 *   an exact card-product selection.
 * - Network must be explicitly selected when unknown or manually entered.
 *   Never silently infer network from name, logo, or BIN prefix.
 * - Manual product entry is always permitted; store as unverified status.
 * - Card UUID is canonical identity; last4 + institution + network together
 *   support notification matching but are never individually unique.
 */

// ── Card network ─────────────────────────────────────────────────────────────

export const CARD_NETWORKS = [
  "visa",
  "mastercard",
  "amex",
  "discover",
  "diners",
  "jcb",
  "unionpay",
  "rupay",
  "interac",
  "eftpos",
  "cartes_bancaires",
  "elo",
  "nets",
  "other",
] as const;

export type CardNetwork = (typeof CARD_NETWORKS)[number];

export interface CardNetworkMeta {
  id: CardNetwork;
  label: string;
  /** Abbreviated label for small UI surfaces. */
  shortLabel: string;
  /** Verified domain for Logo.dev resolution. */
  logoDomain: string | null;
}

export const CARD_NETWORK_META: Record<CardNetwork, CardNetworkMeta> = {
  visa:            { id: "visa",            label: "Visa",              shortLabel: "Visa",   logoDomain: "visa.com" },
  mastercard:      { id: "mastercard",      label: "Mastercard",        shortLabel: "MC",     logoDomain: "mastercard.com" },
  amex:            { id: "amex",            label: "American Express",  shortLabel: "Amex",   logoDomain: "americanexpress.com" },
  discover:        { id: "discover",        label: "Discover",          shortLabel: "Disc",   logoDomain: "discover.com" },
  diners:          { id: "diners",          label: "Diners Club",       shortLabel: "Diners", logoDomain: "dinersclub.com" },
  jcb:             { id: "jcb",             label: "JCB",               shortLabel: "JCB",    logoDomain: "jcb.com" },
  unionpay:        { id: "unionpay",        label: "UnionPay",          shortLabel: "UP",     logoDomain: "unionpayintl.com" },
  rupay:           { id: "rupay",           label: "RuPay",             shortLabel: "RuPay",  logoDomain: "rupay.co.in" },
  interac:         { id: "interac",         label: "Interac",           shortLabel: "Interac",logoDomain: "interac.ca" },
  eftpos:          { id: "eftpos",          label: "eftpos",            shortLabel: "eftpos", logoDomain: "eftposaustralia.com.au" },
  cartes_bancaires:{ id: "cartes_bancaires",label: "Cartes Bancaires",  shortLabel: "CB",     logoDomain: "cartes-bancaires.fr" },
  elo:             { id: "elo",             label: "Elo",               shortLabel: "Elo",    logoDomain: "elo.com.br" },
  nets:            { id: "nets",            label: "NETS",              shortLabel: "NETS",   logoDomain: "nets.com.sg" },
  other:           { id: "other",           label: "Other / Regional",  shortLabel: "Other",  logoDomain: null },
};

// ── Card product ──────────────────────────────────────────────────────────────

export type CardProductStatus = "verified" | "manual";

export interface CardProductEntry {
  /** Stable slug, never stored; for search identity only. */
  id: string;
  /** Exact product name as displayed to the user. */
  productName: string;
  /** Issuing bank/fintech institution name. */
  issuer: string;
  /** Parent bank if the issuer is a co-brand/fintech (null otherwise). */
  bankPartner: string | null;
  /** Verified associated networks. Empty = unknown / must ask user. */
  networks: CardNetwork[];
  /** Country of issue (ISO 3166-1 alpha-2). */
  country: string;
  /** Verified domain for Logo.dev (the issuer's domain). */
  logoDomain: string | null;
  /** Lower-cased alternate search terms. */
  aliases: string[];
  status: CardProductStatus;
}

/** Collapses a string to lowercase alphanumeric for fuzzy comparison. */
function slug(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]/g, "");
}

/**
 * Search the curated card product catalogue.
 *
 * Accepts queries against product name, issuer, bank partner, card network
 * label, and aliases. Returns at most `limit` entries ordered by relevance.
 */
export function searchCardProducts(
  query: string,
  options?: { limit?: number; country?: string },
): CardProductEntry[] {
  const limit = options?.limit ?? 8;
  const countryFilter = options?.country?.toLowerCase() ?? null;
  const q = slug(query);
  if (q.length < 1) return [];

  type Ranked = { entry: CardProductEntry; score: number };
  const ranked: Ranked[] = [];

  for (const entry of CARD_PRODUCT_CATALOGUE) {
    if (countryFilter && entry.country.toLowerCase() !== countryFilter) continue;

    const searchSlugs = [
      slug(entry.productName),
      slug(entry.issuer),
      ...(entry.bankPartner ? [slug(entry.bankPartner)] : []),
      ...entry.aliases.map(slug),
      ...entry.networks.map(n => slug(CARD_NETWORK_META[n].label)),
    ];

    let best = 0;
    for (const s of searchSlugs) {
      let score = 0;
      if (s === q)             score = 100;
      else if (s.startsWith(q)) score = 70;
      else if (s.includes(q) || q.includes(s)) score = 40;
      if (score > best) best = score;
    }
    if (best > 0) ranked.push({ entry, score: best });
  }

  ranked.sort((a, b) => b.score - a.score || a.entry.productName.localeCompare(b.entry.productName));
  return ranked.slice(0, limit).map(r => r.entry);
}

// ---------------------------------------------------------------------------
// Curated seed catalogue
// Initial coverage: major Indian credit cards (examples from owner scope)
// plus global card brands. Relationships verified against publicly available
// issuer information; do not invent BIN-level product metadata.
// ---------------------------------------------------------------------------
export const CARD_PRODUCT_CATALOGUE: CardProductEntry[] = [
  // ── IDFC FIRST ────────────────────────────────────────────────────────────
  {
    id: "idfc-first-millennia",
    productName: "IDFC FIRST Millennia Credit Card",
    issuer: "IDFC FIRST Bank",
    bankPartner: null,
    networks: ["visa"],
    country: "IN",
    logoDomain: "idfcfirstbank.com",
    aliases: ["idfc millennia", "idfcfirstmillennia", "idfc first millennia"],
    status: "verified",
  },
  {
    id: "idfc-first-power-plus",
    productName: "IDFC FIRST Power+ Credit Card",
    issuer: "IDFC FIRST Bank",
    bankPartner: null,
    networks: ["visa"],
    country: "IN",
    logoDomain: "idfcfirstbank.com",
    aliases: ["idfc power plus", "idfc power+", "idfcfirstpowerplus"],
    status: "verified",
  },
  {
    id: "idfc-first-wealth",
    productName: "IDFC FIRST Wealth Credit Card",
    issuer: "IDFC FIRST Bank",
    bankPartner: null,
    networks: ["visa"],
    country: "IN",
    logoDomain: "idfcfirstbank.com",
    aliases: ["idfc wealth", "idfcfirstwealth"],
    status: "verified",
  },
  {
    id: "idfc-first-select",
    productName: "IDFC FIRST Select Credit Card",
    issuer: "IDFC FIRST Bank",
    bankPartner: null,
    networks: ["visa"],
    country: "IN",
    logoDomain: "idfcfirstbank.com",
    aliases: ["idfc select", "idfcfirstselect"],
    status: "verified",
  },
  {
    id: "idfc-first-classic",
    productName: "IDFC FIRST Classic Credit Card",
    issuer: "IDFC FIRST Bank",
    bankPartner: null,
    networks: ["visa", "mastercard", "rupay"],
    country: "IN",
    logoDomain: "idfcfirstbank.com",
    aliases: ["idfc classic"],
    status: "verified",
  },
  // ── HDFC ──────────────────────────────────────────────────────────────────
  {
    id: "hdfc-pixel",
    productName: "HDFC Pixel Credit Card",
    issuer: "HDFC Bank",
    bankPartner: null,
    networks: ["visa"],
    country: "IN",
    logoDomain: "hdfcbank.com",
    aliases: ["hdfc pixel", "hdfcpixel"],
    status: "verified",
  },
  {
    id: "hdfc-pixel-play",
    productName: "HDFC Pixel Play Credit Card",
    issuer: "HDFC Bank",
    bankPartner: null,
    networks: ["visa"],
    country: "IN",
    logoDomain: "hdfcbank.com",
    aliases: ["hdfc pixel play", "pixelplay"],
    status: "verified",
  },
  {
    id: "hdfc-regalia",
    productName: "HDFC Regalia Credit Card",
    issuer: "HDFC Bank",
    bankPartner: null,
    networks: ["visa", "mastercard"],
    country: "IN",
    logoDomain: "hdfcbank.com",
    aliases: ["regalia", "hdfc regalia"],
    status: "verified",
  },
  {
    id: "hdfc-moneyback",
    productName: "HDFC MoneyBack Credit Card",
    issuer: "HDFC Bank",
    bankPartner: null,
    networks: ["mastercard"],
    country: "IN",
    logoDomain: "hdfcbank.com",
    aliases: ["moneyback", "hdfc moneyback"],
    status: "verified",
  },
  {
    id: "hdfc-millennia",
    productName: "HDFC Millennia Credit Card",
    issuer: "HDFC Bank",
    bankPartner: null,
    networks: ["visa", "mastercard"],
    country: "IN",
    logoDomain: "hdfcbank.com",
    aliases: ["hdfc millennia"],
    status: "verified",
  },
  {
    id: "hdfc-diners-club-black",
    productName: "HDFC Diners Club Black Credit Card",
    issuer: "HDFC Bank",
    bankPartner: null,
    networks: ["diners"],
    country: "IN",
    logoDomain: "hdfcbank.com",
    aliases: ["diners black", "hdfc diners black", "hdfc dcb"],
    status: "verified",
  },
  // ── SBI Cards ─────────────────────────────────────────────────────────────
  {
    id: "sbi-cashback",
    productName: "SBI Cashback Credit Card",
    issuer: "SBI Cards",
    bankPartner: "State Bank of India",
    networks: ["visa"],
    country: "IN",
    logoDomain: "sbicard.com",
    aliases: ["sbi cashback", "sbicashback"],
    status: "verified",
  },
  {
    id: "sbi-simplysave",
    productName: "SBI SimplySave Credit Card",
    issuer: "SBI Cards",
    bankPartner: "State Bank of India",
    networks: ["visa", "mastercard"],
    country: "IN",
    logoDomain: "sbicard.com",
    aliases: ["simplysave", "sbi simply save"],
    status: "verified",
  },
  {
    id: "sbi-elite",
    productName: "SBI Elite Credit Card",
    issuer: "SBI Cards",
    bankPartner: "State Bank of India",
    networks: ["mastercard"],
    country: "IN",
    logoDomain: "sbicard.com",
    aliases: ["sbi elite"],
    status: "verified",
  },
  // ── ICICI ─────────────────────────────────────────────────────────────────
  {
    id: "amazon-pay-icici",
    productName: "Amazon Pay ICICI Credit Card",
    issuer: "ICICI Bank",
    bankPartner: null,
    networks: ["visa"],
    country: "IN",
    logoDomain: "icicibank.com",
    aliases: ["amazon pay icici", "amazonpayicici", "amazon icici"],
    status: "verified",
  },
  {
    id: "icici-coral",
    productName: "ICICI Coral Credit Card",
    issuer: "ICICI Bank",
    bankPartner: null,
    networks: ["visa", "mastercard", "amex"],
    country: "IN",
    logoDomain: "icicibank.com",
    aliases: ["icici coral", "coral card"],
    status: "verified",
  },
  {
    id: "icici-sapphiro",
    productName: "ICICI Sapphiro Credit Card",
    issuer: "ICICI Bank",
    bankPartner: null,
    networks: ["visa", "mastercard", "amex"],
    country: "IN",
    logoDomain: "icicibank.com",
    aliases: ["sapphiro"],
    status: "verified",
  },
  {
    id: "icici-mmt",
    productName: "ICICI MakeMyTrip Credit Card",
    issuer: "ICICI Bank",
    bankPartner: null,
    networks: ["mastercard"],
    country: "IN",
    logoDomain: "icicibank.com",
    aliases: ["mmt icici", "makemytrip icici"],
    status: "verified",
  },
  // ── Axis ──────────────────────────────────────────────────────────────────
  {
    id: "axis-flipkart",
    productName: "Axis Flipkart Credit Card",
    issuer: "Axis Bank",
    bankPartner: null,
    networks: ["visa"],
    country: "IN",
    logoDomain: "axisbank.com",
    aliases: ["flipkart axis", "axis flipkart"],
    status: "verified",
  },
  {
    id: "axis-ace",
    productName: "Axis ACE Credit Card",
    issuer: "Axis Bank",
    bankPartner: null,
    networks: ["visa"],
    country: "IN",
    logoDomain: "axisbank.com",
    aliases: ["axis ace"],
    status: "verified",
  },
  {
    id: "axis-magnus",
    productName: "Axis Magnus Credit Card",
    issuer: "Axis Bank",
    bankPartner: null,
    networks: ["mastercard"],
    country: "IN",
    logoDomain: "axisbank.com",
    aliases: ["magnus", "axis magnus"],
    status: "verified",
  },
  // ── American Express (India) ───────────────────────────────────────────────
  {
    id: "amex-platinum",
    productName: "American Express Platinum Card",
    issuer: "American Express",
    bankPartner: null,
    networks: ["amex"],
    country: "IN",
    logoDomain: "americanexpress.com",
    aliases: ["amex platinum", "american express platinum"],
    status: "verified",
  },
  {
    id: "amex-gold",
    productName: "American Express Gold Card",
    issuer: "American Express",
    bankPartner: null,
    networks: ["amex"],
    country: "IN",
    logoDomain: "americanexpress.com",
    aliases: ["amex gold", "american express gold"],
    status: "verified",
  },
  {
    id: "amex-mrcc",
    productName: "American Express Membership Rewards Credit Card",
    issuer: "American Express",
    bankPartner: null,
    networks: ["amex"],
    country: "IN",
    logoDomain: "americanexpress.com",
    aliases: ["amex mrcc", "membership rewards card", "mrcc"],
    status: "verified",
  },
  // ── Fintechs / Neo-issuer cards ───────────────────────────────────────────
  {
    id: "onecard",
    productName: "OneCard Credit Card",
    issuer: "OneCard",
    bankPartner: "Federal Bank",
    networks: ["visa"],
    country: "IN",
    logoDomain: "getonecard.app",
    aliases: ["onecard", "one card", "federal onecard"],
    status: "verified",
  },
  {
    id: "scapia",
    productName: "Scapia Federal Credit Card",
    issuer: "Scapia",
    bankPartner: "Federal Bank",
    networks: ["visa"],
    country: "IN",
    logoDomain: "scapia.in",
    aliases: ["scapia", "scapia federal"],
    status: "verified",
  },
  {
    id: "slice",
    productName: "Slice Credit Card",
    issuer: "Slice",
    bankPartner: "North East Small Finance Bank",
    networks: ["visa", "mastercard"],
    country: "IN",
    logoDomain: "sliceit.app",
    aliases: ["slice", "sliceit"],
    status: "verified",
  },
  {
    id: "fi-federal",
    productName: "Fi Federal Credit Card",
    issuer: "Fi Money",
    bankPartner: "Federal Bank",
    networks: ["visa"],
    country: "IN",
    logoDomain: "fi.money",
    aliases: ["fi credit card", "fi federal"],
    status: "verified",
  },
  // ── DBS India ─────────────────────────────────────────────────────────────
  {
    id: "dbs-digicard",
    productName: "DBS Digicard Credit Card",
    issuer: "DBS Bank India",
    bankPartner: null,
    networks: ["mastercard"],
    country: "IN",
    logoDomain: "dbs.com",
    aliases: ["dbs digicard"],
    status: "verified",
  },
  {
    id: "dbs-altitude",
    productName: "DBS Altitude Credit Card",
    issuer: "DBS Bank India",
    bankPartner: null,
    networks: ["visa"],
    country: "IN",
    logoDomain: "dbs.com",
    aliases: ["dbs altitude"],
    status: "verified",
  },
  // ── Kotak ─────────────────────────────────────────────────────────────────
  {
    id: "kotak-811",
    productName: "Kotak 811 Credit Card",
    issuer: "Kotak Mahindra Bank",
    bankPartner: null,
    networks: ["visa"],
    country: "IN",
    logoDomain: "kotak.com",
    aliases: ["kotak 811"],
    status: "verified",
  },
  {
    id: "kotak-zen",
    productName: "Kotak Zen Signature Credit Card",
    issuer: "Kotak Mahindra Bank",
    bankPartner: null,
    networks: ["mastercard"],
    country: "IN",
    logoDomain: "kotak.com",
    aliases: ["kotak zen", "zen signature"],
    status: "verified",
  },
  // ── RBL Bank ──────────────────────────────────────────────────────────────
  {
    id: "rbl-shoprite",
    productName: "RBL Bank Shoprite Credit Card",
    issuer: "RBL Bank",
    bankPartner: null,
    networks: ["mastercard"],
    country: "IN",
    logoDomain: "rblbank.com",
    aliases: ["rbl shoprite"],
    status: "verified",
  },
];
