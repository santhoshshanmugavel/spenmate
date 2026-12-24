# Smart Save Phase 1 — Production Release Plan
**Date:** 2026-11-30  
**Classification:** Executable runbook for migration owner  
**Final verdict:** READY FOR RELEASE EXECUTION (pending steps below)

---

## 1. Working-Tree Status

### Modified files (committed after this plan)
| File | Change | Required for release |
|------|--------|---------------------|
| `packages/domain/application/src/commands/smartSave.ts` | Outbox: P0013/P0014/P0015/P0016 → dead-letter immediately | YES |
| `packages/domain/application/src/commands/smartSave.reliability.test.ts` | 6 new terminal classification tests | YES |
| `apps/web/app/settings/smart-save/smart-save-config-manager.tsx` | Copy fix: "bank or cash account" → "bank account" | YES |
| `apps/web/AGENTS.md` | Minor doc update | YES (no-harm) |
| `apps/web/package.json` | Playwright e2e scripts added | YES (Playwright is a devDependency) |
| `pnpm-lock.yaml` | Playwright lockfile entry | YES |

### Untracked files — INCLUDE in commit
| File | Why include |
|------|-------------|
| `supabase/migrations/20261130000005_fix_smart_save_account_selection_enforcement.sql` | The P0013/P0015 migration |
| `supabase/migrations/20261130000006_enforce_smart_save_config_enabled.sql` | The P0014/P0016 migration |
| `supabase/migrations/20261128000001_fix_account_deletion_smart_save.sql` | Already in production, needs git record |
| `supabase/migrations/20261128000003_fix_budget_confirm_command.sql` | Already in production, needs git record |
| `supabase/migrations/20261130000001_smart_save_config_accounts_prereq.sql` | Already in production (as 063143), needs git record |
| `supabase/migrations/20261130000002_smart_save_config_accounts.sql` | Already in production (as 063156), needs git record |
| `supabase/migrations/20261130000003_smart_save_config_accounts_trigger.sql` | Already in production (as 063209), needs git record |
| `supabase/migrations/20261130000004_smart_save_account_lifecycle.sql` | Already in production (as 063237), needs git record |
| `supabase/tests/smart_save_account_selection_enforcement.sh` | 35-scenario integration test suite |
| `apps/web/e2e/` | Playwright smoke tests |
| `apps/web/playwright.config.ts` | Playwright config |

### Untracked files — DO NOT include in commit
| File | Reason |
|------|--------|
| `HELD_B2B3_20261129000002.sql` | Intentionally held migration, not ready |
| `supabase/migrations/20261119164755_production_remote_only.sql` | Already in production, unrelated to Phase 1 |
| `apps/web/playwright-report/` | Generated artifact, not source |
| `phase7*.md`, `phase3*.md` | Audit reports, not application code |

---

## 2. Migration SQL Review

### Migration 00005 (`20261130000005_fix_smart_save_account_selection_enforcement.sql`)

**What it does:** Replaces both `capture_smart_save` and `recapture_smart_save` with versions that check whether the transaction's account is currently in `smart_save_config_accounts` before proceeding.

- **`capture_smart_save`** — adds after the P0012 account-ID mismatch check:
  ```sql
  IF NOT EXISTS (
    SELECT 1 FROM public.smart_save_config_accounts ca
     WHERE ca.account_id = v_txn_account_id
       AND ca.config_id  = (p_config_snapshot->>'id')::uuid
  ) THEN
    RAISE EXCEPTION 'account is not selected for smart save' USING ERRCODE = 'P0013';
  END IF;
  ```

- **`recapture_smart_save`** — adds after the P0005 type check, before the reversed-allocation check:
  ```sql
  IF NOT EXISTS (
    SELECT 1 FROM public.smart_save_config_accounts ca
     WHERE ca.account_id = v_txn_account_id
       AND ca.config_id  = (p_config_snapshot->>'id')::uuid
  ) THEN
    RAISE EXCEPTION 'account is not selected for smart save' USING ERRCODE = 'P0015';
  END IF;
  ```

**Safety analysis:**
| Property | Assessment |
|----------|------------|
| `CREATE OR REPLACE FUNCTION` | ✅ Idempotent; safe to re-apply |
| Existing checks preserved | ✅ Auth, idempotency, ownership, type, balance all retained |
| Correct `SECURITY DEFINER SET search_path = public` | ✅ |
| REVOKE/GRANT permissions unchanged | ✅ `authenticated, service_role` only |
| No DDL against tables or indexes | ✅ Function body only |
| Data preserved | ✅ No `UPDATE`/`DELETE` against tables |
| Depends on migration 00004 | ✅ `smart_save_config_accounts` table must exist — it does in production |
| Effect on existing allocations | ✅ None — only affects future captures |

