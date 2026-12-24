# Phase 7G — Changeset Report

> **Restrictions remain in force**: Do not deploy. Do not push. Do not apply production migrations.  
> This report is for review and sign-off only.

---

## Build & Test Results

| Check | Result |
|---|---|
| `pnpm build` (7 packages) | ✅ All passed |
| `pnpm typecheck` | ✅ No errors |
| `@spencare/domain-application` tests (36 suites) | ✅ All passed |
| `@spencare/web` tests (113 files, 1287 tests) | ✅ All passed |

---

## Migration Sequence (15 new migrations)

All migrations are additive (no destructive DDL, no historical data modifications). Applied in filename order:

| # | File | Type | Notes |
|---|---|---|---|
| 1 | `20261108000002_reenable_statement_close_day.sql` | DDL marker | No-op; documents two-date model semantics via COMMENT ON COLUMN |
| 2 | `20261108000003_statement_close_day_reconciliation_note.sql` | DDL marker | No-op; documents Slice B data gap (2026-10-03 to 2026-11-08) |
| 3 | `20261108000004_apply_payment_to_obligation_rpc.sql` | New RPC | SECURITY DEFINER; FOR UPDATE lock; idempotent via unique index |
| 4 | `20261108000005_reverse_payment_allocation_rpc.sql` | New column + RPC | Adds `reversed_at` to `credit_card_payment_links`; initial reversal RPC |
| 5 | `20261108000006_payment_links_partial_unique_index.sql` | Index change | Drops old unconditional unique; creates partial `WHERE reversed_at IS NULL`; safety abort if duplicates found |
| 6 | `20261109000001_capture_bank_and_transfer.sql` | New columns | Adds `extracted_bank` to `capture_events`; adds bank/transfer fields to `capture_candidates` |
| 7 | `20261109000002_cc_foundation_tables.sql` | New tables | `cc_advance_pool`, `cc_statement_credits`, `cc_statement_credit_applications`; RLS on all |
| 8 | `20261109000003_cc_transfer_state.sql` | New table | `cc_transfer_state` for per-transfer idempotency; PK = `transaction_id` |
| 9 | `20261109000004_cc_reconciliation_adjustments.sql` | New table | `cc_reconciliation_adjustments`; only `user_confirmed` adjustments count toward remaining |
| 10 | `20261109000005_cc_payment_links_v2.sql` | New columns | Adds `pool_id` FK and `source` check to `credit_card_payment_links` |
| 11 | `20261109000006_cc_obligations_immutability.sql` | New columns + trigger | `original_statement_balance_minor`, `original_due_date`; immutability trigger on frozen obligations |
| 12 | `20261109000007_cc_allocation_rpcs.sql` | New RPCs (4) | `drain_advance_pool_to_obligation`, `allocate_cc_transfer`, `pay_specific_obligation`, `upsert_cc_obligation`; all use advisory lock |
| 13 | `20261109000008_reverse_payment_allocation_v2_rpc.sql` | New RPC | `reverse_payment_allocation_v2`; full cascade reversal; recalculates `paid_minor` from active links |
| 14 | `20261109000009_deprecate_force_mark_paid.sql` | RPC change | `force_mark_cc_obligation_paid` now raises exception; redirects to `cc_reconciliation_adjustments` |
| 15 | `20261109000010_external_settlement_idempotency_rpc.sql` | New index + RPC | Unique partial index + `mark_obligation_paid_externally` SECURITY DEFINER |

---

## Files Changed

### Migrations (new — all in `supabase/migrations/`)

15 files listed above.

### Application code (modified)

