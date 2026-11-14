/**
 * Phase 7B+7C: Atomic payment accounting and reversal tests.
 *
 * Tests 1–13 as specified. All tests run against in-process mocks — no live
 * DB required. The mock simulates the apply_payment_to_obligation and
 * reverse_payment_allocation RPCs with the same logic as the SQL, so these
 * tests verify service-layer behavior and correct RPC invocation.
 */
import { describe, it, expect, vi } from "vitest";
import {
  applyPaymentToObligation,
  reversePaymentAllocation,
  reconcilePaymentAllocations,
  type CreditCardObligation,
} from "./creditCardPayment.js";

// ---------------------------------------------------------------------------
// In-process simulation of the atomic RPCs
// ---------------------------------------------------------------------------

type Row = Record<string, unknown>;

type LinkRow = {
  id: string; user_id: string; obligation_id: string;
  transaction_id: string; amount_applied_minor: number; reversed_at: string | null;
  pool_id?: string | null; created_at: string; updated_at: string;
};

type PoolRow = {
  id: string; user_id: string; transaction_id: string;
  amount_minor: number; remaining_minor: number; status: string;
};

type OblRow = {
  id: string; user_id: string; account_id: string; statement_date: string;
  period_start: string; period_end: string; statement_balance_minor: number;
  paid_minor: number; status: string; due_date: string | null;
};

type TxnRow = {
  id: string; user_id: string; account_id: string; type: string;
  amount_minor: number; deleted_at: string | null;
};

/**
 * Simulates apply_payment_to_obligation RPC logic in-process.
 * Returns the same JSON shape the SQL function returns.
 */
function simulateApplyPaymentRpc(
  store: Record<string, Row[]>,
  userId: string,
  obligationId: string,
  transactionId: string,
): Record<string, unknown> {
  const obl = (store["credit_card_payment_obligations"] ?? []).find(
    (r) => r.id === obligationId && r.user_id === userId,
  ) as OblRow | undefined;

  if (!obl) return { outcome: "unmatched", reason: "Obligation not found." };
  if (obl.status === "paid") return { outcome: "already_paid", obligation_id: obligationId, remaining_minor: 0 };

  const txn = (store["transactions"] ?? []).find(
    (r) => r.id === transactionId && r.user_id === userId &&
           r.account_id === obl.account_id && r.type === "transfer" && !r.deleted_at,
  ) as TxnRow | undefined;

  if (!txn) return { outcome: "unmatched", reason: "Transaction not found or does not match obligation account." };

  const links = (store["credit_card_payment_links"] ?? []) as LinkRow[];
  const existingLink = links.find(
    (l) => l.obligation_id === obligationId && l.transaction_id === transactionId && !l.reversed_at,
  );
  if (existingLink) return { outcome: "already_paid", obligation_id: obligationId, reason: "Transaction already applied." };

  const remaining = Math.max(0, obl.statement_balance_minor - obl.paid_minor);
  const amount = Math.min(txn.amount_minor, remaining);
  if (amount <= 0) return { outcome: "already_paid", obligation_id: obligationId, remaining_minor: 0 };

  const linkId = `link-${Date.now()}-${Math.random()}`;
  links.push({
    id: linkId, user_id: userId, obligation_id: obligationId, transaction_id: transactionId,
    amount_applied_minor: amount, reversed_at: null, created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
  });
  store["credit_card_payment_links"] = links;

  const newPaid = obl.paid_minor + amount;
  const newRemaining = Math.max(0, obl.statement_balance_minor - newPaid);
  const newStatus = newRemaining === 0 ? "paid" : "partial";

  // Mutate in place so external references to the row object stay valid.
  obl.paid_minor = newPaid;
  obl.status = newStatus;

  return { outcome: "matched", obligation_id: obligationId, link_id: linkId, amount_applied_minor: amount, new_status: newStatus, remaining_minor: newRemaining };
}

/**
 * Simulates reverse_payment_allocation_v2 RPC logic in-process.
 * Returns v2 summary format: { outcome, total_reversed, obligations_affected }.
 */
