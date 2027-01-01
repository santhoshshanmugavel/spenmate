# MCP Provider-Boundary Schema Inventory

Status: derived from source (read-only). Branch `feat/cc-shared-limit-mad`, HEAD `8e5bdf7f`.
No runtime verification was performed; every statement below is read from the code cited
inline. Anything that could not be confirmed from source is marked **unconfirmed**.

This document records the ACTUAL provider-facing behavior of every tool registered in
`apps/mcp-server` (the same registrations are used by the stdio server and by the remote
`/api/mcp` route in `apps/web/app/api/mcp/route.ts:134-135`, via
`apps/mcp-server/src/lib.ts:13-14`).

---

## 1. The boundary pipeline

### 1.1 Entry point

Every read and write tool is wrapped by `runScopedTool`
(`apps/mcp-server/src/tools/helpers.ts:43-64`):

1. `privacyMode = await isPrivacyModeEnabled(ctx)` runs **before** the `try` block
   (helpers.ts:47), so the same value is reused for the success and the error envelope.
2. Scope enforcement: if `ctx.mcpScopes` lacks the tool's required scope, the denial is
   audit-logged and `requireScope` throws (`helpers.ts:49-52`; `McpScopeError` is mapped to
   `INSUFFICIENT_SCOPE` in `apps/mcp-server/src/errors.ts:81`).
3. The tool body runs and its return value is classified and serialized once:
   `return envelope(result, undefined, privacyMode)` (helpers.ts:54).
4. On a thrown error: `toSafeToolError(err)` (`errors.ts:72-88`) produces a
   `McpToolError`, then `envelope({ code, message }, true, privacyMode)` (helpers.ts:56-58).
   The error path goes through the **same** classifier and the **same** secret scan.
5. If serialization or scanning itself throws on the error path, a fixed
   `{"code":"INTERNAL_ERROR","message":"Something went wrong."}` envelope is returned
   (helpers.ts:59-62).

### 1.2 Privacy resolution (fail-closed)

`isPrivacyModeEnabled` (`helpers.ts:67-78`) reads the profile fresh on every call and
returns `true` unless `privacy_mode_enabled` is an explicit boolean `false`. A missing
profile, `null`, malformed value, or lookup exception all resolve to Privacy ON.

### 1.3 Classification and serialization

`envelope` calls `serializeForProvider(payload, { privacyMode, policy: PROVIDER_FIELD_POLICY,
groups: PROVIDER_SENSITIVE_GROUPS })` (`helpers.ts:28-32`).

- `serializeForProvider` = `JSON.stringify(classifyProviderValue(...))`
  (`packages/domain/core/src/providerBoundary.ts:252-259`).
- The canonical policy lives in `packages/domain/core/src/providerPolicy.ts:20-213`
  (`PROVIDER_FIELD_POLICY`) and the sensitive groups in `providerPolicy.ts:220-222`
  (`PROVIDER_SENSITIVE_GROUPS`).
- The masking marker is the string `"***"` (`PROVIDER_MASK`,
  `providerBoundary.ts:37`).

Classifier semantics (`providerBoundary.ts:93-240`):

| Rule | Where |
|---|---|
| A field is annotated by exact key name. An unannotated key resolves to `opaque` (fail closed, never "safe by name"). | `providerBoundary.ts:52-59, 102-103` |
| Masking roles are `money`, `ratio`, `private`, `opaque`. A masked field taints every descendant (monotonic path-taint). | `providerBoundary.ts:47, 104` |
| `null`/`undefined` are preserved unchanged, even under taint. | `providerBoundary.ts:106` |
| Booleans, numbers, bigints and `Date` values under a tainted path are replaced by `"***"` under Privacy ON. | `providerBoundary.ts:109-142` |
| Strings under an inherited taint, or at a `money`/`ratio`/`private` key, are replaced by `"***"`. | `providerBoundary.ts:121-130` |
| Strings at an `opaque` key are content-redacted, never passed raw: currency-marked figures are redacted and a grouped-number-only string becomes `"***"`. Empty strings are preserved. | `providerBoundary.ts:123-135`; `packages/domain/core/src/ai.ts:435-460` |
| Under Privacy ON **every** string leaf passes through content redaction, including `text`/`identifier`/`date`/`currency`-annotated ones. | `providerBoundary.ts:134-135` |
| Arrays are classified per element with the array key's own semantics; elements inherit ancestor taint. | `providerBoundary.ts:148-158` |
| Money-shaped objects (`amountMinorUnits` string or `minorUnits` bigint, plus `currency`) are normalized; with a missing/invalid ISO currency they are masked in **both** modes. | `providerBoundary.ts:72-87, 169-193` |
| Only plain objects are walked. Other class instances are masked; accessors are masked without being invoked; cycles are masked; depth > 20 is masked. | `providerBoundary.ts:100, 151, 165, 194-211, 226` |

### 1.4 Mandatory security scan

After serialization, the final text is scanned in **both** privacy modes
(`helpers.ts:33-39`):

```ts
if (typeof text === "string" && containsSecret(text)) {
  return { content: [{ type: "text", text: JSON.stringify(SECRET_BLOCKED_ENVELOPE) }], isError: true };
}
```

