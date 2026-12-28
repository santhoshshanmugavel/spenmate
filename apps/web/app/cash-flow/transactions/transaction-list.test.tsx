import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { axe } from "jest-axe";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AccountRow, CategoryRow, TransactionRow } from "@spencare/domain-application";
import { TransactionList } from "./transaction-list";

const refresh = vi.fn();
const back = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh, back }),
}));

vi.mock("./actions", () => ({
  createTransactionAction: vi.fn(async () => ({ ok: true, value: {} })),
  transferAction: vi.fn(async () => ({ ok: true, value: {} })),
  updateTransactionAction: vi.fn(async () => ({ ok: true, value: {} })),
  deleteTransactionAction: vi.fn(async () => ({ ok: true, value: undefined })),
  searchTransactionsAction: vi.fn(async () => ({ transactions: [], nextCursor: null, smartSaveBySrcTxId: {}, merchantById: {}, itemSummaryById: {} })),
  getSmartSaveAllocationAction: vi.fn(async () => ({ allocation: null, excluded: false })),
  confirmMerchantForTransactionAction: vi.fn(async () => ({ ok: true })),
  createPrivateMerchantAction: vi.fn(async () => ({ id: "m1", canonical_name: "Test" })),
  getMerchantForTransactionAction: vi.fn(async () => null),
}));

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
  institution: null,
  last4: null,

  card_network: null,
};

const category: CategoryRow = { id: "cat-1", user_id: null, name: "Dining", icon: null, is_system: true };

function expense(overrides: Partial<TransactionRow> = {}): TransactionRow {
  return {
    id: "txn-1",
    user_id: "u1",
    account_id: "acc-1",
    type: "expense",
    amount_minor: 45000,
    currency: "INR",
    category_id: "cat-1",
    merchant: "Swiggy",
    item_name: null,
    description: null,
    occurred_at: "2026-08-25",
    status: "posted",
    transfer_pair_id: null,
    goal_id: null,
    bill_prediction_id: null,
    plan_id: null,
    plan_item_id: null,
    merchant_identity_id: null,
    created_at: "2026-08-25T00:00:00Z",
    updated_at: "2026-08-25T00:00:00Z",
    ...overrides,
  };
}

describe("<TransactionList> — empty state", () => {
  it("has no axe violations", async () => {
    const { container } = render(
      <TransactionList initialTransactions={[]} initialNextCursor={null} accounts={[account]} allAccounts={[account]} categories={[category]} masked={false} />,
    );
    expect(await axe(container)).toHaveNoViolations();
  });

  it("shows an honest empty state, not fabricated transactions", () => {
    render(<TransactionList initialTransactions={[]} initialNextCursor={null} accounts={[account]} allAccounts={[account]} categories={[category]} masked={false} />);
    expect(screen.getByText(/no transactions yet/i)).toBeInTheDocument();
  });
});

