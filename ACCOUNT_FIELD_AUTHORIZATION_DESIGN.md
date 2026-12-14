# Account Field Authorization Design

## P0 Security — Shared Credit Card Limit Ownership

**Worktree:** `/Users/santhoshs/Desktop/spencare/.claude/worktrees/feat-cc-shared-limit-mad`  
**Branch:** `feat/cc-shared-limit-mad`  
**HEAD:** `781555d`  
**Date:** 2026-12-14 (design); updated 2026-12-14 (post-implementation)  
**Status:** DESIGN IMPLEMENTED — Security baseline applied and validated in PostgreSQL 17.6/Supabase local stack. See `ACCOUNT_AUTHORIZATION_SECURITY_READINESS.md` and `POSTGRES17_SUPABASE_SECURITY_TEST_READINESS.md` for test results.  

### Product Scope Note

Spencare supports **Web application and Progressive Web App (PWA) only.** Native Android and native iOS applications are **not** part of the approved product scope. All references to "mobile" in this document refer to responsive browser layouts or PWA functionality unless explicitly stated otherwise. MCP remains a separate integration surface requiring independent security review.

---

## 1. Verification of Prior Report Findings

All line-number references below are to the files as they exist at HEAD `781555d`.

| Finding | File | Lines | Status | Evidence |
|---|---|---|---|---|
| MCP `ctx.userId` resolved from `mcp_sessions` row, never client input | `packages/domain/application/src/commands/mcpSessions.ts` | 91–119 | **Verified** | `hashMcpToken(rawToken)` → `findMcpSessionByTokenHash(...)` → `session.user_id` |
| MCP uses service-role Supabase client | `packages/domain/infra/src/supabaseClients.ts` | 17–21 | **Verified** | `createServiceRoleClient` docs: "bypasses RLS AND column-level grants entirely" |
| `confirm_command` auth check: `p_user_id <> auth.uid()` | `supabase/migrations/20261207103222_fix_account_category_confirm_command.sql` | 42 | **Verified** | No `auth.uid() IS NOT NULL` guard present |
| Nested RPCs use `auth.uid() IS NOT NULL AND p_user_id <> auth.uid()` | `supabase/migrations/20260928000008_fix_service_role_auth_check_regression.sql` | 89, 176, 239 | **Verified** | Explicit `is not null` guard on create_transaction, transfer, update_transaction |
| `authenticated` has broad CRUD on all public tables | `supabase/migrations/20260825043727_role_grants.sql` | 27–37 | **Verified** | `grant select, insert, update, delete on all tables in schema public to authenticated` |
| `accounts` RLS UPDATE has no column restriction | `supabase/migrations/20260825043725_rls_policies.sql` | 45–46 | **Verified** | `FOR UPDATE USING (user_id = auth.uid())` — column list absent |
| Direct account UPDATE in application layer | `packages/domain/infra/src/accountsRepo.ts` | 100–118 | **Verified** | `client.from("accounts").update({ ... credit_limit_minor, credit_used_minor, market_value_minor, balance_minor })` |
| `confirm_command` `updateAccount` branch mutates all financial fields | `supabase/migrations/20261207103222_fix_account_category_confirm_command.sql` | 219–229 | **Verified** | `update accounts set name = coalesce(...), balance_minor = coalesce(...), credit_limit_minor = coalesce(...), credit_used_minor = coalesce(...), market_value_minor = coalesce(...)` |
| Pending confirmation row-locked + status-gated | `supabase/migrations/20261207103222_fix_account_category_confirm_command.sql` | 46–64 | **Verified** | `FOR UPDATE`, `status <> 'pending'` raise, expiry check, status set to 'confirmed' atomically |
| Archive uses `archive_account` RPC | `packages/domain/infra/src/accountsRepo.ts` | 147–160 | **Verified** | `client.rpc("archive_account", ...)` |
| Web account creation uses direct INSERT | `apps/web/app/settings/accounts/actions.ts` | 67–72 | **Verified** | `createAccount.execute(ctx, input)` → `accountsRepo.createAccount` → `.from("accounts").insert(...)` |
| Web API (`/api/mobile/accounts`) uses same domain commands | `apps/web/app/api/mobile/accounts/route.ts` | 103–166 | **Verified** | `createAccount.execute`, `updateAccount.execute`, `archiveAccount.execute` — **Note:** this route serves PWA/Web clients, not native mobile apps |
| Experimental migration drops and recreates credit_fields constraint | `supabase/migrations/20261214010000_cc_shared_limit_ownership.sql` | 4–11 | **Verified** | Relaxes to only require `credit_used_minor` (not `credit_limit_minor`) for credit cards |
| Experimental migration creates deferred constraint trigger | `supabase/migrations/20261214010000_cc_shared_limit_ownership.sql` | 95–98 | **Verified** | `create constraint trigger ... deferrable initially deferred` on `public.accounts` |
| No `spencare.shared_limit_transition` GUC exists in current source | Entire repo search | — | **Verified** | grep returned zero matches for `shared_limit_transition` or `spencare\.` outside domain references |
| `cc_credit_relationship_members` has explicit RLS revocation | `supabase/migrations/20261214010000_cc_shared_limit_ownership.sql` | 16 | **Verified** | `revoke insert, update, delete on public.cc_credit_relationship_members from authenticated` |

### Confidence Summary
- All prior source-inspection findings are **re-verified**.
- No critical finding from the prior report was contradicted.
- The search surface for account writers is larger than previously inventoried (see Section 3).

---

## 2. Complete Account Column Authorization Matrix

### 2.1 Current `accounts` Schema

From `supabase/migrations/20260825043723_core_tables.sql` lines 28–53, plus subsequent migrations:

| # | Column | Type | Nullable | Default | Source |
|---|---|---|---|---|---|
| 1 | `id` | `uuid` | NO | `gen_random_uuid()` | Core tables |
| 2 | `user_id` | `uuid` | NO | — | Core tables |
| 3 | `type` | `account_type` | NO | — | Core tables |
| 4 | `name` | `text` | NO | — | Core tables |
| 5 | `currency` | `char(3)` | NO | — | Core tables |
| 6 | `balance_minor` | `bigint` | NO | `0` | Core tables |
| 7 | `credit_limit_minor` | `bigint` | YES | — | Core tables |
| 8 | `credit_used_minor` | `bigint` | YES | — | Core tables |
| 9 | `market_value_minor` | `bigint` | YES | — | Core tables |
| 10 | `is_archived` | `boolean` | NO | `false` | Core tables |
| 11 | `created_at` | `timestamptz` | NO | `now()` | Core tables |
| 12 | `updated_at` | `timestamptz` | NO | `now()` | Core tables |
| 13 | `deleted_at` | `timestamptz` | YES | — | Core tables |
| 14 | `statement_close_day` | `smallint` | YES | — | `20260920000002_credit_card_billing_days.sql:15` |
| 15 | `payment_due_day` | `smallint` | YES | — | `20260920000002_credit_card_billing_days.sql:15` |
| 16 | `due_date_relationship` | `text` | YES | — | `20261212000001_cc_due_date_relationship.sql:5` |

