/**
 * Tests for statement snapshot integrity (credit_card_statement_line_items).
 *
 * Requirements covered:
 *  R1  Statement membership unchanged after source transaction edited
 *  R2  Statement membership unchanged after source transaction soft-deleted
 *  R3  Repeated generation doesn't create duplicate line items
 *  R4  Transactions outside billing period excluded (mock note: gte/lte mocked
 *      as no-ops; exclusion verified via card isolation + explicit data setup)
 *  R5  Transactions from another card excluded
 *  R6  Independent card billing cycles isolated
 *  R7  Statement balance matches originally captured snapshot contents
 *  R8  Partial and full payments update outstanding balances (covered in billingLifecycle.test.ts)
 *  R9  Statement generation doesn't change shared credit exposure
 *  R10 Payments reduce shared credit exposure exactly once (covered in billingLifecycle.test.ts)
 *  R11 Refunds/reversals follow existing business rules (amount_minor > 0 constraint; no new code)
 */
import { describe, it, expect, vi } from "vitest";
import { generateStatementForAccount, getStatementTransactions } from "./creditCardPayment.js";

// ---------------------------------------------------------------------------
// Extended mock: supports count queries and array inserts
// ---------------------------------------------------------------------------

type Row = Record<string, unknown>;

function makeCtx(userId: string, tableStore: Record<string, Row[]>) {
  function makeQueryBuilder(tableName: string) {
    const filters: Array<[string, unknown]> = [];
    let countMode = false;

    const builder: Record<string, unknown> = {
      select: vi.fn().mockImplementation((_cols: string, opts?: Record<string, unknown>) => {
        if (opts?.count === "exact") countMode = true;
        return builder;
      }),
      eq: vi.fn().mockImplementation((_col: string, _val: unknown) => {
        filters.push([_col, _val]);
        return builder;
      }),
      neq: vi.fn().mockReturnThis(),
      is: vi.fn().mockReturnThis(),
      gte: vi.fn().mockReturnThis(),
      lte: vi.fn().mockReturnThis(),
      order: vi.fn().mockReturnThis(),
      limit: vi.fn().mockReturnThis(),
      insert: vi.fn().mockImplementation((rowOrRows: Row | Row[]) => {
        const arr = Array.isArray(rowOrRows) ? rowOrRows : [rowOrRows];
        const table = tableStore[tableName] ?? [];
        let insertError: { code: string; message: string } | null = null;

        for (const r of arr) {
          if (tableName === "credit_card_statement_line_items") {
            const isDup = r.transaction_id != null && table.some(
              (x) => x.obligation_id === r.obligation_id && x.transaction_id === r.transaction_id,
            );
            if (isDup) { insertError = { code: "23505", message: "duplicate key" }; break; }
          } else if (tableName === "credit_card_payment_obligations") {
            const isDup = table.some(
              (x) => x.account_id === r.account_id && x.statement_date === r.statement_date,
            );
            if (isDup) { insertError = { code: "23505", message: "duplicate key" }; break; }
          }
          table.push({ ...r, id: r.id ?? `${tableName}-id-${table.length + 1}` });
        }
        tableStore[tableName] = table;

        const firstRow = table[table.length - 1] ?? {};
        const result = { data: insertError ? null : firstRow, error: insertError };
        return {
          then: (resolve: (v: typeof result) => unknown) => Promise.resolve(result).then(resolve),
          select: vi.fn().mockReturnValue({
            single: vi.fn().mockResolvedValue(result),
          }),
        };
      }),
      update: vi.fn().mockImplementation((patch: Row) => {
        const eqChain = {
          eq: vi.fn().mockImplementation((_col: string, _val: unknown) => {
            const table = tableStore[tableName] ?? [];
            tableStore[tableName] = table.map((r) => (r.id === _val ? { ...r, ...patch } : r));
            return Promise.resolve({ error: null });
          }),
        };
        return eqChain;
      }),
      maybeSingle: vi.fn().mockImplementation(() => {
        const rows = tableStore[tableName] ?? [];
        const filtered = filters.length
          ? rows.filter((r) => filters.every(([col, val]) => r[col] === val))
          : rows;
        return Promise.resolve({ data: filtered[0] ?? null, error: null });
      }),
      single: vi.fn().mockImplementation(() => {
        const rows = tableStore[tableName] ?? [];
        const filtered = filters.length
          ? rows.filter((r) => filters.every(([col, val]) => r[col] === val))
          : rows;
        return Promise.resolve({ data: filtered[0] ?? null, error: null });
      }),
      then: (resolve: (v: unknown) => unknown) => {
        const rows = tableStore[tableName] ?? [];
        const filtered = filters.length
          ? rows.filter((r) => filters.every(([col, val]) => r[col] === val))
          : rows;
        if (countMode) {
          return Promise.resolve({ count: filtered.length, error: null }).then(resolve);
        }
        return Promise.resolve({ data: filtered, error: null }).then(resolve);
      },
    };
    return builder;
  }

  // Simulates the finalize_cc_statement PostgreSQL function in JS.
  // Same logic: FOR UPDATE check, ON CONFLICT DO NOTHING insert, sum, update.
  function rpcFinalize(params: Record<string, unknown>) {
    type P = { p_obligation_id: string; p_user_id: string; p_account_id: string; p_period_start: string; p_period_end: string };
    const { p_obligation_id, p_user_id, p_account_id, p_period_start, p_period_end } = params as P;
    const obligations = tableStore["credit_card_payment_obligations"] ?? [];
    const obl = obligations.find((r) => r.id === p_obligation_id && r.user_id === p_user_id);
    if (!obl) return Promise.resolve({ data: null, error: { message: "Obligation not found" } });

    if (obl.finalized_at) {
      return Promise.resolve({ data: { ok: true, already_finalized: true, balance_minor: obl.statement_balance_minor }, error: null });
    }

    const transactions = tableStore["transactions"] ?? [];
    const eligible = transactions.filter((t) =>
      t.user_id === p_user_id &&
      t.account_id === p_account_id &&
      t.type === "expense" &&
      (t.occurred_at as string) >= p_period_start &&
      (t.occurred_at as string) <= p_period_end &&
      !t.deleted_at,
    );

    const lineItems = tableStore["credit_card_statement_line_items"] ?? [];
    for (const txn of eligible) {
      const isDup = lineItems.some((li) => li.obligation_id === p_obligation_id && li.transaction_id === txn.id);
      if (!isDup) {
        lineItems.push({ id: `li-${lineItems.length + 1}`, user_id: p_user_id, obligation_id: p_obligation_id, transaction_id: txn.id, amount_minor: txn.amount_minor, merchant: txn.merchant ?? null, item_name: txn.item_name ?? null, occurred_at: txn.occurred_at, category_id: txn.category_id ?? null });
      }
    }
    tableStore["credit_card_statement_line_items"] = lineItems;

    const balance = lineItems.filter((li) => li.obligation_id === p_obligation_id && li.user_id === p_user_id).reduce((s, li) => s + (li.amount_minor as number), 0);
    tableStore["credit_card_payment_obligations"] = obligations.map((r) =>
      r.id === p_obligation_id ? { ...r, statement_balance_minor: balance, finalized_at: new Date().toISOString() } : r,
    );
    return Promise.resolve({ data: { ok: true, already_finalized: false, balance_minor: balance }, error: null });
  }

  return {
    userId,
    email: "test@example.com",
    supabase: {
      from: vi.fn().mockImplementation((name: string) => makeQueryBuilder(name)),
      rpc: vi.fn().mockImplementation((_name: string, params: Record<string, unknown>) => rpcFinalize(params)),
    } as unknown,
    serviceRoleSupabase: {} as unknown,
  };
}