- `containsSecret` uses the canonical rule set in
  `packages/domain/core/src/secretScan.ts:93-207` (private-key blocks, Supabase
  service-role JWTs, Google OAuth client secrets, Supabase access/secret keys, Anthropic /
  OpenAI / Google / GitHub / Slack / AWS / Telegram / Stripe / Resend credentials,
  credentialed connection strings, and credential-like assignments), under the `strict`
  profile (`secretScan.ts:30-39, 228-260`).
- A hit replaces the whole payload with the fixed envelope
  `{"code":"SECRET_BLOCKED","message":"This result was withheld because it contained credential material. Remove it from the underlying data and retry."}`
  (`helpers.ts:18-21`) with `isError: true`. Nothing from the blocked payload is echoed.

### 1.5 Envelope shapes

- Success: `{ content: [{ type: "text", text: <serialized classified payload> }] }` — no
  `isError` key (`helpers.ts:40`).
- Tool error: same shape plus `isError: true`, text = serialized `{ code, message }`
  (`helpers.ts:40, 58`). Codes are the `McpErrorCode` union (`errors.ts:9-21`).
- Secret blocked: `isError: true`, fixed `SECRET_BLOCKED` text (`helpers.ts:18-21, 37-39`).
- Scope denied: `INSUFFICIENT_SCOPE` error envelope after the audit log
  (`helpers.ts:49-52`, `errors.ts:81`).

### 1.6 Notation used in the inventories

Roles: `[m]` money, `[r]` ratio, `[c]` count, `[i]` identifier, `[d]` date, `[u]` currency,
`[t]` text, `[o]` opaque (no policy annotation).

Outcome under **Privacy ON** for a leaf: `V` = visible (still content-redacted if a
string), `M` = replaced by `"***"`, `T` = subtree tainted (all descendant leaves become
`"***"`). `P` denotes the pre-existing `{ private: true }` marker produced by the Spensa
redaction helpers (`packages/domain/core/src/ai.ts:17-25`); when it sits under a
money/opaque key its boolean is itself masked, yielding `{"private":"***"}`. Under
**Privacy OFF** no optional masking is applied at all (only the structural fail-closed
rules of §1.3 and the scan of §1.4 remain), so `OFF` is stated once per tool instead of per
field.

---

## 2. Read tools (33)

All read tools call `runScopedTool(ctx, <name>, "read", ...)`. Source file:
`apps/mcp-server/src/tools/readTools.ts`.

### 2.1 getSafeToSpend
- Source: `readTools.ts:73-102`. Scope: read.
- Payload: `{ state[t], amount[m], ownedSpendable[m], creditAvailable[m], cardPaymentReserved[m], commitmentReserved[m] }` (the `.safeToSpend` slice of `redactFinancialSnapshot`, `ai.ts:212-241`).
- ON: `amount`/`ownedSpendable`/`creditAvailable`/`cardPaymentReserved`/`commitmentReserved` are `P` under money keys → `{"private":"***"}`; `state` string → V (content-redacted).
- OFF: full figures `{amountMinor, currency}` and plain `state`.
- Opaque/blocked: none emitted.
- Gap: `goalReservedMinor`, `budgetRemainingMinor`, `upcomingBillsMinor` are passed in (`readTools.ts:91-95`) but are not part of the redacted output (`ai.ts:212-215, 222-238`) and never reach the provider.

### 2.2 getAccounts
- Source: `readTools.ts:104-112`. Scope: read.
- Payload: array of `AiAccountSummaryRedacted` (`ai.ts:99-181`):
  - bank/cash: `{ id[i], name[t], type[t], currency[u], spendable[o], balance[m] }`
  - credit_card: `{ id, name, type, currency, spendable[o], creditLimit[m], creditUsed[m], issuerCreditBalance[o], cashAdvancePool[o], availableCredit[m], creditUtilization[o] }`
  - investment: `{ id, name, type, currency, spendable[o], marketValue[m] }`
  - EPFO rows are dropped by `toAiAccountSummariesForContext` (`packages/domain/application/src/mappers/aiAccountSummary.ts:55-79`).
- ON: `spendable` boolean → M; money fields → `{"private":"***"}`; `issuerCreditBalance`/`cashAdvancePool` → `{"private":"***"}` (opaque taint); `creditUtilization` → `{"private":"***"}` or M.
- OFF: full numbers; `spendable` boolean literal.
- Opaque/blocked: `spendable`, `issuerCreditBalance`, `cashAdvancePool`, `creditUtilization` are unannotated.

### 2.3 getDashboardSummary
- Source: `readTools.ts:114-156`. Scope: read.
- Payload: `{ safeToSpend, netWorth, accounts, goals, upcomingBills, cashFlow }`.
- Annotations by key: `safeToSpend`[m], `netWorth`[m], `accounts`[t], `goals`[t], `upcomingBills`[o], `cashFlow`[o].
- ON:
  - `safeToSpend` is under a money key → whole subtree T: `state` M, every `P` → `{"private":"***"}`.
  - `netWorth` = `{private:true}` under a money key → `{"private":"***"}`.
  - `accounts` as §2.2.
  - `goals`: `{ id[i], name[t], targetAmount[o], savedAmount[o], currency[u] }` → `P` markers become `{"private":"***"}`.
  - `upcomingBills` is opaque → elements T: `id` M, `merchant` M, `expectedAmount` M, `currency` M, `expectedDate` M.
  - `cashFlow` is opaque → subtree T: `income`/`expense`/`net` → `{"private":"***"}` and `currency` M.
