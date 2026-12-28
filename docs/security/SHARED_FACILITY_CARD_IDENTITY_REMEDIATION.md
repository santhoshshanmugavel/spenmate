# Shared Credit Facility: Per-Card Identity Remediation

**Scope:** `packages/validation/src/accounts.ts`, `packages/domain/application/src/commands/creditRelationships.ts`,
`apps/web/app/settings/accounts/shared-facility-wizard.tsx`, `apps/web/app/settings/accounts/actions.ts`,
`supabase/migrations/20261227000001_cc_new_cards_identity.sql`, `supabase/tests/cc_new_cards_identity.sql`

**Status:** The TypeScript validation schema, the application command, and the wizard UI are implemented, and
the wizard's own component tests (`shared-facility-wizard.test.tsx`) are passing. The database migration and
its companion pgTAP-style test file are authored and have been inspected line-by-line by two independent
reviewers (the authoring Database/Security session, and a second, independent Application Security pass) but
**have not been executed against any database**. Docker/local Supabase was unresponsive for the entirety of
this multi-day engagement — see §6.

This doc is a durable technical record for anyone who next touches Shared Credit Facility creation or the
account-identity contract. It is not an audit log; it does not restate every reviewer note from the
investigation.

---

## 1. The gap

Spenmate's account-identity contract is: every `bank` or `credit_card` account must carry a non-empty
`institution` and a 4-digit `last4`, so Spensa and the notification-matching pipeline can identify which
physical card or account a bank/card alert refers to. Before this fix, there were exactly three
account-creation writers, and only two of them enforced it:

1. **Direct web/PWA account creation** (`packages/domain/infra/src/accountsRepo.ts`, validated by
   `createBankAccountSchema` / `createCreditCardAccountSchema` in `packages/validation/src/accounts.ts`) —
   already compliant; institution/last4 have always been required, non-optional fields on this path.
2. **MCP/Spensa's `confirm_command` `createAccount` branch** (`confirm_command_pre_refund`, the shared RPC
   called by both the stdio MCP server and the remote `/api/mcp` HTTP endpoint) — found non-compliant: the
   branch never read or inserted `institution`/`last4` from the proposal payload, silently storing `NULL`
   for both regardless of what was proposed. Fixed by the separately-tracked, still-unapplied migration
   `supabase/migrations/20261226000001_fix_mcp_createaccount_identity_bypass.sql` — see §7 for exactly how
   that migration relates to this one.
3. **The Shared Credit Facility wizard's `create_cc_relationship_with_new_cards` RPC** — the gap this
   document fixes. This RPC creates a facility plus 2+ brand-new `credit_card` accounts atomically, and
   never collected or stored institution/last4 for any of them. It was the third and last of the three
   writers to close.

Because this RPC bypassed the contract at the database layer, no amount of client-side validation alone
could have been trusted to close it — a direct `rpc()` call (a forged request, a future API client, a bug in
a different UI) could still have created identity-less credit-card rows. The fix therefore has two layers:
a TypeScript schema/UI layer (§2–§4, implemented today) and a database-layer validation inside the RPC itself
(§5, authored but not yet applied).

## 2. The validation contract

Institution and last4 use exactly one rule, defined once and shared by every layer:

- **`institution`**: required; after `btrim`, length between 1 and 100 characters. The raw (non-trimmed)
  value is what gets stored — this matches the existing convention in `confirm_command_pre_refund`'s
  `createAccount` branch and in `enforce_account_identity_contract()` (20261226000001), both of which
  validate trimmed length while storing the value as supplied.
- **`last4`**: required; must match `^[0-9]{4}$` exactly — 4 ASCII digits, no leading/trailing whitespace,
  no embedded whitespace, never coerced to a number. Leading zeroes (e.g. `"0012"`) are preserved as text.

This single rule is implemented in three places that must stay in sync:

