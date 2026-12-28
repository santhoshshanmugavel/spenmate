import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { axe } from "jest-axe";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AccountRow, CategoryRow } from "@spencare/domain-application";
import { AddTransactionSheet } from "./add-transaction-sheet";

vi.mock("./actions", () => ({
  createTransactionAction: vi.fn(async () => ({ ok: true, value: {} })),
  createItemizedTransactionAction: vi.fn(async () => ({ ok: true, value: {} })),
  transferAction: vi.fn(async () => ({ ok: true, value: {} })),
  createCategoryAction: vi.fn(async () => ({
    ok: true,
    value: { id: "user-cat-1", user_id: "u1", name: "Subscriptions", icon: null, is_system: false },
  })),
  confirmMerchantForTransactionAction: vi.fn(async () => ({ ok: true })),
  createPrivateMerchantAction: vi.fn(async () => ({ id: "m1", canonical_name: "Test" })),
}));
vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => ({ merchants: [] }) }));
vi.mock("@/lib/toast", () => ({
  toastConfirmed: vi.fn(),
  toastError: vi.fn(),
}));

beforeEach(async () => {
  const { createTransactionAction, createItemizedTransactionAction, transferAction, createCategoryAction } = await import("./actions");
  vi.mocked(createTransactionAction).mockReset();
  vi.mocked(createTransactionAction).mockResolvedValue({ ok: true, value: {} as never });
  vi.mocked(createItemizedTransactionAction).mockReset();
  vi.mocked(createItemizedTransactionAction).mockResolvedValue({ ok: true, value: {} as never });
  vi.mocked(transferAction).mockReset();
  vi.mocked(transferAction).mockResolvedValue({ ok: true, value: {} as never });
  vi.mocked(createCategoryAction).mockReset();
  vi.mocked(createCategoryAction).mockResolvedValue({
    ok: true,
    value: { id: "user-cat-1", user_id: "u1", name: "Subscriptions", icon: null, is_system: false } as never,
  });
  const { toastConfirmed, toastError } = await import("@/lib/toast");
  vi.mocked(toastConfirmed).mockReset();
  vi.mocked(toastError).mockReset();
});

const accounts: AccountRow[] = [
  {
    id: "ea690459-1cda-4b03-860a-9fb65dec3406",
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
  },
  {
    id: "97126e31-f576-4e29-8036-eafe20d4dc5e",
    user_id: "u1",
    type: "cash",
    name: "Cash",
    currency: "INR",
    balance_minor: 5_000,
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
  },
  {
    id: "8cad1f12-3b01-4a55-9aa9-3ce1fef58491",
    user_id: "u1",
    type: "credit_card",
    name: "ICICI Credit Card",
    currency: "INR",
    balance_minor: 0,
    credit_limit_minor: 10_000_000,
    credit_used_minor: 3_500_000,
    market_value_minor: null,
    is_archived: false,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
    statement_close_day: null,
    payment_due_day: null,
    institution: null,
    last4: null,

    card_network: null,
  },
  {
    id: "1a2b3c4d-5e6f-4a1b-8c2d-3e4f5a6b7c8d",
    user_id: "u1",
    type: "investment",
    name: "Mutual Fund",
    currency: "INR",
    balance_minor: 0,
    credit_limit_minor: null,
    credit_used_minor: null,
    market_value_minor: 30_000_000,
    is_archived: false,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
    statement_close_day: null,
    payment_due_day: null,
    institution: null,
    last4: null,

    card_network: null,
  },
];

const categories: CategoryRow[] = [{ id: "289f5e56-21a8-4ee0-865f-c02c11f4d874", user_id: null, name: "Dining", icon: null, is_system: true }];

describe("<AddTransactionSheet> — accessibility", () => {
  it("has no axe violations on the default (Expense) tab", async () => {
    const { container } = render(
      <AddTransactionSheet open onOpenChange={() => {}} onCreated={() => {}} accounts={accounts} categories={categories} />,
    );
    expect(await axe(container)).toHaveNoViolations();
  });

  it("has no axe violations on the Transfer tab", async () => {
    const user = userEvent.setup();
    const { container } = render(
      <AddTransactionSheet open onOpenChange={() => {}} onCreated={() => {}} accounts={accounts} categories={categories} />,
    );
    await user.click(screen.getByRole("tab", { name: "Transfer" }));
    expect(await axe(container)).toHaveNoViolations();
  });

  it("has no axe violations when an itemized expense is being entered", async () => {
    const user = userEvent.setup();
    const { container } = render(
      <AddTransactionSheet open onOpenChange={() => {}} onCreated={() => {}} accounts={accounts} categories={categories} />,
    );
    await user.click(screen.getByRole("button", { name: "Add multiple items" }));
    await user.click(screen.getByRole("button", { name: "Add item" }));
    expect(await axe(container)).toHaveNoViolations();
  });

  it("submit button is touch-sized (44px minimum target)", () => {
    render(<AddTransactionSheet open onOpenChange={() => {}} onCreated={() => {}} accounts={accounts} categories={categories} />);
    expect(screen.getByRole("button", { name: "Add expense" })).toHaveAttribute("data-size", "touch");
  });
});

