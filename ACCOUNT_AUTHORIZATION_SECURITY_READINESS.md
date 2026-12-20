# ACCOUNT AUTHORIZATION SECURITY READINESS

## Spencare P0 — Account Mutation Authorization Baseline

**Worktree:** `/Users/santhoshs/Desktop/spencare/.claude/worktrees/feat-cc-shared-limit-mad`  
**Branch:** `feat/cc-shared-limit-mad`  
**HEAD:** `781555d`  
**Updated:** 2026-12-14  
**Status:** SECURITY BASELINE COMPLETE — CLEARED FOR COMMIT  

---

## A. Executive Verdict

**CLEARED.** The P0 account mutation security baseline is implemented, validated against PostgreSQL 17.6, and all regression tests pass.

### What is now proven

- **Direct financial-field mutation is blocked.** Authenticated users cannot directly UPDATE `balance_minor`, `credit_limit_minor`, `credit_used_minor`, `market_value_minor`, `type`, or `currency` on their own accounts. Column-level grants enforce this at the database layer, independent of RLS.

- **`confirm_command updateAccount` branch no longer mutates financial fields.** The SECURITY DEFINER bypass path is closed. Any `updateAccount` confirmation payload containing a financial field (`balanceMinor`, `creditLimitMinor`, `creditUsedMinor`, `marketValueMinor`) is rejected with `unsupported_field_in_updateAccount`. Metadata-only payloads continue to work.

- **Financial corrections have dedicated authorized paths.** Four SECURITY DEFINER RPCs provide the only authorized mutation path for each financial field: `correct_account_balance`, `update_credit_used`, `update_standalone_credit_limit`, `update_investment_market_value`. Each performs ownership verification, account-type validation, value validation, row locking, and audit logging.

- **Cross-user isolation, ownership transfer protection, replay prevention, and confirmation expiry all pass.**

- **1540 unit/integration tests pass. TypeScript clean across all packages. Production build clean.**

### What remains incomplete (not P0 blockers)

- Generated Supabase types (`database.types.ts`) do not include the four new RPCs — temporary `as any` cast in `accountsRepo.ts`; no runtime risk.
- MCP write tools do not yet offer financial correction proposals (acceptable; Spensa cannot propose balance corrections via MCP).
- Experimental shared-limit migration (`20261214010000`) remains unapproved and unapplied.
- PostgREST HTTP flow with column grants not tested end-to-end via real HTTP (local psql role simulation used).

---

## B. Security Boundary: What Is Protected and How

### B.1 Protected Financial Fields

| Column | Protection Mechanism | Authorized Mutation Path |
|---|---|---|
| `balance_minor` | Column grant revoked for `authenticated` | `create_transaction`, `transfer`, `update_transaction`, `delete_transaction`, goal RPCs, `correct_account_balance` RPC |
| `credit_limit_minor` | Column grant revoked for `authenticated` | `createAccount` (at creation only), `update_standalone_credit_limit` RPC (standalone CC only), shared-limit relationship RPCs |
| `credit_used_minor` | Column grant revoked for `authenticated` | CC transaction engine, `update_credit_used` RPC |
| `market_value_minor` | Column grant revoked for `authenticated` | `update_investment_market_value` RPC |
| `type` | Column grant revoked for `authenticated` | `createAccount` only |
| `currency` | Column grant revoked for `authenticated` | `createAccount` only |

### B.2 Permitted Direct Writes for `authenticated`

After `20261215000003`, `authenticated` can only UPDATE:
- `name` — account display name
- `statement_close_day` — credit card billing config
- `payment_due_day` — credit card billing config
- `due_date_relationship` — credit card billing config

RLS still applies — the row must have `user_id = auth.uid()`.

### B.3 `confirm_command updateAccount` Restriction

Migration `20261215000001` replaces the financial-field UPDATE in `confirm_command_pre_refund`'s `updateAccount` branch with:

```sql
-- (new branch — metadata only)
if v_payload ?| array['balanceMinor','creditLimitMinor','creditUsedMinor','marketValueMinor'] then
  raise exception 'unsupported_field_in_updateAccount';
end if;
update accounts set
  name                  = coalesce(v_payload->>'name', name),
  statement_close_day   = coalesce((v_payload->>'statementCloseDay')::smallint, statement_close_day),
  payment_due_day       = coalesce((v_payload->>'paymentDueDay')::smallint, payment_due_day),
  due_date_relationship = coalesce(v_payload->>'dueDateRelationship', due_date_relationship),
  updated_at            = now()
where id = (v_payload->>'accountId')::uuid and user_id = p_user_id
returning * into v_account;
```

