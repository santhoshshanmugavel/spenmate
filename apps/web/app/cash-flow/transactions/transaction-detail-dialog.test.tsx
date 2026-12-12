import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { axe } from "jest-axe";
import { describe, expect, it, vi } from "vitest";
import type { AccountRow, CategoryRow, TransactionRow } from "@spencare/domain-application";
import { TransactionDetailDialog } from "./transaction-detail-dialog";
import { getMerchantForTransactionAction } from "./actions";

vi.mock("./actions", () => ({
  updateTransactionAction: vi.fn(async () => ({ ok: true, value: {} })),
  deleteTransactionAction: vi.fn(async () => ({ ok: true, value: undefined })),
  createTransactionAction: vi.fn(async () => ({ ok: true, value: {} })),
  getSmartSaveAllocationAction: vi.fn(async () => ({ allocation: null, excluded: false })),
  getMerchantForTransactionAction: vi.fn(async () => null),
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
};

const category: CategoryRow = { id: "cat-1", user_id: null, name: "Dining", icon: null, is_system: true };

const expenseTxn: TransactionRow = {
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
};

const transferLeg: TransactionRow = {
  ...expenseTxn,
  id: "txn-2",
  type: "transfer",
  category_id: null,
  merchant: null,
  description: "Transfer to Cash",
  transfer_pair_id: "txn-3",
};

describe("<TransactionDetailDialog> — accessibility and content", () => {
  it("has no axe violations", async () => {
    const { container } = render(
      <TransactionDetailDialog
        transaction={expenseTxn}
        account={account}
        category={category}
        accounts={[account]}
        categories={[category]}
        open
        onOpenChange={() => {}}
        onMutated={() => {}}
      />,
    );
    expect(await axe(container)).toHaveNoViolations();
  });

  it("shows Edit for an income/expense transaction", () => {
    render(
      <TransactionDetailDialog
        transaction={expenseTxn}
        account={account}
        category={category}
        accounts={[account]}
        categories={[category]}
        open
        onOpenChange={() => {}}
        onMutated={() => {}}
      />,
    );
    expect(screen.getByRole("button", { name: "Edit" })).toBeInTheDocument();
  });

  it("does NOT offer Edit for a transfer leg (api-architecture.md §5.1 scopes updateTransaction to income/expense)", () => {
    render(
      <TransactionDetailDialog
        transaction={transferLeg}
        accounts={[account]}
        categories={[category]}
        open
        onOpenChange={() => {}}
        onMutated={() => {}}
      />,
    );
    expect(screen.queryByRole("button", { name: "Edit" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Delete" })).toBeInTheDocument();
  });

  it("opens the Edit sheet from the detail dialog", async () => {
    const user = userEvent.setup();
    render(
      <TransactionDetailDialog
        transaction={expenseTxn}
        account={account}
        category={category}
        accounts={[account]}
        categories={[category]}
        open
        onOpenChange={() => {}}
        onMutated={() => {}}
      />,
    );
    await user.click(screen.getByRole("button", { name: "Edit" }));
    expect(screen.getByRole("heading", { name: "Edit transaction" })).toBeInTheDocument();
  });

  it("opens the delete confirmation from the detail dialog", async () => {
    const user = userEvent.setup();
    render(
      <TransactionDetailDialog
        transaction={expenseTxn}
        account={account}
        category={category}
        accounts={[account]}
        categories={[category]}
        open
        onOpenChange={() => {}}
        onMutated={() => {}}
      />,
    );
    await user.click(screen.getByRole("button", { name: "Delete" }));
    expect(screen.getByText(/delete this expense/i, { ignore: ".sr-only" })).toBeInTheDocument();
  });
});

describe("merchant display consistency", () => {
  const district = { canonical_name: "District", logo_url: "https://example.com/district.png" };
  const props = { accounts: [account], categories: [category], open: true, onOpenChange: () => {}, onMutated: () => {} };

  it.each(["expense", "income"] as const)("uses the supplied row logo immediately for historical %s", (type) => {
    vi.mocked(getMerchantForTransactionAction).mockClear();
    render(<TransactionDetailDialog {...props} transaction={{ ...expenseTxn, type, merchant: "DISTRICT", item_name: "Mr. Bhaaarath | PVR Aerohub" }} merchantDisplay={district} />);
    expect(screen.getByRole("img", { name: "District" })).toHaveAttribute("src", district.logo_url);
    expect(getMerchantForTransactionAction).not.toHaveBeenCalled();
  });

  it("resolves unlinked historical transactions from other entry points by transaction ID", async () => {
    vi.mocked(getMerchantForTransactionAction).mockResolvedValueOnce(district);
    render(<TransactionDetailDialog {...props} transaction={expenseTxn} />);
    expect(await screen.findByRole("img", { name: "District" })).toHaveAttribute("src", district.logo_url);
    expect(getMerchantForTransactionAction).toHaveBeenCalledWith(expenseTxn.id);
  });

  it("does not leak a previous transaction's logo during a slow response", async () => {
    let resolveOld!: (value: typeof district) => void;
    vi.mocked(getMerchantForTransactionAction).mockImplementationOnce(() => new Promise(resolve => { resolveOld = resolve; }));
    vi.mocked(getMerchantForTransactionAction).mockResolvedValueOnce(null);
    const { rerender } = render(<TransactionDetailDialog {...props} transaction={expenseTxn} />);
    rerender(<TransactionDetailDialog {...props} transaction={{ ...expenseTxn, id: "other", merchant: "Unknown shop" }} />);
    resolveOld(district);
    await waitFor(() => expect(screen.queryByRole("img")).toBeNull());
    expect(screen.getByRole("heading", { name: "Unknown shop" })).toBeInTheDocument();
  });

  it("passes the same historical merchant logo into editing without changing its identity", async () => {
    render(<TransactionDetailDialog {...props} transaction={{ ...expenseTxn, merchant: "District" }} merchantDisplay={district} />);
    await userEvent.click(screen.getByRole("button", { name: "Edit" }));
    expect(screen.getByRole("img", { name: "District" })).toHaveAttribute("src", district.logo_url);
    expect(screen.getByRole("combobox", { name: /merchant/i })).toHaveValue("District");
  });
});