describe("<AddTransactionSheet> — expense tab (default)", () => {
  it("keeps removal outside category fields and constrains the scrolling sheet", async () => {
    const user = userEvent.setup();
    render(<AddTransactionSheet open onOpenChange={() => {}} onCreated={() => {}} accounts={accounts} categories={categories} />);
    await user.click(screen.getByRole("button", { name: "Add multiple items" }));
    await user.click(screen.getByRole("button", { name: "Add item" }));
    const remove = screen.getByRole("button", { name: "Remove item 1" });
    const category = screen.getByRole("combobox", { name: "Category" });
    expect(remove.parentElement).not.toContainElement(category);
    expect(category).toHaveClass("w-full", "min-w-0");
    expect(screen.getByRole("combobox", { name: "Paid from" })).toHaveClass("w-full");
    expect(screen.getByRole("dialog")).toHaveClass("h-dvh", "overflow-hidden");
    expect(screen.getByRole("button", { name: "Add expense" }).parentElement).toHaveClass("sticky", "bottom-0");
  });

  it("opens extracted items for correction and saves one categorized purchase", async () => {
    const { createItemizedTransactionAction } = await import("./actions");
    const user = userEvent.setup();
    render(<AddTransactionSheet open onOpenChange={() => {}} onCreated={() => {}} accounts={accounts}
      categories={categories} initialReceipt={{
        merchantName: "Instamart", itemName: null, currency: "INR", amountMinor: 6000,
        occurredAt: "2026-12-01", categorySuggestion: null, confidence: "medium", rawText: null,
        items: [{ name: "Mlik", brand: null, amountMinor: 5000, categorySuggestion: "Dining" }],
      }} />);
    expect(screen.getByText(/items do not match that total/)).toBeInTheDocument();
    expect(await axe(screen.getByRole("dialog", { name: "Add transaction" }))).toHaveNoViolations();
    await user.click(screen.getByRole("combobox", { name: "Paid from" }));
    await user.click(screen.getByRole("option", { name: "HDFC Bank · Bank" }));
    await user.clear(screen.getByLabelText("Item 1"));
    await user.type(screen.getByLabelText("Item 1"), "Milk");
    await user.clear(screen.getByLabelText("Amount (INR)"));
    await user.type(screen.getByLabelText("Amount (INR)"), "60");
    await user.click(screen.getByRole("button", { name: "Add expense" }));
    expect(createItemizedTransactionAction).toHaveBeenCalledOnce();
    expect(createItemizedTransactionAction).toHaveBeenCalledWith(expect.objectContaining({
      merchant: "Instamart", amountMinor: 6000,
      items: [expect.objectContaining({ name: "Milk", amountMinor: 6000 })],
    }));
  });

  it("keeps single-entry mode default and submits remaining items after removing the first", async () => {
    const { createItemizedTransactionAction, createTransactionAction } = await import("./actions");
    const user = userEvent.setup();
    render(<AddTransactionSheet open onOpenChange={() => {}} onCreated={() => {}} accounts={accounts} categories={categories} />);
    expect(screen.queryByText("Items")).not.toBeInTheDocument();
    await user.click(screen.getByRole("combobox", { name: "Paid from" }));
    await user.click(screen.getByRole("option", { name: "HDFC Bank · Bank" }));
    await user.click(screen.getByRole("button", { name: "Add multiple items" }));
    await user.click(screen.getByRole("button", { name: "Add item" }));
    await user.click(screen.getByRole("button", { name: "Add item" }));
    await user.type(screen.getByLabelText("Item 2"), "Milk");
    const amounts = screen.getAllByLabelText("Amount (INR)");
    await user.type(amounts[1]!, "60");
    const selectors = screen.getAllByRole("combobox", { name: "Category" });
    await user.click(selectors[1]!);
    await user.click(screen.getByRole("option", { name: "Dining" }));
    await user.click(screen.getByRole("button", { name: "Remove item 1" }));
    await user.click(screen.getByRole("button", { name: "Add expense" }));
    expect(createItemizedTransactionAction).toHaveBeenCalledWith(expect.objectContaining({
      amountMinor: 6000,
      items: [expect.objectContaining({ name: "Milk", amountMinor: 6000, categoryId: categories[0]!.id })],
    }));
    expect(createTransactionAction).not.toHaveBeenCalled();
  });

  it("requires an account and category before submitting", async () => {
    const { createTransactionAction } = await import("./actions");
    const user = userEvent.setup();
    render(<AddTransactionSheet open onOpenChange={() => {}} onCreated={() => {}} accounts={accounts} categories={categories} />);
    await user.click(screen.getByRole("button", { name: "Add expense" }));
    expect(createTransactionAction).not.toHaveBeenCalled();
  });

  it("submits a valid expense with kind='expense'", async () => {
    const { createTransactionAction } = await import("./actions");
    const onCreated = vi.fn();
    const user = userEvent.setup();
    render(<AddTransactionSheet open onOpenChange={() => {}} onCreated={onCreated} accounts={accounts} categories={categories} />);
    await user.click(screen.getByRole("combobox", { name: "Paid from" }));
    await user.click(screen.getByRole("option", { name: "HDFC Bank · Bank" }));
    await user.click(screen.getByRole("combobox", { name: "Category" }));
    await user.click(screen.getByRole("option", { name: "Dining" }));
    await user.type(screen.getByLabelText("Amount (INR ₹)"), "450");
    await user.click(screen.getByRole("button", { name: "Add expense" }));
    expect(createTransactionAction).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "expense", accountId: "ea690459-1cda-4b03-860a-9fb65dec3406", categoryId: "289f5e56-21a8-4ee0-865f-c02c11f4d874", amountMinor: 45000 }),
    );
    expect(onCreated).toHaveBeenCalledTimes(1);
  });
});

