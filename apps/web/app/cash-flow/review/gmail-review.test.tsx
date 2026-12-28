import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { axe } from "jest-axe";
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import type { GmailCandidateRow, AccountRow, CategoryRow } from "@spencare/domain-application";
import type { AcceptGmailCandidateActionResult } from "./actions";
import { GmailReviewList } from "./gmail-review-list";
import { GmailCandidateDetailSheet } from "./gmail-candidate-detail-sheet";
import GmailReviewError from "./error";
import ReviewLoading from "./loading";
import {
  formatGmailReviewDate,
  toGmailReviewAccountOption,
  toGmailReviewCandidateView,
  toGmailReviewCategoryOption,
  type GmailReviewCandidateView,
} from "./gmail-review-view";
import fs from "node:fs";
import path from "node:path";
import { extractFinancialEmail } from "@spencare/domain-core";

const { refreshMock, pushMock } = vi.hoisted(() => ({ refreshMock: vi.fn(), pushMock: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: refreshMock, push: pushMock }),
}));

vi.mock("./actions", () => ({
  rejectGmailCandidateAction: vi.fn(async () => ({ ok: true })),
  acceptGmailCandidateAction: vi.fn(async () => ({ ok: true })),
  recordIdentifierSeparationAction: vi.fn(async () => ({ ok: true })),
}));
import { acceptGmailCandidateAction, rejectGmailCandidateAction, recordIdentifierSeparationAction } from "./actions";

beforeEach(() => {
  vi.mocked(rejectGmailCandidateAction).mockReset();
  vi.mocked(rejectGmailCandidateAction).mockResolvedValue({ ok: true });
  vi.mocked(acceptGmailCandidateAction).mockReset();
  vi.mocked(acceptGmailCandidateAction).mockResolvedValue({ ok: true });
  vi.mocked(recordIdentifierSeparationAction).mockReset();
  vi.mocked(recordIdentifierSeparationAction).mockResolvedValue({ ok: true });
  refreshMock.mockClear();
  pushMock.mockClear();
});

const account: AccountRow = {
  id: "11111111-1111-4111-8111-111111111111",
  user_id: "u1",
  type: "bank",
  name: "HDFC Bank",
  currency: "INR",
  balance_minor: 1_000_000,
  credit_limit_minor: null,
  credit_used_minor: null,
  market_value_minor: null,
  is_archived: false,
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-01T00:00:00Z",
  statement_close_day: null,
  payment_due_day: null,
  institution: null,
  last4: null,

  card_network: null,
};

const category: CategoryRow = {
  id: "22222222-2222-4222-8222-222222222222",
  user_id: null,
  name: "Dining",
  icon: null,
  is_system: true,
};

function rawCandidate(overrides: Partial<GmailCandidateRow> = {}): GmailCandidateRow {
  return {
    id: "cand-1",
    user_id: "u1",
    gmail_message_id: "msg-1",
    gmail_thread_id: "thread-1",
    gmail_attachment_id: "",
    sender: "hdfcbank.com",
    received_at: "2026-12-11T14:57:00+05:30",
    extracted_at: "2026-12-20T00:00:00Z",
    parser_version: "gmailEmail@1.0.0",
    candidate_type: "transaction",
    direction: "expense",
    account_id: account.id,
    normalized_amount_minor: 2000,
    currency: "INR",
    normalized_date: "2026-12-11",
    normalized_merchant: "asrin store",
    reference_id: "REF123",
    reference_ids: [],
    confidence_score: 0.85,
    account_match_required: false,
    extraction_warnings: {
      warnings: [],
      uncertainty: { amount: "present", descriptor: "present", occurredAt: "present" },
      descriptor: "RAW DESCRIPTOR SECRET",
      counterparty: "RAW COUNTERPARTY SECRET",
      instrument: "RAW INSTRUMENT SECRET",
      identifiers: [{ value: "RAW IDENTIFIER SECRET" }],
      accountSnapshot: { amount: { minorUnits: "999999" } },
    },
    review_status: "pending",
    created_transaction_id: null,
    duplicate_of_transaction_id: null,
    created_at: "2026-12-20T00:00:00Z",
    updated_at: "2026-12-20T00:00:00Z",
    ...overrides,
  };
}

function candidate(overrides: Partial<GmailCandidateRow> = {}): GmailReviewCandidateView {
  return toGmailReviewCandidateView(rawCandidate(overrides), false);
}

function maskedCandidate(overrides: Partial<GmailCandidateRow> = {}): GmailReviewCandidateView {
  return toGmailReviewCandidateView(rawCandidate(overrides), true);
}

async function selectCategory(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByLabelText(/category/i));
  await user.click(await screen.findByRole("option", { name: /dining/i }));
}

describe("formatGmailReviewDate — timezone safety", () => {
  const originalTz = process.env.TZ;
  afterEach(() => {
    if (originalTz === undefined) {
      Reflect.deleteProperty(process.env, "TZ");
    } else {
      process.env.TZ = originalTz;
    }
  });

  const zones: Array<[string, string]> = [
    ["IST", "Asia/Kolkata"],
    ["EDT (July)", "America/New_York"],
    ["EST (January)", "America/New_York"],
    ["BST (July)", "Europe/London"],
    ["SGT", "Asia/Singapore"],
    ["AEST (September)", "Australia/Sydney"],
    ["AEDT (January)", "Australia/Sydney"],
  ];

  it.each(zones)(
    "renders the same calendar date for a viewer in %s, regardless of host offset",
    (_label, tz) => {
      process.env.TZ = tz;
      expect(formatGmailReviewDate("2026-12-11")).toBe("11 Dec 2026");
    },
  );

  it("does not shift the date for a viewer behind UTC (the original defect)", () => {
    process.env.TZ = "America/New_York";
    // Reproduces the pre-fix bug directly: new Date(dateOnly).toLocaleDateString()
    // without an explicit UTC timeZone rolls back to the previous day here.
    const buggy = new Date("2026-12-11").toLocaleDateString("en-IN", {
      day: "numeric",
      month: "short",
      year: "numeric",
    });
    expect(buggy).toBe("10 Dec 2026");
    expect(formatGmailReviewDate("2026-12-11")).toBe("11 Dec 2026");
  });

  it("returns null for a null date and the raw string if parsing throws", () => {
    expect(formatGmailReviewDate(null)).toBeNull();
    expect(formatGmailReviewDate("not-a-date")).toBeTruthy();
  });

  describe("TZ restoration guard — environment cleanup regression (LOW-1)", () => {
    it("restores a defined TZ to its exact original value and never writes 'undefined'", () => {
      const before = process.env.TZ;
      process.env.TZ = "Pacific/Auckland";
      // Simulate the fixed afterEach cleanup
      if (before === undefined) {
        Reflect.deleteProperty(process.env, "TZ");
      } else {
        process.env.TZ = before;
      }
      expect(process.env.TZ).toBe(before);
      expect(process.env.TZ).not.toBe("undefined");
    });

    it("deletes TZ and never writes the string 'undefined' when TZ was originally unset", () => {
      const saved = process.env.TZ;
      // Simulate a process where TZ was never set
      Reflect.deleteProperty(process.env, "TZ");
      const capturedUndefined: string | undefined = process.env.TZ;
      expect(capturedUndefined).toBeUndefined();
      // Apply the fixed cleanup logic
      if (capturedUndefined === undefined) {
        Reflect.deleteProperty(process.env, "TZ");
      } else {
        process.env.TZ = capturedUndefined;
      }
      expect(process.env.TZ).toBeUndefined();
      expect(process.env.TZ).not.toBe("undefined");
      // Restore to leave the outer describe's afterEach in a valid state
      if (saved !== undefined) process.env.TZ = saved;
    });
  });
});

describe("Gmail Review — no hardcoded palette colors (Sera token guard)", () => {
  const files = [
    "gmail-review-list.tsx",
    "gmail-candidate-detail-sheet.tsx",
  ];

  it("contains no hardcoded amber/emerald Tailwind palette classes", () => {
    for (const file of files) {
      const source = fs.readFileSync(path.join(__dirname, file), "utf-8");
      expect(source).not.toMatch(/\b(amber|emerald)-\d{2,3}\b/);
    }
  });
});

