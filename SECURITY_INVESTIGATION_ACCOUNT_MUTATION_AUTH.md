# P0 Security Investigation — Account Mutation and MCP Confirmation Authorization

**Worktree:** `/Users/santhoshs/Desktop/spencare/.claude/worktrees/feat-cc-shared-limit-mad`  
**Branch:** `feat/cc-shared-limit-mad`  
**HEAD:** `781555d`  
**Investigation Date:** 2026-12-14  
**Status:** BLOCKED — database authorization model unproven in target environment  

---

## 1. Authorization Call Graph

### 1.1 MCP Authentication Path

```
apps/mcp-server/src/index.ts:15
  └─ authenticateFromEnv()
      └─ apps/mcp-server/src/auth.ts:97
          └─ resolveMcpAuthContextFromToken(token, config)
              └─ packages/domain/application/src/commands/mcpSessions.ts:91
                  └─ resolveMcpAuthContext(serviceRoleSupabase, rawToken)
                      ├─ hashMcpToken(rawToken)
                      ├─ findMcpSessionByTokenHash(serviceRoleSupabase, tokenHash)
                      └─ Returns: { ok: true, ctx: { userId: session.user_id, ... } }
```

**Key invariant: `ctx.userId` is resolved from the stored `mcp_sessions` row, never from client input.**  
*(Verified in source at `packages/domain/application/src/commands/mcpSessions.ts:91-119`)*

### 1.2 MCP Tool Execution Path

```
MCP Tool Call
  └─ runScopedTool(ctx, toolName, requiredScope, body)
      └─ apps/mcp-server/src/tools/helpers.ts:13
          ├─ Scope check: ctx.mcpScopes.includes(requiredScope)
          │   └─ Fails closed with McpScopeError if missing
          └─ Tool body execution
```

**Account proposal tools:**
- `proposeCreateAccount` — `writeTools.ts:429`
- `proposeUpdateAccount` — `writeTools.ts:449`
- `proposeArchiveAccount` — `writeTools.ts:489`

All three call `proposeCommand(ctx, "mcp", commandType, input, preview)`.

### 1.3 Proposal Persistence Path

```
proposeCommand()
  └─ packages/domain/application/src/commands/confirmation.ts:66
      └─ persistProposal()
          └─ proposeConfirmation(ctx.supabase, ctx.userId, { ... })
              └─ packages/domain/infra/src/pendingConfirmationsRepo.ts:37
                  └─ client.from("pending_confirmations").insert({ user_id: userId, ... })
```

### 1.4 Confirmation Path (MCP)

```
confirmPendingAction (writeTools.ts:1289)
  └─ confirmCommand(ctx, confirmationId, "mcp")
      └─ packages/domain/application/src/commands/confirmation.ts:252
          ├─ If actor === "mcp":
          │   ├─ getPendingConfirmation(ctx.supabase, ctx.userId, confirmationId)
          │   │   └─ pendingConfirmationsRepo.ts:59
          │   │       └─ .eq("id", confirmationId).eq("user_id", userId)
          │   ├─ Ownership check: pending.user_id !== ctx.userId → fail
          │   ├─ Budget block: create/update/deleteBudget → fail
          │   └─ Transfer: special session-bound RPC (callConfirmApprovedMcpTransfer)
          └─ Fall-through: callConfirmCommand(ctx.supabase, ctx.userId, confirmationId, actor)
              └─ pendingConfirmationsRepo.ts:95
                  ├─ getPendingConfirmation(client, userId, confirmationId) (second check)
                  └─ client.rpc("confirm_command", { p_user_id: userId, p_confirmation_id: confirmationId, p_actor: actor })
                      └─ SECURITY DEFINER function at migration 20261207103222:12
```

### 1.5 `confirm_command` Internal Security

```sql
-- Line 42 of confirm_command (migration 20261207103222)
if p_user_id <> auth.uid() then
  raise exception 'not_authorized';
end if;
```

**Critical difference from nested RPCs:**
- `confirm_command` uses `p_user_id <> auth.uid()` with **NO** `auth.uid() IS NOT NULL` guard.
- `create_transaction`/`transfer`/`update_transaction` (migration 20260928000008) use `auth.uid() IS NOT NULL AND p_user_id <> auth.uid()`.