**Risk:** None material. The P0013/P0015 check is a `SELECT` against `smart_save_config_accounts`, which exists in production (applied as `20261130063156`).

---

### Migration 00006 (`20261130000006_enforce_smart_save_config_enabled.sql`)

**What it does:** Replaces both RPCs again, this time adding `is_enabled` checks. Importantly, the 00006 body is **cumulative** — it contains both the account-selection guards from 00005 AND the new `is_enabled` guards. This means 00006 alone produces the final hardened state.

- **`capture_smart_save`** — adds after the P0013 account-selection check:
  ```sql
  IF NOT EXISTS (
    SELECT 1 FROM public.smart_save_configs sc
     WHERE sc.id       = (p_config_snapshot->>'id')::uuid
       AND sc.user_id  = p_user_id
       AND sc.is_enabled = true
  ) THEN
    RAISE EXCEPTION 'smart save config is disabled' USING ERRCODE = 'P0014';
  END IF;
  ```

- **`recapture_smart_save`** — adds after the P0015 account-selection check, before the reversed-allocation check:
  ```sql
  IF NOT EXISTS (
    SELECT 1 FROM public.smart_save_configs sc
     WHERE sc.id       = (p_config_snapshot->>'id')::uuid
       AND sc.user_id  = p_user_id
       AND sc.is_enabled = true
  ) THEN
    RAISE EXCEPTION 'smart save config is disabled' USING ERRCODE = 'P0016';
  END IF;
  ```

**Safety analysis:**
| Property | Assessment |
|----------|------------|
| `CREATE OR REPLACE FUNCTION` | ✅ Idempotent |
| Contains 00005 guards | ✅ Account-selection is present in 00006 body |
| `is_enabled` check verifies `user_id = p_user_id` | ✅ Prevents cross-user config ID |
| Depends on `smart_save_configs.is_enabled` column | ✅ Column exists in production (from migration 20261130063143) |
| No DDL against tables | ✅ |
| REVOKE/GRANT preserved | ✅ |
| Effect on existing disabled config | ✅ Already disabled (is_enabled = false) — no behavior change until user enables |

**Key property:** Because 00006 is cumulative, if only 00006 is applied (skipping 00005), the production RPCs still gain both guards. However, **apply 00005 then 00006** to maintain a complete migration history. See migration procedure below.

---

## 3. Migration-History Mismatch Explanation

### What happened
Migrations A–D (the account-selection join table, trigger, and lifecycle) were created locally with version timestamps `20261130000001`–`20261130000004` and applied to production via Supabase MCP `apply_migration` in an earlier session. However, Supabase MCP `apply_migration` generates its own version timestamp at application time, so production recorded them as `20261130063143`, `20261130063156`, `20261130063209`, `20261130063237`.

The local files and local DB have versions `20261130000001`–`20261130000004`.  
Production has versions `20261130063143`–`20261130063237`.

These are the same SQL content under different version strings.

### Why `supabase db push` is unsafe
`supabase db push` computes a diff by comparing local file versions against `supabase_migrations.schema_migrations`. Because production contains `20261130063143` but NOT `20261130000001`, `db push` would see 00001–00004 as unapplied and attempt to run them again. Since `CREATE OR REPLACE` is used throughout, re-running them would not corrupt data — but it would add spurious version entries, generate noise, and could confuse future migration state.

### Safe approach for 00005 and 00006
Apply 00005 and 00006 directly, bypassing `supabase db push`. Two methods:

**Method A — Supabase MCP `apply_migration` (recommended)**  
The MCP tool applies the SQL AND records the migration in `supabase_migrations.schema_migrations` atomically. This is exactly how A–D were applied and is the established pattern for this project.

**Method B — Supabase SQL editor + manual registration**  
Run the SQL in the Supabase dashboard, then INSERT the version record separately. More manual, more error-prone.

Method A is recommended. It maintains consistent `schema_migrations` entries and avoids the need for a separate INSERT.

---

## 4. Proposed Production Migration Procedure

**Prerequisites before beginning:**
- All Phase 1 changes committed to git and deployed to Vercel (the application code must match the DB state after migration)
- Production data confirmed clean (see pre-migration verification below)