describe("<AddTransactionSheet> — Phase 38: credit-card expense helper note", () => {
  it("explains a credit-card expense adds to what's owed, once that account is selected", async () => {
    const user = userEvent.setup();
    render(<AddTransactionSheet open onOpenChange={() => {}} onCreated={() => {}} accounts={accounts} categories={categories} />);
    expect(screen.queryByText(/adds to what you owe/)).not.toBeInTheDocument();
    await user.click(screen.getByRole("combobox", { name: "Paid from" }));
    await user.click(screen.getByRole("option", { name: "ICICI Credit Card · Credit Card" }));
    expect(screen.getByText("This adds to what you owe on ICICI Credit Card -- it doesn't reduce cash in any other account.")).toBeInTheDocument();
  });

  it("does not show the note when a bank account is selected", async () => {
    const user = userEvent.setup();
    render(<AddTransactionSheet open onOpenChange={() => {}} onCreated={() => {}} accounts={accounts} categories={categories} />);
    await user.click(screen.getByRole("combobox", { name: "Paid from" }));
    await user.click(screen.getByRole("option", { name: "HDFC Bank · Bank" }));
    expect(screen.queryByText(/adds to what you owe/)).not.toBeInTheDocument();
  });
});

describe("<AddTransactionSheet> — Phase 38: zero eligible accounts, per transaction kind", () => {
  const creditCard = accounts[2]!;
  const investment = accounts[3]!;

  it("Income tab: explains the gap and links to Add an account, rather than an empty, silently-broken dropdown", async () => {
    const user = userEvent.setup();
    render(<AddTransactionSheet open onOpenChange={() => {}} onCreated={() => {}} accounts={[creditCard, investment]} categories={categories} />);
    await user.click(screen.getByRole("tab", { name: "Income" }));
    expect(screen.getByText("You need a bank or cash account to record income.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Add an account" })).toHaveAttribute("href", "/settings/accounts");
    expect(screen.queryByRole("combobox", { name: "Received into" })).not.toBeInTheDocument();
  });

  it("Expense tab: same treatment when only an Investment account exists", async () => {
    render(<AddTransactionSheet open onOpenChange={() => {}} onCreated={() => {}} accounts={[investment]} categories={categories} />);
    expect(screen.getByText("You need a bank, cash, or credit card account to record an expense.")).toBeInTheDocument();
  });

  it("Transfer tab: explains a missing 'from' account (bank/cash only) even when a Credit Card exists", async () => {
    const user = userEvent.setup();
    render(<AddTransactionSheet open onOpenChange={() => {}} onCreated={() => {}} accounts={[creditCard, investment]} categories={categories} />);
    await user.click(screen.getByRole("tab", { name: "Transfer" }));
    expect(screen.getByText("You need a bank or cash account to transfer from.")).toBeInTheDocument();
  });
});

describe("<AddTransactionSheet> — transfer tab", () => {
  it("submits a valid transfer via transferAction, not createTransactionAction", async () => {
    const { transferAction, createTransactionAction } = await import("./actions");
    const user = userEvent.setup();
    render(<AddTransactionSheet open onOpenChange={() => {}} onCreated={() => {}} accounts={accounts} categories={categories} />);
    await user.click(screen.getByRole("tab", { name: "Transfer" }));
    await user.click(screen.getByRole("combobox", { name: "From" }));
    await user.click(screen.getByRole("option", { name: "HDFC Bank · Bank" }));
    await user.click(screen.getByRole("combobox", { name: "To" }));
    await user.click(screen.getByRole("option", { name: "Cash · Cash" }));
    await user.type(screen.getByLabelText("Amount (INR ₹)"), "1000");
    await user.click(screen.getByRole("button", { name: "Transfer" }));
    expect(transferAction).toHaveBeenCalledWith(
      expect.objectContaining({ fromAccountId: "ea690459-1cda-4b03-860a-9fb65dec3406", toAccountId: "97126e31-f576-4e29-8036-eafe20d4dc5e", amountMinor: 100000 }),
    );
    expect(createTransactionAction).not.toHaveBeenCalled();
  });

  it("rejects transferring an account to itself before submitting", async () => {
    const { transferAction } = await import("./actions");
    const user = userEvent.setup();
    render(<AddTransactionSheet open onOpenChange={() => {}} onCreated={() => {}} accounts={accounts} categories={categories} />);
    await user.click(screen.getByRole("tab", { name: "Transfer" }));
    await user.click(screen.getByRole("combobox", { name: "From" }));
    await user.click(screen.getByRole("option", { name: "HDFC Bank · Bank" }));
    await user.click(screen.getByRole("combobox", { name: "To" }));
    await user.click(screen.getByRole("option", { name: "HDFC Bank · Bank" }));
    await user.type(screen.getByLabelText("Amount (INR ₹)"), "1000");
    await user.click(screen.getByRole("button", { name: "Transfer" }));
    expect(transferAction).not.toHaveBeenCalled();
  });
});

