/**
 * Real browser + authenticated server actions + independently read persisted rows.
 * Requires playwright.credit-card.config.ts and the confirmed isolated environment.
 * There is NO CardProductPicker in this checkout: name, institution and network
 * are edited separately. The original customer screenshot was not supplied.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import type { Locator, Page } from "@playwright/test";
import {
  test, expect, openEdit, choose, save, minor, SAVE_ERROR, type CardShape,
} from "./fixtures/credit-card-edit";

const COMPLETE: CardShape = {
  institution: "HDFC Bank", last4: "2168", network: "visa",
  closeDay: 12, dueDay: 28, relationship: "same_month",
};

async function submit(page: Page) {
  await page.getByRole("dialog").getByRole("button", { name: "Save changes", exact: true }).click();
}

async function fillInstitution(dialog: Locator, value: string) {
  await dialog.getByRole("combobox", { name: "Institution", exact: true }).fill(value);
  await dialog.getByRole("heading", { name: "Edit account", exact: true }).click();
}

function metadata(args: unknown[]): Record<string, unknown> {
  if (!args[1] || typeof args[1] !== "object") throw new Error("QA expected metadata action arguments.");
  return args[1] as Record<string, unknown>;
}

test.describe("isolated credit card edit", () => {
  test("CCE-01 HDFC Pixel Credit Card with NULL network: choosing Visa saves without changing debt or identity", async ({ page, qa }, info) => {
    const id = await qa.seedCard("HDFC Pixel Credit Card");
    const before = await qa.account(id);
    await qa.signIn();
    const dialog = await openEdit(page, "HDFC Pixel Credit Card");
    await expect(dialog.getByLabel("Account or card name", { exact: true })).toHaveValue("HDFC Pixel Credit Card");
    await expect(dialog.getByRole("combobox", { name: "Institution", exact: true })).toHaveValue("");
    await expect(dialog.getByLabel("Card number ending", { exact: true })).toHaveValue("");
    await choose(page, "edit-card-network", "Visa");
    await save(page);
    expect(await qa.account(id)).toEqual({ ...before, card_network: "visa" });
    expect(qa.calls.map((call) => call.kind)).toEqual(["metadata"]);
    expect(await qa.transactionCount()).toBe(0);
    await openEdit(page, "HDFC Pixel Credit Card");
    await expect(page.getByLabel("Card network", { exact: true })).toContainText("Visa");
    await expect(page.getByLabel("Current outstanding balance", { exact: true })).toHaveValue("1200");
    await page.screenshot({ path: info.outputPath("hdfc-network-persisted.png"), fullPage: true });
  });

  const shapes: Array<{ title: string; shape: CardShape }> = [
    { title: "all identity/network/billing NULL", shape: { dueDay: null } },
    { title: "issuer-only identity and NULL network", shape: { institution: "HDFC Bank", dueDay: null } },
    { title: "last4-only identity and NULL network", shape: { last4: "0001", dueDay: null } },
    { title: "legacy payment day only", shape: {} },
    { title: "complete identity and separate billing days", shape: COMPLETE },
  ];
  for (const { title, shape } of shapes) {
    test(`CCE-02 unchanged then network-only save preserves ${title}`, async ({ page, qa }) => {
      const id = await qa.seedCard("QA Existing Card", shape);
      const before = await qa.account(id);
      await qa.signIn();
      await openEdit(page, "QA Existing Card");
      await save(page);
      expect(await qa.account(id)).toEqual(before);
      await openEdit(page, "QA Existing Card");
      await choose(page, "edit-card-network", "RuPay");
      await save(page);
      expect(await qa.account(id)).toEqual({ ...before, card_network: "rupay" });
      expect(qa.calls.map((call) => call.kind)).toEqual(["metadata", "metadata"]);
      expect(await qa.transactionCount()).toBe(0);
    });
  }

  const fields: Array<{
    title: string;
    change: (page: Page, dialog: Locator) => Promise<void>;
    patch: Record<string, unknown>;
    stages?: string[];
  }> = [
    { title: "name", change: async (_page, d) => d.getByLabel("Account or card name").fill("QA Renamed Card"), patch: { name: "QA Renamed Card" } },
    { title: "institution", change: async (_page, d) => fillInstitution(d, "ICICI Bank"), patch: { institution: "ICICI Bank" } },
    { title: "number ending with leading zeros", change: async (_page, d) => d.getByLabel("Card number ending").fill("0001"), patch: { last4: "0001" } },
    { title: "network", change: async (page) => choose(page, "edit-card-network", "Mastercard"), patch: { card_network: "mastercard" } },
    { title: "statement generation day", change: async (page) => choose(page, "edit-statement-close-day", "10th"), patch: { statement_close_day: 10 } },
    { title: "payment due day", change: async (page) => choose(page, "edit-bill-due-day", "24th"), patch: { payment_due_day: 24 } },
    { title: "payment due relationship", change: async (page) => choose(page, "edit-due-relationship", "Following calendar month"), patch: { due_date_relationship: "following_month" } },
    { title: "decimal outstanding", change: async (_page, d) => d.getByLabel("Current outstanding balance").fill("2500.50"), patch: { credit_used_minor: minor(250_050) }, stages: ["metadata", "creditUsed"] },
  ];
  for (const field of fields) {
    test(`CCE-03 ${field.title} saves independently without changing unrelated fields`, async ({ page, qa }) => {
      const id = await qa.seedCard("QA Independent Card", COMPLETE);
      const before = await qa.account(id);
      await qa.signIn();
      const dialog = await openEdit(page, "QA Independent Card");
      await field.change(page, dialog);
      await save(page);
      expect(await qa.account(id)).toEqual({ ...before, ...field.patch });
      expect(qa.calls.map((call) => call.kind)).toEqual(field.stages ?? ["metadata"]);
      expect(await qa.transactionCount()).toBe(0);
    });
  }

  test("CCE-04 payment source set and remove do not move money or alter card metadata", async ({ page, qa }) => {
    const bankId = await qa.seedBank();
    const id = await qa.seedCard("QA Payment Card", COMPLETE);
    const before = await qa.account(id);
    const bankBefore = await qa.account(bankId);
    await qa.signIn();
    await openEdit(page, "QA Payment Card");
    await choose(page, "edit-payment-source", "QA Savings (•••• 1111)");
    await save(page);
    expect(await qa.paymentSource(id)).toBe(bankId);
    await openEdit(page, "QA Payment Card");
    await expect(page.getByLabel("Pay from account", { exact: true })).toContainText("QA Savings");
    await choose(page, "edit-payment-source", "Not configured");
    await save(page);
    expect(await qa.paymentSource(id)).toBeNull();
    expect(await qa.account(id)).toEqual(before);
    expect(await qa.account(bankId)).toEqual(bankBefore);
    expect(await qa.transactionCount()).toBe(0);
    expect(qa.calls.map((call) => call.kind)).toEqual(["metadata", "paymentSource", "metadata", "removePaymentSource"]);
  });

  test("CCE-05 all editable fields save together across metadata, debt correction and payment source", async ({ page, qa }) => {
    const bankId = await qa.seedBank();
    const id = await qa.seedCard("QA Combined Card", COMPLETE);
    const before = await qa.account(id);
    const bankBefore = await qa.account(bankId);
    await qa.signIn();
    const dialog = await openEdit(page, "QA Combined Card");
    await dialog.getByLabel("Account or card name").fill("QA Travel Card");
    await fillInstitution(dialog, "ICICI Bank");
    await dialog.getByLabel("Card number ending").fill("2468");
    await choose(page, "edit-card-network", "Mastercard");
    await dialog.getByLabel("Current outstanding balance").fill("99.99");
    await choose(page, "edit-statement-close-day", "2nd");
    await choose(page, "edit-bill-due-day", "22nd");
    await choose(page, "edit-due-relationship", "Following calendar month");
    await choose(page, "edit-payment-source", "QA Savings (•••• 1111)");
    await save(page);
    expect(await qa.account(id)).toEqual({
      ...before, name: "QA Travel Card", institution: "ICICI Bank", last4: "2468",
      card_network: "mastercard", credit_used_minor: minor(9_999), statement_close_day: 2,
      payment_due_day: 22, due_date_relationship: "following_month",
    });
    expect(await qa.paymentSource(id)).toBe(bankId);
    expect(await qa.account(bankId)).toEqual(bankBefore);
    expect(await qa.transactionCount()).toBe(0);
    expect(qa.calls.map((call) => call.kind)).toEqual(["metadata", "creditUsed", "paymentSource"]);
    await openEdit(page, "QA Travel Card");
    await expect(page.getByLabel("Institution", { exact: true })).toHaveValue("ICICI Bank");
    await expect(page.getByLabel("Current outstanding balance", { exact: true })).toHaveValue("99.99");
    await expect(page.getByLabel("Card network", { exact: true })).toContainText("Mastercard");
  });

  test("CCE-06 a newly browser-created individual card can be edited and reloaded", async ({ page, qa }) => {
    await qa.signIn();
    await page.goto("/settings/accounts");
    await page.getByRole("button", { name: "+ Add account", exact: true }).click();
    const add = page.getByRole("dialog");
    await add.getByRole("tab", { name: "Credit card", exact: true }).click();
    await add.getByLabel("Card name", { exact: true }).fill("QA New HDFC Card");
    await add.getByRole("combobox", { name: "Institution", exact: true }).fill("HDFC Bank");
    await add.getByRole("heading").first().click();
    await choose(page, "cc-network", "Visa");
    await add.getByLabel("Card number ending", { exact: true }).fill("5555");
    await add.locator("#cc-limit").fill("50000");
    await add.getByRole("button", { name: "Add card", exact: true }).click();
    await expect(add).toHaveCount(0, { timeout: 20_000 });
    const created = await qa.cards();
    expect(created).toHaveLength(1);
    expect(created[0]).toMatchObject({
      user_id: qa.userId, type: "credit_card", name: "QA New HDFC Card",
      institution: "HDFC Bank", last4: "5555", card_network: "visa",
      credit_limit_minor: minor(5_000_000), credit_used_minor: 0,
    });
    await openEdit(page, "QA New HDFC Card");
    await page.getByLabel("Card number ending", { exact: true }).fill("6666");
    await choose(page, "edit-card-network", "RuPay");
    await save(page);
    expect(await qa.account(created[0]!.id as string)).toEqual({
      ...created[0], last4: "6666", card_network: "rupay",
    });
    await openEdit(page, "QA New HDFC Card");
    await expect(page.getByLabel("Card number ending", { exact: true })).toHaveValue("6666");
    await expect(page.getByLabel("Card network", { exact: true })).toContainText("RuPay");
  });

  test("CCE-07 shared member unchanged and combined edit preserve sibling, membership and shared limit", async ({ page, qa }) => {
    const { cardId, siblingId, relationshipId } = await qa.seedShared();
    const before = await qa.account(cardId);
    const sibling = await qa.account(siblingId);
    const relationship = await qa.sharedState(relationshipId);
    await qa.signIn();
    await openEdit(page, "QA Shared Card", true);
    await save(page);
    expect(await qa.account(cardId)).toEqual(before);
    const dialog = await openEdit(page, "QA Shared Card", true);
    await dialog.getByLabel("Account or card name").fill("QA Shared Travel");
    await choose(page, "edit-card-network", "RuPay");
    await dialog.getByLabel("Current outstanding balance").fill("550");
    await choose(page, "edit-bill-due-day", "22nd");
    await save(page);
    expect(await qa.account(cardId)).toEqual({
      ...before, name: "QA Shared Travel", card_network: "rupay",
      credit_used_minor: minor(55_000), payment_due_day: 22,
    });
    expect(await qa.account(siblingId)).toEqual(sibling);
    expect(await qa.sharedState(relationshipId)).toEqual(relationship);
    expect((await qa.account(cardId)).credit_limit_minor).toBeNull();
    expect(await qa.transactionCount()).toBe(0);
  });

  test("CCE-08 partial legacy identity can be completed one field at a time", async ({ page, qa }) => {
    const id = await qa.seedCard("QA Partial Identity", { dueDay: null });
    const before = await qa.account(id);
    await qa.signIn();
    let dialog = await openEdit(page, "QA Partial Identity");
    await fillInstitution(dialog, "HDFC Bank");
    await save(page);
    expect(await qa.account(id)).toEqual({ ...before, institution: "HDFC Bank" });
    dialog = await openEdit(page, "QA Partial Identity");
    await dialog.getByLabel("Card number ending").fill("0001");
    await save(page);
    expect(await qa.account(id)).toEqual({ ...before, institution: "HDFC Bank", last4: "0001" });
  });

  for (const invalid of [
    { title: "blank name", field: "Account or card name", value: "", error: "Enter a name." },
    { title: "overlong institution", field: "Institution", value: "A".repeat(101), error: "Institution name is too long." },
    { title: "malformed last4", field: "Card number ending", value: "12a4", error: "Enter exactly 4 digits (numbers only, no spaces)." },
  ]) {
    test(`CCE-09 ${invalid.title} gives an associated error and performs no save writes`, async ({ page, qa }) => {
      const id = await qa.seedCard("QA Invalid Card", COMPLETE);
      const before = await qa.account(id);
      await qa.signIn();
      const dialog = await openEdit(page, "QA Invalid Card");
      const field = dialog.getByLabel(invalid.field, { exact: true });
      await field.fill(invalid.value);
      await submit(page);
      await expect(dialog.getByText(invalid.error, { exact: true })).toBeVisible();
      await expect(field).toHaveAttribute("aria-invalid", "true");
      await expect(field).toBeFocused();
      expect(qa.calls).toEqual([]);
      expect(await qa.account(id)).toEqual(before);
      await expect(page.getByText(SAVE_ERROR, { exact: true })).toHaveCount(0);
    });
  }

  for (const fieldName of ["Institution", "Card number ending"]) {
    test(`CCE-10 clearing completed ${fieldName} is refused with focus and no financial write`, async ({ page, qa }) => {
      const id = await qa.seedCard("QA Complete Identity", COMPLETE);
      const before = await qa.account(id);
      await qa.signIn();
      const dialog = await openEdit(page, "QA Complete Identity");
      const field = dialog.getByLabel(fieldName, { exact: true });
      await field.fill("");
      await dialog.getByLabel("Current outstanding balance").fill("99");
      await submit(page);
      await expect(dialog.getByText(/they can't be cleared, only changed/)).toBeVisible();
      await expect(field).toHaveAttribute("aria-invalid", "true");
      await expect(field).toBeFocused();
      await expect(field).toHaveAttribute("aria-describedby", /edit-(institution|last4)-error/);
      expect(qa.calls.map((call) => call.kind)).toEqual(["metadata"]);
      expect(await qa.account(id)).toEqual(before);
      await expect(page.getByText(SAVE_ERROR, { exact: true })).toHaveCount(0);
    });
  }

  test("CCE-11 nullable network and billing are accepted by the authenticated action (no UI clear option)", async ({ page, qa }, info) => {
    info.annotations.push({ type: "scope", description: "Wire-level NULL test: network and billing selectors have no clear option; no product picker or UI redesign is assumed." });
    const id = await qa.seedCard("QA Nullable Card", COMPLETE);
    const before = await qa.account(id);
    await qa.signIn();
    await openEdit(page, "QA Nullable Card");
    await choose(page, "edit-card-network", "Mastercard");
    qa.rewriteNext("metadata", (args) => Object.assign(metadata(args), {
      cardNetwork: null, statementCloseDay: null, paymentDueDay: null, dueDateRelationship: null,
    }));
    await save(page);
    expect(await qa.account(id)).toEqual({
      ...before, card_network: null, statement_close_day: null, payment_due_day: null, due_date_relationship: null,
    });
    await openEdit(page, "QA Nullable Card");
    await expect(page.getByLabel("Card network", { exact: true })).toContainText("Select network");
    await save(page);
    expect((await qa.account(id)).card_network).toBeNull();
  });

  test("CCE-12 impossible same-month billing is rejected without metadata or debt mutation", async ({ page, qa }) => {
    const id = await qa.seedCard("QA Billing Validation", COMPLETE);
    const before = await qa.account(id);
    await qa.signIn();
    const dialog = await openEdit(page, "QA Billing Validation");
    await dialog.getByLabel("Account or card name").fill("Must not persist");
    await dialog.getByLabel("Current outstanding balance").fill("99");
    await choose(page, "edit-statement-close-day", "28th");
    await choose(page, "edit-bill-due-day", "Last day of month");
    await submit(page);
    await expect(page.getByText(/cannot produce a payment date after statement close/)).toBeVisible();
    expect(await qa.account(id)).toEqual(before);
    expect(qa.calls.map((call) => call.kind)).toEqual(["metadata"]);
    await expect(page.getByText(SAVE_ERROR, { exact: true })).toHaveCount(0);
  });

  for (const invalid of [
    { title: "INR precision", value: "12.345" },
    { title: "schema upper bound", value: "10000000000.01" },
    { title: "unsafe integer", value: "90071992547409.92" },
  ]) {
    test(`CCE-13 invalid outstanding ${invalid.title} blocks ALL writes rather than saving zero`, async ({ page, qa }) => {
      const id = await qa.seedCard("QA Invalid Outstanding", COMPLETE);
      const before = await qa.account(id);
      await qa.signIn();
      const dialog = await openEdit(page, "QA Invalid Outstanding");
      await dialog.getByLabel("Account or card name").fill("Must not persist");
      const amount = dialog.getByLabel("Current outstanding balance", { exact: true });
      await amount.fill(invalid.value);
      await submit(page);
      await expect(amount).toHaveAttribute("aria-invalid", "true");
      await expect(amount).toHaveAttribute("aria-describedby", /edit-value-error/);
      const error = dialog.locator("#edit-value-error");
      await expect(error).toBeVisible();
      await expect(error).toContainText(/decimal|amount|large|range/i);
      await expect(amount).toBeFocused();
      expect(qa.calls).toEqual([]);
      expect(await qa.account(id)).toEqual(before);
      expect(await qa.transactionCount()).toBe(0);
      await expect(page.getByText(SAVE_ERROR, { exact: true })).toHaveCount(0);
    });
  }

  for (const valid of [
    { title: "zero", display: "0", expected: minor(0) },
    { title: "decimal", display: "12.34", expected: minor(1_234) },
  ]) {
    test(`CCE-14 valid ${valid.title} outstanding corrects exact minor units and recovers after invalid input`, async ({ page, qa }) => {
      const id = await qa.seedCard("QA Valid Outstanding", COMPLETE);
      const before = await qa.account(id);
      await qa.signIn();
      const dialog = await openEdit(page, "QA Valid Outstanding");
      const amount = dialog.getByLabel("Current outstanding balance", { exact: true });
      await amount.fill("12.345");
      await submit(page);
      await expect(amount).toHaveAttribute("aria-invalid", "true");
      expect(qa.calls).toEqual([]);
      await amount.fill(valid.display);
      await save(page);
      expect(await qa.account(id)).toEqual({ ...before, credit_used_minor: valid.expected });
      expect(qa.calls.map((call) => call.kind)).toEqual(["metadata", "creditUsed"]);
      expect(await qa.transactionCount()).toBe(0);
      await openEdit(page, "QA Valid Outstanding");
      await expect(page.getByLabel("Current outstanding balance", { exact: true })).toHaveValue(valid.display);
    });
  }

  test("CCE-15 metadata validation failure stops debt/source stages; correcting it retries successfully", async ({ page, qa }) => {
    const bankId = await qa.seedBank();
    const id = await qa.seedCard("QA Stage One", COMPLETE);
    const before = await qa.account(id);
    await qa.signIn();
    const dialog = await openEdit(page, "QA Stage One");
    await dialog.getByLabel("Account or card name").fill("QA Retry Card");
    await dialog.getByLabel("Current outstanding balance").fill("99");
    await choose(page, "edit-card-network", "Mastercard");
    await choose(page, "edit-payment-source", "QA Savings (•••• 1111)");
    qa.rewriteNext("metadata", (args) => { metadata(args).cardNetwork = "not-a-network"; });
    await submit(page);
    await expect(page.getByText("Select a card network.", { exact: true })).toBeVisible();
    expect(await qa.account(id)).toEqual(before);
    expect(await qa.paymentSource(id)).toBeNull();
    expect(qa.calls.map((call) => call.kind)).toEqual(["metadata"]);
    await save(page);
    expect(await qa.account(id)).toEqual({
      ...before, name: "QA Retry Card", card_network: "mastercard", credit_used_minor: minor(9_900),
    });
    expect(await qa.paymentSource(id)).toBe(bankId);
    expect(qa.calls.map((call) => call.kind)).toEqual(["metadata", "metadata", "creditUsed", "paymentSource"]);
  });

  test("CCE-16 debt-stage failure keeps saved metadata, stops payment source, and retry completes", async ({ page, qa }, info) => {
    info.annotations.push({ type: "existing behavior", description: "Save is sequential, not atomic: successful metadata remains after a later failure." });
    const bankId = await qa.seedBank();
    const id = await qa.seedCard("QA Stage Two", COMPLETE);
    const before = await qa.account(id);
    await qa.signIn();
    const dialog = await openEdit(page, "QA Stage Two");
    await dialog.getByLabel("Account or card name").fill("QA Partial Save");
    await dialog.getByLabel("Current outstanding balance").fill("99");
    await choose(page, "edit-payment-source", "QA Savings (•••• 1111)");
    qa.rewriteNext("creditUsed", (args) => { args[1] = minor(1_000_000_000_001); });
    await submit(page);
    await expect(page.getByText("That amount is too large.", { exact: true })).toBeVisible();
    await expect(dialog).toBeVisible();
    expect(await qa.account(id)).toEqual({ ...before, name: "QA Partial Save" });
    expect(await qa.paymentSource(id)).toBeNull();
    expect(qa.calls.map((call) => call.kind)).toEqual(["metadata", "creditUsed"]);
    await save(page);
    expect(await qa.account(id)).toEqual({ ...before, name: "QA Partial Save", credit_used_minor: minor(9_900) });
    expect(await qa.paymentSource(id)).toBe(bankId);
    expect(await qa.transactionCount()).toBe(0);
  });

  test("CCE-17 foreign payment source is rejected after metadata/debt save; victim unchanged and retry safe", async ({ page, qa }, info) => {
    info.annotations.push({ type: "existing behavior", description: "Payment-source ownership rejection does not roll back earlier metadata/debt corrections." });
    const victim = await qa.createUser();
    const foreignBank = await qa.seedBank(victim);
    const victimBefore = await qa.account(foreignBank, victim);
    const bankId = await qa.seedBank();
    const bankBefore = await qa.account(bankId);
    const id = await qa.seedCard("QA Stage Three", COMPLETE);
    const before = await qa.account(id);
    await qa.signIn();
    const dialog = await openEdit(page, "QA Stage Three");
    await dialog.getByLabel("Account or card name").fill("QA Source Retry");
    await dialog.getByLabel("Current outstanding balance").fill("99");
    await choose(page, "edit-payment-source", "QA Savings (•••• 1111)");
    qa.rewriteNext("paymentSource", (args) => { args[1] = foreignBank; });
    await submit(page);
    await expect(page.getByText("Payment account must be a bank or cash account.", { exact: true })).toBeVisible();
    await expect(dialog).toBeVisible();
    expect(await qa.account(id)).toEqual({ ...before, name: "QA Source Retry", credit_used_minor: minor(9_900) });
    expect(await qa.paymentSource(id)).toBeNull();
    expect(await qa.account(foreignBank, victim)).toEqual(victimBefore);
    await save(page);
    expect(await qa.paymentSource(id)).toBe(bankId);
    expect(await qa.account(bankId)).toEqual(bankBefore);
    expect(await qa.account(foreignBank, victim)).toEqual(victimBefore);
    expect(await qa.transactionCount()).toBe(0);
  });

  test("CCE-18 tampered metadata account ID cannot update another user's card", async ({ page, qa }) => {
    const victim = await qa.createUser();
    const victimCard = await qa.seedCard("QA Victim Card", COMPLETE, victim);
    const victimBefore = await qa.account(victimCard, victim);
    const id = await qa.seedCard("QA Own Card", COMPLETE);
    const before = await qa.account(id);
    await qa.signIn();
    const dialog = await openEdit(page, "QA Own Card");
    await dialog.getByLabel("Account or card name").fill("Must not persist");
    await choose(page, "edit-card-network", "Mastercard");
    qa.rewriteNext("metadata", (args) => { args[0] = victimCard; });
    await submit(page);
    await expect(page.getByText("That account no longer exists.", { exact: true })).toBeVisible();
    await expect(dialog).toBeVisible();
    expect(await qa.account(id)).toEqual(before);
    expect(await qa.account(victimCard, victim)).toEqual(victimBefore);
    expect(qa.calls.map((call) => call.kind)).toEqual(["metadata"]);
  });

  test("CCE-19 keyboard cancel restores opener focus and discards all unsaved changes", async ({ page, qa }) => {
    const id = await qa.seedCard("QA Cancel Card", COMPLETE);
    const before = await qa.account(id);
    await qa.signIn();
    const dialog = await openEdit(page, "QA Cancel Card");
    await dialog.getByLabel("Account or card name").fill("Must not persist");
    await dialog.getByLabel("Current outstanding balance").fill("0");
    await dialog.getByLabel("Card network", { exact: true }).focus();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("listbox")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog.getByLabel("Card network", { exact: true })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(page.getByRole("button", { name: /^Actions for QA Cancel Card/ })).toBeFocused();
    expect(qa.calls).toEqual([]);
    expect(await qa.account(id)).toEqual(before);
    await openEdit(page, "QA Cancel Card");
    await expect(page.getByLabel("Account or card name", { exact: true })).toHaveValue("QA Cancel Card");
    await expect(page.getByLabel("Current outstanding balance", { exact: true })).toHaveValue("1200");
  });

  test("CCE-20 credit-card drawer has no axe violations or horizontal overflow", async ({ page, qa }, info) => {
    await qa.seedCard("QA Accessible Card", COMPLETE);
    await qa.seedBank();
    await qa.signIn();
    const dialog = await openEdit(page, "QA Accessible Card");
    // Use the already-installed jest-axe transitive axe-core, no dependency changes.
    const jestAxeDirectory = path.dirname(require.resolve("jest-axe"));
    const source = readFileSync(require.resolve("axe-core/axe.min.js", { paths: [jestAxeDirectory] }), "utf8");
    await page.evaluate(source);
    const violations = await page.evaluate(async () => {
      const axe = (window as unknown as {
        axe: { run: (element: Element, options: object) => Promise<{ violations: Array<{ id: string; impact: string; nodes: Array<{ target: string[]; failureSummary: string }> }> }> };
      }).axe;
      const element = document.querySelector('[role="dialog"]');
      if (!element) throw new Error("QA drawer unavailable for axe.");
      const result = await axe.run(element, { resultTypes: ["violations"] });
      return result.violations;
    });
    await info.attach("axe-violations", { body: JSON.stringify(violations, null, 2), contentType: "application/json" });
    expect(violations).toEqual([]);
    expect(await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
    await page.screenshot({ path: info.outputPath("credit-card-drawer.png"), fullPage: true });
  });
});
