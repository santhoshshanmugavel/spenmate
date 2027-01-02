/**
 * Dedicated credit-card QA isolation. Does not import the shared auth fixture.
 * No defaults, remote targets, stack management, grants, or migration changes.
 * See ../credit-card-edit.README.md for the private environment contract.
 */
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { test as base, expect, type Page } from "@playwright/test";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { Money } from "@spencare/domain-core";

const APPROVED_PROJECT = "spencare_cc_worktree_20270101";
const APPROVED_APP = "http://127.0.0.1:3063";
const APPROVED_API = "http://127.0.0.1:56321";
const APPROVED_CONTAINER = `supabase_db_${APPROVED_PROJECT}`;

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Isolated credit-card QA requires ${name}; no shared defaults are allowed.`);
  return value;
}

/** Config/list discovery needs only these non-secret values; it never connects. */
export function creditCardTarget() {
  const projectId = required("CC_E2E_PROJECT_ID");
  const baseURL = required("CC_E2E_BASE_URL");
  const supabaseURL = required("CC_E2E_SUPABASE_URL");
  if (projectId !== APPROVED_PROJECT || baseURL !== APPROVED_APP || supabaseURL !== APPROVED_API) {
    throw new Error("Refusing credit-card QA outside the lead-approved isolated project and loopback ports.");
  }
  return { projectId, baseURL, supabaseURL };
}

export const minor = (value: number): number => Number(Money.fromNumber(value, "INR").amountMinorUnits);
export const SAVE_ERROR = "Couldn't save your changes. Try again.";

export interface CardShape {
  institution?: string | null;
  last4?: string | null;
  network?: string | null;
  dueDay?: number | null;
  closeDay?: number | null;
  relationship?: "same_month" | "following_month" | null;
  debtMinor?: number;
}

const ACCOUNT_COLUMNS = "id,user_id,type,name,currency,balance_minor,credit_limit_minor,credit_used_minor,market_value_minor,institution,last4,card_network,statement_close_day,payment_due_day,due_date_relationship,is_archived";

export type ActionKind = "metadata" | "creditUsed" | "paymentSource" | "removePaymentSource" | "create" | "other";
type ActionRecord = { kind: ActionKind; accountId?: string; fields?: string[] };
type Rewrite = { kind: ActionKind; apply: (args: unknown[]) => void };
type QaUser = { id: string; email: string; password: string };

function actionKind(args: unknown[]): ActionKind {
  if (args.length === 1 && typeof args[0] === "object" && args[0] !== null) return "create";
  if (typeof args[0] !== "string") return "other";
  if (args.length === 1) return "removePaymentSource";
  if (typeof args[1] === "number") return "creditUsed";
  if (typeof args[1] === "string") return "paymentSource";
  if (typeof args[1] === "object" && args[1] !== null) return "metadata";
  return "other";
}

/** SQL is only for loading grandfathered shapes and deleting tracked synthetic rows. */
function literal(value: string | number | null): string {
  if (value === null) return "null";
  if (typeof value === "number") {
    if (!Number.isSafeInteger(value)) throw new Error("QA SQL requires integer values.");
    return String(value);
  }
  return `'${value.replaceAll("'", "''")}'`;
}

export class CreditCardQa {
  readonly calls: ActionRecord[] = [];
  readonly routes = new Set<string>();
  private readonly users = new Map<string, QaUser>();
  private rewrite: Rewrite | undefined;
  private main!: QaUser;

  constructor(
    private readonly admin: SupabaseClient,
    private readonly page: Page,
    private readonly target: ReturnType<typeof creditCardTarget>,
    private readonly container: string,
  ) {}

  get userId() { return this.main.id; }

  private owner(id = this.userId): QaUser {
    const user = this.users.get(id);
    if (!user) throw new Error("Refusing QA access to an untracked user.");
    return user;
  }

  private sql(statement: string): void {
    try {
      execFileSync("docker", [
        "exec", "-i", this.container, "psql", "-X", "-U", "postgres", "-d", "postgres",
        "-q", "-v", "ON_ERROR_STOP=1",
      ], { input: statement, stdio: ["pipe", "ignore", "pipe"], timeout: 20_000 });
    } catch {
      // Never echo command input, container environment, credentials or raw DB details.
      throw new Error("Isolated credit-card QA SQL fixture operation failed.");
    }
  }