**Why this matters:** `confirm_command_pre_refund` is SECURITY DEFINER (runs as `postgres`). Column-level grants on `accounts` for `authenticated` do NOT apply inside a SECURITY DEFINER function. This restriction is therefore the actual security boundary, not the column grants. The column grants provide defense-in-depth for direct PostgREST calls only.

### B.4 Financial Correction RPC Authorization

Each RPC (`correct_account_balance`, `update_credit_used`, `update_standalone_credit_limit`, `update_investment_market_value`) performs:

```sql
-- 1. Caller identity check
if auth.uid() is distinct from p_user_id
   and current_setting('role', true) is distinct from 'service_role' then
  raise exception 'not_authorized';
end if;

-- 2. Row lock + ownership check
select * into v_account from accounts
  where id = p_account_id and user_id = p_user_id
  for update;
if not found then raise exception 'account_not_found'; end if;

-- 3. Account type check (varies by RPC)
if v_account.type not in ('bank', 'cash', 'epfo') then  -- for correct_account_balance
  raise exception 'account_type_not_eligible...';
end if;

-- 4. Value validation
if p_balance_minor < 0 then ...  -- (where applicable)

-- 5. Authorized UPDATE
update accounts set balance_minor = p_balance_minor, updated_at = now()
  where id = p_account_id and user_id = p_user_id;

-- 6. Audit log
insert into audit_log (user_id, actor, action, entity_type, entity_id, before, after) values (...);
```

The `update_standalone_credit_limit` RPC additionally checks:
```sql
if exists (select 1 from cc_credit_relationship_members where account_id = p_account_id) then
  raise exception 'account_in_shared_group...';
end if;
```

---

## C. Test Evidence Summary

Full details in `POSTGRES17_SUPABASE_SECURITY_TEST_READINESS.md`.

### C.1 SEC-01 through SEC-12 (all PASS)

| Test | Description | Verdict |
|---|---|---|
| SEC-01 | `confirm_command updateAccount` with `balanceMinor` rejected | ✅ PASS |
| SEC-02 | `confirm_command updateAccount` with metadata-only payload succeeds | ✅ PASS |
| SEC-03 | Direct `balance_minor` UPDATE blocked | ✅ PASS |
| SEC-04 | Direct `type` change blocked | ✅ PASS |
| SEC-05 | Direct `currency` change blocked | ✅ PASS |
| SEC-06 | Metadata UPDATE (`name`, billing days) still works | ✅ PASS |
| SEC-07 | `correct_account_balance` RPC works for bank | ✅ PASS |
| SEC-08 | `update_credit_used` RPC works for CC | ✅ PASS |
| SEC-09 | `update_investment_market_value` RPC works | ✅ PASS |
| SEC-10 | Cross-user RPC call rejected | ✅ PASS |
| SEC-11 | `createTransaction` via `confirm_command` still works | ✅ PASS (fixture corrected) |
| SEC-12 | `audit_log` entry written by financial correction RPC | ✅ PASS (test setup corrected) |

### C.2 Prior SEC-11 and SEC-12 Failures (Root Causes)

**SEC-11** prior failure: test payload used `categoryId: null`. The `create_transaction` RPC requires a valid category when `p_category_id` is supplied. Test was corrected to use system category `9daa4a9f` (Other, `user_id IS NULL`). The security assertion — that `createTransaction` via `confirm_command` still works — is unchanged and passes.

**SEC-12** prior failure: DO block executed as PostgreSQL superuser without JWT claims (`auth.uid()` returned NULL). The `correct_account_balance` RPC's ownership check uses `auth.uid() IS DISTINCT FROM p_user_id`, which raised `not_authorized` because `auth.uid()` was NULL. Test corrected by wrapping in a transaction with `SET LOCAL ROLE authenticated` and `SET LOCAL "request.jwt.claim.sub"`. The security assertion — that `audit_log` is written — is unchanged and passes.

### C.3 Extended Regression Results