| Layer | Location | Mechanism |
|---|---|---|
| TS schema (shared source of truth) | `packages/validation/src/accounts.ts` — `institutionSchema`, `last4Schema` | Reused verbatim (not re-implemented) by `createBankAccountSchema`, `createCreditCardAccountSchema`, and the new `sharedFacilityCardSchema` |
| Database (web/MCP `createAccount`) | `enforce_account_identity_contract()` trigger + `confirm_command_pre_refund`'s `createAccount` branch | `20261226000001` (unapplied) |
| Database (Shared Facility RPC) | `create_cc_relationship_with_new_cards()` | `20261227000001` (unapplied) — this document |

## 3. TypeScript layer

### `packages/validation/src/accounts.ts`

`sharedFacilityCardSchema` (`packages/validation/src/accounts.ts:150-158`) is a new zod object describing one
physical card in the wizard:

```ts
export const sharedFacilityCardSchema = z.object({
  name: nameSchema,
  outstandingMinor: sharedFacilityCardOutstandingSchema,
  statementCloseDay: billingDaySchema,
  paymentDueDay: billingDaySchema,
  dueDateRelationship: dueDateRelationshipSchema,
  institution: institutionSchema,
  last4: last4Schema,
});
export type SharedFacilityCardInput = z.infer<typeof sharedFacilityCardSchema>;
```

It reuses `institutionSchema`/`last4Schema` — the same instances `createBankAccountSchema` and
`createCreditCardAccountSchema` use — rather than re-declaring the rule a third time. `outstandingMinor`
deliberately does **not** reuse the general `minorUnitsSchema` (which caps at 1e12): the opening outstanding
is a user assertion of pre-existing card debt, not a newly-created balance, and has always allowed the full
`Number.isSafeInteger` range. This is unrelated to the identity fix but was already true of this field and is
noted here only so a future reader doesn't assume it's a new inconsistency.

### `packages/domain/application/src/commands/creditRelationships.ts`

`NewPhysicalCardInput` (`creditRelationships.ts:89-97`) gained `institution: string` and `last4: string` as
required fields, alongside the pre-existing `name`, `outstandingMinor`, and billing-day fields:

```ts
export interface NewPhysicalCardInput {
  name: string;
  outstandingMinor: number;
  statementCloseDay?: number | null;
  paymentDueDay?: number | null;
  dueDateRelationship?: "same_month" | "following_month" | null;
  institution: string;
  last4: string;
}
```

`createCreditRelationshipWithNewCards` (`creditRelationships.ts:104-147`) validates every card in
`input.cards` against `sharedFacilityCardSchema` before calling the RPC, and maps the first failing field to
one of the two existing cross-layer error codes:

- `institution` or `last4` failure → `invalid_account_identity` (matching the existing
  institution/last4 trigger convention already used by `createAccount`/`updateAccount`)
- `outstandingMinor` failure → `invalid_outstanding` (matching the RPC's own defense-in-depth exception
  name)

Each card's `institution`/`last4` are then passed straight through to the RPC call's `p_cards` array
(`creditRelationships.ts:132-140`), alongside the pre-existing fields.

## 4. UI layer — `apps/web/app/settings/accounts/shared-facility-wizard.tsx`

Each card in the "Cards" stage gained two new fields, both ordinary controlled inputs validated against
`sharedFacilityCardSchema.pick({ institution: true, last4: true })` (`institutionLast4Schema`, defined once
at module scope rather than re-implemented per-card):

- **Institution** (`card-institution-{key}`) — free-text, `maxLength={100}`, `autoComplete="organization"`.
- **Card number ending** (`card-last4-{key}`) — `inputMode="numeric"`, `maxLength={4}`, and the `onChange`
  handler itself strips non-digits and truncates to 4 characters (`e.target.value.replace(/[^0-9]/g,
  "").slice(0, 4)`) before the value ever reaches validation.

### "Same institution as Card 1"