- OFF: all figures visible; `goals`/`upcomingBills`/`cashFlow` in full.

### 2.4 searchTransactions
- Source: `readTools.ts:158-226`. Scope: read.
- Payload: `{ transactions[t]: [...], nextCursor[o] }`.
- Element keys: `id[i], type[t], itemName[o], merchant[t], category[o], itemCount[c], itemCategories[o], occurredAt[d], isRefund[o], refundOfItemId[o], amount[m]`.
- ON: `itemName`/`category`/`refundOfItemId` → content-redacted; `itemCategories` (array of strings under opaque) → each M; `isRefund` → M; `amount` → `{"private":"***"}`. `itemCount` stays visible (count role). `nextCursor` is opaque → `{ occurredAt: "***", id: "***" }` (pagination cursor is masked).
- OFF: complete rows with `{amountMinor, currency}`.

### 2.5 getBudgetStatus
- Source: `readTools.ts:228-241`. Scope: read.
- Payload: array `{ id[i], categoryName[t], limit[o], spent[o], currency[u] }` (`ai.ts:259-267`).
- ON: `limit`/`spent` → `{"private":"***"}`.
- OFF: `{amountMinor, currency}` per figure.

### 2.6 getBudgetRecommendations
- Source: `readTools.ts:243-259`. Scope: read.
- Payload: array `{ categoryId[i], categoryName[t], periodStart[d], eligible[o], reason?[t], observedMonths[o], requiredMonths[o], averageSpendMinor[m], suggestedLimitMinor[o], months[o], currency[u] }` (`packages/domain/application/src/queries/budgetRecommendations.ts:173-208`).
- ON: `eligible` boolean → M; `observedMonths`/`requiredMonths` → M; `averageSpendMinor` → `{"private":"***"}`; `suggestedLimitMinor` → M; `months` is opaque array → elements T (`periodStart` M, `expenseMinor`/`refundMinor`/`spendMinor` M, `hasRecordedActivity` M). `reason` → content-redacted.
- OFF: all numbers visible.

### 2.7 getGoalProgress
- Source: `readTools.ts:261-274`. Scope: read.
- Payload: array `{ id[i], name[t], targetAmount[o], savedAmount[o], currency[u], status[t], percentSaved[o] }`.
- ON: marker fields → `{"private":"***"}`; `percentSaved` number → M; `null` stays `null`.
- OFF: numbers visible.

### 2.8 getUpcomingBills
- Source: `readTools.ts:276-287`. Scope: read.
- Payload: array `{ id[i], merchant[t], expectedAmount[o], currency[u], expectedDate[o] }`.
- ON: `expectedAmount` → `{"private":"***"}` or `null`; `expectedDate` → content-redacted (date unchanged).
- OFF: full amounts.

### 2.9 listCategories
- Source: `readTools.ts:289-301`. Scope: read.
- Payload: array `{ id[i], name[t] }`.
- ON: strings content-redacted only. OFF: plain. No opaque fields.

### 2.10 getCashFlowSummary
- Source: `readTools.ts:303-314`. Scope: read.
- Payload: `{ income[m], expense[m], net[m], currency[u] }` (`ai.ts:340-347`).
- ON: each figure `P` → `{"private":"***"}`; `currency` visible (root-level sibling). OFF: full figures.

### 2.11 getNetWorth
- Source: `readTools.ts:318-332`. Scope: read.
- Payload ON: `{ private[t]: true }` (tool returns it directly, `readTools.ts:324`) → at the root the boolean is untainted, so it survives literally as `{"private":true}`.
- Payload OFF: `{ netWorthMinor[m], totalAssetsMinor[m], totalLiabilitiesMinor[m], currency[u] }`, all visible.
- Opaque: none.

### 2.12 getProfile
- Source: `readTools.ts:334-347`. Scope: read.
- Payload: `null` or `{ displayName[o], preferredCurrency[u], timezone[t] }`.
- ON: `displayName` content-redacted; currency/timezone content-redacted (usually unchanged). OFF: plain.

### 2.13 getTransaction
- Source: `readTools.ts:349-397`. Scope: read.
- Payload: `null` or `{ id[i], type[t], itemName[o], merchant[t], description[t], category[o], categoryId[i], isItemized[o], isRefund[o], refundOfItemId[o], accountId[i], occurredAt[d], amount[m], categoryTotals[o], items[t] }`.
  - `categoryTotals` elements: `{ category[o], amount[m] }`.
  - `items` elements: `{ id[i], name[t], brand[o], category[o], amount[m], refundedAmount[o], refunds[o] }`; `refunds` elements: `{ occurredAt[d], amount[m] }`.
- ON: booleans at opaque keys → M; `amount` → `{"private":"***"}`; `categoryTotals` array opaque → elements T (`category` M, `amount` children M); `refunds` array opaque → elements T (`occurredAt` M, `amount` M).
- OFF: full itemized detail.

### 2.14 getAccount
- Source: `readTools.ts:399-415`. Scope: read.
- Payload: `null`, the EPFO-safe fallback `{ id[i], name[t], type[t], currency[u], note[t] }` (`readTools.ts:410`), or the redacted summary plus `balance[m]` (`readTools.ts:413`).
- ON: `balance` → `{"private":"***"}`; summary fields as §2.2.
- OFF: full balance.
- Note: EPFO accounts are intentionally hidden from AI callers until the ledger integration exists (`aiAccountSummary.ts:55-61`).

