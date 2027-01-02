import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { assertOwnedReferences, getCashFlowOverview, MCP_ACTIONS, renderMcpActionPreview, transfer } from "@spencare/domain-application";
import { registerAccountCreditReadTools } from "../src/tools/reads/accountCredit.js";
import { registerPlanningPreferenceReadTools } from "../src/tools/reads/planningPreference.js";
import { registerVehicleEpfoReadTools } from "../src/tools/reads/vehicleEpfo.js";
import { admin, approveInWeb, approveOrThrow, connect, createTestUser, rows, type McpConnection, type TestUser } from "./harness.js";
import { createAccount, createBank, createCard, createCategory, seed as seedRow } from "./fixtures.js";

/**
 * Every registry action, end to end against a real database: propose over MCP,
 * render the approval page preview, approve with the user's own session, then
 * read the database. A second customer proposes the very same payload while the
 * records still exist and must be refused.
 */
let alice: TestUser;
let mallory: TestUser;
let mcp: McpConnection;
let intruder: McpConnection;

const seed = async (table: string, values: Record<string, unknown>): Promise<string> => (await seedRow(table, values)).id;

let bankId: string;
let savingsId: string;
let categoryId: string;

const executed = new Set<string>();
const proposals: { name: string; args: Record<string, unknown> }[] = [];
const foreignAccepted: string[] = [];
const previewProblems: string[] = [];

/** Record ids. `memberId` is the EPFO member number the user types, not a reference. */
const ID_KEY = /^(?!memberId$).*Ids?$/;
const hasIds = (args: Record<string, unknown>) => Object.keys(args).some((key) => ID_KEY.test(key));

const isoDay = (offsetDays = 0) => new Date(Date.now() + offsetDays * 86_400_000).toISOString().slice(0, 10);
/** The 15th of the month `monthsAgo` months before the current one. */
const monthsAgo = (count: number) => {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - count, 15)).toISOString().slice(0, 10);
};

/** The app's own income, expense and refund totals around today. */
const totals = () => getCashFlowOverview(alice.web, { periodStart: isoDay(-3), periodEnd: isoDay(3) });
const account = async (id: string) => (await rows("accounts", { id }))[0];
const balance = async (id: string) => Number((await account(id)).balance_minor);
const used = async (id: string) => Number((await account(id)).credit_used_minor);
const liveTransactions = async () => (await rows("transactions", { user_id: alice.userId })).filter((t) => !t.deleted_at);
const incomeAndExpense = async () =>
  (await liveTransactions()).filter((t) => (t.type === "income" || t.type === "expense") && !t.transfer_pair_id);
/** Everything money-related, to prove that an action moved none. */
const ledger = async () => ({
  transactions: (await liveTransactions()).map((t) => `${t.id}:${t.type}:${t.amount_minor}`).sort(),
  accounts: (await rows("accounts", { user_id: alice.userId }))
    .map((a) => `${a.id}:${a.balance_minor}:${a.credit_used_minor}`)
    .sort(),
});

/** A SQL-routed write used to build fixtures: propose over MCP, approve in the web. */
async function write(name: string, args: Record<string, unknown>) {
  const id = await mcp.propose(name, args);
  return approveOrThrow(alice, id);
}

/**
 * For calls that write no financial data (proposing and reading): a starved
 * local stack drops requests, which surfaces as INTERNAL_ERROR. A real fault
 * fails all three attempts.
 */
async function call(connection: McpConnection, name: string, args: Record<string, unknown>) {
  let reply = await connection.call(name, args);
  for (let attempt = 1; attempt < 3 && reply.data?.code === "INTERNAL_ERROR"; attempt++) reply = await connection.call(name, args);
  return reply;
}

/** One registry action, end to end. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function run(name: string, args: Record<string, unknown>): Promise<any> {
  const reply = await call(mcp, name, args);
  if (reply.isError || !reply.data?.confirmationId) throw new Error(`${name} did not propose: ${JSON.stringify(reply.data)}`);
  const id = reply.data.confirmationId as string;
  proposals.push({ name, args });

  const [pending] = await rows("pending_confirmations", { id });
  expect(pending).toMatchObject({ status: "pending", command_type: `mcpAction:${name}`, source: "mcp", user_id: alice.userId });
  const preview = await renderMcpActionPreview(alice.web, pending.command_type, pending.payload);
  const text = JSON.stringify(preview);
  if (!preview.summary || /undefined|NaN|\[object|null/.test(text) || preview.fields.some((f) => !f.label || !f.value)) {
    previewProblems.push(`${name}: ${text}`);
  }

  if (hasIds(args)) {
    // While the records exist: the same payload from another customer must not become a proposal.
    const foreign = await call(intruder, name, args);
    if (!foreign.isError || foreign.data?.code !== "NOT_FOUND") foreignAccepted.push(`${name}: ${JSON.stringify(foreign.data)}`);
    await expect(renderMcpActionPreview(mallory.web, pending.command_type, pending.payload)).rejects.toThrow();
  }

  const result = await approveOrThrow(alice, id);
  const [after] = await rows("pending_confirmations", { id });
  expect(after.status).toBe("confirmed");
  expect(after.execution_result).toEqual({ ok: true });
  executed.add(name);
  return result;
}

async function refused(name: string, args: Record<string, unknown>) {
  const reply = await call(mcp, name, args);
  expect(reply.isError, `${name} should have been refused: ${JSON.stringify(reply.data)}`).toBe(true);
  return reply.data as { code: string; message: string };
}

const readToolNames = new Set<string>();
async function read(connection: McpConnection, name: string, args: Record<string, unknown> = {}) {
  readToolNames.add(name);
  const reply = await call(connection, name, args);
  expect(reply.isError, `${name}: ${JSON.stringify(reply.data)}`).toBe(false);
  return reply.data;
}

/** The owner sees the fixture ids; another customer gets nothing carrying them. */
async function expectPrivateRead(name: string, ownerArgs: Record<string, unknown>, ids: string[]) {
  const mine = JSON.stringify(await read(mcp, name, ownerArgs));
  for (const id of ids) expect(mine, `${name} should return ${id}`).toContain(id);
  const theirs = await call(intruder, name, ownerArgs);
  const text = JSON.stringify(theirs.data);
  for (const id of ids) {
    // A "not found" message never echoes the id; any other appearance is a leak.
    expect(text, `${name} leaked ${id}`).not.toContain(id);
  }
  return mine;
}

/** Setup only: the local auth service answers 504 when the machine is starved. */
async function patiently<T>(setup: () => Promise<T>, attempts = 5): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await setup();
    } catch (error) {
      if (attempt >= attempts) throw error;
    }
  }
}

beforeAll(async () => {
  alice = await patiently(createTestUser);
  mallory = await patiently(createTestUser);
  mcp = await patiently(() => connect(alice));
  intruder = await patiently(() => connect(mallory));
  bankId = await patiently(() => createBank(alice, mcp));
  savingsId = await patiently(() => createBank(alice, mcp, "Rainy Day Bank", 5_000_000));
  categoryId = await patiently(() => createCategory(alice, mcp, "Action Tests"));
});