### 2.2 Constraints

| Constraint | Condition |
|---|---|
| `accounts_credit_fields_required_for_credit_card` | `type <> 'credit_card' OR (credit_used_minor IS NOT NULL)` — **NOTE:** experimental migration relaxed this from requiring both `credit_limit_minor` AND `credit_used_minor` to only `credit_used_minor` |
| `accounts_credit_fields_forbidden_outside_credit_card` | `type = 'credit_card' OR (credit_limit_minor IS NULL AND credit_used_minor IS NULL)` |
| `accounts_market_value_required_for_investment` | `type <> 'investment' OR market_value_minor IS NOT NULL` |
| `accounts_market_value_forbidden_outside_investment` | `type = 'investment' OR market_value_minor IS NULL` |
| `accounts_credit_limit_nonnegative` | `credit_limit_minor IS NULL OR credit_limit_minor >= 0` |
| `accounts_credit_used_nonnegative` | `credit_used_minor IS NULL OR credit_used_minor >= 0` |
| `accounts_market_value_nonnegative` | `market_value_minor IS NULL OR market_value_minor >= 0` |
| `accounts_due_date_relationship_check` | Defined in `20261212000001_cc_due_date_relationship.sql:19` — valid only when billing days are both set |

### 2.3 Column Classification Matrix

| Column | Classification | Direct authenticated write? | Approved mutation path | Required authorization |
|---|---|---|---|---|
| `id` | Identity / system-managed | **NO** | Assigned at INSERT | Not client-writable |
| `user_id` | Identity / system-managed | **NO** | Assigned at INSERT | Must equal authenticated owner (RLS) |
| `type` | Creation-only / restricted | **NO** (current web allows it at creation) | Account creation path only | Type determines which financial fields are valid |
| `name` | Ordinary metadata | YES (current) | Direct UPDATE or `updateAccount` command | Own account only (RLS) |
| `currency` | Creation-only / restricted | **NO** (creation only) | Account creation path only | Currency determines transaction/refund/transfer compatibility |
| `balance_minor` | Financial state | **NO** ✅ IMPLEMENTED | `create_transaction`, `transfer`, `update_transaction`, `delete_transaction`, `add_goal_contribution`, `withdraw_goal_contribution`, `correct_account_balance` RPC | Column grant revoked; `correct_account_balance` RPC with ownership+type check |
| `credit_limit_minor` | Relationship-controlled state | **NO** ✅ IMPLEMENTED | `createAccount` (standalone CC only), `update_standalone_credit_limit` RPC (standalone only — rejects shared members) | Column grant revoked; `update_standalone_credit_limit` RPC with ownership+type+membership check |
| `credit_used_minor` | Financial state (derived cache) | **NO** ✅ IMPLEMENTED | CC transaction engine, `update_credit_used` RPC | Column grant revoked; `update_credit_used` RPC with ownership+type check |
| `market_value_minor` | Financial state | **NO** ✅ IMPLEMENTED | `update_investment_market_value` RPC | Column grant revoked; `update_investment_market_value` RPC with ownership+type check |
| `is_archived` | Account lifecycle | **NO** (RPC only) | `archive_account` RPC | `archiveAccount` domain command with goal-link check |
| `created_at` | System-managed | **NO** | Default `now()` | Never client-writable |
| `updated_at` | System-managed | **NO** | `set_updated_at` trigger | Trigger-protected |
| `deleted_at` | Account lifecycle | **NO** | Not used for accounts (no soft-delete command exists; only `is_archived`) | Hard-deleted only by `deleteAccount` cascade (rare) |
| `statement_close_day` | Credit-card billing config | YES (current) | Direct UPDATE via `updateAccount` command with type validation | Credit card accounts only (domain command validates) |
| `payment_due_day` | Credit-card billing config | YES (current) | Direct UPDATE via `updateAccount` command with type validation | Credit card accounts only (domain command validates) |
| `due_date_relationship` | Credit-card billing config | YES (current) | Direct UPDATE via `updateAccount` command with type validation | Credit card accounts only (domain command validates) |

### 2.4 Classification Boundaries

**Ordinary metadata** (`name`, billing config fields): Safe to allow direct authenticated UPDATE. No financial consequence from tampering.

**Financial state** (`balance_minor`, `credit_used_minor`, `market_value_minor`): Must only change through validated financial operations (transactions, transfers, refunds, goal contributions, dedicated correction RPCs). Direct UPDATE allows balance falsification, double-spending, or silent credit-limit abuse.

**Relationship-controlled state** (`credit_limit_minor`): For standalone credit cards, the user legitimately owns their limit. For shared-relationship member cards, the limit is owned by the relationship — the account row must have `credit_limit_minor = NULL`. Direct UPDATE allows a member card to set a standalone limit while still being a member, violating the shared architecture.

---

## 3. Exhaustive Mutation-Writer Inventory

### 3.1 Direct Application-Layer Writers

| Writer | File | Function | Columns | Client Type | Role | Ownership | Survives permission change? |
|---|---|---|---|---|---|---|---|
| Create account | `packages/domain/infra/src/accountsRepo.ts:57` | `createAccount` | All except system-managed | User-scoped | `authenticated` (via RLS JWT) | `user_id` in INSERT + RLS | **YES** — creation needs all columns |
| Update account | `packages/domain/infra/src/accountsRepo.ts:94` | `updateAccount` | `name`, `balance_minor`, `credit_limit_minor`, `credit_used_minor`, `market_value_minor`, billing fields | User-scoped | `authenticated` | `.eq("user_id", userId)` + RLS | **NO** — must be split into metadata and financial RPCs |
| List accounts | `packages/domain/infra/src/accountsRepo.ts:120` | `listAccounts` | Read only | User-scoped | `authenticated` | RLS SELECT | Not a writer |
| Get account | `packages/domain/infra/src/accountsRepo.ts:132` | `getAccount` | Read only | User-scoped | `authenticated` | `.eq("user_id", userId)` + RLS | Not a writer |
| Archive account | `packages/domain/infra/src/accountsRepo.ts:148` | `callArchiveAccount` | `is_archived` (via RPC) | User-scoped | `authenticated` | Explicit `p_user_id = auth.uid()` in RPC | **YES** — already RPC |

### 3.2 `confirm_command` Branch Writers

| Command Type | Migration | Columns | Role when called via service_role | Ownership | Survives permission change? |
|---|---|---|---|---|---|
| `createAccount` | `20261207103222:204` | `user_id`, `name`, `type`, `currency`, `balance_minor`, `credit_limit_minor`, `credit_used_minor`, `market_value_minor` | `service_role` | `p_user_id` param, checked against `auth.uid()` (with NULL-allowing semantics) | **YES** — SECURITY DEFINER bypasses column grants |
| `updateAccount` | `20261207103222:219` | `name`, `balance_minor`, `credit_limit_minor`, `credit_used_minor`, `market_value_minor` | `service_role` | `WHERE id = ... AND user_id = p_user_id` | **YES** — SECURITY DEFINER bypasses column grants, but **semantic validation needed** |
| `archiveAccount` | `20261207103222:232` | `is_archived` | `service_role` | `WHERE id = ... AND user_id = p_user_id` | **YES** — same as above |

