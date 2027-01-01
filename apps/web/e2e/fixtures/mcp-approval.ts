/**
 * Isolated local-Supabase data helpers for the MCP approval-flow E2E.
 *
 * Mirrors the P0 incident payload: an MCP-created itemized expense (credit
 * card ending 2168, merchant "Setron Retail Pvt Ltd Alandur", ₹255.69 on
 * 2026-12-27 20:20 IST). All values are synthetic; service-role access is
 * pinned to the loopback Supabase URL.
 */
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { randomUUID } from "node:crypto";
import type { Page } from "@playwright/test";
import { hashMcpToken } from "@spencare/domain-core";
import { LOCAL_SERVICE_KEY, LOCAL_SUPABASE_URL, createQAUser, deleteQAUser, runWithCleanup, signInViaUI } from "./auth";

const PASSWORD = "SpencareQA2026!";

export interface McpApprovalScenario {
  email: string;
  password: string;
  userId: string;
  confirmationId: string;
  sessionId: string;
  approvalPath: string;
  creditCardAccountId: string;
  bankAccountId: string;
  categoryId: string;
  amountMinor: number;
  cleanup: () => Promise<void>;
}

function serviceClient(): SupabaseClient {
  return createClient(LOCAL_SUPABASE_URL, LOCAL_SERVICE_KEY, { auth: { persistSession: false } });
}

/**
 * Creates a disposable QA user and seeds a pending, MCP-sourced
 * createItemizedTransaction proposal exactly like the P0 incident. Returns
 * the data the spec needs plus the cleanup that deletes the user (proposals,
 * sessions and transactions cascade with the user).
 */
export async function createMcpItemizedProposal(amountMinor = 25569): Promise<McpApprovalScenario> {
  const client = serviceClient();
  const email = `mcp-approval-${randomUUID()}@spencare.test`;
  const userId = await createQAUser(email, PASSWORD);
  const bankAccountId = randomUUID();
  const creditCardAccountId = randomUUID();
  const categoryId = randomUUID();
  const confirmationId = randomUUID();
  const sessionId = randomUUID();

  const { error: accountsError } = await client.from("accounts").insert([
    {
      id: bankAccountId, user_id: userId, type: "bank", name: "MCP QA Bank",
      currency: "INR", balance_minor: 1000_0000, institution: "QA Bank", last4: "0101",
    },
    {
      id: creditCardAccountId, user_id: userId, type: "credit_card", name: "IDFC First Digital UPI",
      currency: "INR", balance_minor: 0, credit_limit_minor: 150_000_00, credit_used_minor: 7599,
      institution: "IDFC FIRST Bank", last4: "2168",
    },
  ]);
  if (accountsError) throw accountsError;
  const { error: categoryError } = await client.from("categories").insert({
    id: categoryId, user_id: userId, name: "Snacks",
  });
  if (categoryError) throw categoryError;

  // A live, write-scoped MCP session so the approval link's session param is meaningful.
  const { error: sessionError } = await client.from("mcp_sessions").insert({
    id: sessionId, user_id: userId, client_name: "QA MCP client",
    token_hash: hashMcpToken(`qa-mcp-${randomUUID()}`),
    scopes: ["read", "write"], expires_at: null, revoked_at: null,
  });
  if (sessionError) throw sessionError;

  const { error: proposalError } = await client.from("pending_confirmations").insert({
    id: confirmationId, user_id: userId, source: "mcp", command_type: "createItemizedTransaction",
    payload: {
      accountId: creditCardAccountId,
      type: "expense",
      amountMinor,
      merchant: "Setron Retail Pvt Ltd Alandur",
      itemName: null,
      description: null,
      occurredAt: "2026-12-27T20:20:00+05:30",
      items: [{ name: "Snacks", brand: null, amountMinor, categoryId }],
    },
    preview: {
      summary: `Record one INR ${amountMinor / 100} purchase from Setron Retail Pvt Ltd Alandur with 1 categorized items.`,
      fields: [
        { label: "Account", value: "IDFC First Digital UPI" },
        { label: "Merchant", value: "Setron Retail Pvt Ltd Alandur" },
        { label: "1. Snacks", value: `INR ${amountMinor / 100} · Snacks` },
        { label: "Total", value: `INR ${amountMinor / 100}` },
        { label: "Date", value: "2026-12-27T20:20:00+05:30" },
      ],
    },
    status: "pending",
    expires_at: new Date(Date.now() + 10 * 60 * 1000).toISOString(),
  });
  if (proposalError) throw proposalError;

  const approvalPath =
    `/settings/mcp/approve?confirmation=${encodeURIComponent(confirmationId)}` +
    `&session=${encodeURIComponent(sessionId)}`;

  return {
    email, password: PASSWORD, userId, confirmationId, sessionId, approvalPath,
    creditCardAccountId, bankAccountId, categoryId, amountMinor,
    cleanup: async () => {
      await deleteQAUser(userId, email);
    },
  };
}

/** Signs the scenario's user into the web app and opens the approval path. */
export async function openApprovalPage(page: Page, scenario: McpApprovalScenario): Promise<void> {
  await signInViaUI(page, scenario.email, scenario.password);
  await page.goto(scenario.approvalPath);
}

/** Factory that seeds + cleans up inside runWithCleanup (mirrors other fixtures). */
export async function withMcpApprovalScenario<T>(fn: (scenario: McpApprovalScenario) => Promise<T>): Promise<T> {
  const scenario = await createMcpItemizedProposal();
  return runWithCleanup(() => fn(scenario), [() => deleteQAUser(scenario.userId, scenario.email)]);
}
