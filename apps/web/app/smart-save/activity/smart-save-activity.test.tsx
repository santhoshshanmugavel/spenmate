import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { SmartSaveActivity } from "./smart-save-activity";
import type { SmartSaveActivityRow } from "@spencare/domain-application";
import type { AccountRow } from "@spencare/domain-infra";

vi.mock("./actions", () => ({
  listSmartSaveActivityAction: vi.fn().mockResolvedValue({ items: [], nextCursor: null }),
  excludeAllocationAction: vi.fn().mockResolvedValue({ ok: true }),
}));

const mockAccount: AccountRow = {
  id: "acc-1",
  user_id: "user-1",
  type: "bank",
  name: "HDFC Savings",
  currency: "INR",
  balance_minor: 100000,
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

const mockRow: SmartSaveActivityRow = {
  id: "alloc-1",
  currency: "INR",
  source_transaction_id: "tx-1",
  contribution_minor: 5000,
  status: "confirmed",
  captured_at: "2026-11-01T10:00:00Z",
  created_at: "2026-11-01T10:00:00Z",
  transaction: {
    description: "Swiggy",
    occurred_at: "2026-11-01T09:00:00Z",
    amount_minor: 50000,
    account_id: "acc-1",
    merchant: "Swiggy",
    item_name: null,
    type: "expense",
  },
};

const baseProps = {
  initialItems: [mockRow],
  initialNextCursor: null,
  accounts: [mockAccount],
  masked: false,
  defaultCurrency: "INR",
};

describe("SmartSaveActivity", () => {
  it("renders a confirmed allocation row", () => {
    render(<SmartSaveActivity {...baseProps} />);
    expect(screen.getByText("Swiggy")).toBeInTheDocument();
    expect(screen.getAllByText("Reserved").length).toBeGreaterThan(0);
  });

  it("masks contribution when masked=true", () => {
    render(<SmartSaveActivity {...baseProps} masked />);
    const masks = screen.getAllByText("••••");
    expect(masks.length).toBeGreaterThan(0);
  });

  it("opens detail drawer on row click", () => {
    render(<SmartSaveActivity {...baseProps} />);
    fireEvent.click(screen.getByRole("button", { name: /swiggy smart save activity/i }));
    // SheetTitle appears once drawer opens
    expect(screen.getByRole("heading", { name: "Swiggy" })).toBeInTheDocument();
  });

  it("shows exclude button for confirmed status in drawer", () => {
    render(<SmartSaveActivity {...baseProps} />);
    fireEvent.click(screen.getByRole("button", { name: /swiggy smart save activity/i }));
    expect(screen.getByRole("button", { name: /exclude this transaction/i })).toBeInTheDocument();
  });

  it("does not show exclude button for reversed status", () => {
    const reversedRow = { ...mockRow, status: "reversed" as const };
    render(<SmartSaveActivity {...baseProps} initialItems={[reversedRow]} />);
    fireEvent.click(screen.getByRole("button", { name: /swiggy smart save activity/i }));
    expect(screen.queryByRole("button", { name: /exclude this transaction/i })).not.toBeInTheDocument();
  });

  it("shows empty state when no items", () => {
    render(<SmartSaveActivity {...baseProps} initialItems={[]} />);
    expect(screen.getByText(/no smart save activity/i)).toBeInTheDocument();
  });

  it("renders all status filter buttons", () => {
    render(<SmartSaveActivity {...baseProps} />);
    ["All", "Pending CC", "Released", "Reversed"].forEach((label) => {
      expect(screen.getByText(label)).toBeInTheDocument();
    });
    // "Reserved" appears in both filter bar and row badge
    expect(screen.getAllByText("Reserved").length).toBeGreaterThanOrEqual(2);
  });
});
