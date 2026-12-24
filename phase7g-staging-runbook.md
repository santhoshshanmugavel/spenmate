# Phase 7E/7F/7G — Staging Runbook

> **DO NOT EXECUTE** — Preparation only. Execution requires explicit sign-off.
>
> Phase 7G restrictions remain in force until production sign-off:
> - No production migrations
> - No production deployment  
> - No historical data modifications

---

## 0. Pre-flight (read-only)

```bash
# Verify local build is green before anything else
cd /Users/santhoshs/Desktop/spencare
pnpm build
pnpm typecheck
pnpm --filter=@spencare/domain-application test
pnpm --filter=@spencare/web test
```

Expected: all pass.

```bash
# Confirm migration count and ordering
ls supabase/migrations/ | sort | tail -20
```

Expected last 15 migrations in this exact order:
1. `20261108000002_reenable_statement_close_day.sql`
2. `20261108000003_statement_close_day_reconciliation_note.sql`
3. `20261108000004_apply_payment_to_obligation_rpc.sql`
4. `20261108000005_reverse_payment_allocation_rpc.sql`
5. `20261108000006_payment_links_partial_unique_index.sql`
6. `20261109000001_capture_bank_and_transfer.sql`
7. `20261109000002_cc_foundation_tables.sql`
8. `20261109000003_cc_transfer_state.sql`
9. `20261109000004_cc_reconciliation_adjustments.sql`
10. `20261109000005_cc_payment_links_v2.sql`
11. `20261109000006_cc_obligations_immutability.sql`
12. `20261109000007_cc_allocation_rpcs.sql`
13. `20261109000008_reverse_payment_allocation_v2_rpc.sql`
14. `20261109000009_deprecate_force_mark_paid.sql`
15. `20261109000010_external_settlement_idempotency_rpc.sql`

```bash
# Verify no active CC allocations exist in staging (pre-migration state check)
# Run against staging DB:
SELECT count(*) FROM credit_card_payment_links;
SELECT count(*) FROM credit_card_obligations;
```

Document baseline counts before proceeding.

---

## 1. Database backup (REQUIRED before any migration)

```bash
# Supabase staging — via Supabase dashboard or CLI:
supabase db dump --project-ref <STAGING_PROJECT_REF> > spencare_staging_backup_$(date +%Y%m%d_%H%M%S).sql
```

Store backup in a durable location (not the repo). Confirm backup file size is non-zero before proceeding.

**Rollback window**: migrations 20261108000004 through 20261109000010 add new tables and columns only (additive). The only partially-destructive operation is `20261108000006` which drops the old unconditional unique index and replaces it with a partial index. That migration includes a safety abort if duplicate active allocations exist. Rollback of that specific migration requires manual index recreation. Document the original index DDL before running:

```sql
-- Pre-migration: record existing unique index on credit_card_payment_links
\d credit_card_payment_links
```

---

## 2. Migration execution order

Run via Supabase CLI against the staging project:

```bash
supabase db push --project-ref <STAGING_PROJECT_REF>
```

This applies all pending migrations in filename order (which is correct).

**Manual step-by-step alternative** (if CLI push fails):

```bash
# Apply one at a time, verify between each
supabase db execute --project-ref <STAGING_PROJECT_REF> \
  --file supabase/migrations/20261108000002_reenable_statement_close_day.sql
# verify: psql -c "SELECT obj_description('credit_card_obligations'::regclass)"

supabase db execute --project-ref <STAGING_PROJECT_REF> \
  --file supabase/migrations/20261108000003_statement_close_day_reconciliation_note.sql
# verify: no errors

supabase db execute --project-ref <STAGING_PROJECT_REF> \
  --file supabase/migrations/20261108000004_apply_payment_to_obligation_rpc.sql
# verify: psql -c "\df apply_payment_to_obligation"

# ... continue in order through 20261109000010
```

**Stop condition**: if any migration fails, do NOT continue. Assess the error and restore from backup if the DB is in a partial state.

---

## 3. Post-migration DB verification

```sql
-- New tables exist
SELECT table_name FROM information_schema.tables
WHERE table_schema = 'public'
AND table_name IN (
  'cc_advance_pool', 'cc_statement_credits', 'cc_statement_credit_applications',
  'cc_transfer_state', 'cc_reconciliation_adjustments'
);
-- Expected: 5 rows

-- New columns on credit_card_payment_links
SELECT column_name FROM information_schema.columns
WHERE table_name = 'credit_card_payment_links'
AND column_name IN ('reversed_at', 'pool_id', 'source');
-- Expected: 3 rows

-- New columns on credit_card_obligations
SELECT column_name FROM information_schema.columns
WHERE table_name = 'credit_card_obligations'
AND column_name IN ('original_statement_balance_minor', 'original_due_date');
-- Expected: 2 rows

-- New RPCs exist
SELECT routine_name FROM information_schema.routines
WHERE routine_schema = 'public'
AND routine_name IN (
  'apply_payment_to_obligation', 'reverse_payment_allocation',
  'allocate_cc_transfer', 'pay_specific_obligation',
  'upsert_cc_obligation', 'drain_advance_pool_to_obligation',
  'reverse_payment_allocation_v2', 'mark_obligation_paid_externally'
);
-- Expected: 8 rows

-- Deprecation in place
SELECT prosrc FROM pg_proc
WHERE proname = 'force_mark_cc_obligation_paid';
-- Expected: contains 'RAISE EXCEPTION'

-- Partial unique index on payment links
SELECT indexname, indexdef FROM pg_indexes
WHERE tablename = 'credit_card_payment_links'
AND indexname LIKE '%unique%';
-- Expected: partial index with WHERE reversed_at IS NULL
```