| File | Change |
|---|---|
| `packages/domain/application/src/services/creditCardPayment.ts` | All loaders use `max(0, statementBalanceMinor - paidMinor - adjustmentsMinor)`; `markObligationPaidExternally`; `reversePaymentAllocation` delegates to `reverse_payment_allocation_v2` |
| `packages/domain/application/src/commands/captureEvent.ts` | `extractedBank: isIgnored ? null : (parsed.bank ?? null)` |
| `packages/domain/application/src/commands/promoteCapture.ts` | `matchAccount` helper; self-transfer detection |
| `packages/domain/application/src/commands/transactions.ts` | Blocks transfer edits; reverses CC allocations before delete |
| `packages/domain/application/src/commands/gmailSync.ts` | Uses `linkGmailTransferPair` |
| `packages/domain/application/src/queries/accounts.ts` | IST timezone fix; two-date model branch in `getCreditCardStatementSummary` |
| `packages/domain/core/src/creditCardBilling.ts` | `statementCloseDay` in `CreditCardBillConfig`; `twoDateSnapshotToBillSnapshot` adapter |
| `packages/domain/core/src/notificationParser.ts` | `extractBank`, `BANK_PATTERNS`, parser version bumped v1→v2 |
| `packages/domain/infra/src/captureCandidatesRepo.ts` | `findTransferCounterpart`, `linkTransferPair` |
| `packages/domain/infra/src/index.ts` | Exports `linkGmailTransferPair` |
| `packages/validation/src/accounts.ts` | `statementCloseDay: billingDaySchema` added to both schemas |
| `apps/web/app/settings/accounts/account-details-sheet.tsx` | Two-date model rendering; `billingStatus` prop gates Bill section; `isTwoDate` flag |
| `apps/web/app/settings/accounts/edit-account-sheet.tsx` | Shows both "Statement closes" and "Payment due" selectors; `BillingCyclePreview` |
| `apps/web/app/settings/accounts/add-account-sheet.tsx` | Same two-field pattern as edit sheet |

### Tests fixed (Phase 7G test alignment)

| File | Fixes |
|---|---|
| `packages/domain/application/src/services/creditCardPayment.test.ts` | `adjs.reduce<number>()` generic; `adjustmentsMinor: 0` mock |
| `apps/web/app/settings/accounts/account-details-sheet.test.tsx` | `statement_close_day: null` fixture; `billingStatus` prop added |
| `apps/web/app/settings/accounts/add-account-sheet.test.tsx` | "Statement closes" assertion positive; `getByLabelText("Payment due")` |
| `apps/web/app/settings/accounts/edit-account-sheet.test.tsx` | All 4 "Bill due" → "Payment due"; describe block renamed; "Statement closes" assertion updated |

---

## Files Excluded from This Release

The following untracked/generated files are NOT part of this changeset and must NOT be committed:

- `supabase/.branches/` — local Supabase branch state
- `supabase/.temp/` — local temp files
- `node_modules/` — dependencies
- `.next/` — build output
- Any `.env.local` or secrets

---

## Known Risks

### RISK-1 (HIGH): Two-date billing status gap

**Component**: `getCreditCardBillingStatus` in `creditCardPayment.ts`  
**Issue**: Uses `calculateCreditCardBillCycle(todayIso, config)` which only reads `config.billDueDay`, ignoring `config.statementCloseDay`. For two-date accounts, the billing cycle period will be wrong.  
**Impact**: Wrong "unpaid/partial/overdue" status for two-date accounts; open-cycle balance computed against wrong period.  
**Mitigating factor**: No existing users have `statement_close_day` set. All accounts are single-date today. Impact is zero until a user creates a two-date account.  
**Required action**: MUST FIX before two-date accounts are created by any user. Can ship to staging with this gap; must not create two-date accounts during staging testing.  
**Note**: `getCreditCardStatementSummary` in `accounts.ts` DOES correctly handle the two-date model — this bug is isolated to the billing status computation.

### RISK-2 (LOW): `cc_statement_credits` table is unused

**Component**: `cc_statement_credits`, `cc_statement_credit_applications` tables  
**Issue**: Tables exist and have RLS, but no application code creates rows. Statement credits are a future feature.  
**Impact**: No production risk. Tables are inert until application code targets them.