const expense = async (label: string, amountMinor: number, accountId = bankId, occurredAt = isoDay(), category = categoryId) => {
  await write("proposeAddExpense", {
    kind: "expense",
    accountId,
    categoryId: category,
    amountMinor,
    itemName: label,
    description: label,
    occurredAt,
  });
  const found = (await liveTransactions()).find((t) => t.description === label);
  return found!.id as string;
};

describe("account corrections", () => {
  it("proposeCorrectAccountBalance overwrites the balance and records nothing", async () => {
    const cashId = await createAccount(alice, mcp, { type: "cash", name: "Wallet", balanceMinor: 100_000 });
    const before = (await liveTransactions()).length;
    await run("proposeCorrectAccountBalance", { accountId: cashId, balanceMinor: 123_456 });
    expect(await balance(cashId)).toBe(123_456);
    expect((await liveTransactions()).length).toBe(before);
  });

  it("proposeUpdateInvestmentValue sets the market value", async () => {
    const investmentId = await createAccount(alice, mcp, {
      type: "investment",
      name: "Index Fund",
      balanceMinor: 1_000_000,
      marketValueMinor: 1_000_000,
      investedAmountMinor: 1_000_000,
    });
    await run("proposeUpdateInvestmentValue", { accountId: investmentId, marketValueMinor: 1_250_000 });
    expect(Number((await account(investmentId)).market_value_minor)).toBe(1_250_000);
  });

  it("proposeUpdateCreditUsed sets the outstanding", async () => {
    const cardId = await createCard(alice, mcp, "Correction Card");
    const before = (await liveTransactions()).length;
    await run("proposeUpdateCreditUsed", { accountId: cardId, creditUsedMinor: 77_700 });
    expect(await used(cardId)).toBe(77_700);
    expect((await liveTransactions()).length).toBe(before);
  });
});

describe("vehicles", () => {
  let vehicleId: string;
  let fuelTxn: string;
  let entryId: string;
  let expenseId: string;
  let recordId: string;

  it("proposeCreateVehicle", async () => {
    const before = await ledger();
    const result = await run("proposeCreateVehicle", {
      name: "Test Bike",
      vehicleType: "motorcycle",
      fuelType: "petrol",
      currentOdometer: 10_000,
      purchaseAmountMinor: 9_000_000,
      purchaseCurrency: "INR",
    });
    vehicleId = result.vehicleId;
    const [vehicle] = await rows("vehicles", { id: vehicleId });
    expect(vehicle).toMatchObject({ user_id: alice.userId, name: "Test Bike", vehicle_type: "motorcycle" });
    expect(await ledger()).toEqual(before);
  });

  it("proposeUpdateVehicle changes only the supplied fields", async () => {
    await run("proposeUpdateVehicle", { vehicleId, name: "Daily Bike", make: "Honda" });
    const [vehicle] = await rows("vehicles", { id: vehicleId });
    expect(vehicle).toMatchObject({ name: "Daily Bike", make: "Honda", fuel_type: "petrol", current_odometer: 10_000 });
    expect(Number(vehicle.purchase_amount_minor)).toBe(9_000_000);
  });

  it("proposeRecordFuelFillup links a transaction without creating a second expense", async () => {
    fuelTxn = await expense("petrol bunk", 100_000);
    const before = await ledger();
    const result = await run("proposeRecordFuelFillup", {
      vehicleId,
      occurredAt: isoDay(),
      odometer: 10_500,
      fuelQuantityMl: 10_000,
      totalCostMinor: 100_000,
      isFullTank: true,
      transactionId: fuelTxn,
    });
    entryId = result.entryId;
    const [entry] = await rows("vehicle_fuel_entries", { id: entryId });
    expect(entry).toMatchObject({ vehicle_id: vehicleId, transaction_id: fuelTxn, fuel_quantity_ml: 10_000 });
    expect(await ledger()).toEqual(before);
    // The same transaction can't be counted against a second vehicle record.
    await refused("proposeRecordVehicleExpense", {
      vehicleId,
      occurredAt: isoDay(),
      amountMinor: 100_000,
      expenseCategory: "other",
      transactionId: fuelTxn,
    });
  });

  it("proposeUpdateFuelFillup", async () => {
    await run("proposeUpdateFuelFillup", { vehicleId, entryId, fuelQuantityMl: 11_000, stationName: "HP" });
    const [entry] = await rows("vehicle_fuel_entries", { id: entryId });
    expect(entry).toMatchObject({ fuel_quantity_ml: 11_000, station_name: "HP", odometer: 10_500, transaction_id: fuelTxn });
  });

  it("proposeRecordVehicleExpense", async () => {
    const before = await ledger();
    const result = await run("proposeRecordVehicleExpense", {
      vehicleId,
      occurredAt: isoDay(),
      amountMinor: 25_000,
      expenseCategory: "parking",
      vendor: "Mall",
    });
    expenseId = result.expenseId;
    const [row] = await rows("vehicle_expenses", { id: expenseId });
    expect(row).toMatchObject({ vehicle_id: vehicleId, expense_category: "parking" });
    expect(Number(row.amount_minor)).toBe(25_000);
    expect(await ledger()).toEqual(before);
  });

  it("proposeRecordMaintenance records the item and its reminder, not a spend", async () => {
    const before = await ledger();
    const result = await run("proposeRecordMaintenance", {
      vehicleId,
      title: "Oil change",
      maintenanceCategory: "oil_change",
      servicedAt: isoDay(),
      costMinor: 60_000,
      nextDueDate: isoDay(90),
    });
    recordId = result.recordId;
    const [record] = await rows("vehicle_maintenance_records", { id: recordId });
    expect(record).toMatchObject({ vehicle_id: vehicleId, title: "Oil change" });
    expect(await ledger()).toEqual(before);
    expect(await rows("vehicle_expenses", { vehicle_id: vehicleId })).toHaveLength(1);
    expect((await rows("vehicle_reminders", { vehicle_id: vehicleId })).length).toBeGreaterThan(0);
  });

  it("getVehicleDetails returns the history to its owner only", async () => {
    const [reminder] = await rows("vehicle_reminders", { vehicle_id: vehicleId });
    await expectPrivateRead("getVehicleDetails", { vehicleId }, [vehicleId, entryId, expenseId, recordId, reminder.id, fuelTxn]);
  });

  it("proposeDismissVehicleReminder", async () => {
    const [reminder] = await rows("vehicle_reminders", { vehicle_id: vehicleId });
    await run("proposeDismissVehicleReminder", { vehicleId, reminderId: reminder.id });
    expect((await rows("vehicle_reminders", { id: reminder.id }))[0].is_dismissed).toBe(true);
  });

  it("proposeDeleteVehicleDocument", async () => {
    const documentId = await seed("vehicle_documents", {
      user_id: alice.userId,
      vehicle_id: vehicleId,
      document_type: "insurance",
      title: "Policy",
    });
    await expectPrivateRead("getVehicleDetails", { vehicleId }, [documentId]);
    await run("proposeDeleteVehicleDocument", { vehicleId, documentId });
    expect(await rows("vehicle_documents", { id: documentId })).toHaveLength(0);
  });

  it("proposeDeleteFuelFillup keeps the linked transaction", async () => {
    const before = await ledger();
    await run("proposeDeleteFuelFillup", { vehicleId, entryId });
    expect(await rows("vehicle_fuel_entries", { id: entryId })).toHaveLength(0);
    expect(await ledger()).toEqual(before);
  });

  it("proposeDeleteVehicleExpense", async () => {
    await run("proposeDeleteVehicleExpense", { vehicleId, expenseId });
    expect(await rows("vehicle_expenses", { id: expenseId })).toHaveLength(0);
  });

  it("proposeDeleteMaintenance", async () => {
    await run("proposeDeleteMaintenance", { vehicleId, recordId });
    expect(await rows("vehicle_maintenance_records", { id: recordId })).toHaveLength(0);
  });

  it("proposeDeleteVehicle keeps the ledger", async () => {
    const before = await ledger();
    await run("proposeDeleteVehicle", { vehicleId });
    expect(await rows("vehicles", { id: vehicleId })).toHaveLength(0);
    expect(await ledger()).toEqual(before);
  });
});