**Consequence:** When `confirm_command` is called via service_role (where `auth.uid()` is NULL), the boolean expression `p_user_id <> NULL` evaluates to `NULL`. In PostgreSQL `IF` context, `NULL` is treated as `FALSE`, so the branch is **NOT entered**. This allows service_role callers to proceed.

**This is by documented design** (migration 20260928000008, lines 18-52): "auth.uid() is then genuinely and correctly NULL for the whole request... the `is null` branch unconditionally rejected every MCP- and Spensa-driven createTransaction... removing that branch does not restore anon access."

### 1.6 Account Mutation Branches Inside `confirm_command`

```sql
when 'createAccount' then
  insert into accounts (user_id, name, type, currency, balance_minor, credit_limit_minor, credit_used_minor, market_value_minor)
    values (p_user_id, v_payload->>'name', (v_payload->>'type')::account_type, ...)

when 'updateAccount' then
  update accounts set
    name               = coalesce(v_payload->>'name', name),
    balance_minor      = coalesce((v_payload->>'balanceMinor')::bigint, balance_minor),
    credit_limit_minor = coalesce((v_payload->>'creditLimitMinor')::bigint, credit_limit_minor),
    credit_used_minor  = coalesce((v_payload->>'creditUsedMinor')::bigint, credit_used_minor),
    market_value_minor = coalesce((v_payload->>'marketValueMinor')::bigint, market_value_minor),
    updated_at         = now()
  where id = (v_payload->>'accountId')::uuid and user_id = p_user_id;

when 'archiveAccount' then
  update accounts set is_archived = true where id = ... and user_id = p_user_id;
```

*(Lines 203-236, migration 20261207103222)*

### 1.7 Web Direct-Write Path

```
edit-account-sheet.tsx
  └─ updateAccountAction(accountId, input)
      └─ apps/web/app/settings/accounts/actions.ts:74
          └─ updateAccount.execute(ctx, { accountId, ...input })
              └─ packages/domain/application/src/commands/accounts.ts:68
                  └─ updateAccountRow(ctx.supabase, ctx.userId, accountId, parsed.data)
                      └─ packages/domain/infra/src/accountsRepo.ts:94
                          └─ client.from("accounts").update({ ... }).eq("id", accountId).eq("user_id", userId)
```

**Web uses user-scoped Supabase client** (RLS-enforced via JWT) for the request, while `ctx.serviceRoleSupabase` is available for privileged operations.

**MCP uses service-role Supabase client exclusively** (`ctx.supabase` IS the service-role client).

---

## 2. Database Mutation Inventory

### 2.1 Effective Grants

From `supabase/migrations/20260825043727_role_grants.sql`:

```sql
grant select, insert, update, delete on all tables in schema public to authenticated;
grant select, insert, update, delete on all tables in schema public to service_role;
```

Plus matching default privileges for future tables.

**Assessment:** `authenticated` role holds broad CRUD on ALL public tables. RLS policies are the sole row-level gate. No column-level restrictions exist.
*(Verified in source)*

### 2.2 RLS Policies on `accounts`

From `supabase/migrations/20260825043725_rls_policies.sql:39-48` and recreated identically by `20261107000006_fix_accounts_rls_policies.sql`:

```sql
CREATE POLICY "select own accounts" ON accounts FOR SELECT USING (user_id = auth.uid());
CREATE POLICY "insert own accounts" ON accounts FOR INSERT WITH CHECK (user_id = auth.uid());
CREATE POLICY "update own accounts" ON accounts FOR UPDATE USING (user_id = auth.uid()) WITH CHECK (user_id = auth.uid());
CREATE POLICY "delete own accounts" ON accounts FOR DELETE USING (user_id = auth.uid());
```

**Assessment:** The UPDATE policy only validates `user_id = auth.uid()`. It places **NO restriction on which columns** may be updated. An authenticated user can update `credit_limit_minor`, `credit_used_minor`, `market_value_minor`, or any other column on any row they own.
*(Verified in source)*

### 2.3 SECURITY DEFINER Functions Affecting Accounts