  async createUser(): Promise<string> {
    const email = `qa-ccedit-${randomUUID()}@spencare.test`;
    const password = `Qa!9-${randomUUID()}`;
    const { data, error } = await this.admin.auth.admin.createUser({ email, password, email_confirm: true });
    if (error || !data.user) throw new Error("Could not create an isolated credit-card QA user.");
    const user = { id: data.user.id, email, password };
    this.users.set(user.id, user); // Register before any later seed can fail.
    const profile = await this.admin.from("profiles").upsert({
      user_id: user.id,
      display_name: "Synthetic card QA",
      onboarding_completed_at: new Date().toISOString(),
      privacy_mode_enabled: false,
      timezone: "Asia/Kolkata",
    });
    if (profile.error) throw new Error("Could not initialize isolated QA profile.");
    return user.id;
  }

  async initialize(): Promise<void> {
    this.main = this.owner(await this.createUser());
    // Only browser requests to the approved local app/API are permitted.
    await this.page.context().route("**/*", async (route) => {
      const url = new URL(route.request().url());
      if (!["http:", "https:"].includes(url.protocol)) return route.continue();
      if (![this.target.baseURL, this.target.supabaseURL].includes(url.origin)) return route.abort();
      return route.continue();
    });
    await this.page.route(`${this.target.baseURL}/settings/accounts`, async (route) => {
      const request = route.request();
      if (request.method() !== "POST" || !request.headers()["next-action"]) return route.continue();
      let args: unknown;
      try { args = JSON.parse(request.postData() ?? ""); } catch {
        throw new Error("Account action serialization changed; update the QA interceptor rather than bypassing it.");
      }
      if (!Array.isArray(args)) throw new Error("Expected account action argument array.");
      const kind = actionKind(args);
      this.calls.push({
        kind,
        ...(typeof args[0] === "string" ? { accountId: args[0] } : {}),
        ...(kind === "metadata" ? { fields: Object.keys(args[1] as object).sort() } : {}),
      });
      if (this.rewrite?.kind === kind) {
        const rewrite = this.rewrite;
        this.rewrite = undefined;
        rewrite.apply(args);
        return route.continue({ postData: JSON.stringify(args) });
      }
      return route.continue();
    });
    this.page.on("framenavigated", (frame) => {
      if (frame !== this.page.mainFrame() || !frame.url().startsWith(this.target.baseURL)) return;
      this.routes.add(new URL(frame.url()).pathname);
    });
  }

  async signIn(): Promise<void> {
    await this.page.goto("/login");
    await this.page.getByLabel("Email", { exact: true }).fill(this.main.email);
    await this.page.locator("#password").fill(this.main.password);
    await this.page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(this.page).toHaveURL(/\/home(?:\?|$)/, { timeout: 30_000 });
  }

  rewriteNext(kind: ActionKind, apply: (args: unknown[]) => void): void {
    if (this.rewrite) throw new Error("A QA action rewrite is already pending.");
    this.rewrite = { kind, apply };
  }

  async seedCard(name: string, shape: CardShape = {}, ownerId = this.userId): Promise<string> {
    this.owner(ownerId);
    const id = randomUUID();
    // INSERT identity enforcement deliberately cannot create pre-contract NULL rows.
    // LOCAL replica mode exists for this one transaction, never for the browser save.
    this.sql(`
      begin;
      set local session_replication_role = replica;
      insert into public.accounts
        (id,user_id,type,name,currency,balance_minor,credit_limit_minor,credit_used_minor,
         institution,last4,card_network,payment_due_day,statement_close_day,due_date_relationship)
      values (${literal(id)},${literal(ownerId)},'credit_card',${literal(name)},'INR',0,
        ${minor(5_000_000)},${minor(shape.debtMinor ?? 120_000)},
        ${literal(shape.institution ?? null)},${literal(shape.last4 ?? null)},${literal(shape.network ?? null)},
        ${literal(shape.dueDay === undefined ? 5 : shape.dueDay)},${literal(shape.closeDay ?? null)},
        ${literal(shape.relationship ?? null)});
      commit;
    `);
    return id;
  }

  async seedBank(ownerId = this.userId): Promise<string> {
    this.owner(ownerId);
    const result = await this.admin.from("accounts").insert({
      user_id: ownerId, type: "bank", name: "QA Savings", currency: "INR",
      balance_minor: minor(1_000_000), institution: "ICICI Bank", last4: "1111",
    }).select("id").single();
    if (result.error || !result.data) throw new Error("Could not seed isolated QA bank.");
    return result.data.id as string;
  }

