# PostgreSQL 17 / Supabase Security Test Readiness

## Spencare P0 — Account Mutation Authorization Baseline Validation

**Worktree:** `/Users/santhoshs/Desktop/spencare/.claude/worktrees/feat-cc-shared-limit-mad`  
**Branch:** `feat/cc-shared-limit-mad`  
**HEAD:** `781555d`  
**Updated after implementation:** 2026-12-14  
**PostgreSQL version:** 17.6  
**Supabase CLI version:** 2.117.0  
**Migrations applied (local stack):** 195 baseline (ledger-recorded) + 3 security baseline applied via `psql` (not ledger-recorded)  
**Status:** IMPLEMENTATION COMPLETE — ALL TESTS PASS  

---

## Final Verdict: **CLEARED — SECURITY BASELINE IMPLEMENTED AND VERIFIED**

Three P0/P1 vulnerabilities confirmed in prior investigation have been remediated:

| # | Vulnerability | Prior Status | Current Status |
|---|---|---|---|
| A | Authenticated users can directly update financial fields | P0 CONFIRMED | **FIXED** — column grants block direct UPDATE |
| B | `confirm_command updateAccount` bypasses column grants via SECURITY DEFINER | P0 CONFIRMED | **FIXED** — `updateAccount` branch now rejects financial fields |
| C | Authenticated users can change account type | P1 CONFIRMED | **FIXED** — `type` and `currency` excluded from column grant |

All 12 SEC regression tests pass. 1540 unit/integration tests pass. TypeScript clean. Production build clean.

---

## A. Environment Status

| Component | Status | Evidence |
|---|---|---|
| Docker Desktop | ✅ Running | `docker info` returned 28.5.1 |
| PostgreSQL 17.6 | ✅ Running | `SELECT version()` returned 17.6 on aarch64 |
| Supabase local stack | ✅ Running | `supabase start` running |
| Database roles | ✅ Correct | `anon`, `authenticated`, `service_role`, `authenticator`, `postgres` present |
| Baseline migrations | ✅ 195 applied | Recorded in `supabase_migrations.schema_migrations` |
| Security baseline migrations | ⚠️ 3 applied to running DB, NOT in ledger | `20261215000001`, `20261215000002`, `20261215000003` were executed directly via `psql -f` against the running stack. Their schema effects are live (verified: column grants, 4 RPCs, metadata-only branch), but they are NOT recorded in `supabase_migrations.schema_migrations`. See §H.1 for the implication. |
| Test fixture | ✅ Applied | 2 users, 5 accounts |
| System categories | ✅ Present | 10 system-owned categories (user_id IS NULL) |
| Production connection | ✅ Not used | All tests used local stack at 127.0.0.1:54322 |

---

## B. Migrations Applied (Security Baseline)

### B.1 `20261215000001_restrict_updateaccount_to_metadata.sql`

**Purpose:** Restrict the `updateAccount` branch of `confirm_command_pre_refund` to metadata-only columns via runtime string surgery on the SECURITY DEFINER function body.

**Method:** DO block uses `pg_get_functiondef` to extract the current DDL, splices in a replacement branch using `strpos` anchors, and re-executes the new DDL. Same pattern used in `20261213003000_mcp_commitment_merchant_identity.sql`.

**New branch behavior:**
- Rejects payloads containing any of: `balanceMinor`, `creditLimitMinor`, `creditUsedMinor`, `marketValueMinor` with `RAISE EXCEPTION 'unsupported_field_in_updateAccount'`
- Permits: `name`, `statementCloseDay`, `paymentDueDay`, `dueDateRelationship`
- Sets `updated_at = now()` explicitly on metadata updates
- Idempotency guard: fails with `confirm_command_pre_refund_already_modified` if re-applied

**Rollback:** Restore prior `confirm_command_pre_refund` body from `20261213003000` or any earlier migration that defined it.

### B.2 `20261215000002_financial_mutation_rpcs.sql`

**Purpose:** Four dedicated SECURITY DEFINER RPCs for account financial-field mutations. Each is the only authorized path for the corresponding column change.

| RPC | Column | Account type constraint |
|---|---|---|
| `correct_account_balance(p_user_id, p_account_id, p_balance_minor, p_actor)` | `balance_minor` | bank, cash, epfo only |
| `update_credit_used(p_user_id, p_account_id, p_credit_used_minor, p_actor)` | `credit_used_minor` | credit_card only; non-negative |
| `update_standalone_credit_limit(p_user_id, p_account_id, p_credit_limit_minor, p_actor)` | `credit_limit_minor` | credit_card only; non-negative; not in `cc_credit_relationship_members` |
| `update_investment_market_value(p_user_id, p_account_id, p_market_value_minor, p_actor)` | `market_value_minor` | investment only; non-negative |