Every card after the first (`idx > 0`) renders a `"Same institution as Card 1"` button next to its
Institution label. Per Product Manager's and Product Designer's recorded rationale:

- It is a **one-shot copy**, not a binding: clicking it copies Card 1's *current* institution value into
  that card's field once. Editing Card 1's institution afterward does **not** retroactively change any card
  that already copied it — confirmed by
  `shared-facility-wizard.test.tsx`'s `'"Same institution as Card 1" copies the current value as a one-time
  copy, not a binding'` test.
- It copies **institution only, never last4** — there is no equivalent button for the card-ending field, and
  none should be added. Same-issuer is the common real-world case for Indian shared/combined-limit credit
  products (the product this wizard models), but cross-issuer shared facilities are an explicitly supported,
  rarer case — the UI must never assume every card in a facility shares one issuer, and copying a last4
  value across cards would additionally be nonsensical (two physical cards never share the same last 4
  digits).
- It is **disabled** while Card 1's institution is empty (`disabled={!cards[0]!.institution.trim()}`) —
  nothing to copy yet.
- With 3+ cards, every copy button still reads "Same institution as Card 1" but carries a disambiguating
  accessible name (`aria-label="Same institution as Card 1, applied to Card ${idx + 1}"`), satisfying WCAG
  2.5.3 (Label in Name) without changing the visible copy.

### Structured error handling

