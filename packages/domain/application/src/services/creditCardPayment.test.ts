import { describe, it, expect, beforeEach, vi } from "vitest";
import {
  upsertCreditCardObligation,
  applyPaymentToObligation,
  matchCreditCardPayment,
  getCreditCardBillingStatus,
  batchListCardStatements,
  getCreditCardObligation,
  markObligationPaidExternally,
  materializeCreditCardStatements,
  setObligationMinimumAmountDue,
} from "./creditCardPayment.js";

// Minimal AuthContext builder for unit tests
function makeCtx(userId: string, db: Record<string, unknown[]>) {
  const tableStore = db;

  function makeTable(name: string) {
    return {
      select: vi.fn().mockReturnThis(),
      insert: vi.fn().mockImplementation((row: Record<string, unknown>) => {
        const rows = tableStore[name] ?? [];
        // Simulate unique-constraint violation on (account_id, statement_date)
        const isDuplicate = rows.some(
          (r: unknown) =>
            (r as Record<string, unknown>).account_id === row.account_id &&
            (r as Record<string, unknown>).statement_date === row.statement_date,
        );
        if (isDuplicate) {
          return {
            select: vi.fn().mockReturnThis(),
            single: vi.fn().mockResolvedValue({
              data: null,
              error: { code: "23505", message: "duplicate key value violates unique constraint" },
            }),
          };
        }
        const id = `generated-${rows.length + 1}`;
        const inserted = { ...row, id };
        rows.push(inserted);
        tableStore[name] = rows;
        return {
          select: vi.fn().mockReturnThis(),
          single: vi.fn().mockResolvedValue({ data: inserted, error: null }),
        };
      }),
      update: vi.fn().mockImplementation((patch: Record<string, unknown>) => ({
        eq: vi.fn().mockReturnValue({
          eq: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue(Promise.resolve({ error: null })),
          }),
        }),
      })),
      eq: vi.fn().mockReturnThis(),
      is: vi.fn().mockReturnThis(),
      gte: vi.fn().mockReturnThis(),
      lte: vi.fn().mockReturnThis(),
      maybeSingle: vi.fn().mockImplementation(() => {
        const rows = tableStore[name] ?? [];
        return Promise.resolve({ data: rows[0] ?? null, error: null });
      }),
    };
  }

  return {
    userId,
    email: "test@example.com",
    supabase: {
      from: vi.fn().mockImplementation((name: string) => {
        if (name === "cc_reconciliation_adjustments" || name === "cc_statement_credit_applications") {
          // fetchAdjustmentsMinor / fetchAdjustmentsMinorBatch: list query, no terminal.
          // Make it a thenable that resolves to the full table data (filtering is implicit
          // since tests keep data for a single obligation).
          const p = Promise.resolve({ data: (tableStore[name] ?? []) as unknown, error: null });
          const chain: Record<string, unknown> = { select: () => chain, eq: () => chain, is: () => chain, in: () => chain };
          chain.then = p.then.bind(p);
          chain.catch = p.catch.bind(p);
          chain.finally = p.finally.bind(p);
          return chain;
        }
        return makeTable(name);
      }),
      rpc: vi.fn().mockImplementation((fn: string, args: Record<string, unknown>) => {
        if (fn === "upsert_cc_obligation") {
          const rows = (db["credit_card_payment_obligations"] ?? []) as Record<string, unknown>[];
          const found = rows.find(r => r.account_id === args.p_account_id && r.statement_date === args.p_statement_date);
          const frozen = found && (found.original_statement_balance_minor != null || found.status === "paid");
          const gross = frozen ? Number(found.statement_balance_minor ?? found.paid_minor) : Number(args.p_statement_balance_minor);
          const paid = Number(found?.paid_minor ?? 0);
          const applied = [
            ...((db["cc_reconciliation_adjustments"] ?? []) as Record<string, unknown>[]).filter(r => r.obligation_id === found?.id && r.source_evidence === "user_confirmed").map(r => Number(r.amount_minor)),
            ...((db["cc_statement_credit_applications"] ?? []) as Record<string, unknown>[]).filter(r => r.obligation_id === found?.id && !r.reversed_at).map(r => Number(r.amount_applied_minor)),
          ].reduce((sum, n) => sum + n, 0);
          const remaining = Math.max(0, gross - paid - applied);
          const status = remaining === 0 ? "paid" : paid + applied > 0 ? "partial" : "unpaid";
          const row = found ?? { id: `generated-${rows.length + 1}`, user_id: args.p_user_id };
          Object.assign(row, {
            account_id: args.p_account_id, statement_date: args.p_statement_date,
            period_start: args.p_period_start, period_end: args.p_period_end,
            statement_balance_minor: gross, paid_minor: paid, status,
            due_date: frozen ? (found?.due_date ?? null) : args.p_due_date,
          });
          if (!found) rows.push(row);
          db["credit_card_payment_obligations"] = rows;
          return Promise.resolve({ data: {
            id: row.id, account_id: row.account_id, statement_date: row.statement_date,
            period_start: row.period_start, period_end: row.period_end,
            statement_balance_minor: gross, paid_minor: paid, remaining_minor: remaining,
            status, due_date: row.due_date, is_new: !found,
          }, error: null });
        }
        if (fn === "apply_payment_to_obligation") {
          const obl = (db["credit_card_payment_obligations"] ?? []).find(
            (r) => (r as Record<string, unknown>).id === args.p_obligation_id && (r as Record<string, unknown>).user_id === args.p_user_id,
          ) as Record<string, unknown> | undefined;
          if (!obl) return Promise.resolve({ data: { outcome: "unmatched", reason: "Obligation not found." }, error: null });
          if (obl.status === "paid") return Promise.resolve({ data: { outcome: "already_paid", obligation_id: args.p_obligation_id, remaining_minor: 0 }, error: null });
          const txn = (db["transactions"] ?? []).find(
            (r) => (r as Record<string, unknown>).id === args.p_transaction_id && (r as Record<string, unknown>).account_id === obl.account_id && (r as Record<string, unknown>).type === "transfer" && !(r as Record<string, unknown>).deleted_at,
          ) as Record<string, unknown> | undefined;
          if (!txn) return Promise.resolve({ data: { outcome: "unmatched", reason: "Transaction not found." }, error: null });
          const links = db["credit_card_payment_links"] ?? [];
          if (links.some((l) => (l as Record<string, unknown>).obligation_id === args.p_obligation_id && (l as Record<string, unknown>).transaction_id === args.p_transaction_id && !(l as Record<string, unknown>).reversed_at))
            return Promise.resolve({ data: { outcome: "already_paid", obligation_id: args.p_obligation_id, reason: "Transaction already applied." }, error: null });
          const remaining = Math.max(0, (obl.statement_balance_minor as number) - (obl.paid_minor as number));
          const amount = Math.min(txn.amount_minor as number, remaining);
          if (amount <= 0) return Promise.resolve({ data: { outcome: "already_paid", obligation_id: args.p_obligation_id, remaining_minor: 0 }, error: null });
          const linkId = `link-${Date.now()}`;
          links.push({ id: linkId, user_id: userId, obligation_id: args.p_obligation_id, transaction_id: args.p_transaction_id, amount_applied_minor: amount, reversed_at: null });
          db["credit_card_payment_links"] = links;
          const newPaid = (obl.paid_minor as number) + amount;
          const newRemaining = Math.max(0, (obl.statement_balance_minor as number) - newPaid);
          const newStatus = newRemaining === 0 ? "paid" : "partial";
          const oblIdx = (db["credit_card_payment_obligations"] ?? []).findIndex((r) => (r as Record<string, unknown>).id === args.p_obligation_id);
          if (oblIdx >= 0) {
            const rows = db["credit_card_payment_obligations"]!;
            (rows[oblIdx] as Record<string, unknown>).paid_minor = newPaid;
            (rows[oblIdx] as Record<string, unknown>).status = newStatus;
          }
          return Promise.resolve({ data: { outcome: "matched", obligation_id: args.p_obligation_id, link_id: linkId, amount_applied_minor: amount, new_status: newStatus, remaining_minor: newRemaining }, error: null });
        }
        if (fn === "mark_obligation_paid_externally") {
          const obl = (db["credit_card_payment_obligations"] ?? []).find(
            (r) => (r as Record<string, unknown>).id === args.p_obligation_id && (r as Record<string, unknown>).user_id === args.p_user_id,
          ) as Record<string, unknown> | undefined;
          if (!obl) return Promise.resolve({ data: { ok: false, reason: "Obligation not found." }, error: null });
          if (obl.status === "paid") return Promise.resolve({ data: { ok: true }, error: null });
          const adjs = (db["cc_reconciliation_adjustments"] ?? []).filter(
            (r) => (r as Record<string, unknown>).obligation_id === args.p_obligation_id
              && (r as Record<string, unknown>).user_id === args.p_user_id
              && (r as Record<string, unknown>).source_evidence === "user_confirmed",
          );
          const existingTotal = adjs.reduce<number>((s, r) => s + ((r as Record<string, unknown>).amount_minor as number), 0);
          const netRemaining = (obl.statement_balance_minor as number) - (obl.paid_minor as number) - existingTotal;
          if (netRemaining <= 0) return Promise.resolve({ data: { ok: true }, error: null });
          if (adjs.length === 0) {
            const rows = db["cc_reconciliation_adjustments"] ?? [];
            rows.push({ id: `adj-${rows.length + 1}`, user_id: args.p_user_id, account_id: obl.account_id, obligation_id: args.p_obligation_id, amount_minor: netRemaining, adjustment_type: "balance_correction", source_evidence: "user_confirmed", note: args.p_note });
            db["cc_reconciliation_adjustments"] = rows;
          }
          return Promise.resolve({ data: { ok: true }, error: null });
        }
        return Promise.resolve({ data: null, error: null });
      }),
    } as unknown,
    serviceRoleSupabase: {} as unknown,
  } as Parameters<typeof upsertCreditCardObligation>[0];
}