describe("EPFO with the user's own session", () => {
  let accountId: string;
  let employmentId: string;

  const entries = () => rows("epfo_ledger_entries", { account_id: accountId });
  const total = async () => (await entries()).reduce((sum, e) => sum + Number(e.amount_minor), 0);

  it("proposeCreateEpfoAccount", async () => {
    const before = (await liveTransactions()).length;
    const result = await run("proposeCreateEpfoAccount", {
      name: "My EPF",
      currency: "INR",
      openingBalanceMinor: 5_000_000,
      asOf: isoDay(-30),
    });
    accountId = result.accountId;
    expect(await account(accountId)).toMatchObject({ type: "epfo", user_id: alice.userId });
    expect(await total()).toBe(5_000_000);
    expect((await liveTransactions()).length).toBe(before);
  });

  it("proposeAddEpfoEmployment", async () => {
    const result = await run("proposeAddEpfoEmployment", { accountId, employerName: "Acme", startDate: isoDay(-400) });
    employmentId = result.employmentId;
    const [employment] = await rows("epfo_employments", { id: employmentId });
    expect(employment).toMatchObject({ employer_name: "Acme", user_id: alice.userId });
  });

  it("proposeUpsertEpfoContributionProfile changes no balance", async () => {
    const result = await run("proposeUpsertEpfoContributionProfile", {
      accountId,
      employmentId,
      kind: "employee_epf",
      mode: "fixed",
      amountMinor: 180_000,
      effectiveFrom: isoDay(-60),
    });
    expect(await rows("epfo_contribution_profiles", { id: result.profileId })).toHaveLength(1);
    expect(await total()).toBe(5_000_000);
  });

  it("proposeRecordEpfoContribution writes the EPFO ledger only", async () => {
    const before = await ledger();
    await run("proposeRecordEpfoContribution", {
      accountId,
      employmentId,
      kind: "employee_epf",
      amountMinor: 180_000,
      occurredAt: isoDay(-1),
    });
    expect(await total()).toBe(5_180_000);
    expect((await ledger()).transactions).toEqual(before.transactions);
  });

  it("proposeCorrectEpfoBalance", async () => {
    await run("proposeCorrectEpfoBalance", { accountId, deltaMinor: -80_000, reason: "Passbook", occurredAt: isoDay() });
    expect(await total()).toBe(5_100_000);
  });

  it("getEpfoOverview returns the account to its owner only", async () => {
    const text = await expectPrivateRead("getEpfoOverview", {}, [accountId, employmentId]);
    expect(text).toContain("5100000");
    await expectPrivateRead("getEpfoOverview", { accountId }, [employmentId]);
    expect((await read(intruder, "getEpfoOverview")).accounts).toEqual([]);
  });

  it("proposeEndEpfoEmployment", async () => {
    await run("proposeEndEpfoEmployment", { employmentId, endDate: isoDay(-2) });
    expect((await rows("epfo_employments", { id: employmentId }))[0].end_date).toBe(isoDay(-2));
  });
});

describe("shared credit limits and card payment sources", () => {
  let cardA: string;
  let cardB: string;
  let cardC: string;
  let groupId: string;

  const newCard = (name: string, last4: string) => ({
    name,
    outstandingMinor: 10_000,
    statementCloseDay: 5,
    paymentDueDay: 25,
    dueDateRelationship: "same_month",
    institution: "Axis Bank",
    last4,
    cardNetwork: "visa",
  });

  beforeAll(async () => {
    cardA = await createCard(alice, mcp, "Card A");
    cardB = await createCard(alice, mcp, "Card B");
    cardC = await createCard(alice, mcp, "Card C");
  });

  it("proposeCreateCreditRelationship counts the shared limit once", async () => {
    await expense("card a spend", 30_000, cardA);
    await expense("card b spend", 20_000, cardB);
    const result = await run("proposeCreateCreditRelationship", {
      name: "Family limit",
      creditLimitMinor: 30_000_000,
      accountIds: [cardA, cardB],
    });
    groupId = result.relationshipId;
    const [group] = await rows("cc_credit_relationships", { id: groupId });
    expect(Number(group.credit_limit_minor)).toBe(30_000_000);
    // Members stop carrying their own limit, so it isn't counted twice.
    for (const id of [cardA, cardB]) expect((await account(id)).credit_limit_minor).toBeNull();
    const listed = await read(mcp, "listCreditRelationships");
    const mine = listed.find((g: { relationshipId: string }) => g.relationshipId === groupId);
    expect(mine).toMatchObject({ creditLimitMinor: 30_000_000, creditUsedMinor: 50_000, creditAvailableMinor: 29_950_000 });
    expect(mine.members).toHaveLength(2);
    await expectPrivateRead("listCreditRelationships", {}, [groupId, cardA, cardB]);
    expect(await read(intruder, "listCreditRelationships")).toEqual([]);
  });

  it("proposeUpdateCreditRelationship", async () => {
    await run("proposeUpdateCreditRelationship", { relationshipId: groupId, name: "Household limit", creditLimitMinor: 35_000_000 });
    const [group] = await rows("cc_credit_relationships", { id: groupId });
    expect(group).toMatchObject({ name: "Household limit", currency: "INR" });
    expect(Number(group.credit_limit_minor)).toBe(35_000_000);
  });

  it("proposeAddCardToRelationship", async () => {
    await run("proposeAddCardToRelationship", { relationshipId: groupId, accountId: cardC });
    expect((await account(cardC)).credit_limit_minor).toBeNull();
    const group = (await read(mcp, "listCreditRelationships")).find((g: { relationshipId: string }) => g.relationshipId === groupId);
    expect(group.members).toHaveLength(3);
    expect(group.creditLimitMinor).toBe(35_000_000);
  });

  it("proposeSetRelationshipPaymentSource", async () => {
    const before = await ledger();
    await run("proposeSetRelationshipPaymentSource", { relationshipId: groupId, accountId: savingsId });
    expect((await rows("cc_credit_relationships", { id: groupId }))[0].payment_source_account_id).toBe(savingsId);
    expect(await ledger()).toEqual(before);
  });

  it("proposeRemoveCardFromRelationship restores an individual limit", async () => {
    await run("proposeRemoveCardFromRelationship", { relationshipId: groupId, accountId: cardC, individualLimitMinor: 4_000_000 });
    expect(Number((await account(cardC)).credit_limit_minor)).toBe(4_000_000);
  });

  it("proposeCloseCreditRelationship", async () => {
    await refused("proposeCloseCreditRelationship", { relationshipId: groupId });
    const empty = await run("proposeCreateCreditRelationship", { name: "Empty group", creditLimitMinor: 1_000_000 });
    await run("proposeCloseCreditRelationship", { relationshipId: empty.relationshipId });
    const [group] = await rows("cc_credit_relationships", { id: empty.relationshipId });
    expect(group.closed_at).not.toBeNull();
  });

  it("proposeCreateCreditRelationshipWithNewCards", async () => {
    const result = await run("proposeCreateCreditRelationshipWithNewCards", {
      name: "New pair",
      creditLimitMinor: 8_000_000,
      cards: [newCard("Pair One", "7001"), newCard("Pair Two", "7002")],
      paymentSourceAccountId: savingsId,
    });
    const [group] = await rows("cc_credit_relationships", { id: result.relationshipId });
    expect(Number(group.credit_limit_minor)).toBe(8_000_000);
    expect(group.payment_source_account_id).toBe(savingsId);
    expect(result.accountIds).toHaveLength(2);
    for (const id of result.accountIds) {
      const card = await account(id);
      expect(card).toMatchObject({ user_id: alice.userId, type: "credit_card" });
      expect(card.credit_limit_minor).toBeNull();
      expect(Number(card.credit_used_minor)).toBe(10_000);
    }
  });

  it("proposeSetCardPaymentSource", async () => {
    await run("proposeSetCardPaymentSource", { creditCardAccountId: cardC, paymentAccountId: bankId });
    const sources = await rows("credit_card_payment_sources", { credit_card_account_id: cardC });
    expect(sources).toMatchObject([{ payment_account_id: bankId, user_id: alice.userId }]);
    await expectPrivateRead("listCardPaymentSources", {}, [cardC, bankId]);
    expect(await read(intruder, "listCardPaymentSources")).toEqual([]);
  });

  it("proposeRemoveCardPaymentSource", async () => {
    await run("proposeRemoveCardPaymentSource", { creditCardAccountId: cardC });
    expect(await rows("credit_card_payment_sources", { credit_card_account_id: cardC })).toHaveLength(0);
  });
});