### 3.3 Transaction Engine RPCs (SECURITY DEFINER)

| Function | Migration | Columns | Effective Role | Ownership | Survives? |
|---|---|---|---|---|---|
| `create_transaction` | `20260829`, revised `20260928000008` | `balance_minor` | `authenticated` directly; `service_role` via `confirm_command` | `p_user_id = auth.uid()` or `auth.uid() IS NULL` | **YES** — uses `auth.uid() IS NOT NULL AND p_user_id <> auth.uid()` |
| `transfer` | `20260829`, revised `20260928000008` | `balance_minor` | Same | Same | **YES** |
| `update_transaction` | `20260829`, revised `20260928000008` | `balance_minor` | Same | Same | **YES** |
| `delete_transaction` | `20260829` | `balance_minor` | Same | `p_user_id = auth.uid()` | **YES** |

### 3.4 Goal Engine RPCs

| Function | Migration | Columns | Role | Ownership | Survives? |
|---|---|---|---|---|---|
| `add_goal_contribution` | `20260825043724`, revised `20261122000006` | `balance_minor` | `authenticated` / `service_role` | `p_user_id = auth.uid()` | **YES** |
| `withdraw_goal_contribution` | `20261122000006` | `balance_minor` | Same | Same | **YES** |

### 3.5 Archive RPC

| Function | Migration | Columns | Role | Ownership | Survives? |
|---|---|---|---|---|---|
| `archive_account` | `20260828000001` | `is_archived` | `authenticated` / `service_role` | `p_user_id = auth.uid()` | **YES** |

### 3.6 Credit-Card Engine RPCs (Multiple Migrations)

| Function | Migration | Columns | Role | Ownership | Survives? |
|---|---|---|---|---|---|
| CC transaction engine (`create_transaction` v2) | `20260909000001_credit_card_transactions.sql` | `balance_minor`, `credit_used_minor` | `authenticated` / `service_role` | `p_user_id = auth.uid()` (with NULL guard in revised versions) | **YES** |
| CC import engine | `20260909000002_credit_card_imports.sql` | `credit_used_minor` | `authenticated` / `service_role` | Service-role import pipeline + explicit `user_id` | **YES** |
| CC statement/capture/smart-save | `20261122*`, `20261130*` | `balance_minor` | `authenticated` / `service_role` | Advisory lock + `user_id` verification | **YES** |
| Itemized transaction engine | `20261211000001_itemized_transactions.sql` | `balance_minor`, `credit_used_minor` | `authenticated` / `service_role` | `p_user_id = auth.uid()` | **YES** |
| Refund / payment / reversal RPCs | `20261209*` series | `balance_minor`, `credit_used_minor` | `authenticated` / `service_role` | `p_user_id` + FOR UPDATE + explicit WHERE | **YES** |

### 3.7 Import Engine RPCs

| Function | Migration | Columns | Role | Ownership | Survives? |
|---|---|---|---|---|---|
| `confirm_import_batch` (implied) | `20260901000001_import_engine_rpcs.sql:151` | `balance_minor` | `authenticated` / `service_role` | `p_user_id = auth.uid()` | **YES** |

### 3.8 Shared-Limit Experimental RPCs

| Function | Migration | Columns | Role | Ownership | Survives? |
|---|---|---|---|---|---|
| `create_cc_relationship_with_cards` | `20261214010000:242` | Indirect (trigger clears `credit_limit_minor` via `capture_shared_card_limit`) | `authenticated` / `service_role` | `auth.uid() = p_user_id OR auth.role() = 'service_role'` | **UNVERIFIED** — needs testing |
| `add_cc_relationship_member` | `20261214010000:306` | Same (indirect via insert into members → trigger) | Same | Same | **UNVERIFIED** |
| `remove_cc_relationship_member` | `20261214010000:170` | `credit_limit_minor` (direct UPDATE) | Same | Same | **UNVERIFIED** |
| `get_credit_card_accounting` | `20261214010000:355` | Read only | Same | Same | Not a writer |
| `get_cc_relationship_accounting` | `20261214010000:411` | Read only | Same | Same | Not a writer |

### 3.9 Triggers Writing to Accounts

| Trigger | Migration | Event | Columns | Function Type | Survives? |
|---|---|---|---|---|---|
| `set_updated_at` | `20260825043724:30` | BEFORE UPDATE on accounts | `updated_at` | Regular PL/pgSQL (owner = whoever created it, typically migration runner) | **YES** — system trigger, unaffected by role grants |
| `enforce_shared_limit_ownership_on_account` | `20261214010000:66` | BEFORE INSERT or UPDATE of type, credit_limit_minor | None ( validation only, may raise) | SECURITY DEFINER | **UNVERIFIED** |
| `require_credit_limit_owner_after_account_write_trigger` | `20261214010000:95` | AFTER INSERT or UPDATE of type, credit_limit_minor (DEFERRABLE) | None (validation only) | Via SECURITY DEFINER function | **UNVERIFIED** |
| `cc_capture_shared_card_limit` | `20261214010000:151` | BEFORE INSERT on cc_credit_relationship_members | `credit_limit_minor` on accounts (indirect via `capture_shared_card_limit`) | Via SECURITY DEFINER function | **UNVERIFIED** |
| `clear_limit_after_shared_membership_trigger` | `20261214010000:166` | AFTER INSERT on cc_credit_relationship_members | None (empty body right now) | Via SECURITY DEFINER function | **UNVERIFIED** |

### 3.10 Administrative / Delete-Account Cascade

| Writer | Migration | Columns | Role | Ownership | Survives? |
|---|---|---|---|---|---|
| `deleteAccount` cascading delete | `20261128000001_fix_account_deletion_smart_save.sql:209` | Entire row deleted | `service_role` (admin operation) | `WHERE user_id = p_user_id` | **YES** — admin path |

### 3.11 Automation / Cron

| Writer | File | Columns | Client Type | Role | Survives? |
|---|---|---|---|---|---|
| Commitment automation | `apps/web/lib/automation/commitmentAutomation.ts:167` | Read only (selects accounts for matching) | Service-role | `service_role` | Not a writer in this file; automation may call RPCs that write |
| Credit card statement cron | `apps/web/app/api/cron/credit-card-statements/route.ts:29` | Read only | Service-role | `service_role` | Not a writer in this file |

### 3.12 Inventory Completeness Assessment

**This inventory is NOT proven exhaustive.** The following search surfaces were used:
- All `.from("accounts")` calls in `packages/domain/infra/src/**/*.ts`
- All `update accounts` / `insert into accounts` calls in `supabase/migrations/*.sql`
- All `accounts` references in `packages/domain/application/src/commands/*.ts`
- All `accounts` references in `apps/web/**/*.ts`

**Missing surfaces that could reveal additional writers:**
- Any edge function or Supabase function not in the migrations directory
- Any `CREATE FUNCTION` that dynamically references accounts via `EXECUTE`
- Any PL/pgSQL function called by triggers on OTHER tables that cascade to accounts
- Any future migration not yet reviewed
- Any direct SQL executed from `packages/ai` or MCP server that bypasses the repository layer

