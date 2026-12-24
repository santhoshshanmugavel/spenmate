# Smart Save Phase 1 — Production Release Gate Report
**Date:** 2026-11-30  
**Scope:** Final production readiness assessment — read-only production inspection  
**Verdict:** **B. READY AFTER EXPLICIT PREREQUISITES**

---

## Executive Release Verdict

Smart Save Phase 1 implementation is functionally complete and locally accepted.  
**Production release is BLOCKED** on two unapplied migrations and one uncommitted changeset.  
No code design changes are required. The prerequisites are mechanical deploy steps only.

---

## 1. Migration Status Comparison

### Phase 1 migration set (6 required migrations)

| # | File | Purpose | Local Files | Local DB | Production |
|---|------|---------|------------|---------|------------|
| Pre-A | `20261128000001_fix_account_deletion_smart_save.sql` | Account deletion cascade for Smart Save | ✅ Present (untracked) | ✅ Applied | ✅ Applied |
| A | `20261130000001_smart_save_config_accounts_prereq.sql` | `is_enabled` column prereq | ✅ Present (untracked) | ✅ Applied | ✅ Applied as `20261130063143` |
| B | `20261130000002_smart_save_config_accounts.sql` | `smart_save_config_accounts` join table, FK, unique index | ✅ Present (untracked) | ✅ Applied | ✅ Applied as `20261130063156` |
| C | `20261130000003_smart_save_config_accounts_trigger.sql` | INSERT validation trigger | ✅ Present (untracked) | ✅ Applied | ✅ Applied as `20261130063209` |
| D | `20261130000004_smart_save_account_lifecycle.sql` | `archive_account` / `delete_own_account` lifecycle | ✅ Present (untracked) | ✅ Applied | ✅ Applied as `20261130063237` |
| **E** | **`20261130000005_fix_smart_save_account_selection_enforcement.sql`** | **Account-selection guard in RPCs (P0013/P0015)** | ✅ Present (untracked) | ✅ Applied | **❌ NOT APPLIED** |
| **F** | **`20261130000006_enforce_smart_save_config_enabled.sql`** | **is_enabled guard in RPCs (P0014/P0016)** | ✅ Present (untracked) | ✅ Applied | **❌ NOT APPLIED** |

### Version naming note
Migrations A–D were applied to production in a prior session with different timestamp prefixes (`20261130063143` etc.) versus the local file names (`20261130000001` etc.). The SQL content is identical; only the version string differs. This is a known development-flow artifact and does not affect correctness. It does mean `supabase db push` will show A–D as "pending" — they must be skipped when applying E and F (apply E and F directly via SQL or Supabase MCP `apply_migration`).

---

## 2. Production Schema Verification (Read-Only)

### Tables and columns
| Check | Result |
|-------|--------|
| `smart_save_configs.is_enabled` column exists | ✅ |
| `smart_save_config_accounts` table exists | ✅ |
| `smart_save_allocations`, `pools`, `events`, `outbox`, `exclusions` | ✅ All present |
| All 7 Smart Save tables have RLS enabled | ✅ |
| `smart_save_config_accounts` RLS policy "Users manage their own…" | ✅ |

### Triggers (production)
| Trigger | Table | Event | Status |
|---------|-------|-------|--------|
| `smart_save_config_account_validate` | `smart_save_config_accounts` | BEFORE INSERT | ✅ Present |
| `auto_done_failed_outbox_tg` | `smart_save_events` | AFTER INSERT | ✅ Present |
| `smart_save_events_no_delete` | `smart_save_events` | BEFORE DELETE | ✅ Present |
| `smart_save_events_no_update` | `smart_save_events` | BEFORE UPDATE | ✅ Present |

### RPC guard verification (production — CRITICAL)
| Function | P0013 | P0014 | P0015 | P0016 | `is_enabled` check | Account-selection check |
|----------|-------|-------|-------|-------|------------------|----------------------|
| `capture_smart_save` | ❌ NO | ❌ NO | — | — | ❌ NO | ❌ NO |
| `recapture_smart_save` | ✅ YES (old meaning: no reversed alloc) | ✅ YES (old meaning: currency mismatch) | ❌ NO | ❌ NO | ❌ NO | ❌ NO |

**Conclusion:** Production RPCs are the **pre-migration-00005** versions. Neither account-selection nor `is_enabled` is enforced at the database level in production. A service_role caller (outbox cron) can capture allocations for unselected accounts and disabled configs. This is the primary release blocker.

---

