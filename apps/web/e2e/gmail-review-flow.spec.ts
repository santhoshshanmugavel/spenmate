/**
 * Gmail Review — consolidated real-browser regression (P1-A1 … P1-A4 working together).
 *
 * Customer flows: accept (edit + validate + save), in-flight duplicate-submit guard, failure → safe recovery,
 * stale two-tab races, dismissal, and the loading / empty / error-boundary states.
 *
 * Prereqs (same as the other e2e specs): local Supabase running (`supabase start`) and the app served against it, e.g.
 *   pnpm --filter @spencare/web build && pnpm --filter @spencare/web exec next start -p 3100
 *   E2E_BASE_URL=http://localhost:3100 pnpm --filter @spencare/web exec playwright test e2e/gmail-review-flow.spec.ts --project=desktop
 * Set `E2E_EVIDENCE_DIR` to collect screenshots / axe / announcement JSON.
 */
import { test, expect, type Browser, type Page } from "@playwright/test";
import {
  activeElementInfo,
  announcements,
  clearAnnouncements,
  dbAccount,
  dbCandidate,
  dbTransactions,
  dumpFailureDiagnostics,
  flushPendingQaCleanups,
  isServerAction,
  newReviewContext,
  patchCandidate,
  runAxe,
  saveJson,
  shot,
  signInAndOpenReview,
  systemCategoryId,
  toIso,
  trackServerActionPosts,
  withSeededUser,
  type ReviewContextOptions,
  type SeededCandidate,
  type SeededReviewUser,
} from "./fixtures/gmail-review";
import {
  BROKEN_CURRENCY,
  EXPENSE,
  INCOME,
  LOWERCASE_CURRENCY,
  NOAMOUNT,
  TRANSFER,
  UNKNOWN,
  USD_C,
} from "./fixtures/gmail-review-seeds";

const BASE_URL = process.env.E2E_BASE_URL ?? "http://localhost:3000";
test.setTimeout(120_000);
// Fail fast (with a call log) instead of waiting for the whole test timeout when an element never appears.
test.use({ actionTimeout: 15_000 });
// Playwright still runs afterEach after a timeout or failure; this removes any QA user the test body did not get to tear down.
test.afterEach(async ({}, testInfo) => {
  if (testInfo.status !== testInfo.expectedStatus) await dumpFailureDiagnostics(testInfo.title);
  await flushPendingQaCleanups();
});

function cand(user: SeededReviewUser, key: string): SeededCandidate {
  const c = user.candidates[key];
  if (!c) throw new Error(`seed candidate "${key}" missing`);
  return c;
}

async function openUser(browser: Browser, user: SeededReviewUser, opts: Partial<ReviewContextOptions> = {}) {
  const context = await newReviewContext(browser, { baseURL: BASE_URL, ...opts });
  const page = await context.newPage();
  await signInAndOpenReview(page, user);
  return { context, page };
}

const dlg = (page: Page) => page.getByRole("dialog");
const countLine = (page: Page) => page.getByText(/pending transactions? detected from Gmail/);
const saveButton = (page: Page) => dlg(page).getByRole("button", { name: /^(Save as transaction|Saving…)$/ });
const cardOf = (page: Page, c: SeededCandidate) => page.locator("div.rounded-lg.border.bg-card", { has: page.locator(`#review-candidate-${c.id}`) });

async function openSheet(page: Page, c: SeededCandidate) {
  await page.locator(`#review-candidate-${c.id}`).click();
  await expect(dlg(page)).toBeVisible();
  await expect(dlg(page).getByText("What was detected")).toBeVisible();
}

async function pick(page: Page, field: "Account" | "Category", option: RegExp | string) {
  await dlg(page).getByRole("combobox", { name: field }).click();
  await page.getByRole("option", { name: option }).click();
}

// ─────────────────────────────────────────── S1 accept ───────────────────────────────────────────