| Function | Migration | Owner Check | Modifies Accounts | Fields |
|---|---|---|---|---|
| `confirm_command` | 20261207103222 | `p_user_id <> auth.uid()` (NULL-allowing) | Yes | name, balance_minor, credit_limit_minor, credit_used_minor, market_value_minor, is_archived |
| `archive_account` | 20260829000001 | `p_user_id = auth.uid()` (RPC param) | Yes | is_archived |
| `create_transaction` | 20260928000008 | `auth.uid() IS NOT NULL AND p_user_id <> auth.uid()` | Yes | balance_minor, credit_used_minor |
| `transfer` | 20260928000008 | `auth.uid() IS NOT NULL AND p_user_id <> auth.uid()` | Yes | balance_minor, credit_used_minor |
| `update_transaction` | 20260928000008 | `auth.uid() IS NOT NULL AND p_user_id <> auth.uid()` | Yes | balance_minor, credit_used_minor |
| `create_cc_relationship_with_cards` | 20261214010000 | `auth.uid() = p_user_id OR auth.role() = 'service_role'` | No (indirect via trigger) | — |
| `add_cc_relationship_member` | 20261214010000 | `auth.uid() = p_user_id OR auth.role() = 'service_role'` | No (indirect via trigger) | — |
| `remove_cc_relationship_member` | 20261214010000 | `auth.uid() = p_user_id OR auth.role() = 'service_role'` | Yes | credit_limit_minor |
| `get_credit_card_accounting` | 20261214010000 | `auth.uid() = p_user_id OR auth.role() = 'service_role'` | No | — |
| `get_cc_relationship_accounting` | 20261214010000 | `auth.uid() = p_user_id OR auth.role() = 'service_role'` | No | — |

*(Verified in source)*

### 2.4 Triggers on `accounts`

From migrations:
- `set_updated_at` before update (`20260825043724_functions_and_triggers.sql:30`)
- `enforce_shared_credit_limit_ownership_on_account` before insert or update of type, credit_limit_minor (`20261214010000:66`)
- `require_credit_limit_owner_after_account_write_trigger` constraint trigger after insert or update of type, credit_limit_minor, deferrable initially deferred (`20261214010000:95`)

*(Verified in source)*

### 2.5 Direct Table Write Paths

| Path | Client Type | Columns Writable | Ownership Enforcement |
|---|---|---|---|
| Web `updateAccountAction` | User-scoped (RLS JWT) | All per UpdateAccountPatch | `.eq("user_id", userId)` + RLS |
| Web `createAccountAction` | User-scoped (RLS JWT) | All per CreateAccountPatch | `user_id` in INSERT + RLS |
| MCP `proposeCreateAccount` → confirm | Service-role | All per proposeCreateAccountSchema | `confirm_command` WHERE user_id = p_user_id |
| MCP `proposeUpdateAccount` → confirm | Service-role | All per proposeUpdateAccountSchema | `confirm_command` WHERE user_id = p_user_id |
| Transaction engine (`create_transaction`) | Both | balance_minor, credit_used_minor | SECURITY DEFINER + p_user_id = auth.uid() check |
| Transfer engine (`transfer`) | Both | balance_minor, credit_used_minor | SECURITY DEFINER + p_user_id = auth.uid() check |

*(Verified in source)*

---

## 3. Pending-Confirmation Threat Analysis

### 3.1 Ownership Binding

**Schema binding:** `pending_confirmations.user_id uuid not null references auth.users(id)`  
*(Core tables migration, line 273)*

**Application enforcement:** Every query on `pending_confirmations` includes `.eq("user_id", userId)`.
- `proposeConfirmation` inserts with `user_id: userId`
- `getPendingConfirmation` filters by `user_id`
- `cancelConfirmation` filters by `user_id`
- `confirm_command` SQL selects `where id = p_confirmation_id and user_id = p_user_id for update`

**Verdict:** Pending confirmations are bound to their authenticated owner. Cross-user access is blocked at both application and database layers.
*(Verified in source)*

### 3.2 Session Binding

The `pending_confirmations` table schema does **NOT** include:
- `session_id` (MCP session ID)
- `source_ip`
- `device_id`

**Implication:** Any MCP session authenticated as the same user can confirm any pending action created by that user, regardless of which MCP session created the proposal. This is by design — the user is the authorization boundary, not the session.

However, **transfers are an exception** (confirmation.ts:284-294): transfers require session-specific human approval via `callConfirmApprovedMcpTransfer` which validates the exact session ID.
*(Verified in source)*

### 3.3 Immutability After Proposal