describe("card statements", () => {
  const obligation = (accountId: string, amount: number) =>
    seed("credit_card_payment_obligations", {
      user_id: alice.userId,
      account_id: accountId,
      statement_date: isoDay(-10),
      period_start: isoDay(-40),
      period_end: isoDay(-10),
      due_date: isoDay(10),
      statement_balance_minor: amount,
      original_statement_balance_minor: amount,
      original_due_date: isoDay(10),
    });

  it("proposeSetObligationMinimumDue", async () => {
    const cardId = await createCard(alice, mcp, "Minimum Due Card");
    const obligationId = await obligation(cardId, 50_000);
    const text = await expectPrivateRead("listCreditCardObligations", {}, [obligationId, cardId]);
    expect(text).toContain("50000");
    await expectPrivateRead("listCreditCardObligations", { accountId: cardId }, [obligationId]);
    await run("proposeSetObligationMinimumDue", { obligationId, minimumAmountDueMinor: 2_500 });
    const [row] = await rows("credit_card_payment_obligations", { id: obligationId });
    expect(Number(row.minimum_amount_due_minor)).toBe(2_500);
    expect(Number(row.paid_minor)).toBe(0);
  });

  it("proposeMarkObligationPaidExternally moves no money", async () => {
    const cardId = await createCard(alice, mcp, "External Card");
    await expense("external card spend", 40_000, cardId, isoDay(-15));
    const obligationId = await obligation(cardId, 40_000);
    const before = await ledger();
    await run("proposeMarkObligationPaidExternally", { obligationId });
    // Settled by a reconciliation adjustment: nothing is paid from an account.
    const adjustments = await rows("cc_reconciliation_adjustments", { obligation_id: obligationId });
    expect(adjustments).toMatchObject([{ source_evidence: "user_confirmed", user_id: alice.userId }]);
    expect(Number(adjustments[0].amount_minor)).toBe(40_000);
    expect(Number((await rows("credit_card_payment_obligations", { id: obligationId }))[0].paid_minor)).toBe(0);
    expect(await ledger()).toEqual(before);
    expect((await refused("proposeMarkObligationPaidExternally", { obligationId })).message).toMatch(/already paid/i);
  });

  it("proposeMatchCreditCardPayment links the recorded transfer", async () => {
    const cardId = await createCard(alice, mcp, "Matched Card");
    await expense("matched card spend", 60_000, cardId, isoDay(-15));
    // Recorded with the web command: MCP transfers have their own approval page.
    const repaid = await transfer.execute(alice.web, {
      fromAccountId: bankId,
      toAccountId: cardId,
      amountMinor: 60_000,
      occurredAt: isoDay(-1),
    });
    expect(repaid.ok, JSON.stringify(repaid)).toBe(true);
    expect(await used(cardId)).toBe(0);
    const obligationId = await obligation(cardId, 60_000);
    const before = await ledger();
    await run("proposeMatchCreditCardPayment", { obligationId });
    const [row] = await rows("credit_card_payment_obligations", { id: obligationId });
    expect(row.status).toBe("paid");
    expect(Number(row.paid_minor)).toBe(60_000);
    expect(await ledger()).toEqual(before);
    // The repayment is a transfer, never spending.
    expect((await incomeAndExpense()).filter((t) => t.account_id === cardId)).toHaveLength(1);
  });
});