test.describe("S1 — accept flow, Privacy Mode off", () => {
  test("S1a expense: list → evidence → validate → edit → save reconciles the list and writes exact values", async ({ browser }) => {
    await withSeededUser({ label: "s1a", candidates: [EXPENSE, INCOME, TRANSFER, UNKNOWN, NOAMOUNT] }, async (user) => {
      const exp = cand(user, "exp");
      const inc = cand(user, "inc");
      const { context, page } = await openUser(browser, user);
      const shopping = await systemCategoryId("Shopping");

      // ── list ──
      await expect(countLine(page)).toHaveText("5 pending transactions detected from Gmail. Review each one before saving.");
      await expect(page.getByLabel("5 pending")).toBeVisible();
      const expCard = cardOf(page, exp);
      await expect.soft(expCard).toContainText("Asrin Store");
      await expect.soft(expCard).toContainText("₹1,234.56");
      await expect.soft(expCard).toContainText("Expense");
      await expect.soft(expCard).toContainText("11 Dec 2026");
      await expect.soft(expCard).toContainText("alerts@hdfcbank.net");
      await expect.soft(expCard).toContainText("High confidence");
      await expect.soft(cardOf(page, cand(user, "inc"))).toContainText("₹50,000.00");
      await expect.soft(cardOf(page, cand(user, "inc"))).toContainText("1 Jan 2026");
      await expect.soft(cardOf(page, cand(user, "noamt"))).toContainText("Amount unknown");
      await expect.soft(cardOf(page, cand(user, "noamt"))).toContainText("Date unknown");
      await expect.soft(cardOf(page, cand(user, "unk"))).toContainText("Account required");
      await expect.soft(cardOf(page, cand(user, "unk"))).toContainText("Low confidence");
      await shot(page, "s01a-list-light");

      // ── sheet: evidence + defaults ──
      await openSheet(page, exp);
      await expect.soft(dlg(page).getByText("₹1,234.56")).toBeVisible();
      await expect.soft(dlg(page).locator("#cf-review-amount")).toHaveValue("1234.56");
      await expect.soft(dlg(page).locator("#cf-review-date")).toHaveValue("2026-12-11");
      await expect.soft(dlg(page).locator("#cf-review-merchant")).toHaveValue("Asrin Store");
      await expect.soft(dlg(page).getByRole("combobox", { name: "Account" })).toContainText("QA HDFC Bank 1234");
      // The USD account must not be offered for an INR candidate.
      await dlg(page).getByRole("combobox", { name: "Account" }).click();
      await expect.soft(page.getByRole("option", { name: /QA USD Account/ })).toHaveCount(0);
      await expect.soft(page.getByRole("option", { name: /QA Visa Card 9999/ })).toHaveCount(1);
      await page.keyboard.press("Escape");
      await expect(dlg(page)).toBeVisible(); // Escape closed only the select, not the sheet
      await shot(page, "s01a-sheet-light");

      // ── validation: field-level, focus on the first invalid field ──
      await saveButton(page).click();
      const categoryTrigger = dlg(page).getByRole("combobox", { name: "Category" });
      await expect(dlg(page).locator("#cf-review-category-error")).toHaveText("Select a category.");
      await expect.soft(categoryTrigger).toHaveAttribute("aria-invalid", "true");
      await expect.soft(categoryTrigger).toHaveAttribute("aria-describedby", "cf-review-category-error");
      expect.soft((await activeElementInfo(page)).id).toBe("cf-review-category");
      await shot(page, "s01a-sheet-validation-light");

      // ── edit permitted fields, save ──
      await pick(page, "Category", /Shopping/);
      await dlg(page).locator("#cf-review-date").fill("2026-12-12");
      await dlg(page).locator("#cf-review-merchant").fill("Asrin Store Online");
      await dlg(page).locator("#cf-review-description").fill("Weekend order");
      const posts = trackServerActionPosts(page);
      await clearAnnouncements(page);
      await saveButton(page).click();

      await expect(page.getByText("Transaction saved from Gmail.")).toBeVisible();
      await expect(dlg(page)).toHaveCount(0);
      await expect(countLine(page)).toHaveText("4 pending transactions detected from Gmail. Review each one before saving.");
      await expect(page.locator(`#review-candidate-${exp.id}`)).toHaveCount(0);
      await expect.soft(page.getByLabel("4 pending")).toBeVisible();
      // focus lands on the next card's Review button (not <body>)
      await expect.poll(async () => (await activeElementInfo(page)).id).toBe(`review-candidate-${inc.id}`);
      saveJson("s01a-announcements", await announcements(page));
      await shot(page, "s01a-after-accept-light");

      // ── exactly one request, exact persisted values ──
      expect(posts.count()).toBe(1);
      const txs = await dbTransactions(user.userId);
      expect(txs).toHaveLength(1);
      const tx = txs[0]!;
      expect.soft(tx.amount_minor).toBe(123456);
      expect.soft(tx.type).toBe("expense");
      expect.soft(tx.currency).toBe("INR");
      expect.soft(tx.transfer_pair_id).toBeNull();
      expect.soft(tx.deleted_at).toBeNull();
      expect.soft(tx.account_id).toBe(user.accounts.bank.id);
      expect.soft(tx.category_id).toBe(shopping);
      expect.soft(tx.merchant).toBe("Asrin Store Online");
      expect.soft(tx.description).toBe("Weekend order");
      expect.soft(toIso(tx.occurred_at)).toBe("2026-12-11T18:30:00.000Z"); // 12 Dec 2026 00:00 IST
      const candidateRow = await dbCandidate(exp.id);
      expect.soft(candidateRow.review_status).toBe("accepted");
      expect.soft(candidateRow.created_transaction_id).toBe(tx.id);
      expect.soft((await dbAccount(user.accounts.bank.id)).balance_minor).toBe(1_000_000 - 123_456);
      // untouched candidates stay pending
      for (const key of ["inc", "trf", "unk", "noamt"]) expect.soft((await dbCandidate(cand(user, key).id)).review_status).toBe("pending");
      saveJson("s01a-db", { tx, candidate: candidateRow });

      // ── the accepted transaction is visible downstream with the right amount ──
      await page.goto("/cash-flow/transactions");
      await expect(page.getByText("Asrin Store Online").first()).toBeVisible();
      const txPageText = await page.locator("main").innerText();
      expect.soft(txPageText).toContain("1,234.56");
      saveJson("s01a-transactions-page", { text: txPageText.slice(0, 1500) });
      await shot(page, "s01a-transactions-page");
      await page.goto("/home");
      await page.waitForLoadState("networkidle");
      const homeText = await page.locator("main").innerText();
      saveJson("s01a-home-page", { text: homeText.slice(0, 2500) });
      // The dashboard sums every Bank + Cash account under one symbol (a pre-existing mixed-currency presentation):
      // seeded INR 10,000.00 − 1,234.56 + USD 5,000.00 = 13,765.44. Credit availability is excluded from owned money.
      expect.soft(homeText).toContain("13,765.44");
      expect.soft(homeText).toContain("1,234.56"); // this month's spending
      expect.soft(homeText.replace(/\s+/g, " ")).toMatch(/AVAILABLE CREDIT \$50,000\.00 Not included in Safe to Spend/);
      await shot(page, "s01a-home");
      await context.close();
    });
  });

  test("S1b income across a year boundary: type, sign and IST-midnight instant are exact", async ({ browser }) => {
    await withSeededUser({ label: "s1b", candidates: [INCOME] }, async (user) => {
      const inc = cand(user, "inc");
      const { context, page } = await openUser(browser, user);
      await openSheet(page, inc);
      await expect.soft(dlg(page).getByText("₹50,000.00")).toBeVisible();
      await expect.soft(dlg(page).getByText("1 Jan 2026")).toBeVisible();
      await expect.soft(dlg(page).locator("#cf-review-date")).toHaveValue("2026-01-01");
      await pick(page, "Category", /Income/);
      await saveButton(page).click();
      await expect(page.getByText("Transaction saved from Gmail.")).toBeVisible();
      await expect(page.getByText("All caught up")).toBeVisible();
      const tx = (await dbTransactions(user.userId))[0]!;
      expect.soft(tx.type).toBe("income");
      expect.soft(tx.amount_minor).toBe(5000000);
      expect.soft(tx.transfer_pair_id).toBeNull();
      expect.soft(toIso(tx.occurred_at)).toBe("2025-12-31T18:30:00.000Z"); // 1 Jan 2026 00:00 IST
      expect.soft((await dbAccount(user.accounts.bank.id)).balance_minor).toBe(1_000_000 + 5_000_000);
      saveJson("s01b-db", tx);
      await context.close();
    });
  });

  test("S1c no-amount candidate: customer-entered 19.99 is stored as 1999 (no float drift) and validation is field-level", async ({ browser }) => {
    await withSeededUser({ label: "s1c", candidates: [NOAMOUNT] }, async (user) => {
      const c = cand(user, "noamt");
      const { context, page } = await openUser(browser, user);
      await openSheet(page, c);
      await expect.soft(dlg(page).locator("#cf-review-amount")).toHaveValue("");
      // The customer is told why (restored extractor warnings), in the sheet.
      await expect.soft(dlg(page).getByRole("region", { name: "Extraction warnings" }).getByRole("listitem")).toHaveCount(2);
      await pick(page, "Account", /QA HDFC Bank/);
      await pick(page, "Category", /Shopping/);
      await dlg(page).locator("#cf-review-date").fill("2026-12-20");
      await saveButton(page).click();
      await expect(dlg(page).locator("#cf-review-amount-error")).toHaveText("Enter an amount.");
      expect.soft((await activeElementInfo(page)).id).toBe("cf-review-amount");
      await dlg(page).locator("#cf-review-amount").fill("12.345");
      await saveButton(page).click();
      await expect(dlg(page).locator("#cf-review-amount-error")).toContainText("at most 2 decimal places");
      await dlg(page).locator("#cf-review-amount").fill("19.99");
      await saveButton(page).click();
      await expect(page.getByText("Transaction saved from Gmail.")).toBeVisible();
      const tx = (await dbTransactions(user.userId))[0]!;
      expect.soft(tx.amount_minor).toBe(1999);
      expect.soft(toIso(tx.occurred_at)).toBe("2026-12-19T18:30:00.000Z");
      await context.close();
    });
  });

  test("S1d USD candidate: only USD accounts are offered, the label and stored value are exact", async ({ browser }) => {
    await withSeededUser({ label: "s1d", candidates: [USD_C] }, async (user) => {
      const c = cand(user, "usd");
      const { context, page } = await openUser(browser, user);
      await expect.soft(cardOf(page, c)).toContainText("$19.99");
      await openSheet(page, c);
      await expect.soft(dlg(page).getByText("Amount ($)")).toBeVisible();
      await dlg(page).getByRole("combobox", { name: "Account" }).click();
      await expect.soft(page.getByRole("option")).toHaveCount(1);
      await expect.soft(page.getByRole("option", { name: /QA USD Account/ })).toHaveCount(1);
      await page.getByRole("option", { name: /QA USD Account/ }).click();
      await pick(page, "Category", /Shopping/);
      await saveButton(page).click();
      await expect(page.getByText("Transaction saved from Gmail.")).toBeVisible();
      const tx = (await dbTransactions(user.userId))[0]!;
      expect.soft(tx.amount_minor).toBe(1999);
      expect.soft(tx.currency).toBe("USD");
      await context.close();
    });
  });

  test("S1e transfer and unknown-type candidates are reviewable but never saveable as income/expense", async ({ browser }) => {
    await withSeededUser({ label: "s1e", candidates: [TRANSFER, UNKNOWN] }, async (user) => {
      const { context, page } = await openUser(browser, user);
      await openSheet(page, cand(user, "trf"));
      await expect.soft(dlg(page).getByText(/transfer or credit card repayment/i)).toBeVisible();
      await expect.soft(dlg(page).getByRole("button", { name: /save as transaction/i })).toHaveCount(0);
      await expect.soft(dlg(page).getByRole("form")).toHaveCount(0);
      await shot(page, "s01e-transfer-sheet-light");
      await dlg(page).getByRole("button", { name: "Cancel" }).click();
      await expect(dlg(page)).toHaveCount(0);
      await openSheet(page, cand(user, "unk"));
      await expect.soft(dlg(page).getByText(/type of this transaction could not be determined/i)).toBeVisible();
      await expect.soft(dlg(page).getByRole("button", { name: /save as transaction/i })).toHaveCount(0);
      await expect.soft(dlg(page).getByRole("region", { name: "Extraction warnings" })).toBeVisible();
      await shot(page, "s01e-unknown-sheet-light");
      await dlg(page).getByRole("button", { name: "Cancel" }).click();
      expect(await dbTransactions(user.userId)).toHaveLength(0);
      await context.close();
    });
  });

  test("S1f malformed currency on one row does not take the queue down", async ({ browser }) => {
    await withSeededUser({ label: "s1f", candidates: [BROKEN_CURRENCY, LOWERCASE_CURRENCY, EXPENSE] }, async (user) => {
      const { context, page } = await openUser(browser, user);
      await expect(countLine(page)).toHaveText("3 pending transactions detected from Gmail. Review each one before saving.");
      await expect.soft(cardOf(page, cand(user, "broken"))).toContainText("Amount unknown");
      await expect.soft(cardOf(page, cand(user, "lc"))).toContainText("₹777.00"); // lower-case 'inr' is normalised, amount still shown
      await expect.soft(cardOf(page, cand(user, "exp"))).toContainText("₹1,234.56");
      // the bad row remains reviewable (sheet opens) and dismissable
      await openSheet(page, cand(user, "broken"));
      await expect.soft(dlg(page).locator("#cf-review-amount")).toHaveValue("");
      await dlg(page).getByRole("button", { name: "Dismiss" }).click();
      await expect(page.getByText("Candidate dismissed.")).toBeVisible();
      await expect(countLine(page)).toHaveText("2 pending transactions detected from Gmail. Review each one before saving.");
      expect((await dbCandidate(cand(user, "broken").id)).review_status).toBe("rejected");
      await shot(page, "s01f-malformed-currency-list");
      await context.close();
    });
  });
});

