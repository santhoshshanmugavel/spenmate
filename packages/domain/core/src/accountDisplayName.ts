export interface AccountDisplayInput {
  name: string;
  institution: string | null | undefined;
  last4: string | null | undefined;
}

/**
 * Returns a consistent human-readable identity string for an account.
 *
 * Format: "INSTITUTION (•••• LAST4)" when both are present,
 * "INSTITUTION" when only institution is present, or the account name when neither is set.
 *
 * last4 is always shown as-is (preserving leading zeroes). The ••••
 * prefix is a fixed mask — the last4 itself is the instrument identifier, not sensitive.
 */
export function formatAccountDisplayName(account: AccountDisplayInput): string {
  const institution = account.institution?.trim() || null;
  const last4 = account.last4?.trim() || null;
  const prefix = institution ?? account.name;
  return last4 ? `${prefix} (•••• ${last4})` : prefix;
}