describe("refunds", () => {
  let cardId: string;
  let purchaseId: string;
  let refundId: string;

  const refund = async (id: string) => (await rows("transaction_refunds", { id }))[0];
  const refundArgs = (originalTransactionId: string, accountId: string, over: Record<string, unknown> = {}) => ({
    originalTransactionId,
    accountId,
    eventType: "partial_refund",
    amountMinor: 20_000,
    status: "pending",
    destinationType: "same_account",
    occurredAt: isoDay(),
    ...over,
  });

  beforeAll(async () => {
    cardId = await createCard(alice, mcp, "Refund Card");
    purchaseId = await expense("refundable purchase", 100_000);
  });

  it("proposeRecordRefund (pending) moves nothing", async () => {
    const before = await ledger();
    const result = await run("proposeRecordRefund", refundArgs(purchaseId, bankId));
    refundId = result.refundId;
    expect(await refund(refundId)).toMatchObject({ status: "pending", financial_effect_applied: false });
    expect(await ledger()).toEqual(before);
    await expectPrivateRead("listRefunds", { transactionId: purchaseId }, [refundId, bankId]);
    expect(await read(intruder, "listRefunds", { transactionId: purchaseId })).toBeNull();
  });

  it("proposeUpdateRefund", async () => {
    await run("proposeUpdateRefund", { refundId, amountMinor: 30_000, note: "agreed" });
    const row = await refund(refundId);
    expect(Number(row.amount_minor)).toBe(30_000);
    expect(row).toMatchObject({ note: "agreed", status: "pending", account_id: bankId });
  });

  it("proposeTransitionRefund to completed credits the account once, not as income", async () => {
    const before = await balance(bankId);
    const earned = await totals();
    await run("proposeTransitionRefund", { refundId, newStatus: "completed" });
    expect(await balance(bankId)).toBe(before + 30_000);
    const after = await totals();
    expect(after.incomeMinor).toBe(earned.incomeMinor);
    expect(after.refundMinor).toBe(earned.refundMinor + 30_000);
    await refused("proposeUpdateRefund", { refundId, note: "too late" });
    await refused("proposeDeleteRefund", { refundId });
  });

  it("proposeReverseRefund takes it back exactly", async () => {
    const before = await balance(bankId);
    await run("proposeReverseRefund", { refundId, note: "bounced" });
    expect(await balance(bankId)).toBe(before - 30_000);
    const row = await refund(refundId);
    expect(row.status).toBe("voided");
    expect(row.reversed_at).not.toBeNull();
    await refused("proposeReverseRefund", { refundId });
  });

  it("proposeRecordRefund (completed) restores a card's outstanding", async () => {
    const cardPurchase = await expense("card purchase", 50_000, cardId);
    expect(await used(cardId)).toBe(50_000);
    const before = await totals();
    await run(
      "proposeRecordRefund",
      refundArgs(cardPurchase, cardId, { amountMinor: 50_000, eventType: "full_refund", status: "completed", destinationType: "statement_credit" }),
    );
    expect(await used(cardId)).toBe(0);
    // The card ledger posts the credit as an income row; reports must count it as a refund.
    const after = await totals();
    expect(after.incomeMinor).toBe(before.incomeMinor);
    expect(after.refundMinor).toBe(before.refundMinor + 50_000);
  });

  it("proposeDeleteRefund", async () => {
    const result = await run("proposeRecordRefund", refundArgs(purchaseId, bankId, { amountMinor: 1_000 }));
    const before = await ledger();
    await run("proposeDeleteRefund", { refundId: result.refundId });
    expect((await refund(result.refundId)).deleted_at).not.toBeNull();
    expect(await ledger()).toEqual(before);
  });

  it("refuses more than is refundable at propose time", async () => {
    const reply = await refused("proposeRecordRefund", refundArgs(purchaseId, bankId, { amountMinor: 100_001 }));
    expect(reply.code).toBe("DOMAIN_ERROR");
    expect(reply.message).toMatch(/more than can still be refunded/i);
  });

  it("refuses a refund on income at propose time", async () => {
    await write("proposeAddIncome", { kind: "income", accountId: bankId, categoryId, amountMinor: 10_000, description: "salary", occurredAt: isoDay() });
    const income = (await liveTransactions()).find((t) => t.description === "salary")!;
    const reply = await refused("proposeRecordRefund", refundArgs(income.id, bankId, { amountMinor: 1_000 }));
    expect(reply.code).toBe("DOMAIN_ERROR");
    expect(reply.message).toMatch(/expense/i);
  });
});

describe("goals", () => {
  let goalId: string;

  beforeAll(async () => {
    await write("proposeCreateGoal", { name: "Holiday", targetAmountMinor: 1_000_000, fundingAccountId: savingsId });
    goalId = (await rows("goals", { user_id: alice.userId, name: "Holiday" }))[0].id;
    await write("proposeGoalContribution", { goalId, accountId: savingsId, amountMinor: 100_000 });
  });

  it("proposeCompleteGoal moves no money", async () => {
    const before = await ledger();
    await run("proposeCompleteGoal", { goalId });
    expect((await rows("goals", { id: goalId }))[0].status).toBe("completed");
    expect(await ledger()).toEqual(before);
  });

  it("proposeRestoreGoal", async () => {
    await run("proposeRestoreGoal", { goalId });
    expect((await rows("goals", { id: goalId }))[0].status).toBe("active");
  });

  it("listArchivedGoals returns archived goals to their owner only", async () => {
    await write("proposeArchiveGoal", { goalId });
    await expectPrivateRead("listArchivedGoals", {}, [goalId]);
    expect((await read(intruder, "listArchivedGoals")).goals).toEqual([]);
    await run("proposeRestoreGoal", { goalId });
  });

  it("proposeDeleteGoal keeps history and returns no money", async () => {
    const before = await ledger();
    await run("proposeDeleteGoal", { goalId });
    const [goal] = await rows("goals", { id: goalId });
    expect(goal === undefined || goal.deleted_at !== null).toBe(true);
    expect(await ledger()).toEqual(before);
    expect((await incomeAndExpense()).some((t) => t.goal_id === goalId)).toBe(false);
  });
});

describe("bills", () => {
  let billId: string;

  const bill = async (name: string) => {
    await write("proposeCreateBill", { merchantPattern: name, expectedAmountMinor: 49_900, recurrenceInterval: "monthly", categoryId });
    const [definition] = await rows("bill_definitions", { user_id: alice.userId, merchant_pattern: name });
    const [prediction] = await rows("bill_predictions", { bill_definition_id: definition.id });
    return { billId: definition.id as string, predictionId: prediction.id as string };
  };

  it("proposeDeleteBill and proposeRestoreBill", async () => {
    const created = await bill("Streaming");
    billId = created.billId;
    await expectPrivateRead("listBillDefinitions", {}, [billId, created.predictionId]);
    await run("proposeDeleteBill", { billId });
    expect((await rows("bill_definitions", { id: billId }))[0].deleted_at).not.toBeNull();
    // The deleted bill stays listed so it can be restored.
    await expectPrivateRead("listBillDefinitions", {}, [billId]);
    await run("proposeRestoreBill", { billId });
    expect((await rows("bill_definitions", { id: billId }))[0].deleted_at).toBeNull();
    const theirs = await read(intruder, "listBillDefinitions");
    expect(theirs).toEqual({ bills: [], payments: [] });
  });

  it("proposeMatchBillPayment links an existing expense and moves nothing", async () => {
    const { predictionId } = await bill("Broadband");
    const transactionId = await expense("broadband paid", 49_900);
    const before = await ledger();
    await run("proposeMatchBillPayment", { predictionId, transactionId });
    const [prediction] = await rows("bill_predictions", { id: predictionId });
    expect(prediction).toMatchObject({ status: "matched", matched_transaction_id: transactionId });
    expect(await ledger()).toEqual(before);
  });

  it("proposeUndoBillPayment says it deletes the expense, then does exactly that", async () => {
    const { predictionId } = await bill("Electricity");
    const transactionId = await expense("electricity paid earlier", 70_000);
    await run("proposeMatchBillPayment", { predictionId, transactionId });
    const before = await balance(bankId);

    const proposed = await mcp.call("proposeUndoBillPayment", { predictionId });
    expect(JSON.stringify(proposed.data)).toMatch(/even if you (had )?recorded it (yourself )?before/i);
    await run("proposeUndoBillPayment", { predictionId });

    const [prediction] = await rows("bill_predictions", { id: predictionId });
    expect(prediction.status).not.toBe("matched");
    expect(prediction.matched_transaction_id).toBeNull();
    expect((await liveTransactions()).some((t) => t.id === transactionId)).toBe(false);
    expect(await balance(bankId)).toBe(before + 70_000);
  });
});