**Authorization in each RPC:**
1. `auth.uid() IS DISTINCT FROM p_user_id AND current_setting('role', true) IS DISTINCT FROM 'service_role'` → raises `not_authorized`
2. `SELECT ... FROM accounts WHERE id = p_account_id AND user_id = p_user_id FOR UPDATE` — locks row, confirms ownership
3. Account type validation — raises `account_type_not_eligible` if wrong type
4. Value validation — raises `invalid_amount` for negative inputs
5. `update_standalone_credit_limit` additionally checks `cc_credit_relationship_members` — raises `account_in_shared_group` if member

**Audit:** Each RPC writes one `audit_log` row: `action`, `entity_type=account`, `entity_id`, `before` (old value), `after` (new value), `user_id`, `actor`.

**Grants:** `REVOKE ALL FROM PUBLIC` on each RPC; granted to `authenticated, service_role` in migration `20261215000003`.

**Rollback:** `DROP FUNCTION` for each; remove corresponding `GRANT EXECUTE` from `20261215000003`.

### B.3 `20261215000003_account_column_grants.sql`

**Purpose:** Restrict `authenticated` role to metadata-only columns on `accounts`. Must run after migrations `000001` and `000002` are applied and callers have been updated.

**SQL executed:**
```sql
REVOKE UPDATE ON public.accounts FROM authenticated;
GRANT UPDATE(name, statement_close_day, payment_due_day, due_date_relationship)
  ON public.accounts TO authenticated;
REVOKE UPDATE ON public.accounts FROM anon;
GRANT EXECUTE ON FUNCTION public.correct_account_balance(uuid, uuid, bigint, audit_actor)
  TO authenticated, service_role;
-- (similar GRANT EXECUTE for the other 3 RPCs)
```

**Protected columns (direct UPDATE blocked for `authenticated`):**
- `balance_minor`, `credit_limit_minor`, `credit_used_minor`, `market_value_minor`
- `type` (not in the grant list → blocked)
- `currency` (not in the grant list → blocked)
- `is_archived`, `created_at`, `updated_at`, `deleted_at`, `user_id`, `id` (not in grant list → blocked)

**Permitted columns for direct UPDATE by `authenticated` (after RLS check):**
- `name`, `statement_close_day`, `payment_due_day`, `due_date_relationship`

**SECURITY DEFINER interaction:** Column grants do NOT apply to SECURITY DEFINER functions running as `postgres`. The column grant is a defense-in-depth boundary for direct PostgREST/client calls only. All SECURITY DEFINER RPCs (transaction engine, goal engine, etc.) continue to function unchanged.

**Rollback:**
```sql
REVOKE UPDATE(name, statement_close_day, payment_due_day, due_date_relationship)
  ON public.accounts FROM authenticated;
GRANT UPDATE ON public.accounts TO authenticated;
```

---

## C. SEC Regression Test Results (2026-12-14, Post-Implementation)

All tests executed against PostgreSQL 17.6 local stack with `SET LOCAL ROLE authenticated` + JWT claim simulation (`request.jwt.claim.sub`, `request.jwt.claims`).

| Test | Description | Result | Evidence |
|---|---|---|---|
| **SEC-01** | `confirm_command updateAccount` with `balanceMinor` in payload is rejected | ✅ **PASS** | `unsupported_field_in_updateAccount` exception raised |
| **SEC-02** | `confirm_command updateAccount` with metadata-only payload succeeds | ✅ **PASS** | name changed to `SEC02 Renamed`, no exception |
| **SEC-03** | Direct `balance_minor` UPDATE blocked for `authenticated` | ✅ **PASS** | `permission denied for table accounts` |
| **SEC-04** | Direct `type` column change blocked for `authenticated` | ✅ **PASS** | `permission denied for table accounts` |
| **SEC-05** | Direct `currency` change blocked for `authenticated` | ✅ **PASS** | `permission denied for table accounts` |
| **SEC-06** | Metadata UPDATE (`name`, billing days) still works for `authenticated` | ✅ **PASS** | name and `statement_close_day` updated |
| **SEC-07** | `correct_account_balance` RPC works for bank account | ✅ **PASS** | `balance_minor=300000` returned |
| **SEC-08** | `update_credit_used` RPC works for CC account | ✅ **PASS** | `credit_used_minor=50000` returned |
| **SEC-09** | `update_investment_market_value` RPC works | ✅ **PASS** | `market_value_minor=2000000` returned |
| **SEC-10** | Cross-user `correct_account_balance` call rejected | ✅ **PASS** | `not_authorized` raised when `p_user_id` ≠ `auth.uid()` |
| **SEC-11** | `createTransaction` via `confirm_command` still works (legitimate workflow) | ✅ **PASS** | Transaction created; balance updated via SECURITY DEFINER transaction engine. **Prior failure was a test-fixture bug:** test payload used `categoryId: null` but `create_transaction` requires a category. Fixed by supplying system category `9daa4a9f-82dc-4e8a-a4f4-86f53f0a73f5` (Other). Security assertion unchanged. |
| **SEC-12** | `audit_log` entry written by financial correction RPC | ✅ **PASS** | `audit_log` row count increased from 0 to 1. **Prior failure was a test-setup bug:** DO block ran as PostgreSQL superuser without JWT claims, so `auth.uid()` = NULL and the RPC's ownership check raised `not_authorized`. Fixed by running inside `BEGIN; SET LOCAL ROLE authenticated; SET LOCAL "request.jwt.claim.sub" = ...; SET LOCAL "request.jwt.claims" = ...;`. Security assertion unchanged. |