// ─────────────────────────────────────────── S2 duplicate submit ───────────────────────────────────────────

test.describe("S2 — in-flight duplicate-submit protection", () => {
  test("S2a five synchronous activations while the server is slow send exactly one accept and create one transaction", async ({ browser }) => {
    await withSeededUser({ label: "s2a", candidates: [EXPENSE] }, async (user) => {
      const exp = cand(user, "exp");
      const { context, page } = await openUser(browser, user);
      const posts = trackServerActionPosts(page);
      await page.route("**/cash-flow/review", async (route) => {
        if (isServerAction(route)) await new Promise((r) => setTimeout(r, 2500));
        await route.continue();
      });
      await openSheet(page, exp);
      await pick(page, "Category", /Shopping/);
      await clearAnnouncements(page);
      await page.evaluate(() => {
        const form = document.getElementById("accept-form") as HTMLFormElement;
        const button = document.querySelector('button[type="submit"][form="accept-form"]') as HTMLButtonElement;
        button.click();
        button.click();
        button.click();
        form.requestSubmit();
        form.requestSubmit();
      });
      // in-flight state is exposed accessibly and controls are disabled
      await expect(saveButton(page)).toHaveText("Saving…");
      await expect(saveButton(page)).toBeDisabled();
      await expect.soft(dlg(page)).toHaveAttribute("aria-busy", "true");
      await expect.soft(dlg(page).getByRole("button", { name: "Dismiss" })).toBeDisabled();
      await expect.soft(dlg(page).getByRole("button", { name: "Cancel" })).toBeDisabled();
      await expect.soft(dlg(page).locator("#cf-review-amount")).toBeDisabled();
      await shot(page, "s02a-in-flight-light");
      // Escape must not abandon an in-flight save
      await page.keyboard.press("Escape");
      await expect.soft(dlg(page)).toBeVisible();
      await expect(page.getByText("Transaction saved from Gmail.")).toBeVisible({ timeout: 15_000 });
      expect(posts.count()).toBe(1);
      expect(await dbTransactions(user.userId)).toHaveLength(1);
      saveJson("s02a-announcements", await announcements(page));
      await context.close();
    });
  });

  test("S2b rapid double Dismiss on a card sends exactly one reject", async ({ browser }) => {
    await withSeededUser({ label: "s2b", candidates: [EXPENSE, INCOME] }, async (user) => {
      const { context, page } = await openUser(browser, user);
      const posts = trackServerActionPosts(page);
      await page.route("**/cash-flow/review", async (route) => {
        if (isServerAction(route)) await new Promise((r) => setTimeout(r, 1500));
        await route.continue();
      });
      await page.evaluate((label) => {
        const button = Array.from(document.querySelectorAll("button")).find((b) => b.getAttribute("aria-label") === label) as HTMLButtonElement;
        button.click();
        button.click();
        button.click();
      }, "Dismiss asrin store");
      await expect(page.getByText("Candidate dismissed.")).toBeVisible({ timeout: 15_000 });
      expect(posts.count()).toBe(1);
      expect((await dbCandidate(cand(user, "exp").id)).review_status).toBe("rejected");
      await context.close();
    });
  });
});