The `payload` and `preview` JSONB columns have:
- **NO** `CHECK` constraints enforcing immutability
- **NO** `GENERATED ALWAYS` columns
- **NO** trigger preventing payload modification

However, the only API for modifying pending confirmations is:
1. `confirm_command` — updates `status` to 'confirmed' and `confirmed_at`
2. `cancelConfirmation` — updates `status` to 'cancelled' and `cancelled_at`
3. Expiry check in `confirm_command` — updates `status` to 'expired'

No API endpoint or function modifies the `payload` column after insertion.
*(Verified in source)*

### 3.4 Payload Substitution Between Proposal and Confirmation

**Threat model:** Can a user confirm a different payload than what was proposed?

**Analysis:**
- `proposeCommand` stores the payload in `pending_confirmations.payload` (JSONB)
- `confirmCommand` reads the stored payload, NOT a client-supplied payload
- `confirm_command` function uses `v_confirmation.payload` exclusively
- No client parameter in `confirmPendingAction` other than `confirmationId`

**Verdict:** The confirmed payload is exactly the stored payload. Substitution between proposal and confirmation is blocked — the confirmation only accepts a `confirmationId`, not a payload.
*(Verified in source)*

### 3.5 Replay and Concurrency

**Single-use enforcement:**
- `confirm_command` line 53: `if v_confirmation.status <> 'pending' then raise exception 'confirmation_not_pending'; end if;`
- `confirm_command` line 62-64: Updates status to 'confirmed' (or 'expired') atomically within the same transaction as the payload dispatch
- `FOR UPDATE` row lock at line 46 prevents concurrent confirmation from succeeding on the same row

**Idempotency:** The `pending_confirmations` row stays in the table with `status = 'confirmed'` forever (soft-state, no hard delete). Re-confirming the same ID returns `confirmation_not_pending`.
*(Verified in source)*

### 3.6 Cross-User Confirmation via Service Role

**Threat model:** Can an MCP user confirm another user's pending action?

**Analysis:**
1. MCP auth resolves `ctx.userId` from `mcp_sessions` row linked to the provided token
2. `confirmCommand` retrieves the pending row with `.eq("user_id", ctx.userId)`
3. If no row matches, returns `confirmation_not_found`
4. `confirm_command` RPC additionally checks `where id = p_confirmation_id and user_id = p_user_id`

**Verdict:** Cross-user confirmation is blocked at two layers.
*(Verified in source)*

### 3.7 Service-Role Caller Impersonation

**Threat model:** If a service-role client somehow calls `confirm_command` directly with an arbitrary `p_user_id`, can it impersonate another user?

**Analysis:**
- `confirm_command` does NOT have `auth.uid() IS NOT NULL` guard
- When called via service_role without an embedded user JWT, `auth.uid()` is NULL
- The check `p_user_id <> auth.uid()` evaluates to NULL (not TRUE), so it passes
- However, the `pending_confirmations` lookup at line 46 requires `where id = p_confirmation_id and user_id = p_user_id`
- If the attacker doesn't know the target user's pending confirmation ID, they cannot proceed
- Confirmation IDs are UUIDv4 (128-bit random), so brute force is computationally infeasible

**Verdict:** Direct service_role impersonation of arbitrary users is blocked by the requirement to know a valid confirmation ID scoped to that user. However, if a service_role caller DID know a confirmation ID (e.g., via log leakage, timing attack, or application bug), the `confirm_command` function would execute it. This is a **theoretical weakness** contingent on confirmation ID exposure.
*(Inferred from source analysis)*

---

## 4. Authorization Architecture Comparison

### Option A: User-Scoped Supabase Clients with RLS-Enforced Writes

**Current state for web paths.** The web `updateAccountAction` uses `createServerSupabaseClient()` which carries the user's JWT. RLS policies enforce row ownership.

- **Ownership enforcement:** Strong (RLS + explicit `.eq("user_id", userId)`)
- **Field-level restrictions:** WEAK — RLS UPDATE policy on `accounts` does not restrict columns
- **Compatibility:** High — already used for most operations
- **MCP parity:** Low — MCP cannot use user-scoped clients (MCP tokens are not Supabase Auth JWTs)

**Assessment:** Inadequate for protecting shared credit card limits within a user's own account set, because RLS sees all accounts as "owned by the same user."