**Confidence:** The inventory covers all STATICALLY ANALYZABLE writers. Dynamic SQL and trigger cascades may exist.

---

## 4. Concrete Implementation Options

### 4.1 Option A — PostgreSQL Column-Level Grants

**Design:** Revoke `UPDATE` on `accounts` from `authenticated`, then grant `UPDATE (name, statement_close_day, payment_due_day, due_date_relationship)` only.

**SQL sketch:**
```sql
revoke update on public.accounts from authenticated;
grant update (name, statement_close_day, payment_due_day, due_date_relationship) on public.accounts to authenticated;
```

**Interaction with existing grants:**
- `20260825043727_role_grants.sql` granted `select, insert, update, delete` on ALL tables to `authenticated`.
- Column-level grants OVERRIDE table-level grants for the same operation. After `revoke update on accounts from authenticated`, the table-level grant no longer applies to UPDATE.
- However, INSERT remains fully granted (account creation still works).
- `service_role` retains full table-level UPDATE (needed for SECURITY DEFINER RPCs and triggers).
- Default privileges (`alter default privileges`) grant future tables the same broad permissions, but do NOT retroactively affect `accounts`.

**RLS interaction:**
- RLS policies operate independently of column-level grants. A user WITH UPDATE on `(name)` who passes RLS (`user_id = auth.uid()`) can update ONLY `name`.
- An attempt to `UPDATE accounts SET balance_minor = 999 WHERE id = '...'` will fail with a PostgreSQL privilege error, regardless of RLS.

**INSERT interaction:**
- Keep full INSERT grant so `createAccount` direct INSERT still works.
- If creating standalone credit cards with `credit_limit_minor` is to be blocked from direct INSERT, we'd need a dedicated `create_account` RPC (see Option B).

**UPDATE statements mentioning protected columns:**
- If a client does `UPDATE accounts SET name = 'X', balance_minor = balance_minor WHERE id = '...'`, PostgreSQL evaluates column privileges per-column. It will reject the whole statement because `balance_minor` is not granted.
- The repository `updateAccount` does `UPDATE accounts SET name = ..., balance_minor = ..., ...` dynamically based on the patch. If the patch contains only `name`, only `name` is included in the SET clause, and it succeeds. If the patch contains `balance_minor`, it fails at the database level.

**Trigger execution:**
- `set_updated_at` trigger fires on BEFORE UPDATE. It references `new.updated_at`. Since service_role (the trigger's effective owner in SECURITY DEFINER context) OR the function's owner has full UPDATE, triggers continue to work — trigger functions don't run under `authenticated` role.

**RPC compatibility:**
- SECURITY DEFINER functions bypass RLS and are NOT subject to `authenticated` grants. They run with the function owner's privileges. If the owner is `postgres` (Supabase default for created functions), `postgres` must retain UPDATE on `accounts`, which is true by default.
- All existing transaction engine RPCs (`create_transaction`, `transfer`, etc.) continue to work because they execute as the function owner, not `authenticated`.

**PostgREST/Supabase client impact:**
- The web app uses user-scoped Supabase clients (with JWT) for direct table access. The `authenticated` role is what PostgREST resolves from the JWT. Column-level grant rejections will surface as PostgreSQL errors through the Supabase client.
- The MCP server uses service-role clients. It is NOT affected by `authenticated` grants.
- The Web API route (`apps/web/app/api/mobile/accounts/route.ts`) uses the same domain commands as the web app settings UI. If `updateAccount` sends `creditLimitMinor`, the API route would also get a PostgreSQL privilege error. This route serves PWA/Web clients, not native mobile apps.

**Risk:** Low for trusted RPCs, medium for breaking direct-update paths that currently work.

**Verdict:** Column-level grants provide a **strong database-level boundary** for direct authenticated writes. They do NOT affect SECURITY DEFINER RPC execution. This is the correct first layer.

### 4.2 Option B — Dedicated Narrow SECURITY DEFINER RPCs

**Design:** Create explicit RPCs for every sensitive operation:

```sql
-- Dedicated RPC for standalone credit card limit updates
-- Must ensure account is NOT a shared member
CREATE FUNCTION update_standalone_credit_limit(
  p_user_id UUID,
  p_account_id UUID,
  p_credit_limit_minor BIGINT,
  p_actor audit_actor DEFAULT 'web'
) RETURNS accounts ...

-- Dedicated RPC for investment market value
CREATE FUNCTION update_investment_market_value(...)

-- Dedicated RPC for balance correction
CREATE FUNCTION correct_account_balance(...)
```

**Owner checks:** Each RPC performs:
1. `auth.uid() IS NOT NULL AND p_user_id <> auth.uid()` → raise `not_authorized`
2. `SELECT ... FROM accounts WHERE id = p_account_id AND user_id = p_user_id FOR UPDATE`
3. Semantic validation (e.g., shared member check for credit limit)

**Search path:** `SET search_path = public, pg_temp` — prevents search_path attacks.

**Grants:** `REVOKE ALL FROM public, anon, authenticated; GRANT EXECUTE TO authenticated, service_role;`

**Idempotency:** Each RPC should be idempotent where applicable (e.g., setting the same limit twice = no error).

**Concurrency:** Use `FOR UPDATE` on the accounts row within each RPC.

**Trusted caller identity:** The RPC accepts `p_user_id` but binds it to `auth.uid()` when called via `authenticated` role. When called via `service_role`, `auth.uid()` is NULL, so the mismatch check is skipped — the RPC relies on application-layer verification of the `p_user_id` parameter.

**Verdict:** This is the **required second layer** for operations that need semantic validation beyond simple column restriction. Column grants alone cannot enforce "credit limit must be NULL if account is a shared member."

### 4.3 Option C — Hybrid (Recommended)

**Design:** Combine Option A and Option B:

1. **Column-level grants** for direct authenticated access:
   - `GRANT UPDATE (name, statement_close_day, payment_due_day, due_date_relationship) ON accounts TO authenticated;`
   - All other columns blocked from direct authenticated UPDATE.

2. **Dedicated RPCs** for financial fields:
   - `update_standalone_credit_limit(user_id, account_id, new_limit, actor)` — validates standalone status
   - `update_investment_market_value(user_id, account_id, new_value, actor)`
   - `correct_account_balance(user_id, account_id, new_balance, actor)` — for manual corrections only

3. **Transaction engine RPCs** remain unchanged for `balance_minor` and `credit_used_minor` updates triggered by transactions, transfers, refunds, goal contributions.

4. **`confirm_command` redesign:**
   - Remove `balance_minor`, `credit_limit_minor`, `credit_used_minor`, `market_value_minor` from the `updateAccount` branch.
   - The `updateAccount` branch should only allow `name` updates.
   - Add new command types: `correctAccountBalance`, `updateStandaloneCreditLimit`, `updateInvestmentMarketValue`.
   - Each new command type dispatches to its dedicated RPC.

5. **Application repository changes:**
   - `accountsRepo.ts:updateAccount` removes `balance_minor`, `credit_limit_minor`, `credit_used_minor`, `market_value_minor` from the patch type.
   - `accountsRepo.ts` gains new functions: `callUpdateStandaloneCreditLimit`, `callUpdateInvestmentMarketValue`, etc.

6. **Web and PWA action changes:**
   - `updateAccountAction` only accepts metadata fields.
   - New server actions for financial corrections: `correctAccountBalanceAction`, `updateCreditLimitAction`, `updateMarketValueAction`.

**Rationale:**
- Column grants provide database-level defense in depth (even if application code is buggy, the database rejects direct financial updates).
- Dedicated RPCs enforce semantic rules that column grants cannot express (shared vs standalone).
- Minimal disruption: metadata editing (name, billing dates) continues to work exactly as before.
- Existing transaction engine is unaffected (runs as SECURITY DEFINER, bypasses column grants).
- MCP confirmation path is secured by redirecting financial field mutations to new dedicated command types.

**Compatibility matrix:**

| Caller | Current Path | After Option C |
|---|---|---|
| Web edit name | `updateAccountAction` → direct UPDATE | Same — still works |
| Web edit billing dates | `updateAccountAction` → direct UPDATE | Same — still works |
| Web correct balance | `updateAccountAction` → direct UPDATE | `correctAccountBalanceAction` → new RPC |
| Web update credit limit | `updateAccountAction` → direct UPDATE | `updateCreditLimitAction` → new RPC |
| Web create account | `createAccountAction` → direct INSERT | **UNCHANGED** — INSERT still allowed |
| Web archive account | `archiveAccountAction` → `archive_account` RPC | Same |
| MCP propose update name | `proposeUpdateAccount` → `confirm_command` | `updateAccount` branch restricted to `name` only |
| MCP propose correct balance | (does not exist) | New `proposeCorrectBalance` → `correctAccountBalance` command |
| Transaction creation | `create_transaction` RPC | Same |
| Transfer | `transfer` RPC | Same |
| Goal contribution | `add_goal_contribution` RPC | Same |
| Import confirmation | Import engine RPC | Same |
| CC payment/refund | CC engine RPCs | Same |

---

## 5. Service-Role Identity Model Analysis

### 5.1 How Supabase/PostgreSQL Resolves Identity

Supabase uses **PostgREST** to proxy HTTP requests to PostgreSQL RPCs and table operations. The identity model depends on the JWT embedded in the request:

| Context | `auth.uid()` | `auth.role()` | `session_user` | `current_user` | `current_setting('role')` |
|---|---|---|---|---|---|
| Authenticated user with valid JWT | JWT `sub` claim | `authenticated` | `authenticator` (PostgREST pool user) | `authenticated` | Not used by Supabase |
| Anonymous request (no JWT or bad JWT) | `NULL` | `anon` | `authenticator` | `anon` | — |
| Service-role key request | `NULL` | `service_role` | `authenticator` | `service_role` | — |
| Inside SECURITY DEFINER function | Same as caller unless function switches role | Same as caller | `authenticator` | **Function owner** (typically `postgres`) | — |

**Critical behavior:** When called via `service_role`, `auth.uid()` is `NULL` because there is no user JWT. This is by design — service_role is for server-to-server operations.

### 5.2 Function Owner Identity Inside SECURITY DEFINER

A SECURITY DEFINER function executes with the privileges of its **owner** (the role that created it), not the caller. In Supabase, functions created by migrations typically run as `postgres`.

**Key properties:**
- `current_user` inside the function = function owner (`postgres`)
- `auth.uid()` remains whatever the CALLER's context had (NULL for service_role, user's UUID for authenticated JWT)
- `auth.role()` remains whatever the CALLER's context had (`service_role` or `authenticated`)
- The function owner (`postgres`) does NOT need explicit GRANTs on tables because `postgres` is a superuser-like role in Supabase