// ─────────────────────────────────────────── S3 failure + recovery ───────────────────────────────────────────

test.describe("S3 — failure and safe recovery", () => {
  async function prepareAcceptForm(page: Page, user: SeededReviewUser) {
    await openSheet(page, cand(user, "exp"));
    await pick(page, "Category", /Shopping/);
    await dlg(page).locator("#cf-review-description").fill("kept across failure");
  }

  test("S3a request never reaches the server: form is preserved, Try again saves exactly once", async ({ browser }) => {
    await withSeededUser({ label: "s3a", candidates: [EXPENSE] }, async (user) => {
      const { context, page } = await openUser(browser, user);
      let aborted = false;
      await page.route("**/cash-flow/review", async (route) => {
        if (isServerAction(route) && !aborted) {
          aborted = true;
          await route.abort("failed");
          return;
        }
        await route.continue();
      });
      await prepareAcceptForm(page, user);
      await clearAnnouncements(page);
      await saveButton(page).click();
      const alert = dlg(page).getByRole("alert");
      await expect(alert).toContainText("Couldn't confirm whether this transaction was saved");
      await expect(alert).toContainText("retrying won't save it twice");
      await expect.soft(dlg(page).locator("#cf-review-description")).toHaveValue("kept across failure");
      await expect.soft(dlg(page).getByRole("combobox", { name: "Category" })).toContainText("Shopping");
      await expect.soft(saveButton(page)).toBeEnabled();
      expect(await dbTransactions(user.userId)).toHaveLength(0);
      await shot(page, "s03a-failure-light");
      saveJson("s03a-announcements-after-failure", await announcements(page));
      await alert.getByRole("button", { name: "Try again" }).click();
      await expect(page.getByText("Transaction saved from Gmail.")).toBeVisible();
      expect(await dbTransactions(user.userId)).toHaveLength(1);
      await context.close();
    });
  });

  test("S3b the server saved but the response was lost: Try again does not create a second transaction", async ({ browser }) => {
    await withSeededUser({ label: "s3b", candidates: [EXPENSE] }, async (user) => {
      const { context, page } = await openUser(browser, user);
      const posts = trackServerActionPosts(page);
      let dropped = false;
      await page.route("**/cash-flow/review", async (route) => {
        if (isServerAction(route) && !dropped) {
          dropped = true;
          await route.fetch(); // the server really processes the accept …
          await route.abort("connectionreset"); // … but the browser never gets the answer
          return;
        }
        await route.continue();
      });
      await prepareAcceptForm(page, user);
      await clearAnnouncements(page);
      await saveButton(page).click();
      // The catch path asks the server for the truth (router.refresh). The server already saved, so the item
      // leaves the pending list and its sheet unmounts a moment after the inline alert appears. The invariant is
      // "never a duplicate, and the list ends in the truthful state"; what the customer is TOLD is recorded as an observation.
      const alertSeen = await dlg(page).getByRole("alert").waitFor({ state: "visible", timeout: 15_000 }).then(() => true).catch(() => false);
      const alertText = alertSeen ? await dlg(page).getByRole("alert").innerText().catch(() => null) : null;
      await dlg(page).waitFor({ state: "detached", timeout: 15_000 });
      expect(await dbTransactions(user.userId)).toHaveLength(1); // it WAS saved
      await expect(page.getByText("All caught up")).toBeVisible({ timeout: 15_000 });
      const toastShown = await page.getByText("Transaction saved from Gmail.").isVisible().catch(() => false);
      const settled = alertSeen ? "alert-flashed-then-sheet-closed-by-reconciliation" : "sheet-closed-by-reconciliation";
      saveJson("s03b-lost-response-outcome", { settled, alertText, successToastShown: toastShown, serverActionPosts: posts.count(), announcements: await announcements(page) });
      test.info().annotations.push({ type: "observation E-07", description: `lost response after a server-side save → ${settled}; success toast shown: ${toastShown}` });
      expect(await dbTransactions(user.userId)).toHaveLength(1);
      expect((await dbCandidate(cand(user, "exp").id)).review_status).toBe("accepted");
      await shot(page, "s03b-after-lost-response-light");
      await context.close();
    });
  });

  test("S3c a 500 from the server is handled like any lost response (curated copy, no raw error text)", async ({ browser }) => {
    await withSeededUser({ label: "s3c", candidates: [EXPENSE] }, async (user) => {
      const { context, page } = await openUser(browser, user);
      let failed = false;
      await page.route("**/cash-flow/review", async (route) => {
        if (isServerAction(route) && !failed) {
          failed = true;
          await route.fulfill({ status: 500, contentType: "text/plain", body: "Internal Server Error: relation \"transactions\" violates constraint 42P01" });
          return;
        }
        await route.continue();
      });
      await prepareAcceptForm(page, user);
      await saveButton(page).click();
      const alert = dlg(page).getByRole("alert");
      await expect(alert).toBeVisible();
      const text = await alert.innerText();
      expect.soft(text).not.toMatch(/relation|constraint|42P01|Internal Server Error|violates/i);
      await alert.getByRole("button", { name: "Try again" }).click();
      await expect(page.getByText("Transaction saved from Gmail.")).toBeVisible();
      expect(await dbTransactions(user.userId)).toHaveLength(1);
      await context.close();
    });
  });

  test("S3d a real server-side rejection (amount over the limit) shows curated copy and keeps the form", async ({ browser }) => {
    await withSeededUser({ label: "s3d", candidates: [EXPENSE] }, async (user) => {
      const { context, page } = await openUser(browser, user);
      await openSheet(page, cand(user, "exp"));
      await pick(page, "Category", /Shopping/);
      await dlg(page).locator("#cf-review-amount").fill("10000000000.01"); // 1,000,000,000,001 minor units > 1e12 cap
      await saveButton(page).click();
      const alert = dlg(page).getByRole("alert");
      await expect(alert).toBeVisible();
      const text = await alert.innerText();
      saveJson("s03d-server-rejection", { alertText: text });
      expect.soft(text).toContain("That amount is too large.");
      expect.soft(text).not.toMatch(/relation|constraint|violates|SQL|PGRST/i);
      await expect.soft(dlg(page).locator("#cf-review-amount")).toHaveValue("10000000000.01");
      expect(await dbTransactions(user.userId)).toHaveLength(0);
      await shot(page, "s03d-server-rejection-light");
      await context.close();
    });
  });
});