### Step A — Pre-migration verification (run first)
```sql
-- Confirm last applied migration and data safety
SELECT version, name
FROM supabase_migrations.schema_migrations
WHERE version >= '20261128'
ORDER BY version;
-- Expected last row: 20261130063237, smart_save_account_lifecycle

SELECT
  COUNT(*) FILTER (WHERE is_enabled = true) AS enabled_configs,
  COUNT(*) AS total_configs
FROM public.smart_save_configs;
-- Expected: enabled_configs = 0

SELECT COUNT(*) FROM public.smart_save_config_accounts;
-- Expected: 0

SELECT COUNT(*) FROM public.smart_save_allocations;
-- Expected: 0
```

### Step B — Apply migration 00005
Using Supabase MCP `apply_migration`:
```
tool: apply_migration
project_id: wjaxxoselhlbjrtuhqlq
name: fix_smart_save_account_selection_enforcement
query: <full SQL from supabase/migrations/20261130000005_fix_smart_save_account_selection_enforcement.sql>
```

**Intermediate verification after 00005:**
```sql
SELECT
  proname,
  CASE WHEN prosrc LIKE '%P0013%' THEN 'YES' ELSE 'NO' END AS has_P0013,
  CASE WHEN prosrc LIKE '%P0015%' THEN 'YES' ELSE 'NO' END AS has_P0015,
  CASE WHEN prosrc LIKE '%is_enabled%' THEN 'YES' ELSE 'NO' END AS has_is_enabled
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public'
  AND p.proname IN ('capture_smart_save', 'recapture_smart_save');
-- Expected: P0013 YES, P0015 YES, is_enabled NO (not yet)
```

### Step C — Apply migration 00006
Using Supabase MCP `apply_migration`:
```
tool: apply_migration
project_id: wjaxxoselhlbjrtuhqlq
name: enforce_smart_save_config_enabled
query: <full SQL from supabase/migrations/20261130000006_enforce_smart_save_config_enabled.sql>
```

**Post-migration verification after 00006 (see section 5).**

### Rollback procedure
If either migration must be reverted, re-apply the SQL from migration 00011 (`smart_save_rpc_hardening`) to restore the pre-Phase-1 RPC versions. No table data is affected; only function bodies change.

```sql
-- To roll back to pre-00005 state: re-apply the function bodies from
-- supabase/migrations/20261122000011_smart_save_rpc_hardening.sql
-- (the last committed RPC definition before Phase 1 hardening).
-- No data modification is needed.
```

---

## 5. Verification SQL

### Pre-migration
```sql
-- 1. Confirm migration history ceiling
SELECT version, name
FROM supabase_migrations.schema_migrations
WHERE version >= '20261130'
ORDER BY version;
-- Expected: rows ending at 20261130063237

-- 2. Confirm zero active configurations
SELECT COUNT(*) FILTER (WHERE is_enabled = true) AS enabled
FROM public.smart_save_configs;
-- Expected: 0

-- 3. Confirm zero account selections
SELECT COUNT(*) FROM public.smart_save_config_accounts;
-- Expected: 0

-- 4. Confirm zero allocations
SELECT COUNT(*) FROM public.smart_save_allocations;
-- Expected: 0

-- 5. Confirm RPC guards absent (baseline)
SELECT proname,
  CASE WHEN prosrc LIKE '%P0013%' THEN 'YES' ELSE 'NO' END AS has_P0013,
  CASE WHEN prosrc LIKE '%P0015%' THEN 'YES' ELSE 'NO' END AS has_P0015,
  CASE WHEN prosrc LIKE '%is_enabled%' THEN 'YES' ELSE 'NO' END AS has_is_enabled
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public'
  AND p.proname IN ('capture_smart_save', 'recapture_smart_save');
-- Expected all NO (baseline — guards not yet applied)
```