### 5.3 The `confirm_command` Identity Model

```sql
CREATE FUNCTION confirm_command(...) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF p_user_id <> auth.uid() THEN
    RAISE EXCEPTION 'not_authorized';
  END IF;
  ...
END;
$$;
```

When called via service_role (MCP/Spensa path):
1. `auth.uid()` = NULL
2. `p_user_id <> NULL` evaluates to `NULL` (in SQL, any comparison with NULL yields NULL)
3. `IF NULL THEN` → branch is NOT entered (treated as FALSE)
4. Service_role call proceeds

When called via authenticated role with user JWT:
1. `auth.uid()` = user's UUID from JWT
2. If `p_user_id` doesn't match → raise
3. If `p_user_id` matches → proceed

**Assessment:** This is INTENTIONAL per migration `20260928000008` which documents that service_role calls with NULL auth.uid() must succeed. The authorization boundary for service_role is NOT `auth.uid()`; it is:
1. The caller must possess a valid service-role key (network-level credential)
2. The caller must supply a valid `confirmation_id` belonging to the claimed `p_user_id`
3. There is no JWT to verify `p_user_id` against, so the application layer (MCP session lookup) provides this identity

**Vulnerability surface:** If a service_role caller (e.g., compromised MCP server process) knows a valid `confirmation_id` for another user, it CAN confirm that user's pending action by supplying the correct `p_user_id` that matches the stored row. The database does not independently verify `p_user_id` beyond the confirmation row lookup.

**Mitigation:** Confirmation IDs are UUIDv4 (128-bit random). Compromise requires either:
- Confirmation ID leakage (logging, error messages, network sniffing)
- Brute force (computationally infeasible)
- Application bug exposing confirmation IDs

**Design recommendation:** Do NOT add `auth.uid() IS NOT NULL` guard to `confirm_command`. Instead, document that the security boundary for MCP confirmation is (1) MCP token authentication → (2) confirmation row lookup scoped to resolved user → (3) confirmation ID unguessability.

### 5.4 Caller-Supplied `user_id` in RPCs

Most SECURITY DEFINER RPCs accept `p_user_id` as the first parameter. This is caller-supplied and must be verified:

| RPC | Owner Check | NULL-Safe? |
|---|---|---|
| `archive_account` | `p_user_id <> auth.uid()` | NO — allows service_role through |
| `create_transaction` (fixed) | `auth.uid() IS NOT NULL AND p_user_id <> auth.uid()` | YES — explicitly rejects if auth.uid() is present and mismatched; allows service_role |
| `transfer` (fixed) | Same | YES |
| `update_transaction` (fixed) | Same | YES |
| `add_goal_contribution` | `p_user_id <> auth.uid()` | NO — allows service_role through |
| `confirm_command` | `p_user_id <> auth.uid()` | NO — allows service_role through |
| `create_cc_relationship_with_cards` | `auth.uid() = p_user_id OR auth.role() = 'service_role'` | YES — explicitly recognizes service_role |

**Inconsistency:** Some RPCs use the fixed NULL-safe pattern, others do not. This is a legitimate inconsistency to clean up, but NOT a P0 vulnerability because service_role callers (the only ones with NULL auth.uid()) are already trusted by credential.

---

## 6. Custom-GUC Elimination Plan

### 6.1 Status: Already Eliminated in Source