### RISK-3 (LOW): Migration 20261108000006 partial index safety check

**Component**: `credit_card_payment_links` unique index change  
**Issue**: Migration includes `DO $$ BEGIN IF EXISTS (...) THEN RAISE EXCEPTION END IF; END $$` to abort if duplicate active allocations exist. If this abort fires, the migration fails.  
**Impact**: Only a risk if the DB already has duplicate active allocation rows, which should not exist in a clean staging environment. Verify baseline counts in pre-flight.

---

## Recommended Commit Grouping

If committing manually (after explicit approval), use these groupings:

**Commit 1 — Foundation migrations (Phase 7E core)**
```
supabase/migrations/20261108000002_reenable_statement_close_day.sql
supabase/migrations/20261108000003_statement_close_day_reconciliation_note.sql
supabase/migrations/20261108000004_apply_payment_to_obligation_rpc.sql
supabase/migrations/20261108000005_reverse_payment_allocation_rpc.sql
supabase/migrations/20261108000006_payment_links_partial_unique_index.sql
```

**Commit 2 — Capture and notification (Phase 7F)**
```
supabase/migrations/20261109000001_capture_bank_and_transfer.sql
packages/domain/core/src/notificationParser.ts
packages/domain/infra/src/captureCandidatesRepo.ts
packages/domain/application/src/commands/captureEvent.ts
packages/domain/application/src/commands/promoteCapture.ts
packages/domain/application/src/commands/gmailSync.ts
packages/domain/infra/src/index.ts
```

**Commit 3 — CC settlement infrastructure (Phase 7F/7G DB)**
```
supabase/migrations/20261109000002_cc_foundation_tables.sql
supabase/migrations/20261109000003_cc_transfer_state.sql
supabase/migrations/20261109000004_cc_reconciliation_adjustments.sql
supabase/migrations/20261109000005_cc_payment_links_v2.sql
supabase/migrations/20261109000006_cc_obligations_immutability.sql
supabase/migrations/20261109000007_cc_allocation_rpcs.sql
supabase/migrations/20261109000008_reverse_payment_allocation_v2_rpc.sql
supabase/migrations/20261109000009_deprecate_force_mark_paid.sql
supabase/migrations/20261109000010_external_settlement_idempotency_rpc.sql
```

**Commit 4 — Application layer (Phase 7F/7G)**
```
packages/validation/src/accounts.ts
packages/domain/core/src/creditCardBilling.ts
packages/domain/application/src/services/creditCardPayment.ts
packages/domain/application/src/queries/accounts.ts
packages/domain/application/src/commands/transactions.ts
```

**Commit 5 — UI + tests (Phase 7G)**
```
apps/web/app/settings/accounts/account-details-sheet.tsx
apps/web/app/settings/accounts/edit-account-sheet.tsx
apps/web/app/settings/accounts/add-account-sheet.tsx
packages/domain/application/src/services/creditCardPayment.test.ts
apps/web/app/settings/accounts/account-details-sheet.test.tsx
apps/web/app/settings/accounts/add-account-sheet.test.tsx
apps/web/app/settings/accounts/edit-account-sheet.test.tsx
```

---

## Staging Release Checklist

- [ ] All build/test results green (verified above: ✅)
- [ ] Financial safety review complete (see financial safety document)
- [ ] Staging DB backup taken and stored
- [ ] Migrations applied in order to staging
- [ ] Post-migration DB verification queries run and match expected counts
- [ ] App deployed to staging (non-production)
- [ ] All 8 smoke tests completed on staging
- [ ] Monitoring checklist clear for 24h post-deploy
- [ ] RISK-1 (two-date billing gap) acknowledged by release manager
- [ ] No two-date accounts created in staging or production until RISK-1 is fixed
- [ ] Explicit production sign-off received before any production action

---

*Generated: 2026-11-14 | Phase 7G | Do not deploy without explicit approval.*
