/**
 * Static repository/migration contract, not a replacement for real-role pgTAP.
 * Replays explicit table/column UPDATE and ALL grants/revokes in migration order,
 * including PUBLIC and ALL TABLES IN SCHEMA public. Tracks table-wide access so
 * a broad grant cannot masquerade as a missing-column repair.
 *
 * This is intentionally not a SQL interpreter: conditional/dynamic SQL, grantor
 * chains, role inheritance, default ACLs and deployed drift require DB tests.
 */
import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { updateAccount, type UpdateAccountPatch } from "./accountsRepo.js";
import type { TypedSupabaseClient } from "./supabaseClients.js";

const MIGRATIONS = new URL("../../../../supabase/migrations/", import.meta.url);
type Access = { tableWide: boolean; columns: Set<string> };
type Grants = Map<string, Access>;

function splitList(input: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < input.length; i++) {
    if (input[i] === "(") depth++;
    if (input[i] === ")") depth--;
    if (input[i] === "," && depth === 0) {
      parts.push(input.slice(start, i).trim());
      start = i + 1;
    }
  }
  parts.push(input.slice(start).trim());
  return parts;
}

function identifier(input: string): string {
  const trimmed = input.trim();
  return trimmed.startsWith('"') ? trimmed.slice(1, -1).replace(/""/g, '"') : trimmed.toLowerCase();
}

function targetsAccounts(targets: string): boolean {
  if (/^all\s+tables\s+in\s+schema\b/i.test(targets)) {
    return splitList(targets.replace(/^all\s+tables\s+in\s+schema\s+/i, "")).some((s) => identifier(s) === "public");
  }
  return splitList(targets.replace(/^table\s+/i, "")).some((target) => {
    const names = target.split(".").map(identifier);
    return names.length === 1 ? names[0] === "accounts" : names.length === 2 && names[0] === "public" && names[1] === "accounts";
  });
}

function replayUpdateGrants(sources: readonly string[]): Grants {
  const state: Grants = new Map();
  const statement = /\b(grant|revoke)\s+(grant\s+option\s+for\s+)?([^;]+?)\s+on\s+([^;]+?)\s+(?:to|from)\s+([^;]+);/gi;
  for (const source of sources) {
    // Ignore rollback prose and string literals (including quoted dynamic SQL).
    const sql = source.replace(/--[^\n]*|\/\*[\s\S]*?\*\/|'(?:''|[^'])*'/g, " ");
    for (const [, verb, optionOnly, privileges, targets, grantees] of sql.matchAll(statement)) {
      if (!targetsAccounts(targets!) || optionOnly) continue;
      const roles = splitList(grantees!.replace(/\s+(?:with\s+grant\s+option|granted\s+by|cascade|restrict)\b[\s\S]*$/i, "")).map(identifier);
      for (const privilege of splitList(privileges!)) {
        const update = /^(?:update|all(?:\s+privileges)?)(?:\s*\(([^)]*)\))?$/i.exec(privilege);
        if (!update) continue;
        for (const role of roles) {
          const access = state.get(role) ?? { tableWide: false, columns: new Set<string>() };
          state.set(role, access);
          if (update[1] === undefined) {
            access.tableWide = verb!.toLowerCase() === "grant";
            // PostgreSQL 17 REVOKE: revoking table privileges also revokes
            // corresponding column privileges for that grantee.
            if (!access.tableWide) access.columns.clear();
          } else {
            for (const column of splitList(update[1]).map(identifier)) {
              if (verb!.toLowerCase() === "grant") access.columns.add(column);
              else access.columns.delete(column);
            }
          }
        }
      }
    }
  }
  return state;
}

function effectiveAccess(state: Grants, role: string): Access {
  const direct = state.get(role);
  const publicAccess = state.get("public");
  return {
    tableWide: Boolean(direct?.tableWide || publicAccess?.tableWide),
    columns: new Set([...(direct?.columns ?? []), ...(publicAccess?.columns ?? [])]),
  };
}

const EVERY_FIELD: Required<UpdateAccountPatch> = {
  name: "Card", statementCloseDay: 10, paymentDueDay: 28, dueDateRelationship: "same_month",
  institution: "Example Bank", last4: "0034", cardNetwork: "visa",
};

async function writtenColumns(): Promise<string[]> {
  const chain = { eq: vi.fn(), select: vi.fn(), single: async () => ({ data: {}, error: null }) };
  chain.eq.mockReturnValue(chain);
  chain.select.mockReturnValue(chain);
  const update = vi.fn<(values: Record<string, unknown>) => typeof chain>().mockReturnValue(chain);
  const client = { from: () => ({ update }) } as unknown as TypedSupabaseClient;
  await updateAccount(client, "user-id", "account-id", EVERY_FIELD);
  return Object.keys(update.mock.calls[0]![0]).sort();
}

