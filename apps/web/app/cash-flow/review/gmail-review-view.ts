import type {
  AccountRow,
  CategoryRow,
  GmailCandidateDirection,
  GmailCandidateRow,
} from "@spencare/domain-application";
import { formatAccountDisplayName } from "@spencare/domain-core";

/**
 * Minimal server-to-client view of a Gmail Review candidate.
 *
 * Only fields the Review UI actually renders or submits are serialized to the
 * client. Gmail message/thread/attachment IDs, user ID, provenance metadata
 * and raw extraction evidence are intentionally excluded. In Privacy Mode the
 * protected financial/identity fields (amount, merchant, sender, reference) are
 * stripped here — before the RSC payload reaches the browser — rather than
 * relying on CSS or component-level masking alone.
 */
export interface GmailReviewCandidateView {
  id: string;
  direction: GmailCandidateDirection;
  account_id: string | null;
  normalized_amount_minor: number | null;
  currency: string | null;
  normalized_date: string | null;
  normalized_merchant: string | null;
  sender: string | null;
  reference_id: string | null;
  confidence_score: number;
  account_match_required: boolean;
  /** Sanitized warning codes only (no raw extraction evidence). */
  warnings: string[];
  /** Sanitized per-field uncertainty states used for the evidence rows. */
  uncertainty: Record<string, string>;
  /** Non-sensitive existence flags used to explain masked fields accurately. */
  has_amount: boolean;
  has_merchant: boolean;
  has_sender: boolean;
  has_reference: boolean;
}

export type GmailReviewAccountOption = Pick<AccountRow, "id" | "name" | "type" | "currency">;
export type GmailReviewCategoryOption = Pick<CategoryRow, "id" | "name" | "icon">;

const UNCERTAINTY_KEYS = ["amount", "occurredAt", "instrument", "counterparty", "descriptor"] as const;

// Only known extractor warning codes may reach the client; any legacy or
// malformed free-text warning must not become an accidental leakage channel.
//
// Every code the extractor can emit (packages/domain/core/src/gmailEmail/
// {extract,parse,templates}.ts) MUST be listed here: a code missing from this
// set is silently dropped and the customer loses the only explanation for a
// missing or uncertain amount/date. A drift guard in gmail-review.test.tsx
// reads those sources and fails when a new code is not added.
const KNOWN_WARNING_CODES = new Set([
  "account_snapshot_present",
  "ambiguous_event_unresolved",
  "ambiguous_numeric_date",
  "amount_conflict",
  "body_truncated",
  "cash_withdrawal_purpose_unknown",
  "conflicting_dates",
  "conflicting_transaction_amounts",
  "credit_is_not_income",
  "direction_conflict",
  "direction_conflicting",
  "failed_payment_not_completed",
  "institution_unknown",
  "instrument_type_conflicting",
  "liability_settlement_not_expense",
  "marketing_with_amount",
  "refund_not_income",
  "reversal_not_income",
  "sensitive_content_redacted",
  "snapshot_is_not_transaction",
  "timezone_assumed_ist",
  "transfer_not_income_or_expense",
  "upi_weak_evidence",
]);

function sanitizeWarnings(raw: unknown): string[] {
  const warnings = (raw as { warnings?: unknown } | null)?.warnings;
  if (!Array.isArray(warnings)) return [];
  return warnings.filter((w): w is string => typeof w === "string" && KNOWN_WARNING_CODES.has(w));
}

function sanitizeUncertainty(raw: unknown): Record<string, string> {
  const uncertainty = (raw as { uncertainty?: unknown } | null)?.uncertainty;
  if (!uncertainty || typeof uncertainty !== "object" || Array.isArray(uncertainty)) return {};
  const source = uncertainty as Record<string, unknown>;
  const out: Record<string, string> = {};
  for (const key of UNCERTAINTY_KEYS) {
    const value = source[key];
    if (typeof value === "string" && /^[a-z][a-z0-9_]{0,31}$/i.test(value)) {
      out[key] = value;
    }
  }
  return out;
}

/**
 * Formats a date-only (YYYY-MM-DD) candidate date for display. Anchors the
 * parse at UTC midnight and forces the format's timeZone to UTC so the
 * calendar day shown never shifts with the viewer's local offset — the
 * same pattern used elsewhere in the app for date-only fields (e.g.
 * bill-status-badge.tsx, bills-dashboard.tsx).
 */
export function formatGmailReviewDate(isoDate: string | null): string | null {
  if (!isoDate) return null;
  try {
    return new Date(`${isoDate}T00:00:00Z`).toLocaleDateString("en-IN", {
      day: "numeric",
      month: "short",
      year: "numeric",
      timeZone: "UTC",
    });
  } catch {
    return isoDate;
  }
}

const ISO_4217 = /^[A-Z]{3}$/;

/**
 * `Money.fromMinorUnits` throws on anything but a 3-letter uppercase ISO code,
 * and `BigInt()` throws on a non-integer. Both run while rendering every
 * pending row, so a single malformed row (the table has no CHECK on `currency`
 * and `char(3)` blank-pads) would otherwise take down the whole Review page and
 * block the rest of the queue — and the bad row could not even be dismissed.
 * Surrounding whitespace / case is normalised (the intent is unambiguous);
 * anything else degrades the row to "amount not detected" instead of crashing.
 */
function normalizeCurrency(raw: string | null): { currency: string | null; malformed: boolean } {
  const trimmed = typeof raw === "string" ? raw.trim() : "";
  if (!trimmed) return { currency: null, malformed: false };
  const upper = trimmed.toUpperCase();
  return ISO_4217.test(upper) ? { currency: upper, malformed: false } : { currency: null, malformed: true };
}

export function toGmailReviewCandidateView(
  row: GmailCandidateRow,
  masked: boolean,
): GmailReviewCandidateView {
  const { currency, malformed: currencyMalformed } = normalizeCurrency(row.currency);
  // With an unreadable currency the amount's decimal scale is unknown, so the
  // amount is withheld rather than shown or prefilled at a guessed scale.
  const amountUsable =
    row.normalized_amount_minor != null &&
    !currencyMalformed &&
    Number.isSafeInteger(row.normalized_amount_minor);
  return {
    id: row.id,
    direction: row.direction,
    account_id: row.account_id,
    normalized_amount_minor: masked || !amountUsable ? null : row.normalized_amount_minor,
    currency,
    normalized_date: row.normalized_date,
    normalized_merchant: masked ? null : row.normalized_merchant,
    sender: masked ? null : row.sender,
    // Reference/UTR identifiers can expose bank or payment identity; hide with
    // the other protected Review fields while Privacy Mode is on.
    reference_id: masked ? null : row.reference_id,
    confidence_score: row.confidence_score,
    account_match_required: row.account_match_required,
    warnings: sanitizeWarnings(row.extraction_warnings),
    uncertainty: sanitizeUncertainty(row.extraction_warnings),
    has_amount: amountUsable,
    has_merchant: !!row.normalized_merchant,
    has_sender: !!row.sender,
    has_reference: !!row.reference_id,
  };
}

export function toGmailReviewAccountOption(account: AccountRow): GmailReviewAccountOption {
  return {
    id: account.id,
    name: formatAccountDisplayName(account),
    type: account.type,
    currency: account.currency,
  };
}

export function toGmailReviewCategoryOption(category: CategoryRow): GmailReviewCategoryOption {
  return {
    id: category.id,
    name: category.name,
    icon: category.icon,
  };
}
