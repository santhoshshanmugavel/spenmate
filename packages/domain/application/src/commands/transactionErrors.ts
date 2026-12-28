/**
 * User-facing messages for the database error codes raised by the transaction
 * RPCs (`create_transaction`, `transfer`, `accept_gmail_candidate_atomic`, ...).
 *
 * Deliberately free of any infra import: a command (and its unit tests) can use
 * the mapping without pulling in or mocking the repositories. The raw database
 * code must never reach the UI, so every command that surfaces an RPC failure
 * goes through here.
 */

/** Maps a raised database error message to a sentence for the user, else `fallback`. */
export function mapTransactionErrorMessage(msg: string, fallback: string): string {
  if (msg.includes("account_not_eligible")) return "That account can't be used for this transaction.";
  if (msg.includes("category_not_found") || msg.includes("category_required")) return "Choose a valid category.";
  if (msg.includes("merchant_identity_not_found")) return "Choose a valid merchant.";
  if (msg.includes("invalid_amount")) return "Enter a valid amount.";
  if (msg.includes("same_account")) return "Choose two different accounts.";
  if (msg.includes("currency_mismatch")) return "Both accounts must use the same currency.";
  if (msg.includes("transaction_not_found")) return "That transaction no longer exists.";
  if (msg.includes("item_total_mismatch")) return "The total must equal the sum of the item amounts.";
  if (msg.includes("refund_exceeds_item_amount")) return "The refund is greater than the item's remaining refundable amount.";
  if (msg.includes("item_has_refunds")) return "This item has a refund. Delete the refund before changing or removing this item.";
  if (msg.includes("transaction_item_not_found")) return "That item no longer exists.";
  if (msg.includes("duplicate_item_id")) return "An item was included more than once.";
  if (msg.includes("not_authorized")) return "You don't have permission to do that.";
  if (msg.includes("reversal_failed")) return "Couldn't undo the payment link. The transaction was not changed.";
  return fallback;
}

/** Same mapping for a caught value: an `Error` contributes its message, anything else is stringified. */
export function mapTransactionError(e: unknown, fallback: string): string {
  const msg = e instanceof Error ? e.message : String(e);
  return mapTransactionErrorMessage(msg, fallback);
}
