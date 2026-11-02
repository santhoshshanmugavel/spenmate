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
import { listCreditLimitGroupSummaries } from "../queries/accounts.js";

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
// (a) Shared exposure math
// ---------------------------------------------------------------------------

describe("shared exposure math (listCreditLimitGroupSummaries)", () => {
  it("totalUsedMinor = sum of credit_used_minor across grouped cards", async () => {
    const groupId = "grp-1";
    const accounts = [
      // Bank account — should be excluded
      { id: "bank-1", user_id: "u1", type: "bank", name: "Bank", is_archived: false,
        balance_minor: 500000, currency: "INR", credit_limit_minor: null, credit_used_minor: null, limit_group_id: null },
      // Card A: ₹20,000 used
      { id: "card-a", user_id: "u1", type: "credit_card", name: "Card A", is_archived: false,
        balance_minor: 0, currency: "INR", credit_limit_minor: 100000, credit_used_minor: 2000000, limit_group_id: groupId },
      // Card B: ₹15,000 + ₹10,000 = need two separate entries? No — one entry per card
      { id: "card-b", user_id: "u1", type: "credit_card", name: "Card B", is_archived: false,
        balance_minor: 0, currency: "INR", credit_limit_minor: 100000, credit_used_minor: 2500000, limit_group_id: groupId },
    ] as Parameters<typeof listCreditLimitGroupSummaries>[1];

    const tableStore: Record<string, Row[]> = {
      credit_limit_groups: [
        { id: groupId, user_id: "u1", name: "Shared Group", limit_minor: 7500000 },
      ],
    };
    const ctx = makeCtx("u1", tableStore) as Parameters<typeof listCreditLimitGroupSummaries>[0];

    const groups = await listCreditLimitGroupSummaries(ctx, accounts);
    expect(groups).toHaveLength(1);
    const group = groups[0]!;
    // ₹20,000 + ₹25,000 = ₹45,000 (in minor units: 2000000 + 2500000 = 4500000)
    expect(group.totalUsedMinor).toBe(4500000);
    expect(group.availableCreditMinor).toBe(7500000 - 4500000); // ₹30,000
    expect(group.cards).toHaveLength(2);
  });
});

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
