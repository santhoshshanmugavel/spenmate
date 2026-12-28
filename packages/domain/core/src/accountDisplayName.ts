export interface AccountDisplayInput {
  name: string;
  institution: string | null | undefined;
  last4: string | null | undefined;
}

/**
 * Returns the canonical human-readable identity string for an account or card.
 *
 * Always uses the user's account/card name as the display prefix. Institution
 * is internal matching metadata and is never substituted for the user's name.
 *
 * Format: "NAME (•••• LAST4)" when last4 is present, "NAME" otherwise.
 * last4 is shown as-is (preserving leading zeroes). The •••• prefix is a
 * fixed mask — the last4 is a recognition aid, not a secret.
 */
export function formatAccountDisplayName(account: AccountDisplayInput): string {
  const last4 = account.last4?.trim() || null;
  return last4 ? `${account.name} (•••• ${last4})` : account.name;
}

/**
 * Same identity string as `formatAccountDisplayName`, but with the last4
 * digits space-separated ("•••• 8 5 8 4" instead of "•••• 8584"). A bare
 * 4-digit run risks being read by a screen reader as a cardinal number
 * ("eight thousand five hundred eighty-four") instead of digit-by-digit;
 * space-separating is the standard screen-reader hint for forcing
 * digit-by-digit pronunciation. Use this as the `aria-label` on the element
 * that visibly renders `formatAccountDisplayName`'s output -- the visible
 * text itself must stay exactly what `formatAccountDisplayName` returns.
 */
export function formatAccountDisplayNameAriaLabel(account: AccountDisplayInput): string {
  const last4 = account.last4?.trim() || null;
  return last4 ? `${account.name} (•••• ${last4.split("").join(" ")})` : account.name;
}

/**
 * Returns the account/card identity string safe to send to an external AI
 * provider (Spensa's ambient context, tool results, and proposal-confirmation
 * previews). Always the user's own name, verbatim -- NEVER the last4 suffix
 * `formatAccountDisplayName` adds for in-app display.
 *
 * last4 is a real-world card/account recognition aid, not a secret, so
 * in-app surfaces show it freely -- but it is still account-identifying
 * detail that has no reason to leave this system to a third-party AI
 * provider. This guarantee is independent of Privacy Mode: unlike the
 * money/ratio fields `PROVIDER_FIELD_POLICY` masks only when Privacy Mode is
 * on, last4 must never reach a provider, mode on or off, which is why the
 * fix lives here (at the formatter) rather than in the field-name policy.
 *
 * Institution is intentionally omitted too, even though it is not a secret:
 * most account names already include it (e.g. "HDFC Savings Account"), so
 * appending it again would only add noisy, redundant text to every AI
 * mention of an account -- never a privacy concern, just not useful here.
 */
export function formatAccountNameForAi(account: Pick<AccountDisplayInput, "name">): string {
  return account.name;
}