describe("upsertCreditCardObligation", () => {
  it("creates a new obligation when none exists", async () => {
    const ctx = makeCtx("user-1", {
      "credit_card_payment_obligations": [],
    });
    const result = await upsertCreditCardObligation(ctx, {
      accountId: "acct-1",
      statementDate: "2026-09-05",
      periodStart: "2026-08-06",
      periodEnd: "2026-09-05",
      statementBalanceMinor: 300000,
      dueDate: "2026-09-25",
    });
    expect(result.statementBalanceMinor).toBe(300000);
    expect(result.paidMinor).toBe(0);
    expect(result.remainingMinor).toBe(300000);
    expect(result.status).toBe("unpaid");
  });

  it("idempotently returns existing obligation without creating a duplicate", async () => {
    const existing = {
      id: "obl-existing",
      user_id: "user-1",
      account_id: "acct-1",
      statement_date: "2026-09-05",
      period_start: "2026-08-06",
      period_end: "2026-09-05",
      statement_balance_minor: 300000,
      paid_minor: 100000,
      status: "partial",
      due_date: "2026-09-25",
    };
    const ctx = makeCtx("user-1", {
      "credit_card_payment_obligations": [existing],
    });
    const result = await upsertCreditCardObligation(ctx, {
      accountId: "acct-1",
      statementDate: "2026-09-05",
      periodStart: "2026-08-06",
      periodEnd: "2026-09-05",
      statementBalanceMinor: 300000,
      dueDate: "2026-09-25",
    });
    expect(result.id).toBe("obl-existing");
    expect(result.paidMinor).toBe(100000);
    expect(result.remainingMinor).toBe(200000);
    expect(result.status).toBe("partial");
  });

  it("recovers from concurrent 23505 conflict without throwing and preserves paid state", async () => {
    // Simulates: two page renders hit upsertCreditCardObligation at the same time.
    // The second call's INSERT conflicts; the function falls back to SELECT+UPDATE
    // and returns the row created by the first call (with its paid_minor preserved).
    const existing = {
      id: "obl-concurrent",
      user_id: "user-1",
      account_id: "acct-cc",
      statement_date: "2026-10-05",
      period_start: "2026-09-06",
      period_end: "2026-10-05",
      statement_balance_minor: 500000,
      paid_minor: 200000,
      status: "partial",
      due_date: "2026-10-25",
    };
    const ctx = makeCtx("user-1", {
      "credit_card_payment_obligations": [existing],
    });
    // This INSERT will conflict (23505) because account_id+statement_date already exists
    const result = await upsertCreditCardObligation(ctx, {
      accountId: "acct-cc",
      statementDate: "2026-10-05",
      periodStart: "2026-09-06",
      periodEnd: "2026-10-05",
      statementBalanceMinor: 500000,
      dueDate: "2026-10-25",
    });
    expect(result.id).toBe("obl-concurrent");
    expect(result.paidMinor).toBe(200000);
    expect(result.remainingMinor).toBe(300000);
    expect(result.status).toBe("partial");
  });

  it("marks status as paid when paid_minor >= statement_balance_minor", async () => {
    const existing = {
      id: "obl-paid",
      user_id: "user-1",
      account_id: "acct-1",
      statement_date: "2026-09-05",
      period_start: "2026-08-06",
      period_end: "2026-09-05",
      statement_balance_minor: 300000,
      paid_minor: 300000,
      status: "partial",
      due_date: "2026-09-25",
    };
    const ctx = makeCtx("user-1", {
      "credit_card_payment_obligations": [existing],
    });
    const result = await upsertCreditCardObligation(ctx, {
      accountId: "acct-1",
      statementDate: "2026-09-05",
      periodStart: "2026-08-06",
      periodEnd: "2026-09-05",
      statementBalanceMinor: 300000,
      dueDate: "2026-09-25",
    });
    expect(result.status).toBe("paid");
    expect(result.remainingMinor).toBe(0);
  });

  // ── F1 regression: frozen obligation due-date consistency (Phase 7H.2) ──────

  it("F1: frozen obligation returns persisted due_date, not the caller's new config value", async () => {
    // Simulates: user changes payment_due_day from 5 to 15 after a payment has
    // been applied (original_statement_balance_minor IS NOT NULL = frozen).
    // The returned dueDate must reflect the original Oct 5 deadline, not Oct 15.
    const frozen = {
      id: "obl-frozen",
      user_id: "user-1",
      account_id: "acct-cc",
      statement_date: "2026-09-20",
      period_start: "2026-08-20",
      period_end: "2026-09-19",
      statement_balance_minor: 500000,
      original_statement_balance_minor: 500000, // frozen
      paid_minor: 500000,
      status: "paid",
      due_date: "2026-10-05", // original due date
    };
    const ctx = makeCtx("user-1", {
      "credit_card_payment_obligations": [frozen],
    });
    const result = await upsertCreditCardObligation(ctx, {
      accountId: "acct-cc",
      statementDate: "2026-09-20",
      periodStart: "2026-08-20",
      periodEnd: "2026-09-19",
      statementBalanceMinor: 500000,
      dueDate: "2026-10-15", // new config's due date — must NOT win
    });
    expect(result.dueDate).toBe("2026-10-05"); // DB row value preserved
    expect(result.statementBalanceMinor).toBe(500000);
    expect(result.status).toBe("paid");
  });

  it("F1: frozen partial-payment obligation returns persisted due_date", async () => {
    const frozen = {
      id: "obl-frozen-partial",
      user_id: "user-1",
      account_id: "acct-cc",
      statement_date: "2026-09-20",
      period_start: "2026-08-20",
      period_end: "2026-09-19",
      statement_balance_minor: 500000,
      original_statement_balance_minor: 500000,
      paid_minor: 200000,
      status: "partial",
      due_date: "2026-10-05",
    };
    const ctx = makeCtx("user-1", {
      "credit_card_payment_obligations": [frozen],
    });
    const result = await upsertCreditCardObligation(ctx, {
      accountId: "acct-cc",
      statementDate: "2026-09-20",
      periodStart: "2026-08-20",
      periodEnd: "2026-09-19",
      statementBalanceMinor: 500000,
      dueDate: "2026-10-15",
    });
    expect(result.dueDate).toBe("2026-10-05");
    expect(result.paidMinor).toBe(200000);
    expect(result.remainingMinor).toBe(300000);
    expect(result.status).toBe("partial");
  });

  it("F1: unfrozen obligation accepts updated due_date from new config", async () => {
    // Unfrozen (original_statement_balance_minor IS NULL): due_date may change
    // when the account's payment_due_day is updated before any payment.
    const unfrozen = {
      id: "obl-unfrozen",
      user_id: "user-1",
      account_id: "acct-cc",
      statement_date: "2026-09-20",
      period_start: "2026-08-20",
      period_end: "2026-09-19",
      statement_balance_minor: 500000,
      original_statement_balance_minor: null, // not frozen
      paid_minor: 0,
      status: "unpaid",
      due_date: "2026-10-05",
    };
    const ctx = makeCtx("user-1", {
      "credit_card_payment_obligations": [unfrozen],
    });
    const result = await upsertCreditCardObligation(ctx, {
      accountId: "acct-cc",
      statementDate: "2026-09-20",
      periodStart: "2026-08-20",
      periodEnd: "2026-09-19",
      statementBalanceMinor: 500000,
      dueDate: "2026-10-15", // new config — allowed for unfrozen
    });
    expect(result.dueDate).toBe("2026-10-15"); // new value accepted
    expect(result.status).toBe("unpaid");
  });

  it("F1: frozen obligation with null due_date in DB returns null, not new config value", async () => {
    const frozen = {
      id: "obl-frozen-null-due",
      user_id: "user-1",
      account_id: "acct-cc",
      statement_date: "2026-09-20",
      period_start: "2026-08-20",
      period_end: "2026-09-19",
      statement_balance_minor: 500000,
      original_statement_balance_minor: 500000,
      paid_minor: 500000,
      status: "paid",
      due_date: null, // edge: original obligation had no due date
    };
    const ctx = makeCtx("user-1", {
      "credit_card_payment_obligations": [frozen],
    });
    const result = await upsertCreditCardObligation(ctx, {
      accountId: "acct-cc",
      statementDate: "2026-09-20",
      periodStart: "2026-08-20",
      periodEnd: "2026-09-19",
      statementBalanceMinor: 500000,
      dueDate: "2026-10-15",
    });
    expect(result.dueDate).toBeNull();
  });

  // DEF-1 fix: MAD read-back for existing obligations
  it("returns persisted MAD for an existing obligation", async () => {
    const existing = {
      id: "obl-mad-50",
      user_id: "user-1",
      account_id: "acct-cc",
      statement_date: "2026-10-20",
      period_start: "2026-09-20",
      period_end: "2026-10-19",
      statement_balance_minor: 500_000,
      original_statement_balance_minor: 500_000,
      paid_minor: 0,
      status: "unpaid",
      due_date: "2026-11-05",
      minimum_amount_due_minor: 50_000,
    };
    const ctx = makeCtx("user-1", { "credit_card_payment_obligations": [existing] });
    const result = await upsertCreditCardObligation(ctx, {
      accountId: "acct-cc",
      statementDate: "2026-10-20",
      periodStart: "2026-09-20",
      periodEnd: "2026-10-19",
      statementBalanceMinor: 500_000,
      dueDate: "2026-11-05",
    });
    expect(result.id).toBe("obl-mad-50");
    expect(result.minimumAmountDueMinor).toBe(50_000);
  });

  it("returns null MAD for an existing obligation that has no MAD set", async () => {
    const existing = {
      id: "obl-mad-null",
      user_id: "user-1",
      account_id: "acct-cc",
      statement_date: "2026-10-20",
      period_start: "2026-09-20",
      period_end: "2026-10-19",
      statement_balance_minor: 200_000,
      original_statement_balance_minor: 200_000,
      paid_minor: 0,
      status: "unpaid",
      due_date: "2026-11-05",
      minimum_amount_due_minor: null,
    };
    const ctx = makeCtx("user-1", { "credit_card_payment_obligations": [existing] });
    const result = await upsertCreditCardObligation(ctx, {
      accountId: "acct-cc",
      statementDate: "2026-10-20",
      periodStart: "2026-09-20",
      periodEnd: "2026-10-19",
      statementBalanceMinor: 200_000,
      dueDate: "2026-11-05",
    });
    expect(result.minimumAmountDueMinor).toBeNull();
  });

  it("returns null MAD for a newly created obligation (no read-back needed)", async () => {
    const ctx = makeCtx("user-1", { "credit_card_payment_obligations": [] });
    const result = await upsertCreditCardObligation(ctx, {
      accountId: "acct-cc",
      statementDate: "2026-11-20",
      periodStart: "2026-10-20",
      periodEnd: "2026-11-19",
      statementBalanceMinor: 100_000,
      dueDate: "2026-12-05",
    });
    expect(result.isNew).toBe(true);
    expect(result.minimumAmountDueMinor).toBeNull();
  });

  it("throws upsert_cc_obligation_read_back_failed when the follow-up MAD read returns null", async () => {
    // The upsert RPC returns is_new=false (existing obligation found), but then
    // the follow-up SELECT for getCreditCardObligation returns no row (e.g. row
    // deleted between the two calls, or unexpected ownership mismatch).
    const existing = {
      id: "obl-gone",
      user_id: "user-1",
      account_id: "acct-cc",
      statement_date: "2026-10-20",
      period_start: "2026-09-20",
      period_end: "2026-10-19",
      statement_balance_minor: 100_000,
      paid_minor: 0,
      status: "unpaid",
      due_date: "2026-11-05",
    };
    const ctx = makeCtx("user-1", { "credit_card_payment_obligations": [existing] });

    // After the upsert RPC call, make the follow-up SELECT return null so we can
    // test the error path. We override `from` after ctx construction to make the
    // second call (the SELECT for getCreditCardObligation) return null.
    const originalFrom = ctx.supabase.from.bind(ctx.supabase);
    let rpcCallCount = 0;
    (ctx.supabase as unknown as Record<string, unknown>).rpc = vi.fn().mockImplementation(
      async (fn: string, args: Record<string, unknown>) => {
        if (fn === "upsert_cc_obligation") {
          rpcCallCount++;
          return {
            data: {
              id: "obl-gone", account_id: "acct-cc", statement_date: "2026-10-20",
              period_start: "2026-09-20", period_end: "2026-10-19",
              statement_balance_minor: 100_000, paid_minor: 0, remaining_minor: 100_000,
              status: "unpaid", due_date: "2026-11-05", is_new: false,
            },
            error: null,
          };
        }
        return originalFrom(fn as never);
      },
    );
    // Make the SELECT for getCreditCardObligation return null (row disappeared)
    let selectCallCount = 0;
    (ctx.supabase as unknown as Record<string, unknown>).from = vi.fn().mockImplementation(
      (name: string) => {
        if (name === "credit_card_payment_obligations") {
          selectCallCount++;
          return {
            select: vi.fn().mockReturnThis(),
            eq:     vi.fn().mockReturnThis(),
            maybeSingle: vi.fn().mockResolvedValue({ data: null, error: null }),
          };
        }
        return originalFrom(name as never);
      },
    );

    await expect(
      upsertCreditCardObligation(ctx, {
        accountId: "acct-cc",
        statementDate: "2026-10-20",
        periodStart: "2026-09-20",
        periodEnd: "2026-10-19",
        statementBalanceMinor: 100_000,
        dueDate: "2026-11-05",
      }),
    ).rejects.toThrow("upsert_cc_obligation_read_back_failed");
  });
});