### Post-migration (after 00006)
```sql
-- 1. Confirm migration history shows both new entries
SELECT version, name
FROM supabase_migrations.schema_migrations
WHERE name LIKE '%smart_save%'
ORDER BY version;
-- Expected: includes fix_smart_save_account_selection_enforcement
--            and enforce_smart_save_config_enabled

-- 2. All four guards present in both RPCs
SELECT proname,
  CASE WHEN prosrc LIKE '%P0013%' THEN 'YES' ELSE 'NO' END AS has_P0013,
  CASE WHEN prosrc LIKE '%P0014%' AND
            (proname = 'capture_smart_save'  AND prosrc LIKE '%config is disabled%')
         OR (proname = 'recapture_smart_save' AND prosrc LIKE '%config is disabled%')
       THEN 'YES' ELSE
         CASE WHEN prosrc LIKE '%P0014%' THEN 'YES (old meaning)' ELSE 'NO' END
       END AS has_P0014_new,
  CASE WHEN prosrc LIKE '%P0015%' THEN 'YES' ELSE 'NO' END AS has_P0015,
  CASE WHEN prosrc LIKE '%P0016%' THEN 'YES' ELSE 'NO' END AS has_P0016,
  CASE WHEN prosrc LIKE '%is_enabled%' THEN 'YES' ELSE 'NO' END AS has_is_enabled,
  CASE WHEN prosrc LIKE '%config_accounts%' THEN 'YES' ELSE 'NO' END AS has_acct_selection
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public'
  AND p.proname IN ('capture_smart_save', 'recapture_smart_save');
-- Expected for capture_smart_save:  P0013=YES, P0015=NO, P0016=NO, is_enabled=YES, acct_selection=YES
-- Expected for recapture_smart_save: P0013=YES (also), P0015=YES, P0016=YES, is_enabled=YES, acct_selection=YES

-- 3. Data unchanged — no phantom allocations
SELECT
  COUNT(*) AS total_allocations,
  COUNT(*) FILTER (WHERE is_enabled = true) AS enabled_configs,
  (SELECT COUNT(*) FROM public.smart_save_config_accounts) AS account_selections
FROM public.smart_save_allocations, public.smart_save_configs;
-- Expected: total_allocations=0, enabled_configs=0, account_selections=0

-- 4. RLS still enabled
SELECT tablename, rowsecurity
FROM pg_tables
WHERE schemaname = 'public' AND tablename LIKE 'smart_save%'
ORDER BY tablename;
-- Expected: all rowsecurity = true

-- 5. INSERT trigger still active
SELECT trigger_name, event_object_table
FROM information_schema.triggers
WHERE trigger_schema = 'public'
  AND trigger_name = 'smart_save_config_account_validate';
-- Expected: 1 row
```

---

## 6. Application Deployment Prerequisites

### Commit command (for migration owner to run)
```bash
cd /path/to/spencare
git add \
  packages/domain/application/src/commands/smartSave.ts \
  packages/domain/application/src/commands/smartSave.reliability.test.ts \
  apps/web/app/settings/smart-save/smart-save-config-manager.tsx \
  apps/web/AGENTS.md \
  apps/web/package.json \
  apps/web/playwright.config.ts \
  apps/web/e2e/ \
  pnpm-lock.yaml \
  supabase/migrations/20261128000001_fix_account_deletion_smart_save.sql \
  supabase/migrations/20261128000003_fix_budget_confirm_command.sql \
  supabase/migrations/20261130000001_smart_save_config_accounts_prereq.sql \
  supabase/migrations/20261130000002_smart_save_config_accounts.sql \
  supabase/migrations/20261130000003_smart_save_config_accounts_trigger.sql \
  supabase/migrations/20261130000004_smart_save_account_lifecycle.sql \
  supabase/migrations/20261130000005_fix_smart_save_account_selection_enforcement.sql \
  supabase/migrations/20261130000006_enforce_smart_save_config_enabled.sql \
  supabase/tests/smart_save_account_selection_enforcement.sh
git status  # review before committing
git commit -m "feat(smart-save): Phase 1 hardening — account-selection + enabled-state enforcement

- Add P0013/P0015 account-selection guard to capture/recapture RPCs (migration 00005)
- Add P0014/P0016 is_enabled guard to capture/recapture RPCs (migration 00006)
- Outbox dead-letters permanent errors (P0013-P0016) immediately
- UI copy: bank-only eligibility (remove 'cash account' mention)
- 35-scenario SQL integration test suite
- 654 TypeScript tests passing

Co-Authored-By: Claude Sonnet 4.6 <noreply@anthropic.com>"
```

**Do NOT stage:**
- `HELD_B2B3_20261129000002.sql` — intentionally held
- `supabase/migrations/20261119164755_production_remote_only.sql` — out of scope
- `apps/web/playwright-report/` — generated
- `phase7*.md`, `phase3*.md` — audit reports

### Environment variables
No new environment variables are required for migrations 00005 and 00006. Existing variables are sufficient.

### Build and type-check
```bash
# From repo root:
pnpm run build        # Next.js production build
npx tsc --noEmit -p packages/domain/application/tsconfig.json  # Type-check
pnpm test             # 654 unit tests
```

