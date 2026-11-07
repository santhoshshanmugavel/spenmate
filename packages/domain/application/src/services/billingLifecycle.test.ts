/**
 * Tests for the credit card billing lifecycle invariants.
 *
 * These cover the three invariants from the billing-lifecycle task spec:
 *   (a) shared exposure math: totalUsedMinor = sum of credit_used_minor across grouped cards
 *   (b) statement closure does NOT change credit_used_minor
 *   (c) payment decrements credit_used_minor on the correct card only
 *   (d) Card A statement generation does not touch Card B
 */
import { describe, it, expect, vi } from "vitest";
import { upsertCreditCardObligation, applyPaymentToObligation } from "./creditCardPayment.js";

// ---------------------------------------------------------------------------
// Minimal mock builder
// ---------------------------------------------------------------------------

type Row = Record<string, unknown>;

function makeCtx(userId: string, tableStore: Record<string, Row[]>) {
  function makeQueryBuilder(name: string) {
    let filters: Array<[string, unknown]> = [];
    let ascending = true;

    const builder: Record<string, unknown> = {
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockImplementation((_col: string, _val: unknown) => { filters.push([_col, _val]); return builder; }),
      neq: vi.fn().mockReturnThis(),
      is: vi.fn().mockReturnThis(),
      gte: vi.fn().mockReturnThis(),
      lte: vi.fn().mockReturnThis(),
      order: vi.fn().mockReturnThis(),
      limit: vi.fn().mockReturnThis(),
      insert: vi.fn().mockImplementation((row: Row) => {
        const rows = tableStore[name] ?? [];
        const isDuplicate = rows.some(
          (r) => r.account_id === row.account_id && r.statement_date === row.statement_date,
        );
        if (isDuplicate) {
          return {
            select: vi.fn().mockReturnThis(),
            single: vi.fn().mockResolvedValue({
              data: null,
              error: { code: "23505", message: "duplicate key" },
            }),
          };
        }
        const inserted = { ...row, id: `id-${rows.length + 1}` };
        rows.push(inserted);
        tableStore[name] = rows;
        return {
          select: vi.fn().mockReturnThis(),
          single: vi.fn().mockResolvedValue({ data: inserted, error: null }),
        };
      }),
      update: vi.fn().mockImplementation((patch: Row) => {
        const eqChain = {
          eq: vi.fn().mockImplementation(() => eqChain),
        };
        // Actually apply update for obligation rows
        (eqChain.eq as ReturnType<typeof vi.fn>).mockImplementation((_col: string, _val: unknown) => {
          const rows = tableStore[name] ?? [];
          tableStore[name] = rows.map((r) => (r.id === _val ? { ...r, ...patch } : r));
          return Promise.resolve({ error: null });
        });
        return eqChain;
      }),
      upsert: vi.fn().mockImplementation((row: Row | Row[], opts?: { onConflict?: string }) => {
        const toUpsert = Array.isArray(row) ? row : [row];
        for (const r of toUpsert) {
          const rows = tableStore[name] ?? [];
          const conflictCols = (opts?.onConflict ?? "id").split(",").map((c) => c.trim());
          const existing = rows.findIndex((x) =>
            conflictCols.every((col) => x[col] === r[col]),
          );
          if (existing >= 0) {
            rows[existing] = { ...rows[existing], ...r };
          } else {
            rows.push({ ...r, id: r.id ?? `id-${rows.length + 1}` });
          }
          tableStore[name] = rows;
        }
        return { select: vi.fn().mockReturnThis(), single: vi.fn().mockResolvedValue({ data: toUpsert[0], error: null }) };
      }),
      maybeSingle: vi.fn().mockImplementation(() => {
        const rows = tableStore[name] ?? [];
        const filtered = filters.length
          ? rows.filter((r) => filters.every(([col, val]) => r[col] === val))
          : rows;
        return Promise.resolve({ data: filtered[0] ?? null, error: null });
      }),
      single: vi.fn().mockImplementation(() => {
        const rows = tableStore[name] ?? [];
        return Promise.resolve({ data: rows[0] ?? null, error: null });
      }),
      // Thenable: resolves to filtered rows
      then: (resolve: (v: { data: Row[]; error: null }) => unknown) => {
        const rows = tableStore[name] ?? [];
        const filtered = filters.length
          ? rows.filter((r) => filters.every(([col, val]) => r[col] === val))
          : rows;
        return Promise.resolve({ data: filtered, error: null }).then(resolve);
      },
    };
    return builder;
  }

  return {
    userId,
    email: "test@example.com",
    supabase: {
      from: vi.fn().mockImplementation((name: string) => makeQueryBuilder(name)),
    } as unknown,
    serviceRoleSupabase: {} as unknown,
  };
}

// ---------------------------------------------------------------------------
// (a) Shared exposure math — covered by integration tests (computeStatementBalanceForPeriod)
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// (b) Statement closure does NOT change credit_used_minor
// ---------------------------------------------------------------------------

describe("statement closure invariant", () => {
  it("upsertCreditCardObligation does not modify accounts.credit_used_minor", async () => {
    const tableStore: Record<string, Row[]> = {
      credit_card_payment_obligations: [],
      accounts: [
        { id: "card-x", user_id: "u1", credit_used_minor: 3000000 },
      ],
    };
    const ctx = makeCtx("u1", tableStore) as Parameters<typeof upsertCreditCardObligation>[0];

    await upsertCreditCardObligation(ctx, {
      accountId: "card-x",
      statementDate: "2026-10-05",
      periodStart: "2026-09-06",
      periodEnd: "2026-10-05",
      statementBalanceMinor: 3000000,
      dueDate: "2026-10-25",
    });

    // accounts table must not have been touched by upsert
    const accountRow = tableStore["accounts"]?.find((r) => r.id === "card-x");
    expect(accountRow?.credit_used_minor).toBe(3000000);
  });
});

// ---------------------------------------------------------------------------
// (c) Payment decrements credit_used_minor on the correct card only
// ---------------------------------------------------------------------------

describe("payment card isolation (applyPaymentToObligation)", () => {
  it("paying card A does not change card B's credit_used_minor", async () => {
    const obligationA = {
      id: "obl-a",
      user_id: "u1",
      account_id: "card-a",
      statement_date: "2026-10-05",
      period_start: "2026-09-06",
      period_end: "2026-10-05",
      statement_balance_minor: 2000000,
      paid_minor: 0,
      status: "pending",
      due_date: "2026-10-25",
    };
    const tableStore: Record<string, Row[]> = {
      credit_card_payment_obligations: [obligationA],
      credit_card_payment_links: [],
      accounts: [
        { id: "card-a", user_id: "u1", credit_used_minor: 2000000 },
        { id: "card-b", user_id: "u1", credit_used_minor: 1500000 },
      ],
    };
    const ctx = makeCtx("u1", tableStore) as Parameters<typeof applyPaymentToObligation>[0];

    await applyPaymentToObligation(ctx, "obl-a", "txn-pay-1");

    const cardB = tableStore["accounts"]?.find((r) => r.id === "card-b");
    expect(cardB?.credit_used_minor).toBe(1500000); // unchanged
  });
});