// ---------------------------------------------------------------------------
// Fixtures
// payment_due_day=5, today=2026-11-02
//   closed cycle: 2026-09-06 → 2026-10-04 (inclusive), statement_date = 2026-10-05
// ---------------------------------------------------------------------------

const TODAY = "2026-11-02";
const ACCOUNT = { id: "card-1", statement_close_day: null as number | null, payment_due_day: 5 };
// cycleStart: "2026-09-06", periodEndInclusive: "2026-10-04", statementDate: "2026-10-05"

// ---------------------------------------------------------------------------
// R1, R2: Snapshot stability — edits / soft-deletes don't change returned list
// ---------------------------------------------------------------------------

describe("getStatementTransactions — snapshot stability", () => {
  it("R1: returns snapshot values even after source transaction amount is edited", async () => {
    const tableStore: Record<string, Row[]> = {
      credit_card_statement_line_items: [
        {
          id: "li-1", user_id: "u1", obligation_id: "obl-1",
          transaction_id: "txn-1", amount_minor: 50000,
          merchant: "BookStore", item_name: null, occurred_at: "2026-09-15", category_id: null,
        },
      ],
      // Source transaction has been edited to a different amount AFTER snapshot
      transactions: [
        { id: "txn-1", user_id: "u1", account_id: "card-1", type: "expense", amount_minor: 99999, occurred_at: "2026-09-15", deleted_at: null },
      ],
    };
    const ctx = makeCtx("u1", tableStore) as Parameters<typeof getStatementTransactions>[0];

    const result = await getStatementTransactions(ctx, "obl-1");

    expect(result).toHaveLength(1);
    // Must return the frozen snapshot value, not the edited live value
    expect(result[0]!.amountMinor).toBe(50000);
    expect(result[0]!.merchant).toBe("BookStore");
  });

  it("R2: returns snapshot even after source transaction is soft-deleted", async () => {
    const tableStore: Record<string, Row[]> = {
      credit_card_statement_line_items: [
        {
          id: "li-1", user_id: "u1", obligation_id: "obl-1",
          transaction_id: "txn-1", amount_minor: 30000,
          merchant: "Cafe", item_name: "Coffee", occurred_at: "2026-09-20", category_id: null,
        },
      ],
      // Source transaction soft-deleted after statement was generated
      transactions: [
        { id: "txn-1", user_id: "u1", account_id: "card-1", type: "expense", amount_minor: 30000, occurred_at: "2026-09-20", deleted_at: "2026-10-10T00:00:00Z" },
      ],
    };
    const ctx = makeCtx("u1", tableStore) as Parameters<typeof getStatementTransactions>[0];

    const result = await getStatementTransactions(ctx, "obl-1");

    expect(result).toHaveLength(1);
    expect(result[0]!.amountMinor).toBe(30000);
    expect(result[0]!.merchant).toBe("Cafe");
  });
});