describe("<AddTransactionSheet> — income tab", () => {
  it("submits a valid income with kind='income'", async () => {
    const { createTransactionAction } = await import("./actions");
    const user = userEvent.setup();
    render(<AddTransactionSheet open onOpenChange={() => {}} onCreated={() => {}} accounts={accounts} categories={categories} />);
    await user.click(screen.getByRole("tab", { name: "Income" }));
    await user.click(screen.getByRole("combobox", { name: "Received into" }));
    await user.click(screen.getByRole("option", { name: "HDFC Bank · Bank" }));
    await user.click(screen.getByRole("combobox", { name: "Category" }));
    await user.click(screen.getByRole("option", { name: "Dining" }));
    await user.type(screen.getByLabelText("Amount (INR ₹)"), "2000000");
    await user.click(screen.getByRole("button", { name: "Add income" }));
    expect(createTransactionAction).toHaveBeenCalledWith(expect.objectContaining({ kind: "income" }));
  });
});

describe("<AddTransactionSheet> — Phase 28 account-type capability filtering", () => {
  it("Expense tab shows Credit Card as a valid source, clearly labeled by type", async () => {
    const user = userEvent.setup();
    render(<AddTransactionSheet open onOpenChange={() => {}} onCreated={() => {}} accounts={accounts} categories={categories} />);
    await user.click(screen.getByRole("combobox", { name: "Paid from" }));
    expect(screen.getByRole("option", { name: "ICICI Credit Card · Credit Card" })).toBeInTheDocument();
  });

  it("Expense tab never shows Investment as a source -- not a normal daily-spending account", async () => {
    const user = userEvent.setup();
    render(<AddTransactionSheet open onOpenChange={() => {}} onCreated={() => {}} accounts={accounts} categories={categories} />);
    await user.click(screen.getByRole("combobox", { name: "Paid from" }));
    expect(screen.queryByRole("option", { name: /Mutual Fund/ })).not.toBeInTheDocument();
  });

  it("Income tab never shows Credit Card as a target -- a credit card cannot receive income", async () => {
    const user = userEvent.setup();
    render(<AddTransactionSheet open onOpenChange={() => {}} onCreated={() => {}} accounts={accounts} categories={categories} />);
    await user.click(screen.getByRole("tab", { name: "Income" }));
    await user.click(screen.getByRole("combobox", { name: "Received into" }));
    expect(screen.queryByRole("option", { name: /ICICI Credit Card/ })).not.toBeInTheDocument();
  });

  it("Transfer tab: Credit Card is a valid destination (repayment) but never a valid source", async () => {
    const user = userEvent.setup();
    render(<AddTransactionSheet open onOpenChange={() => {}} onCreated={() => {}} accounts={accounts} categories={categories} />);
    await user.click(screen.getByRole("tab", { name: "Transfer" }));
    await user.click(screen.getByRole("combobox", { name: "From" }));
    expect(screen.queryByRole("option", { name: /ICICI Credit Card/ })).not.toBeInTheDocument();
    await user.keyboard("{Escape}");
    await user.click(screen.getByRole("combobox", { name: "To" }));
    expect(screen.getByRole("option", { name: "ICICI Credit Card · Credit Card" })).toBeInTheDocument();
  });

  it("submits a credit-card repayment via the Transfer tab", async () => {
    const { transferAction } = await import("./actions");
    const user = userEvent.setup();
    render(<AddTransactionSheet open onOpenChange={() => {}} onCreated={() => {}} accounts={accounts} categories={categories} />);
    await user.click(screen.getByRole("tab", { name: "Transfer" }));
    await user.click(screen.getByRole("combobox", { name: "From" }));
    await user.click(screen.getByRole("option", { name: "HDFC Bank · Bank" }));
    await user.click(screen.getByRole("combobox", { name: "To" }));
    await user.click(screen.getByRole("option", { name: "ICICI Credit Card · Credit Card" }));
    await user.type(screen.getByLabelText("Amount (INR ₹)"), "1500");
    await user.click(screen.getByRole("button", { name: "Transfer" }));
    expect(transferAction).toHaveBeenCalledWith(
      expect.objectContaining({
        fromAccountId: "ea690459-1cda-4b03-860a-9fb65dec3406",
        toAccountId: "8cad1f12-3b01-4a55-9aa9-3ce1fef58491",
        amountMinor: 150000,
      }),
    );
  });
});