describe("matchCreditCardPayment - outcome logic", () => {
  it("returns already_paid when obligation is paid", async () => {
    // We'll test the outcome logic by checking matchCreditCardPayment with
    // getCreditCardObligation returning paid status.
    // This validates the early-exit guard.
    const obligation = {
      id: "obl-1",
      user_id: "user-1",
      account_id: "acct-1",
      statement_date: "2026-09-05",
      period_start: "2026-08-06",
      period_end: "2026-09-05",
      statement_balance_minor: 200000,
      paid_minor: 200000,
      status: "paid",
      due_date: "2026-09-25",
    };
    const ctx = makeCtx("user-1", {
      "credit_card_payment_obligations": [obligation],
      "credit_card_payment_links": [],
      "transactions": [],
    });
    const result = await matchCreditCardPayment(ctx, "obl-1");
    expect(result.outcome).toBe("already_paid");
  });

  it("returns unmatched when no transfer transactions exist", async () => {
    const obligation = {
      id: "obl-2",
      user_id: "user-1",
      account_id: "acct-cc",
      statement_date: "2026-09-05",
      period_start: "2026-08-06",
      period_end: "2026-09-05",
      statement_balance_minor: 200000,
      paid_minor: 0,
      status: "unpaid",
      due_date: "2026-09-25",
    };
    const ctx = makeCtx("user-1", {
      "credit_card_payment_obligations": [obligation],
      "credit_card_payment_links": [],
      "transactions": [],
    });
    const result = await matchCreditCardPayment(ctx, "obl-2");
    expect(result.outcome).toBe("unmatched");
  });

  // ---------------------------------------------------------------------------
  // Preloaded-obligation path (c34fbba optimization)
  // ---------------------------------------------------------------------------

  it("preloaded paid obligation short-circuits to already_paid without issuing any DB query", async () => {
    // When preloadedObligation.status === "paid" the function must return
    // immediately — no SELECT on credit_card_payment_obligations and no SELECT
    // on transactions. We verify by passing a ctx whose from() throws if called,
    // which would surface as a test error if any query were attempted.
    const paidObligation: import("./creditCardPayment.js").CreditCardObligation = {
      id: "obl-preloaded-paid",
      accountId: "acct-cc",
      statementDate: "2026-10-05",
      periodStart: "2026-09-06",
      periodEnd: "2026-10-04",
      statementBalanceMinor: 500000,
      paidMinor: 500000,
      adjustmentsMinor: 0,
      remainingMinor: 0,
      status: "paid",
      dueDate: "2026-10-05",
      minimumAmountDueMinor: null,
    };
    const ctx = {
      userId: "user-1",
      email: "t@example.com",
      supabase: {
        from: () => { throw new Error("DB should not be queried for a preloaded paid obligation"); },
      } as unknown,
      serviceRoleSupabase: {} as unknown,
    } as Parameters<typeof matchCreditCardPayment>[0];

    const result = await matchCreditCardPayment(ctx, paidObligation.id, paidObligation);
    expect(result.outcome).toBe("already_paid");
  });

  it("delegates to apply_payment_to_obligation RPC with correct obligation and transaction IDs (account-scoping enforced by SQL)", async () => {
    // The TypeScript layer delegates to an RPC that enforces account isolation
    // via a locked SELECT … WHERE account_id = v_obligation.account_id. We
    // verify the testable boundary: the RPC receives the exact IDs passed in,
    // and the right user_id. The SQL-level isolation is integration-tested
    // via the migration.
    const capturedRpcArgs: Record<string, unknown>[] = [];
    const ctx = {
      userId: "user-1",
      email: "t@example.com",
      supabase: {
        from: () => { throw new Error("from() must not be called — RPC path only"); },
        rpc: (_fn: string, args: Record<string, unknown>) => {
          capturedRpcArgs.push(args);
          return Promise.resolve({ data: { outcome: "unmatched", reason: "no-op mock" }, error: null });
        },
      } as unknown,
      serviceRoleSupabase: {} as unknown,
    } as Parameters<typeof applyPaymentToObligation>[0];

    await applyPaymentToObligation(ctx, "obl-card-a", "txn-any");

    expect(capturedRpcArgs).toHaveLength(1);
    expect(capturedRpcArgs[0]!.p_obligation_id).toBe("obl-card-a");
    expect(capturedRpcArgs[0]!.p_transaction_id).toBe("txn-any");
    expect(capturedRpcArgs[0]!.p_user_id).toBe("user-1");
  });
});