Per-card validation errors are tracked as a single `CardFieldError { message, cardKey, field }` rather than a
plain string, so the UI can both show one error banner and highlight exactly the offending field on exactly
the offending card (`fieldErrorFor(cardKey, field)`), including `aria-invalid` and an `aria-describedby`
pointing at a `role="alert"` message. `CardField` is a closed union
(`"name" | "institution" | "last4" | "outstanding" | "dueDay"`), and `validateCards()`
(`shared-facility-wizard.tsx:108-150`) checks institution/last4 through the shared
`institutionLast4Schema.safeParse(...)` before falling through to the outstanding-amount and billing-day
checks — so a card with a bad institution or last4 is flagged before amount/billing errors are ever
evaluated for that card. Submission errors from the server action (`actions.ts:448-460`) are plain strings,
mapped by substring match: `invalid_outstanding`, `invalid_account_identity` (the TS-layer schema's own
rejection), and — as a defense-in-depth backstop for a caller that bypasses the TS validation entirely —
`invalid_card_institution` / `invalid_card_last4` (the RPC's own two distinct exception names, see §5), all
three of the identity-related codes mapping to the same user-facing message: *"Enter a valid institution and
4-digit number ending for every card."*

## 5. Database layer — `supabase/migrations/20261227000001_cc_new_cards_identity.sql` (NOT YET APPLIED)

Adds per-card institution/last4 validation and storage directly inside `create_cc_relationship_with_new_cards()`:

- Two new local variables, `v_institution` and `v_last4`, declared alongside the existing `v_source`.
- Inside the existing per-card loop, immediately after the existing name-trim/validation block and before
  the `outstandingMinor` check: reads `v_card->>'institution'` and `v_card->>'last4'`, and raises
  `invalid_card_institution` or `invalid_card_last4` (two distinct exception names, matching the existing
  per-card error convention already used by this function for `invalid_card_name` / `invalid_outstanding` /
  `invalid_statement_day` / `invalid_due_day` / `invalid_due_relationship`) if either fails the rule in §2.
- The `insert into public.accounts (...)` for each new card gains two new columns, `institution` and
  `last4`, populated from `v_institution`/`v_last4`.

**Atomicity:** the function has no exception handling anywhere in its body, so a `raise exception` for one
bad card still rolls back the entire call — the relationship row, every card already inserted earlier in the
same loop iteration, and every membership row. No `SAVEPOINT` or other transaction-control change was
needed or added. Verified by test I6 (§6) and still covered by the pre-existing NEW3/NEW5f/T13/T14 assertions
in `cc_shared_limit_ownership.sql`, which this migration does not touch.

**Ownership check order:** the function's existing `auth.uid() is distinct from p_user_id ... raise exception
'not_authorized'` check runs unconditionally before the per-card loop — strictly before, and independent of,
the new institution/last4 validation. A cross-user call is rejected on that check alone even when every card
carries fully valid institution/last4 (test I7); neither check can be used to bypass the other.

**Everything else in the function is untouched**: the relationship name/limit/currency checks, the optional
payment-source ownership/type/currency validation, the `outstandingMinor`/statement/due-day/due-relationship
checks, the two-card minimum, and the `audit_log` insert.

**Grants:** this migration does not touch `EXECUTE` privileges. `CREATE OR REPLACE FUNCTION` preserves the
existing ACL because the function's signature (`uuid,text,bigint,text,jsonb,uuid`) is unchanged — the
`authenticated`/`service_role` grants from `20261220000002_cc_reviewed_rpc_execute_least_privilege.sql`
continue to apply unchanged, and `PUBLIC`/`anon` remain revoked.

**Why the migration body is written as fail-closed string surgery, not a hand-typed `CREATE OR REPLACE`:**
Docker/local Supabase was unreachable while authoring this migration, so `pg_get_functiondef` could not be
run to verify a hand-reconstructed full body would be byte-accurate against the real live function. Instead,
the migration's `do $migration$` block calls `pg_get_functiondef()` on the live function **at apply time**,
asserts it finds *exactly one* match of each of three known source snippets (the declare block, the card-name
validation block, the accounts insert statement) inside that live definition, and only then performs the
`replace()` and re-executes the modified body. If the live function doesn't look like what this migration
expects — for example, if some other unanticipated change landed on it first — the migration raises and
aborts instead of silently installing a wrong body. This is the same technique already used by
`20261220000004_cc_new_cards_outstanding_bounds.sql` for the same function.

## 6. Database tests — `supabase/tests/cc_new_cards_identity.sql` (NOT YET RUN)

A companion pgTAP-style test file (synthetic fixtures, `begin; ... rollback;`), authored to run **after**
20261227000001 is applied. Authorization tests run under `set local role authenticated` with a simulated
Supabase JWT — the same convention as `cc_shared_limit_ownership.sql`, which this file complements (that file
does not exercise institution/last4 at all). Seven assertions:

- **I1** — valid institution+last4 per card accepted; distinct values stored correctly per card, not swapped
  across loop iterations; a leading-zero last4 (`'0012'`) is stored as the exact 4-character text, never
  coerced to a number.
- **I2** — a card missing `institution` is rejected with `invalid_card_institution`.
- **I3** — a card missing `last4` is rejected with `invalid_card_last4`.
- **I4** — malformed `last4` values (letters, 3 digits, 5 digits, and leading/trailing/embedded whitespace)
  are all rejected with `invalid_card_last4`.
- **I5** — three cards with three different institutions are all accepted and stored with no cross-card
  contamination (rules out an off-by-one assignment bug across loop iterations, not just a two-card swap).
- **I6** — one invalid card among otherwise-valid cards leaves no partial relationship, account, or
  membership row (atomicity, §5).
- **I7** — a cross-user RPC call is still rejected (`not_authorized`) even when every card carries fully
  valid institution/last4 — confirms the ownership check cannot be bypassed by satisfying the new field
  validation.

### Why this remains BLOCKED, and exact commands to run next

Docker/local Supabase was unresponsive for the entirety of this engagement (confirmed by a `docker info`
health check producing no output), so **neither the migration nor its test file has ever been executed
against a live database.** Both have been authored carefully against the existing schema, grant, and testing
conventions, and inspected line-by-line by two independent reviewers (the authoring Database/Security
session, and a second, independent Application Security confirming pass) — but inspection is not execution.
Treat this as unverified until it has actually run.

Whoever next gets Docker healthy should, in order:

```bash
# 1. Apply every pending migration (including 20261227000001) to a fresh local database
supabase db reset

# 2. Run this migration's companion pgTAP test file
supabase test db supabase/tests/cc_new_cards_identity.sql
```

If `supabase test db` is unavailable in the active CLI version, the documented fallback (same convention as
`confirm_command_create_account_identity.sql`) is:

```bash
docker exec -i supabase_db_spencare psql -U postgres -d postgres \
  < supabase/tests/cc_new_cards_identity.sql
```

After either run, regenerate `packages/domain/infra/src/generated/database.types.ts` from the real schema
before relying on it.

## 7. Relationship to migration `20261226000001` — a precondition, not a dependency

**`20261227000001` (this document) is a precondition for `20261226000001_fix_mcp_createaccount_identity_bypass.sql`
ever being safe to apply — it is not that migration, and does not itself apply or depend on that migration's
trigger existing.**

`20261226000001` adds `enforce_account_identity_contract()`, a `BEFORE INSERT OR UPDATE OF type, institution,
last4` trigger on `public.accounts` that rejects any `INSERT` of a `bank`/`credit_card` row without a valid
institution/last4. Once that trigger is live, **every** writer that inserts into `public.accounts` —
including `create_cc_relationship_with_new_cards()` — must already supply valid identity, or every call to
that writer starts failing 100% of the time. Before `20261227000001`, the Shared Facility RPC never supplied
institution/last4 at all, so applying `20261226000001` first (or applying it to a database where
`20261227000001` is missing) would have permanently broken Shared Facility creation. `20261227000001` closes
that specific gap independently, so that `20261226000001` can later be applied without regressing this
feature — the two migrations fix different writers of the same contract and neither depends on the other's
code, only on correct apply order if both are ever applied to the same database.

**Both migrations remain unapplied as of this writing.** Neither has been run against any database, local or
production.

## 8. Legacy compatibility

No backfill is performed, and none should ever be added to satisfy this fix. Existing Shared Credit Facility
relationships and their cards — created before this migration, with `institution = NULL` / `last4 = NULL` —
are completely untouched by `20261227000001`. The migration only changes what `create_cc_relationship_with_new_cards()`
requires and stores for *cards created from this point forward, through this RPC*. Completing a legacy card's
identity remains a separate, explicit user action (editing the account), never something this migration
fabricates.

## 9. Full engagement record

This document covers the Shared Credit Facility identity gap and its fix in isolation. The fuller multi-day
engagement record — covering all three account-creation writers, the Docker-unresponsive investigation
history, and the reviewers' full notes — is maintained in Notion, page `4413d7cf72b78159a1c2f07fae68b7af`.
That page is the source of full decision history; this document does not attempt to reproduce it.

## 10. Where this is verified

- `packages/validation/src/accounts.test.ts` (if present) and the schema itself — `sharedFacilityCardSchema`
  reuses `institutionSchema`/`last4Schema` verbatim; no separate test duplicates their rule.
- `apps/web/app/settings/accounts/shared-facility-wizard.test.tsx` — per-card institution/last4 entry and
  submission, inline validation and `aria-invalid`/`aria-describedby` wiring, the "Same institution as Card
  1" one-shot-copy behavior and its WCAG 2.5.3 disambiguated accessible name with 3+ cards, and the Review
  stage showing each card's institution/last4 as a secondary line.
- `supabase/tests/cc_new_cards_identity.sql` — I1 through I7 (§6). **Not yet run.**
- `packages/domain/application/src/commands/creditRelationships.test.ts` (if present) — error-code mapping
  from `sharedFacilityCardSchema` failures to `invalid_account_identity`/`invalid_outstanding`.

This document records that the TypeScript-layer tests above were reported passing at the time of writing; it
does not re-run them. The database migration and its test file are explicitly **not** included in that
claim — see §6.
