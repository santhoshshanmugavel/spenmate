import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { reserveForOccurrence } from "@spencare/domain-application";
import { registerWriteTools } from "../src/tools/writeTools.js";
import { admin, approveInWeb, approveOrThrow, connect, createTestUser, rows, type McpConnection, type TestUser } from "./harness.js";
import { seed } from "./fixtures.js";

/**
 * Every propose tool in writeTools.ts, end to end against the real database:
 * propose over MCP, approve (web page or client elicitation), then read back
 * what actually changed.
 */
type Mode = "web" | "chat";

const covered = new Set<string>();
const NOW = "2026-12-20T10:30:00+05:30";

// The machine and local stack are heavily loaded; individual statements are slow.
describe.each<Mode>(["web", "chat"])("propose tools, %s approval", { timeout: 300_000 }, (mode) => {
  let user: TestUser;
  let mcp: McpConnection;
  let prompts = 0;

  beforeAll(async () => {
    // A loaded local auth service can time out; setup is retried, assertions never are.
    for (let attempt = 1; !user; attempt += 1) {
      try {
        user = await createTestUser();
      } catch (error) {
        if (attempt === 5) throw error;
      }
    }
    mcp = await connect(
      user,
      mode === "chat"
        ? { elicitation: { answer: () => { prompts += 1; return { action: "accept", content: { approve: true } }; } } }
        : {},
    );
  });

  const propose = (name: string, args: Record<string, unknown>) => {
    covered.add(name);
    return mcp.propose(name, args);
  };

  const approve = async (id: string) => {
    if (mode === "web") {
      await approveOrThrow(user, id);
    } else {
      const before = prompts;
      const reply = await mcp.call("confirmMcpAction", { confirmationId: id });
      if (reply.isError || reply.data?.executed !== true) throw new Error(`in-chat approval failed: ${JSON.stringify(reply.data)}`);
      expect(prompts).toBe(before + 1);
    }
    const [proposal] = await rows("pending_confirmations", { id });
    expect(proposal.status).toBe("confirmed");
  };

  const run = async (name: string, args: Record<string, unknown>) => approve(await propose(name, args));

  /** A change the server must refuse, at proposal or at approval, leaving the proposal unexecuted. */
  const refused = async (name: string, args: Record<string, unknown>, reason: RegExp) => {
    const reply = await mcp.call(name, args);
    if (reply.isError) {
      // A timeout or crash is not a refusal.
      expect(reply.data.code).not.toBe("INTERNAL_ERROR");
      return;
    }
    const id = reply.data.confirmationId as string;
    if (mode === "web") {
      const result = await approveInWeb(user, id);
      expect(result.ok ? "approved" : result.error.message).toMatch(reason);
    } else {
      const confirm = await mcp.call("confirmMcpAction", { confirmationId: id });
      expect(confirm.data?.executed).not.toBe(true);
    }
    const [proposal] = await rows("pending_confirmations", { id });
    expect(proposal.status).not.toBe("confirmed");
  };

  // ── seeds ──
  const account = async (values: Record<string, unknown>) =>
    (await seed("accounts", { user_id: user.userId, currency: "INR", name: `Acc ${randomUUID().slice(0, 8)}`, ...values })).id as string;
  const bank = (balance = 10_000_000) => account({ type: "bank", balance_minor: balance, institution: "HDFC Bank", last4: "1111" });
  const card = (used = 0) =>
    account({ type: "credit_card", credit_limit_minor: 20_000_000, credit_used_minor: used, institution: "IDFC FIRST Bank", last4: "4242", card_network: "rupay" });
  const category = async () => (await seed("categories", { user_id: user.userId, name: `Cat ${randomUUID().slice(0, 8)}` })).id as string;
  const goal = async (funding: string, values: Record<string, unknown> = {}) =>
    (await seed("goals", { user_id: user.userId, name: `Goal ${randomUUID().slice(0, 8)}`, target_amount_minor: 5_000_000, funding_account_id: funding, ...values })).id as string;

  const row = async (table: string, id: string) => (await rows(table, { id }))[0];
  const balance = async (id: string) => Number((await row("accounts", id)).balance_minor);
  const creditUsed = async (id: string) => Number((await row("accounts", id)).credit_used_minor);
  const live = async (filter: Record<string, unknown>) => (await rows("transactions", { user_id: user.userId, ...filter })).filter((t) => !t.deleted_at);

  // ── transactions ──
  describe("transactions", () => {
    it("proposeAddExpense, proposeUpdateTransaction and proposeDeleteTransaction move the balance exactly", async () => {
      const a = await bank();
      const c = await category();
      await run("proposeAddExpense", { kind: "expense", accountId: a, categoryId: c, amountMinor: 12345, merchant: "Cafe", itemName: "Lunch", occurredAt: NOW });
      const [txn] = await live({ account_id: a });
      expect(txn).toMatchObject({ type: "expense", category_id: c, merchant: "Cafe", item_name: "Lunch", transfer_pair_id: null, creation_source: "mcp" });
      expect(Number(txn.amount_minor)).toBe(12345);
      expect(await balance(a)).toBe(10_000_000 - 12345);

      await run("proposeUpdateTransaction", { transactionId: txn.id, amountMinor: 20000 });
      const updated = await row("transactions", txn.id);
      expect(Number(updated.amount_minor)).toBe(20000);
      expect(updated).toMatchObject({ merchant: "Cafe", item_name: "Lunch", category_id: c, occurred_at: txn.occurred_at });
      expect(await balance(a)).toBe(10_000_000 - 20000);

      await run("proposeDeleteTransaction", { transactionId: txn.id });
      expect((await row("transactions", txn.id)).deleted_at).not.toBeNull();
      expect(await balance(a)).toBe(10_000_000);
    });

    it("proposeAddIncome credits the account", async () => {
      const a = await bank();
      const c = await category();
      await run("proposeAddIncome", { kind: "income", accountId: a, categoryId: c, amountMinor: 50000, merchant: "Employer", occurredAt: "2026-12-20" });
      const [txn] = await live({ account_id: a });
      expect(txn).toMatchObject({ type: "income", transfer_pair_id: null });
      expect(new Date(txn.occurred_at).toISOString()).toBe("2026-12-19T18:30:00.000Z");
      expect(await balance(a)).toBe(10_000_000 + 50000);
    });

    it("proposeAddItemizedExpense records items on a card, edits and deletes restore credit_used", async () => {
      const a = await card();
      const c = await category();
      await run("proposeAddItemizedExpense", {
        kind: "expense", accountId: a, amountMinor: 3000, merchant: "Mart", occurredAt: NOW,
        items: [{ name: "A", amountMinor: 1000, categoryId: c }, { name: "B", amountMinor: 2000, categoryId: c }],
      });
      const [txn] = await live({ account_id: a });
      expect(txn.is_itemized).toBe(true);
      expect(await rows("transaction_items", { transaction_id: txn.id })).toHaveLength(2);
      expect(await creditUsed(a)).toBe(3000);
      await run("proposeUpdateTransaction", { transactionId: txn.id, merchant: "Super Mart" });
      expect((await row("transactions", txn.id)).merchant).toBe("Super Mart");
      expect(await creditUsed(a)).toBe(3000);
      await run("proposeDeleteTransaction", { transactionId: txn.id });
      expect((await row("transactions", txn.id)).deleted_at).not.toBeNull();
      expect(await creditUsed(a)).toBe(0);
    });

    it("proposeDeleteTransaction on a refund reverses the refund (web-only)", async () => {
      const a = await bank();
      const c = await category();
      await run("proposeAddExpense", { kind: "expense", accountId: a, categoryId: c, amountMinor: 9000, merchant: "Shop", occurredAt: NOW });
      const [purchase] = await live({ account_id: a });
      const refund = await (user.web.supabase as never as typeof admin).rpc("record_refund", {
        p_user_id: user.userId, p_original_transaction_id: purchase.id, p_account_id: a, p_event_type: "full_refund", p_amount_minor: 9000,
        p_status: "completed", p_destination_type: "same_account", p_occurred_at: "2026-12-21", p_note: null,
        p_create_statement_credit: true, p_reverse_smart_save: true,
      });
      expect(refund.error).toBeNull();
      expect(await balance(a)).toBe(10_000_000);
      const credit = (await live({ account_id: a })).find((t) => t.refund_event_id && t.id !== purchase.id);
      expect(credit).toBeDefined();
      const id = await propose("proposeDeleteTransaction", { transactionId: credit!.id });
      expect((await row("pending_confirmations", id)).command_type).toBe("reverseRefund");
      if (mode === "chat") {
        const asked = await mcp.call("confirmMcpAction", { confirmationId: id });
        expect(asked.data).toMatchObject({ executed: false, status: "awaiting_user_approval" });
        expect(await balance(a)).toBe(10_000_000);
      }
      await approveOrThrow(user, id);
      expect(await balance(a)).toBe(10_000_000 - 9000);
    });

    it("proposeTransfer needs the dedicated approval, is neither income nor expense, and repays a card", async () => {
      const a = await bank();
      const b = await card(40000);
      const id = await propose("proposeTransfer", { fromAccountId: a, toAccountId: b, amountMinor: 15000, occurredAt: "2026-12-22", description: "Card bill" });
      if (mode === "chat") {
        const asked = await mcp.call("confirmMcpAction", { confirmationId: id });
        expect(asked.data).toMatchObject({ executed: false, status: "awaiting_user_approval" });
      }
      expect((await approveInWeb(user, id)).ok).toBe(false);
      expect(await balance(a)).toBe(10_000_000);

      // The two calls apps/web/app/settings/mcp/approve/actions.ts makes.
      const pending = await row("pending_confirmations", id);
      const approved = await (user.web.supabase as never as typeof admin).rpc("approve_mcp_transfer", {
        p_confirmation_id: id, p_session_id: mcp.sessionId, p_expected_payload: pending.payload,
      });
      expect(approved.error).toBeNull();
      const done = await admin.rpc("confirm_approved_mcp_transfer", { p_confirmation_id: id, p_session_id: mcp.sessionId });
      expect(done.error).toBeNull();
      expect(done.data).not.toHaveProperty("error");

      const legs = [...(await live({ account_id: a })), ...(await live({ account_id: b }))];
      expect(legs).toHaveLength(2);
      expect(legs.every((leg) => leg.transfer_pair_id && Number(leg.amount_minor) === 15000)).toBe(true);
      expect(await balance(a)).toBe(10_000_000 - 15000);
      expect(await creditUsed(b)).toBe(25000);

      await run("proposeDeleteTransaction", { transactionId: legs[0].id });
      expect([...(await live({ account_id: a })), ...(await live({ account_id: b }))]).toHaveLength(0);
      expect(await balance(a)).toBe(10_000_000);
      expect(await creditUsed(b)).toBe(40000);
    });

    it("proposeMarkBillPaid records the expense and closes the prediction", async () => {
      const a = await bank();
      const c = await category();
      const bill = await seed("bill_definitions", { user_id: user.userId, merchant_pattern: "Netflix", recurrence_interval: "monthly", detection_source: "manual", expected_amount_minor: 64900 });
      const prediction = await seed("bill_predictions", { user_id: user.userId, bill_definition_id: bill.id, expected_date: "2026-12-25", expected_amount_minor: 64900 });
      await run("proposeMarkBillPaid", { predictionId: prediction.id, accountId: a, categoryId: c, amountMinor: 64900, occurredAt: "2026-12-25" });
      expect(await row("bill_predictions", prediction.id)).toMatchObject({ status: "matched" });
      expect(await live({ account_id: a })).toHaveLength(1);
      expect(await balance(a)).toBe(10_000_000 - 64900);
    });
  });

  // ── accounts ──
  describe("accounts", () => {
    const create = async (values: Record<string, unknown>) => {
      const name = `New ${randomUUID().slice(0, 8)}`;
      await run("proposeCreateAccount", { name, currency: "INR", ...values });
      const [created] = await rows("accounts", { user_id: user.userId, name });
      return created;
    };

    it("proposeCreateAccount stores every supplied field for bank, cash, card and investment", async () => {
      const b = await create({ type: "bank", balanceMinor: 500000, institution: "HDFC Bank", last4: "9999" });
      expect(b).toMatchObject({ type: "bank", institution: "HDFC Bank", last4: "9999", credit_used_minor: null });
      expect(Number(b.balance_minor)).toBe(500000);
      const cash = await create({ type: "cash", balanceMinor: 2500 });
      expect(Number(cash.balance_minor)).toBe(2500);
      const cc = await create({ type: "credit_card", creditLimitMinor: 100000, creditUsedMinor: 2500, institution: "ICICI Bank", last4: "7777", cardNetwork: "visa" });
      expect(cc).toMatchObject({ type: "credit_card", institution: "ICICI Bank", last4: "7777", card_network: "visa" });
      expect(Number(cc.credit_used_minor)).toBe(2500);
      const inv = await create({ type: "investment", marketValueMinor: 700000 });
      expect(Number(inv.market_value_minor)).toBe(700000);
    });

    it("proposeCreateAccount: a card without creditUsedMinor starts at zero used", async () => {
      const cc = await create({ type: "credit_card", creditLimitMinor: 100000, institution: "ICICI Bank", last4: "7777", cardNetwork: "visa" });
      expect(Number(cc.credit_used_minor)).toBe(0);
    });

    it("proposeUpdateAccount changes name, identity and billing days", async () => {
      const a = await card(100);
      await run("proposeUpdateAccount", {
        accountId: a, name: "Renamed Card", institution: "Axis Bank", last4: "5555", cardNetwork: "mastercard",
        statementCloseDay: 10, paymentDueDay: 5, dueDateRelationship: "following_month",
      });
      expect(await row("accounts", a)).toMatchObject({
        name: "Renamed Card", institution: "Axis Bank", last4: "5555", card_network: "mastercard",
        statement_close_day: 10, payment_due_day: 5, due_date_relationship: "following_month",
      });
      expect(await creditUsed(a)).toBe(100);
    });

    it("proposeArchiveAccount archives, and refuses an account that funds an active goal", async () => {
      const a = await bank();
      await run("proposeArchiveAccount", { accountId: a });
      expect((await row("accounts", a)).is_archived).toBe(true);
      const funded = await bank();
      await goal(funded);
      await refused("proposeArchiveAccount", { accountId: funded }, /funds an active goal/);
      expect((await row("accounts", funded)).is_archived).toBe(false);
    });
  });

  // ── bills ──
  describe("bills", () => {
    it("proposeCreateBill and proposeUpdateBill", async () => {
      const c = await category();
      const merchant = `Power ${randomUUID().slice(0, 8)}`;
      await run("proposeCreateBill", { merchantPattern: merchant, recurrenceInterval: "monthly", expectedAmountMinor: 150000, categoryId: c });
      const [bill] = await rows("bill_definitions", { user_id: user.userId, merchant_pattern: merchant });
      expect(bill).toMatchObject({ category_id: c, recurrence_interval: "monthly", detection_source: "manual" });
      expect(Number(bill.expected_amount_minor)).toBe(150000);
      expect(await rows("bill_predictions", { bill_definition_id: bill.id })).toHaveLength(1);
      await run("proposeUpdateBill", { billId: bill.id, merchantPattern: `${merchant} 2`, expectedAmountMinor: 175000, recurrenceInterval: "quarterly" });
      const updated = await row("bill_definitions", bill.id);
      expect(updated).toMatchObject({ merchant_pattern: `${merchant} 2`, recurrence_interval: "quarterly", category_id: c });
      expect(Number(updated.expected_amount_minor)).toBe(175000);
    });
  });

  // ── categories ──
  describe("categories", () => {
    it("proposeCreateCategory and proposeUpdateCategory", async () => {
      const name = `Pets ${randomUUID().slice(0, 8)}`;
      await run("proposeCreateCategory", { name, icon: "paw" });
      const [created] = await rows("categories", { user_id: user.userId, name });
      expect(created.icon).toBe("paw");
      await run("proposeUpdateCategory", { categoryId: created.id, name: `${name} 2`, icon: "dog" });
      expect(await row("categories", created.id)).toMatchObject({ name: `${name} 2`, icon: "dog" });
    });

    it("proposeDeleteCategory reassigns the transactions and archives the category", async () => {
      const a = await bank();
      const from = await category();
      const to = await category();
      await run("proposeAddExpense", { kind: "expense", accountId: a, categoryId: from, amountMinor: 700, occurredAt: NOW });
      await run("proposeDeleteCategory", { categoryId: from, reassignToCategoryId: to });
      const [txn] = await live({ account_id: a });
      expect(txn.category_id).toBe(to);
      expect((await row("categories", from))?.archived_at).toBeTruthy();
      expect(await balance(a)).toBe(10_000_000 - 700);
    });
  });

  // ── goals ──
  describe("goals", () => {
    it("proposeCreateGoal keeps term and already-saved amount without debiting the account", async () => {
      const a = await bank();
      const name = `Trip ${randomUUID().slice(0, 8)}`;
      await run("proposeCreateGoal", { name, targetAmountMinor: 900000, targetDate: "2027-12-01", fundingAccountId: a, term: "long", initialSavedAmountMinor: 100000 });
      const [created] = await rows("goals", { user_id: user.userId, name });
      expect(created).toMatchObject({ funding_account_id: a, target_date: "2027-12-01", term: "long", status: "active" });
      expect(Number(created.target_amount_minor)).toBe(900000);
      expect(Number(created.saved_amount_minor)).toBe(100000);
      expect(Number(created.initial_saved_amount_minor)).toBe(100000);
      expect(await balance(a)).toBe(10_000_000);
      expect(await live({ account_id: a })).toHaveLength(0);
    });

    it("refuses a credit card as a goal funding account, on create and update", async () => {
      const a = await bank();
      const cc = await card();
      const name = `Bad ${randomUUID().slice(0, 8)}`;
      await refused("proposeCreateGoal", { name, targetAmountMinor: 900000, fundingAccountId: cc }, /account can't be used/);
      expect(await rows("goals", { user_id: user.userId, name })).toHaveLength(0);
      const g = await goal(a);
      await refused("proposeUpdateGoal", { goalId: g, fundingAccountId: cc }, /account can't be used/);
      expect((await row("goals", g)).funding_account_id).toBe(a);
    });

    it("proposeGoalContribution and proposeWithdrawContribution", async () => {
      const a = await bank();
      const g = await goal(a);
      await run("proposeGoalContribution", { goalId: g, accountId: a, amountMinor: 30000 });
      expect(Number((await row("goals", g)).saved_amount_minor)).toBe(30000);
      expect(await balance(a)).toBe(10_000_000 - 30000);
      await run("proposeWithdrawContribution", { goalId: g, accountId: a, amountMinor: 10000 });
      expect(Number((await row("goals", g)).saved_amount_minor)).toBe(20000);
      expect(await balance(a)).toBe(10_000_000 - 20000);
      expect((await live({ account_id: a })).map((t) => t.type).sort()).toEqual(["goal_contribution", "goal_withdrawal"]);
    });

    it("proposeUpdateGoal and proposeArchiveGoal", async () => {
      const a = await bank();
      const b = await bank();
      const g = await goal(a);
      await run("proposeUpdateGoal", { goalId: g, name: "Renamed", targetAmountMinor: 6_000_000, targetDate: "2028-01-01", fundingAccountId: b, term: "long" });
      const updated = await row("goals", g);
      expect(updated).toMatchObject({ name: "Renamed", target_date: "2028-01-01", funding_account_id: b, term: "long" });
      expect(Number(updated.target_amount_minor)).toBe(6_000_000);
      await run("proposeArchiveGoal", { goalId: g });
      const archived = await row("goals", g);
      expect(archived.status).toBe("archived");
      expect(archived.archived_at).not.toBeNull();
    });
  });

  // ── goal contribution plans ──
  describe("goal contribution plans", () => {
    it("create, update, pause, resume, delete", async () => {
      const a = await bank();
      const g = await goal(a);
      await run("proposeCreateGoalContributionPlan", { goalId: g, frequency: "monthly", amountMinor: 5000, anchorDay: 5 });
      const [plan] = await rows("goal_contribution_plans", { goal_id: g });
      expect(plan).toMatchObject({ frequency: "monthly", amount_minor: 5000, anchor_day: 5, status: "active", timezone: "Asia/Kolkata" });
      expect(plan.next_due_at).not.toBeNull();
      await run("proposeUpdateGoalContributionPlan", { planId: plan.id, amountMinor: 7500, frequency: "weekly", anchorDay: 2 });
      expect(await row("goal_contribution_plans", plan.id)).toMatchObject({ frequency: "weekly", amount_minor: 7500, anchor_day: 2 });
      await run("proposePauseGoalContributionPlan", { planId: plan.id });
      expect((await row("goal_contribution_plans", plan.id)).status).toBe("paused");
      await run("proposeResumeGoalContributionPlan", { planId: plan.id });
      expect((await row("goal_contribution_plans", plan.id)).status).toBe("active");
      await run("proposeDeleteGoalContributionPlan", { planId: plan.id });
      const after = await row("goal_contribution_plans", plan.id);
      expect(after === undefined || after.status === "completed").toBe(true);
      expect(await balance(a)).toBe(10_000_000);
    });
  });

  // ── commitments ──
  describe("commitments", () => {
    const commitment = async (values: Record<string, unknown> = {}, reserved = 0) => {
      const a = await bank();
      const c = await category();
      const parent = await seed("planned_commitments", {
        user_id: user.userId, name: `Rent ${randomUUID().slice(0, 8)}`, category_id: c, amount_minor: 100000,
        payment_frequency: "monthly", next_payment_date: "2027-02-05", payment_account_id: a, reserve_account_id: a, ...values,
      });
      const occurrence = await seed("planned_commitment_occurrences", {
        user_id: user.userId, commitment_id: parent.id, due_date: "2027-02-05", amount_minor: 100000, reserved_minor: reserved,
      });
      return { a, id: parent.id as string, occurrenceId: occurrence.id as string };
    };

    it("proposeCreateCommitment creates the first occurrence with the same reservation the app would", async () => {
      const a = await bank();
      const c = await category();
      const make = async (extra: Record<string, unknown>) => {
        const name = `Insurance ${randomUUID().slice(0, 8)}`;
        await run("proposeCreateCommitment", { name, categoryId: c, amountMinor: 240000, paymentFrequency: "yearly", nextPaymentDate: "2027-03-31", ...extra });
        const [parent] = await rows("planned_commitments", { user_id: user.userId, name });
        const [occurrence] = await rows("planned_commitment_occurrences", { commitment_id: parent.id });
        expect(occurrence).toMatchObject({ due_date: "2027-03-31", status: "upcoming" });
        expect(Number(occurrence.amount_minor)).toBe(240000);
        return { parent, reserved: Number(occurrence.reserved_minor) };
      };
      // No saving schedule: the whole amount is protected immediately.
      const full = await make({ paymentAccountId: a, reserveAccountId: a });
      expect(full.reserved).toBe(240000);
      expect(full.parent).toMatchObject({ payment_day_rule: 31, payment_account_id: a, funding_account_id: a, reserve_account_id: a, category_id: c });
      const saving = await make({ paymentAccountId: a, reserveAccountId: a, savingCadence: "monthly", savingAmountMinor: 20000, firstSavingDate: "2027-01-15", alreadyReservedMinor: 5000 });
      expect(saving.reserved).toBe(5000);
      expect(saving.parent).toMatchObject({ saving_cadence: "monthly", first_saving_date: "2027-01-15" });
      // No reserve account: nothing may be protected.
      const none = await make({});
      expect(none.reserved).toBe(0);
      expect(await balance(a)).toBe(10_000_000);
    });

    it("proposeUpdateCommitment keeps the payment day and account links consistent", async () => {
      const { id } = await commitment({ payment_day_rule: 5 });
      const other = await bank();
      await run("proposeUpdateCommitment", { commitmentId: id, name: "New rent", amountMinor: 110000, nextPaymentDate: "2027-02-10", paymentAccountId: other });
      const updated = await row("planned_commitments", id);
      expect(updated).toMatchObject({ name: "New rent", next_payment_date: "2027-02-10", payment_day_rule: 10, payment_account_id: other, funding_account_id: other });
      expect(Number(updated.amount_minor)).toBe(110000);
    });

    it("pause, resume and delete", async () => {
      const { id } = await commitment();
      await run("proposePauseCommitment", { commitmentId: id });
      expect((await row("planned_commitments", id)).status).toBe("paused");
      await run("proposeResumeCommitment", { commitmentId: id });
      expect((await row("planned_commitments", id)).status).toBe("active");
      await run("proposeDeleteCommitment", { commitmentId: id });
      expect((await row("planned_commitments", id)).deleted_at).not.toBeNull();
    });

    it("proposeReserveCommitment protects money without moving it, clamped to the amount", async () => {
      const { a, occurrenceId } = await commitment();
      await run("proposeReserveCommitment", { occurrenceId, reserveAmountMinor: 40000 });
      expect(Number((await row("planned_commitment_occurrences", occurrenceId)).reserved_minor)).toBe(40000);
      await run("proposeReserveCommitment", { occurrenceId, reserveAmountMinor: 90000 });
      expect(Number((await row("planned_commitment_occurrences", occurrenceId)).reserved_minor)).toBe(100000);
      expect(await balance(a)).toBe(10_000_000);
      expect(await live({ account_id: a })).toHaveLength(0);
    });

    it("proposeReserveCommitment refuses to reserve more than the account holds", async () => {
      const poor = await bank(1000);
      const { occurrenceId } = await commitment({ reserve_account_id: poor, payment_account_id: poor });
      await refused("proposeReserveCommitment", { occurrenceId, reserveAmountMinor: 50000 }, /exceed available balance/);
      // The web app's own command says why, not just "Failed to reserve".
      await expect(reserveForOccurrence(user.web, occurrenceId, 50000)).rejects.toThrow("enough available balance");
      expect(Number((await row("planned_commitment_occurrences", occurrenceId)).reserved_minor)).toBe(0);
    });

    it("proposeSkipCommitmentOccurrence and proposeMarkCommitmentPaid", async () => {
      const first = await commitment();
      await run("proposeSkipCommitmentOccurrence", { occurrenceId: first.occurrenceId });
      expect((await row("planned_commitment_occurrences", first.occurrenceId)).status).toBe("skipped");
      const second = await commitment();
      await run("proposeMarkCommitmentPaid", { occurrenceId: second.occurrenceId });
      const paid = await row("planned_commitment_occurrences", second.occurrenceId);
      expect(paid.status).toBe("paid");
      expect(paid.paid_at).not.toBeNull();
      expect(await balance(second.a)).toBe(10_000_000);
    });
  });

  // ── financial Plans ──
  describe("plans", () => {
    const plan = async (values: Record<string, unknown> = {}) =>
      (await seed("financial_plans", { user_id: user.userId, name: `Plan ${randomUUID().slice(0, 8)}`, base_currency: "INR", ...values })).id as string;

    it("create, update, budget, status, delete", async () => {
      const name = `Goa ${randomUUID().slice(0, 8)}`;
      await run("proposeCreatePlan", { name, baseCurrency: "INR", startDate: "2027-02-01", endDate: "2027-02-08", description: "Trip" });
      const [created] = await rows("financial_plans", { user_id: user.userId, name });
      expect(created).toMatchObject({ base_currency: "INR", start_date: "2027-02-01", end_date: "2027-02-08", description: "Trip", status: "draft" });
      await run("proposeUpdatePlan", { planId: created.id, name: `${name} 2`, endDate: "2027-02-10" });
      expect(await row("financial_plans", created.id)).toMatchObject({ name: `${name} 2`, start_date: "2027-02-01", end_date: "2027-02-10", description: "Trip" });
      await run("proposeUpdatePlanBudget", { planId: created.id, budgetMinor: 500000 });
      expect(Number((await row("financial_plans", created.id)).current_budget_minor)).toBe(500000);
      await run("proposeUpdatePlanBudget", { planId: created.id, budgetMinor: null });
      const cleared = await row("financial_plans", created.id);
      expect(cleared.current_budget_minor).toBeNull();
      expect(Number(cleared.original_budget_minor)).toBe(500000);
      await run("proposeUpdatePlanStatus", { planId: created.id, targetStatus: "active" });
      expect((await row("financial_plans", created.id)).status).toBe("active");
      const empty = await plan();
      await run("proposeDeletePlan", { planId: empty });
      expect(await row("financial_plans", empty)).toBeUndefined();
    });

    it("items and transaction association", async () => {
      const p = await plan();
      const c = await category();
      const a = await bank();
      await run("proposeCreatePlanItem", { planId: p, name: "Flight", categoryId: c, estimatedAmountMinor: 800000, estimatedCurrency: "INR", expectedDate: "2027-02-01" });
      const [item] = await rows("financial_plan_items", { plan_id: p });
      expect(item).toMatchObject({ name: "Flight", category_id: c, expected_date: "2027-02-01", status: "planned" });
      expect(Number(item.estimated_amount_minor)).toBe(800000);
      await run("proposeUpdatePlanItem", { planItemId: item.id, name: "Flights", estimatedAmountMinor: 900000, estimatedCurrency: "INR" });
      const updated = await row("financial_plan_items", item.id);
      expect(updated).toMatchObject({ name: "Flights", category_id: c, expected_date: "2027-02-01" });
      expect(Number(updated.estimated_amount_minor)).toBe(900000);
      await run("proposeUpdatePlanItemStatus", { planItemId: item.id, targetStatus: "booked" });
      expect((await row("financial_plan_items", item.id)).status).toBe("booked");

      await run("proposeAddExpense", { kind: "expense", accountId: a, categoryId: c, amountMinor: 880000, occurredAt: NOW });
      const [txn] = await live({ account_id: a });
      await run("proposeUpdateTransactionPlan", { transactionId: txn.id, planId: p, planItemId: item.id });
      expect(await row("transactions", txn.id)).toMatchObject({ plan_id: p, plan_item_id: item.id });
      await run("proposeUpdateTransactionPlan", { transactionId: txn.id, planId: null });
      const detached = await row("transactions", txn.id);
      expect(detached).toMatchObject({ plan_id: null, plan_item_id: null });
      expect(Number(detached.amount_minor)).toBe(880000);
      expect(await balance(a)).toBe(10_000_000 - 880000);
    });
  });

  it("cancelPendingAction discards a proposal so it can never execute", async () => {
    const name = `Nope ${randomUUID().slice(0, 8)}`;
    const id = await propose("proposeCreateCategory", { name });
    expect((await mcp.call("cancelPendingAction", { confirmationId: id })).data).toMatchObject({ cancelled: true });
    expect((await approveInWeb(user, id)).ok).toBe(false);
    expect(await rows("categories", { user_id: user.userId, name })).toHaveLength(0);
  });
});

describe("coverage", () => {
  it("exercises every propose tool registered in writeTools.ts", () => {
    const names: string[] = [];
    registerWriteTools({ registerTool: (name: string) => names.push(name) } as never, {} as never);
    expect(names.filter((name) => name.startsWith("propose") && !covered.has(name))).toEqual([]);
  });
});