describe("applyPaymentToObligation - partial payment", () => {
  it("applies partial payment and computes correct remaining", async () => {
    const obligation = {
      id: "obl-partial",
      user_id: "user-1",
      account_id: "acct-cc",
      statement_date: "2026-09-05",
      period_start: "2026-08-06",
      period_end: "2026-09-05",
      statement_balance_minor: 2000000, // ₹20,000
      paid_minor: 0,
      status: "unpaid",
      due_date: "2026-09-25",
    };
    const transferTxn = {
      id: "txn-1",
      user_id: "user-1",
      account_id: "acct-cc",
      type: "transfer",
      amount_minor: 1000000, // ₹10,000 payment
      occurred_at: "2026-09-20",
      deleted_at: null,
    };
    const ctx = makeCtx("user-1", {
      "credit_card_payment_obligations": [obligation],
      "credit_card_payment_links": [],
      "transactions": [transferTxn],
    });
    const result = await applyPaymentToObligation(ctx, "obl-partial", "txn-1");
    expect(result.outcome).toBe("matched");
    expect(result.amountAppliedMinor).toBe(1000000);
    expect(result.remainingMinor).toBe(1000000); // ₹10,000 remaining
    expect(result.newStatus).toBe("partial");
  });

  it("marks obligation as paid when payment covers full amount", async () => {
    const obligation = {
      id: "obl-full",
      user_id: "user-1",
      account_id: "acct-cc",
      statement_date: "2026-09-05",
      period_start: "2026-08-06",
      period_end: "2026-09-05",
      statement_balance_minor: 1000000,
      paid_minor: 0,
      status: "unpaid",
      due_date: "2026-09-25",
    };
    const transferTxn = {
      id: "txn-full",
      user_id: "user-1",
      account_id: "acct-cc",
      type: "transfer",
      amount_minor: 1000000,
      occurred_at: "2026-09-20",
      deleted_at: null,
    };
    const ctx = makeCtx("user-1", {
      "credit_card_payment_obligations": [obligation],
      "credit_card_payment_links": [],
      "transactions": [transferTxn],
    });
    const result = await applyPaymentToObligation(ctx, "obl-full", "txn-full");
    expect(result.outcome).toBe("matched");
    expect(result.remainingMinor).toBe(0);
    expect(result.newStatus).toBe("paid");
  });

  it("does not apply the same transaction twice", async () => {
    const obligation = {
      id: "obl-dedup",
      user_id: "user-1",
      account_id: "acct-cc",
      statement_date: "2026-09-05",
      period_start: "2026-08-06",
      period_end: "2026-09-05",
      statement_balance_minor: 1000000,
      paid_minor: 500000,
      status: "partial",
      due_date: "2026-09-25",
    };
    const existingLink = {
      id: "link-1",
      obligation_id: "obl-dedup",
      transaction_id: "txn-existing",
      amount_applied_minor: 500000,
    };
    const transferTxn = {
      id: "txn-existing",
      user_id: "user-1",
      account_id: "acct-cc",
      type: "transfer",
      amount_minor: 500000,
      occurred_at: "2026-09-18",
      deleted_at: null,
    };
    const ctx = makeCtx("user-1", {
      "credit_card_payment_obligations": [obligation],
      "credit_card_payment_links": [existingLink],
      "transactions": [transferTxn],
    });
    const result = await applyPaymentToObligation(ctx, "obl-dedup", "txn-existing");
    expect(result.outcome).toBe("already_paid");
  });
});

/**
 * getCreditCardBillingStatus needs its own fake: it runs a transactions
 * SELECT that terminates in `.is("deleted_at", null)` (not `.maybeSingle()`
 * or `.single()` like the mocks above), plus a real insert/update-backed
 * obligations table so upsertCreditCardObligation's idempotency actually
 * exercises. Deliberately self-contained rather than extending makeCtx
 * above, to avoid changing behavior the existing suites depend on.
 */
