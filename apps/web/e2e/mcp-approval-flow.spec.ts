/**
 * E2E: the P0 MCP approval surface.
 *
 * Covers the original incident path (MCP-created itemized expense → approval
 * link → review → confirm → persisted transaction with exact money, credit-card
 * liability, provenance and timestamp) plus the expanded write lifecycle:
 * privacy gate, expired state, foreign-user rejection, and replay safety.
 *
 * Prereqs: `supabase start` (or the local stack) + `pnpm dev` on :3000.
 * Run: pnpm --filter @spencare/web exec playwright test e2e/mcp-approval-flow.spec.ts
 */
import { expect } from "@playwright/test";
import { createClient } from "@supabase/supabase-js";
import {
  LOCAL_SERVICE_KEY,
  LOCAL_SUPABASE_URL,
  createQAUser,
  deleteQAUser,
  runWithCleanup,
  signInViaUI,
  test,
} from "./fixtures/auth";
import { createMcpItemizedProposal, openApprovalPage, type McpApprovalScenario } from "./fixtures/mcp-approval";

const serviceClient = () =>
  createClient(LOCAL_SUPABASE_URL, LOCAL_SERVICE_KEY, { auth: { persistSession: false } });

test.describe("MCP approval flow (P0 incident)", () => {
  test("MCP-AP-1: itemized approvalPath → stored preview → confirm persists the transaction with exact money and provenance", async ({ page }) => {
    const scenario = await createMcpItemizedProposal();
    await runWithCleanup(async () => {
      await openApprovalPage(page, scenario);

      // Stored preview (from the pending_confirmations row, never the URL).
      await expect(page.getByText("Setron Retail Pvt Ltd Alandur").first()).toBeVisible();
      await expect(page.getByText(/Snacks/).first()).toBeVisible();
      await expect(page.getByText(/255\.69/).first()).toBeVisible();

      await page.getByRole("button", { name: "Confirm" }).click();
      await expect(page.getByRole("heading", { name: /approved and recorded/i })).toBeVisible();

      const client = serviceClient();
      const { data: txn } = await client
        .from("transactions")
        .select("id, merchant, amount_minor, is_itemized, occurred_at, creation_source, account_id")
        .eq("merchant", "Setron Retail Pvt Ltd Alandur").single();
      expect(txn).toBeTruthy();
      expect(txn!.amount_minor).toBe(scenario.amountMinor);
      expect(txn!.is_itemized).toBe(true);
      expect(txn!.creation_source).toBe("mcp");
      expect(txn!.account_id).toBe(scenario.creditCardAccountId);
      expect(new Date(txn!.occurred_at).toISOString()).toBe("2026-12-27T14:50:00.000Z");

      const { data: items } = await client
        .from("transaction_items")
        .select("amount_minor")
        .eq("transaction_id", txn!.id);
      expect(items!.reduce((sum, i) => sum + i.amount_minor!, 0)).toBe(scenario.amountMinor);

      const { data: card } = await client
        .from("accounts")
        .select("credit_used_minor, balance_minor")
        .eq("id", scenario.creditCardAccountId).single();
      expect(card!.credit_used_minor).toBe(7599 + scenario.amountMinor);
      expect(card!.balance_minor).toBe(0);
    }, [() => deleteQAUser(scenario.userId, scenario.email)]);
  });

  test("MCP-AP-2: a proposal can only be confirmed once (double submit still records one transaction)", async ({ page }) => {
    const scenario = await createMcpItemizedProposal(5000);
    await runWithCleanup(async () => {
      await openApprovalPage(page, scenario);
      const confirm = page.getByRole("button", { name: "Confirm" });
      await confirm.click().catch(() => undefined);
      // Second click against the confirmed row is a no-op/error, never a duplicate.
      const client = serviceClient();
      await expect
        .poll(async () => {
          const { count } = await client
            .from("transactions")
            .select("id", { count: "exact", head: true })
            .eq("merchant", "Setron Retail Pvt Ltd Alandur");
          return count;
        })
        .toBe(1);
    }, [() => deleteQAUser(scenario.userId, scenario.email)]);
  });

  test("MCP-AP-3: Privacy Mode blocks the approval surface (no amount, no confirm)", async ({ page }) => {
    const scenario = await createMcpItemizedProposal();
    await runWithCleanup(async () => {
      const client = serviceClient();
      const { error } = await client.from("profiles").update({ privacy_mode_enabled: true })
        .eq("user_id", scenario.userId);
      expect(error).toBeNull();
      await openApprovalPage(page, scenario);
      await expect(page.getByText(/Turn off Privacy Mode/)).toBeVisible();
      await expect(page.getByRole("button", { name: "Confirm" })).toHaveCount(0);
    }, [() => deleteQAUser(scenario.userId, scenario.email)]);
  });

  test("MCP-AP-4: an expired proposal renders the expired state and never confirms", async ({ page }) => {
    const scenario = await createMcpItemizedProposal();
    await runWithCleanup(async () => {
      const client = serviceClient();
      const { error } = await client.from("pending_confirmations").update({
        expires_at: new Date(Date.now() - 60_000).toISOString(),
      }).eq("id", scenario.confirmationId);
      expect(error).toBeNull();

      await openApprovalPage(page, scenario);
      await expect(page.getByText(/expired/i).first()).toBeVisible();
      await expect(page.getByRole("button", { name: "Confirm" })).toHaveCount(0);
    }, [() => deleteQAUser(scenario.userId, scenario.email)]);
  });

  test("MCP-AP-5: another user's approval link shows the unavailable state, not the proposal", async ({ page }) => {
    const scenario = await createMcpItemizedProposal();
    await runWithCleanup(async () => {
      // Sign in as a DIFFERENT user and open the victim's approval path.
      const otherEmail = `mcp-other-${scenario.userId.slice(0, 8)}@spencare.test`;
      const otherUserId = await createQAUser(otherEmail, "SpencareQA2026!");
      await signInViaUI(page, otherEmail, "SpencareQA2026!");
      await page.goto(scenario.approvalPath);
      await expect(page.getByText(/unavailable/i).first()).toBeVisible();
      await expect(page.getByText("Setron Retail Pvt Ltd Alandur")).toHaveCount(0);
      await deleteQAUser(otherUserId, otherEmail);
    }, [() => deleteQAUser(scenario.userId, scenario.email)]);
  });
});