### 2.15 getGoalDetail
- Source: `readTools.ts:417-444`. Scope: read.
- Payload: `null` or `{ id[i], name[t], targetAmount[o], savedAmount[o], currency[u], status[t], targetDate[o], fundingAccountId[o], percentSaved[o], monthsLeft[o], contributionPlan[o] }`.
  - `contributionPlan`: `{ id, frequency, amountMinor, planStatus, nextDueAt, anchorDay }` or `null`.
- ON: markers → `{"private":"***"}`; `percentSaved`/`monthsLeft` → M or `null`; `contributionPlan` opaque → T (every member M). OFF: all detail visible.

### 2.16 getCashFlowByCategory
- Source: `readTools.ts:446-471`. Scope: read.
- Payload: array `{ categoryId[i], categoryName[t], amountMinor (null when ON, number when OFF), percent[r] }` (`readTools.ts:464-469`).
- ON: `amountMinor` explicitly set to `null` by the tool; `percent` number under ratio → M. OFF: both numbers visible.

### 2.17 compareCashFlowPeriods
- Source: `readTools.ts:473-500`. Scope: read.
- Payload: `{ current, previous, income[o], expense[o], net[o] }`.
  - `current`/`previous` are `{ income[m], expense[m], net[m], currency[u] }` (redacted totals).
  - `income`/`expense`/`net` are `PeriodComparison` `{ currentMinor, previousMinor, deltaMinor, deltaPercent }` (`packages/domain/core/src/cashFlow.ts:122-133`).
- ON: `current`/`previous` are opaque keys → subtree T: figures `{"private":"***"}` and `currency` M; every comparison number M, `deltaPercent: null` stays `null`.
- OFF: all numbers visible.

### 2.18 getCashFlowTrend
- Source: `readTools.ts:502-522`. Scope: read.
- Payload: array `{ periodStart[d], totals[o] }`, `totals` = `{ income[m], expense[m], net[m], currency[u] }`.
- ON: `totals` opaque → T: figures `{"private":"***"}`, `currency` M. `periodStart` content-redacted.
- OFF: all totals visible.

### 2.19 listBills
- Source: `readTools.ts:524-538`. Scope: read.
- Payload: array `{ id[i], merchant[t], expectedAmount[o], currency[u], expectedDate[o], billDefinitionId[o], status[t] }`.
- ON: `expectedAmount` → `{"private":"***"}`; `expectedDate`/`billDefinitionId` content-redacted. OFF: full amounts.

### 2.20 listGmailCandidates
- Source: `readTools.ts:540-561`. Scope: read.
- Payload: array `{ id[i], candidateType[o], direction[t], reviewStatus[o], normalizedMerchant[o], normalizedDate[o], accountId[i], suggestedCategoryId[i], receivedAt[o] }`.
- ON: opaque strings content-redacted; identifiers/date-like strings normally unchanged. OFF: plain.
- Note: the tool deliberately maps only these nine fields from `GmailCandidateRow` (`packages/domain/infra/src/gmailFinancialCandidatesRepo.ts:15-39`); no amount field is emitted.

### 2.21 getGmailStatus
- Source: `readTools.ts:563-572`. Scope: read.
- Payload: `{ connected: false }` or `{ connected: true, googleEmail[o], syncStatus[o] }`.
- ON: `connected` boolean at an opaque key → M; the two strings content-redacted. OFF: plain.

### 2.22 listMcpSessions
- Source: `readTools.ts:574-590`. Scope: read.
- Payload: array `{ id[i], clientName[o], scopes[o], createdAt[d], lastUsedAt[o], isRevoked[o], isCurrent[o] }` (subset of `McpSessionStatus`, `packages/domain/infra/src/mcpSessionsRepo.ts:25-33`; `expiresAt` is not emitted).
- ON: `scopes` array of strings under opaque → each M; `isRevoked`/`isCurrent` booleans → M; `lastUsedAt` content-redacted; `createdAt` content-redacted. OFF: plain.

### 2.23 getSecurityStatus
- Source: `readTools.ts:592-601`. Scope: read.
- Payload: `null` or `SecuritySettingsPublic` `{ two_factor_enabled[o], two_factor_method[o], pin_lock_enabled[o] }` (`packages/domain/infra/src/securitySettingsRepo.ts:19-23`; the repo never selects secret columns).
- ON: both booleans → M; `two_factor_method` string or `null` → content-redacted / `null`. OFF: plain.

### 2.24 getOnboardingStatus
- Source: `readTools.ts:603-611`. Scope: read.
- Payload: `{ completed[o] }` (or `{ completed: false }` fallback, `readTools.ts:609`).
- ON: boolean → M. OFF: plain.

### 2.25 listCommitments
- Source: `readTools.ts:613-635`. Scope: read.
- Payload: array `{ id[i], name[t], status[t], paymentFrequency[o], nextPaymentDate[o], amount[m], amountIsEstimate[o], savingCadence[o], savingAmount[o]|null, firstSavingDate[o], tenureType[o], tenurePayments[o], tenureEndDate[o] }`.
- ON: `amount` → `{"private":"***"}`; `amountIsEstimate` boolean → M; `tenurePayments` number → M; `savingAmount` is always `null` under ON by construction (`readTools.ts:628`) and `null` is preserved; other opaque strings content-redacted.
- OFF: `savingAmount` = `{amountMinor, currency}` and everything else in full.

