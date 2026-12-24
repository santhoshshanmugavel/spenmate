# Phase 7H.4 — Remaining Risks and Blockers

> Date: 2026-11-14

---

## Blockers (must resolve before staging go-live)

### B1 — Staging database not yet inspected

**Risk:** The actual state of the staging DB is unknown. Migrations that are absent, partially applied, or applied out of order could leave the schema inconsistent.

**Resolution:** Run S1–S15 against the actual staging DB (project `wjaxxoselhlbjrtuhqlq`, or the designated staging project if separate). Confirm all 16 CC billing migrations are present before proceeding.

---

### B2 — No confirmed staging test accounts

**Risk:** The validation checklist requires CC accounts with `payment_due_day` and `statement_close_day` configured on staging. If staging has no suitable test accounts, the checklist cannot be completed.

**Resolution:** Before validation, create at minimum:
1. One single-date CC account: `payment_due_day` only (e.g., day 10).
2. One two-date CC account: `statement_close_day=20`, `payment_due_day=5`.
3. A bank account to send payments from.
4. One or more test transactions on each card within the closed billing cycle.

---

### B3 — Application code deployment not sequenced with migration

**Risk:** If the application (Vercel) is deployed before the migrations are applied, calls to new RPCs (`allocate_cc_transfer`, `external_settlement_idempotency_rpc`, etc.) will fail with "function not found" errors. Conversely, applying migrations before the app deployment leaves the new trigger active while old application code could attempt writes that now fail the immutability check.

**Resolution:** Apply migrations first, verify S1–S4, then deploy the application. The trigger only fires on UPDATE; INSERT of new obligations via old code is not blocked. The critical guard is that `due_date` updates to frozen rows will now raise an exception — confirm no old code path tries to do this.

---

## High Risks (investigate before go-live)

### R1 — RLS policy correctness not audited

**Risk:** S4 confirms RLS is enabled but does not verify that the policies correctly scope rows to the authenticated user. A missing or overly-permissive policy could expose one user's CC obligations to another.

**Investigation:** Run `SELECT * FROM pg_policies WHERE tablename IN (...)` against staging and verify each policy has a `using` clause that filters by `user_id = auth.uid()` or equivalent.

---

### R2 — Cross-period overlap in historical obligations not checked

**Risk:** S9 catches duplicate `(account_id, statement_date)` pairs. It does not catch two obligations for the same account whose `period_start/period_end` ranges overlap without sharing a `statement_date` (possible if old and new billing models coexist, as seen in the IDFC First Millennia dev data).

**Investigation:** Add a cross-period overlap check for staging:
```sql
SELECT a.id AS id_a, b.id AS id_b,
       a.account_id, a.period_start, a.period_end,
       b.period_start AS b_start, b.period_end AS b_end
FROM credit_card_payment_obligations a
JOIN credit_card_payment_obligations b
  ON a.account_id = b.account_id
  AND a.id < b.id
  AND a.period_start <= b.period_end
  AND b.period_start <= a.period_end;
-- Expected: 0 rows
```

---

### R3 — Two-date model obligations coexisting with single-date obligations per account

**Risk:** As demonstrated in local dev data, the same account can have obligations created by different billing models (one with `statement_date = close_date`, another with `statement_date = due_date`). If a staging account was created before the two-date model was established, it may have historical single-date obligations followed by two-date ones.

**Investigation:** For every account that has `statement_close_day IS NOT NULL` on staging, verify all its obligation rows use `statement_date = close_date` (not due_date). This is the convention for two-date accounts:
```sql
-- For two-date accounts: statement_date should be a close-day date, not a due-day date
SELECT o.account_id, a.name, o.statement_date,
       a.statement_close_day, a.payment_due_day
FROM credit_card_payment_obligations o
JOIN accounts a ON a.id = o.account_id
WHERE a.statement_close_day IS NOT NULL
ORDER BY o.account_id, o.statement_date;
```
Review manually: does `statement_date`'s day-of-month match `statement_close_day`?

---

### R4 — subtractOneDay convention not enforced at the DB level

**Risk:** The `period_end = subtractOneDay(cycleEnd)` convention is enforced only in application code. A direct DB insert or update (via dashboard or service_role bypass) could create an obligation with `period_end = cycleEnd` (like the Anomaly A record). There is no CHECK constraint preventing this.

**Mitigation options (future):**
- Add a CHECK constraint: `CHECK (period_end < statement_date)` — enforces the boundary at the DB layer.
- Or: add a trigger that derives `period_end` from `statement_date` automatically.

**Current risk:** Low for normal operation. High if manual data edits are ever needed. Document this as a known gap for future hardening.

---

### R5 — Trigger tested only via unit tests (no live integration test)

**Risk:** The immutability trigger and all 4 allocation RPCs were validated via TypeScript unit tests (mocked Supabase) and local `db push` apply. No integration test has been run against the actual staging RPC endpoints under realistic concurrent load.

**Investigation:** As part of staging validation, explicitly test trigger enforcement (Section 9 of the validation checklist) by attempting to update frozen fields via the Supabase dashboard editor. Confirm the exception is raised.

---

## Low Risks (monitor post-go-live)

| Risk | Description |
|---|---|
| R6 — IST timezone hardcoding | `periodStart + "T00:00:00+05:30"` in the transaction query is hardcoded to IST. If a user is in a different timezone, their Jan 1 midnight transaction may land in the wrong cycle. Currently all users appear to be India-based. Flag if the user base expands to other timezones. |
| R7 — daysUntilNextDue semantic in two-date model | `twoDateSnapshotToBillSnapshot` maps `daysUntilNextDue` to `daysUntilOpenCycleClose` (days to the CLOSE date, not the DUE date). No production consumer reads this field today, but future consumers could be confused by the naming. Document this in the two-date adapter. |
| R8 — force_mark_cc_obligation_paid stub left in schema | The deprecated function exists as a no-op stub. If any external integration (webhook, cron) still calls it, it will silently succeed. Verify no external callers exist before deleting the stub in a future migration. |

---

*Phase 7H.4 | 3 blockers, 5 high risks, 3 low risks. All must be resolved before staging go-live.*