function makeBillingStatusCtx(input: {
  userId?: string;
  /** Expense transactions — used by computeStatementBalanceForPeriod to build the bill amount. */
  transactions: Array<{ amount_minor: number; occurred_at: string; type?: string; deleted_at?: string | null }>;
  /** Transfer transactions for payment matching. Defaults to [] (no payment found). */
  payments?: Array<{ id?: string; amount_minor: number; occurred_at: string }>;
  existingObligation?: Record<string, unknown> | null;
}) {
  const userId = input.userId ?? "user-1";
  let obligation: Record<string, unknown> | null = input.existingObligation ?? null;
  let nextId = 1;

  return {
    userId,
    email: "t@example.com",
    supabase: {
      rpc: vi.fn().mockImplementation((fn: string, args: Record<string, unknown>) => {
        if (fn !== "upsert_cc_obligation") throw new Error(`makeBillingStatusCtx: unexpected RPC "${fn}"`);
        const row = obligation ?? { id: `obl-generated-${nextId++}`, paid_minor: 0, status: "unpaid" };
        const gross = Number(row.statement_balance_minor ?? args.p_statement_balance_minor);
        const paid = Number(row.paid_minor ?? 0);
        const remaining = Math.max(0, gross - paid);
        const status = remaining === 0 ? "paid" : paid > 0 ? "partial" : "unpaid";
        obligation = {
          ...row, account_id: args.p_account_id, statement_date: args.p_statement_date,
          period_start: args.p_period_start, period_end: args.p_period_end,
          statement_balance_minor: gross, paid_minor: paid, status, due_date: row.due_date ?? args.p_due_date,
        };
        return Promise.resolve({ data: {
          id: obligation.id, account_id: args.p_account_id, statement_date: args.p_statement_date,
          period_start: args.p_period_start, period_end: args.p_period_end,
          statement_balance_minor: gross, paid_minor: paid, remaining_minor: remaining,
          status, due_date: obligation.due_date, is_new: true,
        }, error: null });
      }),
      from: vi.fn().mockImplementation((table: string) => {
        if (table === "transactions") {
          // The 3rd eq call carries the `type` value. Two callers use different
          // subsequent chains:
          //   matchCreditCardPayment (type=transfer): .is(deleted_at).gte().lte()
          //   computeStatementBalanceForPeriod (type=expense): .gte().lte().is(deleted_at)
          // Route each to its own data set so they don't interfere.
          return {
            select: () => ({
              eq: () => ({              // user_id
                eq: () => ({           // account_id
                  eq: (_field: string, typeValue: unknown) => {
                    if (typeValue === "transfer") {
                      const rows = input.payments ?? [];
                      return {
                        is: () => ({ gte: () => ({ lte: () => Promise.resolve({ data: rows, error: null }) }) }),
                      };
                    }
                    if (typeValue === "income") {
                      return {
                        not: () => ({ gte: () => ({ lte: () => ({ is: () => Promise.resolve({ data: [], error: null }) }) }) }),
                      };
                    }
                    // expense / other — statement balance path
                    return {
                      is: () => ({
                        gte: () => ({ lte: () => ({ is: () => Promise.resolve({ data: input.transactions, error: null }) }) }),
                      }),
                    };
                  },
                }),
              }),
            }),
          };
        }
        if (table === "credit_card_payment_obligations") {
          return {
            select: () => ({
              eq: () => ({
                eq: () => ({
                  // getCreditCardObligation (2 eqs: id + user_id) — used when the
                  // caller doesn't supply a preloaded obligation (e.g. after a match).
                  maybeSingle: () => Promise.resolve({ data: obligation, error: null }),
                  // upsertCreditCardObligation / getActiveObligationForAccount use 3 eqs
                  eq: () => ({
                    maybeSingle: () => Promise.resolve({ data: obligation, error: null }),
                  }),
                }),
              }),
            }),
            insert: (row: Record<string, unknown>) => {
              if (obligation !== null) {
                // Simulate 23505 — obligation for this account+date already exists
                return {
                  select: () => ({
                    single: () =>
                      Promise.resolve({
                        data: null,
                        error: { code: "23505", message: "duplicate key value violates unique constraint" },
                      }),
                  }),
                };
              }
              const id = `obl-generated-${nextId++}`;
              obligation = { id, ...row };
              return {
                select: () => ({
                  single: () => Promise.resolve({ data: { id }, error: null }),
                }),
              };
            },
            update: (patch: Record<string, unknown>) => ({
              eq: () => {
                obligation = { ...obligation, ...patch };
                return Promise.resolve({ error: null });
              },
            }),
          };
        }
        if (table === "credit_card_payment_links") {
          // matchCreditCardPayment queries links to exclude already-applied transactions.
          // For billing-status tests there are no prior payments unless explicitly set.
          // The query uses .in().is() since the double-allocation fix.
          const p = Promise.resolve({ data: [], error: null });
          const chain: Record<string, unknown> = {
            select: () => chain, eq: () => chain, in: () => chain, is: () => chain,
            then: p.then.bind(p), catch: p.catch.bind(p), finally: p.finally.bind(p),
          };
          return chain;
        }
        if (table === "cc_reconciliation_adjustments" || table === "cc_statement_credit_applications") {
          const p = Promise.resolve({ data: [], error: null });
          const chain: Record<string, unknown> = { select: () => chain, eq: () => chain, is: () => chain, in: () => chain, then: p.then.bind(p), catch: p.catch.bind(p), finally: p.finally.bind(p) };
          return chain;
        }
        throw new Error(`makeBillingStatusCtx: unexpected table "${table}"`);
      }),
    } as unknown,
    serviceRoleSupabase: {} as unknown,
  } as Parameters<typeof getCreditCardBillingStatus>[0];
}

describe("getCreditCardBillingStatus -- statement and payment dates", () => {

  it("returns null when the card has no bill due day (payment_due_day) configured", async () => {
    const ctx = makeBillingStatusCtx({ transactions: [] });
    const result = await getCreditCardBillingStatus(
      ctx,
      { id: "acct-1", statement_close_day: 20, payment_due_day: null },
      "2026-10-10",
    );
    expect(result).toBeNull();
  });

  it("uses statement_close_day as the cutoff when configured", async () => {
    const ctx = makeBillingStatusCtx({ transactions: [] });
    const result = await getCreditCardBillingStatus(
      ctx,
      { id: "acct-1", statement_close_day: 20, payment_due_day: 5 },
      "2026-10-10",
    );
    expect(result).not.toBeNull();
    expect(result!.snapshot.mostRecentClosedCycle.cycleEnd).toBe("2026-09-20");
    expect(result!.snapshot.mostRecentClosedCycle.dueDate).toBe("2026-10-05");
    expect(result!.snapshot.openCycle.cycleEnd).toBe("2026-10-20");
  });

  it("freezes the just-closed bill from its own cycle's transactions (acceptance example: four in-cycle txns = ₹60k)", async () => {
    // Cycle for the 05 Oct bill: [05 Sep, 05 Oct). The four in-cycle
    // transactions sum to ₹60k. The 06 Oct ₹5k txn belongs to the NEXT
    // cycle and is covered by the boundary tests in creditCardBilling.test
    // (the mock here doesn't actually filter by date, so only the in-cycle
    // txns are fed in; see makeBillingStatusCtx's note on the fake chain).
    const ctx = makeBillingStatusCtx({
      transactions: [
        { amount_minor: 2000000, occurred_at: "2026-09-10T00:00:00Z" }, // ₹20k
        { amount_minor: 1500000, occurred_at: "2026-09-18T00:00:00Z" }, // ₹15k
        { amount_minor: 1000000, occurred_at: "2026-09-25T00:00:00Z" }, // ₹10k
        { amount_minor: 1500000, occurred_at: "2026-10-02T00:00:00Z" }, // ₹15k
      ],
    });
    const result = await getCreditCardBillingStatus(
      ctx,
      { id: "acct-1", statement_close_day: null, payment_due_day: 5 },
      "2026-10-07", // two days after the Oct 5 bill closed
    );
    expect(result).not.toBeNull();
    expect(result!.statementBalanceMinor).toBe(6000000); // ₹60,000
    expect(result!.snapshot.mostRecentClosedCycle.dueDate).toBe("2026-10-05");
    expect(result!.snapshot.openCycle.cycleStart).toBe("2026-10-05");
    expect(result!.snapshot.openCycle.cycleEnd).toBe("2026-11-05");
    expect(result!.obligation.remainingMinor).toBe(6000000);
    expect(result!.paymentStatus).toBe("overdue"); // today > bill due date → overdue
  });

  it("marks the obligation paid once a matching payment has been applied, and payment status follows suit", async () => {
    const ctx = makeBillingStatusCtx({
      transactions: [
        { amount_minor: 1000000, occurred_at: "2026-09-10T00:00:00Z" },
        { amount_minor: 1000000, occurred_at: "2026-09-18T00:00:00Z" },
      ],
      existingObligation: {
        id: "obl-1",
        account_id: "acct-1",
        statement_date: "2026-10-05",
        period_start: "2026-09-05",
        period_end: "2026-10-04",
        statement_balance_minor: 2000000,
        paid_minor: 2000000,
        status: "paid",
        due_date: "2026-10-05",
        created_at: "2026-10-05T00:00:00Z",
      },
    });
    const result = await getCreditCardBillingStatus(
      ctx,
      { id: "acct-1", statement_close_day: null, payment_due_day: 5 },
      "2026-10-07",
    );
    expect(result!.obligation.status).toBe("paid");
    expect(result!.obligation.remainingMinor).toBe(0);
    expect(result!.paymentStatus).toBe("paid");
  });

  it("reports overdue once today is past the bill due date and the bill remains unpaid", async () => {
    const ctx = makeBillingStatusCtx({
      transactions: [{ amount_minor: 2000000, occurred_at: "2026-09-15T00:00:00Z" }],
    });
    const result = await getCreditCardBillingStatus(
      ctx,
      { id: "acct-1", statement_close_day: null, payment_due_day: 5 },
      "2026-10-10", // 5 days after the 05 Oct bill
    );
    expect(result!.paymentStatus).toBe("overdue");
  });

  it("a brand new card with zero closed-cycle activity reports paid (nothing owed) rather than a fabricated balance", async () => {
    const ctx = makeBillingStatusCtx({ transactions: [] });
    const result = await getCreditCardBillingStatus(
      ctx,
      { id: "acct-1", statement_close_day: null, payment_due_day: 5 },
      "2026-09-10",
    );
    expect(result!.statementBalanceMinor).toBe(0);
    expect(result!.paymentStatus).toBe("paid");
  });
});

// ---------------------------------------------------------------------------
// batchListCardStatements
// ---------------------------------------------------------------------------

