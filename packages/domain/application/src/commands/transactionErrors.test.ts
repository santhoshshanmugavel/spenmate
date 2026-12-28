import { describe, expect, it } from "vitest";
import { mapTransactionError, mapTransactionErrorMessage } from "./transactionErrors.js";

describe("mapTransactionErrorMessage", () => {
  it.each([
    ["account_not_eligible", "That account can't be used for this transaction."],
    ["category_not_found", "Choose a valid category."],
    ["category_required", "Choose a valid category."],
    ["merchant_identity_not_found", "Choose a valid merchant."],
    ["invalid_amount", "Enter a valid amount."],
    ["same_account", "Choose two different accounts."],
    ["currency_mismatch", "Both accounts must use the same currency."],
    ["transaction_not_found", "That transaction no longer exists."],
    ["item_total_mismatch", "The total must equal the sum of the item amounts."],
    ["refund_exceeds_item_amount", "The refund is greater than the item's remaining refundable amount."],
    ["item_has_refunds", "This item has a refund. Delete the refund before changing or removing this item."],
    ["transaction_item_not_found", "That item no longer exists."],
    ["duplicate_item_id", "An item was included more than once."],
    ["not_authorized", "You don't have permission to do that."],
    ["reversal_failed", "Couldn't undo the payment link. The transaction was not changed."],
  ])("maps %s to a sentence for the user", (code, sentence) => {
    expect(mapTransactionErrorMessage(code, "fallback")).toBe(sentence);
  });

  it("finds the code inside a longer message", () => {
    expect(mapTransactionErrorMessage("ERROR: invalid_amount (P0001)", "fallback")).toBe("Enter a valid amount.");
  });

  it("returns the fallback for anything it does not recognise, never the raw text", () => {
    expect(mapTransactionErrorMessage("relation \"x\" does not exist", "fallback")).toBe("fallback");
    expect(mapTransactionErrorMessage("", "fallback")).toBe("fallback");
  });
});

describe("mapTransactionError", () => {
  it("reads the message of an Error", () => {
    expect(mapTransactionError(new Error("account_not_eligible"), "fallback")).toBe(
      "That account can't be used for this transaction.",
    );
  });

  it("stringifies a non-Error value", () => {
    expect(mapTransactionError("invalid_amount", "fallback")).toBe("Enter a valid amount.");
    expect(mapTransactionError(undefined, "fallback")).toBe("fallback");
  });

  it("keeps the established behaviour for a plain object: it is not read as an Error", () => {
    // createTransaction and friends have always behaved this way; only Error
    // instances (which PostgREST errors are) contribute a message.
    expect(mapTransactionError({ message: "invalid_amount" }, "fallback")).toBe("fallback");
  });
});