### 2.26 getUpcomingCommitments
- Source: `readTools.ts:637-661`. Scope: read.
- Payload: `{ commitmentOccurrences[o]: [{ id, commitmentId, commitmentName, dueDate, amount, reserved, shortfall, status }] }`.
- ON: the array key is opaque → every element T: all fields M (including ids, dates and the amount markers).
- OFF: everything visible in full.

### 2.27 getCreditCardBillingSummary
- Source: `readTools.ts:663-760`. Scope: read.
- Payload: `null` when the account is not a credit card; otherwise one of two shapes:
  - No billing config (`readTools.ts:710-726`): `{ accountId[i], accountName[t], currency[u], billDueDay[o], currentOutstandingMinor[m], issuerCreditBalanceMinor[o], cashAdvancePoolMinor[o], availableCreditMinor[m], creditLimitMinor[m], utilizationPercent[r], currentBillAmountMinor[m], paymentStatus[t], note[t] }`.
  - Full (`readTools.ts:728-758`): `{ accountId, accountName, currency, billDueDay[o], statementCloseDay[o], currentCycleStart[o], currentCycleEnd[o], currentBillDueDate[d], nextStatementCloseDate[o], nextBillDueDate[d], currentBillAmountMinor[m], billPaidMinor[m], billRemainingMinor[m], billStatus[o], openCycleBalanceMinor[m], currentOutstandingMinor[m], issuerCreditBalanceMinor[o], cashAdvancePoolMinor[o], availableCreditMinor[m], creditLimitMinor[m], utilizationPercent[r], paymentStatus[t], obligation[o]: { status, remainingDueMinor, paidMinor, dueDate } }`.
- ON: money/ratio keys M; unannotated numeric fields (`billDueDay`, `issuerCreditBalanceMinor`, `cashAdvancePoolMinor`, …) M; `creditLimitMinor`/`availableCreditMinor`/`utilizationPercent` are additionally `null`-ed by the tool when privacy is on or the card belongs to a credit relationship (`readTools.ts:719-721, 748-750`); `obligation` is opaque → T (`status`, `remainingDueMinor`, `paidMinor`, `dueDate` all M).
- OFF: all figures and dates visible.
- Note: `availableCreditMinor` is a money-annotated key while `issuerCreditBalanceMinor` and `cashAdvancePoolMinor` are unannotated; all three are masked under ON, but only the first via its annotation.

### 2.28 getPlans
- Source: `readTools.ts:769-797`. Scope: read.
- Payload: array `{ id[i], name[t], status[t], currency[u], currentBudget[m]|null, actualSpend[o], overBudget[o], percentOfBudgetUsed[o] }`.
- ON: `currentBudget`/`actualSpend` markers → `{"private":"***"}`; `overBudget` boolean → M; `percentOfBudgetUsed` number → M; `null` budget preserved. OFF: `{amountMinor, currency, source}` objects and numbers visible.

### 2.29 getPlanDetail
- Source: `readTools.ts:799-860`. Scope: read.
- Not found: `{ error: "Plan not found." }` (`readTools.ts:811`) → `error[t]` content-redacted.
- Payload: `{ id[i], name[t], status[t], startDate[o], endDate[o], currency[u], originalBudget[m], currentBudget[m], actualSpend[o], plannedSpend[o], committedAmount[o], upcomingAmount[o], remaining[o], overBudget[o], variance[o], percentOfBudgetUsed[o], percentOfPlannedSpent[o], items[t], transactions[t], excludedTransactionsCount[o], excludedItemsCount[o], lastUpdated[o], dataConfidence[t] }`.
  - `items` elements: `{ id, name, status, categoryId, expectedDate, estimatedAmount[o], commitmentId }`.
  - `transactions` elements: `{ id, type, amount[m], occurredAt[d], merchant[t], planItemId[o] }`.
- ON: money keys M; all opaque `P` markers → `{"private":"***"}`; `overBudget` M; `percentOfBudgetUsed`/`percentOfPlannedSpent` M; `excluded*Count` M; `startDate`/`endDate`/`expectedDate`/`lastUpdated` content-redacted (ISO strings unchanged); `items`/`transactions` are text containers so their element keys are individually classified.
- OFF: every figure and field visible.

### 2.30 list_credit_card_statements
- Source: `readTools.ts:868-900`. Scope: read.
- Payload: `null` or `{ accountId[i], accountName[t], currency[u], statements[t]: [{ id[i], periodStart[d], periodEnd[d], statementDate[d], dueDate[d], statementBalanceMinor[m], paidMinor[m], remainingMinor[m], status[t] }] }`.
- ON: the three money fields M; dates/status/name V or content-redacted. OFF: full amounts.

### 2.31 get_credit_card_statement
- Source: `readTools.ts:902-934`. Scope: read.
- Payload: `null` or `{ id[i], accountId[i], accountName[t], currency[u], periodStart[d], periodEnd[d], statementDate[d], dueDate[d], statementBalanceMinor[m], paidMinor[m], remainingMinor[m], status[t] }`.
- ON: money fields M; the rest V/C. OFF: full amounts.