type ObligationRow = {
  id: string;
  account_id: string;
  statement_date: string;
  period_start: string;
  period_end: string;
  statement_balance_minor: number;
  paid_minor: number;
  status: string;
  due_date: string | null;
};

function makeBatchCtx(userId: string, rows: ObligationRow[]) {
  // Builds a minimal Supabase mock that responds to the exact chain used by
  // batchListCardStatements: .from().select().eq().in().order()
  let capturedAccountIds: string[] = [];

  const chain = {
    select: vi.fn().mockReturnThis(),
    eq: vi.fn().mockReturnThis(),
    is: vi.fn().mockReturnThis(),
    in: vi.fn().mockImplementation((_field: string, ids: string[]) => {
      capturedAccountIds = ids;
      return chain;
    }),
    order: vi.fn().mockImplementation(() => {
      const filtered = rows
        .filter((r) => capturedAccountIds.includes(r.account_id))
        .sort((a, b) => b.statement_date.localeCompare(a.statement_date));
      return Promise.resolve({ data: filtered, error: null });
    }),
  };

  return {
    userId,
    email: "test@example.com",
    supabase: {
      from: vi.fn().mockReturnValue(chain),
    } as unknown,
    serviceRoleSupabase: {} as unknown,
  } as Parameters<typeof batchListCardStatements>[0];
}