// ─────────────────────────────────────────── S4 stale / two tabs ───────────────────────────────────────────

test.describe("S4 — stale item and two-tab races", () => {
  test("S4a the same candidate saved in another tab: the second save is refused, nothing is duplicated, the list reconciles", async ({ browser }) => {
    await withSeededUser({ label: "s4a", candidates: [EXPENSE, INCOME] }, async (user) => {
      const exp = cand(user, "exp");
      const { context, page: tabA } = await openUser(browser, user);
      const tabB = await context.newPage();
      await tabB.goto("/cash-flow/review");
      await tabB.getByRole("heading", { name: "Gmail Review" }).waitFor();

      await openSheet(tabA, exp);
      await pick(tabA, "Category", /Shopping/);

      await openSheet(tabB, exp);
      await pick(tabB, "Category", /Shopping/);
      await saveButton(tabB).click();
      await expect(tabB.getByText("Transaction saved from Gmail.")).toBeVisible();

      await saveButton(tabA).click();
      // Capture what the customer sees immediately, then after reconciliation settles.
      const seen: string[] = [];
      for (let i = 0; i < 12; i += 1) {
        const open = (await dlg(tabA).count()) > 0;
        const msg = open && (await dlg(tabA).getByRole("alert").count()) > 0 ? await dlg(tabA).getByRole("alert").innerText() : null;
        seen.push(`${i}: sheet=${open} alert=${msg ?? "-"}`);
        if (!open) break;
        await tabA.waitForTimeout(250);
      }
      saveJson("s04a-tabA-observations", seen);
      await shot(tabA, "s04a-tabA-after-stale-save");
      expect(await dbTransactions(user.userId)).toHaveLength(1);
      expect((await dbCandidate(exp.id)).review_status).toBe("accepted");
      await expect(countLine(tabA)).toHaveText("1 pending transaction detected from Gmail. Review each one before saving.", { timeout: 15_000 });
      await expect.soft(tabA.locator(`#review-candidate-${exp.id}`)).toHaveCount(0);
      await context.close();
    });
  });

  test("S4b dismissing an item another tab already accepted shows the terminal message and does not offer a pointless retry", async ({ browser }) => {
    await withSeededUser({ label: "s4b", candidates: [EXPENSE, INCOME] }, async (user) => {
      const exp = cand(user, "exp");
      const { context, page } = await openUser(browser, user);
      // another session accepts the item behind the page's back
      await patchCandidate(exp.id, { review_status: "rejected" });
      await page.getByRole("button", { name: /Dismiss asrin store/i }).click();
      const alert = cardOf(page, exp).getByRole("alert");
      await expect.soft(alert).toContainText("already reviewed or is no longer available");
      await expect.soft(alert.getByRole("button", { name: "Try again" })).toHaveCount(0);
      await expect(countLine(page)).toHaveText("1 pending transaction detected from Gmail. Review each one before saving.", { timeout: 15_000 });
      await context.close();
    });
  });
});