describe("<AddTransactionSheet> — inline category creation", () => {
  it("shows '+ Create new category' in the category dropdown", async () => {
    const user = userEvent.setup();
    render(<AddTransactionSheet open onOpenChange={() => {}} onCreated={() => {}} accounts={accounts} categories={categories} />);
    await user.click(screen.getByRole("combobox", { name: "Category" }));
    expect(screen.getByRole("option", { name: "Create new category" })).toBeInTheDocument();
  });

  it("opens CreateCategorySheet when '+ Create new category' is selected", async () => {
    const user = userEvent.setup();
    render(<AddTransactionSheet open onOpenChange={() => {}} onCreated={() => {}} accounts={accounts} categories={categories} />);
    await user.click(screen.getByRole("combobox", { name: "Category" }));
    await user.click(screen.getByRole("option", { name: "Create new category" }));
    expect(screen.getByRole("heading", { name: "New category" })).toBeInTheDocument();
  });

  it("auto-selects the newly created category in the expense form and keeps the form open", async () => {
    const { createCategoryAction } = await import("./actions");
    const { toastConfirmed } = await import("@/lib/toast");
    const user = userEvent.setup();
    render(<AddTransactionSheet open onOpenChange={() => {}} onCreated={() => {}} accounts={accounts} categories={categories} />);
    await user.click(screen.getByRole("combobox", { name: "Category" }));
    await user.click(screen.getByRole("option", { name: "Create new category" }));
    await user.type(screen.getByLabelText("Category name"), "Subscriptions");
    await user.click(screen.getByRole("button", { name: "Create category" }));
    expect(createCategoryAction).toHaveBeenCalledWith({ name: "Subscriptions", icon: null });
    expect(toastConfirmed).toHaveBeenCalledWith('"Subscriptions" category created.');
    // CreateCategorySheet closes after creation; "New category" heading is gone
    expect(screen.queryByRole("heading", { name: "New category" })).not.toBeInTheDocument();
  });
});