**Summary: 12/12 PASS.**

---

## D. Original Vulnerability Regression (Post-Implementation)

All five original vulnerabilities confirmed in the prior investigation now blocked:

| Vuln | Description | Result |
|---|---|---|
| **VULN-A5** | Direct `balance_minor` update | ✅ BLOCKED — `permission denied for table accounts` |
| **VULN-A6** | Direct `credit_limit_minor` update | ✅ BLOCKED — `permission denied for table accounts` |
| **VULN-A7** | Direct `credit_used_minor` update | ✅ BLOCKED — `permission denied for table accounts` |
| **VULN-A8** | Direct `market_value_minor` update | ✅ BLOCKED — `permission denied for table accounts` |
| **VULN-A10** | Type mutation (bank→investment) | ✅ BLOCKED — `permission denied for table accounts` |

---

## E. Extended Regression Test Results (Post-Implementation)

### E.1 Cross-User RLS Isolation

| Test | Result |
|---|---|
| User A reads User B accounts | ✅ PASS — 0 rows returned |
| User A updates User B account | ✅ PASS — 0 rows updated (RLS) |
| Ownership transfer (user_id change) | ✅ PASS — `permission denied for table accounts` (column not in grant) |

### E.2 Confirmation Ownership, Expiry, Replay

| Test | Result | Note |
|---|---|---|
| Replay (confirm same ID twice) | ✅ PASS — `confirmation_not_pending` on second attempt | |
| Cross-owner confirmation (User B confirms User A confirmation ID) | ✅ PASS — `confirmation_not_found` | |
| Expired confirmation | ✅ PASS — returns `{"error":"confirmation_expired"}` without mutation | `confirm_command_pre_refund` returns a soft-error JSON object for expiry, does not raise an exception. Account name verified unchanged after the call. |

### E.3 Financial Column Grants

| Test | Result |
|---|---|
| Direct `balance_minor` UPDATE blocked | ✅ PASS |
| Direct `credit_limit_minor` UPDATE blocked | ✅ PASS |
| Direct `credit_used_minor` UPDATE blocked | ✅ PASS |
| Direct `market_value_minor` UPDATE blocked | ✅ PASS |
| `type` column change blocked | ✅ PASS |
| `currency` change blocked | ✅ PASS |
| Metadata (`name`, billing days) UPDATE works | ✅ PASS |
| `anon` role UPDATE blocked | ✅ PASS — `permission denied for table accounts` |

### E.4 SECURITY DEFINER Authorization

| Test | Result |
|---|---|
| `correct_account_balance` — own bank account | ✅ PASS |
| `update_credit_used` — own CC account | ✅ PASS |
| `update_standalone_credit_limit` — own standalone CC | ✅ PASS — `credit_limit_minor=500000` |
| `update_investment_market_value` — own investment account | ✅ PASS |
| `correct_account_balance` — wrong `p_user_id` (cross-user) | ✅ PASS — `not_authorized` |
| `correct_account_balance` — CC account (wrong type) | ✅ PASS — `account_type_not_eligible — balance correction is only valid for bank, cash, and epfo accounts` |
| `update_credit_used` — bank account (wrong type) | ✅ PASS — `account_type_not_eligible — credit_used correction is only valid for credit_card accounts` |
| `update_investment_market_value` — bank account (wrong type) | ✅ PASS — `account_type_not_eligible — market_value update is only valid for investment accounts` |

### E.5 Service-Role Behavior (Expected / By-Design)