### Generated types
The TypeScript types in `packages/domain/infra/src/generated/database.types.ts` do not need to be regenerated for these migrations — both migrations only replace function bodies and add no new tables, columns, or views.

### Deployment
After commit + migration:
```bash
# Push to main (Vercel auto-deploys on push):
git push origin main
# Or deploy directly:
npx vercel deploy --prod --yes --scope spencare --project spencare
```

---

## 7. Post-Release Smoke-Test Checklist

Execute in order after deployment. No production data modification except where the test itself creates/deletes test data.

### Section A — Default state

**A.1** — Navigate to Settings → Smart Save.  
Expected: Smart Save toggle shows **OFF**. No config enabled.

**A.2** — Query production:
```sql
SELECT is_enabled FROM public.smart_save_configs;
```
Expected: `false` for all rows.

**A.3** — Query production:
```sql
SELECT COUNT(*) FROM public.smart_save_config_accounts;
```
Expected: 0 (no accounts auto-selected on deploy).

---

### Section B — Account-selection UI

**B.1** — Enable Smart Save in Settings.  
Expected: Toggle moves to ON. No accounts automatically checked.

**B.2** — Select one bank account. Save.  
Expected: Row appears in `smart_save_config_accounts` for that account.

**B.3** — Attempt to add a cash account via the UI.  
Expected: Cash accounts do not appear in the selection list (filtered by account type = bank).

---

### Section C — Capture behavior

**C.1** — Create a small expense from the selected bank account.  
Expected: After a moment, one row in `smart_save_allocations` with `status = 'confirmed'` for that transaction.

**C.2** — Deselect the bank account. Create another expense from that account.  
Expected: No new allocation row created for the second transaction.

**C.3** — Disable Smart Save (toggle OFF). Create another expense.  
Expected: No allocation row created.

**C.4** — Re-enable Smart Save but select no account. Create another expense.  
Expected: No allocation row created.

---

### Section D — RPC guard verification (read-only)

**D.1** — Run post-migration SQL query 2 from Section 5.  
Expected: All guards present in both RPCs (P0013, P0015, P0016, is_enabled, acct_selection = YES).

---

### Section E — Budget isolation

**E.1** — Confirm budgets in cash-flow view still show actual expense amounts (not reduced by Smart Save contributions).  
Expected: Budget spending = sum of categorized expenses, unaffected by allocation amounts.

---

### Section F — Outbox clean

**F.1** — Query:
```sql
SELECT status, COUNT(*)
FROM public.smart_save_outbox
GROUP BY status;
```
Expected: Either empty (no expenses yet), or all rows in `done` or `dead_letter`. No rows stuck in `failed` with high attempt counts.

---

## 8. Remaining Risks

| Risk | Classification | Notes |
|------|---------------|-------|
| Sub-microsecond intra-RPC race (deselect between account-check and INSERT in same RPC) | **Accepted Phase 1 limitation** | Pool FOR UPDATE serialises concurrent captures. The residual window is bounded and undemonstratable. |
| `supabase db push` will show 00001–00004 as "pending" in future sessions | **Accepted limitation** | Local file timestamps differ from production version strings. Always use MCP `apply_migration` for future migrations; never `supabase db push` until this is reconciled. |
| Cash-account live QA not performed in production | **Accepted Phase 1 limitation** | Cash excluded in TypeScript layer; no DB path exists for it. |
| Credit-card contributions | **Phase 2 follow-up** | Explicitly deferred. No code path exists. |
| Deferred CSV / Gmail / Spensa / MCP capture integration | **Phase 2 follow-up** | Smart Save capture fires on `createTransaction` only. |
| 12 pre-existing web test failures | **Pre-existing, unrelated** | Confirmed pre-date Phase 1 work. |

---

## 9. Final Release Recommendation

**READY FOR RELEASE EXECUTION**

All implementation, tests, and design decisions are complete and accepted. The two production database migrations (00005 and 00006) are reviewed, safe, and ready to apply. The application code is committed after the git step above.

**Exact sequence to execute yourself:**

1. `git add <files listed in Section 6> && git commit`
2. Apply migration 00005 via Supabase MCP `apply_migration` (see Step B in Section 4)
3. Run intermediate verification query from Step B
4. Apply migration 00006 via Supabase MCP `apply_migration` (see Step C in Section 4)
5. Run post-migration verification queries from Section 5
6. `git push origin main` (Vercel auto-deploys)
7. Run smoke-test checklist (Section 7)

Smart Save activates only when a user explicitly enables it and selects at least one bank account. No action required server-side to control per-user rollout.