### Option B: Service-Role Clients Restricted to Narrow SECURITY DEFINER RPCs

**Current state for MCP/Spensa confirmation paths and some web paths (archive).**

- **Ownership enforcement:** Strong (explicit `user_id` WHERE clauses in RPC)
- **Field-level restrictions:** Medium — each RPC controls its own column set
- **Compatibility:** Medium — requires migrating all sensitive account writes to RPCs
- **MCP parity:** High — MCP already uses this pattern exclusively for confirmations

**Assessment:** The most robust pattern for protecting specific operations. Requires splitting account updates by field sensitivity.

### Option C: Hybrid Architecture

User-scoped clients for ordinary metadata operations; narrow trusted RPCs for protected financial fields (credit limit, balance corrections, shared limit lifecycle).

- **Ownership enforcement:** Strong (both layers)
- **Field-level restrictions:** Strong (ordinary writes via RLS column-restricted grants, sensitive writes via RPC)
- **Compatibility:** Medium-High — web paths need routing changes for sensitive fields
- **MCP parity:** High — MCP sensitive writes already go through RPCs (confirm_command)

**Assessment:** Best fit for the actual codebase. The web `updateAccount` path currently allows direct `.update()` with `creditLimitMinor` in the patch. This would need to be split: metadata (name, billing dates) through direct update; financial fields (balance, limit, credit_used) through dedicated RPCs.

### Option D: Centralized Account Mutation Service

A single application-layer service that validates every account mutation.

- **Ownership enforcement:** Strong (application logic)
- **Field-level restrictions:** Strong (centralized validation)
- **Compatibility:** Low — massive refactoring of web, mobile, and MCP paths
- **Testability:** High

**Assessment:** Overly broad for the current state. The codebase already has domain commands (`packages/domain/application/src/commands/accounts.ts`), but they delegate to direct repository calls.

### Recommendation: Option C (Hybrid)

**Rationale:**
1. It preserves existing web and mobile metadata editing workflows (name, billing dates) with minimal change
2. It moves sensitive financial mutations behind dedicated RPCs where the database can enforce semantic rules (shared vs standalone limits, valid balance ranges)
3. It aligns MCP and web paths — both would use the same RPCs for sensitive operations
4. It is incrementally implementable: migrate one sensitive field at a time

---

## 5. Protected Mutation Contract (Proposed)

### 5.1 Field Classification

| Field | Ordinary Edit | Sensitive Financial | Lifecycle / Shared |
|---|---|---|---|
| `name` | ✅ Direct update | — | — |
| `type` | ❌ Creation-only | — | Controlled |
| `currency` | ❌ Creation-only | — | Locked |
| `balance_minor` | — | ✅ RPC only | — |
| `credit_limit_minor` | — | ✅ RPC only | Shared relationship owns this |
| `credit_used_minor` | — | ✅ RPC only (transaction engine) | Never direct edit |
| `market_value_minor` | — | ✅ RPC only | — |
| `statement_close_day` | ✅ Direct update (credit card only) | — | — |
| `payment_due_day` | ✅ Direct update (credit card only) | — | — |
| `due_date_relationship` | ✅ Direct update (credit card only) | — | — |
| `is_archived` | — | — | ✅ RPC (`archive_account`) |

### 5.2 Operation Matrix

| Operation | Direct Table Write | Dedicated RPC | Notes |
|---|---|---|---|
| Create bank/cash account | ✅ Current | — | balance can be set at creation (zero or initial) |
| Create credit card | ⚠️ Current | Should be RPC | limit, used, billing config |
| Create investment | ✅ Current | — | market_value can be set at creation |
| Update account name | ✅ Current | — | harmless metadata |
| Update billing dates | ✅ Current | — | validated by domain command |
| Update balance | ❌ Should block | ✅ `correct_balance` RPC | Or via transaction/refund paths |
| Update credit limit | ❌ Should block | ✅ `update_credit_limit` RPC | Enforces shared/standalone rules |
| Update credit_used | ❌ Must block | ✅ Transaction engine only | Never direct |
| Update market value | ❌ Should block | ✅ `update_market_value` RPC | Or via valuation path |
| Archive account | ✅ Current (`archive_account`) | Already RPC | Atomic with audit and goal checks |
| Join shared relationship | — | ✅ `create_cc_relationship_with_cards` / `add_cc_relationship_member` | Clears account-level limit |
| Remove from shared relationship | — | ✅ `remove_cc_relationship_member` | Restores individual limit |
| Update shared relationship limit | — | ✅ `updateCreditRelationship` domain command | Or dedicated RPC |