### 2.32 get_billed_transactions
- Source: `readTools.ts:936-974`. Scope: read.
- Payload: `null` or `{ statementId[o], accountId[i], accountName[t], periodStart[d], periodEnd[d], transactions[t]: [{ id[i], type[t], amountMinor[m], currency[u], merchant[t], occurredAt[d], categoryId[i] }] }`.
- ON: `amountMinor` M; `statementId` content-redacted. OFF: full amounts.

### 2.33 get_unbilled_transactions
- Source: `readTools.ts:976-1022`. Scope: read.
- Payload: `null`; the no-billing fallback `{ accountId[i], accountName[t], note[t], transactions: [] }` (`readTools.ts:997`); or `{ accountId[i], accountName[t], openCycleStart[o], openCycleEnd[o], openCycleBalanceMinor[m], transactions[t]: [{ id[i], type[t], amountMinor[m], currency[u], merchant[t], occurredAt[d], categoryId[i] }] }`.
- ON: `openCycleBalanceMinor` and `amountMinor` M; `openCycleStart`/`openCycleEnd` content-redacted. OFF: full amounts.

All read-tool errors (`NOT_FOUND`, `DOMAIN_ERROR`, `BILLING_REFRESH_REQUIRED`, `INTERNAL_ERROR`,
`INSUFFICIENT_SCOPE`, …) come out as the §1.5 error envelope through `toSafeToolError`
(`errors.ts:72-88`) and are re-classified and scanned like any payload.

---

## 3. Write tools (51)

All write tools call `runScopedTool(ctx, <name>, "write", ...)`. Source file:
`apps/mcp-server/src/tools/writeTools.ts`. Every one is propose-only: none creates,
updates or confirms a domain row; each persists a `pending_confirmations` proposal via
`proposeCommand` (`packages/domain/application/src/commands/confirmation.ts:66-105`) that
the user must approve in the web UI.

### 3.1 Shared success payload

All propose tools except `cancelPendingAction` return `ProposalResult`
(`confirmation.ts:47-52, 183-203`):

```
{
  confirmationId[i],      // pending confirmation row id
  summary[t],             // human-readable proposal summary
  fields[t]: [{ label[t], value[o] }],  // preview rows
  expiresAt[d]            // ISO timestamp
}
```

- Allowed through: `confirmationId` (identifier), `summary` (text), `fields[].label`
  (text), `expiresAt` (date). Under ON these strings are content-redacted (`C`) but never
  fully masked unless they are grouped-number-only strings.
- Masked/opaque: `fields[].value` is unannotated → opaque string → content-redacted under
  ON. No `ProposalResult` field is wiped by role masking.
- OFF: everything verbatim.
- Every propose tool now returns `status[p] = "pending"` (declared `text`) and an
  `approvalPath[o]` (declared `text`; safe URL with two UUID query params) added centrally
  by `runScopedTool` → `withApprovalPath` (`apps/mcp-server/src/tools/helpers.ts`) — the
  P0 fix (previously only `proposeTransfer` returned a link). Both pass through under ON
  (declared safe text); `approvalPath` is content-redacted normally, visible under OFF.
- Error envelope: any thrown error (Zod parse → `VALIDATION_FAILED`, domain errors →
  `DOMAIN_ERROR`, etc.) is mapped by `toSafeToolError` and serialized as `{ code[t],
  message[t] }` with `isError: true`; the same classifier and secret scan apply.

### 3.2 Per-tool inventory

`Preview fields` are the literal `fields[].label` values built by the tool (conditional
ones in brackets), from the cited source. All rows share §3.1's envelope behavior.