## 3. Production Smart Save Data State (Read-Only)

| Metric | Value |
|--------|-------|
| Total configs | 1 |
| Enabled configs (`is_enabled = true`) | **0** |
| Account selections | **0** |
| Total allocations | **0** |
| Confirmed allocations | **0** |
| Reversed allocations | **0** |
| Pools | **0** |
| Outbox rows | **0** |

**Assessment:** Production is a clean slate. Smart Save has never been activated for any user. No silent enrollment has occurred. No unexpected allocations exist. Historical data is unaffected. Safe to apply migrations E and F without data risk.

---

## 4. Local Commit and Working-Tree Status

**Latest commit:** `4865c64 build(smart-save): regenerate types + remove (client as any) casts`

### Uncommitted files

| File | Type | Contains |
|------|------|---------|
| `packages/domain/application/src/commands/smartSave.ts` | Modified | Outbox terminal error classification (P0013/P0014/P0015/P0016 → dead-letter immediately) |
| `packages/domain/application/src/commands/smartSave.reliability.test.ts` | Modified | 6 new terminal classification unit tests |
| `apps/web/app/settings/smart-save/smart-save-config-manager.tsx` | Modified | Copy fix: "bank or cash account" → "bank account" (Phase 1: cash ineligible) |
| `apps/web/package.json` + `pnpm-lock.yaml` | Modified | Playwright e2e test scripts added |
| `supabase/migrations/20261130000005_…sql` | Untracked | Migration E — account-selection RPC enforcement |
| `supabase/migrations/20261130000006_…sql` | Untracked | Migration F — is_enabled RPC enforcement |
| `supabase/tests/smart_save_account_selection_enforcement.sh` | Untracked | 35-scenario SQL integration test suite |
| Phase report `.md` files (various) | Untracked | Audit reports — not shipped to production |

**All Phase 1 hardening changes are uncommitted.** They must be committed before deployment.

---

## 5. Test Results

| Suite | Count | Result |
|-------|-------|--------|
| domain-application TypeScript unit tests | 654 | ✅ ALL PASS |
| SQL integration tests (local) | 35/35 | ✅ ALL PASS |
| TypeScript compilation (`tsc --noEmit`) | 0 errors | ✅ CLEAN |
| Web test suite | 12 failures | ⚠️ Pre-existing (confirmed by stash test) |

The 12 web failures pre-date all Phase 1 changes and are unrelated to Smart Save.

---

## 6. Product-Scope Compliance

| Phase 1 decision | Implementation status |
|-----------------|----------------------|
| Smart Save disabled by default | ✅ `is_enabled = false` default; 0 enabled configs in production |
| Explicit bank account selection required | ✅ `smart_save_config_accounts` join table; `is_enabled` guard |
| New accounts not auto-selected | ✅ No trigger auto-inserts into `smart_save_config_accounts` |
| Cash ineligible | ✅ `account.type !== 'bank'` check in TypeScript; UI copy corrected |
| Credit-card contributions deferred | ✅ Not in scope, no code path for it |
| Multi-currency configs isolated | ✅ Separate pool per `(user_id, currency)` |
| Deselection prevents future contributions | ✅ P0013/P0015 at DB level (after migration E applied) |
| Existing allocations preserved after deselection | ✅ Deselection does not delete allocations |
| Release = virtual adjustment only | ✅ No bank transfer created |
| Budgets track actual categorized expenses only | ✅ Smart Save allocations are separate from transaction categorization |

**No scope mismatch found.**

---

## 7. Risk Assessment

| Risk | Classification | Evidence |
|------|---------------|---------|
| **Sub-microsecond intra-RPC race** (deselect between account-check and INSERT in same RPC call) | Accepted Phase 1 limitation | Pool FOR UPDATE demonstrated (Scenario I); sub-ms window not demonstrable, risk bounded |
| **Fire-and-forget capture reliability** | Accepted Phase 1 limitation | Outbox pattern handles retries; terminal errors now dead-letter immediately |
| **Outbox recovery behavior** (P0013/P0014/P0015/P0016 → dead-letter immediately after migration E+F) | Accepted Phase 1 limitation | 6 unit tests confirm classification; TypeScript fix uncommitted but ready |
| **Cash account live QA missing** | Accepted Phase 1 limitation | Cash excluded in TypeScript layer; no production cash-capture path exists |
| **12 pre-existing web test failures** | Accepted pre-existing limitation | Confirmed pre-exist before all Phase 1 changes |
| **Deferred CSV, Gmail, Spensa AI, MCP integrations** | Phase 2 follow-up | Smart Save capture fires on `createTransaction` only; no AI-path capture yet |
| **Credit-card lifecycle** | Phase 2 follow-up | Explicitly deferred; no code path exists |
| **Version naming gap in migrations A–D** (local `000001`–`000004` vs production `063143`–`063237`) | Accepted limitation | `supabase db push` will show A–D as pending; apply E+F directly via SQL to avoid re-applying A–D |