function simulateReverseRpc(
  store: Record<string, Row[]>,
  userId: string,
  transactionId: string,
): Record<string, unknown> {
  const links = (store["credit_card_payment_links"] ?? []) as LinkRow[];
  const toReverse = links.filter((l) => l.transaction_id === transactionId && l.user_id === userId && !l.reversed_at);

  if (toReverse.length === 0) {
    return { outcome: "already_reversed", total_reversed: 0, obligations_affected: 0 };
  }

  let totalReversed = 0;
  const obligationIds = new Set<string>();

  for (const link of toReverse) {
    link.reversed_at = new Date().toISOString();
    totalReversed += link.amount_applied_minor;
    obligationIds.add(link.obligation_id);

    // Restore advance-pool balance if this link was pool-funded
    if (link.pool_id) {
      const pools = (store["cc_advance_pool"] ?? []) as PoolRow[];
      const pool = pools.find((p) => p.id === link.pool_id);
      if (pool) {
        pool.remaining_minor += link.amount_applied_minor;
        pool.status = "available";
      }
    }
  }

  // Recompute paid_minor for each affected obligation from remaining active links
  // (matches the SQL: source-of-truth is the sum of active links, not an in-place decrement)
  const obls = store["credit_card_payment_obligations"] as OblRow[];
  for (const oblId of obligationIds) {
    const obl = obls.find((r) => r.id === oblId);
    if (!obl) continue;
    const activePaid = links
      .filter((l) => l.obligation_id === oblId && l.user_id === userId && !l.reversed_at)
      .reduce((sum, l) => sum + l.amount_applied_minor, 0);
    const newRemaining = Math.max(0, obl.statement_balance_minor - activePaid);
    obl.paid_minor = activePaid;
    obl.status = activePaid <= 0 ? "unpaid" : newRemaining <= 0 ? "paid" : "partial";
  }

  return { outcome: "reversed", total_reversed: totalReversed, obligations_affected: obligationIds.size };
}

function makeCtx(userId: string, store: Record<string, Row[]>) {
  return {
    userId,
    email: "test@example.com",
    supabase: {
      from: vi.fn().mockImplementation((name: string) => {
        let filters: Array<[string, unknown]> = [];
        const builder: Record<string, unknown> = {
          select: vi.fn().mockReturnThis(),
          eq: vi.fn().mockImplementation((_c: string, _v: unknown) => { filters.push([_c, _v]); return builder; }),
          is: vi.fn().mockReturnThis(),
          gte: vi.fn().mockReturnThis(),
          lte: vi.fn().mockReturnThis(),
          order: vi.fn().mockReturnThis(),
          limit: vi.fn().mockReturnThis(),
          maybeSingle: vi.fn().mockImplementation(() => {
            const rows = store[name] ?? [];
            const f = filters.slice();
            const match = rows.find((r) => f.every(([col, val]) => r[col] === val));
            return Promise.resolve({ data: match ?? null, error: null });
          }),
          single: vi.fn().mockImplementation(() => {
            const rows = store[name] ?? [];
            return Promise.resolve({ data: rows[0] ?? null, error: null });
          }),
          then: (resolve: (v: { data: Row[]; error: null }) => unknown) => {
            const rows = store[name] ?? [];
            const f = filters.slice();
            const matched = f.length ? rows.filter((r) => f.every(([col, val]) => r[col] === val)) : rows;
            return Promise.resolve({ data: matched, error: null }).then(resolve);
          },
        };
        return builder;
      }),
      // Simulate the two RPCs; everything else gets an empty-success response
      rpc: vi.fn().mockImplementation((fn: string, args: Record<string, unknown>) => {
        if (fn === "apply_payment_to_obligation") {
          const result = simulateApplyPaymentRpc(
            store, args.p_user_id as string,
            args.p_obligation_id as string,
            args.p_transaction_id as string,
          );
          return Promise.resolve({ data: result, error: null });
        }
        if (fn === "reverse_payment_allocation_v2") {
          const result = simulateReverseRpc(store, args.p_user_id as string, args.p_transaction_id as string);
          return Promise.resolve({ data: result, error: null });
        }
        return Promise.resolve({ data: null, error: null });
      }),
    } as unknown,
    serviceRoleSupabase: {} as unknown,
  };
}

function makeObligation(overrides: Partial<OblRow> = {}): OblRow {
  return {
    id: "obl-1", user_id: "u1", account_id: "card-1",
    statement_date: "2026-10-20", period_start: "2026-09-21", period_end: "2026-10-19",
    statement_balance_minor: 2000000, paid_minor: 0, status: "unpaid", due_date: "2026-11-06",
    ...overrides,
  };
}