| Category | Outcome |
|---|---|
| Original vulnerabilities (A5–A8, A10) | ✅ All 5 blocked |
| Cross-user RLS isolation | ✅ PASS |
| Ownership transfer protection | ✅ PASS |
| Confirmation replay | ✅ PASS |
| Cross-owner confirmation | ✅ PASS |
| Expired confirmation (soft-error) | ✅ PASS — returns `{"error":"confirmation_expired"}` |
| Standalone credit limit RPC | ✅ PASS |
| Wrong account type guards | ✅ PASS (all 3 RPCs) |
| Legitimate `createTransaction` direct RPC | ✅ PASS |
| `service_role` direct UPDATE (by-design pass) | ✅ PASS |
| `anon` role UPDATE blocked | ✅ PASS |

---

## D. Files Changed by This Security Baseline

### Database Migrations (new, untracked)
| File | Type | Description |
|---|---|---|
| `supabase/migrations/20261215000001_restrict_updateaccount_to_metadata.sql` | New | String surgery on `confirm_command_pre_refund` to restrict `updateAccount` |
| `supabase/migrations/20261215000002_financial_mutation_rpcs.sql` | New | Four SECURITY DEFINER financial correction RPCs |
| `supabase/migrations/20261215000003_account_column_grants.sql` | New | Column grants + EXECUTE grants |

> **Ledger note:** the three migrations were applied to the running local stack via `psql -f` and are NOT recorded in `supabase_migrations.schema_migrations`. Their effects are live and verified, but a fresh reset is required before `supabase migration up` can run cleanly (migration `000001`'s idempotency guard fails on re-apply). See `POSTGRES17_SUPABASE_SECURITY_TEST_READINESS.md` §H.1.

### Application Layer (modified, unstaged)
| File | Change Summary |
|---|---|
| `packages/domain/infra/src/accountsRepo.ts` | Removed financial fields from `UpdateAccountPatch`; added 4 new RPC-calling functions |
| `packages/validation/src/accounts.ts` | Removed financial fields from `updateAccountSchema`; added 3 new schemas |
| `packages/validation/src/index.ts` | Added exports for new schemas and types |
| `packages/domain/application/src/commands/accounts.ts` | Added 3 new commands; updated imports |
| `packages/domain/application/src/index.ts` | Added exports for new commands |
| `apps/web/app/settings/accounts/actions.ts` | Added 3 new server actions |
| `apps/web/app/settings/accounts/edit-account-sheet.tsx` | Split financial correction from metadata update path |
| `apps/web/app/api/mobile/accounts/route.ts` | Metadata-only PATCH + new PUT handler for financial corrections |

### Documentation (modified/created, untracked)
| File | Action |
|---|---|
| `POSTGRES17_SUPABASE_SECURITY_TEST_READINESS.md` | Fully updated with post-implementation test results |
| `ACCOUNT_AUTHORIZATION_SECURITY_READINESS.md` | This document — updated to reflect completed implementation |
| `ACCOUNT_FIELD_AUTHORIZATION_DESIGN.md` | Architecture reference — not updated (design document, reflects pre-implementation intent; content remains valid) |

---

## E. Remaining P0 Blockers (None for Baseline)

The P0 security baseline has no remaining blockers.

For the **shared credit limit feature** (separate scope, not part of this baseline):
- Experimental migration `20261214010000_cc_shared_limit_ownership.sql` must be validated separately
- `update_standalone_credit_limit` RPC already blocks updates to cards that are members of a shared group, providing the correct guard for the shared-limit feature

---

## F. Commit Readiness

**Security baseline is ready to commit.** See final report section in `POSTGRES17_SUPABASE_SECURITY_TEST_READINESS.md` for the recommended commit message.

Pre-commit checklist:
- [ ] All SEC-01 through SEC-12 tests pass ✅
- [ ] TypeScript clean across all packages ✅
- [ ] 1540 unit/integration tests pass ✅
- [ ] Production build clean ✅
- [ ] No new lint errors introduced ✅
- [ ] No staged changes (only unstaged + untracked) ✅
- [ ] Zero-byte backup file untouched ✅
- [ ] Experimental migration `20261214010000` not applied ✅
- [ ] No other worktrees modified ✅

**Explicit commit approval required before staging or committing any files.**