---

## 8. Exact Steps Required Before Release

### Step 1 — Commit all Phase 1 changes
```bash
cd /path/to/spencare
git add \
  packages/domain/application/src/commands/smartSave.ts \
  packages/domain/application/src/commands/smartSave.reliability.test.ts \
  apps/web/app/settings/smart-save/smart-save-config-manager.tsx \
  apps/web/package.json \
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
git commit -m "feat(smart-save): Phase 1 hardening — account-selection + enabled-state enforcement"
```

### Step 2 — Apply migration E to production (account-selection RPC enforcement)
Apply the SQL from `supabase/migrations/20261130000005_fix_smart_save_account_selection_enforcement.sql` to production via Supabase dashboard SQL editor or Supabase MCP `apply_migration`. **Do NOT use `supabase db push`** (it would also try to re-apply the A–D naming variants).

After applying, verify:
```sql
SELECT proname,
  CASE WHEN prosrc LIKE '%P0013%' THEN 'YES' ELSE 'NO' END AS has_P0013,
  CASE WHEN prosrc LIKE '%P0015%' THEN 'YES' ELSE 'NO' END AS has_P0015
FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public' AND p.proname IN ('capture_smart_save', 'recapture_smart_save');
```
Expected: both YES for P0013 and P0015.

### Step 3 — Apply migration F to production (is_enabled RPC enforcement)
Apply the SQL from `supabase/migrations/20261130000006_enforce_smart_save_config_enabled.sql` to production.

After applying, verify:
```sql
SELECT proname,
  CASE WHEN prosrc LIKE '%is_enabled%' THEN 'YES' ELSE 'NO' END AS has_is_enabled,
  CASE WHEN prosrc LIKE '%P0014%' THEN 'YES' ELSE 'NO' END AS has_P0014,
  CASE WHEN prosrc LIKE '%P0016%' THEN 'YES' ELSE 'NO' END AS has_P0016
FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public' AND p.proname IN ('capture_smart_save', 'recapture_smart_save');
```
Expected: all YES.

### Step 4 — Deploy to Vercel
```bash
npx vercel deploy --prod --yes --scope spencare --project spencare
```
Or push to `main` (GitHub auto-deploy on Vercel).

### Step 5 — Post-deployment smoke test
1. Sign in to production. Navigate to Settings → Smart Save.
2. Confirm Smart Save is **OFF** (no config enabled).
3. Toggle Smart Save ON, select one bank account.
4. Create a small expense from that account.
5. Verify an allocation row appears in `smart_save_allocations`.
6. Verify pool `total_captured_minor` increments.
7. Toggle Smart Save OFF.
8. Create another expense. Verify no new allocation is created (config disabled).
9. Deselect the account. Create another expense. Verify no allocation (account not selected).

### Activation condition
Smart Save activates per-user only when the user explicitly enables it and selects at least one bank account in Settings → Smart Save. No automatic enrollment. No action required server-side.

### Rollback
If migrations E or F cause issues: revert by re-running the original RPC SQL from migration 00011 (`smart_save_rpc_hardening`) to restore the pre-Phase-1 versions. No data mutation is required — migrations E and F only replace function bodies.

---

## 9. What Has NOT Been Changed

- Production database: no writes, no migrations applied, no configuration changed
- Production environment variables: unchanged
- GitHub: no pushes, no PRs created or modified
- Vercel: no deployments triggered
- Smart Save activation state for any user: unchanged (0 enabled configs)
- Any existing allocation, transaction, or account balance: unchanged
- Local git history: no commits made, no amends

---

## Release Checklist

- [ ] Commit all Phase 1 changes (Step 1)
- [ ] Apply migration 20261130000005 to production (Step 2) and verify P0013/P0015 present in RPCs
- [ ] Apply migration 20261130000006 to production (Step 3) and verify is_enabled/P0014/P0016 present in RPCs
- [ ] Deploy to Vercel (Step 4)
- [ ] Run post-deployment smoke test (Step 5)
- [ ] Smart Save remains OFF for all users until they enable it themselves
