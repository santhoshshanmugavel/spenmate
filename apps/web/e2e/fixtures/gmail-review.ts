/**
 * E2E fixtures for the Gmail Review flow (consolidated P1-A1 … P1-A4 verification).
 *
 * Runs ONLY against the local Supabase stack (127.0.0.1:54321) with the public
 * Supabase demo keys, exactly like the existing auth fixtures. Every test seeds
 * its own disposable `qa-gmail-review-*@spencare.test` user with synthetic
 * accounts and synthetic Gmail candidates, and tears it down through the app's
 * own sanctioned deletion path (`delete_own_account` RPC, then the auth user).
 *
 * Nothing here talks to production, touches Gmail, or enables Gmail sync:
 * candidates are inserted directly as pending rows.
 */
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import fs from "node:fs";
import path from "node:path";
import type { Browser, BrowserContext, Page, Request, Route } from "@playwright/test";
import { LOCAL_SERVICE_KEY, LOCAL_SUPABASE_URL, createQAUser } from "./auth";

// Public local-demo anon key (same value the auth fixture documents as safe to commit).
const LOCAL_ANON_KEY =
  "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6ImFub24iLCJleHAiOjE5ODM4MTI5OTZ9.CRXP1A7WOeoJeXxjNni43kdQwgnWNReilDMblYTn_I0";

export const REVIEW_QA_PASSWORD = "SpencareQA2026!";
export const EVIDENCE_DIR =
  process.env.E2E_EVIDENCE_DIR ?? path.join(process.cwd(), "test-results", "gmail-review-evidence");

