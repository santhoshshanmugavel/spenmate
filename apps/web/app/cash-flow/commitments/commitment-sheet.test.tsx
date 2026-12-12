import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PlannedCommitmentRow } from "@spencare/domain-application";
import { CommitmentSheet } from "./commitment-sheet";
import { CommitmentSheet as UpcomingCommitmentSheet } from "../upcoming/commitment-sheet";
import { getMerchantForTransactionAction } from "@/app/cash-flow/transactions/actions";

vi.mock("./actions", () => ({
  createCommitmentAction: vi.fn(),
  updateCommitmentAction: vi.fn(),
}));
vi.mock("@/app/cash-flow/transactions/actions", () => ({
  createPrivateMerchantAction: vi.fn(),
  getMerchantForTransactionAction: vi.fn().mockResolvedValue({
    canonical_name: "Star Health",
    logo_url: null,
  }),
}));
vi.mock("@/components/spencare/merchant-identity-field", () => ({
  MerchantIdentityField: ({ id, value, onChange }: {
    id: string;
    value: { merchantId: string | null; rawText: string };
    onChange: (value: { merchantId: string | null; rawText: string }) => void;
  }) => <input id={id} value={value.rawText}
    onChange={event => onChange({ merchantId: null, rawText: event.target.value })} />,
}));

afterEach(cleanup);

const props = {
  open: true,
  onOpenChange: vi.fn(),
  onSaved: vi.fn(),
  accounts: [],
  categories: [],
};

describe("commitment merchant field across both routes", () => {
  it("shares the corrected form with Upcoming", () => {
    expect(UpcomingCommitmentSheet).toBe(CommitmentSheet);
  });

  it("shows independent name and merchant fields before amount on Add", async () => {
    render(<UpcomingCommitmentSheet {...props} />);
    const user = userEvent.setup();
    const name = screen.getByLabelText("What are you planning for?");
    const merchant = screen.getByLabelText("Merchant");
    const amount = screen.getByLabelText("How much will you pay? (INR)");
    expect(name.compareDocumentPosition(merchant) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(merchant.compareDocumentPosition(amount) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await user.type(name, "Family insurance");
    await user.type(merchant, "Star Health");
    expect(name).toHaveValue("Family insurance");
    expect(merchant).toHaveValue("Star Health");
  });

  it("loads the persisted canonical merchant on Edit and again when reopened", async () => {
    const existing = {
      id: "commitment-1",
      name: "Family insurance",
      merchant_identity_id: "merchant-1",
      amount_minor: 10000,
      payment_frequency: "monthly",
    } as PlannedCommitmentRow;
    const { rerender } = render(<UpcomingCommitmentSheet {...props} existing={existing} />);
    await waitFor(() => expect(screen.getByLabelText("Merchant")).toHaveValue("Star Health"));
    expect(screen.getByLabelText("What are you planning for?")).toHaveValue("Family insurance");
    rerender(<UpcomingCommitmentSheet {...props} open={false} existing={existing} />);
    rerender(<UpcomingCommitmentSheet {...props} existing={existing} />);
    await waitFor(() => expect(screen.getByLabelText("Merchant")).toHaveValue("Star Health"));
    expect(getMerchantForTransactionAction).toHaveBeenCalledWith("merchant-1");
  });
});