| # | Tool | Source | Preview fields |
|---|---|---|---|
| 1 | `proposeAddExpense` | `writeTools.ts:126-137` | Type, Account, Category, Amount, Date & time |
| 2 | `proposeAddItemizedExpense` | `writeTools.ts:139-179` | Account, Merchant, `N. <item> · <brand>` (one per item), Total, Date |
| 3 | `proposeAddIncome` | `writeTools.ts:181-192` | Type, Account, Category, Amount, Date & time |
| 4 | `proposeGoalContribution` | `writeTools.ts:194-212` | Goal, From account, Amount |
| 5 | `proposeMarkBillPaid` | `writeTools.ts:214-234` | Bill, Account, Category, Amount |
| 6 | `proposeRecommendedBudget` | `writeTools.ts:236-250` | none — always throws `DOMAIN_ERROR` (budget proposals are disabled for MCP) |
| 7 | `proposeCreateGoal` | `writeTools.ts:252-270` | Goal, Target, Funding account |
| 8 | `proposeUpdateTransaction` | `writeTools.ts:274-367` | itemized: Purchase, Account, per-item rows, Total, Date & time; otherwise: Transaction, Account, Category, Amount, Date & time |
| 9 | `proposeDeleteTransaction` | `writeTools.ts:369-397` | refund branch (reverseRefund): Purchase, Action, Date; otherwise: Transaction |
| 10 | `proposeTransfer` | `writeTools.ts:399-425` | From, To, Amount, Date — plus `approvalPath` |
| 11 | `proposeCreateAccount` | `writeTools.ts:427-445` | Name, Type, Currency |
| 12 | `proposeUpdateAccount` | `writeTools.ts:447-467` | Account, [New name] |
| 13 | `proposeArchiveAccount` | `writeTools.ts:469-485` | Account |
| 14 | `proposeCreateBill` | `writeTools.ts:487-507` | Merchant, Recurrence, Expected amount |
| 15 | `proposeUpdateBill` | `writeTools.ts:509-523` | Bill ID, [Merchant] |
| 16 | `proposeCreateCategory` | `writeTools.ts:525-539` | Name |
| 17 | `proposeUpdateCategory` | `writeTools.ts:541-556` | Category, [New name] |
| 18 | `proposeDeleteCategory` | `writeTools.ts:558-577` | Delete, Reassign to |
| 19 | `proposeUpdateGoal` | `writeTools.ts:579-594` | Goal, [New name] |
| 20 | `proposeArchiveGoal` | `writeTools.ts:596-611` | Goal |
| 21 | `proposeWithdrawContribution` | `writeTools.ts:613-634` | Goal, To account, Amount |
| 22 | `proposeUpdateBudget` | `writeTools.ts:636-650` | none — always throws `DOMAIN_ERROR` |
| 23 | `proposeDeleteBudget` | `writeTools.ts:652-665` | none — always throws `DOMAIN_ERROR` |
| 24 | `proposeUpdateProfile` | `writeTools.ts:667-685` | [Display name], [Currency], [Timezone] |
| 25 | `proposeUpdatePrivacyMode` | `writeTools.ts:687-701` | Privacy Mode |
| 26 | `proposeAcceptGmailCandidate` | `writeTools.ts:703-734` | Type, Account, Category, Amount, Date |
| 27 | `proposeRejectGmailCandidate` | `writeTools.ts:736-752` | Candidate |
| 28 | `proposeRevokeMcpSession` | `writeTools.ts:754-778` | Session, Created |
| 29 | `proposeCreateGoalContributionPlan` | `writeTools.ts:785-825` | Goal, Frequency, Amount per period, First reminder |
| 30 | `proposeUpdateGoalContributionPlan` | `writeTools.ts:827-864` | Frequency, Amount per period, Next reminder |
| 31 | `proposePauseGoalContributionPlan` | `writeTools.ts:866-880` | Action |
| 32 | `proposeResumeGoalContributionPlan` | `writeTools.ts:882-903` | Action, Next reminder |
| 33 | `proposeDeleteGoalContributionPlan` | `writeTools.ts:905-919` | Action |
| 34 | `proposeCreateCommitment` | `writeTools.ts:923-962` | Name, Amount, Payment frequency, Next payment, [Payment account], [Reserve account], [Already protected], [Saving schedule] |
| 35 | `proposeUpdateCommitment` | `writeTools.ts:964-981` | Commitment |
| 36 | `proposeDeleteCommitment` | `writeTools.ts:983-999` | Commitment, Warning |
| 37 | `proposePauseCommitment` | `writeTools.ts:1001-1017` | Commitment, Action |
| 38 | `proposeResumeCommitment` | `writeTools.ts:1019-1035` | Commitment, Action |
| 39 | `proposeReserveCommitment` | `writeTools.ts:1037-1056` | Reserve amount, Note |
| 40 | `proposeSkipCommitmentOccurrence` | `writeTools.ts:1058-1072` | Action |
| 41 | `proposeMarkCommitmentPaid` | `writeTools.ts:1074-1088` | Action |
| 42 | `proposeCreatePlan` | `writeTools.ts:1101-1120` | Name, Currency, [Start date], [End date] |
| 43 | `proposeUpdatePlan` | `writeTools.ts:1122-1138` | Plan |
| 44 | `proposeUpdatePlanBudget` | `writeTools.ts:1140-1161` | Plan, Budget |
| 45 | `proposeUpdatePlanStatus` | `writeTools.ts:1163-1182` | Plan, New status |
| 46 | `proposeDeletePlan` | `writeTools.ts:1184-1199` | Plan |
| 47 | `proposeCreatePlanItem` | `writeTools.ts:1201-1223` | Plan, Item, Estimated amount |
| 48 | `proposeUpdatePlanItem` | `writeTools.ts:1225-1240` | Plan Item ID |
| 49 | `proposeUpdatePlanItemStatus` | `writeTools.ts:1242-1260` | Plan Item ID, New status |
| 50 | `proposeUpdateTransactionPlan` | `writeTools.ts:1263-1282` | Transaction ID, Plan |
| 51 | `cancelPendingAction` | `writeTools.ts:1288-1297` | not a proposal: returns `{ cancelled[o]: true }` → under ON the boolean is masked to `{"cancelled":"***"}` |

Notes:

- The `Amount`/`Budget`/`Target`/`Reserve amount` field values are produced by
  `describeAmountForProvider` (`ai.ts:359-363`), which returns
  `"an amount the user has chosen to keep private"` under Privacy ON and the real
  formatted amount under OFF. These are `text`/opaque strings inside the envelope, so the
  classifier additionally content-redacts them under ON.
- `proposeUpdateGoalContributionPlan`, `proposePauseGoalContributionPlan`,
  `proposeResumeGoalContributionPlan` and `proposeDeleteGoalContributionPlan` cast
  `rawInput` instead of parsing a shared Zod schema (`writeTools.ts:841, 874, 890, 913`);
  malformed input could therefore surface as `INTERNAL_ERROR` rather than
  `VALIDATION_FAILED`. This is input-side and does not change the boundary classification.