describe("<TransactionList> — populated", () => {
  it("has no axe violations", async () => {
    const { container } = render(
      <TransactionList initialTransactions={[expense()]} initialNextCursor={null} accounts={[account]} allAccounts={[account]} categories={[category]} masked={false} />,
    );
    expect(await axe(container)).toHaveNoViolations();
  });

  it("gives each clickable row a real, spaced accessible name (not raw concatenated text content)", () => {
    render(<TransactionList initialTransactions={[expense()]} initialNextCursor={null} accounts={[account]} allAccounts={[account]} categories={[category]} masked={false} />);
    expect(screen.getByRole("button", { name: "Swiggy, Dining, HDFC Bank · Bank, ₹450.00" })).toBeInTheDocument();
  });

  it("masks the accessible name's amount too, not just the visible figure", () => {
    render(<TransactionList initialTransactions={[expense()]} initialNextCursor={null} accounts={[account]} allAccounts={[account]} categories={[category]} masked />);
    expect(screen.getByRole("button", { name: "Swiggy, Dining, HDFC Bank · Bank, amount hidden" })).toBeInTheDocument();
  });

  it("excludes a transfer from the day's income/expense subtotal (invariant #4)", () => {
    const transferLeg = expense({
      id: "txn-2",
      type: "transfer",
      category_id: null,
      merchant: null,
      description: "Transfer to Cash",
      amount_minor: 100000,
    });
    render(
      <TransactionList
        initialTransactions={[expense(), transferLeg]}
        initialNextCursor={null}
        accounts={[account]}
        allAccounts={[account]}
        categories={[category]}
        masked={false}
      />,
    );
    // Net for the day is just the expense (-450), not affected by the 1000 transfer.
    expect(screen.getByLabelText(/net total/i)).toHaveTextContent("₹450.00");
  });

  it("opens the transaction detail dialog on row click", async () => {
    const user = userEvent.setup();
    render(<TransactionList initialTransactions={[expense()]} initialNextCursor={null} accounts={[account]} allAccounts={[account]} categories={[category]} masked={false} />);
    await user.click(screen.getByRole("button", { name: /Swiggy/ }));
    const dialog = screen.getByRole("dialog");
    expect(dialog).toBeInTheDocument();
    expect(within(dialog).getByText("₹450.00")).toBeInTheDocument();
  });

  it.each(["expense", "income"] as const)("preserves a historical %s logo from list to detail and reopen", async (type) => {
    const transaction = expense({ type, merchant: "District", item_name: "Mr. Bhaaarath | PVR Aerohub", occurred_at: "2024-03-15" });
    const logo = "https://example.com/district.png";
    render(<TransactionList initialTransactions={[transaction]} initialNextCursor={null} initialMerchantById={{ [transaction.id]: { canonical_name: "District", logo_url: logo } }} accounts={[account]} allAccounts={[account]} categories={[category]} masked={false} />);
    expect(screen.getByRole("img", { name: "District" })).toHaveAttribute("src", logo);
    const row = screen.getByRole("button", { name: /Mr. Bhaaarath/ });
    await userEvent.click(row);
    expect(within(screen.getByRole("dialog")).getByRole("img", { name: "District" })).toHaveAttribute("src", logo);
    await userEvent.keyboard("{Escape}");
    await userEvent.click(row);
    expect(within(screen.getByRole("dialog")).getByRole("img", { name: "District" })).toHaveAttribute("src", logo);
  });

  it("opens the Add transaction sheet from the header button", async () => {
    const user = userEvent.setup();
    render(<TransactionList initialTransactions={[]} initialNextCursor={null} accounts={[account]} allAccounts={[account]} categories={[category]} masked={false} />);
    await user.click(screen.getByRole("button", { name: "+ Add" }));
    expect(screen.getByRole("heading", { name: "Add transaction" })).toBeInTheDocument();
  });

  it("links to the standalone Import screen (Phase 15), additive alongside + Add, not replacing it", () => {
    render(<TransactionList initialTransactions={[]} initialNextCursor={null} accounts={[account]} allAccounts={[account]} categories={[category]} masked={false} />);
    expect(screen.getByRole("link", { name: "Import statement" })).toHaveAttribute("href", "/cash-flow/import");
    expect(screen.getByRole("button", { name: "+ Add" })).toBeInTheDocument();
  });
});

