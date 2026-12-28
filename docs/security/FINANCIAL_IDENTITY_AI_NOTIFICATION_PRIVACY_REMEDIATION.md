# Financial Identity Privacy: Account/Card Suffix Leakage to AI and Notifications

**Scope:** `packages/domain/core/src/accountDisplayName.ts`, `packages/domain/application/src/mappers/aiAccountSummary.ts`,
`packages/ai/src/context.ts`, `packages/ai/src/tools/readTools.ts`, `packages/ai/src/tools/writeTools.ts`,
`apps/web/lib/notifications/notificationChecks.ts`, `packages/domain/application/src/notifications/messageComposer.ts`,
`apps/mcp-server/src/tools/writeTools.ts` (verified, not modified)

**Status:** Implemented and covered by tests across every listed file. This document records what changed and why;
it does not re-run the test suite itself — see §7 for exactly what is claimed verified and where.

---

## 1. The gap

Spenmate's account-identity contract (see `SHARED_FACILITY_CARD_IDENTITY_REMEDIATION.md` for where that contract
is enforced at account creation) requires every `bank`/`credit_card` account to carry `institution` and `last4`.
Once that data exists, one display formatter renders it for the user:

```ts
// packages/domain/core/src/accountDisplayName.ts
formatAccountDisplayName(account) // → "HDFC Savings Account (•••• 8584)"
```

This is correct and intentional for in-app surfaces: a user with two "HDFC Savings Account" rows needs the suffix
to tell them apart at a glance, and `last4` is a real-world recognition aid printed on the physical card, not a
secret.

The gap: several AI-context builders, AI tool-result builders, and notification serializers were calling this
*same* formatter to build the human-readable name they handed to an **external** recipient — an external AI
provider (managed, BYOK, or fallback, all through `packages/ai/src/orchestrator.ts`) or an external notification
channel (email, Telegram, Slack). The suffix was never meant to leave the system at all; it reached three kinds of
surfaces that never needed it:

- **AI ambient context** (`buildAiContext` in `packages/ai/src/context.ts`) — every account/card name in the
  `AiContext` payload sent with every Spensa message.
- **AI tool results and proposal previews** (`packages/ai/src/tools/readTools.ts`, `packages/ai/src/tools/writeTools.ts`,
  and the shared mapper `packages/domain/application/src/mappers/aiAccountSummary.ts` both Spensa and MCP's
  `getAccounts` route through) — account names returned by `getAccounts`, `getCreditCardBillingSummary`, and every
  `propose*` tool's confirmation-preview text.
- **Notification text** (`apps/web/lib/notifications/notificationChecks.ts` building `accountName` for balance,
  credit-utilization, and credit-card-billing checks, then handed to `composeNotificationMessage` in
  `packages/domain/application/src/notifications/messageComposer.ts`) — the same string used to build email
  subjects, Telegram HTML bodies, Slack mrkdwn bodies, *and* the in-app bell notification row.

None of these call sites were doing anything wrong on their own terms — they were just reusing the one existing
"give me a human name for this account" helper, which happened to be the in-app one.

## 2. The fix: a second formatter, not a conditional

`packages/domain/core/src/accountDisplayName.ts` gained a second, narrower function:

```ts
export function formatAccountNameForAi(account: Pick<AccountDisplayInput, "name">): string {
  return account.name;
}
```

Every AI-context, AI-tool, and notification call site that previously called `formatAccountDisplayName` now calls
`formatAccountNameForAi` instead. `formatAccountDisplayName` itself is unchanged and remains the only formatter
used by in-app surfaces (`packages/domain/application/src/queries/accounts.ts`, `dashboard.ts`,
`upcomingProjection.ts`, and the Gmail review view) — this was a new function added alongside the existing one,
not a behavior change to the existing one.