describe("accounts UPDATE migration contract", () => {
  it("grants authenticated exactly the columns the repository writes, without broadening anon or PUBLIC", async () => {
    const sources = readdirSync(MIGRATIONS).filter((file) => file.endsWith(".sql")).sort()
      .map((file) => readFileSync(new URL(file, MIGRATIONS), "utf8"));
    const state = replayUpdateGrants(sources);
    const columns = await writtenColumns();
    expect(columns).toHaveLength(Object.keys(EVERY_FIELD).length);
    expect(effectiveAccess(state, "authenticated").tableWide).toBe(false);
    expect([...effectiveAccess(state, "authenticated").columns].sort()).toEqual(columns);
    expect(effectiveAccess(state, "anon")).toEqual({ tableWide: false, columns: new Set() });
    expect(effectiveAccess(state, "public")).toEqual({ tableWide: false, columns: new Set() });
  });
});

describe("static grant replay regression cases", () => {
  it.each(["UPDATE", "ALL", "ALL PRIVILEGES"])("detects a table-wide %s grant", (privilege) => {
    const state = replayUpdateGrants([`GRANT ${privilege} ON TABLE public.accounts TO authenticated;`]);
    expect(effectiveAccess(state, "authenticated").tableWide).toBe(true);
  });

  it("replays combined privileges, multiple tables, quoted identifiers and multiple roles", () => {
    const state = replayUpdateGrants([
      'GRANT SELECT, UPDATE ("name", card_network) ON TABLE public.other, "public"."accounts" TO anon, authenticated;',
      "REVOKE UPDATE(card_network) ON accounts FROM anon;",
    ]);
    expect(effectiveAccess(state, "authenticated").columns).toEqual(new Set(["name", "card_network"]));
    expect(effectiveAccess(state, "anon").columns).toEqual(new Set(["name"]));
  });

  it("does not let a column revoke hide a still-live table-wide grant", () => {
    const state = replayUpdateGrants([
      "GRANT UPDATE ON public.accounts TO authenticated;",
      "REVOKE UPDATE(credit_used_minor, user_id) ON public.accounts FROM authenticated;",
    ]);
    expect(effectiveAccess(state, "authenticated").tableWide).toBe(true);
  });

  it.each(["UPDATE", "ALL PRIVILEGES"])("a table-level REVOKE %s clears prior columns, then permits narrow regrants", (privilege) => {
    const state = replayUpdateGrants([
      "GRANT UPDATE ON accounts TO authenticated;",
      "GRANT UPDATE(name, balance_minor) ON accounts TO authenticated;",
      `REVOKE ${privilege} ON accounts FROM authenticated;`,
      "GRANT UPDATE(name, card_network) ON accounts TO authenticated;",
    ]);
    expect(effectiveAccess(state, "authenticated")).toEqual({
      tableWide: false, columns: new Set(["name", "card_network"]),
    });
  });

  it("keeps PUBLIC privileges effective even after a direct role revoke", () => {
    const state = replayUpdateGrants([
      "GRANT UPDATE(user_id) ON accounts TO PUBLIC;",
      "REVOKE ALL ON accounts FROM authenticated;",
    ]);
    expect(effectiveAccess(state, "authenticated").columns).toEqual(new Set(["user_id"]));
    expect(effectiveAccess(state, "anon").columns).toEqual(new Set(["user_id"]));
  });

  it("tracks broad public-schema grants/revokes in chronological order", () => {
    const state = replayUpdateGrants([
      "GRANT ALL ON ALL TABLES IN SCHEMA public TO PUBLIC;",
      "REVOKE UPDATE ON ALL TABLES IN SCHEMA public FROM PUBLIC;",
      "GRANT UPDATE(card_network) ON accounts TO authenticated;",
    ]);
    expect(effectiveAccess(state, "authenticated")).toEqual({
      tableWide: false, columns: new Set(["card_network"]),
    });
    expect(effectiveAccess(state, "anon")).toEqual({ tableWide: false, columns: new Set() });
  });

  it("does not revoke access when only the grant option is revoked", () => {
    const state = replayUpdateGrants([
      "GRANT UPDATE(card_network) ON accounts TO authenticated WITH GRANT OPTION;",
      "REVOKE GRANT OPTION FOR UPDATE(card_network) ON accounts FROM authenticated;",
    ]);
    expect(effectiveAccess(state, "authenticated").columns).toEqual(new Set(["card_network"]));
  });

  it("ignores rollback comments, SQL string literals, unrelated schemas and case-sensitive role names", () => {
    const state = replayUpdateGrants([`
      -- GRANT UPDATE ON accounts TO authenticated;
      /* GRANT ALL ON accounts TO PUBLIC; */
      SELECT 'GRANT UPDATE(balance_minor) ON accounts TO authenticated;';
      GRANT UPDATE ON private.accounts TO authenticated;
      GRANT UPDATE ON accounts TO "Authenticated";
      GRANT SELECT ON accounts TO authenticated;
      GRANT UPDATE(card_network) ON public.accounts TO authenticated;
    `]);
    expect(effectiveAccess(state, "authenticated")).toEqual({
      tableWide: false, columns: new Set(["card_network"]),
    });
  });

  it("detects a later column revoke and supports ALL(column) regrants", () => {
    const state = replayUpdateGrants([
      "GRANT UPDATE(name, card_network) ON accounts TO authenticated;",
      "REVOKE UPDATE(card_network) ON accounts FROM authenticated;",
      "GRANT ALL(name) ON accounts TO authenticated;",
    ]);
    expect(effectiveAccess(state, "authenticated").columns).toEqual(new Set(["name"]));
  });
});