describe("commitments", () => {
  it("proposePayCommitmentOccurrence records one expense and schedules the next", async () => {
    await write("proposeCreateCommitment", {
      name: "Rent",
      categoryId,
      amountMinor: 250_000,
      paymentFrequency: "monthly",
      nextPaymentDate: isoDay(5),
      paymentDayRule: Number(isoDay(5).slice(8, 10)),
      paymentAccountId: bankId,
    });
    const [commitment] = await rows("planned_commitments", { user_id: alice.userId, name: "Rent" });
    const [occurrence] = await rows("planned_commitment_occurrences", { commitment_id: commitment.id });
    await expectPrivateRead("listCommitmentOccurrences", {}, [occurrence.id, bankId, categoryId]);
    expect((await read(intruder, "listCommitmentOccurrences")).items).toEqual([]);

    const before = await balance(bankId);
    const count = (await liveTransactions()).length;
    const result = await run("proposePayCommitmentOccurrence", { occurrenceId: occurrence.id, occurredAt: isoDay() });
    expect(await balance(bankId)).toBe(before - 250_000);
    expect((await liveTransactions()).length).toBe(count + 1);
    const [transaction] = await rows("transactions", { id: result.transactionId });
    expect(transaction).toMatchObject({ type: "expense", account_id: bankId, category_id: categoryId });
    expect(Number(transaction.amount_minor)).toBe(250_000);
    const occurrences = await rows("planned_commitment_occurrences", { commitment_id: commitment.id });
    expect(occurrences.find((o) => o.id === occurrence.id).status).toBe("paid");
    expect(occurrences.filter((o) => o.status === "upcoming")).toHaveLength(1);
    await refused("proposePayCommitmentOccurrence", { occurrenceId: occurrence.id, occurredAt: isoDay() });
  });
});

describe("budgets", () => {
  let groceries: string;
  let budgetId: string;

  beforeAll(async () => {
    groceries = await createCategory(alice, mcp, "Budget Groceries");
    for (const ago of [1, 2, 3]) await expense(`groceries ${ago}`, 30_000 * ago, bankId, monthsAgo(ago), groceries);
  });

  it("proposeRecommendedBudget uses the recorded average", async () => {
    const result = await run("proposeRecommendedBudget", { categoryId: groceries });
    budgetId = result.budgetId;
    const [budget] = await rows("budgets", { id: budgetId });
    expect(Number(budget.amount_minor)).toBe(60_000);
    expect(budget.category_id).toBe(groceries);
    await expectPrivateRead("listBudgets", {}, [budgetId, groceries]);
    expect((await read(intruder, "listBudgets")).budgets).toEqual([]);
  });

  it("proposeUpdateBudget", async () => {
    await run("proposeUpdateBudget", { budgetId, amountMinor: 75_000, applyToUpcoming: true });
    expect(Number((await rows("budgets", { id: budgetId }))[0].amount_minor)).toBe(75_000);
  });

  it("proposeDeleteBudget", async () => {
    const before = await ledger();
    await run("proposeDeleteBudget", { budgetId, deleteUpcoming: true });
    const [budget] = await rows("budgets", { id: budgetId });
    expect(budget === undefined || budget.deleted_at !== null).toBe(true);
    expect(await ledger()).toEqual(before);
  });
});

describe("preferences", () => {
  const config = async () => (await rows("smart_save_configs", { user_id: alice.userId, currency: "INR" }))[0];
  const tiers = [
    {
      minAmountMinor: 0,
      maxAmountMinor: null,
      roundUpToMinor: 10_000,
      fixedContributionMinor: 0,
      percentageNumerator: 0,
      percentageDenominator: 100,
    },
  ];

  it("proposeActivateSmartSave", async () => {
    const before = await ledger();
    await run("proposeActivateSmartSave", { currency: "INR" });
    expect((await config()).is_enabled).toBe(true);
    expect(await ledger()).toEqual(before);
    await expectPrivateRead("getSmartSaveStatus", {}, []);
    expect((await read(mcp, "getSmartSaveStatus")).items).toMatchObject([{ currency: "INR", status: "enabled" }]);
    expect((await read(intruder, "getSmartSaveStatus")).items).toEqual([]);
  });

  it("proposeUpdateSmartSaveTiers", async () => {
    await run("proposeUpdateSmartSaveTiers", { currency: "INR", tiers, exclusionThresholdMinor: 5_000 });
    const row = await config();
    expect(row.tiers).toEqual(tiers);
    expect(Number(row.exclusion_threshold_minor)).toBe(5_000);
    expect(row.is_enabled).toBe(true);
  });

  it("proposePauseSmartSave, then resume keeps the tiers", async () => {
    await run("proposePauseSmartSave", { currency: "INR" });
    expect((await config()).is_enabled).toBe(false);
    await run("proposeActivateSmartSave", { currency: "INR" });
    expect(await config()).toMatchObject({ is_enabled: true, tiers });
  });

  it("proposeUpdateProfile changes only the supplied fields", async () => {
    await run("proposeUpdateProfile", { displayName: "Alice Test" });
    const [profile] = await rows("profiles", { user_id: alice.userId });
    expect(profile).toMatchObject({ display_name: "Alice Test", preferred_currency: "INR", privacy_mode_enabled: false });
    await run("proposeUpdateProfile", { timezone: "Asia/Singapore" });
    const [after] = await rows("profiles", { user_id: alice.userId });
    expect(after).toMatchObject({ display_name: "Alice Test", timezone: "Asia/Singapore" });
  });

  const notification = (title: string) =>
    seed("notifications", { user_id: alice.userId, type: "test", event_type: "test", title, body: title });

  it("proposeMarkNotificationRead", async () => {
    const notificationId = await notification("One");
    await expectPrivateRead("listNotifications", {}, [notificationId]);
    await run("proposeMarkNotificationRead", { notificationId });
    expect((await rows("notifications", { id: notificationId }))[0].read_at).not.toBeNull();
  });

  it("proposeMarkAllNotificationsRead", async () => {
    await notification("Two");
    await notification("Three");
    await run("proposeMarkAllNotificationsRead", {});
    const all = await rows("notifications", { user_id: alice.userId });
    expect(all.filter((n) => !n.read_at)).toHaveLength(0);
    expect((await read(intruder, "listNotifications")).items).toEqual([]);
  });

  it("proposeSaveNotificationPreference saves a category and keeps quiet hours", async () => {
    await run("proposeSaveNotificationPreference", { channel: "in_app", eventType: "BUDGET", enabled: false });
    const saved = () => rows("notification_preferences", { user_id: alice.userId, channel: "in_app", event_type: "BUDGET" });
    expect(await saved()).toMatchObject([{ enabled: false }]);
    await admin.from("notification_preferences").update({ quiet_hours_start: "22:00", quiet_hours_end: "07:00" }).eq("user_id", alice.userId);
    await run("proposeSaveNotificationPreference", { channel: "in_app", eventType: "BUDGET", enabled: true });
    expect(await saved()).toMatchObject([{ enabled: true, quiet_hours_start: "22:00", quiet_hours_end: "07:00" }]);
    // A channel-wide row has a null event type: saving twice must not duplicate or fail.
    await run("proposeSaveNotificationPreference", { channel: "email", enabled: true });
    await run("proposeSaveNotificationPreference", { channel: "email", enabled: true });
    const email = await rows("notification_preferences", { user_id: alice.userId, channel: "email" });
    expect(email).toHaveLength(1);
  });
});