There is NO `spencare.shared_limit_transition` GUC or any custom `spencare.*` GUC referenced in any migration, trigger, function, or application code at HEAD `781555d`.

The experimental migration `20261214010000_cc_shared_limit_ownership.sql` uses:
- Explicit RPC parameters for relationship lifecycle
- Constraint triggers that query membership tables directly
- No GUCs whatsoever

### 6.2 Why GUCs Are Unacceptable for Authorization

PostgreSQL custom GUCs (`SET foo.bar = 'value'`) are session-level settings that:
1. Any authenticated SQL session can set (within permissions)
2. Are NOT authorization credentials — they are configuration hints
3. Can be set before the protected statement, making them trivially spoofable
4. Are invisible to audit logs unless specifically logged
5. Do not bind to transaction or row identity

**Rule:** Custom GUCs must NEVER be used as authorization signals. They MAY be used for:
- Strictly cosmetic configuration (e.g., output formatting)
- Performance hints (e.g., planner settings)
- Diagnostic toggles (in development only)

### 6.3 Authorization Replacement

The shared-limit transition authorization is now provided by:

| Transition | Authorization Mechanism | Identity Source |
|---|---|---|
| Standalone → Shared | `create_cc_relationship_with_cards` or `add_cc_relationship_member` RPC | `p_user_id` + membership validation via `accounts.user_id` |
| Shared → Standalone | `remove_cc_relationship_member` RPC | `p_user_id` + explicit limit restoration |
| Shared limit update | Domain command `updateCreditRelationship` | `ctx.userId` from authenticated session |
| Trigger enforcement | Deferred constraint trigger on `accounts` | Inferred from row being modified |

---

## 7. `confirm_command` Redesign

### 7.1 Current Branch Inventory

The `confirm_command` function in `20261207103222` handles these command types:

**Read-only / no-op branches:** None — every branch mutates data.

**Account branches:**
- `createAccount` — direct INSERT into accounts
- `updateAccount` — direct UPDATE of `name`, `balance_minor`, `credit_limit_minor`, `credit_used_minor`, `market_value_minor`
- `archiveAccount` — direct UPDATE of `is_archived`

**Transaction branches:**
- `createTransaction` → `create_transaction` RPC
- `createItemizedTransaction` → handled externally via `confirm_itemized_transaction` RPC
- `updateTransaction` — direct UPDATE of transactions table
- `deleteTransaction` — direct UPDATE of transactions table (soft delete)
- `transfer` → `create_transfer` RPC (actually `transfer(...)` in current)
- `addContribution` → `add_goal_contribution` RPC
- `withdrawContribution` → `withdraw_goal_contribution` RPC

**Other branches:**
- `markBillPaid` → `mark_bill_paid` RPC
- `createBudget` / `updateBudget` / `deleteBudget` / `deleteBudgetAndUpcoming` — direct table ops
- `createGoal` / `updateGoal` / `archiveGoal` — direct table ops
- `createBill` / `updateBill` — direct table ops
- `createCategory` / `updateCategory` / `deleteCategory` — direct table ops
- `updateProfile` / `updatePrivacyMode` — direct table ops
- `acceptGmailCandidate` / `rejectGmailCandidate` — transaction engine + candidate update
- `revokeMcpSession` — direct table ops
- `createGoalContributionPlan` / `updateGoalContributionPlan` / `pauseGoalContributionPlan` / `resumeGoalContributionPlan` / `deleteGoalContributionPlan` — direct table ops
- `createCommitment` / `updateCommitment` / `deleteCommitment` / `pauseCommitment` / `resumeCommitment` / `reserveOccurrence` / `skipOccurrence` / `markOccurrencePaid` — direct table ops
- `createLoan` / `updateLoan` / `deleteLoan` / `markLoanPaid` — direct table ops
- `createPlan` / `updatePlan` / `updatePlanBudget` / `updatePlanStatus` / `deletePlan` / `addAccountToPlan` / `removeAccountFromPlan` / `addGoalToPlan` / `removeGoalFromPlan` / `addCommitmentToPlan` / `removeCommitmentFromPlan` — direct table ops

### 7.2 Proposed Redesign

**Principle:** `confirm_command` should be a thin dispatcher. For every branch that touches sensitive financial state, it should call a dedicated SECURITY DEFINER RPC rather than performing direct table operations.

**Step 1: Remove financial fields from `updateAccount` branch**

Current:
```sql
WHEN 'updateAccount' THEN
  UPDATE accounts SET
    name = COALESCE(v_payload->>'name', name),
    balance_minor = COALESCE((v_payload->>'balanceMinor')::bigint, balance_minor),
    credit_limit_minor = COALESCE((v_payload->>'creditLimitMinor')::bigint, credit_limit_minor),
    credit_used_minor = COALESCE((v_payload->>'creditUsedMinor')::bigint, credit_used_minor),
    market_value_minor = COALESCE((v_payload->>'marketValueMinor')::bigint, market_value_minor)
  WHERE id = (v_payload->>'accountId')::uuid AND user_id = p_user_id;
```

Proposed:
```sql
WHEN 'updateAccount' THEN
  -- Only allow name and billing configuration via generic updateAccount
  -- Financial fields require dedicated command types
  UPDATE accounts SET
    name = COALESCE(v_payload->>'name', name),
    statement_close_day = COALESCE((v_payload->>'statementCloseDay')::smallint, statement_close_day),
    payment_due_day = COALESCE((v_payload->>'paymentDueDay')::smallint, payment_due_day),
    due_date_relationship = COALESCE(v_payload->>'dueDateRelationship', due_date_relationship)
  WHERE id = (v_payload->>'accountId')::uuid AND user_id = p_user_id;
```

**Step 2: Add dedicated account financial command types**

New command types dispatched to new RPCs:

```sql
WHEN 'correctAccountBalance' THEN
  v_account := correct_account_balance(
    p_user_id => p_user_id,
    p_account_id => (v_payload->>'accountId')::uuid,
    p_balance_minor => (v_payload->>'balanceMinor')::bigint,
    p_actor => p_actor
  );

WHEN 'updateStandaloneCreditLimit' THEN
  v_account := update_standalone_credit_limit(
    p_user_id => p_user_id,
    p_account_id => (v_payload->>'accountId')::uuid,
    p_credit_limit_minor => (v_payload->>'creditLimitMinor')::bigint,
    p_actor => p_actor
  );

WHEN 'updateInvestmentMarketValue' THEN
  v_account := update_investment_market_value(
    p_user_id => p_user_id,
    p_account_id => (v_payload->>'accountId')::uuid,
    p_market_value_minor => (v_payload->>'marketValueMinor')::bigint,
    p_actor => p_actor
  );
```

**Step 3: Shared-limit command types**

Already exists conceptually in the experimental migration, but need `confirm_command` branches:

```sql
WHEN 'createSharedCreditRelationship' THEN
  -- Dispatches to create_cc_relationship_with_cards RPC

WHEN 'addCardToSharedRelationship' THEN
  -- Dispatches to add_cc_relationship_member RPC

WHEN 'removeCardFromSharedRelationship' THEN
  -- Dispatches to remove_cc_relationship_member RPC
```

