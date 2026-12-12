import { describe, expect, it } from "vitest";
import { computeStatementBalanceForPeriod } from "./accounts.js";
import type { AuthContext } from "../types.js";

function makeContext(rows: Array<{ type: string; amount_minor: number; refund_of_item_id: string | null; refund_event_id: string | null; occurred_at: string; account_id: string; user_id: string; deleted_at: string | null }>) {
  const client = {
    from() {
      let filtered = rows;
      const builder: Record<string, unknown> = {};
      builder.select = () => builder;
      builder.eq = (key: string, value: unknown) => {
        filtered = filtered.filter((row) => row[key as keyof typeof row] === value);
        return builder;
      };
      builder.not = (key: string) => {
        filtered = filtered.filter((row) => row[key as keyof typeof row] !== null);
        return builder;
      };
      builder.gte = (key: string, value: string) => {
        filtered = filtered.filter((row) => String(row[key as keyof typeof row]) >= value);
        return builder;
      };
      builder.lte = (key: string, value: string) => {
        filtered = filtered.filter((row) => String(row[key as keyof typeof row]) <= value);
        return builder;
      };
      builder.is = (key: string) => {
        filtered = filtered.filter((row) => row[key as keyof typeof row] === null);
        return builder;
      };
      builder.then = (resolve: (value: { data: typeof filtered; error: null }) => unknown) =>
        Promise.resolve({ data: filtered, error: null }).then(resolve);
      return builder;
    },
  };
  return { userId: "owner", supabase: client } as unknown as AuthContext;
}

describe("credit card refunds", () => {
  it("subtracts only linked refunds on the same card in the refund's own cycle", async () => {
    const base = { user_id: "owner", account_id: "card", deleted_at: null, refund_event_id: null };
    const ctx = makeContext([
      { ...base, type: "expense", amount_minor: 45000, refund_of_item_id: null, occurred_at: "2026-01-10T10:00:00+05:30" },
      { ...base, type: "income", amount_minor: 4000, refund_of_item_id: "item", occurred_at: "2026-01-12T10:00:00+05:30" },
      { ...base, type: "income", amount_minor: 6000, refund_of_item_id: "item", occurred_at: "2026-02-12T10:00:00+05:30" },
      { ...base, type: "income", amount_minor: 10000, refund_of_item_id: null, occurred_at: "2026-01-13T10:00:00+05:30" },
      { ...base, account_id: "other", type: "income", amount_minor: 1000, refund_of_item_id: "item", occurred_at: "2026-01-13T10:00:00+05:30" },
    ]);
    expect(await computeStatementBalanceForPeriod(ctx, "card", "2026-01-01", "2026-01-31")).toBe(41000);
    expect(await computeStatementBalanceForPeriod(ctx, "card", "2026-02-01", "2026-02-28")).toBe(-6000);
  });
});

// ── Frozen statement / post-closure refund accounting ────────────────────────
//
// These tests verify computeStatementBalanceForPeriod — the single query that
// powers both closed-cycle statement balance and open-cycle running totals.
// The obligation-layer freezing (original_statement_balance_minor) is tested
// separately in creditCardPayment.test.ts; here we confirm the balance
// function itself is correct for every temporal refund scenario so the frozen
// amount that gets committed to the obligation row is accurate.