describe("what runs is what was reviewed", () => {
  const set = async (table: string, id: string, values: Record<string, unknown>, key = "id") => {
    const { error } = await admin.from(table).update(values).eq(key, id);
    if (error) throw new Error(`update ${table}: ${error.message}`);
  };

  /** Propose, change the records, and expect both the approval page and approval to refuse. */
  async function outOfDate(name: string, args: Record<string, unknown>, change: () => Promise<unknown>) {
    const id = await mcp.propose(name, args);
    await change();
    const [pending] = await rows("pending_confirmations", { id });
    await expect(renderMcpActionPreview(alice.web, pending.command_type, pending.payload)).rejects.toMatchObject({
      code: "proposal_out_of_date",
    });
    expect(await approveInWeb(alice, id)).toMatchObject({ ok: false, error: { code: "proposal_out_of_date" } });
  }

  it("recommended budget: new spending after the proposal refuses it, and the limit can't be supplied", async () => {
    const dining = await createCategory(alice, mcp, "Pinned Dining");
    for (const ago of [1, 2, 3]) await expense(`dining ${ago}`, 10_000, bankId, monthsAgo(ago), dining);
    const id = await mcp.propose("proposeRecommendedBudget", { categoryId: dining, reviewedLimitMinor: 1, amountMinor: 1 });
    expect((await rows("pending_confirmations", { id }))[0].payload.reviewedLimitMinor).toBe(10_000);
    await outOfDate("proposeRecommendedBudget", { categoryId: dining }, () => expense("dining late", 30_000, bankId, monthsAgo(1), dining));
    expect(await rows("budgets", { user_id: alice.userId, category_id: dining })).toHaveLength(0);
  });

  const commitment = async (name: string) => {
    await write("proposeCreateCommitment", {
      name,
      categoryId,
      amountMinor: 11_000,
      paymentFrequency: "monthly",
      nextPaymentDate: isoDay(6),
      paymentDayRule: Number(isoDay(6).slice(8, 10)),
      paymentAccountId: bankId,
    });
    const [row] = await rows("planned_commitments", { user_id: alice.userId, name });
    const [occurrence] = await rows("planned_commitment_occurrences", { commitment_id: row.id });
    return { commitmentId: row.id as string, occurrenceId: occurrence.id as string };
  };

  it("commitment payment: pays the reviewed account and amount even if the defaults change", async () => {
    const { commitmentId, occurrenceId } = await commitment("Pinned Gym");
    const id = await mcp.propose("proposePayCommitmentOccurrence", { occurrenceId, occurredAt: isoDay() });
    await set("planned_commitments", commitmentId, { payment_account_id: savingsId });
    await set("planned_commitment_occurrences", occurrenceId, { amount_minor: 99_000 });
    const before = [await balance(bankId), await balance(savingsId)];
    await approveOrThrow(alice, id);
    expect([await balance(bankId), await balance(savingsId)]).toEqual([before[0]! - 11_000, before[1]]);
  });

  it("commitment payment: a moved due date refuses it", async () => {
    const { occurrenceId } = await commitment("Pinned Club");
    const count = (await liveTransactions()).length;
    await outOfDate("proposePayCommitmentOccurrence", { occurrenceId, occurredAt: isoDay() }, () =>
      set("planned_commitment_occurrences", occurrenceId, { due_date: isoDay(9) }),
    );
    expect(await liveTransactions()).toHaveLength(count);
  });

  it.each(["proposeMarkObligationPaidExternally", "proposeMatchCreditCardPayment"])(
    "%s: a changed statement amount refuses it",
    async (name) => {
      const cardId = await createCard(alice, mcp, `Pinned ${name.slice(7, 14)}`);
      const obligationId = await seed("credit_card_payment_obligations", {
        user_id: alice.userId,
        account_id: cardId,
        statement_date: isoDay(-10),
        period_start: isoDay(-40),
        period_end: isoDay(-10),
        due_date: isoDay(10),
        statement_balance_minor: 20_000,
        original_statement_balance_minor: 20_000,
        original_due_date: isoDay(10),
      });
      await outOfDate(name, { obligationId }, () =>
        set("credit_card_payment_obligations", obligationId, { paid_minor: 5_000, status: "partial" }),
      );
      expect((await rows("credit_card_payment_obligations", { id: obligationId }))[0].status).toBe("partial");
    },
  );

  it("undo bill payment: a different linked transaction is never deleted", async () => {
    await write("proposeCreateBill", { merchantPattern: "Pinned Water", expectedAmountMinor: 500, recurrenceInterval: "monthly", categoryId });
    const [definition] = await rows("bill_definitions", { user_id: alice.userId, merchant_pattern: "Pinned Water" });
    const [prediction] = await rows("bill_predictions", { bill_definition_id: definition.id });
    const reviewed = await expense("water reviewed", 500);
    const other = await expense("water other", 500);
    await write("proposeAddExpense", { kind: "expense", accountId: bankId, categoryId, amountMinor: 1, itemName: "noop", occurredAt: isoDay() });
    const match = await mcp.propose("proposeMatchBillPayment", { predictionId: prediction.id, transactionId: reviewed });
    await approveOrThrow(alice, match);
    await outOfDate("proposeUndoBillPayment", { predictionId: prediction.id }, () =>
      set("bill_predictions", prediction.id, { matched_transaction_id: other }),
    );
    const live = (await liveTransactions()).map((t) => t.id);
    expect(live).toEqual(expect.arrayContaining([reviewed, other]));
  });

  it("Smart Save: resuming refuses changed tiers, and a tier update keeps the reviewed threshold", async () => {
    const [config] = await rows("smart_save_configs", { user_id: alice.userId, currency: "INR" });
    const tiers = config.tiers;
    const id = await mcp.propose("proposeUpdateSmartSaveTiers", { currency: "INR", tiers });
    await set("smart_save_configs", config.id, { exclusion_threshold_minor: 9_999 });
    await approveOrThrow(alice, id);
    expect(Number((await rows("smart_save_configs", { id: config.id }))[0].exclusion_threshold_minor)).toBe(
      Number(config.exclusion_threshold_minor),
    );

    await set("smart_save_configs", config.id, { is_enabled: false });
    await outOfDate("proposeActivateSmartSave", { currency: "INR" }, () =>
      set("smart_save_configs", config.id, { exclusion_threshold_minor: 1_234 }),
    );
    expect((await rows("smart_save_configs", { id: config.id }))[0].is_enabled).toBe(false);
  });

  it("refund completion: an amount changed after review moves no money", async () => {
    const purchase = await expense("pinned refund purchase", 40_000);
    const recorded = await mcp.propose("proposeRecordRefund", {
      originalTransactionId: purchase,
      accountId: bankId,
      eventType: "partial_refund",
      amountMinor: 1_000,
      status: "pending",
      destinationType: "same_account",
      occurredAt: isoDay(),
    });
    await approveOrThrow(alice, recorded);
    const [refund] = await rows("transaction_refunds", { original_transaction_id: purchase });
    const before = await balance(bankId);
    await outOfDate("proposeTransitionRefund", { refundId: refund.id, newStatus: "completed" }, async () => {
      const edit = await mcp.propose("proposeUpdateRefund", { refundId: refund.id, amountMinor: 40_000 });
      await approveOrThrow(alice, edit);
    });
    expect(await balance(bankId)).toBe(before);
    expect((await rows("transaction_refunds", { id: refund.id }))[0].status).toBe("pending");
  });

  it("balance correction: an expense recorded after review is not overwritten", async () => {
    await outOfDate("proposeCorrectAccountBalance", { accountId: savingsId, balanceMinor: 1 }, () =>
      expense("recorded meanwhile", 100, savingsId),
    );
    expect(await balance(savingsId)).toBeGreaterThan(1);
  });

  it("EPFO correction: a balance that moved refuses it", async () => {
    const [epfo] = await rows("accounts", { user_id: alice.userId, type: "epfo" });
    const count = (await rows("epfo_ledger_entries", { account_id: epfo.id })).length;
    await outOfDate("proposeCorrectEpfoBalance", { accountId: epfo.id, deltaMinor: 100, reason: "first", occurredAt: isoDay() }, async () => {
      const other = await mcp.propose("proposeCorrectEpfoBalance", { accountId: epfo.id, deltaMinor: 7, reason: "second", occurredAt: isoDay() });
      await approveOrThrow(alice, other);
    });
    expect(await rows("epfo_ledger_entries", { account_id: epfo.id })).toHaveLength(count + 1);
  });

  it("fuel fill-up: records the reviewed fuel type even if the vehicle changes", async () => {
    const vehicleId = await seed("vehicles", { user_id: alice.userId, name: "Pinned Car", vehicle_type: "car", fuel_type: "petrol" });
    const id = await mcp.propose("proposeRecordFuelFillup", {
      vehicleId,
      occurredAt: isoDay(),
      odometer: 100,
      fuelQuantityMl: 1_000,
      isFullTank: true,
    });
    await set("vehicles", vehicleId, { fuel_type: "diesel" });
    await approveOrThrow(alice, id);
    expect((await rows("vehicle_fuel_entries", { vehicle_id: vehicleId }))[0].fuel_type).toBe("petrol");
  });
});