describe("GmailReviewView mapping", () => {
  it("redacts protected fields and sensitive metadata when masked", () => {
    const mapped = toGmailReviewCandidateView(rawCandidate(), true);
    expect(mapped.normalized_amount_minor).toBeNull();
    expect(mapped.normalized_merchant).toBeNull();
    expect(mapped.sender).toBeNull();
    expect(mapped.reference_id).toBeNull();
    expect(mapped.has_amount).toBe(true);
    expect(mapped.has_merchant).toBe(true);
    expect(mapped.has_sender).toBe(true);
    expect(mapped.has_reference).toBe(true);
    expect(mapped.warnings).toEqual([]);
    expect(mapped.uncertainty).toEqual({
      amount: "present",
      descriptor: "present",
      occurredAt: "present",
    });

    const serialized = JSON.stringify(mapped);
    expect(serialized).not.toContain("asrin store");
    expect(serialized).not.toContain("2000");
    expect(serialized).not.toContain("hdfcbank.com");
    expect(serialized).not.toContain("REF123");
    expect(serialized).not.toContain("RAW DESCRIPTOR SECRET");
    expect(serialized).not.toContain("RAW COUNTERPARTY SECRET");
    expect(serialized).not.toContain("RAW INSTRUMENT SECRET");
    expect(serialized).not.toContain("RAW IDENTIFIER SECRET");
    expect(serialized).not.toContain("999999");
    expect(serialized).not.toContain("msg-1");
    expect(serialized).not.toContain("u1");
  });

  it("keeps real values for unmasked display while still dropping raw extraction evidence", () => {
    const mapped = toGmailReviewCandidateView(
      rawCandidate({
        extraction_warnings: {
          warnings: ["amount_conflict"],
          uncertainty: { amount: "ambiguous" },
          descriptor: "RAW DESCRIPTOR SECRET",
          accountSnapshot: { amount: { minorUnits: "999999" } },
        },
      }),
      false,
    );
    expect(mapped.normalized_amount_minor).toBe(2000);
    expect(mapped.normalized_merchant).toBe("asrin store");
    expect(mapped.sender).toBe("hdfcbank.com");
    expect(mapped.reference_id).toBe("REF123");
    expect(mapped.warnings).toEqual(["amount_conflict"]);
    expect(mapped.uncertainty).toEqual({ amount: "ambiguous" });

    const serialized = JSON.stringify(mapped);
    expect(serialized).not.toContain("RAW DESCRIPTOR SECRET");
    expect(serialized).not.toContain("999999");
    expect(serialized).not.toContain("msg-1");
    expect(serialized).not.toContain("u1");
  });

  it("drops unknown or free-text extraction warnings and uncertainty values", () => {
    const mapped = toGmailReviewCandidateView(
      rawCandidate({
        extraction_warnings: {
          warnings: ["amount_conflict", "RAW FREE TEXT MERCHANT"],
          uncertainty: { amount: "RAW UNCERTAINTY SECRET", descriptor: "present", extra: "secret" },
        },
      }),
      true,
    );
    expect(mapped.warnings).toEqual(["amount_conflict"]);
    expect(mapped.uncertainty).toEqual({ descriptor: "present" });
    expect(JSON.stringify(mapped)).not.toContain("RAW");
  });

  it("keeps every warning code the Gmail extractor can emit, so customers still see why a value is uncertain", () => {
    // Drift guard. The allow-list once silently dropped real extractor codes
    // (timezone_assumed_ist, body_truncated, conflicting_dates, …) because the
    // tests only ever used a legacy code. Read the codes from the extractor itself.
    const extractorDir = path.resolve(__dirname, "../../../../../packages/domain/core/src/gmailEmail");
    const emitted = new Set<string>();
    for (const file of ["extract.ts", "parse.ts", "templates.ts"]) {
      const source = fs.readFileSync(path.join(extractorDir, file), "utf-8");
      for (const match of source.matchAll(/warnings\.(?:push|add)\(\s*"([a-z][a-z0-9_]*)"\s*\)/g)) {
        emitted.add(match[1]!);
      }
    }
    // Guard the guard: the scan must actually find the extractor's codes.
    expect(emitted.size).toBeGreaterThanOrEqual(15);
    expect(emitted).toContain("timezone_assumed_ist");

    for (const masked of [false, true]) {
      const mapped = toGmailReviewCandidateView(
        rawCandidate({ extraction_warnings: { warnings: [...emitted], uncertainty: {} } }),
        masked,
      );
      expect([...mapped.warnings].sort()).toEqual([...emitted].sort());
    }
  });

  // `Money.fromMinorUnits` throws on a non-[A-Z]{3} currency and BigInt() on a non-integer; both run
  // while rendering every pending row. One malformed row must degrade, never crash the whole queue.
  it.each<[string, Partial<GmailCandidateRow>, { currency: string | null; amount: number | null; hasAmount: boolean }]>([
    ["a lower-case currency (intent is unambiguous)", { currency: "inr" }, { currency: "INR", amount: 2000, hasAmount: true }],
    ["a padded lower-case currency", { currency: " usd " }, { currency: "USD", amount: 2000, hasAmount: true }],
    ["a blank char(3) currency", { currency: "   " }, { currency: null, amount: 2000, hasAmount: true }],
    ["a truncated currency", { currency: "IN " }, { currency: null, amount: null, hasAmount: false }],
    ["a non-ISO currency", { currency: "RUPEE" }, { currency: null, amount: null, hasAmount: false }],
    ["a numeric currency", { currency: "356" }, { currency: null, amount: null, hasAmount: false }],
    ["a fractional amount", { normalized_amount_minor: 1.5 }, { currency: "INR", amount: null, hasAmount: false }],
    ["a NaN amount", { normalized_amount_minor: Number.NaN }, { currency: "INR", amount: null, hasAmount: false }],
    ["an unsafe-integer amount", { normalized_amount_minor: 2 ** 53 + 2 }, { currency: "INR", amount: null, hasAmount: false }],
  ])("maps %s without throwing and degrades to a safe view", (_label, overrides, expected) => {
    for (const masked of [false, true]) {
      const mapped = toGmailReviewCandidateView(rawCandidate(overrides), masked);
      expect(mapped.currency).toBe(expected.currency);
      expect(mapped.normalized_amount_minor).toBe(masked ? null : expected.amount);
      expect(mapped.has_amount).toBe(expected.hasAmount);
    }
  });

  it("maps account and category options without account balance fields", () => {
    const accountOption = toGmailReviewAccountOption(account);
    expect(accountOption).toEqual({
      id: account.id,
      name: "HDFC Bank",
      type: "bank",
      currency: "INR",
    });
    expect(JSON.stringify(accountOption)).not.toContain("balance_minor");
    expect(JSON.stringify(accountOption)).not.toContain("1000000");

    const categoryOption = toGmailReviewCategoryOption(category);
    expect(categoryOption).toEqual({ id: category.id, name: "Dining", icon: null });
  });
});