  async seedShared(): Promise<{ relationshipId: string; cardId: string; siblingId: string }> {
    // Normal validated RPC: two physical cards, one shared limit, no trigger bypass.
    const client = await this.userClient();
    const result = await client.rpc("create_cc_relationship_with_new_cards", {
      p_user_id: this.userId, p_name: "QA Shared Facility", p_credit_limit_minor: minor(9_000_000),
      p_currency: "INR",
      p_cards: [
        { name: "QA Shared Card", institution: "HDFC Bank", last4: "2168", cardNetwork: "visa", outstandingMinor: minor(120_000) },
        { name: "QA Sibling Card", institution: "ICICI Bank", last4: "7777", cardNetwork: "mastercard", outstandingMinor: minor(40_000) },
      ],
    });
    if (result.error) throw new Error("Could not seed isolated shared-card relationship.");
    const cards = await this.admin.from("accounts").select("id,name").eq("user_id", this.userId).eq("type", "credit_card");
    if (cards.error) throw new Error("Could not read isolated shared-card fixtures.");
    const cardId = cards.data?.find((a) => a.name === "QA Shared Card")?.id as string | undefined;
    const siblingId = cards.data?.find((a) => a.name === "QA Sibling Card")?.id as string | undefined;
    const relationshipId = (result.data as { id?: string } | null)?.id;
    if (!cardId || !siblingId || !relationshipId) throw new Error("Shared QA fixture is incomplete.");
    return { relationshipId, cardId, siblingId };
  }

  private async userClient(): Promise<SupabaseClient> {
    const client = createClient(this.target.supabaseURL, required("CC_E2E_ANON_KEY"), {
      auth: { autoRefreshToken: false, persistSession: false },
    });
    const result = await client.auth.signInWithPassword({ email: this.main.email, password: this.main.password });
    if (result.error) throw new Error("Could not authenticate isolated QA RPC client.");
    return client;
  }

  async account(id: string, ownerId = this.userId) {
    this.owner(ownerId);
    const result = await this.admin.from("accounts").select(ACCOUNT_COLUMNS).eq("id", id).eq("user_id", ownerId).single();
    if (result.error || !result.data) throw new Error("Could not read tracked QA account.");
    return result.data;
  }

  async cards() {
    const result = await this.admin.from("accounts").select(ACCOUNT_COLUMNS).eq("user_id", this.userId).eq("type", "credit_card");
    if (result.error) throw new Error("Could not list tracked QA cards.");
    return result.data;
  }

  async paymentSource(cardId: string, ownerId = this.userId): Promise<string | null> {
    this.owner(ownerId);
    const result = await this.admin.from("credit_card_payment_sources").select("payment_account_id")
      .eq("user_id", ownerId).eq("credit_card_account_id", cardId).maybeSingle();
    if (result.error) throw new Error("Could not read tracked QA payment source.");
    return result.data?.payment_account_id as string | undefined ?? null;
  }

  async sharedState(relationshipId: string) {
    const relationship = await this.admin.from("cc_credit_relationships")
      .select("id,user_id,name,credit_limit_minor,currency,payment_source_account_id")
      .eq("user_id", this.userId).eq("id", relationshipId).single();
    const members = await this.admin.from("cc_credit_relationship_members")
      .select("account_id,user_id,relationship_id").eq("user_id", this.userId).eq("relationship_id", relationshipId).order("account_id");
    if (relationship.error || members.error) throw new Error("Could not read tracked QA shared relationship.");
    return { relationship: relationship.data, members: members.data };
  }

  async transactionCount(): Promise<number> {
    const result = await this.admin.from("transactions").select("id", { count: "exact", head: true }).eq("user_id", this.userId);
    if (result.error || result.count === null) throw new Error("Could not count tracked QA transactions.");
    return result.count;
  }

  async cleanup(): Promise<void> {
    const failures: Error[] = [];
    for (const user of this.users.values()) {
      try {
        const verified = await this.admin.auth.admin.getUserById(user.id);
        if (verified.error || verified.data.user.email !== user.email || !/^qa-ccedit-[0-9a-f-]{36}@spencare\.test$/.test(user.email)) {
          throw new Error("Refusing cleanup of an unverified credit-card QA user.");
        }
        // Only these tables are populated by this suite. Replica mode avoids
        // immutable audit triggers; it does not disable constraints globally.
        this.sql(`
          begin;
          set local session_replication_role = replica;
          delete from public.credit_card_payment_sources where user_id = ${literal(user.id)};
          delete from public.cc_credit_relationship_members where user_id = ${literal(user.id)};
          delete from public.cc_credit_relationships where user_id = ${literal(user.id)};
          delete from public.audit_log where user_id = ${literal(user.id)};
          delete from public.accounts where user_id = ${literal(user.id)};
          delete from public.rate_limit_buckets where bucket_key = ${literal(`login:${user.email}`)};
          delete from public.security_settings where user_id = ${literal(user.id)};
          commit;
        `);
        const deletion = await this.admin.auth.admin.deleteUser(user.id);
        if (deletion.error) throw new Error("Could not delete tracked credit-card QA user.");
        for (const table of ["profiles", "accounts", "audit_log", "credit_card_payment_sources", "cc_credit_relationships", "cc_credit_relationship_members"]) {
          const residue = await this.admin.from(table).select("user_id", { count: "exact", head: true }).eq("user_id", user.id);
          if (residue.error || residue.count !== 0) throw new Error(`Credit-card QA cleanup residue check failed: ${table}.`);
        }
      } catch (error) {
        failures.push(error instanceof Error ? error : new Error("Credit-card QA cleanup failed."));
      }
    }
    if (failures.length) throw new AggregateError(failures, "Isolated credit-card QA cleanup failed.");
  }
}