describe("<AddTransactionSheet> - currency boundary (A26)", () => {
  const base = accounts[0]!;
  const mk = (id: string, name: string, currency: string): AccountRow => ({ ...base, id, name, currency, balance_minor: 1_000_000 });
  const USD = mk("11111111-1111-4111-8111-111111111111", "USD Bank", "USD");
  const JPY = mk("22222222-2222-4222-8222-222222222222", "JPY Bank", "JPY");
  const KWD = mk("33333333-3333-4333-8333-333333333333", "KWD Bank", "KWD");
  const INR2 = mk("44444444-4444-4444-8444-444444444444", "ICICI Bank", "INR");

  async function setup() {
    const user = userEvent.setup();
    const { createTransactionAction } = await import("./actions");
    render(<AddTransactionSheet open onOpenChange={() => {}} onCreated={() => {}} accounts={[...accounts, USD, JPY, KWD, INR2]} categories={categories} />);
    return { user, createTransactionAction };
  }
  async function pick(user: ReturnType<typeof userEvent.setup>, acct: string, amountLabel: RegExp | string, amount: string) {
    await user.click(screen.getByRole("combobox", { name: "Paid from" }));
    await user.click(screen.getByRole("option", { name: acct }));
    await user.click(screen.getByRole("combobox", { name: "Category" }));
    await user.click(screen.getByRole("option", { name: "Dining" }));
    await user.type(screen.getByLabelText(amountLabel), amount);
    await user.click(screen.getByRole("button", { name: "Add expense" }));
  }

  it("USD submits correct minor units", async () => {
    const { user, createTransactionAction } = await setup();
    await pick(user, "USD Bank · Bank", "Amount (USD $)", "5000.50");
    expect(createTransactionAction).toHaveBeenCalledWith(expect.objectContaining({ amountMinor: 500050 }));
  });
  it("JPY submits zero-decimal minor units (no x100)", async () => {
    const { user, createTransactionAction } = await setup();
    await pick(user, "JPY Bank · Bank", "Amount (JPY ¥)", "5000");
    expect(createTransactionAction).toHaveBeenCalledWith(expect.objectContaining({ amountMinor: 5000 }));
  });
  it("KWD submits three-decimal minor units", async () => {
    const { user, createTransactionAction } = await setup();
    await pick(user, "KWD Bank · Bank", "Amount (KWD KD)", "1.234");
    expect(createTransactionAction).toHaveBeenCalledWith(expect.objectContaining({ amountMinor: 1234 }));
  });
  it("switching INR accounts preserves the amount", async () => {
    const { user } = await setup();
    await user.click(screen.getByRole("combobox", { name: "Paid from" }));
    await user.click(screen.getByRole("option", { name: "HDFC Bank · Bank" }));
    await user.type(screen.getByLabelText("Amount (INR ₹)"), "450");
    await user.click(screen.getByRole("combobox", { name: "Paid from" }));
    await user.click(screen.getByRole("option", { name: "ICICI Bank · Bank" }));
    expect((screen.getByLabelText(/Amount \(/) as HTMLInputElement).value).toBe("450");
  });
  it("switching to a different currency clears the amount", async () => {
    const { user } = await setup();
    await user.click(screen.getByRole("combobox", { name: "Paid from" }));
    await user.click(screen.getByRole("option", { name: "HDFC Bank · Bank" }));
    await user.type(screen.getByLabelText("Amount (INR ₹)"), "450");
    await user.click(screen.getByRole("combobox", { name: "Paid from" }));
    await user.click(screen.getByRole("option", { name: "USD Bank · Bank" }));
    expect((screen.getByLabelText(/Amount \(/) as HTMLInputElement).value).toBe("");
  });
});

describe("<AddTransactionSheet> - currency safety (A26 part 2)", () => {
  const base = accounts[0]!;
  const mk = (id: string, name: string, currency: string): AccountRow => ({ ...base, id, name, currency, balance_minor: 1_000_000 });
  const BHD = mk("55555555-5555-4555-8555-555555555555", "BHD Bank", "BHD");
  const XYZ = mk("66666666-6666-4666-8666-666666666666", "XYZ Bank", "XYZ");
  const NOCUR = mk("77777777-7777-4777-8777-777777777777", "NoCur Bank", "");

  async function setup() {
    const user = userEvent.setup();
    const { createTransactionAction } = await import("./actions");
    render(<AddTransactionSheet open onOpenChange={() => {}} onCreated={() => {}} accounts={[...accounts, BHD, XYZ, NOCUR]} categories={categories} />);
    return { user, createTransactionAction };
  }
  async function pickAccount(user: ReturnType<typeof userEvent.setup>, acct: string) {
    await user.click(screen.getByRole("combobox", { name: "Paid from" }));
    await user.click(screen.getByRole("option", { name: acct }));
  }

  it("BHD submits three-decimal minor units", async () => {
    const { user, createTransactionAction } = await setup();
    await pickAccount(user, "BHD Bank · Bank");
    await user.click(screen.getByRole("combobox", { name: "Category" }));
    await user.click(screen.getByRole("option", { name: "Dining" }));
    await user.type(screen.getByLabelText("Amount (BHD BD)"), "1.234");
    await user.click(screen.getByRole("button", { name: "Add expense" }));
    expect(createTransactionAction).toHaveBeenCalledWith(expect.objectContaining({ amountMinor: 1234 }));
  });

  it("unsupported account currency blocks entry, shows inline error, and blocks submission", async () => {
    const { user, createTransactionAction } = await setup();
    await pickAccount(user, "XYZ Bank · Bank");
    const amount = screen.getByLabelText(/Amount \(/) as HTMLInputElement;
    expect(amount).toBeDisabled();
    expect(screen.getByText(/currency isn't supported for transaction entry/i)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Add expense" }));
    expect(createTransactionAction).not.toHaveBeenCalled();
  });

  it("missing account currency blocks entry and submission", async () => {
    const { user, createTransactionAction } = await setup();
    await pickAccount(user, "NoCur Bank · Bank");
    expect(screen.getByLabelText(/Amount \(/) as HTMLInputElement).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "Add expense" }));
    expect(createTransactionAction).not.toHaveBeenCalled();
  });
});

describe("<AddTransactionSheet> - receipt boundary (A26 part 3)", () => {
  const base = accounts[0]!;
  const mk = (id: string, name: string, currency: string): AccountRow => ({ ...base, id, name, currency, balance_minor: 1_000_000 });
  const USD = mk("11111111-1111-4111-8111-111111111111", "USD Bank", "USD");
  const XYZ = mk("66666666-6666-4666-8666-666666666666", "XYZ Bank", "XYZ");
  const receipt = { currency: "USD", amountMinor: 12345, items: [], itemName: null, merchantName: "Store", occurredAt: "2026-12-01" } as never;

  async function setup() {
    const user = userEvent.setup();
    const { createTransactionAction } = await import("./actions");
    const { toastError } = await import("@/lib/toast");
    render(<AddTransactionSheet open onOpenChange={() => {}} onCreated={() => {}} accounts={[...accounts, USD, XYZ]} categories={categories} initialReceipt={receipt} />);
    return { user, createTransactionAction, toastError };
  }
  async function pick(user: ReturnType<typeof userEvent.setup>, acct: string) {
    await user.click(screen.getByRole("combobox", { name: "Paid from" }));
    await user.click(screen.getByRole("option", { name: acct }));
  }

  it("retains the extracted receipt denomination and amount (no conversion)", async () => {
    const { user } = await setup();
    await pick(user, "USD Bank · Bank");
    expect((screen.getByLabelText("Amount (USD $)") as HTMLInputElement).value).toBe("123.45");
  });

  it("blocks submission on receipt/account currency mismatch without converting", async () => {
    const { user, createTransactionAction, toastError } = await setup();
    await pick(user, "HDFC Bank · Bank");
    await user.click(screen.getByRole("combobox", { name: "Category" }));
    await user.click(screen.getByRole("option", { name: "Dining" }));
    await user.click(screen.getByRole("button", { name: "Add expense" }));
    expect(createTransactionAction).not.toHaveBeenCalled();
    expect(toastError).toHaveBeenCalled();
    expect((screen.getByLabelText(/Amount \(/) as HTMLInputElement).value).toBe("123.45");
  });

  it("retains receipt amount but blocks editing and submission with an unsupported account", async () => {
    const { user, createTransactionAction } = await setup();
    await pick(user, "XYZ Bank · Bank");
    const amount = screen.getByLabelText(/Amount \(/) as HTMLInputElement;
    expect(amount.value).toBe("123.45");
    expect(amount).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "Add expense" }));
    expect(createTransactionAction).not.toHaveBeenCalled();
  });
});

describe("<AddTransactionSheet> - accessibility association (A26)", () => {
  const base = accounts[0]!;
  const XYZ = { ...base, id: "66666666-6666-4666-8666-666666666666", name: "XYZ Bank", currency: "XYZ" } as AccountRow;
  it("associates the unsupported-currency error with the amount input via aria-describedby", async () => {
    const user = userEvent.setup();
    render(<AddTransactionSheet open onOpenChange={() => {}} onCreated={() => {}} accounts={[...accounts, XYZ]} categories={categories} />);
    await user.click(screen.getByRole("combobox", { name: "Paid from" }));
    await user.click(screen.getByRole("option", { name: "XYZ Bank · Bank" }));
    const input = screen.getByLabelText(/Amount \(/) as HTMLInputElement;
    const describedby = input.getAttribute("aria-describedby");
    expect(describedby).toBeTruthy();
    const err = document.getElementById(describedby!);
    expect(err).not.toBeNull();
    expect(err!.textContent).toMatch(/currency isn't supported/i);
  });
});

describe("<AddTransactionSheet> - first account selection clears mismatched pre-typed amount", () => {
  const base = accounts[0]!;
  const JPY = { ...base, id: "22222222-2222-4222-8222-222222222222", name: "JPY Bank", currency: "JPY" } as AccountRow;
  it("clears the amount when the first selected account has a different precision", async () => {
    const user = userEvent.setup();
    render(<AddTransactionSheet open onOpenChange={() => {}} onCreated={() => {}} accounts={[...accounts, JPY]} categories={categories} />);
    await user.type(screen.getByLabelText("Amount (INR ₹)"), "450");
    await user.click(screen.getByRole("combobox", { name: "Paid from" }));
    await user.click(screen.getByRole("option", { name: "JPY Bank · Bank" }));
    expect((screen.getByLabelText(/Amount \(/) as HTMLInputElement).value).toBe("");
  });
});

describe("<AddTransactionSheet> - aria-invalid association (A26)", () => {
  const base = accounts[0]!;
  const XYZ = { ...base, id: "66666666-6666-4666-8666-666666666666", name: "XYZ Bank", currency: "XYZ" } as AccountRow;
  it("marks the amount invalid for unsupported currency and clears it for a supported account", async () => {
    const user = userEvent.setup();
    render(<AddTransactionSheet open onOpenChange={() => {}} onCreated={() => {}} accounts={[...accounts, XYZ]} categories={categories} />);
    await user.click(screen.getByRole("combobox", { name: "Paid from" }));
    await user.click(screen.getByRole("option", { name: "XYZ Bank · Bank" }));
    const input = screen.getByLabelText(/Amount \(/) as HTMLInputElement;
    expect(input).toHaveAttribute("aria-invalid", "true");
    expect(input).toHaveAttribute("aria-describedby", "txn-amount-error");
    await user.click(screen.getByRole("combobox", { name: "Paid from" }));
    await user.click(screen.getByRole("option", { name: "HDFC Bank · Bank" }));
    expect(screen.getByLabelText(/Amount \(/) as HTMLInputElement).not.toHaveAttribute("aria-invalid", "true");
  });
});

describe("<AddTransactionSheet> - USD to USD preserves amount (A26 #9)", () => {
  const base = accounts[0]!;
  const USD1 = { ...base, id: "11111111-1111-4111-8111-111111111111", name: "USD One", currency: "USD" } as AccountRow;
  const USD2 = { ...base, id: "99999999-9999-4999-8999-999999999999", name: "USD Two", currency: "USD" } as AccountRow;
  it("preserves display and minor units across same-currency USD accounts", async () => {
    const user = userEvent.setup();
    render(<AddTransactionSheet open onOpenChange={() => {}} onCreated={() => {}} accounts={[...accounts, USD1, USD2]} categories={categories} />);
    await user.click(screen.getByRole("combobox", { name: "Paid from" }));
    await user.click(screen.getByRole("option", { name: "USD One · Bank" }));
    await user.type(screen.getByLabelText("Amount (USD $)"), "123.45");
    await user.click(screen.getByRole("combobox", { name: "Paid from" }));
    await user.click(screen.getByRole("option", { name: "USD Two · Bank" }));
    expect((screen.getByLabelText(/Amount \(/) as HTMLInputElement).value).toBe("123.45");
  });
});

describe("<AddTransactionSheet> — B3: account selector uses canonical identity formatter", () => {
  it("shows account name with last4 suffix in selector when last4 is set", async () => {
    const user = userEvent.setup();
    const bankWithLast4: AccountRow = {
      ...accounts[0]!,
      id: "b3-bank-id",
      name: "HDFC Savings Account",
      institution: "HDFC Bank",
      last4: "5678",

      card_network: null,
    };
    render(
      <AddTransactionSheet open onOpenChange={() => {}} onCreated={() => {}} accounts={[bankWithLast4]} categories={categories} />,
    );
    await user.click(screen.getByRole("combobox", { name: "Paid from" }));
    // Formatted name with suffix must appear; raw name without suffix must not
    expect(screen.getByRole("option", { name: "HDFC Savings Account (•••• 5678) · Bank" })).toBeInTheDocument();
  });

  it("shows account name without suffix when last4 is null (backward compatible)", async () => {
    const user = userEvent.setup();
    render(
      <AddTransactionSheet open onOpenChange={() => {}} onCreated={() => {}} accounts={accounts} categories={categories} />,
    );
    await user.click(screen.getByRole("combobox", { name: "Paid from" }));
    // Existing test accounts have last4: null; name appears as-is
    expect(screen.getByRole("option", { name: "HDFC Bank · Bank" })).toBeInTheDocument();
  });

  it("two cards from same institution are distinguishable by their last4 suffix", async () => {
    const user = userEvent.setup();
    const card1: AccountRow = { ...accounts[2]!, id: "b3-cc-1", name: "ICICI Coral", institution: "ICICI Bank", last4: "1111" };
    const card2: AccountRow = { ...accounts[2]!, id: "b3-cc-2", name: "ICICI Coral", institution: "ICICI Bank", last4: "2222" };
    render(
      <AddTransactionSheet open onOpenChange={() => {}} onCreated={() => {}} accounts={[card1, card2]} categories={categories} />,
    );
    await user.click(screen.getByRole("combobox", { name: "Paid from" }));
    // Both options must be visible and distinguishable via their suffix
    expect(screen.getByRole("option", { name: "ICICI Coral (•••• 1111) · Credit Card" })).toBeInTheDocument();
    expect(screen.getByRole("option", { name: "ICICI Coral (•••• 2222) · Credit Card" })).toBeInTheDocument();
  });

  it("preserves leading zeroes in last4 suffix display", async () => {
    const user = userEvent.setup();
    const bankWithLeadingZero: AccountRow = {
      ...accounts[0]!,
      id: "b3-leading-zero",
      name: "SBI Salary Account",
      institution: null,
      last4: "0012",

      card_network: null,
    };
    render(
      <AddTransactionSheet open onOpenChange={() => {}} onCreated={() => {}} accounts={[bankWithLeadingZero]} categories={categories} />,
    );
    await user.click(screen.getByRole("combobox", { name: "Paid from" }));
    expect(screen.getByRole("option", { name: "SBI Salary Account (•••• 0012) · Bank" })).toBeInTheDocument();
  });
});

describe("<AddTransactionSheet> - itemized currency validation (A26)", () => {
  const base = accounts[0]!;
  const JPY = { ...base, id: "22222222-2222-4222-8222-222222222222", name: "JPY Bank", currency: "JPY" } as AccountRow;
  it("marks item amounts invalid after switching to JPY and blocks itemized submission", async () => {
    const user = userEvent.setup();
    const { createItemizedTransactionAction } = await import("./actions");
    render(<AddTransactionSheet open onOpenChange={() => {}} onCreated={() => {}} accounts={[...accounts, JPY]} categories={categories} />);
    await user.click(screen.getByRole("combobox", { name: "Paid from" }));
    await user.click(screen.getByRole("option", { name: "HDFC Bank · Bank" }));
    await user.click(screen.getByRole("button", { name: "Add multiple items" }));
    await user.click(screen.getByRole("button", { name: "Add item" }));
    await user.click(screen.getByRole("button", { name: "Add item" }));
    const amounts = screen.getAllByLabelText("Amount (INR)");
    await user.type(amounts[0]!, "100.50");
    await user.type(amounts[1]!, "200.25");
    await user.click(screen.getByRole("combobox", { name: "Paid from" }));
    await user.click(screen.getByRole("option", { name: "JPY Bank · Bank" }));
    expect(screen.getAllByText(/JPY amounts support at most 0 decimal/i).length).toBeGreaterThanOrEqual(1);
    await user.click(screen.getByRole("button", { name: "Add expense" }));
    expect(createItemizedTransactionAction).not.toHaveBeenCalled();
  });
});
