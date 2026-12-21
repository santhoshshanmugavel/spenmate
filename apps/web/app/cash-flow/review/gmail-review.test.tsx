import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { axe } from "jest-axe";
import { describe, expect, it, vi, beforeEach } from "vitest";
import type { GmailCandidateRow } from "@spencare/domain-application";
import type { AccountRow, CategoryRow } from "@spencare/domain-application";
import { GmailReviewList } from "./gmail-review-list";
import { GmailCandidateDetailSheet } from "./gmail-candidate-detail-sheet";

vi.mock("./actions", () => ({
  rejectGmailCandidateAction: vi.fn(async () => ({ ok: true })),
  acceptGmailCandidateAction: vi.fn(async () => ({ ok: true })),
}));
import { rejectGmailCandidateAction } from "./actions";

const account: AccountRow = {
  id: "acc-1",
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
};

const category: CategoryRow = { id: "cat-1", user_id: null, name: "Dining", icon: null, is_system: true };

function candidate(overrides: Partial<GmailCandidateRow> = {}): GmailCandidateRow {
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
    account_id: "acc-1",
    normalized_amount_minor: 2000,
    currency: "INR",
    normalized_date: "2026-12-11",
    normalized_merchant: "asrin store",
    reference_id: "REF123",
    confidence_score: 0.85,
    account_match_required: false,
    extraction_warnings: { warnings: [] },
    review_status: "pending",
    created_transaction_id: null,
    duplicate_of_transaction_id: null,
    acceptance_locked_at: null,
    created_at: "2026-12-20T00:00:00Z",
    updated_at: "2026-12-20T00:00:00Z",
    ...overrides,
  };
}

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
    expect(screen.getByText("2026-12-11")).toBeInTheDocument();
    expect(screen.getByText(/asrin store/i)).toBeInTheDocument();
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
    const { container } = render(<GmailCandidateDetailSheet {...defaultProps} />);
    expect(await axe(container)).toHaveNoViolations();
  });
});