### 5.3 Migration Plan (Proposed, Not Implemented)

1. **Revoke `authenticated` UPDATE on `accounts`** and grant only safe columns (`name`, `statement_close_day`, `payment_due_day`, `due_date_relationship`)
2. **Create dedicated RPCs** for:
   - `update_account_balance(p_user_id, p_account_id, p_balance_minor, p_actor)`
   - `update_credit_limit(p_user_id, p_account_id, p_credit_limit_minor, p_actor)` — enforces shared/standalone rules
   - `update_market_value(p_user_id, p_account_id, p_market_value_minor, p_actor)`
3. **Update `confirm_command`** `updateAccount` branch to call the appropriate RPC based on which fields changed, OR remove `balance_minor`, `credit_limit_minor`, `credit_used_minor`, `market_value_minor` from the `updateAccount` case and add new dedicated command types
4. **Update `accountsRepo.ts`** `updateAccount` to reject patches containing sensitive fields (application-layer defense in depth)
5. **Update web actions** to route sensitive field edits through new server actions that call the RPCs
6. **Update MCP tools** to use the same paths (but MCP already goes through `confirm_command`, so fixing that one path covers MCP)
7. **Verify** all existing transaction, transfer, refund, import, payment paths continue to work — they use `create_transaction`, `transfer`, `update_transaction`, `archive_account`, etc., not direct account UPDATEs

---

## 6. Regression Test Design

### Test Environment Requirements
- **PostgreSQL 17** with `pgcrypto`, `pgjwt`, `uuid-ossp` extensions
- **Supabase-compatible roles:** `anon`, `authenticated`, `service_role`
- **RLS enabled** on `accounts` and `pending_confirmations`
- **Grants matching** `20260825043727_role_grants.sql`

### Test 1: Cross-User Account Update Denial
```sql
-- As authenticated user A
SET LOCAL role = 'authenticated';
SET LOCAL request.jwt.claim.sub = 'user-a-uuid';
UPDATE accounts SET balance_minor = 999999 WHERE id = 'user-b-account-id';
-- Expected: 0 rows updated (RLS policy DENY)
```

### Test 2: Direct Credit Limit Update by Authenticated User
```sql
-- As authenticated user A, on own account
UPDATE accounts SET credit_limit_minor = 999999 WHERE id = 'own-account-id';
-- Current behavior: succeeds (RLS allows, no column restriction)
-- With proposed Option C: should FAIL if column-level grants restrict this
```

### Test 3: Shared Member Limit Update Blocked
```sql
-- Account is member of shared relationship
UPDATE accounts SET credit_limit_minor = 50000 WHERE id = 'shared-member-account-id';
-- With experimental migration: blocked by deferred constraint trigger
-- Without experimental migration: succeeds (vulnerability)
```

### Test 4: GUC Forgery Rejection
```sql
-- Any authenticated user
SET spencare.shared_limit_transition = 'on';
UPDATE accounts SET credit_limit_minor = 999999 WHERE id = 'shared-member-id';
-- Expected: MUST fail (the GUC must never be used as an authorization signal)
```

### Test 5: Service Role Confirmation Without Valid Confirmation ID
```sql
-- As service_role, call confirm_command with arbitrary user_id and random confirmation_id
SELECT confirm_command('random-user-id', gen_random_uuid(), 'mcp');
-- Expected: confirmation_not_found
```

### Test 6: Pending Confirmation Cross-User Access
```sql
-- User A creates confirmation
-- User B tries to read it
SELECT * FROM pending_confirmations WHERE id = 'user-a-confirmation-id';
-- Expected: 0 rows (RLS)
```

### Test 7: Confirmation Replay
```sql
-- Confirm once
SELECT confirm_command('user-a-id', 'confirmation-id', 'mcp');
-- Confirm same ID again
SELECT confirm_command('user-a-id', 'confirmation-id', 'mcp');
-- Expected: confirmation_not_pending
```

### Test 8: Concurrent Confirmation (Simulated)
```sql
-- Two parallel transactions calling confirm_command on same confirmation_id
-- Expected: One succeeds, one gets confirmation_not_pending (FOR UPDATE lock)
```