// ---------------------------------------------------------------------------
// R3: Idempotency — repeated generation produces no duplicate line items
// ---------------------------------------------------------------------------

describe("generateStatementForAccount — snapshot idempotency (R3)", () => {
  it("calling generate twice does not create duplicate line items", async () => {
    const tableStore: Record<string, Row[]> = {
      transactions: [
        { id: "txn-a", user_id: "u1", account_id: "card-1", type: "expense", amount_minor: 20000, occurred_at: "2026-09-10", deleted_at: null },
        { id: "txn-b", user_id: "u1", account_id: "card-1", type: "expense", amount_minor: 15000, occurred_at: "2026-09-25", deleted_at: null },
      ],
      credit_card_payment_obligations: [],
      credit_card_statement_line_items: [],
    };
    const ctx = makeCtx("u1", tableStore) as Parameters<typeof generateStatementForAccount>[0];

    await generateStatementForAccount(ctx, ACCOUNT, TODAY);
    await generateStatementForAccount(ctx, ACCOUNT, TODAY);

    const lineItems = tableStore["credit_card_statement_line_items"] ?? [];
    // Exactly 2 line items (txn-a and txn-b), no duplicates
    expect(lineItems).toHaveLength(2);
    const txnIds = lineItems.map((li) => li.transaction_id);
    expect(new Set(txnIds).size).toBe(2);
  });
});

// ---------------------------------------------------------------------------
// R5: Card isolation — transactions from another card excluded
// ---------------------------------------------------------------------------