---

## 4. App deployment order (staging)

1. Deploy database migrations (Step 2 above) — must complete before app deploy
2. Deploy `@spencare/web` to staging Vercel project
3. Deploy any edge functions if applicable (none expected for 7E/7F/7G)

```bash
# Vercel staging deploy (do NOT use --prod)
vercel deploy --project spencare-staging
```

---

## 5. Smoke tests (staging)

### 5a. Credit card payment flow

1. Log in with a test CC account
2. Add a credit card with `payment_due_day` set
3. Navigate to Settings → Accounts → [card] → Edit
4. Verify "Statement closes" and "Payment due" fields both appear
5. Verify billing cycle preview shows "Next bill due" and "Following bill due"
6. Save — verify no errors

### 5b. Payment capture and allocation

1. Create a bank transfer transaction matching a CC statement amount
2. Promote the capture
3. Verify `cc_transfer_state` row exists with `status='allocated'`
4. Verify `credit_card_payment_links` row exists
5. Verify obligation `paid_minor` updated

### 5c. Payment reversal

1. Delete the transaction from 5b
2. Verify `cc_transfer_state.status='reversed'`
3. Verify `credit_card_payment_links` rows have `reversed_at` set
4. Verify obligation `paid_minor` back to 0

### 5d. Mark paid externally

1. Find an unpaid obligation
2. Use "Mark as paid externally" action
3. Verify `cc_reconciliation_adjustments` row created with `source_evidence='user_confirmed'`
4. Verify obligation shows as paid, `remaining_minor = 0`

### 5e. Historical statement immutability

```sql
-- Attempt to modify a frozen obligation — should fail
UPDATE credit_card_obligations
SET statement_balance_minor = 0
WHERE original_statement_balance_minor IS NOT NULL
LIMIT 1;
-- Expected: ERROR from trigger
```

### 5f. Bank extraction (notification parser v2)

1. Trigger a bank SMS/notification parse that matches a known BANK_PATTERNS entry
2. Verify `capture_candidates.bank` field is populated
3. Verify `capture_events.extracted_bank` is populated

---

## 6. Monitoring checklist (post-deploy, first 24h)

- [ ] No 500 errors on `/api/accounts` or `/api/obligations` endpoints
- [ ] `cc_transfer_state` table has no rows stuck in `status='pending'` after 10 minutes
- [ ] No new `force_mark_cc_obligation_paid` calls in DB logs (should raise exception now)
- [ ] `credit_card_payment_links` have no rows with `reversed_at IS NULL` and `amount_applied_minor = 0`
- [ ] `cc_advance_pool` rows, if any, have `remaining_minor >= 0`
- [ ] Error rate on Vercel: no spike above baseline

---

## 7. Rollback limitations

**Additive migrations are non-destructive forward**: all 15 migrations add columns, tables, indexes, or RPCs. Rolling back the app code without rolling back migrations is safe — old code ignores new columns.

**Rolling back migrations** requires manual SQL for each step. The critical ones:

| Migration | Rollback SQL required |
|---|---|
| `20261108000006` | Re-create old unconditional unique index on `(obligation_id, transaction_id)` |
| `20261109000005` | Drop `pool_id`, `source` columns from `credit_card_payment_links` |
| `20261109000006` | Drop `original_statement_balance_minor`, `original_due_date` from obligations; drop trigger |
| `20261109000003` | Drop `cc_transfer_state` table |
| Others | Drop respective tables/functions |

**Non-rollbackable**: once `original_statement_balance_minor` is populated for any obligation, that value is authoritative for that obligation's history. The backfill in `20261109000006` only sets `original_due_date` for existing rows; `original_statement_balance_minor` is null until set by application logic. So the backfill itself is safe to roll back.

**Known risk (two-date model)**: `getCreditCardBillingStatus` does not handle `statement_close_day`. Do NOT create two-date accounts in staging or production until this is fixed. All existing accounts have `statement_close_day = null` and are unaffected.

---

## 8. Sign-off checklist

Before production deployment, the following must be signed off:

- [ ] Staging deploy completed without errors
- [ ] All 8 smoke tests passed
- [ ] DB verification queries show correct counts
- [ ] No monitoring alerts in first 24h on staging
- [ ] Two-date billing gap acknowledged and accepted (or fixed)
- [ ] DB backup confirmed for production before migration
- [ ] Explicit approval from release manager