### Test 9: Legitimate Transaction Engine Still Works
```sql
-- As authenticated user
SELECT create_transaction('user-id', 'account-id', 'expense', 50000, 'category-id', now());
-- Expected: succeeds, updates account balance or credit_used
```

### Test 10: Legitimate Account Metadata Edit Still Works
```sql
-- As authenticated user
UPDATE accounts SET name = 'New Name' WHERE id = 'own-account-id';
-- Expected: succeeds
```

### Test 11: Confirm Command with Service Role and Valid Confirmation
```sql
-- Insert pending confirmation for user A
-- Call confirm_command as service_role (simulating MCP path)
-- In Supabase, PostgREST with service_role key + no user JWT means auth.uid() IS NULL
-- This should succeed because confirm_command has no `auth.uid() IS NOT NULL` guard
SELECT confirm_command('user-a-id', 'valid-confirmation-id', 'mcp');
-- Expected: succeeds (this is the CURRENT production behavior)
```

---

## 7. Environment and Evidence Status

### Available Evidence
- **Source code inspection:** Complete for all files listed above
- **Existing test execution:** 57 MCP tests pass (auth, read tools, write tools)
- **Migration inspection:** All SQL migrations read and analyzed
- **Documentation:** AGENTS.md, architecture documents reviewed

### Unavailable Evidence
- **PostgreSQL 17 live instance:** Docker daemon unreachable; no local PostgreSQL 17 binaries
- **Supabase local stack:** Cannot start (requires Docker)
- **Actual role behavior:** Cannot verify `auth.uid()` under service_role, `auth.role()` behavior, or RLS execution plans
- **Trigger interaction:** Cannot verify deferred constraint trigger fires within `confirm_command` transaction
- **Column-level grant behavior:** Cannot test `REVOKE UPDATE (column) ON accounts FROM authenticated`

### Environment Needed
1. PostgreSQL 17 server (local, Docker, or hosted dev instance)
2. Supabase-compatible schema loaded (all migrations applied)
3. Test data fixtures (users, accounts, pending confirmations)
4. Ability to execute SQL as `authenticated`, `service_role`, and `anon` roles
5. `pgsmock` or equivalent for automated regression tests

---

## 8. Unresolved Risks and Blockers

| Risk / Blocker | Severity | Status |
|---|---|---|
| PostgreSQL 17/Supabase test environment unavailable | P0 | **ACTIVE** — no Docker, no local PG17 |
| `confirm_command` has no `auth.uid() IS NOT NULL` guard, allowing service_role impersonation if confirmation ID is known | P1 | Theoretical — requires confirmation ID leakage |
| `authenticated` role has broad UPDATE on ALL tables with no column restrictions | P1 | Design decision documented, but allows direct limit edits |
| `confirm_command` `updateAccount` branch allows direct UPDATE of `credit_limit_minor` without semantic validation | P1 | Blocked by experimental deferred trigger ONLY if migration applied |
| Experimental migration `20261214010000_cc_shared_limit_ownership.sql` is unapproved | P0 | Must NOT apply to production without validation |
| No shared-limit-specific MCP tools exist; adding them would exercise unproven database paths | P1 | Tools should remain blocked until DB auth validated |
| `remove_cc_relationship_member` uses `auth.role() = 'service_role'` which depends on JWT role claim correctness | P2 | Standard Supabase pattern but note dependency |
| `cc_credit_relationship_members` table has no RLS policies shown in inspected migrations | P2 | May be relying on application-layer checks alone |

---

## 9. Exact File References

### Authentication & Scope
- `apps/mcp-server/src/auth.ts` — Lines 1-120
- `apps/mcp-server/src/tools/helpers.ts` — Lines 1-31
- `packages/domain/application/src/commands/mcpSessions.ts` — Lines 91-119

### MCP Tools
- `apps/mcp-server/src/tools/writeTools.ts` — Lines 125-1313 (full registration)
- `apps/mcp-server/src/tools/writeTools.ts:429` — `proposeCreateAccount`
- `apps/mcp-server/src/tools/writeTools.ts:449` — `proposeUpdateAccount`
- `apps/mcp-server/src/tools/writeTools.ts:489` — `proposeArchiveAccount`
- `apps/mcp-server/src/tools/writeTools.ts:1289` — `confirmPendingAction`