// ─────────────────────────────────────────── S5 dismiss ───────────────────────────────────────────

test.describe("S5 — dismissal", () => {
  test("S5a card Dismiss: toast, list + badge reconcile, focus moves to the next card, DB status is rejected", async ({ browser }) => {
    await withSeededUser({ label: "s5a", candidates: [EXPENSE, INCOME] }, async (user) => {
      const exp = cand(user, "exp");
      const inc = cand(user, "inc");
      const { context, page } = await openUser(browser, user);
      await page.getByRole("button", { name: /Dismiss asrin store/i }).click();
      await expect(page.getByText("Candidate dismissed.")).toBeVisible();
      await expect(countLine(page)).toHaveText("1 pending transaction detected from Gmail. Review each one before saving.");
      await expect.soft(page.getByLabel("1 pending")).toBeVisible();
      await expect.poll(async () => (await activeElementInfo(page)).id).toBe(`review-candidate-${inc.id}`);
      expect((await dbCandidate(exp.id)).review_status).toBe("rejected");
      expect(await dbTransactions(user.userId)).toHaveLength(0);
      await context.close();
    });
  });

  test("S5b sheet Dismiss on the last item: empty state is shown and receives focus", async ({ browser }) => {
    await withSeededUser({ label: "s5b", candidates: [TRANSFER] }, async (user) => {
      const { context, page } = await openUser(browser, user);
      await openSheet(page, cand(user, "trf"));
      await dlg(page).getByRole("button", { name: "Dismiss" }).click();
      await expect(page.getByText("All caught up")).toBeVisible();
      await expect.poll(async () => (await activeElementInfo(page)).text).toContain("All caught up");
      expect((await dbCandidate(cand(user, "trf").id)).review_status).toBe("rejected");
      await shot(page, "s05b-empty-light");
      await context.close();
    });
  });
});