describe("<TransactionList> — server-side search + filters", () => {
  it("keeps server search results and their detail logo identical", async () => {
    const { searchTransactionsAction } = await import("./actions");
    const transaction = expense({ id: "historical-search", merchant: "District", item_name: "Movie ticket", occurred_at: "2024-01-01" });
    const logo = "https://example.com/district.png";
    vi.mocked(searchTransactionsAction).mockResolvedValueOnce({
      transactions: [transaction], nextCursor: null, smartSaveBySrcTxId: {},
      merchantById: { [transaction.id]: { canonical_name: "District", logo_url: logo } },
      itemSummaryById: {},
    });
    render(<TransactionList initialTransactions={[]} initialNextCursor={null} accounts={[account]} allAccounts={[account]} categories={[category]} masked={false} />);
    await userEvent.type(screen.getByLabelText("Search transactions"), "District");
    const row = await screen.findByRole("button", { name: /Movie ticket/ });
    expect(within(row).getByRole("img", { name: "District" })).toHaveAttribute("src", logo);
    await userEvent.click(row);
    expect(within(screen.getByRole("dialog")).getByRole("img", { name: "District" })).toHaveAttribute("src", logo);
  });

  it("renders the Search field and the Category / Account filter dropdowns", () => {
    render(<TransactionList initialTransactions={[]} initialNextCursor={null} accounts={[account]} allAccounts={[account]} categories={[category]} masked={false} />);
    expect(screen.getByLabelText("Search transactions")).toBeInTheDocument();
    expect(screen.getByLabelText("Filter by category")).toBeInTheDocument();
    expect(screen.getByLabelText("Filter by account")).toBeInTheDocument();
  });

  it("shows the ⋯LAST4 suffix in the account filter when the account has identity fields, and the bare name when it does not", async () => {
    const user = userEvent.setup();
    const accountWithIdentity: AccountRow = { ...account, id: "acc-2", name: "ICICI Bank", institution: "ICICI", last4: "4321" };
    render(
      <TransactionList
        initialTransactions={[]}
        initialNextCursor={null}
        accounts={[account, accountWithIdentity]}
        allAccounts={[account, accountWithIdentity]}
        categories={[category]}
        masked={false}
      />,
    );
    await user.click(screen.getByLabelText("Filter by account"));
    expect(await screen.findByRole("option", { name: "HDFC Bank" })).toBeInTheDocument();
    expect(screen.getByRole("option", { name: "ICICI Bank (•••• 4321)" })).toBeInTheDocument();
  });

  it("typing a text query triggers a debounced server search with the typed text (not a client-side filter)", async () => {
    const { searchTransactionsAction } = await import("./actions");
    vi.mocked(searchTransactionsAction).mockClear();
    const user = userEvent.setup();
    render(<TransactionList initialTransactions={[expense()]} initialNextCursor={null} accounts={[account]} allAccounts={[account]} categories={[category]} masked={false} />);
    await user.type(screen.getByLabelText("Search transactions"), "amazon");
    // After the 250ms debounce the server action should have fired with the current search text.
    await vi.waitFor(() => {
      const last = vi.mocked(searchTransactionsAction).mock.calls.at(-1)?.[0];
      expect(last).toMatchObject({ search: "amazon" });
    }, { timeout: 1500 });
  });

  it("surfaces old historical transactions returned by the server (no 'current month' bound)", async () => {
    const { searchTransactionsAction } = await import("./actions");
    vi.mocked(searchTransactionsAction).mockResolvedValueOnce({
      transactions: [
        expense({ id: "txn-2024", merchant: "Netflix", occurred_at: "2024-03-15" }),
        expense({ id: "txn-2026", merchant: "Netflix", occurred_at: "2026-09-20" }),
      ],
      nextCursor: null,
      smartSaveBySrcTxId: {},
      merchantById: {},
      itemSummaryById: {},
    });
    const user = userEvent.setup();
    render(<TransactionList initialTransactions={[expense()]} initialNextCursor={null} accounts={[account]} allAccounts={[account]} categories={[category]} masked={false} />);
    await user.type(screen.getByLabelText("Search transactions"), "netflix");
    await screen.findAllByText("Netflix", {}, { timeout: 1500 });
    // Both the 2024 and 2026 rows render in the same list view.
    expect(screen.getAllByText("Netflix").length).toBeGreaterThanOrEqual(2);
  });

  it("Load more appends the next page without resetting the first page", async () => {
    const { searchTransactionsAction } = await import("./actions");
    vi.mocked(searchTransactionsAction).mockReset();
    const user = userEvent.setup();
    render(
      <TransactionList
        initialTransactions={[expense({ id: "txn-a", merchant: "Amazon A" })]}
        initialNextCursor={{ occurredAt: "2026-01-05", id: "txn-a" }}
        accounts={[account]}
        allAccounts={[account]}
        categories={[category]}
        masked={false}
      />,
    );
    vi.mocked(searchTransactionsAction).mockResolvedValueOnce({
      transactions: [expense({ id: "txn-b", merchant: "Amazon B" })],
      nextCursor: null,
      smartSaveBySrcTxId: {},
      merchantById: {},
      itemSummaryById: {},
    });
    await user.click(screen.getByRole("button", { name: /load more/i }));
    await screen.findByText("Amazon B");
    expect(screen.getByText("Amazon A")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /load more/i })).not.toBeInTheDocument();
  });

  it("Clear button resets all filters and query to their defaults", async () => {
    const user = userEvent.setup();
    render(<TransactionList initialTransactions={[expense()]} initialNextCursor={null} accounts={[account]} allAccounts={[account]} categories={[category]} masked={false} />);
    await user.type(screen.getByLabelText("Search transactions"), "netflix");
    expect(await screen.findByRole("button", { name: /clear/i })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /clear/i }));
    expect(screen.getByLabelText("Search transactions")).toHaveValue("");
  });

  it("empty-state message with Clear filters appears when a filtered search returns nothing", async () => {
    const { searchTransactionsAction } = await import("./actions");
    vi.mocked(searchTransactionsAction).mockResolvedValueOnce({ transactions: [], nextCursor: null, smartSaveBySrcTxId: {}, merchantById: {}, itemSummaryById: {} });
    const user = userEvent.setup();
    render(<TransactionList initialTransactions={[expense()]} initialNextCursor={null} accounts={[account]} allAccounts={[account]} categories={[category]} masked={false} />);
    await user.type(screen.getByLabelText("Search transactions"), "nothingmatches");
    await screen.findByText(/no transactions match the current search and filters/i, {}, { timeout: 1500 });
    // One Clear button lives in the toolbar; the other is the empty-state action.
    expect(screen.getAllByRole("button", { name: /clear filters/i }).length).toBeGreaterThanOrEqual(1);
  });

  it("renders the Type filter dropdown and date range inputs", () => {
    render(<TransactionList initialTransactions={[]} initialNextCursor={null} accounts={[account]} allAccounts={[account]} categories={[category]} masked={false} />);
    expect(screen.getByLabelText("Filter by type")).toBeInTheDocument();
    expect(screen.getByLabelText("From date")).toBeInTheDocument();
    expect(screen.getByLabelText("To date")).toBeInTheDocument();
  });

  it("selecting a type filter passes type to searchTransactionsAction", async () => {
    const { searchTransactionsAction } = await import("./actions");
    vi.mocked(searchTransactionsAction).mockClear();
    const user = userEvent.setup();
    render(<TransactionList initialTransactions={[expense()]} initialNextCursor={null} accounts={[account]} allAccounts={[account]} categories={[category]} masked={false} />);
    await user.click(screen.getByLabelText("Filter by type"));
    await user.click(await screen.findByRole("option", { name: "Income" }));
    await vi.waitFor(() => {
      const last = vi.mocked(searchTransactionsAction).mock.calls.at(-1)?.[0];
      expect(last).toMatchObject({ type: "income" });
    }, { timeout: 1500 });
  });

  it("setting a From date passes occurredFrom to searchTransactionsAction", async () => {
    const { searchTransactionsAction } = await import("./actions");
    vi.mocked(searchTransactionsAction).mockClear();
    render(<TransactionList initialTransactions={[expense()]} initialNextCursor={null} accounts={[account]} allAccounts={[account]} categories={[category]} masked={false} />);
    fireEvent.change(screen.getByLabelText("From date"), { target: { value: "2024-01-01" } });
    await vi.waitFor(() => {
      const last = vi.mocked(searchTransactionsAction).mock.calls.at(-1)?.[0];
      expect(last).toMatchObject({ occurredFrom: "2024-01-01" });
    }, { timeout: 1500 });
  });

  it("setting a To date passes occurredTo to searchTransactionsAction", async () => {
    const { searchTransactionsAction } = await import("./actions");
    vi.mocked(searchTransactionsAction).mockClear();
    render(<TransactionList initialTransactions={[expense()]} initialNextCursor={null} accounts={[account]} allAccounts={[account]} categories={[category]} masked={false} />);
    fireEvent.change(screen.getByLabelText("To date"), { target: { value: "2024-12-31" } });
    await vi.waitFor(() => {
      const last = vi.mocked(searchTransactionsAction).mock.calls.at(-1)?.[0];
      expect(last).toMatchObject({ occurredTo: "2024-12-31" });
    }, { timeout: 1500 });
  });

  it("Clear resets type and date filters", async () => {
    const user = userEvent.setup();
    render(<TransactionList initialTransactions={[expense()]} initialNextCursor={null} accounts={[account]} allAccounts={[account]} categories={[category]} masked={false} />);
    // activate a type filter to show the Clear button
    await user.click(screen.getByLabelText("Filter by type"));
    await user.click(await screen.findByRole("option", { name: "Expenses" }));
    fireEvent.change(screen.getByLabelText("From date"), { target: { value: "2024-01-01" } });
    const [clearBtn] = await screen.findAllByRole("button", { name: "Clear filters" });
    await user.click(clearBtn);
    expect(screen.getByLabelText("From date")).toHaveValue("");
  });

  it("type + date count toward the mobile Filters active badge", async () => {
    const user = userEvent.setup();
    render(<TransactionList initialTransactions={[expense()]} initialNextCursor={null} accounts={[account]} allAccounts={[account]} categories={[category]} masked={false} />);
    await user.click(screen.getByLabelText("Filter by type"));
    await user.click(await screen.findByRole("option", { name: "Transfers" }));
    expect(await screen.findByRole("button", { name: /filters \(1 active\)/i })).toBeInTheDocument();
    // Adding a date range counts as one more active filter
    fireEvent.change(screen.getByLabelText("From date"), { target: { value: "2024-01-01" } });
    expect(await screen.findByRole("button", { name: /filters \(2 active\)/i })).toBeInTheDocument();
  });

  it("mobile Filters button renders alongside the desktop inline filters so both viewports are supported in one DOM", () => {
    render(
      <TransactionList
        initialTransactions={[expense()]}
        initialNextCursor={null}
        accounts={[account]}
        allAccounts={[account]}
        categories={[category]}
        masked={false}
      />,
    );
    // Mobile branch exposes a labelled Filters button; desktop branch
    // exposes the same two Select dropdowns. Both exist in the rendered
    // DOM; CSS hides whichever branch doesn't match the viewport.
    expect(screen.getByRole("button", { name: /^filters$/i })).toBeInTheDocument();
    expect(screen.getByLabelText("Filter by category")).toBeInTheDocument();
    expect(screen.getByLabelText("Filter by account")).toBeInTheDocument();
  });

  it("mobile Filters button shows a count badge when a category or account filter is active", async () => {
    const user = userEvent.setup();
    render(
      <TransactionList
        initialTransactions={[expense()]}
        initialNextCursor={null}
        accounts={[account]}
        allAccounts={[account]}
        categories={[category]}
        masked={false}
      />,
    );
    // Change the desktop Category select; the mobile button should reflect the active count via its aria-label.
    await user.click(screen.getByLabelText("Filter by category"));
    await user.click(await screen.findByRole("option", { name: "Dining" }));
    expect(screen.getByRole("button", { name: /filters \(1 active\)/i })).toBeInTheDocument();
  });
});