describe("frozen statement — itemized refund temporal scenarios", () => {
  const base = { user_id: "owner", account_id: "card", deleted_at: null, refund_event_id: null };
  // Purchase date is within the Aug-6 → Sep-5 billing period
  const PURCHASE_DATE = "2026-09-01T10:00:00+05:30";
  const PERIOD_START = "2026-08-06";
  const PERIOD_END = "2026-09-05"; // statement closes on 5 Sep

  it("refund before statement closure is deducted from that period's balance", async () => {
    const ctx = makeContext([
      { ...base, type: "expense",        amount_minor: 45000, refund_of_item_id: null,     occurred_at: "2026-08-20T10:00:00+05:30" },
      { ...base, type: "income",         amount_minor:  5000, refund_of_item_id: "item-1", occurred_at: "2026-08-28T10:00:00+05:30" },
    ]);
    // ₹450 purchase − ₹50 refund = ₹400 net
    expect(await computeStatementBalanceForPeriod(ctx, "card", PERIOD_START, PERIOD_END)).toBe(40000);
  });

  it("refund on the statement closure date (inclusive end) is deducted", async () => {
    const ctx = makeContext([
      { ...base, type: "expense",        amount_minor: 45000, refund_of_item_id: null,     occurred_at: "2026-08-20T10:00:00+05:30" },
      // occurred_at on exactly the period end date — must be counted
      { ...base, type: "income",         amount_minor:  5000, refund_of_item_id: "item-1", occurred_at: "2026-09-05T23:59:59+05:30" },
    ]);
    expect(await computeStatementBalanceForPeriod(ctx, "card", PERIOD_START, PERIOD_END)).toBe(40000);
  });

  it("refund after statement closure does NOT affect the closed period's balance", async () => {
    const ctx = makeContext([
      { ...base, type: "expense",        amount_minor: 45000, refund_of_item_id: null,     occurred_at: "2026-08-20T10:00:00+05:30" },
      // occurred_at one day after period end — must NOT be counted in the closed period
      { ...base, type: "income",         amount_minor:  5000, refund_of_item_id: "item-1", occurred_at: "2026-09-06T10:00:00+05:30" },
    ]);
    expect(await computeStatementBalanceForPeriod(ctx, "card", PERIOD_START, PERIOD_END)).toBe(45000);
  });

  it("post-closure refund appears in the next billing period's running balance", async () => {
    const nextPeriodStart = "2026-09-06";
    const nextPeriodEnd   = "2026-10-05";
    const ctx = makeContext([
      // Original purchase in Period A — does not appear in Period B
      { ...base, type: "expense",        amount_minor: 45000, refund_of_item_id: null,     occurred_at: "2026-08-20T10:00:00+05:30" },
      // New expense in Period B
      { ...base, type: "expense",        amount_minor: 20000, refund_of_item_id: null,     occurred_at: "2026-09-10T10:00:00+05:30" },
      // Refund of an item from Period A arrives in Period B
      { ...base, type: "income",         amount_minor:  5000, refund_of_item_id: "item-1", occurred_at: "2026-09-15T10:00:00+05:30" },
    ]);
    // Period A: only the Aug purchase (refund is in September)
    expect(await computeStatementBalanceForPeriod(ctx, "card", PERIOD_START, PERIOD_END)).toBe(45000);
    // Period B: Sep expense − Sep refund = ₹150
    expect(await computeStatementBalanceForPeriod(ctx, "card", nextPeriodStart, nextPeriodEnd)).toBe(15000);
  });

  it("partial refund of one item reduces the balance only by that item's refund amount", async () => {
    // ₹270 personal care item, ₹100 groceries, ₹80 snacks (total ₹450)
    const ctx = makeContext([
      { ...base, type: "expense",        amount_minor: 45000, refund_of_item_id: null,     occurred_at: PURCHASE_DATE },
      // partial refund of personal care only
      { ...base, type: "income",         amount_minor: 10000, refund_of_item_id: "item-pc", occurred_at: "2026-09-01T10:00:00+05:30" },
    ]);
    // ₹450 − ₹100 partial = ₹350
    expect(await computeStatementBalanceForPeriod(ctx, "card", PERIOD_START, PERIOD_END)).toBe(35000);
  });

  it("multiple item refunds in the same period are all deducted", async () => {
    const ctx = makeContext([
      { ...base, type: "expense",        amount_minor: 45000, refund_of_item_id: null,     occurred_at: PURCHASE_DATE },
      { ...base, type: "income",         amount_minor:  5000, refund_of_item_id: "item-1", occurred_at: "2026-09-01T10:00:00+05:30" },
      { ...base, type: "income",         amount_minor:  8000, refund_of_item_id: "item-2", occurred_at: "2026-09-02T10:00:00+05:30" },
    ]);
    // ₹450 − ₹50 − ₹80 = ₹320
    expect(await computeStatementBalanceForPeriod(ctx, "card", PERIOD_START, PERIOD_END)).toBe(32000);
  });

  it("full refund of an itemized transaction in the same period results in zero balance", async () => {
    const ctx = makeContext([
      { ...base, type: "expense",        amount_minor: 45000, refund_of_item_id: null,     occurred_at: PURCHASE_DATE },
      { ...base, type: "income",         amount_minor: 45000, refund_of_item_id: "item-1", occurred_at: "2026-09-02T10:00:00+05:30" },
    ]);
    expect(await computeStatementBalanceForPeriod(ctx, "card", PERIOD_START, PERIOD_END)).toBe(0);
  });

  it("non-linked income (income without refund_of_item_id) is NOT deducted from statement balance", async () => {
    const ctx = makeContext([
      { ...base, type: "expense",        amount_minor: 45000, refund_of_item_id: null,     occurred_at: PURCHASE_DATE },
      // regular income credit (e.g. cashback) — must NOT reduce the statement balance
      { ...base, type: "income",         amount_minor: 10000, refund_of_item_id: null,     occurred_at: "2026-09-01T10:00:00+05:30" },
    ]);
    expect(await computeStatementBalanceForPeriod(ctx, "card", PERIOD_START, PERIOD_END)).toBe(45000);
  });

  it("soft-deleted transactions are excluded regardless of type", async () => {
    const ctx = makeContext([
      { ...base, type: "expense",        amount_minor: 45000, refund_of_item_id: null,     occurred_at: PURCHASE_DATE },
      // deleted refund — must NOT reduce balance
      { ...base, type: "income",         amount_minor: 10000, refund_of_item_id: "item-1", occurred_at: "2026-09-01T10:00:00+05:30", deleted_at: "2026-09-03T00:00:00+05:30" },
    ]);
    expect(await computeStatementBalanceForPeriod(ctx, "card", PERIOD_START, PERIOD_END)).toBe(45000);
  });
});
