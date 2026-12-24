# Phase 7H.6 — Deliverable 2: Corrected S14 Query + Schema Evidence

> Read-only. No database writes.  
> Date: 2026-11-14

---

## Schema Evidence — accounts table (live remote)

Queried via Supabase MCP `execute_sql` against `wjaxxoselhlbjrtuhqlq` (production).

| Column | Type | Nullable | Default |
|---|---|---|---|
| id | uuid | NOT NULL | gen_random_uuid() |
| user_id | uuid | NOT NULL | — |
| type | USER-DEFINED (enum) | NOT NULL | — |
| name | text | NOT NULL | — |
| currency | character | NOT NULL | — |
| balance_minor | bigint | NOT NULL | 0 |
| credit_limit_minor | bigint | NULL | — |
| credit_used_minor | bigint | NULL | — |
| market_value_minor | bigint | NULL | — |
| **is_archived** | **boolean** | **NOT NULL** | **false** |
| created_at | timestamptz | NOT NULL | now() |
| updated_at | timestamptz | NOT NULL | now() |
| **deleted_at** | **timestamptz** | **NULL** | — |
| statement_close_day | smallint | NULL | — |
| payment_due_day | smallint | NULL | — |

### Account lifecycle columns — full picture

| Column | Purpose | Ever set? |
|---|---|---|
| `is_archived` boolean NOT NULL | Soft-deletion via `archiveAccount` command | YES — `archive_account()` RPC sets to `true` |
| `deleted_at` timestamptz NULL | Reserved per database-architecture.md conventions for "historical integrity after a delete" | **NO** — no approved command sets this column. All rows have `deleted_at = NULL`. |

**Conclusion:** The only active soft-deletion mechanism is `is_archived = true`. `deleted_at` exists in the schema but is never set. The original S14 query failed with `column a.archived_at does not exist` because `archived_at` was never a real column — it was incorrectly assumed.

---

## Original S14 Query (failed)

```sql
-- FAILED: column a.archived_at does not exist
SELECT a.id, a.name, a.payment_due_day
FROM accounts a
WHERE a.type = 'credit_card'
  AND a.payment_due_day IS NULL
  AND a.archived_at IS NULL;  -- ← this column does not exist
```

---

## Corrected S14 Query

```sql
-- CORRECTED: filters on is_archived (the actual lifecycle column)
SELECT
  a.id,
  a.name,
  a.type::text AS account_type,
  a.payment_due_day,
  a.statement_close_day,
  a.is_archived,
  a.deleted_at,
  COUNT(t.id) AS transaction_count
FROM accounts a
LEFT JOIN transactions t ON t.account_id = a.id
WHERE a.payment_due_day IS NULL
  AND a.is_archived = false
  AND a.deleted_at IS NULL
GROUP BY a.id, a.name, a.type, a.payment_due_day, a.statement_close_day, a.is_archived, a.deleted_at
ORDER BY account_type, transaction_count DESC;
```

---

## Corrected S14 Results (production, 2026-11-14)

All accounts missing `payment_due_day` where `is_archived = false` and `deleted_at IS NULL`:

| Account | Type | payment_due_day | Transactions |
|---|---|---|---|
| HDFC | bank | null | 97 |
| IDFC | bank | null | 72 |
| District Money | cash | null | 4 |
| Ramya | bank | null | 3 |
| **Gia** | **credit_card** | **null** | **2** |
| Sbi | bank | null | 1 |
| ICICI | bank | null | 1 |
| **Test Mastercard** | **credit_card** | **null** | **0** |
| **Test Visa Card** | **credit_card** | **null** | **0** |
| HDFC (second) | bank | null | 0 |
| **Slice** | **credit_card** | **null** | **0** |
| IDFC (second) | bank | null | 0 |

### CC accounts missing billing configuration (active, undeleted)

| Account | Transactions | Action required |
|---|---|---|
| Gia | 2 | **Configure billing** — real card with real transactions. See Deliverable 3. |
| Test Mastercard | 0 | Test account — no bill expected |
| Test Visa Card | 0 | Test account — no bill expected |
| Slice | 0 | Inactive — no transactions; no bill risk |

Non-CC accounts (bank, cash) are excluded from CC billing logic and require no action.

---

## Update vs. Prior S14 Finding

The previous session documented "5 CC accounts missing payment_due_day: Test Visa Card, Test Mastercard, Axis Google Pay Flex, Slice, Gia."

The corrected query returns 4. "Axis Google Pay Flex" is now absent because:
- The OLD Axis Google Pay Flex (`is_archived = true`) is correctly excluded.
- A NEW Axis Google Pay Flex (`is_archived = false`, `payment_due_day = 5`) now exists with billing configured.

**This is expected and correct.** The user has since configured this card's billing.

---

*Phase 7H.6 Deliverable 2 | Read-only. No writes.*