describe("batchListCardStatements", () => {
  it("returns an empty Map immediately when accountIds is empty (no DB query)", async () => {
    const fromSpy = vi.fn();
    const ctx = {
      userId: "u1",
      email: "test@example.com",
      supabase: { from: fromSpy } as unknown,
      serviceRoleSupabase: {} as unknown,
    } as Parameters<typeof batchListCardStatements>[0];

    const result = await batchListCardStatements(ctx, []);
    expect(result.size).toBe(0);
    expect(fromSpy).not.toHaveBeenCalled();
  });

  it("returns an empty array for an account that has no obligations", async () => {
    const ctx = makeBatchCtx("u1", []);
    const result = await batchListCardStatements(ctx, ["acct-A"]);
    expect(result.has("acct-A")).toBe(true);
    expect(result.get("acct-A")).toEqual([]);
  });

  it("returns obligations for a single account sorted newest-first", async () => {
    const rows: ObligationRow[] = [
      {
        id: "obl-1", account_id: "acct-A", statement_date: "2026-09-05",
        period_start: "2026-08-06", period_end: "2026-09-04",
        statement_balance_minor: 100000, paid_minor: 0,
        status: "unpaid", due_date: "2026-09-25",
      },
      {
        id: "obl-2", account_id: "acct-A", statement_date: "2026-10-05",
        period_start: "2026-09-06", period_end: "2026-10-04",
        statement_balance_minor: 200000, paid_minor: 200000,
        status: "paid", due_date: "2026-10-25",
      },
    ];
    const ctx = makeBatchCtx("u1", rows);
    const result = await batchListCardStatements(ctx, ["acct-A"]);

    const obligations = result.get("acct-A")!;
    expect(obligations).toHaveLength(2);
    // Newest-first: Oct before Sep
    expect(obligations[0]!.statementDate).toBe("2026-10-05");
    expect(obligations[1]!.statementDate).toBe("2026-09-05");
  });

  it("groups obligations by account when multiple accounts are queried", async () => {
    const rows: ObligationRow[] = [
      {
        id: "obl-A1", account_id: "acct-A", statement_date: "2026-10-05",
        period_start: "2026-09-06", period_end: "2026-10-04",
        statement_balance_minor: 100000, paid_minor: 0,
        status: "unpaid", due_date: "2026-10-25",
      },
      {
        id: "obl-B1", account_id: "acct-B", statement_date: "2026-10-15",
        period_start: "2026-09-16", period_end: "2026-10-14",
        statement_balance_minor: 50000, paid_minor: 50000,
        status: "paid", due_date: "2026-11-05",
      },
      {
        id: "obl-B2", account_id: "acct-B", statement_date: "2026-09-15",
        period_start: "2026-08-16", period_end: "2026-09-14",
        statement_balance_minor: 30000, paid_minor: 30000,
        status: "paid", due_date: "2026-10-05",
      },
    ];
    const ctx = makeBatchCtx("u1", rows);
    const result = await batchListCardStatements(ctx, ["acct-A", "acct-B"]);

    expect(result.get("acct-A")).toHaveLength(1);
    expect(result.get("acct-A")![0]!.id).toBe("obl-A1");

    const bObligs = result.get("acct-B")!;
    expect(bObligs).toHaveLength(2);
    // Newest-first for acct-B
    expect(bObligs[0]!.statementDate).toBe("2026-10-15");
    expect(bObligs[1]!.statementDate).toBe("2026-09-15");
  });

  it("computes remainingMinor correctly (statementBalance - paidMinor, clamped to 0)", async () => {
    const rows: ObligationRow[] = [
      {
        id: "obl-1", account_id: "acct-A", statement_date: "2026-10-05",
        period_start: "2026-09-06", period_end: "2026-10-04",
        statement_balance_minor: 300000, paid_minor: 100000,
        status: "partial", due_date: "2026-10-25",
      },
    ];
    const ctx = makeBatchCtx("u1", rows);
    const result = await batchListCardStatements(ctx, ["acct-A"]);
    const obl = result.get("acct-A")![0]!;
    expect(obl.remainingMinor).toBe(200000);
    expect(obl.paidMinor).toBe(100000);
    expect(obl.statementBalanceMinor).toBe(300000);
  });

  it("clamps remainingMinor to 0 when paidMinor exceeds statementBalance", async () => {
    const rows: ObligationRow[] = [
      {
        id: "obl-1", account_id: "acct-A", statement_date: "2026-10-05",
        period_start: "2026-09-06", period_end: "2026-10-04",
        statement_balance_minor: 100000, paid_minor: 120000,
        status: "paid", due_date: "2026-10-25",
      },
    ];
    const ctx = makeBatchCtx("u1", rows);
    const result = await batchListCardStatements(ctx, ["acct-A"]);
    expect(result.get("acct-A")![0]!.remainingMinor).toBe(0);
  });

  it("silently ignores rows whose account_id is not in the input list (authorization guard)", async () => {
    // Simulate a hypothetical case where the DB returns a row for a different
    // account (should not happen given user_id + IN filter, but defensively handled).
    const rows: ObligationRow[] = [
      {
        id: "obl-other", account_id: "acct-OTHER",
        statement_date: "2026-10-05", period_start: "2026-09-06",
        period_end: "2026-10-04", statement_balance_minor: 500000,
        paid_minor: 0, status: "unpaid", due_date: "2026-10-25",
      },
    ];
    // The mock returns this row despite the IN filter (simulating a bypass).
    // The in() mock here uses a custom implementation:
    const chain = {
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      is: vi.fn().mockReturnThis(),
      in: vi.fn().mockReturnThis(),
      order: vi.fn().mockResolvedValue({ data: rows, error: null }),
    };
    const ctx = {
      userId: "u1",
      email: "test@example.com",
      supabase: { from: vi.fn().mockReturnValue(chain) } as unknown,
      serviceRoleSupabase: {} as unknown,
    } as Parameters<typeof batchListCardStatements>[0];

    const result = await batchListCardStatements(ctx, ["acct-A"]);
    // acct-A was requested; acct-OTHER was not. The other-account row is ignored.
    expect(result.get("acct-A")).toEqual([]);
    expect(result.has("acct-OTHER")).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Phase 7E — External settlement idempotency regression tests
// ---------------------------------------------------------------------------

describe("markObligationPaidExternally — regression scenarios", () => {
  function makeExternalSettlementCtx(opts: {
    userId?: string;
    statementBalanceMinor: number;
    paidMinor: number;
    status?: string;
    existingAdjustments?: number;
    obligationId?: string;
  }) {
    const userId = opts.userId ?? "user-1";
    const oblId = opts.obligationId ?? "obl-1";
    const db: Record<string, unknown[]> = {
      "credit_card_payment_obligations": [{
        id: oblId,
        user_id: userId,
        account_id: "acct-1",
        statement_date: "2026-10-05",
        period_start: "2026-09-05",
        period_end: "2026-10-04",
        statement_balance_minor: opts.statementBalanceMinor,
        paid_minor: opts.paidMinor,
        status: opts.status ?? "unpaid",
        due_date: "2026-10-25",
      }],
      "cc_reconciliation_adjustments": opts.existingAdjustments != null
        ? [{
            id: "adj-pre",
            user_id: userId,
            account_id: "acct-1",
            obligation_id: oblId,
            amount_minor: opts.existingAdjustments,
            adjustment_type: "balance_correction",
            source_evidence: "user_confirmed",
          }]
        : [],
    };
    return { ctx: makeCtx(userId, db), db, oblId, userId };
  }

  it("T1 – full external settlement: ok:true and one adjustment inserted", async () => {
    const { ctx, db, oblId, userId } = makeExternalSettlementCtx({
      statementBalanceMinor: 100000, paidMinor: 0,
    });
    const result = await markObligationPaidExternally(ctx, oblId);
    expect(result.ok).toBe(true);
    const adjs = db["cc_reconciliation_adjustments"]!.filter(
      (r) => (r as Record<string, unknown>).obligation_id === oblId,
    );
    expect(adjs).toHaveLength(1);
    expect((adjs[0]! as Record<string, unknown>).amount_minor).toBe(100000);
  });

  it("T2 – idempotency: calling twice inserts only one adjustment", async () => {
    const { ctx, db, oblId } = makeExternalSettlementCtx({
      statementBalanceMinor: 100000, paidMinor: 0,
    });
    await markObligationPaidExternally(ctx, oblId);
    const result2 = await markObligationPaidExternally(ctx, oblId);
    expect(result2.ok).toBe(true);
    const adjs = db["cc_reconciliation_adjustments"]!.filter(
      (r) => (r as Record<string, unknown>).obligation_id === oblId,
    );
    expect(adjs).toHaveLength(1);
  });

  it("T3 – partial cash payment + external settlement: adjustment covers only remaining", async () => {
    const { ctx, db, oblId } = makeExternalSettlementCtx({
      statementBalanceMinor: 100000, paidMinor: 50000, status: "partial",
    });
    const result = await markObligationPaidExternally(ctx, oblId);
    expect(result.ok).toBe(true);
    const adjs = db["cc_reconciliation_adjustments"]!.filter(
      (r) => (r as Record<string, unknown>).obligation_id === oblId,
    );
    expect(adjs).toHaveLength(1);
    expect((adjs[0]! as Record<string, unknown>).amount_minor).toBe(50000);
  });

  it("T4 – already fully covered by prior adjustment: no new adjustment, ok:true", async () => {
    const { ctx, db, oblId } = makeExternalSettlementCtx({
      statementBalanceMinor: 100000, paidMinor: 0, existingAdjustments: 100000,
    });
    const result = await markObligationPaidExternally(ctx, oblId);
    expect(result.ok).toBe(true);
    const adjs = db["cc_reconciliation_adjustments"]!.filter(
      (r) => (r as Record<string, unknown>).obligation_id === oblId,
    );
    expect(adjs).toHaveLength(1); // the pre-existing one only
  });

  it("T5 – obligation not found: ok:false with reason", async () => {
    const { ctx } = makeExternalSettlementCtx({
      statementBalanceMinor: 100000, paidMinor: 0,
    });
    const result = await markObligationPaidExternally(ctx, "nonexistent-obl");
    expect(result.ok).toBe(false);
    expect(result.reason).toBeTruthy();
  });

  it("T6 – status=paid: ok:true immediately without inserting", async () => {
    const { ctx, db, oblId } = makeExternalSettlementCtx({
      statementBalanceMinor: 100000, paidMinor: 100000, status: "paid",
    });
    const result = await markObligationPaidExternally(ctx, oblId);
    expect(result.ok).toBe(true);
    expect(db["cc_reconciliation_adjustments"]).toHaveLength(0);
  });

  it("T7 – getCreditCardObligation returns corrected remainingMinor after adjustment", async () => {
    const { ctx, oblId, userId } = makeExternalSettlementCtx({
      statementBalanceMinor: 100000, paidMinor: 0,
    });
    await markObligationPaidExternally(ctx, oblId);
    const obl = await getCreditCardObligation(ctx, oblId);
    expect(obl).not.toBeNull();
    expect(obl!.adjustmentsMinor).toBe(100000);
    expect(obl!.remainingMinor).toBe(0);
  });

  it("T8 – mixed cash+external: getCreditCardObligation remainingMinor accounts for both", async () => {
    const { ctx, oblId } = makeExternalSettlementCtx({
      statementBalanceMinor: 100000, paidMinor: 40000, status: "partial",
    });
    await markObligationPaidExternally(ctx, oblId);
    const obl = await getCreditCardObligation(ctx, oblId);
    expect(obl).not.toBeNull();
    expect(obl!.paidMinor).toBe(40000);
    expect(obl!.adjustmentsMinor).toBe(60000);
    expect(obl!.remainingMinor).toBe(0);
  });
});

// ── Regression tests for P0 incident: Nov 2026 IDFC billing bug ──────────────
//
// Root cause: upsertCreditCardObligation updated statement_balance_minor on
// fully-paid obligations when billing config changed (two-date model), and
// matchCreditCardPayment only checked the CURRENT obligation's links — both
// caused artificial overdue amounts on already-paid billing cycles.
describe("P0 regression: upsertCreditCardObligation does not create debt on paid obligations", () => {
  it("preserves statement_balance and paid status when called with higher balance on a paid obligation", async () => {
    // Replicates e6a50cf1: force_mark_paid at ₹20,337.92; billing config
    // change causes recompute to ₹33,235.64 — should NOT show ₹12,897.72 overdue.
    const existing = {
      id: "obl-force-paid",
      user_id: "user-1",
      account_id: "acct-idfc",
      statement_date: "2026-10-20",
      period_start: "2026-09-20",
      period_end: "2026-10-19",
      statement_balance_minor: 2033792,
      paid_minor: 2033792,
      status: "paid",
      due_date: "2026-11-05",
      original_statement_balance_minor: null,
    };
    const ctx = makeCtx("user-1", {
      "credit_card_payment_obligations": [existing],
      "cc_reconciliation_adjustments": [],
    });

    // Simulate billing config change: recomputed balance is now higher
    const result = await upsertCreditCardObligation(ctx, {
      accountId: "acct-idfc",
      statementDate: "2026-10-20",
      periodStart: "2026-09-20",
      periodEnd: "2026-10-19",
      statementBalanceMinor: 3323564,  // ₹33,235.64 — higher than paid_minor
      dueDate: "2026-11-05",
    });

    // Must NOT create artificial debt
    expect(result.statementBalanceMinor).toBe(2033792);
    expect(result.paidMinor).toBe(2033792);
    expect(result.remainingMinor).toBe(0);
    expect(result.status).toBe("paid");
  });

  it("still updates balance on a partial (not yet fully paid) obligation", async () => {
    const existing = {
      id: "obl-partial",
      user_id: "user-1",
      account_id: "acct-idfc",
      statement_date: "2026-11-05",
      period_start: "2026-10-05",
      period_end: "2026-11-04",
      statement_balance_minor: 1673957,
      paid_minor: 1673957,
      status: "partial",  // partial — not yet 'paid'
      due_date: "2026-11-05",
      original_statement_balance_minor: null,
    };
    const ctx = makeCtx("user-1", {
      "credit_card_payment_obligations": [existing],
      "cc_reconciliation_adjustments": [],
    });

    const result = await upsertCreditCardObligation(ctx, {
      accountId: "acct-idfc",
      statementDate: "2026-11-05",
      periodStart: "2026-10-05",
      periodEnd: "2026-11-04",
      statementBalanceMinor: 1694957,  // ₹16,949.57 — updated with new spending
      dueDate: "2026-11-05",
    });

    // Partial obligation SHOULD reflect updated balance and remaining
    expect(result.statementBalanceMinor).toBe(1694957);
    expect(result.remainingMinor).toBe(21000);  // ₹210 remaining
    expect(result.status).toBe("partial");
  });
});

describe("P0 regression: matchCreditCardPayment prevents double-allocation across obligations", () => {
  it("returns unmatched when candidate transaction is already linked to another obligation", async () => {
    // Replicates scenario: ₹17,199.59 payment already applied to f2ef0a3a;
    // matchCreditCardPayment for e6a50cf1 must NOT apply it again.
    const obligationA = {
      id: "obl-e6a50cf1",
      user_id: "user-1",
      account_id: "acct-idfc",
      statement_date: "2026-10-20",
      period_start: "2026-09-20",
      period_end: "2026-10-19",
      statement_balance_minor: 3323564,
      paid_minor: 2033792,
      status: "partial",
      due_date: "2026-11-05",
      original_statement_balance_minor: null,
    };
    const paymentTransaction = {
      id: "txn-payment",
      user_id: "user-1",
      account_id: "acct-idfc",
      type: "transfer",
      amount_minor: 1719959,  // ₹17,199.59
      occurred_at: "2026-11-01T18:30:00+00:00",
      deleted_at: null,
    };
    // This link shows the payment was already applied to obligation B
    const existingLink = {
      id: "link-on-obl-b",
      user_id: "user-1",
      obligation_id: "obl-f2ef0a3a",
      transaction_id: "txn-payment",
      amount_applied_minor: 1673957,
      reversed_at: null,
    };

    // Custom ctx: credit_card_payment_links query via .in() must return existingLink
    const db: Record<string, unknown[]> = {
      "credit_card_payment_obligations": [obligationA],
      "transactions": [paymentTransaction],
      "credit_card_payment_links": [existingLink],
      "cc_reconciliation_adjustments": [],
    };
    const ctx = makeCtx("user-1", db);

    // Patch the from() mock so the payment_links .in() query resolves to { data: [existingLink] }
    const originalFrom = (ctx.supabase as unknown as { from: ReturnType<typeof vi.fn> }).from;
    (ctx.supabase as unknown as { from: ReturnType<typeof vi.fn> }).from = vi.fn().mockImplementation((name: string) => {
      if (name === "credit_card_payment_links") {
        const chain: Record<string, unknown> = {};
        const mockSelect = vi.fn().mockReturnValue(chain);
        const mockIn = vi.fn().mockReturnValue(chain);
        const mockIs = vi.fn().mockReturnValue(chain);
        chain.select = mockSelect;
        chain.in = mockIn;
        chain.is = mockIs;
        chain.eq = vi.fn().mockReturnValue(chain);
        // Make chain thenable: resolves to all links for the account
        const p = Promise.resolve({ data: db["credit_card_payment_links"] as unknown, error: null });
        (chain as Record<string, unknown>).then = p.then.bind(p);
        (chain as Record<string, unknown>).catch = p.catch.bind(p);
        (chain as Record<string, unknown>).finally = p.finally.bind(p);
        return chain;
      }
      return originalFrom(name);
    });

    const result = await matchCreditCardPayment(ctx, "obl-e6a50cf1");
    expect(result.outcome).toBe("unmatched");
  });
});

// ── Minimum amount due (MAD) ──────────────────────────────────────────────────

describe("setObligationMinimumAmountDue", () => {
  it("calls update with the given minor value", async () => {
    const updateMock = vi.fn().mockReturnValue({
      eq: vi.fn().mockReturnValue({
        eq: vi.fn().mockResolvedValue({ error: null }),
      }),
    });
    const ctx = {
      userId: "user-1",
      email: "test@example.com",
      supabase: { from: vi.fn().mockReturnValue({ update: updateMock }) },
    } as unknown as Parameters<typeof setObligationMinimumAmountDue>[0];

    await setObligationMinimumAmountDue(ctx, "obl-1", 25_000);

    expect(updateMock).toHaveBeenCalledWith(
      expect.objectContaining({ minimum_amount_due_minor: 25_000 }),
    );
  });

  it("accepts null to clear a previously stored MAD", async () => {
    const updateMock = vi.fn().mockReturnValue({
      eq: vi.fn().mockReturnValue({
        eq: vi.fn().mockResolvedValue({ error: null }),
      }),
    });
    const ctx = {
      userId: "user-1",
      email: "test@example.com",
      supabase: { from: vi.fn().mockReturnValue({ update: updateMock }) },
    } as unknown as Parameters<typeof setObligationMinimumAmountDue>[0];

    await setObligationMinimumAmountDue(ctx, "obl-1", null);

    expect(updateMock).toHaveBeenCalledWith(
      expect.objectContaining({ minimum_amount_due_minor: null }),
    );
  });

  it("throws when update errors", async () => {
    const ctx = {
      userId: "user-1",
      email: "test@example.com",
      supabase: {
        from: vi.fn().mockReturnValue({
          update: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              eq: vi.fn().mockResolvedValue({ error: { message: "not found" } }),
            }),
          }),
        }),
      },
    } as unknown as Parameters<typeof setObligationMinimumAmountDue>[0];

    await expect(setObligationMinimumAmountDue(ctx, "obl-bad", 1_000)).rejects.toThrow(
      "set_minimum_amount_due_failed",
    );
  });
});