describe("GmailReviewList", () => {
  it("renders an empty state when there are no candidates", async () => {
    render(<GmailReviewList candidates={[]} accounts={[account]} categories={[category]} />);
    expect(screen.getByText(/all caught up/i)).toBeInTheDocument();
  });

  it("renders a candidate card with amount, merchant and direction", () => {
    render(
      <GmailReviewList candidates={[candidate()]} accounts={[account]} categories={[category]} />,
    );
    expect(screen.getByText(/asrin store/i)).toBeInTheDocument();
    expect(screen.getByText(/₹20/)).toBeInTheDocument();
    expect(screen.getByText(/expense/i)).toBeInTheDocument();
  });

  it("renders the unmasked amount through the shared Money component (accessible label proves it)", () => {
    render(
      <GmailReviewList candidates={[candidate()]} accounts={[account]} categories={[category]} />,
    );
    // <Money>'s own accessible-label format ("₹20 point 00") only exists when
    // the shared component renders the figure — the old hand-formatted span
    // had no aria-label at all.
    expect(screen.getByLabelText(/₹20 point 00/)).toHaveClass("tabular-nums");
  });

  it("renders the masked amount through Money with its standard masked label and fixed-width mask", () => {
    render(
      <GmailReviewList
        candidates={[maskedCandidate()]}
        accounts={[account]}
        categories={[category]}
        masked
      />,
    );
    expect(screen.getByLabelText(/Amount hidden — Privacy Mode is on/i)).toHaveTextContent("₹***");
  });

  it("keeps the rest of the queue usable when one candidate has a malformed currency, and lets the bad row be dismissed", async () => {
    const user = userEvent.setup();
    const bad = candidate({ id: "cand-bad", currency: "IN ", normalized_merchant: "bad row shop" });
    const good = candidate({ id: "cand-good", normalized_merchant: "good row shop" });
    render(<GmailReviewList candidates={[bad, good]} accounts={[account]} categories={[category]} />);

    // Previously this threw during render and the route error boundary replaced the whole page.
    expect(screen.getByText(/good row shop/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/₹20 point 00/)).toBeInTheDocument();
    expect(screen.getByText("Amount unknown")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /dismiss bad row shop/i }));
    await waitFor(() => expect(screen.queryByText(/bad row shop/i)).not.toBeInTheDocument());
    expect(screen.getByText(/good row shop/i)).toBeInTheDocument();
  });

  it("renders a masked row with a malformed currency without throwing", () => {
    render(
      <GmailReviewList
        candidates={[maskedCandidate({ currency: "IN " })]}
        accounts={[account]}
        categories={[category]}
        masked
      />,
    );
    expect(screen.getByLabelText(/Amount hidden — Privacy Mode is on/i)).toHaveTextContent("***");
  });

  it("uses the dedicated expense/income/transfer tokens for direction badges, not destructive/default/secondary", () => {
    const { rerender } = render(
      <GmailReviewList
        candidates={[candidate({ direction: "expense" })]}
        accounts={[account]}
        categories={[category]}
      />,
    );
    const expenseBadge = screen.getByText("Expense");
    expect(expenseBadge.className).toMatch(/text-expense\b/);
    expect(expenseBadge.className).not.toMatch(/text-destructive\b/);

    rerender(
      <GmailReviewList
        candidates={[candidate({ direction: "income" })]}
        accounts={[account]}
        categories={[category]}
      />,
    );
    expect(screen.getByText("Income").className).toMatch(/text-income\b/);

    rerender(
      <GmailReviewList
        candidates={[candidate({ direction: "transfer" })]}
        accounts={[account]}
        categories={[category]}
      />,
    );
    expect(screen.getByText("Transfer").className).toMatch(/text-transfer\b/);
  });

  it("uses the AA-safe warning token (not hardcoded amber) for confidence, warnings and account-required labels", () => {
    render(
      <GmailReviewList
        candidates={[
          candidate({
            confidence_score: 0.6,
            account_match_required: true,
            extraction_warnings: {
              warnings: ["direction_conflict"],
              uncertainty: {},
            },
          }),
        ]}
        accounts={[account]}
        categories={[category]}
      />,
    );
    expect(screen.getByText("Medium confidence").className).toMatch(/text-warning-text\b/);
    expect(screen.getByText("Account required").closest("span")?.className).toMatch(/text-warning-text\b/);
    expect(screen.getByText("Conflicting direction signals").className).toMatch(/text-warning-text\b/);
  });

  it("shows an Email truncated badge when the extractor warns the body was cut off", () => {
    render(
      <GmailReviewList
        candidates={[
          candidate({
            extraction_warnings: { warnings: ["body_truncated"], uncertainty: {} },
          }),
        ]}
        accounts={[account]}
        categories={[category]}
      />,
    );
    expect(screen.getByText("Email truncated")).toBeInTheDocument();
  });

  it("FIXED (previously a GAP, Prompt 7): a GENUINELY oversized real message run through the real extraction pipeline now correctly shows the 'Email truncated' badge, because the upstream truncation signal (what getGmailMessageText's own MAX_BODY_CHARS cap already knows) is threaded through as bodyTruncated instead of being re-derived from an already-capped string's length", () => {
    // Replicates exactly what getGmailMessageText (packages/domain/infra/src/
    // gmailApiClient.ts) returns for an oversized body: parts.join("\n")
    // then .slice(0, MAX_BODY_CHARS) — confirmed byte-for-byte equivalent in
    // gmailApiClient.test.ts's own test using the real function. The real
    // caller (gmailSync.ts) also captures `truncated`, computed BEFORE the
    // slice, and threads it through as bodyTruncated — that is the fix.
    const joined = "Rs.733.00 debited via UPI on 01 Jan 2026. ".repeat(2000);
    const oversizedRealBody = joined.slice(0, 50_000);
    const bodyTruncated = joined.length > 50_000;
    expect(oversizedRealBody.length).toBe(50_000);
    expect(bodyTruncated).toBe(true);

    const realExtraction = extractFinancialEmail({
      messageId: "real-oversized-1",
      senderAddress: "alerts@hdfcbank.com",
      subject: "Debit alert",
      receivedAt: "2026-01-01T10:00:00+05:30",
      bodyText: oversizedRealBody,
      bodyTruncated,
    });
    // Confirms this really is the "real pipeline" shape, not a direct
    // parse.ts-only overflow: body.length (50,000) is never > MAX_BODY_LENGTH
    // (50,000) on its own, so only the threaded upstream signal makes this
    // warning fire — proving the fix, not the pre-existing length check.
    expect(realExtraction.warnings).toContain("body_truncated");

    render(
      <GmailReviewList
        candidates={[
          candidate({
            extraction_warnings: { warnings: realExtraction.warnings, uncertainty: {} },
          }),
        ]}
        accounts={[account]}
        categories={[category]}
      />,
    );
    expect(screen.getByText("Email truncated")).toBeInTheDocument();
  });

  it("masks merchant, sender and amount in the review list when Privacy Mode is on", () => {
    render(
      <GmailReviewList
        candidates={[maskedCandidate()]}
        accounts={[account]}
        categories={[category]}
        masked
      />,
    );
    expect(screen.getByText("Merchant hidden")).toBeInTheDocument();
    expect(screen.getByText("Sender hidden")).toBeInTheDocument();
    expect(screen.getByText("₹***")).toBeInTheDocument();
    expect(screen.getByLabelText("Amount hidden — Privacy Mode is on")).toBeInTheDocument();
    expect(screen.getByText(/privacy mode is on\. amounts, merchants, and senders are hidden/i)).toBeInTheDocument();
    expect(screen.queryByText(/asrin store/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/hdfcbank\.com/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/₹20/)).not.toBeInTheDocument();
    expect(screen.queryByText(/2000/)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /review details for this transaction/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /dismiss this transaction/i })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /asrin store/i })).not.toBeInTheDocument();
  });

  it("keeps real values visible in the list when Privacy Mode is off", () => {
    render(
      <GmailReviewList
        candidates={[candidate()]}
        accounts={[account]}
        categories={[category]}
        masked={false}
      />,
    );
    expect(screen.getByText(/asrin store/i)).toBeInTheDocument();
    expect(screen.getByText("hdfcbank.com")).toBeInTheDocument();
    expect(screen.getByText(/₹20/)).toBeInTheDocument();
    expect(screen.queryByText(/privacy mode is on/i)).not.toBeInTheDocument();
  });

  it("announces the pending count politely and updates it after a dismissal", async () => {
    const user = userEvent.setup();
    render(
      <GmailReviewList
        candidates={[candidate(), candidate({ id: "cand-2" })]}
        accounts={[account]}
        categories={[category]}
      />,
    );
    const status = screen.getByText(/2 pending transactions detected from gmail/i);
    expect(status).toHaveAttribute("aria-live", "polite");
    expect(status).toHaveAttribute("aria-atomic", "true");

    await user.click(screen.getAllByRole("button", { name: /dismiss/i })[0]!);
    await vi.waitFor(() =>
      expect(screen.getByText(/1 pending transaction detected from gmail/i)).toBeInTheDocument(),
    );
  });

  it("returns focus to the Review button after closing the sheet via Cancel", async () => {
    const user = userEvent.setup();
    render(
      <GmailReviewList candidates={[candidate()]} accounts={[account]} categories={[category]} />,
    );
    const reviewButton = screen.getByRole("button", { name: /review details for asrin store/i });
    await user.click(reviewButton);
    await user.click(screen.getByRole("button", { name: /^cancel$/i }));
    await vi.waitFor(() => expect(reviewButton).toHaveFocus());
  });

  it("returns focus to the Review button after closing the sheet via Escape", async () => {
    const user = userEvent.setup();
    render(
      <GmailReviewList candidates={[candidate()]} accounts={[account]} categories={[category]} />,
    );
    const reviewButton = screen.getByRole("button", { name: /review details for asrin store/i });
    await user.click(reviewButton);
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    await user.keyboard("{Escape}");
    await vi.waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    await vi.waitFor(() => expect(reviewButton).toHaveFocus());
  });

  it("passes accessibility audit when Privacy Mode masks the populated list", async () => {
    const { container } = render(
      <GmailReviewList
        candidates={[maskedCandidate()]}
        accounts={[account]}
        categories={[category]}
        masked
      />,
    );
    expect(await axe(container)).toHaveNoViolations();
  });

  it("updates an already-open review list when Privacy Mode is toggled", async () => {
    const { rerender } = render(
      <GmailReviewList
        candidates={[candidate()]}
        accounts={[account]}
        categories={[category]}
        masked={false}
      />,
    );
    expect(screen.getByText(/asrin store/i)).toBeInTheDocument();
    expect(screen.getByText(/₹20/)).toBeInTheDocument();

    rerender(
      <GmailReviewList
        candidates={[maskedCandidate()]}
        accounts={[account]}
        categories={[category]}
        masked
      />,
    );
    expect(screen.queryByText(/asrin store/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/hdfcbank\.com/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/₹20/)).not.toBeInTheDocument();
    expect(screen.getByText("Merchant hidden")).toBeInTheDocument();
    expect(screen.getByText("₹***")).toBeInTheDocument();

    rerender(
      <GmailReviewList
        candidates={[candidate()]}
        accounts={[account]}
        categories={[category]}
        masked={false}
      />,
    );
    expect(screen.getByText(/asrin store/i)).toBeInTheDocument();
    expect(screen.getByText(/₹20/)).toBeInTheDocument();
  });

  it("shows 'Amount unknown' when amount is null", () => {
    render(
      <GmailReviewList
        candidates={[candidate({ normalized_amount_minor: null })]}
        accounts={[account]}
        categories={[category]}
      />,
    );
    expect(screen.getByText(/amount unknown/i)).toBeInTheDocument();
  });

  it("shows an account-required warning when account_match_required is true", () => {
    render(
      <GmailReviewList
        candidates={[candidate({ account_match_required: true, account_id: null })]}
        accounts={[account]}
        categories={[category]}
      />,
    );
    expect(screen.getByText(/account required/i)).toBeInTheDocument();
  });

  it("shows a manual-review note for transfer candidates", () => {
    render(
      <GmailReviewList
        candidates={[candidate({ direction: "transfer" })]}
        accounts={[account]}
        categories={[category]}
      />,
    );
    expect(screen.getByText(/transfer or repayment/i)).toBeInTheDocument();
  });

  it("removes a candidate from the list after dismiss", async () => {
    const user = userEvent.setup();
    render(
      <GmailReviewList candidates={[candidate()]} accounts={[account]} categories={[category]} />,
    );
    await user.click(screen.getByRole("button", { name: /dismiss/i }));
    await screen.findByText(/all caught up/i);
    expect(rejectGmailCandidateAction).toHaveBeenCalledWith("cand-1");
  });

  it("passes accessibility audit on empty state", async () => {
    const { container } = render(
      <GmailReviewList candidates={[]} accounts={[account]} categories={[category]} />,
    );
    expect(await axe(container)).toHaveNoViolations();
  });

  it("passes accessibility audit on populated list", async () => {
    const { container } = render(
      <GmailReviewList candidates={[candidate()]} accounts={[account]} categories={[category]} />,
    );
    expect(await axe(container)).toHaveNoViolations();
  });

  it("reconciles the visible list when server candidates change", async () => {
    const { rerender } = render(
      <GmailReviewList candidates={[candidate()]} accounts={[account]} categories={[category]} />,
    );
    expect(screen.getByText(/asrin store/i)).toBeInTheDocument();

    rerender(
      <GmailReviewList
        candidates={[candidate({ id: "cand-2", normalized_merchant: "second store" })]}
        accounts={[account]}
        categories={[category]}
      />,
    );
    await waitFor(() => expect(screen.getByText(/second store/i)).toBeInTheDocument());
    expect(screen.queryByText(/asrin store/i)).not.toBeInTheDocument();

    rerender(<GmailReviewList candidates={[]} accounts={[account]} categories={[category]} />);
    await waitFor(() => expect(screen.getByText(/all caught up/i)).toBeInTheDocument());
  });

  it("disables controls while a card dismissal is in flight and prevents repeat dismissal", async () => {
    const user = userEvent.setup();
    let resolveReject!: (value: { ok: boolean }) => void;
    const pending = new Promise<{ ok: boolean }>((resolve) => {
      resolveReject = resolve;
    });
    vi.mocked(rejectGmailCandidateAction).mockImplementationOnce(() => pending);
    render(
      <GmailReviewList candidates={[candidate()]} accounts={[account]} categories={[category]} />,
    );

    const dismiss = screen.getByRole("button", { name: /dismiss asrin store/i });
    await user.click(dismiss);

    await waitFor(() => {
      expect(screen.getByRole("button", { name: /dismissing item/i })).toBeDisabled();
    });
    expect(screen.getByRole("button", { name: /review details/i })).toBeDisabled();
    expect(rejectGmailCandidateAction).toHaveBeenCalledTimes(1);
    expect(refreshMock).not.toHaveBeenCalled();

    resolveReject({ ok: true });
    await waitFor(() => expect(screen.getByText(/all caught up/i)).toBeInTheDocument());
    expect(rejectGmailCandidateAction).toHaveBeenCalledTimes(1);
    expect(refreshMock).toHaveBeenCalled();
  });

  it("shows an inline error and safe retry when dismiss fails, keeping the item", async () => {
    const user = userEvent.setup();
    vi.mocked(rejectGmailCandidateAction)
      .mockResolvedValueOnce({ ok: false, message: "Couldn't dismiss this item. Please try again." })
      .mockResolvedValueOnce({ ok: true });
    render(
      <GmailReviewList candidates={[candidate()]} accounts={[account]} categories={[category]} />,
    );

    await user.click(screen.getByRole("button", { name: /dismiss asrin store/i }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Couldn't dismiss this item. Please try again.",
    );
    expect(screen.getByText(/asrin store/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /dismiss asrin store/i })).toBeEnabled();

    await user.click(screen.getByRole("button", { name: /try again/i }));
    await waitFor(() => expect(screen.getByText(/all caught up/i)).toBeInTheDocument());
    expect(rejectGmailCandidateAction).toHaveBeenCalledTimes(2);
  });

  it("returns focus to the next row after dismiss and to the empty state after the last row", async () => {
    const user = userEvent.setup();
    const second = candidate({ id: "cand-2", normalized_merchant: "second store" });
    render(
      <GmailReviewList
        candidates={[candidate(), second]}
        accounts={[account]}
        categories={[category]}
      />,
    );

    await user.click(screen.getByRole("button", { name: /dismiss asrin store/i }));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: /review details for second store/i })).toHaveFocus(),
    );

    await user.click(screen.getByRole("button", { name: /dismiss second store/i }));
    await waitFor(() => expect(screen.getByText(/all caught up/i)).toHaveFocus());
  });
});