/** Service-role client (QA seeding/assertions only; bypasses RLS on purpose). */
export function adminClient(): SupabaseClient {
  return createClient(LOCAL_SUPABASE_URL, LOCAL_SERVICE_KEY, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
}

export type DirectionSeed = "expense" | "income" | "transfer" | null;
export type AccountKey = "bank" | "usd" | "card";

export interface CandidateSeed {
  /** Test-local handle. */
  key: string;
  direction: DirectionSeed;
  amountMinor: number | null;
  /** Defaults to INR when an amount is present. */
  currency?: string | null;
  /** Date-only occurrence date (YYYY-MM-DD) or null. */
  date: string | null;
  /** Stored the way the real persister stores it (normalized, lower-case). */
  merchant?: string | null;
  sender?: string | null;
  referenceId?: string | null;
  confidence?: number;
  account?: AccountKey | null;
  accountMatchRequired?: boolean;
  warnings?: string[];
  uncertainty?: Record<string, string>;
}

export interface SeededCandidate {
  id: string;
  messageId: string;
  threadId: string;
  subject: string;
  seed: CandidateSeed;
}

export interface SeededReviewUser {
  userId: string;
  email: string;
  password: string;
  accounts: Record<AccountKey, { id: string; name: string }>;
  candidates: Record<string, SeededCandidate>;
  cleanup: () => Promise<void>;
}

export const RECEIVED_AT = "2026-12-20T09:30:00+05:30";

let runCounter = 0;

/**
 * Users created by this worker that have not been torn down yet. A test that times out is abandoned by Playwright
 * while its `finally` block may still be mid-flight, so `withSeededUser`'s own teardown is not enough: every spec also
 * calls `flushPendingQaCleanups()` from `test.afterEach`, which Playwright still runs after a timeout or a failure.
 */
const pendingCleanups = new Map<string, () => Promise<void>>();

/** Tears down every user this worker created and has not yet cleaned up. Safe to call repeatedly. */
export async function flushPendingQaCleanups(): Promise<void> {
  const failures: string[] = [];
  for (const cleanup of [...pendingCleanups.values()]) {
    try {
      await cleanup();
    } catch (error) {
      failures.push(error instanceof Error ? error.message : String(error));
    }
  }
  if (failures.length > 0) throw new Error(`QA teardown failed: ${failures.join(" | ")}`);
}

/**
 * Seeds a disposable user. The order of `opts.candidates` is the order the Review
 * list displays them in (the list is `created_at desc`, so earlier seeds get newer timestamps).
 */
export async function seedReviewUser(opts: {
  label: string;
  privacyMode?: boolean;
  timezone?: string;
  candidates: CandidateSeed[];
}): Promise<SeededReviewUser> {
  const admin = adminClient();
  const runId = `${Date.now().toString(36)}${(runCounter++).toString(36)}`;
  const email = `qa-gmail-review-${opts.label}-${runId}@spencare.test`;
  const userId = await createQAUser(email, REVIEW_QA_PASSWORD);

  // Registered immediately, before any seeding step can throw, so a half-seeded user is still torn down.
  let cleanupRun: Promise<void> | null = null;
  const cleanup = (): Promise<void> => {
    cleanupRun ??= deleteQaUser(admin, userId, email).finally(() => pendingCleanups.delete(userId));
    return cleanupRun;
  };
  pendingCleanups.set(userId, cleanup);

  const must = <T>(result: { data: T | null; error: { message: string } | null }, what: string): T => {
    if (result.error || result.data === null) throw new Error(`seed ${what} failed: ${result.error?.message ?? "no data"}`);
    return result.data;
  };

  must(
    await admin
      .from("profiles")
      .upsert({
        user_id: userId,
        display_name: "QA Reviewer",
        onboarding_completed_at: new Date().toISOString(),
        privacy_mode_enabled: opts.privacyMode ?? false,
        timezone: opts.timezone ?? "Asia/Kolkata",
      })
      .select("user_id"),
    "profile",
  );

  const accountRows = must(
    await admin
      .from("accounts")
      .insert([
        { user_id: userId, type: "bank", name: "QA HDFC Bank 1234", currency: "INR", balance_minor: 1_000_000 },
        { user_id: userId, type: "bank", name: "QA USD Account", currency: "USD", balance_minor: 500_000 },
        {
          user_id: userId,
          type: "credit_card",
          name: "QA Visa Card 9999",
          currency: "INR",
          balance_minor: 0,
          credit_limit_minor: 5_000_000,
          credit_used_minor: 0,
        },
      ])
      .select("id, name, type, currency"),
    "accounts",
  ) as Array<{ id: string; name: string; type: string; currency: string }>;
  const accounts = {
    bank: accountRows.find((a) => a.name === "QA HDFC Bank 1234")!,
    usd: accountRows.find((a) => a.name === "QA USD Account")!,
    card: accountRows.find((a) => a.name === "QA Visa Card 9999")!,
  };

  const candidates: Record<string, SeededCandidate> = {};
  const base = Date.now();
  for (const [index, seed] of opts.candidates.entries()) {
    const messageId = `qa-msg-${runId}-${seed.key}`;
    const threadId = `qa-thr-${runId}-${seed.key}`;
    const subject = `SECRET-SUBJECT-${seed.key}-${runId}`;
    const row = must(
      await admin
        .from("gmail_financial_candidates")
        .insert({
          user_id: userId,
          gmail_message_id: messageId,
          gmail_thread_id: threadId,
          gmail_attachment_id: "",
          sender: seed.sender ?? null,
          subject,
          received_at: RECEIVED_AT,
          created_at: new Date(base - index * 60_000).toISOString(),
          parser_version: "qa-e2e@1",
          candidate_type: "transaction",
          direction: seed.direction,
          account_id: seed.account ? accounts[seed.account].id : null,
          normalized_amount_minor: seed.amountMinor,
          currency: seed.amountMinor === null ? (seed.currency ?? null) : (seed.currency ?? "INR"),
          normalized_date: seed.date,
          normalized_merchant: seed.merchant ?? null,
          reference_id: seed.referenceId ?? null,
          confidence_score: seed.confidence ?? 0.9,
          account_match_required: seed.accountMatchRequired ?? false,
          extraction_warnings: {
            templateId: "qa-e2e",
            eventType: "bank_debit",
            warnings: seed.warnings ?? [],
            uncertainty: seed.uncertainty ?? {},
          },
        })
        .select("id")
        .single(),
      `candidate ${seed.key}`,
    ) as { id: string };
    candidates[seed.key] = { id: row.id, messageId, threadId, subject, seed };
  }

  return { userId, email, password: REVIEW_QA_PASSWORD, accounts, candidates, cleanup };
}

async function deleteQaUser(admin: ReturnType<typeof adminClient>, userId: string, email: string): Promise<void> {
  // Sanctioned path: the user deletes their own account (RPC requires the user's JWT).
  const userClient = createClient(LOCAL_SUPABASE_URL, LOCAL_ANON_KEY, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
  const signIn = await userClient.auth.signInWithPassword({ email, password: REVIEW_QA_PASSWORD });
  if (signIn.error) throw new Error(`cleanup sign-in failed: ${signIn.error.message}`);
  const del = await userClient.rpc("delete_own_account", { p_user_id: userId });
  if (del.error) throw new Error(`cleanup delete_own_account failed: ${del.error.message}`);
  // `delete_own_account` already removes the auth user as its final step; this is a safety net
  // for any future change to that RPC. "User not found" therefore means teardown is complete.
  const authDel = await admin.auth.admin.deleteUser(userId);
  if (authDel.error && !/not found/i.test(authDel.error.message)) {
    throw new Error(`cleanup deleteUser failed: ${authDel.error.message}`);
  }
}

/** Runs `body` with a seeded user and always tears the user down (even when `body` throws). */
export async function withSeededUser<T>(
  opts: Parameters<typeof seedReviewUser>[0],
  body: (user: SeededReviewUser) => Promise<T>,
): Promise<T> {
  const user = await seedReviewUser(opts);
  try {
    return await body(user);
  } finally {
    await user.cleanup();
    const residue = await residueCount(user.userId);
    if (Object.values(residue).some((n) => n !== 0)) {
      throw new Error(`teardown left residue for ${user.email}: ${JSON.stringify(residue)}`);
    }
  }
}

/** Rows still referencing a user (used to prove teardown left no residue). */
export async function residueCount(userId: string): Promise<Record<string, number>> {
  const admin = adminClient();
  const out: Record<string, number> = {};
  for (const table of ["profiles", "accounts", "transactions", "gmail_financial_candidates", "gmail_connections", "audit_log"]) {
    const { count } = await admin.from(table).select("*", { count: "exact", head: true }).eq("user_id", userId);
    out[table] = count ?? 0;
  }
  return out;
}

export type Row = Record<string, unknown>;

export async function dbTransactions(userId: string): Promise<Row[]> {
  const { data, error } = await adminClient().from("transactions").select("*").eq("user_id", userId).order("created_at");
  if (error) throw new Error(`dbTransactions: ${error.message}`);
  return (data ?? []) as Row[];
}

export async function dbCandidate(id: string): Promise<Row> {
  const { data, error } = await adminClient().from("gmail_financial_candidates").select("*").eq("id", id).single();
  if (error) throw new Error(`dbCandidate: ${error.message}`);
  return data as Row;
}

export async function dbAccount(id: string): Promise<Row> {
  const { data, error } = await adminClient().from("accounts").select("*").eq("id", id).single();
  if (error) throw new Error(`dbAccount: ${error.message}`);
  return data as Row;
}

export async function patchCandidate(id: string, patch: Row): Promise<void> {
  const { error } = await adminClient().from("gmail_financial_candidates").update(patch).eq("id", id);
  if (error) throw new Error(`patchCandidate: ${error.message}`);
}

export async function patchAccount(id: string, patch: Row): Promise<void> {
  const { error } = await adminClient().from("accounts").update(patch).eq("id", id);
  if (error) throw new Error(`patchAccount: ${error.message}`);
}

export async function setPrivacyMode(userId: string, enabled: boolean): Promise<void> {
  const { error } = await adminClient().from("profiles").update({ privacy_mode_enabled: enabled }).eq("user_id", userId);
  if (error) throw new Error(`setPrivacyMode: ${error.message}`);
}

/** System category id by name (system categories are global rows with `user_id` null). */
export async function systemCategoryId(name: string): Promise<string> {
  const { data, error } = await adminClient().from("categories").select("id").eq("name", name).eq("is_system", true).limit(1).single();
  if (error) throw new Error(`systemCategoryId(${name}): ${error.message}`);
  return (data as { id: string }).id;
}

export const toIso = (value: unknown): string => new Date(String(value)).toISOString();

// ───────────────────────────── browser helpers ─────────────────────────────

export type StorageState = Awaited<ReturnType<BrowserContext["storageState"]>>;

export interface ReviewContextOptions {
  timezoneId?: string;
  colorScheme?: "light" | "dark";
  reducedMotion?: "reduce" | "no-preference";
  viewport?: { width: number; height: number };
  baseURL: string;
  storageState?: StorageState;
}

export async function newReviewContext(browser: Browser, opts: ReviewContextOptions): Promise<BrowserContext> {
  const context = await browser.newContext({
    baseURL: opts.baseURL,
    timezoneId: opts.timezoneId ?? "Asia/Kolkata",
    colorScheme: opts.colorScheme ?? "light",
    reducedMotion: opts.reducedMotion ?? "no-preference",
    viewport: opts.viewport ?? { width: 1280, height: 800 },
    locale: "en-IN",
    storageState: opts.storageState,
    bypassCSP: true, // lets the real axe-core script be injected; the production CSP itself is unchanged
  });
  await installAnnouncementRecorder(context);
  trackContext(context);
  return context;
}

// ───────────────────────────── failure diagnostics ─────────────────────────────

interface TrackedContext {
  context: BrowserContext;
  inflight: Map<Request, { startedAt: number; label: string }>;
  events: Array<{ t: number; ev: string; label: string }>;
  openedAt: number;
}

const trackedContexts = new Set<TrackedContext>();

function requestLabel(r: Request): string {
  const url = new URL(r.url());
  const tag = r.headers()["next-action"] ? " [server action]" : r.headers()["rsc"] ? " [rsc]" : "";
  return `${r.method()} ${url.pathname}${tag}`;
}

/** Keeps a bounded log of network activity per context so a flaky failure can be explained instead of guessed at. */
function trackContext(context: BrowserContext): void {
  const tracked: TrackedContext = { context, inflight: new Map(), events: [], openedAt: Date.now() };
  trackedContexts.add(tracked);
  const push = (ev: string, label: string) => {
    tracked.events.push({ t: Date.now() - tracked.openedAt, ev, label });
    if (tracked.events.length > 400) tracked.events.shift();
  };
  context.on("request", (r) => {
    if (r.url().includes("/_next/static")) return;
    const label = requestLabel(r);
    tracked.inflight.set(r, { startedAt: Date.now(), label });
    push("request", label);
  });
  context.on("requestfinished", (r) => {
    if (tracked.inflight.delete(r)) push("finished", requestLabel(r));
  });
  context.on("requestfailed", (r) => {
    if (tracked.inflight.delete(r)) push(`failed(${r.failure()?.errorText ?? "?"})`, requestLabel(r));
  });
  context.on("close", () => trackedContexts.delete(tracked));
}

/**
 * Writes what each still-open context was doing (requests that never finished, the last network events, each page's
 * visible state) to `failure-<name>-ctxN.json`. Call from `afterEach` when a test did not pass; contexts that the test
 * body already closed are gone, so a body's own failure path must not close them eagerly.
 */
export async function dumpFailureDiagnostics(name: string): Promise<void> {
  const slug = name.replace(/[^a-z0-9]+/gi, "-").slice(0, 70);
  let i = 0;
  for (const tracked of trackedContexts) {
    i += 1;
    const now = Date.now();
    const pages = await Promise.all(
      tracked.context.pages().map(async (page) => ({
        url: page.url(),
        text: await page.evaluate(() => document.body.innerText.replace(/\s+/g, " ").slice(0, 600)).catch(() => null),
        disabledControls: await page
          .evaluate(() => Array.from(document.querySelectorAll("button[disabled],[role=switch][disabled]")).map((el) => (el.getAttribute("aria-label") ?? el.textContent ?? "").trim().slice(0, 50)))
          .catch(() => null),
      })),
    );
    saveJson(`failure-${slug}-ctx${i}`, {
      stillInFlight: Array.from(tracked.inflight.values()).map((r) => ({ request: r.label, pendingForMs: now - r.startedAt })),
      lastEvents: tracked.events.slice(-60),
      pages,
    });
  }
}

/** Signs in once through the real login form and returns reusable session cookies. */
export async function loginState(browser: Browser, baseURL: string, user: { email: string; password: string }): Promise<StorageState> {
  const context = await browser.newContext({ baseURL, locale: "en-IN" });
  const page = await context.newPage();
  await page.goto("/login");
  await page.fill("#email", user.email);
  await page.fill("#password", user.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL(/\/(home|onboarding)/, { timeout: 20_000 });
  const state = await context.storageState();
  await context.close();
  return state;
}

export async function gotoReview(page: Page): Promise<void> {
  await page.goto("/cash-flow/review");
  await page.getByRole("heading", { name: "Gmail Review" }).waitFor({ timeout: 20_000 });
}

export async function signInAndOpenReview(page: Page, user: { email: string; password: string }): Promise<void> {
  await page.goto("/login");
  await page.fill("#email", user.email);
  await page.fill("#password", user.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL(/\/(home|onboarding)/, { timeout: 20_000 });
  await gotoReview(page);
}

/** Records every change inside live regions / status / alert / log containers (what a screen reader would be told). */
export async function installAnnouncementRecorder(context: BrowserContext): Promise<void> {
  await context.addInitScript(() => {
    const w = window as unknown as { __announce: Array<{ kind: string; text: string }> };
    w.__announce = [];
    const LIVE = '[aria-live]:not([aria-live="off"]), [role="status"], [role="alert"], [role="log"]';
    const textOf = (el: Element) => (el.textContent ?? "").replace(/\s+/g, " ").trim();
    const record = (el: Element) => {
      const text = textOf(el);
      if (!text) return;
      const last = w.__announce[w.__announce.length - 1];
      if (last && last.text === text) return;
      w.__announce.push({ kind: el.getAttribute("role") ?? `live:${el.getAttribute("aria-live")}`, text });
    };
    const start = () => {
      new MutationObserver((muts) => {
        for (const m of muts) {
          const base = m.target.nodeType === 1 ? (m.target as Element) : m.target.parentElement;
          const live = base?.closest(LIVE);
          if (live) record(live);
          m.addedNodes.forEach((n) => {
            if (n.nodeType !== 1) return;
            const el = n as Element;
            if (el.matches(LIVE)) record(el);
            el.querySelectorAll(LIVE).forEach(record);
            const up = el.closest(LIVE);
            if (up) record(up);
          });
        }
      }).observe(document.documentElement, { subtree: true, childList: true, characterData: true });
    };
    if (document.documentElement) start();
    else document.addEventListener("DOMContentLoaded", start);
  });
}

export async function announcements(page: Page): Promise<Array<{ kind: string; text: string }>> {
  return page.evaluate(() => (window as unknown as { __announce?: Array<{ kind: string; text: string }> }).__announce ?? []);
}

export async function clearAnnouncements(page: Page): Promise<void> {
  await page.evaluate(() => {
    (window as unknown as { __announce: unknown[] }).__announce = [];
  });
}

/** Counts Next.js server-action POSTs (one per action invocation). */
export function trackServerActionPosts(page: Page): { count: () => number; bodies: () => string[] } {
  const bodies: string[] = [];
  page.on("request", (req) => {
    if (req.method() === "POST" && req.headers()["next-action"]) bodies.push(req.postData() ?? "");
  });
  return { count: () => bodies.length, bodies: () => bodies };
}

export function isServerAction(route: Route): boolean {
  const req = route.request();
  return req.method() === "POST" && !!req.headers()["next-action"];
}

/**
 * Next encodes plain-JSON server-action arguments as a JSON array string. Returns the rewritten body,
 * or throws with the observed shape when the encoding is something else (multipart) so a tamper test can never silently no-op.
 */
export function rewriteActionArgs(body: string | null, mutate: (args: unknown[]) => void): string {
  if (!body) throw new Error("server action POST had no body");
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    throw new Error(`server action body is not a JSON array: ${body.slice(0, 120)}`);
  }
  if (!Array.isArray(parsed)) throw new Error(`server action body is not a JSON array: ${body.slice(0, 120)}`);
  mutate(parsed);
  return JSON.stringify(parsed);
}

export async function activeElementInfo(page: Page): Promise<{ tag: string; id: string; label: string; text: string; insideDialog: boolean }> {
  return page.evaluate(() => {
    const el = document.activeElement as HTMLElement | null;
    if (!el) return { tag: "none", id: "", label: "", text: "", insideDialog: false };
    return {
      tag: el.tagName.toLowerCase(),
      id: el.id,
      label: el.getAttribute("aria-label") ?? "",
      text: (el.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 80),
      insideDialog: !!el.closest('[role="dialog"]'),
    };
  });
}

// ───────────────────────────── privacy scan helpers ─────────────────────────────

export interface NetworkCapture {
  url: string;
  kind: "document" | "rsc" | "action";
  body: string;
}

/** Captures the text of every document / RSC / server-action response (the server → browser channels). */
export function recordNetwork(page: Page): NetworkCapture[] {
  const captured: NetworkCapture[] = [];
  page.on("response", async (res) => {
    try {
      const req = res.request();
      const headers = req.headers();
      const isAction = req.method() === "POST" && !!headers["next-action"];
      const isRsc = headers["rsc"] === "1" || res.url().includes("_rsc=");
      const isDoc = req.resourceType() === "document";
      if (!isAction && !isRsc && !isDoc) return;
      captured.push({ url: res.url(), kind: isAction ? "action" : isRsc ? "rsc" : "document", body: await res.text() });
    } catch {
      /* body unavailable (redirect / aborted request) */
    }
  });
  return captured;
}

export interface NeedleHit {
  needle: string;
  where: string;
  snippet: string;
}

/** Case-insensitive search for each needle; returns every hit with surrounding context so a human can judge false positives. */
export function findNeedles(sources: Array<{ where: string; text: string }>, needles: Record<string, string>): NeedleHit[] {
  const hits: NeedleHit[] = [];
  for (const [name, needle] of Object.entries(needles)) {
    const lower = needle.toLowerCase();
    for (const src of sources) {
      const hay = src.text.toLowerCase();
      let from = 0;
      for (;;) {
        const at = hay.indexOf(lower, from);
        if (at === -1) break;
        hits.push({ needle: name, where: src.where, snippet: src.text.slice(Math.max(0, at - 40), at + needle.length + 40).replace(/\s+/g, " ") });
        from = at + lower.length;
        if (hits.filter((h) => h.needle === name && h.where === src.where).length >= 3) break;
      }
    }
  }
  return hits;
}

export interface DomCorpus {
  html: string;
  text: string;
  inputs: Array<{ id: string; value: string; ariaLabel: string }>;
}

export async function domCorpus(page: Page): Promise<DomCorpus> {
  return page.evaluate(() => ({
    html: document.documentElement.outerHTML,
    text: document.body.innerText,
    inputs: Array.from(document.querySelectorAll("input,textarea,select")).map((el) => ({
      id: el.id,
      value: (el as HTMLInputElement).value ?? "",
      ariaLabel: el.getAttribute("aria-label") ?? "",
    })),
  }));
}

// ───────────────────────────── axe (real Chrome) ─────────────────────────────

function axeSource(): string {
  // axe-core is a transitive dependency of jest-axe (already a devDependency).
  const jestAxeDir = path.dirname(require.resolve("jest-axe"));
  return fs.readFileSync(require.resolve("axe-core/axe.min.js", { paths: [jestAxeDir] }), "utf8");
}
let AXE_SOURCE: string | null = null;

async function ensureAxe(page: Page): Promise<void> {
  AXE_SOURCE ??= axeSource();
  await page.evaluate((src) => {
    const w = window as unknown as { axe?: unknown };
    if (!w.axe) {
      // eslint-disable-next-line no-new-func
      new Function(src)();
    }
  }, AXE_SOURCE);
}

export interface AxeSummary {
  violations: Array<{ id: string; impact: string | null; help: string; count: number; samples: Array<{ target: string; summary: string }> }>;
  incompleteRuleIds: string[];
  /** Needs-manual-review nodes (axe cannot decide): rule id plus the first few targets and a short message. */
  incompleteDetails: Array<{ id: string; count: number; samples: Array<{ target: string; message: string }> }>;
  passedRuleCount: number;
}

type AxeRun = (ctx: unknown, opts: unknown) => Promise<{
  violations: Array<{ id: string; impact: string | null; help: string; nodes: Array<{ target: unknown[]; failureSummary?: string }> }>;
  incomplete: Array<{ id: string; nodes: Array<{ target: unknown[]; any?: Array<{ message?: string }>; all?: Array<{ message?: string }>; none?: Array<{ message?: string }> }> }>;
  passes: Array<{ id: string }>;
}>;

/**
 * Waits for finite CSS animations/transitions to finish (sheet slide + fade, toast enter/exit). Axe and screenshots taken
 * mid-fade sample half-transparent text and report impossible contrast ratios (1.06:1 near-white on near-white), so every
 * measurement settles first. Infinite animations (the skeleton pulse) are ignored.
 */
export async function settleAnimations(page: Page, timeoutMs = 5_000): Promise<void> {
  await page
    .waitForFunction(
      () =>
        document.getAnimations().every((animation) => {
          const timing = animation.effect?.getComputedTiming();
          return animation.playState !== "running" || timing?.iterations === Infinity;
        }),
      undefined,
      { timeout: timeoutMs },
    )
    .catch(() => undefined);
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
}

/** Runs real axe-core in the real browser (includes color-contrast, which jsdom cannot evaluate). */
export async function runAxe(page: Page, scopeSelector?: string): Promise<AxeSummary> {
  await settleAnimations(page);
  await ensureAxe(page);
  return page.evaluate(async (scope) => {
    const axe = (window as unknown as { axe: { run: AxeRun } }).axe;
    const ctx = scope ? { include: [[scope]] } : document;
    const res = await axe.run(ctx, { resultTypes: ["violations", "incomplete", "passes"] });
    return {
      violations: res.violations.map((v) => ({
        id: v.id,
        impact: v.impact,
        help: v.help,
        count: v.nodes.length,
        samples: v.nodes.slice(0, 4).map((n) => ({ target: JSON.stringify(n.target), summary: (n.failureSummary ?? "").slice(0, 260) })),
      })),
      incompleteRuleIds: Array.from(new Set(res.incomplete.map((i) => i.id))),
      incompleteDetails: res.incomplete.map((i) => ({
        id: i.id,
        count: i.nodes.length,
        samples: i.nodes.slice(0, 4).map((n) => ({
          target: JSON.stringify(n.target),
          message: String([...(n.any ?? []), ...(n.all ?? []), ...(n.none ?? [])].map((c) => c.message).filter(Boolean)[0] ?? "").slice(0, 220),
        })),
      })),
      passedRuleCount: res.passes.length,
    };
  }, scopeSelector);
}

export interface ContrastRow {
  bucket: "passes" | "violations" | "incomplete";
  target: string;
  fg: string | null;
  bg: string | null;
  ratio: number | null;
  expected: number | null;
  text: string;
}

/** Real-browser color-contrast measurements (axe computes the effective foreground/background per element). */
export async function measureContrast(page: Page, scopeSelector: string): Promise<ContrastRow[]> {
  await settleAnimations(page);
  await ensureAxe(page);
  return page.evaluate(async (scope) => {
    type Node = { target: unknown[]; html?: string; any?: Array<{ data?: { fgColor?: string; bgColor?: string; contrastRatio?: number; expectedContrastRatio?: string | number } }> };
    const axe = (window as unknown as {
      axe: { run: (ctx: unknown, opts: unknown) => Promise<Record<"passes" | "violations" | "incomplete", Array<{ nodes: Node[] }>>> };
    }).axe;
    const res = await axe.run({ include: [[scope]] }, { runOnly: { type: "rule", values: ["color-contrast"] }, resultTypes: ["passes", "violations", "incomplete"] });
    const rows: ContrastRow[] = [];
    for (const bucket of ["passes", "violations", "incomplete"] as const) {
      for (const rule of res[bucket]) {
        for (const node of rule.nodes) {
          const d = node.any?.[0]?.data ?? {};
          rows.push({
            bucket,
            target: JSON.stringify(node.target),
            fg: d.fgColor ?? null,
            bg: d.bgColor ?? null,
            ratio: typeof d.contrastRatio === "number" ? d.contrastRatio : null,
            expected: d.expectedContrastRatio != null ? Number(d.expectedContrastRatio) : null,
            text: (node.html ?? "").replace(/\s+/g, " ").slice(0, 110),
          });
        }
      }
    }
    return rows;
  }, scopeSelector);
}

// ───────────────────────────── layout metrics ─────────────────────────────

export interface LayoutMetrics {
  viewport: { width: number; height: number };
  documentScrollWidth: number;
  horizontalOverflow: boolean;
  smallTargets: Array<{ label: string; width: number; height: number }>;
  clipped: Array<{ text: string; scrollWidth: number; clientWidth: number }>;
}

/** Overflow + target-size + clipped-text measurements for the visible page (or a scoped container). */
export async function layoutMetrics(page: Page, scopeSelector = "body"): Promise<LayoutMetrics> {
  await settleAnimations(page);
  return page.evaluate((scope) => {
    const root = document.querySelector(scope) ?? document.body;
    const vw = window.innerWidth;
    const small: LayoutMetrics["smallTargets"] = [];
    for (const el of Array.from(root.querySelectorAll("button, a[href], input, [role=combobox], [role=switch]"))) {
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      const style = getComputedStyle(el);
      if (style.visibility === "hidden" || style.display === "none") continue;
      if (r.width < 24 || r.height < 24) {
        small.push({ label: (el.getAttribute("aria-label") ?? el.textContent ?? el.id ?? "").replace(/\s+/g, " ").trim().slice(0, 50), width: Math.round(r.width), height: Math.round(r.height) });
      }
    }
    const clipped: LayoutMetrics["clipped"] = [];
    for (const el of Array.from(root.querySelectorAll("span, p, h1, h2, h3, div"))) {
      const h = el as HTMLElement;
      if (h.scrollWidth > h.clientWidth + 1 && h.clientWidth > 0 && getComputedStyle(h).overflowX !== "visible" && (h.textContent ?? "").trim()) {
        clipped.push({ text: (h.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 60), scrollWidth: h.scrollWidth, clientWidth: h.clientWidth });
      }
    }
    return {
      viewport: { width: vw, height: window.innerHeight },
      documentScrollWidth: document.documentElement.scrollWidth,
      horizontalOverflow: document.documentElement.scrollWidth > vw + 1,
      smallTargets: small.slice(0, 25),
      clipped: clipped.slice(0, 25),
    };
  }, scopeSelector);
}

// ───────────────────────────── evidence capture ─────────────────────────────

export function evidencePath(...parts: string[]): string {
  const p = path.join(EVIDENCE_DIR, ...parts);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  return p;
}

export function saveJson(name: string, data: unknown): void {
  fs.writeFileSync(evidencePath(`${name}.json`), JSON.stringify(data, null, 2));
}

export async function shot(page: Page, name: string, fullPage = false): Promise<void> {
  await settleAnimations(page);
  await page.screenshot({ path: evidencePath("screens", `${name}.png`), fullPage });
}