export const test = base.extend<{ qa: CreditCardQa }>({
  qa: async ({ page, baseURL }, use, testInfo) => {
    const target = creditCardTarget();
    if (
      baseURL !== target.baseURL ||
      testInfo.config.metadata.creditCardIsolatedProject !== target.projectId ||
      required("CC_E2E_TARGET_CONFIRMED") !== target.projectId ||
      required("CC_E2E_DB_CONTAINER") !== APPROVED_CONTAINER
    ) throw new Error("Refusing credit-card QA without the dedicated config and confirmed isolated container.");
    // Refuse redirected Docker daemons as well as shared container/port names.
    if (process.env.DOCKER_HOST || process.env.DOCKER_CONTEXT) {
      throw new Error("Credit-card QA requires the confirmed local Docker context, without overrides.");
    }
    let ports: Record<string, Array<{ HostPort: string }> | null>;
    try {
      ports = JSON.parse(execFileSync("docker", ["inspect", APPROVED_CONTAINER, "--format", "{{json .NetworkSettings.Ports}}"], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }));
    } catch { throw new Error("Could not verify the isolated QA database container."); }
    if (!ports["5432/tcp"]?.some((port) => port.HostPort === "56322")) {
      throw new Error("Refusing credit-card QA: database container is not bound to the approved isolated DB port.");
    }
    const admin = createClient(target.supabaseURL, required("CC_E2E_SERVICE_ROLE_KEY"), {
      auth: { autoRefreshToken: false, persistSession: false },
    });
    required("CC_E2E_ANON_KEY");
    const qa = new CreditCardQa(admin, page, target, APPROVED_CONTAINER);
    try {
      await qa.initialize();
      // Playwright's `use` callback is its fixture API, not a React Hook.
      // eslint-disable-next-line react-hooks/rules-of-hooks
      await use(qa);
    } finally {
      await testInfo.attach("credit-card-scope", {
        body: JSON.stringify({ project: target.projectId, routes: [...qa.routes].sort(), actions: qa.calls }, null, 2),
        contentType: "application/json",
      });
      await qa.cleanup();
    }
  },
});

export { expect };

export async function openEdit(page: Page, name: string, shared = false) {
  await page.goto("/settings/accounts");
  if (shared) {
    await page.getByRole("button", { name: `Edit billing for ${name}`, exact: true }).click();
  } else {
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    await page.getByRole("button", { name: new RegExp(`^Actions for ${escaped}(?:$|\\s)`) }).click();
    await page.getByRole("menuitem", { name: "Edit credit card", exact: true }).click();
  }
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("heading", { name: "Edit account", exact: true })).toBeVisible();
  return dialog;
}

export async function choose(page: Page, id: string, name: string) {
  await page.getByRole("dialog").locator(`#${id}`).click();
  await page.getByRole("option", { name, exact: true }).click();
}

export async function save(page: Page) {
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Save changes", exact: true }).click();
  let outcome = "saving";
  await expect.poll(async () => {
    if (await page.getByText(SAVE_ERROR, { exact: true }).isVisible()) outcome = "failed";
    else if (await dialog.count() === 0) outcome = "saved";
    return outcome;
  }, { timeout: 20_000, message: "Wait for the first save outcome, before a failure toast disappears." }).not.toBe("saving");
  if (outcome === "failed") {
    await page.screenshot({ path: test.info().outputPath("save-failure.png"), fullPage: true });
  }
  expect(outcome, "All save stages must succeed before the edit drawer closes.").toBe("saved");
  await expect(page.getByText(SAVE_ERROR, { exact: true })).toHaveCount(0);
}