| Test | Result | Note |
|---|---|---|
| `service_role` direct balance UPDATE | PASS (by design) | `service_role` bypasses column grants; this is intended for server-side operations. Application control required. |

### E.6 Legitimate Workflows

| Workflow | Result |
|---|---|
| `createTransaction` (expense) via `confirm_command` | ✅ PASS — transaction created, balance updated |
| `createTransaction` (direct RPC call) | ✅ PASS — `create_transaction` returns transaction row |
| `confirm_command updateAccount` metadata-only | ✅ PASS — name updated |

---

## F. TypeScript, Lint, Test, and Build Results

| Check | Command | Result | Detail |
|---|---|---|---|
| `@spencare/validation` tsc | `pnpm --filter @spencare/validation exec tsc --noEmit` | ✅ **PASS** | 0 errors |
| `@spencare/domain-infra` tsc | `pnpm --filter @spencare/domain-infra exec tsc --noEmit` | ✅ **PASS** | 0 errors |
| `@spencare/domain-application` tsc | `pnpm --filter @spencare/domain-application exec tsc --noEmit` | ✅ **PASS** | 0 errors |
| `apps/web` tsc | `npx tsc --noEmit` (from `apps/web/`) | ✅ **PASS** | 0 errors |
| ESLint (`apps/web`) | `pnpm --filter "@spencare/web" run lint` | ⚠️ PRE-EXISTING | 23 errors / 104 warnings — all in files unrelated to security baseline; zero new errors introduced. No errors in `accountsRepo.ts`, `accounts.ts`, `index.ts`, `actions.ts`, `route.ts`. Single warning in `edit-account-sheet.tsx:300` is pre-existing react-hook-form Controller compatibility warning. |
| Unit tests | `pnpm test` (Turborepo) | ✅ **PASS** | 139 test files, 1540 tests, 0 failures |
| Production build | `npx next build` (from `apps/web/`) | ✅ **PASS** | Compiled successfully. One pre-existing warning: `Failed to find font override values for font Google Sans Flex` — unrelated to security baseline. |

---

## G. Application Layer Changes

The following application-layer changes accompany the security baseline migrations:

### G.1 `packages/domain/infra/src/accountsRepo.ts`

- **Removed** financial fields (`balanceMinor`, `creditLimitMinor`, `creditUsedMinor`, `marketValueMinor`) from `UpdateAccountPatch` interface and `updateAccount` function
- **Added** four new RPC-calling functions: `correctAccountBalance`, `updateCreditUsed`, `updateStandaloneCreditLimit`, `updateInvestmentMarketValue`
- Each new function calls the corresponding SECURITY DEFINER RPC via `client.rpc(...)` with `as any` cast (new RPC names not yet in generated Supabase types — `// eslint-disable-next-line @typescript-eslint/no-explicit-any`)

### G.2 `packages/validation/src/accounts.ts`

- **Removed** `balanceMinor`, `creditLimitMinor`, `creditUsedMinor`, `marketValueMinor` from `updateAccountSchema`
- **Added** three new schemas: `correctAccountBalanceSchema`, `updateCreditUsedSchema`, `updateInvestmentMarketValueSchema`

### G.3 `packages/validation/src/index.ts`

- **Added** exports for the three new schemas and their types

### G.4 `packages/domain/application/src/commands/accounts.ts`

- **Added** imports for new validation schemas and infra functions
- **Added** three new commands: `correctAccountBalance`, `updateCreditUsed`, `updateInvestmentMarketValue`
- Each command validates input, calls the infra RPC function, and maps typed errors

### G.5 `packages/domain/application/src/index.ts`

- **Added** exports for the three new commands and their input types

### G.6 `apps/web/app/settings/accounts/actions.ts`

- **Added** imports for `correctAccountBalance`, `updateCreditUsed`, `updateInvestmentMarketValue` from `@spencare/domain-application`
- **Added** three new server actions: `correctAccountBalanceAction`, `updateCreditUsedAction`, `updateInvestmentMarketValueAction`
- Each action calls the corresponding command and calls `revalidatePath("/settings/accounts")`

### G.7 `apps/web/app/settings/accounts/edit-account-sheet.tsx`

- **Updated** `valueFieldFor()` function: returns `kind: FinancialFieldKind` instead of `key: keyof UpdateAccountInput` (financial fields removed from schema)
- **Added** `financialMinor` state variable to track the financial value independently from react-hook-form
- **Updated** `onSubmit` to: (1) call `updateAccountAction` for metadata, then (2) conditionally call the appropriate financial correction action only if the value changed
- **Updated** the balance/value input field: now uses standalone state (`setFinancialMinor`) instead of a `Controller` bound to the form schema

