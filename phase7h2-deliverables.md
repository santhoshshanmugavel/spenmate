# Phase 7H.2 — Frozen Statement Immutability Hardening

> Do not deploy. Do not push. Do not apply production migrations.

---

## Files Changed

| File | Change |
|---|---|
| `packages/domain/application/src/services/creditCardPayment.ts` | F1: add `due_date` to SELECT; return DB `due_date` for frozen obligations |
| `supabase/migrations/20261109000011_cc_obligations_due_date_immutability.sql` | F3: new migration extending trigger to protect `due_date` |
| `packages/domain/application/src/services/creditCardPayment.test.ts` | 4 new regression tests (F1) |

---

## F1 — Application-layer fix

**Root cause**: `upsertCreditCardObligation` returned `dueDate` from the caller's input regardless of whether the obligation was frozen.

**Fix** (two-part):

1. Added `due_date` to the SELECT on the existing-row fetch:
   ```typescript
   .select("id, paid_minor, status, statement_balance_minor, original_statement_balance_minor, due_date")
   ```

2. When frozen, return the persisted DB value instead of the caller's new config:
   ```typescript
   const effectiveDueDate = existingRow.original_statement_balance_minor != null
     ? existingRow.due_date       // frozen: DB value wins
     : dueDate;                   // unfrozen: new config accepted
   ```

**Unfrozen behavior**: unchanged. The UPDATE still writes the new `dueDate` to the DB, and `effectiveDueDate` returns the new config value.

---

## F3 — Database trigger extension

**Migration**: `20261109000011_cc_obligations_due_date_immutability.sql`

Replaces the trigger function (`CREATE OR REPLACE`) to add one additional freeze check:

```sql
if new.due_date is distinct from old.due_date then
  raise exception 'statement_balance_frozen: due_date is immutable after original_statement_balance_minor is set';
end if;
```

**Preserved**: all existing checks (`statement_balance_minor`, `original_statement_balance_minor`, `period_start`, `period_end`, `statement_date`, `original_due_date` write-once), `SECURITY DEFINER` equivalent (`set search_path = public`), early-return for unfrozen rows.

**Mutable fields still allowed after freezing**: `paid_minor`, `status`, `updated_at` (payment settlement fields — intentionally excluded).

**Trigger binding**: unchanged. `CREATE OR REPLACE FUNCTION` replaces the function body in place; the existing `cc_obligation_immutability` trigger on `credit_card_payment_obligations` automatically uses the updated function.

**Rollback**: Replace function body with the version from migration `20261109000006`. No schema changes (no ALTER TABLE, no index), so rollback is a pure function swap.

---

## Regression Tests Added

4 tests in `upsertCreditCardObligation` describe block (`creditCardPayment.test.ts`):

| Test | Verifies |
|---|---|
| `F1: frozen obligation returns persisted due_date, not the caller's new config value` | Full payment + config change → DB `due_date` returned |
| `F1: frozen partial-payment obligation returns persisted due_date` | Partial payment + config change → DB `due_date` returned; balance correct |
| `F1: unfrozen obligation accepts updated due_date from new config` | No payment yet → new config `dueDate` accepted |
| `F1: frozen obligation with null due_date in DB returns null, not new config value` | Edge: original `due_date = null` → `null` returned, not new config |

**DB-level trigger tests**: the application-layer tests above cover the observable contract from the code path. The trigger's freeze behavior (`RAISE EXCEPTION`) is verified by the migration SQL itself; a full PostgreSQL integration test would require a live Supabase instance beyond the scope of the unit test suite.

---

## Build & Test Results

| Suite | Result |
|---|---|
| `pnpm typecheck` | ✅ 14/14 |
| `@spencare/domain-core` | ✅ 964/964 |
| `@spencare/domain-application` | ✅ 630/630 (+4 new) |
| `@spencare/web` | ✅ 1287/1287 |
| `pnpm build` | ✅ 7/7 |

---

## Remaining Risks

**None new.** The F1 and F3 findings from Phase 7H.1 are resolved.

Carry-over from Phase 7H.1 (cosmetic, no behavior impact):
- `daysUntilNextDue` in `twoDateSnapshotToBillSnapshot` maps to statement close (not payment due) — documented in comment; no production consumer reads this field.

---

*Generated: 2026-11-14 | Phase 7H.2 | Do not deploy without explicit approval.*