describe("coverage and isolation", () => {
  it("every registry action was executed end to end", () => {
    expect(MCP_ACTIONS.map((a) => a.name).filter((name) => !executed.has(name))).toEqual([]);
  });

  it("every approval page preview rendered cleanly", () => {
    expect(previewProblems).toEqual([]);
  });

  it("another customer could not propose against any of those records", async () => {
    expect(foreignAccepted).toEqual([]);
    expect(await rows("pending_confirmations", { user_id: mallory.userId })).toHaveLength(0);
  });

  it("each id field is ownership-checked on its own", async () => {
    const checked = new Set<string>();
    const unchecked: string[] = [];
    for (const { name, args } of proposals) {
      const action = MCP_ACTIONS.find((a) => a.name === name)!;
      for (const [key, value] of Object.entries(args)) {
        if (!ID_KEY.test(key) || checked.has(`${name}.${key}`)) continue;
        checked.add(`${name}.${key}`);
        const refusedIt = await assertOwnedReferences(alice.web.serviceRoleSupabase, mallory.userId, { [key]: value }, action.refs).then(
          () => false,
          (error: { code?: string }) => error.code === "record_not_found",
        );
        if (!refusedIt) unchecked.push(`${name}.${key}`);
      }
    }
    expect(unchecked).toEqual([]);
    // Optional id fields no execution case supplied must be checked too.
    const missing = MCP_ACTIONS.flatMap((a) => Object.keys(a.shape).filter((k) => ID_KEY.test(k)).map((k) => `${a.name}.${k}`)).filter(
      (entry) => !checked.has(entry),
    );
    for (const entry of missing) {
      const [name, key] = entry.split(".") as [string, string];
      const action = MCP_ACTIONS.find((a) => a.name === name)!;
      await expect(
        assertOwnedReferences(alice.web.serviceRoleSupabase, mallory.userId, { [key]: randomUUID() }, action.refs),
        entry,
      ).rejects.toMatchObject({ code: "record_not_found" });
    }
  });

  it("every read tool in tools/reads was exercised", () => {
    const registered: string[] = [];
    const fake = { registerTool: (name: string) => registered.push(name) } as unknown as McpServer;
    const ctx = {} as never;
    registerAccountCreditReadTools(fake, ctx);
    registerPlanningPreferenceReadTools(fake, ctx);
    registerVehicleEpfoReadTools(fake, ctx);
    expect(registered.filter((name) => !readToolNames.has(name))).toEqual([]);
    expect(registered.length).toBe(12);
  });

  it("with Privacy Mode on, reads keep ids usable and hide amounts", async () => {
    await admin.from("profiles").update({ privacy_mode_enabled: true }).eq("user_id", alice.userId);
    const idsIn = (value: unknown) => JSON.stringify(value).match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g) ?? [];
    const problems: string[] = [];
    for (const name of readToolNames) {
      if (name === "getVehicleDetails" || name === "listRefunds") continue; // need an argument; covered below
      const masked = await read(mcp, name);
      await admin.from("profiles").update({ privacy_mode_enabled: false }).eq("user_id", alice.userId);
      const clear = await read(mcp, name);
      await admin.from("profiles").update({ privacy_mode_enabled: true }).eq("user_id", alice.userId);
      const lost = [...new Set(idsIn(clear))].filter((id) => !JSON.stringify(masked).includes(id));
      if (lost.length) problems.push(`${name} masked ids: ${lost.join(", ")}`);
      const leaked = JSON.stringify(masked).match(/"[A-Za-z]*Minor":\s*"?-?\d+/g);
      if (leaked) problems.push(`${name} shows amounts: ${leaked.slice(0, 3).join(" ")}`);
    }
    const [refunded] = await rows("transaction_refunds", { user_id: alice.userId });
    // Payment sources were removed above; the masked reads must not pass on empty lists.
    const [card, payer] = await Promise.all([createCard(alice, mcp, "Masked Card"), createBank(alice, mcp, "Masked Bank")]);
    await seed("credit_card_payment_sources", { user_id: alice.userId, credit_card_account_id: card, payment_account_id: payer });
    const sources = JSON.stringify(await read(mcp, "listCardPaymentSources"));
    for (const id of [card, payer]) if (!sources.includes(id)) problems.push(`listCardPaymentSources masked id ${id}`);
    const vehicle = await seed("vehicles", { user_id: alice.userId, name: "Masked Car", vehicle_type: "car", fuel_type: "petrol", purchase_amount_minor: 4242, purchase_currency: "INR" });
    const fill = await seed("vehicle_fuel_entries", {
      user_id: alice.userId,
      vehicle_id: vehicle,
      occurred_at: new Date().toISOString(),
      odometer: 10,
      fuel_quantity_ml: 1000,
      total_cost_minor: 987_654,
      currency: "INR",
      fuel_type: "petrol",
      is_full_tank: true,
    });
    for (const [name, args, ids] of [
      ["getVehicleDetails", { vehicleId: vehicle }, [vehicle, fill]],
      ["listRefunds", { transactionId: refunded.original_transaction_id }, [refunded.id]],
    ] as const) {
      const text = JSON.stringify(await read(mcp, name, { ...args }));
      for (const id of ids) if (!text.includes(id)) problems.push(`${name} masked id ${id}`);
      const leaked = text.match(/"[A-Za-z]*Minor":\s*"?-?\d+/g);
      if (leaked) problems.push(`${name} shows amounts: ${leaked.slice(0, 3).join(" ")}`);
    }
    await admin.from("profiles").update({ privacy_mode_enabled: false }).eq("user_id", alice.userId);
    expect(problems).toEqual([]);
  });
});