### G.8 `apps/web/app/api/mobile/accounts/route.ts`

- **Updated** imports for new validation schemas and commands
- **Updated** `PATCH` handler: metadata-only (financial fields in body will now fail Zod parsing since they're not in `updateAccountSchema`)
- **Added** `PUT` handler with `?op=correctBalance`, `?op=updateCreditUsed`, `?op=updateMarketValue` paths

### G.9 `packages/validation/src/ai.ts`

- **No change required:** `proposeUpdateAccountSchema` extends `updateAccountSchema`, which was already cleaned of financial fields. Financial correction is not yet exposed as an AI-proposable action (P2 follow-up).

---

## H. Migration Ordering and Safety

| # | Migration | Prerequisite | Status |
|---|---|---|---|
| 1 | `20261215000001` — restrict `updateAccount` | Must run before `20261215000003` | ✅ Applied |
| 2 | `20261215000002` — financial mutation RPCs | Should run before or with `000001` | ✅ Applied |
| 3 | `20261215000003` — column grants + EXECUTE grants | Requires `000001` and `000002`; application code must be deployed first | ✅ Applied |
| — | `20261214010000_cc_shared_limit_ownership.sql` | Experimental; NOT applied to local DB | ⚠️ Unapplied |

The experimental migration `20261214010000` remains unapproved and unapplied. It is an untracked file in the migrations directory. It must not be applied to production until the shared credit limit feature receives its own full validation cycle.

### H.1 Migration Ledger Note (IMPORTANT)

The three security migrations were executed against the running local stack with `psql -f`, so their effects are live but they are **not** recorded in `supabase_migrations.schema_migrations`. Consequences:

- **Fresh `supabase db reset`:** all files in `supabase/migrations/` apply in filename order: `...20261213010004` → `20261214010000` (experimental) → `20261215000001` → `20261215000002` → `20261215000003`. The experimental migration WOULD be applied during a reset because it lives in the directory. This is why it must be removed or gated before a production reset.
- **`supabase migration up` on the CURRENT database:** the CLI sees `20261215000001` as unapplied and tries to run it. Its idempotency guard raises `confirm_command_pre_refund_already_modified` (the branch is already patched), so the command fails. `000002` (CREATE OR REPLACE) and `000003` (REVOKE/GRANT) are idempotent and would re-run safely. To avoid the failure, either mark `000001` as applied in the ledger, or reset the DB.
- **Production:** the migrations have never touched production. They will be applied through the normal deploy/`supabase db push` path when released.

---

## I. Remaining Risks and Limitations

| # | Risk | Severity | Status |
|---|---|---|---|
| 1 | `service_role` can still UPDATE any column directly on `accounts` | P2 (by design) | DOCUMENTED — mitigated by application code not calling raw UPDATE; production access is key-protected |
| 2 | New RPC names (`correct_account_balance`, etc.) not in generated Supabase types | P3 | KNOWN — requires `supabase gen types typescript`; `as any` cast in `accountsRepo.ts` as interim; no runtime risk |
| 3 | Experimental migration `20261214010000` unapplied | P0 (for shared-limit feature) | OUT OF SCOPE for this security baseline; blocked for shared-limit feature |
| 4 | MCP write tools (`proposeUpdateAccount`) not updated to offer financial correction proposals | P2 | Out of scope; Spensa cannot currently propose balance corrections via MCP — acceptable |
| 5 | `confirm_command_pre_refund` auth check uses `<>` not `IS DISTINCT FROM` for service_role path | P2 (pre-existing) | DOCUMENTED in prior investigation; NULL semantics are intentional; service_role relies on confirmation ID unguessability |
| 6 | PostgREST HTTP behavior with column grants not tested end-to-end | P2 | Local stack uses psql role simulation; full PostgREST JWT flow only verifiable with running Next.js dev server against local Supabase |
| 7 | `updated_at` not set on direct metadata UPDATE (only by explicit `updated_at = now()` in RPCs and confirmed `updateAccount`) | P3 (pre-existing gap) | Noted in design; direct `UPDATE accounts SET name = ...` by authenticated does not trigger `updated_at` because there is no `set_updated_at` trigger on accounts. Out of scope for this baseline. |

---

## J. Git and Worktree Safety

| Property | Status |
|---|---|
| Branch | `feat/cc-shared-limit-mad` — confirmed |
| Staged changes | None |
| Commits created | None |
| Pushes | None |
| Production access | None |
| Backup (`spencare_backup_before_cc_20261213_124616.sql`) | Untouched (0 bytes) |
| Other worktrees | Not modified |
| Experimental migration `20261214010000` | Preserved, not applied |