function makeTransfer(overrides: Partial<TxnRow> = {}): TxnRow {
  return {
    id: "txn-1", user_id: "u1", account_id: "card-1",
    type: "transfer", amount_minor: 2000000, deleted_at: null,
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// 1. One full payment
// ---------------------------------------------------------------------------
describe("1. one full payment", () => {
  it("matches, sets status=paid, remaining=0", async () => {
    const store: Record<string, Row[]> = {
      credit_card_payment_obligations: [makeObligation()],
      credit_card_payment_links: [],
      transactions: [makeTransfer()],
    };
    const ctx = makeCtx("u1", store);
    const result = await applyPaymentToObligation(ctx as never, "obl-1", "txn-1");
    expect(result.outcome).toBe("matched");
    expect(result.newStatus).toBe("paid");
    expect(result.remainingMinor).toBe(0);
    const obl = store["credit_card_payment_obligations"]![0] as OblRow;
    expect(obl.paid_minor).toBe(2000000);
    expect(obl.status).toBe("paid");
  });
});

// ---------------------------------------------------------------------------
// 2. Multiple partial payments
// ---------------------------------------------------------------------------
describe("2. multiple partial payments accumulate correctly", () => {
  it("two partial payments sum to full balance", async () => {
    const store: Record<string, Row[]> = {
      credit_card_payment_obligations: [makeObligation()],
      credit_card_payment_links: [],
      transactions: [
        makeTransfer({ id: "txn-a", amount_minor: 800000 }),
        makeTransfer({ id: "txn-b", amount_minor: 1200000 }),
      ],
    };
    const ctx = makeCtx("u1", store);
    const r1 = await applyPaymentToObligation(ctx as never, "obl-1", "txn-a");
    expect(r1.outcome).toBe("matched");
    expect(r1.newStatus).toBe("partial");
    expect(r1.remainingMinor).toBe(1200000);

    const r2 = await applyPaymentToObligation(ctx as never, "obl-1", "txn-b");
    expect(r2.outcome).toBe("matched");
    expect(r2.newStatus).toBe("paid");
    expect(r2.remainingMinor).toBe(0);

    const obl = store["credit_card_payment_obligations"]![0] as OblRow;
    expect(obl.paid_minor).toBe(2000000);
    expect(store["credit_card_payment_links"]!.length).toBe(2);
  });
});

// ---------------------------------------------------------------------------
// 3. Duplicate payment submission
// ---------------------------------------------------------------------------
describe("3. duplicate payment submission is idempotent", () => {
  it("second application of the same transaction returns already_paid", async () => {
    const store: Record<string, Row[]> = {
      credit_card_payment_obligations: [makeObligation()],
      credit_card_payment_links: [],
      transactions: [makeTransfer()],
    };
    const ctx = makeCtx("u1", store);
    await applyPaymentToObligation(ctx as never, "obl-1", "txn-1");
    const r2 = await applyPaymentToObligation(ctx as never, "obl-1", "txn-1");
    expect(r2.outcome).toBe("already_paid");
    // Only one link row created
    expect(store["credit_card_payment_links"]!.length).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// 4. Two concurrent payments against one obligation
// ---------------------------------------------------------------------------
describe("4. concurrent payments — both applied, paid_minor is correct sum", () => {
  it("two payments for different amounts both apply without inflating paid_minor incorrectly", async () => {
    const store: Record<string, Row[]> = {
      credit_card_payment_obligations: [makeObligation()],
      credit_card_payment_links: [],
      transactions: [
        makeTransfer({ id: "txn-c", amount_minor: 600000 }),
        makeTransfer({ id: "txn-d", amount_minor: 700000 }),
      ],
    };
    const ctx = makeCtx("u1", store);
    // Simulate concurrent: both calls start before either updates the obligation.
    // With the atomic RPC, the second call reads the locked row AFTER the first
    // has committed, so paid_minor is never stale.
    const [r1, r2] = await Promise.all([
      applyPaymentToObligation(ctx as never, "obl-1", "txn-c"),
      applyPaymentToObligation(ctx as never, "obl-1", "txn-d"),
    ]);
    // Both should be matched (the in-process simulation is sequential; the
    // production SQL uses FOR UPDATE which serializes at the DB level)
    const outcomes = [r1.outcome, r2.outcome].sort();
    expect(outcomes).toEqual(["matched", "matched"]);
    const obl = store["credit_card_payment_obligations"]![0] as OblRow;
    expect(obl.paid_minor).toBe(1300000);
  });
});

// ---------------------------------------------------------------------------
// 5. Payment exceeding remaining balance
// ---------------------------------------------------------------------------
describe("5. payment exceeding remaining balance is capped, not rejected", () => {
  it("applies only the remaining amount, marks obligation paid", async () => {
    const store: Record<string, Row[]> = {
      credit_card_payment_obligations: [makeObligation({ statement_balance_minor: 1000000 })],
      credit_card_payment_links: [],
      transactions: [makeTransfer({ amount_minor: 1500000 })],
    };
    const ctx = makeCtx("u1", store);
    const result = await applyPaymentToObligation(ctx as never, "obl-1", "txn-1");
    expect(result.outcome).toBe("matched");
    expect(result.amountAppliedMinor).toBe(1000000); // capped to remaining
    expect(result.newStatus).toBe("paid");
  });
});

// ---------------------------------------------------------------------------
// 6. Payment transaction deletion reverses allocation
// ---------------------------------------------------------------------------
describe("6. deleting a matched transfer reverses the obligation allocation", () => {
  it("reversePaymentAllocation sets the obligation back to unpaid", async () => {
    const store: Record<string, Row[]> = {
      credit_card_payment_obligations: [makeObligation()],
      credit_card_payment_links: [],
      transactions: [makeTransfer()],
    };
    const ctx = makeCtx("u1", store);
    await applyPaymentToObligation(ctx as never, "obl-1", "txn-1");

    // simulate deletion (soft-delete handled by DB; reversal handled by us)
    await reversePaymentAllocation(ctx as never, "txn-1");

    const obl = store["credit_card_payment_obligations"]![0] as OblRow;
    expect(obl.paid_minor).toBe(0);
    expect(obl.status).toBe("unpaid");
    // Link is preserved (audit trail) but marked reversed
    const link = (store["credit_card_payment_links"] as LinkRow[])[0];
    expect(link!.reversed_at).toBeTruthy();
  });
});

// ---------------------------------------------------------------------------
// 7. Payment transaction reversal restores partial state
// ---------------------------------------------------------------------------
describe("7. reversing one of two partial payments restores partial status", () => {
  it("after reversing txn-a the obligation returns to partial, not unpaid", async () => {
    const store: Record<string, Row[]> = {
      credit_card_payment_obligations: [makeObligation()],
      credit_card_payment_links: [],
      transactions: [
        makeTransfer({ id: "txn-a", amount_minor: 800000 }),
        makeTransfer({ id: "txn-b", amount_minor: 500000 }),
      ],
    };
    const ctx = makeCtx("u1", store);
    await applyPaymentToObligation(ctx as never, "obl-1", "txn-a");
    await applyPaymentToObligation(ctx as never, "obl-1", "txn-b");

    await reversePaymentAllocation(ctx as never, "txn-a");

    const obl = store["credit_card_payment_obligations"]![0] as OblRow;
    expect(obl.paid_minor).toBe(500000);
    expect(obl.status).toBe("partial");
  });
});

// ---------------------------------------------------------------------------
// 8. Payment correction: reassignment reverses old allocation
// ---------------------------------------------------------------------------
describe("8. payment correction — reversal leaves obligation unpaid for re-matching", () => {
  it("after reversal the obligation can be re-matched to a new transaction", async () => {
    const store: Record<string, Row[]> = {
      credit_card_payment_obligations: [makeObligation()],
      credit_card_payment_links: [],
      transactions: [
        makeTransfer({ id: "original-txn" }),
        makeTransfer({ id: "corrected-txn" }),
      ],
    };
    const ctx = makeCtx("u1", store);
    await applyPaymentToObligation(ctx as never, "obl-1", "original-txn");
    await reversePaymentAllocation(ctx as never, "original-txn");

    const r = await applyPaymentToObligation(ctx as never, "obl-1", "corrected-txn");
    expect(r.outcome).toBe("matched");
    expect(r.newStatus).toBe("paid");
  });
});

// ---------------------------------------------------------------------------
// 9. Repeated reversal is a no-op
// ---------------------------------------------------------------------------
describe("9. repeated reversal of the same transaction is idempotent", () => {
  it("second reversal returns empty array and does not double-decrement paid_minor", async () => {
    const store: Record<string, Row[]> = {
      credit_card_payment_obligations: [makeObligation()],
      credit_card_payment_links: [],
      transactions: [makeTransfer()],
    };
    const ctx = makeCtx("u1", store);
    await applyPaymentToObligation(ctx as never, "obl-1", "txn-1");
    await reversePaymentAllocation(ctx as never, "txn-1");
    const second = await reversePaymentAllocation(ctx as never, "txn-1");
    expect(second).toHaveLength(0);
    const obl = store["credit_card_payment_obligations"]![0] as OblRow;
    expect(obl.paid_minor).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// 10. Crash-safe atomicity: RPC error leaves data unchanged
// ---------------------------------------------------------------------------
describe("10. RPC error leaves obligation and links unchanged", () => {
  it("when RPC returns error, applyPaymentToObligation returns unmatched and store is clean", async () => {
    const store: Record<string, Row[]> = {
      credit_card_payment_obligations: [makeObligation()],
      credit_card_payment_links: [],
      transactions: [makeTransfer()],
    };
    // Inject an RPC error
    const ctx = makeCtx("u1", store);
    (ctx.supabase as never as { rpc: ReturnType<typeof vi.fn> }).rpc.mockResolvedValueOnce({
      data: null,
      error: { message: "deadlock detected" },
    });

    const result = await applyPaymentToObligation(ctx as never, "obl-1", "txn-1");
    expect(result.outcome).toBe("unmatched");
    // No link row created
    expect(store["credit_card_payment_links"]!.length).toBe(0);
    // Obligation unchanged
    const obl = store["credit_card_payment_obligations"]![0] as OblRow;
    expect(obl.paid_minor).toBe(0);
    expect(obl.status).toBe("unpaid");
  });
});

// ---------------------------------------------------------------------------
// 11. Multiple allocations on one transaction (applied to multiple obligations)
// ---------------------------------------------------------------------------
describe("11. one transaction applied to two obligations reverses both", () => {
  it("reversePaymentAllocation handles multiple linked obligations", async () => {
    const store: Record<string, Row[]> = {
      credit_card_payment_obligations: [
        makeObligation({ id: "obl-x", statement_balance_minor: 500000 }),
        makeObligation({ id: "obl-y", account_id: "card-1", statement_date: "2026-11-20", statement_balance_minor: 300000 }),
      ],
      credit_card_payment_links: [],
      transactions: [makeTransfer({ amount_minor: 500000 })],
    };
    const ctx = makeCtx("u1", store);
    await applyPaymentToObligation(ctx as never, "obl-x", "txn-1");
    // Manually add a second link to simulate the same txn linked to obl-y
    // (this would happen if user called applyPaymentToObligation for both)
    // We inject the second link directly since the RPC only creates one per call
    const links = store["credit_card_payment_links"] as LinkRow[];
    links.push({ id: "link-extra", user_id: "u1", obligation_id: "obl-y", transaction_id: "txn-1", amount_applied_minor: 300000, reversed_at: null, created_at: "", updated_at: "" });
    const oblY = store["credit_card_payment_obligations"]![1] as OblRow;
    oblY.paid_minor = 300000;
    oblY.status = "paid";

    const reversed = await reversePaymentAllocation(ctx as never, "txn-1");
    // v2 returns a single summary element (not per-link); obligations are verified via store
    expect(reversed.length).toBe(1);
    expect(reversed[0]!.amountReversedMinor).toBe(500000 + 300000);

    const oblX = store["credit_card_payment_obligations"]![0] as OblRow;
    expect(oblX.paid_minor).toBe(0);
    expect(oblY.paid_minor).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// 12. Single-date card compatibility
// ---------------------------------------------------------------------------
describe("12. single-date card: payment allocation works identically", () => {
  it("single-date card obligation uses the same apply/reverse path", async () => {
    // Single-date: payment_due_day only, statement_close_day null.
    // The obligation is otherwise identical — same table, same logic.
    const store: Record<string, Row[]> = {
      credit_card_payment_obligations: [
        makeObligation({
          // Single-date: due_date = statement_date (same value)
          statement_date: "2026-10-05",
          period_start: "2026-09-06",
          period_end: "2026-10-05",
          due_date: "2026-10-05",
          account_id: "card-single",
        }),
      ],
      credit_card_payment_links: [],
      transactions: [makeTransfer({ account_id: "card-single" })],
    };
    const ctx = makeCtx("u1", store);
    const result = await applyPaymentToObligation(ctx as never, "obl-1", "txn-1");
    expect(result.outcome).toBe("matched");
    expect(result.newStatus).toBe("paid");
  });
});

// ---------------------------------------------------------------------------
// 13. Two-date card compatibility
// ---------------------------------------------------------------------------
describe("13. two-date card: payment allocation works identically", () => {
  it("two-date card obligation (close Sep 20, due Oct 6) uses the same apply/reverse path", async () => {
    const store: Record<string, Row[]> = {
      credit_card_payment_obligations: [
        makeObligation({
          // Two-date: statement closes Sep 20, payment due Oct 6
          statement_date: "2026-09-20",
          period_start: "2026-08-21",
          period_end: "2026-09-19",
          due_date: "2026-10-06",
          account_id: "card-idfc",
        }),
      ],
      credit_card_payment_links: [],
      transactions: [makeTransfer({ account_id: "card-idfc" })],
    };
    const ctx = makeCtx("u1", store);
    const result = await applyPaymentToObligation(ctx as never, "obl-1", "txn-1");
    expect(result.outcome).toBe("matched");
    expect(result.newStatus).toBe("paid");
  });
});

// ---------------------------------------------------------------------------
// Task 1 regression — partial unique index (apply → reverse → re-apply same)
// ---------------------------------------------------------------------------
describe("partial unique index regression", () => {
  function makeStore() {
    return {
      credit_card_payment_obligations: [
        {
          id: "obl-1", user_id: "u1", account_id: "card-1",
          statement_date: "2026-10-05", period_start: "2026-09-06", period_end: "2026-10-05",
          statement_balance_minor: 1000000, paid_minor: 0, status: "unpaid", due_date: "2026-10-25",
        },
      ],
      credit_card_payment_links: [] as Row[],
      transactions: [
        { id: "txn-1", user_id: "u1", account_id: "card-1", type: "transfer", amount_minor: 1000000, deleted_at: null },
      ],
    };
  }

  it("applies, reverses, then re-applies the same transaction successfully", async () => {
    const store = makeStore();
    const ctx = makeCtx("u1", store);

    // 1. Apply
    const r1 = await applyPaymentToObligation(ctx as never, "obl-1", "txn-1");
    expect(r1.outcome).toBe("matched");
    expect(store["credit_card_payment_obligations"][0]!.status).toBe("paid");

    // 2. Reverse
    await reversePaymentAllocation(ctx as never, "txn-1");
    expect(store["credit_card_payment_obligations"][0]!.status).toBe("unpaid");
    expect(store["credit_card_payment_links"].every((l) => l.reversed_at !== null)).toBe(true);

    // 3. Re-apply same transaction — must succeed (partial index allows this)
    const r3 = await applyPaymentToObligation(ctx as never, "obl-1", "txn-1");
    expect(r3.outcome).toBe("matched");
    expect(store["credit_card_payment_obligations"][0]!.status).toBe("paid");

    // 4. Reverse again
    await reversePaymentAllocation(ctx as never, "txn-1");
    expect(store["credit_card_payment_obligations"][0]!.status).toBe("unpaid");
  });

  it("rejects a duplicate active application while one is already active", async () => {
    const store = makeStore();
    const ctx = makeCtx("u1", store);

    // Apply once — active link created
    await applyPaymentToObligation(ctx as never, "obl-1", "txn-1");
    expect(store["credit_card_payment_obligations"][0]!.status).toBe("paid");

    // Apply again with same transaction while first is still active — idempotency guard
    const r2 = await applyPaymentToObligation(ctx as never, "obl-1", "txn-1");
    expect(r2.outcome).toBe("already_paid");

    // Only one active link should exist
    const activeLinks = store["credit_card_payment_links"].filter((l) => !l.reversed_at);
    expect(activeLinks).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------
// reconcilePaymentAllocations — data integrity checks
// ---------------------------------------------------------------------------
describe("reconcilePaymentAllocations", () => {
  it("reports paid_minor_mismatch when obligation paid_minor disagrees with sum of links", async () => {
    const store: Record<string, Row[]> = {
      credit_card_payment_obligations: [
        makeObligation({ paid_minor: 2000000, status: "paid" }),
      ],
      // Only 1000000 in active links — mismatch
      credit_card_payment_links: [
        { id: "link-1", user_id: "u1", obligation_id: "obl-1", transaction_id: "txn-z", amount_applied_minor: 1000000, reversed_at: null },
      ],
      transactions: [
        { id: "txn-z", user_id: "u1", account_id: "card-1", type: "transfer", amount_minor: 1000000, deleted_at: null },
      ],
    };
    const ctx = makeCtx("u1", store);
    const issues = await reconcilePaymentAllocations(ctx as never);
    const mismatch = issues.find((i) => i.kind === "paid_minor_mismatch");
    expect(mismatch).toBeDefined();
    expect(mismatch!.obligationId).toBe("obl-1");
  });

  it("reports link_to_deleted_txn when active link points to a soft-deleted transaction", async () => {
    const store: Record<string, Row[]> = {
      credit_card_payment_obligations: [
        makeObligation({ paid_minor: 1000000, status: "partial" }),
      ],
      credit_card_payment_links: [
        { id: "link-2", user_id: "u1", obligation_id: "obl-1", transaction_id: "txn-deleted", amount_applied_minor: 1000000, reversed_at: null },
      ],
      transactions: [
        { id: "txn-deleted", user_id: "u1", account_id: "card-1", type: "transfer", amount_minor: 1000000, deleted_at: "2026-10-10T00:00:00Z" },
      ],
    };
    const ctx = makeCtx("u1", store);
    const issues = await reconcilePaymentAllocations(ctx as never);
    const ghost = issues.find((i) => i.kind === "link_to_deleted_txn");
    expect(ghost).toBeDefined();
    expect(ghost!.obligationId).toBe("obl-1");
  });

  it("returns empty array when all obligations are consistent", async () => {
    const store: Record<string, Row[]> = {
      credit_card_payment_obligations: [makeObligation({ paid_minor: 0, status: "unpaid" })],
      credit_card_payment_links: [],
      transactions: [],
    };
    const ctx = makeCtx("u1", store);
    const issues = await reconcilePaymentAllocations(ctx as never);
    expect(issues).toHaveLength(0);
  });

  it("reports paid_minor_mismatch when paid_minor > 0 but all links are reversed (zero sumFromLinks)", async () => {
    const store: Record<string, Row[]> = {
      credit_card_payment_obligations: [
        makeObligation({ paid_minor: 1000000, status: "partial" }),
      ],
      credit_card_payment_links: [
        { id: "link-r", user_id: "u1", obligation_id: "obl-1", transaction_id: "txn-r", amount_applied_minor: 1000000, reversed_at: "2026-10-10T00:00:00Z" },
      ],
      transactions: [
        { id: "txn-r", user_id: "u1", account_id: "card-1", type: "transfer", amount_minor: 1000000, deleted_at: null },
      ],
    };
    const ctx = makeCtx("u1", store);
    const issues = await reconcilePaymentAllocations(ctx as never);
    expect(issues.find((i) => i.kind === "paid_minor_mismatch")).toBeDefined();
  });

  it("reports paid_minor_mismatch when paid_minor=0 but active links sum > 0", async () => {
    const store: Record<string, Row[]> = {
      credit_card_payment_obligations: [
        makeObligation({ paid_minor: 0, status: "unpaid" }),
      ],
      credit_card_payment_links: [
        { id: "link-x", user_id: "u1", obligation_id: "obl-1", transaction_id: "txn-x", amount_applied_minor: 500000, reversed_at: null },
      ],
      transactions: [
        { id: "txn-x", user_id: "u1", account_id: "card-1", type: "transfer", amount_minor: 500000, deleted_at: null },
      ],
    };
    const ctx = makeCtx("u1", store);
    const issues = await reconcilePaymentAllocations(ctx as never);
    expect(issues.find((i) => i.kind === "paid_minor_mismatch")).toBeDefined();
  });

  it("reports link_to_missing_txn when active link references a non-existent transaction", async () => {
    const store: Record<string, Row[]> = {
      credit_card_payment_obligations: [
        makeObligation({ paid_minor: 1000000, status: "partial" }),
      ],
      credit_card_payment_links: [
        { id: "link-m", user_id: "u1", obligation_id: "obl-1", transaction_id: "txn-gone", amount_applied_minor: 1000000, reversed_at: null },
      ],
      transactions: [], // txn-gone is missing
    };
    const ctx = makeCtx("u1", store);
    const issues = await reconcilePaymentAllocations(ctx as never);
    expect(issues.find((i) => i.kind === "link_to_missing_txn")).toBeDefined();
  });

  it("reports duplicate_active_link when same (obligation, transaction) has two active links", async () => {
    const store: Record<string, Row[]> = {
      credit_card_payment_obligations: [
        makeObligation({ paid_minor: 2000000, status: "paid" }),
      ],
      credit_card_payment_links: [
        { id: "link-d1", user_id: "u1", obligation_id: "obl-1", transaction_id: "txn-d", amount_applied_minor: 1000000, reversed_at: null },
        { id: "link-d2", user_id: "u1", obligation_id: "obl-1", transaction_id: "txn-d", amount_applied_minor: 1000000, reversed_at: null },
      ],
      transactions: [
        { id: "txn-d", user_id: "u1", account_id: "card-1", type: "transfer", amount_minor: 1000000, deleted_at: null },
      ],
    };
    const ctx = makeCtx("u1", store);
    const issues = await reconcilePaymentAllocations(ctx as never);
    expect(issues.find((i) => i.kind === "duplicate_active_link")).toBeDefined();
  });

  it("does not flag reversed links as active mismatches", async () => {
    const store: Record<string, Row[]> = {
      credit_card_payment_obligations: [
        makeObligation({ paid_minor: 0, status: "unpaid" }),
      ],
      credit_card_payment_links: [
        { id: "link-rev", user_id: "u1", obligation_id: "obl-1", transaction_id: "txn-rev", amount_applied_minor: 1000000, reversed_at: "2026-10-10T00:00:00Z" },
      ],
      transactions: [
        { id: "txn-rev", user_id: "u1", account_id: "card-1", type: "transfer", amount_minor: 1000000, deleted_at: null },
      ],
    };
    const ctx = makeCtx("u1", store);
    const issues = await reconcilePaymentAllocations(ctx as never);
    // paid_minor=0, sumFromLinks=0 (reversed link excluded) → no mismatch
    expect(issues.find((i) => i.kind === "paid_minor_mismatch")).toBeUndefined();
    expect(issues).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// Task 2 regression — fail-safe reversal (throws on RPC error)
// ---------------------------------------------------------------------------
describe("reversePaymentAllocation — fail-safe (throws on RPC error)", () => {
  it("throws when the reverse_payment_allocation RPC returns an error", async () => {
    const ctx = {
      userId: "u1",
      email: "test@example.com",
      supabase: {
        from: vi.fn(),
        rpc: vi.fn().mockResolvedValue({ data: null, error: { message: "db_error: simulated failure" } }),
      },
      serviceRoleSupabase: {},
    };
    await expect(reversePaymentAllocation(ctx as never, "txn-fail")).rejects.toThrow("reversal_failed");
  });

  it("resolves normally when RPC returns no error", async () => {
    const store: Record<string, Row[]> = {
      credit_card_payment_obligations: [
        {
          id: "obl-1", user_id: "u1", account_id: "card-1",
          statement_date: "2026-10-05", period_start: "2026-09-06", period_end: "2026-10-05",
          statement_balance_minor: 1000000, paid_minor: 1000000, status: "paid", due_date: "2026-10-25",
        },
      ],
      credit_card_payment_links: [
        { id: "link-1", user_id: "u1", obligation_id: "obl-1", transaction_id: "txn-ok", amount_applied_minor: 1000000, reversed_at: null },
      ],
      transactions: [
        { id: "txn-ok", user_id: "u1", account_id: "card-1", type: "transfer", amount_minor: 1000000, deleted_at: null },
      ],
    };
    const ctx = makeCtx("u1", store);
    const result = await reversePaymentAllocation(ctx as never, "txn-ok");
    expect(result).toHaveLength(1);
    // v2 returns a summary; linkId is not available at this layer, check amount instead
    expect(result[0]!.amountReversedMinor).toBe(1000000);
  });
});