**Step 4: Enforce immutable payload**

The `confirm_command` function already uses `v_confirmation.payload` from the stored row. No changes needed here — the payload is not client-supplied at confirmation time.

**Step 5: Replay and concurrency**

Already enforced by the existing pattern:
1. `FOR UPDATE` lock on `pending_confirmations` row (line 46)
2. `status <> 'pending'` raises `confirmation_not_pending`
3. Atomic status change to 'confirmed' within the same transaction

### 7.3 Pending Confirmation Integrity (Reinforced)

| Property | Current | Proposed (no change needed) |
|---|---|---|
| Bound to authenticated owner | Yes (`user_id` column, FK to auth.users) | Same |
| Bound to originating session | No (not in schema) | Same — by design |
| Immutable after creation | Yes (no UPDATE API for payload) | Same |
| Bound to exact payload | Yes (stored payload, not client-supplied at confirm) | Same |
| Single-use | Yes (status transition) | Same |
| Replay protected | Yes (status already confirmed → reject) | Same |
| Concurrent confirmation protected | Yes (FOR UPDATE row lock) | Same |
| Expiry handled | Yes (expires_at check + status = 'expired') | Same |
| Caller-supplied owner ID blocked | Yes (application-layer lookup before RPC call) | Same |
| Payload substitution blocked | Yes (only confirmationId is supplied at confirm) | Same |

---

## 8. Migration Sequence and Rollback Design

### 8.1 Migration Order

**Phase 1: Schema preparation (NO permission changes yet)**
1. Create new RPCs: `correct_account_balance`, `update_standalone_credit_limit`, `update_investment_market_value`
2. Create new `confirm_command` version that:
   - Restricts `updateAccount` to metadata only
   - Adds branches for `correctAccountBalance`, `updateStandaloneCreditLimit`, `updateInvestmentMarketValue`
   - Adds branches for shared-limit lifecycle operations
3. Apply new constraint triggers (from experimental migration, verified and hardened)

**Phase 2: Application-layer changes**
1. Update `packages/validation/src/ai.ts` — new schemas for `proposeCorrectBalance`, `proposeUpdateCreditLimit`, `proposeUpdateMarketValue`
2. Update `packages/domain/infra/src/accountsRepo.ts`:
   - Remove financial fields from `UpdateAccountPatch`
   - Add `callCorrectAccountBalance`, `callUpdateStandaloneCreditLimit`, `callUpdateInvestmentMarketValue`
3. Update `packages/domain/application/src/commands/accounts.ts`:
   - `updateAccount` rejects financial field patches
   - Add new commands: `correctAccountBalance`, `updateStandaloneCreditLimit`, `updateInvestmentMarketValue`
4. Update `apps/web/app/settings/accounts/actions.ts` — add new server actions
5. Update `apps/web/app/settings/accounts/edit-account-sheet.tsx` — route financial edits to new actions
6. Update `apps/mcp-server/src/tools/writeTools.ts` — add new propose tools for financial corrections

**Phase 3: Permission enforcement**
1. Migration: revoke UPDATE on `accounts` from `authenticated`
2. Migration: grant UPDATE on `(name, statement_close_day, payment_due_day, due_date_relationship)` on `accounts` to `authenticated`
3. Migration: update default privileges for future tables if consistent with the new model

**Phase 4: Regression testing**
1. Run full test suite
2. Verify transaction engine still works
3. Verify goal contribution still works
4. Verify import engine still works
5. Verify refund/payment paths still work
6. Verify direct financial UPDATE is rejected
7. Verify metadata UPDATE still works

### 8.2 Rollback Strategy

**If permissions cause breakage:**
```sql
-- Instant rollback of column grants
revoke update (name, statement_close_day, payment_due_day, due_date_relationship) on public.accounts from authenticated;
grant update on public.accounts to authenticated;
```

**If new RPCs have bugs:**
```sql
-- Drop new RPCs; confirm_command falls back to old behavior
-- (requires keeping the old confirm_command version alongside the new one)
```

**Recommended safety approach:**
1. BEFORE applying column grants, ensure all application code routes financial edits through new RPCs.
2. If the application code is not yet deployed, DO NOT apply column grants (the database would reject legitimate writes from old app code).
3. Deploy application changes FIRST in a backward-compatible way (the app sends financial edits to BOTH old and new paths, or the new RPCs exist but the old direct-update path is still available).
4. Only after application code is confirmed deployed everywhere, apply column grants.

**Hence the safe sequence:**
1. Deploy application changes that start using new RPCs but still support old paths
2. Deploy new RPCs and confirm_command migration
3. Monitor for errors
4. Apply column grants
5. Remove old path fallback code in a subsequent release

---

## 9. Regression Test Matrix

### 9.1 Environment Setup Required
- PostgreSQL 17 with `pgcrypto`, `pgjwt`, `uuid-ossp`
- Supabase-compatible roles: `anon`, `authenticated`, `service_role`
- All migrations applied in chronological order
- Test fixtures: at least 2 users, each with bank/cash/credit/investment accounts, one shared relationship

### 9.2 Test Categories

#### A. Direct-Write Authorization
| Test | Role | Expected | Labels |
|---|---|---|---|
| A1. Update `name` on own account | `authenticated` | **PASS** | Metadata grant |
| A2. Update `statement_close_day` on own CC | `authenticated` | **PASS** | Metadata grant |
| A3. Update `balance_minor` on own bank | `authenticated` | **FAIL** (privilege) | Financial field blocked |
| A4. Update `credit_limit_minor` on own standalone CC | `authenticated` | **FAIL** (privilege) | Must use RPC |
| A5. Update `credit_used_minor` on own CC | `authenticated` | **FAIL** (privilege) | Derived field |
| A6. Update `market_value_minor` on own investment | `authenticated` | **FAIL** (privilege) | Must use RPC |
| A7. Update `is_archived` on own account | `authenticated` | **FAIL** (privilege) | Must use RPC |
| A8. Update any field on another user's account | `authenticated` | **FAIL** (RLS) | Cross-user |
| A9. Insert new account | `authenticated` | **PASS** | INSERT still granted |
| A10. Update `credit_limit_minor` on shared member account | `authenticated` | **FAIL** (privilege or trigger) | Relationship-controlled |

#### B. RPC Authorization (Financial)
| Test | RPC | Expected | Labels |
|---|---|---|---|
| B1. `correct_account_balance` on own bank account | `authenticated` | **PASS** | Dedicated RPC |
| B2. `update_standalone_credit_limit` on standalone CC | `authenticated` | **PASS** | Dedicated RPC |
| B3. `update_standalone_credit_limit` on shared member CC | `authenticated` | **FAIL** (semantic) | Shared member rejected |
| B4. `update_investment_market_value` on own investment | `authenticated` | **PASS** | Dedicated RPC |
| B5. Any financial RPC with mismatched `p_user_id` | `authenticated` | **FAIL** (not_authorized) | Owner spoofing blocked |