The canonical AI-account mapper, `toAiAccountSummaryInput` in `packages/domain/application/src/mappers/aiAccountSummary.ts`,
now builds every account's AI-facing `name` with `formatAccountNameForAi`. Because both Spensa (`packages/ai`) and
MCP's `getAccounts` tool already routed through this one shared mapper (a pre-existing architectural decision,
documented in that file's own comments, to avoid duplicating the credit-card-accounting mapping per surface), fixing
it here closes the gap for both AI integration surfaces at once rather than needing a second, separate fix for MCP.

## 3. The exact privacy contract

- **Never reach an external AI provider** (managed key, user-BYOK key, provider fallback, or any MCP-connected
  workflow that ends up calling a provider) or **external notification channel** (email, Telegram, Slack): account/
  card `last4`, full card/account numbers, CVV, PIN, OTP, and passwords. This document's fix covers `last4`
  specifically, because that is the one of this list that any in-app display formatter currently surfaces at all —
  the others were never in any display formatter to begin with and are out of scope for this fix, not newly checked.
- **Institution is also deliberately omitted** from `formatAccountNameForAi`, though it is explicitly *not* treated
  as a privacy concern — it is just redundant. Most account names already embed the institution (e.g. "HDFC Savings
  Account", "ICICI Amazon Pay Credit Card"), so appending it again to every AI mention of an account would only add
  noisy repetition, never new information or new risk.
- **In-app surfaces are completely unchanged**, including Privacy Mode. `formatAccountDisplayName` still renders
  `"NAME (•••• LAST4)"` everywhere it already did. Privacy Mode masks monetary figures, not the suffix — a user with
  Privacy Mode on still sees `"HDFC Savings Account (•••• 8584)"` in their own account list, exactly as before this
  fix. This fix is about what crosses the boundary to a third party, not what the user sees of their own data.

## 4. The one accepted behavior change

Two accounts or cards that happen to share an identical `name` (e.g. two accounts both literally named "HDFC Savings
Account") are no longer distinguishable by name alone in AI context, AI tool results, or notification text — both
now render as the same string with the suffix removed. This is an accepted, not an overlooked, consequence:

- In AI/tool-call context, `accountId` (a UUID, already present on every `AiAccountSummaryInput` and every
  `getAccounts`/`getCreditCardBillingSummary` result) is the real per-account identifier Spensa and MCP clients use
  to act on a specific account — the display name was always a human-readability aid layered on top of that ID, not
  the mechanism disambiguation actually depends on.
- In notification text, a user who can't tell two same-named accounts apart from the notification text alone
  navigates to the account list in-app, where `formatAccountDisplayName`'s suffix still disambiguates them exactly
  as it always has.

Neither mechanism is new — both already existed as the system's real disambiguation path before this fix; this fix
only stops a second, redundant disambiguation string (the suffix) from also reaching external systems.

## 5. The deliberate, tested exception — MCP `proposeCreateAccount`

`apps/mcp-server/src/tools/writeTools.ts`'s `proposeCreateAccount` tool (confirmed unchanged by this engagement,
lines ~425–448) builds its proposal-preview fields like this:

```ts
if ((input.type === "bank" || input.type === "credit_card") && input.institution && input.last4) {
  fields.push({ label: "Institution", value: input.institution });
  fields.push({ label: "Last 4 digits", value: input.last4 });
}
```

This echoes `institution`/`last4` the MCP caller supplied **in the same tool call**, back into the proposal preview
the same caller receives. This does not violate the contract in §3:

- The contract concerns *existing data* that would otherwise stay inside Spenmate's database being disclosed to an
  external party that didn't already have it. Here, the caller is the party who just supplied the value as a tool
  argument one line earlier — nothing crosses the boundary that the caller didn't already possess at the moment of
  the call.
- It is a creation-time preview, not a read of a stored account. No other read or write tool echoes an *existing*
  account's `institution`/`last4` back anywhere — confirmed for `proposeUpdateAccount`, `proposeArchiveAccount`,
  and every other MCP tool in the same file, none of which include institution/last4 in their preview fields for an
  account that already exists.
- This is covered by four dedicated tests in `apps/mcp-server/src/tools/writeTools.test.ts`
  (`describe("registerWriteTools — proposeCreateAccount (identity preview fields)")`): institution/last4 appear in
  the preview for `bank` and `credit_card` types when supplied, are omitted entirely for `cash`/`investment`/`epfo`
  (types that don't carry institution/last4 at all), and a `bank` proposal missing them is rejected by the shared
  Zod schema before `proposeCommand` is ever called.

## 6. Why this needed a new formatter, not an extension of `PROVIDER_FIELD_POLICY`/`serializeForProvider`

Spenmate already has a generic provider-boundary mechanism for Privacy Mode: `PROVIDER_FIELD_POLICY`
(`packages/domain/core/src/providerPolicy.ts`) classifies every field *by name* (`amountMinor` → `"money"`,
`accountName` → `"text"`, etc.), and `serializeForProvider` (`packages/domain/core/src/providerBoundary.ts`) masks
any field classified `money`/`ratio`/`private`/`opaque` whenever Privacy Mode is on, taints descendants
monotonically, and fails closed (unclassified fields default to `opaque`). `packages/ai/src/orchestrator.ts` runs
every AI context build and every tool-call result through this exact mechanism.

That mechanism is the wrong tool for this gap, for two independent reasons:

1. **It classifies by field name/type, not string content.** `accountName` is explicitly policed as `"text"` —
   correctly, since most of an account name is genuinely safe free text. But that classification has no way to know
   that *part* of the string handed to it (the trailing `"(•••• 8584)"`) is a suffix that shouldn't be there at all.
   `serializeForProvider` either keeps a `"text"` field whole or masks it whole; it cannot parse out and strip a
   substring embedded inside an otherwise-safe field. The fix has to happen before that string is ever constructed —
   at the formatter — not after, in the serialization layer.
2. **The invariant is different from what Privacy Mode enforces.** `PROVIDER_FIELD_POLICY` masks money/ratio fields
   *only when Privacy Mode is on* — that is its whole job, a user-controlled toggle over sensitive financial
   figures. The last4 suffix must never reach a provider or notification channel *regardless of Privacy Mode
   state* — a user with Privacy Mode off still should never have their card suffix sent externally. Folding a
   Privacy-Mode-independent, always-on exclusion into a mechanism whose entire design is "conditional on Privacy
   Mode" would either weaken that mechanism's one clear meaning or require a confusing carve-out inside it. Fixing
   it at the formatter keeps each mechanism doing exactly one job: `PROVIDER_FIELD_POLICY` governs what Privacy Mode
   hides; `formatAccountNameForAi` governs what never had a reason to leave the system in the first place.

## 7. Where this is verified

- `packages/domain/core/src/accountDisplayName.test.ts` — `formatAccountNameForAi` never includes the suffix
  regardless of whether `last4`/`institution` are set, and is explicitly asserted to differ from
  `formatAccountDisplayName` on identical input (`"is independent of formatAccountDisplayName -- same input,
  deliberately different output"`).
- `packages/domain/application/src/mappers/aiAccountSummary.test.ts` — `toAiAccountSummaryInput` omits the suffix
  for bank, credit_card, and investment account types.
- `packages/ai/src/context.test.ts` (`describe("buildAiContext — account/card identity sent to the AI provider
  never includes last4")`) — `AiContext.creditCards[].accountName` omits the suffix even when the underlying
  account has one set.
- `packages/ai/src/tools/readTools.test.ts`, `packages/ai/src/tools/writeTools.test.ts` — tool results and proposal
  previews never carry the suffix.
- `apps/mcp-server/src/tools/writeTools.prompt9.test.ts` — `proposeTransfer`'s preview for two *existing* accounts,
  both with `last4` set, never includes the suffix in the summary or any field value (the one scenario an internal
  data-flow review called out by name as needing a dedicated confirming test).
- `apps/mcp-server/src/tools/writeTools.test.ts` — the `proposeCreateAccount` exception (§5): four tests covering
  bank/credit_card inclusion, cash/investment/epfo omission, and schema-level rejection when required fields are
  missing.
- `apps/web/lib/notifications/notificationChecks.test.ts` — the real `runNotificationChecks` entry point, run
  against account fixtures with `last4` set, asserts the exact `accountName` string handed to every downstream rule
  function (`checkBalanceThreshold`, `checkCreditUtilization`, `checkCreditCardBillingReminder`) is suffix-free.
- `packages/domain/application/src/notifications/messageComposer.prompt9.test.ts` — runs the real
  `formatAccountNameForAi` output through every balance/credit/CC-billing event type `composeNotificationMessage`
  supports, asserting none of `title`, `body`, `emailSubject`, `telegramBody`, or `slackBody` carry the suffix; a
  companion assertion confirms the fixture account's `formatAccountDisplayName` equivalent *would* have contained
  it, so the test is proven meaningful rather than vacuously passing.
- `apps/web/lib/notifications/engine.ts` (`deliverNotification`) — confirmed by inspection that `message.body` (the
  one string `composeNotificationMessage` returns) is written to both the `notifications` table row used for the
  in-app bell (channel `"in_app"`, line ~149) and to the email/Telegram/Slack delivery payloads — the one shared
  string Product/Security reviewed and deliberately chose, not a partial fix that cleaned external channels while
  leaving a different, suffix-bearing string in the bell.

This document records that the tests above were reported passing at the time of writing; it does not itself re-run
the suite.

## 7.5. Confirmed already-safe path not in the original inventory: `commitmentAutomation.ts`

`apps/web/lib/automation/commitmentAutomation.ts`'s `runAutoPayForUser` function builds a `COMMITMENT_AUTO_PAID`
notification's `accountName` field (line 259: `accountName: (accountRow as Record<string, unknown>).name as
string`) from a raw `accounts` table row fetched at lines 166-171 via `.select("id, name, type, is_archived")` —
note `institution`/`last4` are never even selected into scope. This never passes through
`formatAccountDisplayName` or `formatAccountNameForAi` (zero references to either, or to `last4`/`institution`,
anywhere in the file — confirmed by grep). The output is structurally, not just empirically, identical to what
`formatAccountNameForAi` would produce (`return account.name;`), because the row never carries a suffix in the
first place. This flows through `deliverNotification` → `composeNotificationMessage`'s `composeCore`
`COMMITMENT_AUTO_PAID` case (`packages/domain/application/src/notifications/messageComposer.ts:745-759`) into the
in-app bell, Telegram body, and email body.

Two independent, non-overlapping protections make this classification robust rather than coincidental:

1. **A compile-time guard** — `formatAccountDisplayName`'s input type requires `institution`/`last4`, which this
   query's row shape doesn't have, so passing it there would be a TypeScript error.
2. **A boundary-scoped invariant** — this pipeline never reaches an AI provider at all, so even a hypothetical
   future suffix addition here would not violate the actual protected boundary (AI-provider payloads), only the
   (separately already-safe) notification-channel boundary.

The two sibling notifications in the same file (`COMMITMENT_AUTO_PAY_FAILED`, `COMMITMENT_AUTO_PROTECTED`) carry no
account-identity field at all — confirmed by direct read, not assumed.

**Classification: ALREADY SAFE. No code change required.**

**Gap noted, not fixed in this pass:** there is no dedicated regression test asserting this guarantee end-to-end —
unlike every other path in the inventory above (§7), which has a dedicated suffix-free assertion in
`messageComposer.prompt9.test.ts` or equivalent. This is recorded as a LOW-priority, future-prompt test-coverage
gap, consistent with the rigor applied elsewhere, not something fixed here.

## 8. Full engagement record

This document covers the AI/notification account-identity leak in isolation. The fuller multi-session engagement
record — including the related account-creation-writer gaps this engagement also tracked — is maintained in
Notion, page `4413d7cf72b78159a1c2f07fae68b7af`. That page is the source of full decision history; this document
does not attempt to reproduce it.