### Domain Commands
- `packages/domain/application/src/commands/confirmation.ts` — Lines 1-338
- `packages/domain/application/src/commands/accounts.ts` — Lines 1-196
- `packages/domain/application/src/commands/mcpSessions.ts` — Lines 1-119

### Repository Layer
- `packages/domain/infra/src/accountsRepo.ts` — Lines 1-160
- `packages/domain/infra/src/pendingConfirmationsRepo.ts` — Lines 1-161
- `packages/domain/infra/src/supabaseClients.ts` — Lines 1-21

### Web Actions
- `apps/web/app/settings/accounts/actions.ts` — Lines 1-360

### Validation Schemas
- `packages/validation/src/ai.ts` — Lines 71-94 (propose schemas)
- `packages/validation/src/accounts.ts` — Lines 101-111 (update schema)

### Database Schema & Migrations
- `supabase/migrations/20260825043723_core_tables.sql` — Lines 271-283 (pending_confirmations)
- `supabase/migrations/20260825043724_functions_and_triggers.sql` — Line 30 (set_updated_at)
- `supabase/migrations/20260825043725_rls_policies.sql` — Lines 39-48 (accounts RLS)
- `supabase/migrations/20260825043727_role_grants.sql` — Lines 1-38 (broad grants)
- `supabase/migrations/20260928000008_fix_service_role_auth_check_regression.sql` — Lines 1-348 (auth.uid() pattern)
- `supabase/migrations/20261107000006_fix_accounts_rls_policies.sql` — Lines 1-40 (policy recreation)
- `supabase/migrations/20261207103222_fix_account_category_confirm_command.sql` — Lines 1-704 (confirm_command vCurrent)
- `supabase/migrations/20261214010000_cc_shared_limit_ownership.sql` — Lines 1-453 (experimental shared limit)

### Tests
- `apps/mcp-server/src/auth.test.ts`
- `apps/mcp-server/src/tools/readTools.test.ts`
- `apps/mcp-server/src/tools/writeTools.test.ts`
- `supabase/tests/cc_shared_limit_ownership.sql`

---

## 10. Final Verdict

**The existing authorization boundary for account mutations is FUNCTIONAL but INSUFFICIENT for shared credit card limits.**

### What Works Today
1. **Cross-user access is blocked** by RLS policies and explicit `user_id` checks in all paths.
2. **Pending confirmations are single-use, expiring, and bound to their owner.**
3. **MCP authentication correctly resolves users from stored session tokens.**
4. **Budget mutations are blocked for MCP.**
5. **Transfer confirmations require session-specific human approval.**
6. **Transaction engine (`create_transaction`, `transfer`, `update_transaction`) properly checks `auth.uid()`.**

### What Does NOT Work Today
1. **Within a user's own account set, RLS does not distinguish between standalone and shared member cards.** An authenticated user can directly update `credit_limit_minor` on any account they own, including member cards that should receive their limit from a shared relationship.
2. **`confirm_command`'s `updateAccount` branch does not validate shared-limit semantics.** It directly performs `UPDATE accounts SET credit_limit_minor = ...` without checking whether the account is a shared member.
3. **The `authenticated` role's broad table-level UPDATE grant enables direct column modification** for any column on any owned row.
4. **`confirm_command` lacks the `auth.uid() IS NOT NULL` guard** present in nested financial RPCs. While blocked by confirmation ID requirements, this is an inconsistency in the security model.

### What Cannot Be Claimed
1. **The deferred constraint trigger in the experimental migration has not been validated** in a PostgreSQL 17/Supabase environment. We cannot assert that it correctly blocks unauthorized limit updates, or that it interacts safely with `confirm_command`'s transaction boundaries.
2. **Column-level grants (Option C) have not been tested** against the Supabase role model, PostgREST behavior, or the application's Supabase client usage.
3. **No proof exists that the original GUC exploit is blocked** in the current migration, because the GUC-based approach has been replaced but the replacement is unverified.

### Stop Condition
**No migrations, application code, MCP tools, or database permissions may be modified until a PostgreSQL 17/Supabase-compatible environment is available and the proposed authorization model (Option C) is validated against the actual role system.**

---

*Investigation complete. No files modified. No production operations performed. Existing worktree state preserved.*
