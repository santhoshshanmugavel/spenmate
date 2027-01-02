import { describeAmountForProvider } from "@spencare/domain-core";
import type { AuthContext } from "../types.js";
import { mcpActionForCommandType } from "./lifecycle.js";
import { REFERENCE_TABLES, SHARED_ROW_TABLES } from "./ownership.js";

/**
 * Every value a stored proposal will save, for the person approving it.
 *
 * A tool's preview is a short summary written by hand and can leave fields out.
 * This walks the payload itself, so nothing that executes can be missing from
 * the approval screen. Ids are shown as record names; a key this code has never
 * seen is still listed.
 */

type Row = Record<string, unknown>;
export interface PayloadDetail {
  label: string;
  value: string;
}

function labelFor(key: string): string {
  const words = key
    .replace(/(Minor|Ids?)$/, "")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/_/g, " ")
    .toLowerCase()
    .trim();
  const text = words || key;
  return text.charAt(0).toUpperCase() + text.slice(1);
}

export async function describeProposalPayload(ctx: AuthContext, commandType: string, payload: unknown): Promise<PayloadDetail[]> {
  const action = mcpActionForCommandType(commandType);
  const isRegistryAction = action !== undefined;
  const tables: Record<string, string> = { ...REFERENCE_TABLES, ...(action?.refs ?? {}) };
  if (/contributionplan/i.test(commandType)) tables.planId = "goal_contribution_plans";

  const cache = new Map<string, Promise<Row | null>>();
  const fetchRow = (table: string, id: string): Promise<Row | null> => {
    const key = `${table}:${id}`;
    let pending = cache.get(key);
    if (!pending) {
      pending = (async () => {
        const { data, error } = await ctx.supabase.from(table as never).select("*").eq("id" as never, id as never).maybeSingle();
        if (error) throw new Error(`describeProposalPayload: couldn't read ${table}.`);
        const row = data as Row | null;
        const visible = row && (row.user_id === ctx.userId || (row.user_id === null && SHARED_ROW_TABLES.has(table)));
        return visible ? row : null;
      })();
      cache.set(key, pending);
    }
    return pending;
  };

  const { data: profile } = await ctx.supabase.from("profiles").select("timezone").eq("user_id", ctx.userId).maybeSingle();
  const timeZone = (profile as { timezone?: string | null } | null)?.timezone || "Asia/Kolkata";
  const day = (value: unknown) => new Intl.DateTimeFormat("en-CA", { timeZone }).format(new Date(String(value)));
  const money = (amount: number, currency: string) => describeAmountForProvider(amount, currency, false);

  /** The currency of the first referenced record that has one. */
  let currency: string | undefined = typeof (payload as Row | null)?.currency === "string" ? ((payload as Row).currency as string) : undefined;

  async function recordName(table: string, id: string): Promise<string> {
    const row = await fetchRow(table, id);
    if (!row) return `Unknown record (${id})`;
    currency ??= typeof row.currency === "string" ? row.currency : undefined;
    const parts: string[] = [];
    const name = row.name ?? row.nickname ?? row.employer_name ?? row.display_name ?? row.title ?? row.merchant ?? row.item_name ?? row.description;
    if (name) parts.push(String(name));
    if (typeof row.commitment_id === "string") parts.push(await recordName("planned_commitments", row.commitment_id));
    if (!name && typeof row.category_id === "string") parts.push(await recordName("categories", row.category_id));
    if (table === "transactions" || !name) {
      if (row.amount_minor !== undefined && row.amount_minor !== null) parts.push(money(Number(row.amount_minor), currency ?? "INR"));
      if (row.occurred_at) parts.push(day(row.occurred_at));
      if (row.due_date) parts.push(`due ${String(row.due_date)}`);
    }
    return parts.join(" · ") || id;
  }

  // Resolve every referenced record first, so amounts get the right currency.
  const names = new Map<string, string>();
  async function collect(value: unknown, table: string | undefined): Promise<void> {
    if (typeof value === "string") {
      if (table && !names.has(`${table}:${value}`)) names.set(`${table}:${value}`, await recordName(table, value));
      return;
    }
    if (Array.isArray(value)) {
      for (const entry of value) await collect(entry, table);
    } else if (value && typeof value === "object") {
      for (const [key, entry] of Object.entries(value)) await collect(entry, tables[key]);
    }
  }
  await collect(payload, undefined);

  const details: PayloadDetail[] = [];
  function describe(value: unknown, key: string, label: string): void {
    if (value === undefined) return;
    const table = tables[key];
    if (value === null) details.push({ label, value: "Cleared" });
    else if (typeof value === "boolean") details.push({ label, value: value ? "Yes" : "No" });
    else if (typeof value === "number") details.push({ label, value: key.endsWith("Minor") ? money(value, currency ?? "INR") : String(value) });
    else if (typeof value === "string") details.push({ label, value: table ? (names.get(`${table}:${value}`) ?? value) : value });
    else if (Array.isArray(value)) {
      if (value.length === 0) details.push({ label, value: "None" });
      else if (value.every((entry) => entry === null || typeof entry !== "object")) {
        details.push({ label, value: value.map((entry) => (table ? (names.get(`${table}:${String(entry)}`) ?? String(entry)) : String(entry))).join(", ") });
      } else value.forEach((entry, index) => describe(entry, key, `${label} ${index + 1}`));
    } else {
      const entries = Object.entries(value as Row);
      if (entries.length === 0) details.push({ label, value: "None" });
      for (const [childKey, child] of entries) {
        // `reviewed*` fields hold what the user saw at propose time, only so
        // execution can refuse if it changed. They are never saved.
        if (isRegistryAction && /^reviewed[A-Z]/.test(childKey)) continue;
        describe(child, childKey, label ? `${label} · ${labelFor(childKey)}` : labelFor(childKey));
      }
    }
  }
  if (payload && typeof payload === "object") describe(payload, "", "");
  return details;
}