// --- DE08-B-7: from=review navigation ---

describe("TransactionList — fromReview navigation", () => {
  beforeEach(() => {
    back.mockClear();
  });

  const baseProps = {
    initialTransactions: [],
    initialNextCursor: null,
    accounts: [account],
    allAccounts: [account],
    categories: [category],
    masked: false,
  };

  it("shows 'Back to Gmail review' button when fromReview is true (DE08-B-7)", () => {
    render(<TransactionList {...baseProps} fromReview />);
    expect(screen.getByRole("button", { name: /back to gmail review/i })).toBeInTheDocument();
  });

  it("does not show 'Back to Gmail review' button when fromReview is absent (DE08-B-7)", () => {
    render(<TransactionList {...baseProps} />);
    expect(screen.queryByRole("button", { name: /back to gmail review/i })).not.toBeInTheDocument();
  });

  it("'Back to Gmail review' calls router.back() — no open redirect (DE08-B-7)", async () => {
    const user = userEvent.setup();
    render(<TransactionList {...baseProps} fromReview />);
    await user.click(screen.getByRole("button", { name: /back to gmail review/i }));
    expect(back).toHaveBeenCalledTimes(1);
  });

  it("'Back to Gmail review' button has accessible name and no aria-hidden (DE08-B-7)", () => {
    render(<TransactionList {...baseProps} fromReview />);
    const btn = screen.getByRole("button", { name: /back to gmail review/i });
    expect(btn).not.toHaveAttribute("aria-hidden", "true");
  });

  it("fromReview and highlightNotFound can coexist — both render (DE08-B-7)", () => {
    render(
      <TransactionList
        {...baseProps}
        fromReview
        initialHighlightId="txn-missing"
        initialHighlightTransaction={null}
      />,
    );
    expect(screen.getByRole("button", { name: /back to gmail review/i })).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent(/referenced entry could not be found/i);
  });

  it("passes accessibility audit with fromReview (DE08-B-7)", async () => {
    const { container } = render(<TransactionList {...baseProps} fromReview />);
    expect(await axe(container)).toHaveNoViolations();
  });
});