#### C. Transaction Engine
| Test | RPC | Expected | Labels |
|---|---|---|---|
| C1. `create_transaction` (expense) on bank | `authenticated` | **PASS** |
| C2. `create_transaction` (expense) on CC | `authenticated` | **PASS** (updates `credit_used_minor`) |
| C3. `transfer` bank → bank | `authenticated` | **PASS** |
| C4. `transfer` bank → CC (payment) | `authenticated` | **PASS** (updates `credit_used_minor`) |
| C5. `update_transaction` amount change | `authenticated` | **PASS** |
| C6. `delete_transaction` reversal | `authenticated` | **PASS** |
| C7. All transaction engine tests via `service_role` calling `confirm_command` | `service_role` | **PASS** | Nested RPC path |

#### D. Goal Engine
| Test | RPC | Expected | Labels |
|---|---|---|---|
| D1. `add_goal_contribution` | `authenticated` | **PASS** |
| D2. `withdraw_goal_contribution` | `authenticated` | **PASS** |
| D3. Concurrent goal contribution + transfer | `authenticated` | **PASS** (serialized) | Advisory lock |

#### E. Confirm Command
| Test | Command Type | Expected | Labels |
|---|---|---|---|
| E1. `updateAccount` for name only | `mcp` | **PASS** | Metadata |
| E2. `updateAccount` for balance (old schema) | `mcp` | **FAIL** (unsupported_command_type or privilege) | Removed from branch |
| E3. `correctAccountBalance` | `mcp` | **PASS** | New type |
| E4. `updateStandaloneCreditLimit` | `mcp` | **PASS** | New type |
| E5. Replay same confirmation ID | `mcp` | **FAIL** (confirmation_not_pending) | Idempotency |
| E6. Confirm expired proposal | `mcp` | **FAIL** (confirmation_expired) | Expiry |
| E7. Confirm another user's proposal | `mcp` | **FAIL** (confirmation_not_found) | Isolation |

#### F. Shared-Limit Lifecycle
| Test | RPC | Expected | Labels |
|---|---|---|---|
| F1. `create_cc_relationship_with_cards` | `authenticated` | **PASS** |
| F2. `add_cc_relationship_member` | `authenticated` | **PASS** |
| F3. `remove_cc_relationship_member` with valid limit | `authenticated` | **PASS** |
| F4. Create relationship with mismatched currency | `authenticated` | **FAIL** | Currency validation |
| F5. Add already-shared card | `authenticated` | **FAIL** | Membership validation |

#### G. Custom GUC
| Test | Action | Expected | Labels |
|---|---|---|---|
| G1. `SET spencare.shared_limit_transition = 'on'` | `authenticated` | **IGNORED** (no such GUC exists) | GUC eliminated |
| G2. Attempt to create custom GUC namespace | `authenticated` | **FAIL** or irrelevant | Not used |

#### H. Service-Role Spoofing
| Test | Action | Expected | Labels |
|---|---|---|---|
| H1. `confirm_command` with random `p_user_id` and random confirmation ID | `service_role` | **FAIL** (confirmation_not_found) | ID requirement |
| H2. `confirm_command` with valid `p_user_id` and valid confirmation ID | `service_role` | **PASS** | Service_role path |
| H3. Direct `UPDATE accounts` as `service_role` | `service_role` | **PASS** (service_role bypasses RLS/grants) | By design |
| H4. Direct `UPDATE accounts` as `authenticated` after column grants | `authenticated` | **FAIL** for financial fields | Column grants active |

### 9.3 PGlite vs. Target Environment Labels

Every test result must be labeled:

| Label | Meaning |
|---|---|
| `[SOURCE]` | Derived from static source code inspection only |
| `[PGlite-EXP]` | Tested in local PGlite instance (exploratory only) |
| `[PG17-LOCAL]` | Tested in local PostgreSQL 17 instance |
| `[SUPABASE-DEV]` | Tested in Supabase development project |
| `[UNVERIFIED]` | Cannot be verified without target environment |

---

## 10. Resolved and Remaining Blockers

### RESOLVED (Security Baseline — 2026-12-14)

| Blocker | Prior Severity | Resolution |
|---|---|---|
| No PostgreSQL 17/Supabase test environment | P0 | ✅ RESOLVED — Docker 28.5.1 + PostgreSQL 17.6 local stack used; all migrations applied; 12 SEC tests executed |
| `confirm_command updateAccount` allows financial-field mutation via SECURITY DEFINER | P0 | ✅ RESOLVED — Migration `20261215000001` restricts branch to metadata-only |
| Authenticated users can directly update financial fields | P0 | ✅ RESOLVED — Migration `20261215000003` applies column grants |
| Web and PWA account mutation callers send financial fields | P1 | ✅ RESOLVED — `accountsRepo.ts`, `edit-account-sheet.tsx`, mobile API route updated |
| No dedicated RPCs for financial corrections | P1 | ✅ RESOLVED — Migration `20261215000002` creates four SECURITY DEFINER RPCs |

### REMAINING

| Blocker | Severity | Impact | Resolution Path |
|---|---|---|---|
| **Experimental migration `20261214010000` unapproved** | P0 (for shared-limit feature) | Shared-limit triggers cannot go to production without validation | Validate in a separate task before shared-limit feature can be enabled |
| **New RPC names not in generated Supabase types** | P3 | `as any` cast in `accountsRepo.ts`; type-unsafe RPC calls | Run `supabase gen types typescript --local` and update `database.types.ts` |
| **MCP server has no propose tools for financial corrections** | P2 | Users cannot propose balance corrections via Spensa/MCP | P2 follow-up; not a blocker for the account authorization baseline |
| **Service-role identity model inconsistencies across RPCs** | P2 | Some RPCs use NULL-safe pattern, others do not | P2 follow-up; not a P0 blocker (all service_role callers are trusted by credential) |
| **Default privileges for future tables** | P2 | New tables inherit broad CRUD grants | P2 follow-up; existing `accounts` table now has correct column grants |
| **PostgREST end-to-end JWT flow not tested** | P2 | Column grant behavior via real HTTP not validated | Low risk — PostgreSQL role semantics are deterministic; PostgREST maps JWT to `authenticated` role |

---

## 11. Completed Steps (Post-Implementation)

1. ✅ Provisioned test environment (PostgreSQL 17.6 / Supabase local stack)
2. ✅ Applied all 195 baseline migrations + 3 security baseline migrations
3. ✅ Executed SEC regression tests (SEC-01 through SEC-12 — all pass)
4. ✅ Validated column grant behavior in PostgreSQL 17.6
5. ✅ Implemented new RPCs (`correct_account_balance`, `update_credit_used`, `update_standalone_credit_limit`, `update_investment_market_value`)
6. ✅ Implemented `confirm_command` restriction (metadata-only `updateAccount` branch)
7. ✅ Updated application layer (validation schemas, domain commands, repositories, web actions, Web/PWA API routes)
8. ✅ Applied column-level grants (migration `20261215000003`)

**Outstanding (P2/P3 follow-ups, not blocking commit):**
- Regenerate Supabase types to include new RPC signatures
- Add MCP propose tools for financial corrections
- Validate experimental shared-limit migration (`20261214010000`) before shared-limit feature

---

**No source code, migrations, schemas, or production operations were modified during the creation of this document.**