describe("CreditCardObligation.minimumAmountDueMinor", () => {
  it("is included in getCreditCardObligation result, defaulting to null when absent from DB", async () => {
    const oblRow = {
      id: "obl-1",
      account_id: "acc-1",
      statement_date: "2026-11-20",
      period_start: "2026-10-20",
      period_end: "2026-11-19",
      statement_balance_minor: 100_000,
      paid_minor: 0,
      status: "unpaid",
      due_date: "2026-12-05",
      minimum_amount_due_minor: null,
      created_at: "2026-11-20T00:00:00Z",
    };
    const ctx = {
      userId: "user-1",
      email: "test@example.com",
      supabase: {
        from: vi.fn().mockImplementation((name: string) => {
          if (name === "credit_card_payment_obligations") {
            return {
              select: vi.fn().mockReturnThis(),
              eq:     vi.fn().mockReturnThis(),
              maybeSingle: vi.fn().mockResolvedValue({ data: oblRow, error: null }),
            };
          }
          // adjustments / credits: empty
          const p = Promise.resolve({ data: [], error: null });
          const c: Record<string, unknown> = { select: () => c, eq: () => c, is: () => c, in: () => c };
          c.then = p.then.bind(p);
          c.catch = p.catch.bind(p);
          c.finally = p.finally.bind(p);
          return c;
        }),
      },
    } as unknown as Parameters<typeof getCreditCardObligation>[0];

    const result = await getCreditCardObligation(ctx, "obl-1");
    expect(result).not.toBeNull();
    expect(result!.minimumAmountDueMinor).toBeNull();
  });

  it("surfaces MAD value when present in DB row", async () => {
    const oblRow = {
      id: "obl-2",
      account_id: "acc-1",
      statement_date: "2026-11-20",
      period_start: "2026-10-20",
      period_end: "2026-11-19",
      statement_balance_minor: 500_000,
      paid_minor: 0,
      status: "unpaid",
      due_date: "2026-12-05",
      minimum_amount_due_minor: 50_000,
      created_at: "2026-11-20T00:00:00Z",
    };
    const ctx = {
      userId: "user-1",
      email: "test@example.com",
      supabase: {
        from: vi.fn().mockImplementation((name: string) => {
          if (name === "credit_card_payment_obligations") {
            return {
              select: vi.fn().mockReturnThis(),
              eq:     vi.fn().mockReturnThis(),
              maybeSingle: vi.fn().mockResolvedValue({ data: oblRow, error: null }),
            };
          }
          const p = Promise.resolve({ data: [], error: null });
          const c: Record<string, unknown> = { select: () => c, eq: () => c, is: () => c, in: () => c };
          c.then = p.then.bind(p);
          c.catch = p.catch.bind(p);
          c.finally = p.finally.bind(p);
          return c;
        }),
      },
    } as unknown as Parameters<typeof getCreditCardObligation>[0];

    const result = await getCreditCardObligation(ctx, "obl-2");
    expect(result).not.toBeNull();
    expect(result!.minimumAmountDueMinor).toBe(50_000); // ₹500 in paise
  });
});

describe("materializeCreditCardStatements", () => {
  it("prepares closed cycles idempotently without creating obligations or snapshots", async () => {
    const preparedDates: string[] = [];
    const ctx = {
      userId: "user-1",
      email: "test@example.com",
      supabase: {
        rpc: vi.fn(async (name: string, args: Record<string, unknown>) => {
          if (name === "prepare_credit_card_statement") {
            preparedDates.push(String(args.p_statement_date));
            return { data: { status: "review", created: true }, error: null };
          }
          throw new Error(`unexpected RPC ${name}`);
        }),
      },
    } as unknown as Parameters<typeof materializeCreditCardStatements>[0];

    const card = {
      id: "acct-cc",
      created_at: "2026-09-01T00:00:00Z",
      statement_close_day: 20,
      payment_due_day: 5,
      due_date_relationship: "following_month" as const,
    };

    expect(await materializeCreditCardStatements(ctx, card, "2026-12-12")).toBe(3);
    expect(preparedDates).toEqual(["2026-09-20", "2026-10-20", "2026-11-20"]);
    expect(ctx.supabase.rpc).toHaveBeenCalledTimes(3);
    for (const [, args] of vi.mocked(ctx.supabase.rpc).mock.calls) {
      expect((args as { p_due_review_dates?: unknown } | undefined)?.p_due_review_dates).toEqual([]);
    }
  });
});