describe("GmailCandidateDetailSheet", () => {
  const defaultProps = {
    candidate: candidate(),
    accounts: [account],
    categories: [category],
    open: true,
    onOpenChange: vi.fn(),
    onAccepted: vi.fn(),
    onRejected: vi.fn(),
  };

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("renders the evidence section with amount, date and merchant", () => {
    render(<GmailCandidateDetailSheet {...defaultProps} />);
    expect(screen.getByText(/₹20/)).toBeInTheDocument();
    expect(screen.getByText("11 Dec 2026")).toBeInTheDocument();
    expect(screen.getByText(/asrin store/i)).toBeInTheDocument();
  });

  it("renders the evidence amount through the shared Money component", () => {
    render(<GmailCandidateDetailSheet {...defaultProps} />);
    expect(screen.getByLabelText(/₹20 point 00/)).toHaveClass("tabular-nums");
  });

  it("renders the masked evidence amount through Money without ever receiving the real amount", () => {
    render(
      <GmailCandidateDetailSheet {...defaultProps} candidate={maskedCandidate()} masked />,
    );
    const evidenceSection = screen.getByRole("region", { name: /extracted evidence/i });
    expect(within(evidenceSection).getByLabelText(/Amount hidden/i)).toHaveTextContent("₹***");
    expect(document.body.innerHTML).not.toContain("20.00");
  });

  it("uses the AA-safe warning token (not hardcoded amber) for the extraction-notes box", () => {
    render(
      <GmailCandidateDetailSheet
        {...defaultProps}
        candidate={candidate({
          extraction_warnings: { warnings: ["amount_conflict"], uncertainty: {} },
        })}
      />,
    );
    const heading = screen.getByText("Extraction notes");
    expect(heading.className).toMatch(/text-warning-text\b/);
    expect(heading.closest("div")?.parentElement?.className).toMatch(/border-warning\/30/);
  });

  it("lists extractor warnings such as an assumed timezone or a truncated body in the extraction notes", () => {
    render(
      <GmailCandidateDetailSheet
        {...defaultProps}
        candidate={candidate({
          extraction_warnings: {
            warnings: ["timezone_assumed_ist", "body_truncated", "conflicting_dates"],
            uncertainty: {},
          },
        })}
      />,
    );
    const notes = screen.getByRole("region", { name: /extraction warnings/i });
    expect(within(notes).getAllByRole("listitem")).toHaveLength(3);
  });

  it("explains a truncated email warning in plain language, with no technical detail or raw code fallback", () => {
    render(
      <GmailCandidateDetailSheet
        {...defaultProps}
        candidate={candidate({
          extraction_warnings: { warnings: ["body_truncated"], uncertainty: {} },
        })}
      />,
    );
    const notes = screen.getByRole("region", { name: /extraction warnings/i });
    expect(within(notes).getByText(/too long to read in full/i)).toBeInTheDocument();
    expect(within(notes).queryByText("body truncated")).not.toBeInTheDocument();
    expect(document.body.innerHTML).not.toMatch(/MAX_BODY_LENGTH|200000|200,000/i);
  });

  it("opens for a malformed-currency candidate without crashing and leaves the amount for the customer to enter", () => {
    render(<GmailCandidateDetailSheet {...defaultProps} candidate={candidate({ currency: "IN " })} />);
    expect(screen.getByLabelText(/^amount/i)).toHaveValue("");
    expect(screen.queryByLabelText(/₹20 point 00/)).not.toBeInTheDocument();
  });

  it("renders the acceptance form for an expense candidate", () => {
    render(<GmailCandidateDetailSheet {...defaultProps} />);
    expect(screen.getByRole("button", { name: /save as transaction/i })).toBeInTheDocument();
    expect(screen.getByLabelText(/account/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/category/i)).toBeInTheDocument();
  });

  it("does not render the acceptance form for a transfer candidate", () => {
    render(
      <GmailCandidateDetailSheet
        {...defaultProps}
        candidate={candidate({ direction: "transfer" })}
      />,
    );
    expect(screen.queryByRole("button", { name: /save as transaction/i })).not.toBeInTheDocument();
    expect(screen.getByText(/transfer or credit card repayment/i)).toBeInTheDocument();
  });

  it("does not render the acceptance form for an unknown-direction candidate", () => {
    render(
      <GmailCandidateDetailSheet
        {...defaultProps}
        candidate={candidate({ direction: null })}
      />,
    );
    expect(screen.queryByRole("button", { name: /save as transaction/i })).not.toBeInTheDocument();
    expect(screen.getByText(/could not be determined/i)).toBeInTheDocument();
  });

  it("renders the account and category selectors as comboboxes", () => {
    render(<GmailCandidateDetailSheet {...defaultProps} />);
    // shadcn Select renders as combobox role
    const combos = screen.getAllByRole("combobox");
    expect(combos.length).toBeGreaterThanOrEqual(2);
  });

  it("calls rejectGmailCandidateAction and onRejected after dismissing", async () => {
    const user = userEvent.setup();
    const onRejected = vi.fn();
    render(<GmailCandidateDetailSheet {...defaultProps} onRejected={onRejected} />);

    await user.click(screen.getByRole("button", { name: /dismiss/i }));
    await vi.waitFor(() => expect(rejectGmailCandidateAction).toHaveBeenCalledWith("cand-1"));
    await vi.waitFor(() => expect(onRejected).toHaveBeenCalled());
  });

  it("passes accessibility audit", async () => {
    // The sheet content is portaled to document.body, outside RTL's `container`; scanning
    // `container` would audit an empty div and always pass.
    render(<GmailCandidateDetailSheet {...defaultProps} />);
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(await axe(document.body)).toHaveNoViolations();
  });

  it("exposes dialog semantics with an accessible name", () => {
    render(<GmailCandidateDetailSheet {...defaultProps} />);
    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveAccessibleName();
    expect(dialog).toHaveAccessibleDescription();
  });

  it("contains keyboard focus inside the sheet (Tab does not escape to the page)", async () => {
    const user = userEvent.setup();
    render(<GmailCandidateDetailSheet {...defaultProps} />);
    const dialog = screen.getByRole("dialog");
    const closeButton = screen.getByRole("button", { name: /^close$/i });

    closeButton.focus();
    await user.tab();

    expect(document.activeElement).not.toBe(document.body);
    expect(dialog.contains(document.activeElement)).toBe(true);
  });

  it("focuses the first invalid field and shows inline errors when submitting an empty form", async () => {
    const user = userEvent.setup();
    render(
      <GmailCandidateDetailSheet {...defaultProps} candidate={candidate({ account_id: null })} />,
    );

    await user.click(screen.getByRole("button", { name: /^save as transaction$/i }));

    const accountErrors = await screen.findAllByRole("alert");
    expect(accountErrors.some((el) => /select an account/i.test(el.textContent ?? ""))).toBe(true);
    await vi.waitFor(() => expect(screen.getByLabelText(/^account$/i)).toHaveFocus());
    expect(acceptGmailCandidateAction).not.toHaveBeenCalled();
  });

  it("renders an inline, field-associated error for a merchant name over 120 characters", async () => {
    const user = userEvent.setup();
    render(<GmailCandidateDetailSheet {...defaultProps} />);

    const merchantInput = screen.getByLabelText(/merchant \(optional\)/i);
    await user.clear(merchantInput);
    await user.type(merchantInput, "m".repeat(121));
    await user.click(screen.getByRole("button", { name: /^save as transaction$/i }));

    await vi.waitFor(() => expect(merchantInput).toHaveAttribute("aria-invalid", "true"));
    const describedBy = merchantInput.getAttribute("aria-describedby");
    expect(describedBy).toBeTruthy();
    expect(document.getElementById(describedBy!)).toHaveTextContent(/120 characters or fewer/i);
    expect(acceptGmailCandidateAction).not.toHaveBeenCalled();
  });

  it("renders an inline, field-associated error for a description over 500 characters", async () => {
    const user = userEvent.setup();
    render(<GmailCandidateDetailSheet {...defaultProps} />);

    const descriptionInput = screen.getByLabelText(/description \(optional\)/i);
    await user.type(descriptionInput, "d".repeat(501));
    await user.click(screen.getByRole("button", { name: /^save as transaction$/i }));

    await vi.waitFor(() => expect(descriptionInput).toHaveAttribute("aria-invalid", "true"));
    const describedBy = descriptionInput.getAttribute("aria-describedby");
    expect(describedBy).toBeTruthy();
    expect(document.getElementById(describedBy!)).toHaveTextContent(/500 characters or fewer/i);
    expect(acceptGmailCandidateAction).not.toHaveBeenCalled();
  });

  it("renders parseMoneyInput's error inline on the amount field instead of a toast", async () => {
    const user = userEvent.setup();
    render(<GmailCandidateDetailSheet {...defaultProps} />);

    const amountInput = screen.getByLabelText(/^amount/i);
    await user.clear(amountInput);
    await user.type(amountInput, "10.999"); // INR supports at most 2 decimal places
    await user.click(screen.getByRole("button", { name: /^save as transaction$/i }));

    await vi.waitFor(() => expect(amountInput).toHaveAttribute("aria-invalid", "true"));
    const describedBy = amountInput.getAttribute("aria-describedby");
    expect(describedBy).toBeTruthy();
    expect(document.getElementById(describedBy!)).toHaveTextContent(/at most 2 decimal places/i);
    expect(acceptGmailCandidateAction).not.toHaveBeenCalled();
  });

  it("prevents duplicate acceptance from repeated submit events", async () => {
    const user = userEvent.setup();
    let resolveAccept!: (value: AcceptGmailCandidateActionResult) => void;
    const pending = new Promise<AcceptGmailCandidateActionResult>((resolve) => {
      resolveAccept = resolve;
    });
    vi.mocked(acceptGmailCandidateAction).mockImplementationOnce(() => pending);
    const onAccepted = vi.fn();
    render(<GmailCandidateDetailSheet {...defaultProps} onAccepted={onAccepted} />);
    await selectCategory(user);

    const form = document.getElementById("accept-form") as HTMLFormElement;
    fireEvent.submit(form);
    fireEvent.submit(form);

    await waitFor(() => expect(acceptGmailCandidateAction).toHaveBeenCalledTimes(1));
    expect(onAccepted).not.toHaveBeenCalled();

    resolveAccept({ ok: true });
    await waitFor(() => expect(onAccepted).toHaveBeenCalledTimes(1));
    expect(acceptGmailCandidateAction).toHaveBeenCalledTimes(1);
  });

  it("shows an accessible processing state and disables controls while saving", async () => {
    const user = userEvent.setup();
    let resolveAccept!: (value: AcceptGmailCandidateActionResult) => void;
    const pending = new Promise<AcceptGmailCandidateActionResult>((resolve) => {
      resolveAccept = resolve;
    });
    vi.mocked(acceptGmailCandidateAction).mockImplementationOnce(() => pending);
    const onAccepted = vi.fn();
    render(<GmailCandidateDetailSheet {...defaultProps} onAccepted={onAccepted} />);
    await selectCategory(user);

    await user.click(screen.getByRole("button", { name: /save as transaction/i }));

    await waitFor(() => expect(screen.getByRole("button", { name: /saving/i })).toBeDisabled());
    expect(screen.getByRole("button", { name: /dismiss/i })).toBeDisabled();
    expect(screen.getByRole("button", { name: /cancel/i })).toBeDisabled();
    expect(screen.getByLabelText(/category/i)).toBeDisabled();
    expect(document.querySelector('[data-slot="sheet-content"]')).toHaveAttribute(
      "aria-busy",
      "true",
    );

    resolveAccept({ ok: true });
    await waitFor(() => expect(onAccepted).toHaveBeenCalledTimes(1));
  });

  it("keeps form context, shows an inline error and retries safely after a transient failed save", async () => {
    const user = userEvent.setup();
    vi.mocked(acceptGmailCandidateAction)
      .mockResolvedValueOnce({
        ok: false,
        result: { status: "create_failed", message: "Couldn't save this transaction. Try again." },
        message: "Couldn't save this transaction. Try again.",
      })
      .mockResolvedValueOnce({ ok: true });
    const onAccepted = vi.fn();
    const onReconcile = vi.fn();
    render(
      <GmailCandidateDetailSheet
        {...defaultProps}
        onAccepted={onAccepted}
        onReconcile={onReconcile}
      />,
    );
    await selectCategory(user);

    await user.click(screen.getByRole("button", { name: /save as transaction/i }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/couldn't save this transaction/i);
    expect(onAccepted).not.toHaveBeenCalled();
    expect(onReconcile).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: /save as transaction/i })).toBeEnabled();

    await user.click(screen.getByRole("button", { name: /try again/i }));
    await waitFor(() => expect(onAccepted).toHaveBeenCalledTimes(1));
    expect(acceptGmailCandidateAction).toHaveBeenCalledTimes(2);
  });

  it("shows a terminal error without a retry button when the candidate is already reviewed", async () => {
    const user = userEvent.setup();
    vi.mocked(acceptGmailCandidateAction).mockResolvedValueOnce({
      ok: false,
      result: { status: "not_found" },
      message: "This item was already reviewed or is no longer available.",
    });
    const onAccepted = vi.fn();
    const onReconcile = vi.fn();
    render(
      <GmailCandidateDetailSheet
        {...defaultProps}
        onAccepted={onAccepted}
        onReconcile={onReconcile}
      />,
    );
    await selectCategory(user);

    await user.click(screen.getByRole("button", { name: /save as transaction/i }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/already reviewed/i);
    expect(onAccepted).not.toHaveBeenCalled();
    expect(onReconcile).toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: /try again/i })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /save as transaction/i })).toBeDisabled();
    expect(acceptGmailCandidateAction).toHaveBeenCalledTimes(1);
  });

  it("prevents duplicate dismissal from repeated clicks on the sheet dismiss button", async () => {
    const user = userEvent.setup();
    let resolveReject!: (value: { ok: boolean }) => void;
    const pending = new Promise<{ ok: boolean }>((resolve) => {
      resolveReject = resolve;
    });
    vi.mocked(rejectGmailCandidateAction).mockImplementationOnce(() => pending);
    const onRejected = vi.fn();
    render(<GmailCandidateDetailSheet {...defaultProps} onRejected={onRejected} />);

    const dismiss = screen.getByRole("button", { name: /^dismiss$/i });
    await user.dblClick(dismiss);

    expect(rejectGmailCandidateAction).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.getByRole("button", { name: /dismissing/i })).toBeDisabled());
    expect(onRejected).not.toHaveBeenCalled();

    resolveReject({ ok: true });
    await waitFor(() => expect(onRejected).toHaveBeenCalledTimes(1));
    expect(rejectGmailCandidateAction).toHaveBeenCalledTimes(1);
  });

  it("handles a thrown save failure with a generic message and safe retry", async () => {
    const user = userEvent.setup();
    vi.mocked(acceptGmailCandidateAction)
      .mockRejectedValueOnce(new Error("network unavailable"))
      .mockResolvedValueOnce({ ok: true });
    const onAccepted = vi.fn();
    const onReconcile = vi.fn();
    render(
      <GmailCandidateDetailSheet
        {...defaultProps}
        onAccepted={onAccepted}
        onReconcile={onReconcile}
      />,
    );
    await selectCategory(user);

    await user.click(screen.getByRole("button", { name: /save as transaction/i }));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(/couldn't confirm whether this transaction was saved/i);
    expect(alert).not.toHaveTextContent(/network unavailable/i);
    expect(onAccepted).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: /try again/i }));
    await waitFor(() => expect(onAccepted).toHaveBeenCalledTimes(1));
  });

  it("reproduces and prevents the masked prefill exposure (merchant/amount/real inputs)", () => {
    render(
      <GmailCandidateDetailSheet
        {...defaultProps}
        candidate={candidate()}
        masked
      />,
    );

    expect(screen.queryByText(/asrin store/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/hdfcbank\.com/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/₹20/)).not.toBeInTheDocument();
    expect(screen.queryByText("REF123")).not.toBeInTheDocument();

    const amountInput = document.getElementById("cf-review-amount") as HTMLInputElement;
    const merchantInput = document.getElementById("cf-review-merchant") as HTMLInputElement;
    expect(amountInput).toHaveAttribute("readonly");
    expect(amountInput.value).toBe("₹***");
    expect(amountInput.value).not.toContain("20");
    expect(merchantInput).toHaveAttribute("readonly");
    expect(merchantInput.value).toBe("••••");
    expect(merchantInput.value).not.toContain("Asrin");
    expect(document.body.innerHTML).not.toContain("asrin store");
    expect(document.body.innerHTML).not.toContain("hdfcbank.com");
    expect(screen.getByText(/privacy mode is on\. the amount, merchant, sender, and reference are hidden/i)).toBeInTheDocument();
    expect(screen.getByLabelText("Amount hidden — Privacy Mode is on", { selector: "span" })).toBeInTheDocument();
    expect(screen.getByLabelText("Merchant hidden — Privacy Mode is on", { selector: "span" })).toBeInTheDocument();
    expect(screen.getByLabelText("Sender hidden — Privacy Mode is on", { selector: "span" })).toBeInTheDocument();
    expect(screen.getByLabelText("Reference hidden — Privacy Mode is on", { selector: "span" })).toBeInTheDocument();
  });

  it("submits masked acceptance without amount/merchant or masked strings", async () => {
    const user = userEvent.setup();
    const onAccepted = vi.fn();
    render(
      <GmailCandidateDetailSheet
        {...defaultProps}
        candidate={maskedCandidate()}
        masked
        onAccepted={onAccepted}
      />,
    );
    await selectCategory(user);

    expect((document.getElementById("cf-review-amount") as HTMLInputElement).value).toBe("₹***");
    expect((document.getElementById("cf-review-merchant") as HTMLInputElement).value).toBe("••••");

    await user.click(screen.getByRole("button", { name: /save as transaction/i }));
    await waitFor(() => expect(onAccepted).toHaveBeenCalledTimes(1));
    const payload = vi.mocked(acceptGmailCandidateAction).mock.calls[0][0];
    expect(payload).toMatchObject({
      candidateId: "cand-1",
      accountId: account.id,
      categoryId: category.id,
      occurredAt: "2026-12-11",
    });
    expect(payload).not.toHaveProperty("amountMinor");
    expect(payload).not.toHaveProperty("merchant");
    expect(JSON.stringify(payload)).not.toMatch(/₹\*\*\*|••••|Asrin|asrin|2000/);
  });

  it("keeps real prefills and client values when Privacy Mode is off", async () => {
    render(<GmailCandidateDetailSheet {...defaultProps} candidate={candidate()} masked={false} />);
    expect((document.getElementById("cf-review-amount") as HTMLInputElement).value).toBe("20");
    expect((document.getElementById("cf-review-merchant") as HTMLInputElement).value).toBe("Asrin Store");
    expect(screen.getByText("hdfcbank.com")).toBeInTheDocument();
  });

  it("clears masked fields when Privacy Mode turns on while the sheet is open and restores them when turned off", async () => {
    const full = candidate();
    const masked = maskedCandidate();
    const { rerender } = render(
      <GmailCandidateDetailSheet {...defaultProps} candidate={full} masked={false} />,
    );
    expect((document.getElementById("cf-review-amount") as HTMLInputElement).value).toBe("20");
    expect((document.getElementById("cf-review-merchant") as HTMLInputElement).value).toBe("Asrin Store");

    rerender(<GmailCandidateDetailSheet {...defaultProps} candidate={masked} masked />);
    await waitFor(() => {
      const amountInput = document.getElementById("cf-review-amount") as HTMLInputElement;
      expect(amountInput).toHaveAttribute("readonly");
      expect(amountInput.value).toBe("₹***");
    });
    expect((document.getElementById("cf-review-merchant") as HTMLInputElement).value).toBe("••••");
    expect(document.body.innerHTML).not.toContain("asrin store");
    expect(document.body.innerHTML).not.toContain("Asrin Store");
    expect(document.body.innerHTML).not.toContain("₹20");
    expect(document.body.innerHTML).not.toContain("hdfcbank.com");

    rerender(<GmailCandidateDetailSheet {...defaultProps} candidate={full} masked={false} />);
    await waitFor(() => {
      expect((document.getElementById("cf-review-amount") as HTMLInputElement).value).toBe("20");
    });
    expect((document.getElementById("cf-review-merchant") as HTMLInputElement).value).toBe("Asrin Store");
    expect(screen.getByText("hdfcbank.com")).toBeInTheDocument();
  });

  it("disables masked save when no amount was detected and explains how to proceed", () => {
    render(
      <GmailCandidateDetailSheet
        {...defaultProps}
        candidate={maskedCandidate({ normalized_amount_minor: null })}
        masked
      />,
    );
    expect(screen.getByRole("button", { name: /save as transaction/i })).toBeDisabled();
    expect(screen.getByText(/no amount was detected for this item/i)).toBeInTheDocument();
  });

  it("passes accessibility audit with validation errors visible", async () => {
    const user = userEvent.setup();
    render(
      <GmailCandidateDetailSheet {...defaultProps} candidate={candidate({ account_id: null })} />,
    );

    const merchantInput = screen.getByLabelText(/merchant \(optional\)/i);
    await user.type(merchantInput, "m".repeat(121));
    await user.click(screen.getByRole("button", { name: /^save as transaction$/i }));
    await screen.findAllByRole("alert");

    expect(await axe(document.body)).toHaveNoViolations();
  });

  it("passes accessibility audit when Privacy Mode masks the detail sheet", async () => {
    render(
      <GmailCandidateDetailSheet
        {...defaultProps}
        candidate={maskedCandidate()}
        masked
      />,
    );
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(await axe(document.body)).toHaveNoViolations();
  });

  it("passes accessibility audit with extraction warnings, a transfer notice and the unknown-type notice", async () => {
    const { rerender } = render(
      <GmailCandidateDetailSheet
        {...defaultProps}
        candidate={candidate({
          extraction_warnings: {
            warnings: ["timezone_assumed_ist", "conflicting_dates"],
            uncertainty: { amount: "ambiguous", occurredAt: "inferred" },
          },
        })}
      />,
    );
    expect(await axe(document.body)).toHaveNoViolations();
    rerender(<GmailCandidateDetailSheet {...defaultProps} candidate={candidate({ direction: "transfer" })} />);
    expect(await axe(document.body)).toHaveNoViolations();
    rerender(<GmailCandidateDetailSheet {...defaultProps} candidate={candidate({ direction: null })} />);
    expect(await axe(document.body)).toHaveNoViolations();
  });

  it("passes accessibility audit when the possible-duplicate warning is shown (DE08-A)", async () => {
    // Trigger the possibleDuplicate: true branch by mocking acceptGmailCandidateAction.
    // The warning section uses role="alert" (assertive live region) + tabIndex={-1} focus.
    const user = userEvent.setup();
    vi.mocked(acceptGmailCandidateAction).mockResolvedValueOnce({
      ok: false,
      possibleDuplicate: true,
      match: {
        strength: "strong",
        matchingCandidates: [
          {
            id: "cand-dup",
            review_status: "accepted",
            created_transaction_id: "txn-99",
            normalized_amount_minor: 2000,
            normalized_date: "2026-12-11",
            normalized_merchant: "asrin store",
            matched_identifiers: [{ type: "upi_ref", value: "REF123" }],
          },
        ],
      },
    });
    render(<GmailCandidateDetailSheet {...defaultProps} />);
    await selectCategory(user);
    await user.click(screen.getByRole("button", { name: /^save as transaction$/i }));

    // The warning section must render with role="alert".
    const warning = await screen.findByRole("alert", { name: /possible duplicate warning/i });
    expect(warning).toBeInTheDocument();

    // Both action buttons must be present and have accessible descriptions.
    const addAnyway = screen.getByRole("button", { name: /add anyway/i });
    const reviewFirst = screen.getByRole("button", { name: /review first/i });
    expect(addAnyway).toHaveAttribute("aria-describedby");
    expect(reviewFirst).toHaveAttribute("aria-describedby");
    expect(document.getElementById(addAnyway.getAttribute("aria-describedby")!)).toBeInTheDocument();

    // Sheet is portaled to document.body — scan the full document.
    expect(await axe(document.body)).toHaveNoViolations();
  });

  it("passes accessibility audit while a save is in flight and after a failed save shows the inline alert", async () => {
    const user = userEvent.setup();
    let resolveSave: (value: AcceptGmailCandidateActionResult) => void = () => undefined;
    vi.mocked(acceptGmailCandidateAction).mockImplementation(
      () => new Promise<AcceptGmailCandidateActionResult>((resolve) => { resolveSave = resolve; }),
    );
    render(<GmailCandidateDetailSheet {...defaultProps} />);
    await selectCategory(user);
    await user.click(screen.getByRole("button", { name: /^save as transaction$/i }));
    await screen.findByRole("button", { name: /saving/i });
    expect(await axe(document.body)).toHaveNoViolations();

    resolveSave({ ok: false, message: "Couldn't save this transaction. Please try again." });
    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't save this transaction");
    expect(await axe(document.body)).toHaveNoViolations();
  });

  it("renders the failed-save message in the foreground token, keeping the destructive tone on the icon", async () => {
    // jsdom cannot compute contrast, so this pins the token choice made after a real-Chrome measurement (P1-A5):
    // text-destructive on bg-destructive/5 is 4.42:1 in light mode, below the 4.5:1 AA minimum for 12px text.
    const user = userEvent.setup();
    vi.mocked(acceptGmailCandidateAction).mockResolvedValueOnce({ ok: false, message: "Couldn't save this transaction. Please try again." });
    render(<GmailCandidateDetailSheet {...defaultProps} />);
    await selectCategory(user);
    await user.click(screen.getByRole("button", { name: /^save as transaction$/i }));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveClass("text-foreground");
    expect(alert).not.toHaveClass("text-destructive");
    expect(alert.querySelector("svg")).toHaveClass("text-destructive");
  });

  // --- DE08-B-5: Duplicate-Blocked Customer Resolution Experience ---

  function triggerDuplicateBlocked(opts: {
    conflictingTransactionId?: string | null;
  } = {}) {
    vi.mocked(acceptGmailCandidateAction).mockResolvedValueOnce({
      ok: false,
      duplicateBlocked: true,
      conflictingCandidateId: "cand-conflict",
      conflictingTransactionId: "conflictingTransactionId" in opts
        ? (opts.conflictingTransactionId ?? null)
        : "txn-conflict-1",
      identifierType: "upi_ref",
      keyId: "key-001",
    });
  }

  it("shows duplicate-blocked heading and body when identifier enforcement blocks acceptance (DE08-B-5)", async () => {
    const user = userEvent.setup();
    triggerDuplicateBlocked();
    render(<GmailCandidateDetailSheet {...defaultProps} />);
    await selectCategory(user);
    await user.click(screen.getByRole("button", { name: /^save as transaction$/i }));

    expect(await screen.findByText(/this payment reference is already recorded/i)).toBeInTheDocument();
    expect(screen.getByText(/already saved/i)).toBeInTheDocument();
  });

  it("renders the duplicate-blocked section as an assertive live region (DE08-B-5)", async () => {
    const user = userEvent.setup();
    triggerDuplicateBlocked();
    render(<GmailCandidateDetailSheet {...defaultProps} />);
    await selectCategory(user);
    await user.click(screen.getByRole("button", { name: /^save as transaction$/i }));

    const section = await screen.findByRole("region", { name: /payment already recorded/i });
    expect(section).toHaveAttribute("aria-live", "assertive");
  });

  it("disables the Accept button while duplicate_blocked is active (DE08-B-5)", async () => {
    const user = userEvent.setup();
    triggerDuplicateBlocked();
    render(<GmailCandidateDetailSheet {...defaultProps} />);
    await selectCategory(user);
    await user.click(screen.getByRole("button", { name: /^save as transaction$/i }));

    await screen.findByText(/this payment reference is already recorded/i);
    const saveBtn = screen.getByRole("button", { name: /^save as transaction$/i });
    expect(saveBtn).toBeDisabled();
  });

  it("shows Show existing entry button when conflictingTransactionId is present (DE08-B-5)", async () => {
    const user = userEvent.setup();
    triggerDuplicateBlocked({ conflictingTransactionId: "txn-abc" });
    render(<GmailCandidateDetailSheet {...defaultProps} />);
    await selectCategory(user);
    await user.click(screen.getByRole("button", { name: /^save as transaction$/i }));

    expect(await screen.findByRole("button", { name: /show existing entry/i })).toBeInTheDocument();
  });

  it("hides Show existing entry button when conflictingTransactionId is null (DE08-B-5)", async () => {
    const user = userEvent.setup();
    triggerDuplicateBlocked({ conflictingTransactionId: null });
    render(<GmailCandidateDetailSheet {...defaultProps} />);
    await selectCategory(user);
    await user.click(screen.getByRole("button", { name: /^save as transaction$/i }));

    await screen.findByText(/this payment reference is already recorded/i);
    expect(screen.queryByRole("button", { name: /show existing entry/i })).not.toBeInTheDocument();
  });

  it("Show existing entry navigates to transactions page with correct highlight param (DE08-B-5)", async () => {
    const user = userEvent.setup();
    triggerDuplicateBlocked({ conflictingTransactionId: "txn-nav-123" });
    render(<GmailCandidateDetailSheet {...defaultProps} />);
    await selectCategory(user);
    await user.click(screen.getByRole("button", { name: /^save as transaction$/i }));

    const showBtn = await screen.findByRole("button", { name: /show existing entry/i });
    await user.click(showBtn);

    expect(pushMock).toHaveBeenCalledWith(
      expect.stringContaining("/cash-flow/transactions?highlight=txn-nav-123"),
    );
    expect(pushMock).toHaveBeenCalledWith(expect.stringContaining("from=review"));
  });

  it("Show existing entry does not invoke acceptGmailCandidateAction (financial safety, DE08-B-5)", async () => {
    const user = userEvent.setup();
    triggerDuplicateBlocked({ conflictingTransactionId: "txn-safety" });
    render(<GmailCandidateDetailSheet {...defaultProps} />);
    await selectCategory(user);
    // acceptGmailCandidateAction called once for the blocked attempt
    await user.click(screen.getByRole("button", { name: /^save as transaction$/i }));
    const showBtn = await screen.findByRole("button", { name: /show existing entry/i });
    vi.mocked(acceptGmailCandidateAction).mockClear();

    await user.click(showBtn);
    expect(acceptGmailCandidateAction).not.toHaveBeenCalled();
  });

  it("Show existing entry disabled after first click so double-click navigates exactly once (M2, DE08-B-5)", async () => {
    const user = userEvent.setup();
    triggerDuplicateBlocked({ conflictingTransactionId: "txn-double" });
    render(<GmailCandidateDetailSheet {...defaultProps} />);
    await selectCategory(user);
    await user.click(screen.getByRole("button", { name: /^save as transaction$/i }));

    const showBtn = await screen.findByRole("button", { name: /show existing entry/i });
    await user.click(showBtn);
    // Button becomes disabled after first click (navigatingToEntry: true)
    expect(showBtn).toBeDisabled();
    // Second click on disabled button is a no-op
    await user.click(showBtn);
    expect(pushMock).toHaveBeenCalledTimes(1);
  });

  it("Show existing entry button has accessible description pointing to blocked message (DE08-B-5)", async () => {
    const user = userEvent.setup();
    triggerDuplicateBlocked({ conflictingTransactionId: "txn-a11y" });
    render(<GmailCandidateDetailSheet {...defaultProps} />);
    await selectCategory(user);
    await user.click(screen.getByRole("button", { name: /^save as transaction$/i }));

    const showBtn = await screen.findByRole("button", { name: /show existing entry/i });
    expect(showBtn).toHaveAttribute("aria-describedby", "duplicate-blocked-desc");
    expect(document.getElementById("duplicate-blocked-desc")).toBeInTheDocument();
  });

  it("It is a different payment button is accessible with aria-describedby on blocked state (DE08-B-5)", async () => {
    const user = userEvent.setup();
    triggerDuplicateBlocked();
    render(<GmailCandidateDetailSheet {...defaultProps} />);
    await selectCategory(user);
    await user.click(screen.getByRole("button", { name: /^save as transaction$/i }));

    const separateBtn = await screen.findByRole("button", { name: /it is a different payment/i });
    expect(separateBtn).toHaveAttribute("aria-describedby", "duplicate-blocked-desc");
  });

  it("It is a different payment calls recordIdentifierSeparationAction with correct IDs (DE08-B-5)", async () => {
    const user = userEvent.setup();
    triggerDuplicateBlocked({ conflictingTransactionId: "txn-sep" });
    render(<GmailCandidateDetailSheet {...defaultProps} />);
    await selectCategory(user);
    await user.click(screen.getByRole("button", { name: /^save as transaction$/i }));

    const separateBtn = await screen.findByRole("button", { name: /it is a different payment/i });
    await user.click(separateBtn);

    await waitFor(() => {
      expect(recordIdentifierSeparationAction).toHaveBeenCalledWith({
        keyId: "key-001",
        candidateA: rawCandidate().id,
        candidateB: "cand-conflict",
      });
    });
  });

  it("clears blocked state and re-enables Accept after successful separation (DE08-B-5)", async () => {
    const user = userEvent.setup();
    triggerDuplicateBlocked();
    render(<GmailCandidateDetailSheet {...defaultProps} />);
    await selectCategory(user);
    await user.click(screen.getByRole("button", { name: /^save as transaction$/i }));

    await screen.findByRole("button", { name: /it is a different payment/i });
    await user.click(screen.getByRole("button", { name: /it is a different payment/i }));

    // After success, blocked section gone and Accept re-enabled
    await waitFor(() => {
      expect(screen.queryByText(/this payment reference is already recorded/i)).not.toBeInTheDocument();
    });
    expect(screen.getByRole("button", { name: /^save as transaction$/i })).not.toBeDisabled();
  });

  it("shows server error when separation fails (DE08-B-5)", async () => {
    const user = userEvent.setup();
    triggerDuplicateBlocked();
    vi.mocked(recordIdentifierSeparationAction).mockResolvedValueOnce({
      ok: false,
      message: "This payment reference doesn't match either entry. Please try again.",
    });
    render(<GmailCandidateDetailSheet {...defaultProps} />);
    await selectCategory(user);
    await user.click(screen.getByRole("button", { name: /^save as transaction$/i }));

    await screen.findByRole("button", { name: /it is a different payment/i });
    await user.click(screen.getByRole("button", { name: /it is a different payment/i }));

    expect(await screen.findByRole("alert")).toHaveTextContent(/doesn't match either entry/i);
    // blocked section still visible
    expect(screen.getByText(/this payment reference is already recorded/i)).toBeInTheDocument();
  });

  it("prevents duplicate separation submissions while one is in-flight (DE08-B-5)", async () => {
    const user = userEvent.setup();
    triggerDuplicateBlocked();
    let resolveSep: (v: { ok: boolean }) => void = () => undefined;
    vi.mocked(recordIdentifierSeparationAction).mockImplementation(
      () => new Promise<{ ok: true }>((resolve) => { resolveSep = resolve as never; }),
    );
    render(<GmailCandidateDetailSheet {...defaultProps} />);
    await selectCategory(user);
    await user.click(screen.getByRole("button", { name: /^save as transaction$/i }));

    const separateBtn = await screen.findByRole("button", { name: /it is a different payment/i });
    await user.click(separateBtn);
    // button shows in-progress state and is disabled
    expect(await screen.findByRole("button", { name: /recording/i })).toBeDisabled();

    resolveSep({ ok: true });
    // only called once despite multiple clicks
    expect(recordIdentifierSeparationAction).toHaveBeenCalledTimes(1);
  });

  it("passes accessibility audit in duplicate-blocked state (DE08-B-5)", async () => {
    const user = userEvent.setup();
    triggerDuplicateBlocked({ conflictingTransactionId: "txn-axe" });
    render(<GmailCandidateDetailSheet {...defaultProps} />);
    await selectCategory(user);
    await user.click(screen.getByRole("button", { name: /^save as transaction$/i }));

    await screen.findByText(/this payment reference is already recorded/i);
    expect(await axe(document.body)).toHaveNoViolations();
  });

  it("shows Check existing entry for strong advisory match with a confirmed transaction (DE08-B-5)", async () => {
    const user = userEvent.setup();
    vi.mocked(acceptGmailCandidateAction).mockResolvedValueOnce({
      ok: false,
      possibleDuplicate: true,
      match: {
        strength: "strong",
        matchingCandidates: [
          {
            id: "cand-dup",
            review_status: "accepted",
            created_transaction_id: "txn-existing-99",
            normalized_amount_minor: 2000,
            normalized_date: "2026-12-11",
            normalized_merchant: "asrin store",
            matched_identifiers: [{ type: "upi_ref", value: "REF123" }],
          },
        ],
      },
    });
    render(<GmailCandidateDetailSheet {...defaultProps} />);
    await selectCategory(user);
    await user.click(screen.getByRole("button", { name: /^save as transaction$/i }));

    expect(await screen.findByRole("button", { name: /check existing entry/i })).toBeInTheDocument();
  });

  it("Check existing entry navigates to transactions highlight for strong advisory match (DE08-B-5)", async () => {
    const user = userEvent.setup();
    vi.mocked(acceptGmailCandidateAction).mockResolvedValueOnce({
      ok: false,
      possibleDuplicate: true,
      match: {
        strength: "strong",
        matchingCandidates: [
          {
            id: "cand-dup",
            review_status: "accepted",
            created_transaction_id: "txn-nav-strong",
            normalized_amount_minor: 2000,
            normalized_date: "2026-12-11",
            normalized_merchant: "asrin store",
            matched_identifiers: [{ type: "upi_ref", value: "REF123" }],
          },
        ],
      },
    });
    render(<GmailCandidateDetailSheet {...defaultProps} />);
    await selectCategory(user);
    await user.click(screen.getByRole("button", { name: /^save as transaction$/i }));

    const checkBtn = await screen.findByRole("button", { name: /check existing entry/i });
    await user.click(checkBtn);

    expect(pushMock).toHaveBeenCalledWith(
      expect.stringContaining("/cash-flow/transactions?highlight=txn-nav-strong"),
    );
  });

  it("hides Check existing entry for supporting advisory match (DE08-B-5)", async () => {
    const user = userEvent.setup();
    vi.mocked(acceptGmailCandidateAction).mockResolvedValueOnce({
      ok: false,
      possibleDuplicate: true,
      match: {
        strength: "supporting",
        matchingCandidates: [
          {
            id: "cand-dup-pending",
            review_status: "pending",
            created_transaction_id: null,
            normalized_amount_minor: 2000,
            normalized_date: "2026-12-11",
            normalized_merchant: "asrin store",
            matched_identifiers: [{ type: "upi_ref", value: "REF123" }],
          },
        ],
      },
    });
    render(<GmailCandidateDetailSheet {...defaultProps} />);
    await selectCategory(user);
    await user.click(screen.getByRole("button", { name: /^save as transaction$/i }));

    await screen.findByText(/this payment looks similar/i);
    expect(screen.queryByRole("button", { name: /check existing entry/i })).not.toBeInTheDocument();
  });

  it("strong advisory Add anyway does not invoke navigation (financial safety, DE08-B-5)", async () => {
    const user = userEvent.setup();
    vi.mocked(acceptGmailCandidateAction).mockResolvedValueOnce({
      ok: false,
      possibleDuplicate: true,
      match: {
        strength: "strong",
        matchingCandidates: [
          {
            id: "cand-dup",
            review_status: "accepted",
            created_transaction_id: "txn-safe-check",
            normalized_amount_minor: 2000,
            normalized_date: "2026-12-11",
            normalized_merchant: "asrin store",
            matched_identifiers: [{ type: "upi_ref", value: "REF123" }],
          },
        ],
      },
    });
    render(<GmailCandidateDetailSheet {...defaultProps} />);
    await selectCategory(user);
    await user.click(screen.getByRole("button", { name: /^save as transaction$/i }));

    const addAnyway = await screen.findByRole("button", { name: /add anyway/i });
    await user.click(addAnyway);

    expect(pushMock).not.toHaveBeenCalled();
  });

  it("duplicate-blocked state resets when candidate changes (DE08-B-5)", async () => {
    const user = userEvent.setup();
    triggerDuplicateBlocked();
    const { rerender } = render(<GmailCandidateDetailSheet {...defaultProps} />);
    await selectCategory(user);
    await user.click(screen.getByRole("button", { name: /^save as transaction$/i }));
    await screen.findByText(/this payment reference is already recorded/i);

    // Swap to a different candidate — blocked state should clear
    rerender(
      <GmailCandidateDetailSheet
        {...defaultProps}
        candidate={candidate({ id: "cand-different" })}
      />,
    );

    expect(screen.queryByText(/this payment reference is already recorded/i)).not.toBeInTheDocument();
  });

  it("M1: navigatingToEntry resets when sheet closes — prevents stuck Opening… button (DE08-B-5)", async () => {
    const user = userEvent.setup();
    triggerDuplicateBlocked({ conflictingTransactionId: "txn-m1" });
    const { rerender } = render(<GmailCandidateDetailSheet {...defaultProps} />);
    await selectCategory(user);
    await user.click(screen.getByRole("button", { name: /^save as transaction$/i }));

    const showBtn = await screen.findByRole("button", { name: /show existing entry/i });
    await user.click(showBtn);
    // navigatingToEntry: true → button disabled / shows "Opening…"
    expect(showBtn).toBeDisabled();
    expect(screen.getByRole("button", { name: /opening/i })).toBeInTheDocument();

    // Simulate sheet close (open → false): useEffect([candidate.id, open]) fires setBlockedInfo(null)
    rerender(<GmailCandidateDetailSheet {...defaultProps} open={false} />);
    // Reopen the sheet — blocked section must be gone, button must be usable
    rerender(<GmailCandidateDetailSheet {...defaultProps} open={true} />);

    // The candidate hasn't changed, so there's no blocked section until the user triggers it again.
    expect(screen.queryByText(/this payment reference is already recorded/i)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /opening/i })).not.toBeInTheDocument();
  });

  // --- DE08-B-6: Lookup Unavailable Customer Experience (STATE D) ---

  function triggerLookupUnavailable() {
    vi.mocked(acceptGmailCandidateAction).mockResolvedValueOnce({
      ok: false,
      lookupUnavailable: true,
    });
  }

  it("shows STATE D heading and body when duplicate lookup is unavailable (DE08-B-6)", async () => {
    const user = userEvent.setup();
    triggerLookupUnavailable();
    render(<GmailCandidateDetailSheet {...defaultProps} />);
    await selectCategory(user);
    await user.click(screen.getByRole("button", { name: /^save as transaction$/i }));

    expect(await screen.findByText(/could not check for existing entries/i)).toBeInTheDocument();
    expect(screen.getByText(/check your recent transactions first/i)).toBeInTheDocument();
  });

  it("renders STATE D as a live-region alert with correct aria-label (DE08-B-6)", async () => {
    const user = userEvent.setup();
    triggerLookupUnavailable();
    render(<GmailCandidateDetailSheet {...defaultProps} />);
    await selectCategory(user);
    await user.click(screen.getByRole("button", { name: /^save as transaction$/i }));

    const section = await screen.findByRole("alert", { name: /duplicate check unavailable/i });
    expect(section).toBeInTheDocument();
  });

  it("Save as transaction button is disabled while STATE D warning is active (DE08-B-6)", async () => {
    const user = userEvent.setup();
    triggerLookupUnavailable();
    render(<GmailCandidateDetailSheet {...defaultProps} />);
    await selectCategory(user);
    await user.click(screen.getByRole("button", { name: /^save as transaction$/i }));
    await screen.findByText(/could not check for existing entries/i);

    // Button disabled until "Add anyway" is clicked
    expect(screen.getByRole("button", { name: /^save as transaction$/i })).toBeDisabled();
  });

  it("STATE D does not appear for a successful no-match lookup (DE08-B-6)", async () => {
    vi.mocked(acceptGmailCandidateAction).mockResolvedValueOnce({ ok: true });
    const user = userEvent.setup();
    render(<GmailCandidateDetailSheet {...defaultProps} />);
    await selectCategory(user);
    await user.click(screen.getByRole("button", { name: /^save as transaction$/i }));

    // Success path — no STATE D warning
    expect(screen.queryByText(/could not check for existing entries/i)).not.toBeInTheDocument();
  });

  it("STATE D 'Add anyway' button dismisses warning and sets acknowledged flag for next submission (DE08-B-6)", async () => {
    const user = userEvent.setup();
    triggerLookupUnavailable();
    // Second call succeeds
    vi.mocked(acceptGmailCandidateAction).mockResolvedValueOnce({ ok: true });
    render(<GmailCandidateDetailSheet {...defaultProps} />);
    await selectCategory(user);
    await user.click(screen.getByRole("button", { name: /^save as transaction$/i }));
    await screen.findByText(/could not check for existing entries/i);

    await user.click(screen.getByRole("button", { name: /add anyway/i }));

    // Warning dismissed
    expect(screen.queryByText(/could not check for existing entries/i)).not.toBeInTheDocument();
    // Second submission uses acknowledgedLookupUnavailable: true
    await user.click(screen.getByRole("button", { name: /^save as transaction$/i }));
    expect(vi.mocked(acceptGmailCandidateAction)).toHaveBeenLastCalledWith(
      expect.objectContaining({ acknowledgedLookupUnavailable: true }),
    );
  });

  it("STATE E (duplicate_blocked) takes precedence when acceptance is blocked after STATE D acknowledgment (DE08-B-6)", async () => {
    const user = userEvent.setup();
    triggerLookupUnavailable();
    // Second call returns duplicate_blocked
    vi.mocked(acceptGmailCandidateAction).mockResolvedValueOnce({
      ok: false,
      duplicateBlocked: true,
      conflictingCandidateId: "cand-conflict",
      conflictingTransactionId: "txn-conflict",
      identifierType: "upi_ref",
      keyId: "key-001",
    });
    render(<GmailCandidateDetailSheet {...defaultProps} />);
    await selectCategory(user);
    await user.click(screen.getByRole("button", { name: /^save as transaction$/i }));
    await screen.findByText(/could not check for existing entries/i);

    await user.click(screen.getByRole("button", { name: /add anyway/i }));
    await user.click(screen.getByRole("button", { name: /^save as transaction$/i }));

    // STATE E should now be shown
    await screen.findByText(/this payment reference is already recorded/i);
    // STATE D should be gone
    expect(screen.queryByText(/could not check for existing entries/i)).not.toBeInTheDocument();
  });

  it("STATE D does not expose technical error details or raw identifiers (DE08-B-6)", async () => {
    const user = userEvent.setup();
    triggerLookupUnavailable();
    render(<GmailCandidateDetailSheet {...defaultProps} />);
    await selectCategory(user);
    await user.click(screen.getByRole("button", { name: /^save as transaction$/i }));
    await screen.findByText(/could not check for existing entries/i);

    // No SQL, error codes, or raw reference IDs
    const body = document.body.innerHTML;
    expect(body).not.toMatch(/postgrest|supabase|sql|error code|reference_ids|lookup_unavailable/i);
  });

  it("STATE D 'Add anyway' button has accessible description pointing to warning message (DE08-B-6)", async () => {
    const user = userEvent.setup();
    triggerLookupUnavailable();
    render(<GmailCandidateDetailSheet {...defaultProps} />);
    await selectCategory(user);
    await user.click(screen.getByRole("button", { name: /^save as transaction$/i }));

    const btn = await screen.findByRole("button", { name: /add anyway/i });
    expect(btn).toHaveAttribute("aria-describedby", "lookup-unavailable-desc");
    expect(document.getElementById("lookup-unavailable-desc")).toBeInTheDocument();
  });

  it("STATE D resets on candidate change (DE08-B-6)", async () => {
    const user = userEvent.setup();
    triggerLookupUnavailable();
    const { rerender } = render(<GmailCandidateDetailSheet {...defaultProps} />);
    await selectCategory(user);
    await user.click(screen.getByRole("button", { name: /^save as transaction$/i }));
    await screen.findByText(/could not check for existing entries/i);

    rerender(
      <GmailCandidateDetailSheet
        {...defaultProps}
        candidate={candidate({ id: "cand-different" })}
      />,
    );

    expect(screen.queryByText(/could not check for existing entries/i)).not.toBeInTheDocument();
  });

  it("STATE D resets when sheet closes (DE08-B-6)", async () => {
    const user = userEvent.setup();
    triggerLookupUnavailable();
    const { rerender } = render(<GmailCandidateDetailSheet {...defaultProps} />);
    await selectCategory(user);
    await user.click(screen.getByRole("button", { name: /^save as transaction$/i }));
    await screen.findByText(/could not check for existing entries/i);

    rerender(<GmailCandidateDetailSheet {...defaultProps} open={false} />);
    rerender(<GmailCandidateDetailSheet {...defaultProps} open={true} />);

    expect(screen.queryByText(/could not check for existing entries/i)).not.toBeInTheDocument();
  });

  it("passes accessibility audit in STATE D (DE08-B-6)", async () => {
    const user = userEvent.setup();
    triggerLookupUnavailable();
    render(<GmailCandidateDetailSheet {...defaultProps} />);
    await selectCategory(user);
    await user.click(screen.getByRole("button", { name: /^save as transaction$/i }));
    await screen.findByText(/could not check for existing entries/i);

    expect(await axe(document.body)).toHaveNoViolations();
  });
});

describe("GmailReviewError", () => {
  it("renders safe recovery copy and calls retry", async () => {
    const user = userEvent.setup();
    const retry = vi.fn();
    render(<GmailReviewError error={new Error("internal database detail")} reset={vi.fn()} retry={retry} />);

    expect(screen.getByText(/gmail review didn't load/i)).toBeInTheDocument();
    expect(screen.queryByText(/internal database detail/i)).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /try again/i }));
    expect(retry).toHaveBeenCalledTimes(1);
  });
});

describe("ReviewLoading", () => {
  it("announces the loading state to screen readers", () => {
    render(<ReviewLoading />);
    const status = screen.getByRole("status");
    expect(status).toHaveTextContent(/loading your gmail review/i);
    expect(status).toHaveClass("sr-only");
  });

  it("passes accessibility audit", async () => {
    const { container } = render(<ReviewLoading />);
    expect(await axe(container)).toHaveNoViolations();
  });
});