---

## 4. Tool count

- Read tools: 33 (`readTools.ts`, `server.registerTool` at lines 73, 104, 114, 158, 228,
  243, 261, 276, 289, 303, 318, 334, 349, 399, 417, 446, 473, 502, 524, 540, 563, 574, 592,
  603, 613, 637, 663, 769, 799, 868, 902, 936, 976).
- Write tools: 51 (`writeTools.ts`, lines 126, 139, 181, 194, 214, 236, 252, 274, 369, 399,
  427, 447, 469, 487, 509, 525, 541, 558, 579, 596, 613, 636, 652, 667, 687, 703, 736, 754,
  785, 827, 866, 882, 905, 923, 964, 983, 1001, 1019, 1037, 1058, 1074, 1101, 1122, 1140,
  1163, 1184, 1201, 1225, 1242, 1263, 1288).
- Total registered tools: **84**.

---

## 5. Observed gaps and ambiguities

Every item is confirmed from source unless marked unconfirmed.

1. **Dropped Safe-to-Spend components.** `getSafeToSpend` supplies `goalReservedMinor`,
   `budgetRemainingMinor` and `upcomingBillsMinor` (`readTools.ts:91-95`), but
   `redactFinancialSnapshot` neither declares nor emits them (`ai.ts:212-215, 222-238`).
   They never cross the boundary. Whether this is intentional is **unconfirmed**.
2. **Sensitive-group naming mismatch.** `PROVIDER_SENSITIVE_GROUPS` lists snake_case
   `creditLimitMinor`/`creditUsedMinor`/`creditAvailableMinor`
   (`providerPolicy.ts:220-222`), while `getAccounts` emits camelCase
   `creditLimit`/`creditUsed`/`availableCredit` (`ai.ts:130-144`). The group therefore does
   not apply to that payload (the individual money annotations still mask each field under
   ON). Whether the group was meant to cover the camelCase keys is **unconfirmed**.
3. **Unannotated fields that are structurally meaningful.** `spendable` (the flag that
   credit is never spendable cash), `creditUtilization`, `expectedAmount`, `targetAmount`,
   `savedAmount`, `limit`, `spent`, `actualSpend`, `obligation`, `commitmentOccurrences`,
   `issuerCreditBalanceMinor`, `cashAdvancePoolMinor`, `suggestedLimitMinor`,
   `percentSaved`, `percentOfBudgetUsed`, `percentOfPlannedSpent`,
   `excludedTransactionsCount`, `nextCursor` and `approvalPath` are all opaque. Under ON
   they fail closed (masked or content-redacted), but the masking is coarse: e.g.
   `spendable` and the pagination cursor are masked.
4. **Pagination under Privacy ON.** `searchTransactions`'s `nextCursor` is opaque
   (`readTools.ts:223`), so under ON its `occurredAt` and `id` strings are both masked
   (`providerBoundary.ts:104, 130`), making the cursor unusable for a follow-up page.
   Whether that trade-off is accepted is **unconfirmed**.
5. **`{private:true}` markers lose their shape under a masked ancestor.** The marker's
   boolean is masked when its parent key is money/opaque (`providerBoundary.ts:109`), e.g.
   `getTransaction`'s `amount` becomes `{"amount":{"private":"***"}}` under ON. No figure
   leaks; the marker just stops being machine-readable.
6. **Inconsistent Net Worth representation.** `getNetWorth` under ON returns
   `{"private":true}` (the marker is at the root, untainted, `readTools.ts:324`), while
   `getDashboardSummary`'s `netWorth` becomes `{"private":"***"}` because the key is
   money-annotated (`readTools.ts:139-146`; `providerPolicy.ts:27`).
7. **EPFO accounts are silently absent from provider context.** By mapper design
   (`aiAccountSummary.ts:55-79`), `getAccounts` and `getAccount` never expose EPFO data to
   MCP clients until a real ledger-derived balance resolver is wired.
8. **Privacy fetched twice per call.** `helpers.ts:44-47` states privacy is resolved
   exactly once, but most tool bodies call `isPrivacyModeEnabled(ctx)` again (e.g.
   `readTools.ts:82, 109, 119`). Both lookups are fail-closed, so behavior is consistent;
   whether the duplication is intended is **unconfirmed**.
9. **`openCycleEnd` naming.** In `get_unbilled_transactions`, the transaction search uses
   `todayIso` as the end date (`readTools.ts:998-1003`) while the returned
   `openCycleEnd` is the cycle's end (`readTools.ts:1009`). Whether that naming is
   intentional is **unconfirmed**.
10. **Money-shape recognition is largely unused at the MCP boundary.** The classifier's
    special Money handling triggers only on `amountMinorUnits` (string) or `minorUnits`
    (bigint) (`providerBoundary.ts:72-87, 169-193`); MCP tools emit plain `amountMinor`
    numbers (e.g. `readTools.ts:87`), so protection there relies on field-name annotations.
    A `{amountMinor, currency}` object under an unannotated key is not recognized as Money
    and has its currency masked under ON via opaque taint instead. Confirmed from source.
11. **No runtime verification.** No tests, typecheck or MCP session were run for this
    document (read-only documentation task). All behavior above is derived statically from
    the cited code.