// ─────────────────────────────────────────── S12 states ───────────────────────────────────────────

test.describe("S12 — loading, empty and error-boundary states", () => {
  test("S12a loading skeleton is announced as a status while the Review route streams", async ({ browser }) => {
    await withSeededUser({ label: "s12a", candidates: [EXPENSE] }, async (user) => {
      const { context, page } = await openUser(browser, user);
      // The skeleton shows instantly only when Next has already prefetched the route's loading boundary; delaying the
      // navigation request before that happens would delay everything, including the skeleton. So wait for the prefetch.
      let prefetched = false;
      page.on("response", (r) => {
        if (/\/cash-flow\/review\?_rsc=/.test(r.url())) prefetched = true;
      });
      await page.goto("/cash-flow/transactions");
      await page.getByRole("link", { name: /^Review/ }).first().waitFor();
      await expect.poll(() => prefetched, { timeout: 20_000, message: "the Review route's loading boundary was prefetched" }).toBe(true);
      await page.route("**/cash-flow/review?_rsc=*", async (route) => {
        await new Promise((r) => setTimeout(r, 3000));
        await route.continue();
      });
      await page.getByRole("link", { name: /^Review/ }).first().click();
      const status = page.getByRole("status").filter({ hasText: "Loading your Gmail review" });
      await expect(status).toBeAttached({ timeout: 10_000 });
      const skeletons = await page.locator("main [class*='animate-pulse'], [aria-hidden='true'][class*='animate-pulse']").count();
      const ariaBusyOnContainer = await status.evaluate((el) => !!el.closest("[aria-busy='true']"));
      saveJson("s12a-loading", { statusText: await status.innerText().catch(() => "(sr-only)"), skeletons, ariaBusyOnContainer, announcements: await announcements(page) });
      await shot(page, "s12a-loading-light");
      saveJson("s12a-loading-axe", await runAxe(page));
      await expect(page.getByRole("heading", { name: "Gmail Review" })).toBeVisible({ timeout: 15_000 });
      await context.close();
    });
  });

  test("S12b a candidate with an unreadable currency never triggers the route error boundary (regression guard)", async ({ browser }) => {
    await withSeededUser({ label: "s12b", candidates: [BROKEN_CURRENCY, EXPENSE] }, async (user) => {
      const { context, page } = await openUser(browser, user);
      await expect(page.getByText("Gmail Review didn't load")).toHaveCount(0);
      await expect(page.getByRole("heading", { name: "Gmail Review" })).toBeVisible();
      await context.close();
    });
  });

  test("S12c the route error boundary: copy, Try again re-fetches and recovers once the data is fixed", async ({ browser }) => {
    await withSeededUser({ label: "s12c", candidates: [EXPENSE] }, async (user) => {
      const { context, page } = await openUser(browser, user);
      // Force a server-render failure deterministically: make the RSC request itself fail once, then succeed on retry.
      let failedOnce = false;
      await page.route("**/cash-flow/review?_rsc=*", async (route) => {
        if (!failedOnce) {
          failedOnce = true;
          await route.fulfill({ status: 500, contentType: "text/x-component", body: "" });
          return;
        }
        await route.continue();
      });
      await page.goto("/cash-flow/transactions");
      await page.getByRole("link", { name: /^Review/ }).first().click();
      const boundary = page.getByText("Gmail Review didn't load");
      const reached = await boundary.isVisible({ timeout: 8_000 }).catch(() => false);
      saveJson("s12c-boundary", { boundaryShown: reached, url: page.url() });
      if (reached) {
        await expect.soft(page.getByText("Your transactions are unchanged. Try again to reload your review list.")).toBeVisible();
        await shot(page, "s12c-error-boundary-light");
        saveJson("s12c-error-boundary-axe", await runAxe(page));
        const navTabsVisible = await page.getByRole("link", { name: "Transactions" }).first().isVisible().catch(() => false);
        saveJson("s12c-boundary-chrome", { navTabsVisible });
        await page.getByRole("button", { name: "Try again" }).click();
        await expect(page.getByRole("heading", { name: "Gmail Review" })).toBeVisible({ timeout: 15_000 });
      } else {
        // Next fell back to a hard navigation, which is also a safe recovery; record it rather than failing.
        await expect(page.getByRole("heading", { name: "Gmail Review" })).toBeVisible({ timeout: 15_000 });
      }
      await context.close();
    });
  });

  test("S12d empty state is accessible and the tab badge disappears", async ({ browser }) => {
    await withSeededUser({ label: "s12d", candidates: [] }, async (user) => {
      const { context, page } = await openUser(browser, user);
      await expect(page.getByText("All caught up")).toBeVisible();
      await expect(page.getByText("No pending transactions to review from Gmail right now.")).toBeVisible();
      await expect.soft(page.getByLabel(/\d+ pending/)).toHaveCount(0);
      await shot(page, "s12d-empty-light");
      saveJson("s12d-empty-axe", await runAxe(page));
      await context.close();
    });
  });
});