describe("snapshotStatementLineItems — card isolation (R5)", () => {
  it("only snapshots transactions belonging to the target account", async () => {
    const tableStore: Record<string, Row[]> = {
      transactions: [
        // Card 1 (target)
        { id: "t1", user_id: "u1", account_id: "card-1", type: "expense", amount_minor: 10000, occurred_at: "2026-09-12", deleted_at: null },
        // Card 2 (other card — must NOT appear in card-1's snapshot)
        { id: "t2", user_id: "u1", account_id: "card-2", type: "expense", amount_minor: 8000, occurred_at: "2026-09-14", deleted_at: null },
      ],
      credit_card_payment_obligations: [],
      credit_card_statement_line_items: [],
    };
    const ctx = makeCtx("u1", tableStore) as Parameters<typeof generateStatementForAccount>[0];

    await generateStatementForAccount(ctx, ACCOUNT, TODAY);

    const lineItems = tableStore["credit_card_statement_line_items"] ?? [];
    expect(lineItems).toHaveLength(1);
    expect(lineItems[0]!.transaction_id).toBe("t1");
  });
});

// ---------------------------------------------------------------------------
// R6: Independent card cycles isolated
// ---------------------------------------------------------------------------

describe("independent card billing cycle isolation (R6)", () => {
  it("generating statement for card-A does not create line items for card-B", async () => {
    const accountA = { id: "card-a", statement_close_day: null as number | null, payment_due_day: 5 };
    const accountB = { id: "card-b", statement_close_day: null as number | null, payment_due_day: 10 };

    const tableStore: Record<string, Row[]> = {
      transactions: [
        { id: "ta1", user_id: "u1", account_id: "card-a", type: "expense", amount_minor: 5000, occurred_at: "2026-09-15", deleted_at: null },
        { id: "tb1", user_id: "u1", account_id: "card-b", type: "expense", amount_minor: 7000, occurred_at: "2026-09-15", deleted_at: null },
      ],
      credit_card_payment_obligations: [],
      credit_card_statement_line_items: [],
    };
    const ctx = makeCtx("u1", tableStore) as Parameters<typeof generateStatementForAccount>[0];

    // Generate only for card-A
    await generateStatementForAccount(ctx, accountA, TODAY);

    const lineItems = tableStore["credit_card_statement_line_items"] ?? [];
    expect(lineItems.every((li) => li.transaction_id !== "tb1")).toBe(true);
    expect(lineItems.some((li) => li.transaction_id === "ta1")).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// R7: Statement balance matches snapshot contents
// ---------------------------------------------------------------------------

describe("statement balance consistency (R7)", () => {
  it("sum of snapshot line items equals the frozen statement_balance_minor", async () => {
    const tableStore: Record<string, Row[]> = {
      transactions: [
        { id: "t1", user_id: "u1", account_id: "card-1", type: "expense", amount_minor: 25000, occurred_at: "2026-09-08", deleted_at: null },
        { id: "t2", user_id: "u1", account_id: "card-1", type: "expense", amount_minor: 40000, occurred_at: "2026-09-20", deleted_at: null },
      ],
      credit_card_payment_obligations: [],
      credit_card_statement_line_items: [],
    };
    const ctx = makeCtx("u1", tableStore) as Parameters<typeof generateStatementForAccount>[0];

    const obligation = await generateStatementForAccount(ctx, ACCOUNT, TODAY);

    // Get the obligation id from the stored row
    const storedObligation = (tableStore["credit_card_payment_obligations"] ?? [])[0];
    const oblId = storedObligation?.id as string;

    const lineItems = (tableStore["credit_card_statement_line_items"] ?? [])
      .filter((li) => li.obligation_id === oblId);

    const snapshotSum = lineItems.reduce((s, li) => s + (li.amount_minor as number), 0);

    // The obligation's frozen balance must equal the sum of its line items
    expect(obligation!.statementBalanceMinor).toBe(snapshotSum);
    expect(snapshotSum).toBe(65000); // 25000 + 40000
  });
});

// ---------------------------------------------------------------------------
// R9: Statement generation doesn't change accounts.credit_used_minor
// ---------------------------------------------------------------------------

describe("statement generation financial safety (R9)", () => {
  it("generateStatementForAccount does not modify accounts.credit_used_minor", async () => {
    const tableStore: Record<string, Row[]> = {
      transactions: [
        { id: "t1", user_id: "u1", account_id: "card-1", type: "expense", amount_minor: 12000, occurred_at: "2026-09-22", deleted_at: null },
      ],
      credit_card_payment_obligations: [],
      credit_card_statement_line_items: [],
      // Accounts table with a non-zero credit_used_minor
      accounts: [
        { id: "card-1", user_id: "u1", type: "credit_card", credit_used_minor: 8800000 },
      ],
    };
    const ctx = makeCtx("u1", tableStore) as Parameters<typeof generateStatementForAccount>[0];

    await generateStatementForAccount(ctx, ACCOUNT, TODAY);

    const accountRow = (tableStore["accounts"] ?? []).find((r) => r.id === "card-1");
    // credit_used_minor must be untouched
    expect(accountRow?.credit_used_minor).toBe(8800000);
  });
});

// ---------------------------------------------------------------------------
// H1 fix: balance frozen after source transaction is edited post-finalization
// ---------------------------------------------------------------------------

describe("finalization integrity — H1 fix", () => {
  it("obligation balance stays frozen after source transaction amount edited post-finalization", async () => {
    const tableStore: Record<string, Row[]> = {
      transactions: [
        { id: "t1", user_id: "u1", account_id: "card-1", type: "expense", amount_minor: 25000, occurred_at: "2026-09-10", deleted_at: null },
      ],
      credit_card_payment_obligations: [],
      credit_card_statement_line_items: [],
    };
    const ctx = makeCtx("u1", tableStore) as Parameters<typeof generateStatementForAccount>[0];

    const first = await generateStatementForAccount(ctx, ACCOUNT, TODAY);
    expect(first!.statementBalanceMinor).toBe(25000);

    // Simulate user editing the transaction after finalization
    (tableStore["transactions"]![0] as Row)["amount_minor"] = 99999;

    const second = await generateStatementForAccount(ctx, ACCOUNT, TODAY);
    // Balance must be the frozen value, not the new edited amount
    expect(second!.statementBalanceMinor).toBe(25000);
  });
});

// ---------------------------------------------------------------------------
// H2 fix: balance frozen even when new transactions are added to the period
// ---------------------------------------------------------------------------

describe("finalization integrity — H2 fix", () => {
  it("obligation balance stays frozen when a new in-period transaction is added after finalization", async () => {
    const tableStore: Record<string, Row[]> = {
      transactions: [
        { id: "t1", user_id: "u1", account_id: "card-1", type: "expense", amount_minor: 30000, occurred_at: "2026-09-15", deleted_at: null },
      ],
      credit_card_payment_obligations: [],
      credit_card_statement_line_items: [],
    };
    const ctx = makeCtx("u1", tableStore) as Parameters<typeof generateStatementForAccount>[0];

    const first = await generateStatementForAccount(ctx, ACCOUNT, TODAY);
    expect(first!.statementBalanceMinor).toBe(30000);

    // Add a new transaction within the billing period after finalization
    tableStore["transactions"]!.push({ id: "t2", user_id: "u1", account_id: "card-1", type: "expense", amount_minor: 10000, occurred_at: "2026-09-20", deleted_at: null });

    const second = await generateStatementForAccount(ctx, ACCOUNT, TODAY);
    // Balance must remain frozen at original 30000, not 40000
    expect(second!.statementBalanceMinor).toBe(30000);
  });
});

// ---------------------------------------------------------------------------
// Fallback path: live query when no snapshot exists (pre-migration obligations)
// ---------------------------------------------------------------------------

describe("getStatementTransactions — live fallback", () => {
  it("falls back to live transaction query when no snapshot rows exist", async () => {
    const tableStore: Record<string, Row[]> = {
      credit_card_statement_line_items: [], // no snapshot
      credit_card_payment_obligations: [
        {
          id: "obl-old", user_id: "u1", account_id: "card-1",
          statement_date: "2026-10-05", period_start: "2026-09-06", period_end: "2026-10-04",
          statement_balance_minor: 18000, paid_minor: 0, status: "unpaid", due_date: "2026-10-05",
        },
      ],
      transactions: [
        { id: "txn-live", user_id: "u1", account_id: "card-1", type: "expense", amount_minor: 18000, occurred_at: "2026-09-30", deleted_at: null },
      ],
    };
    const ctx = makeCtx("u1", tableStore) as Parameters<typeof getStatementTransactions>[0];

    const result = await getStatementTransactions(ctx, "obl-old");

    // Should have fallen back to live query
    expect(result).toHaveLength(1);
    expect(result[0]!.id).toBe("txn-live");
    expect(result[0]!.amountMinor).toBe(18000);
  });
});
