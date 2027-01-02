import { beforeAll, describe, expect, it } from "vitest";
import { createClient } from "@supabase/supabase-js";
import { connect, createTestUser, env, revoke, rows, type McpConnection, type TestUser } from "./harness.js";
import { createBank, createCard, createCategory } from "./fixtures.js";

/** Adversarial checks of the consent boundary, with two isolated users. */
let alice: TestUser;
let mallory: TestUser;
let aliceMcp: McpConnection;
let malloryMcp: McpConnection;
let accountId: string;
let cardId: string;
let categoryId: string;

beforeAll(async () => {
  [alice, mallory] = await Promise.all([createTestUser(), createTestUser()]);
  [aliceMcp, malloryMcp] = await Promise.all([connect(alice), connect(mallory)]);
  [accountId, cardId, categoryId] = await Promise.all([
    createBank(alice, aliceMcp),
    createCard(alice, aliceMcp),
    createCategory(alice, aliceMcp, "Integration Snacks"),
  ]);
});

const expense = (description: string) => ({
  kind: "expense",
  accountId,
  categoryId,
  amountMinor: 1234,
  itemName: description,
  description,
  occurredAt: "2026-12-27",
});
const recorded = (description: string) => rows("transactions", { user_id: alice.userId, description });

describe("direct execution", () => {
  it("confirmMcpAction executes immediately — no approval step needed", async () => {
    const id = await aliceMcp.propose("proposeAddExpense", expense("direct-execute"));
    const reply = await aliceMcp.call("confirmMcpAction", { confirmationId: id });
    expect(reply.data).toMatchObject({ executed: true, status: "confirmed" });
    expect(await recorded("direct-execute")).toHaveLength(1);
  });

  it("a confirmed proposal cannot be confirmed a second time", async () => {
    const id = await aliceMcp.propose("proposeAddExpense", expense("replay-guard"));
    await aliceMcp.call("confirmMcpAction", { confirmationId: id });
    const second = await aliceMcp.call("confirmMcpAction", { confirmationId: id });
    expect(second.isError).toBe(true);
    expect(await recorded("replay-guard")).toHaveLength(1);
  });

  it("concurrent confirmations record one transaction", async () => {
    const id = await aliceMcp.propose("proposeAddExpense", expense("concurrent"));
    const replies = await Promise.all([1, 2, 3].map(() => aliceMcp.call("confirmMcpAction", { confirmationId: id })));
    expect(replies.filter((reply) => reply.data?.executed === true)).toHaveLength(1);
    expect(await recorded("concurrent")).toHaveLength(1);
  });

  it("getActionStatus reports confirmed after direct execution", async () => {
    const id = await aliceMcp.propose("proposeAddExpense", expense("status-check"));
    await aliceMcp.call("confirmMcpAction", { confirmationId: id });
    const status = await aliceMcp.call("getActionStatus", { confirmationId: id });
    expect(status.data).toMatchObject({ status: "confirmed", executed: true });
  });
});

describe("web-only types", () => {
  it("transfers always return awaiting_user_approval with an approval link", async () => {
    const id = await aliceMcp.propose("proposeTransfer", {
      fromAccountId: accountId, toAccountId: cardId, amountMinor: 1000, occurredAt: "2026-12-27",
    });
    const reply = await aliceMcp.call("confirmMcpAction", { confirmationId: id });
    expect(reply.data).toMatchObject({ executed: false, status: "awaiting_user_approval" });
    expect(reply.data.approvalPath).toContain(id);
    await aliceMcp.call("cancelPendingAction", { confirmationId: id });
  });
});

describe("the database function is unreachable for regular clients", () => {
  it("confirm_mcp_command_service cannot be called by a signed-in or anonymous client", async () => {
    const id = await aliceMcp.propose("proposeAddExpense", expense("direct-rpc"));
    const args = { p_user_id: alice.userId, p_session_id: aliceMcp.sessionId, p_confirmation_id: id };
    const signedIn = await alice.web.supabase.rpc("confirm_mcp_command_service" as never, args as never);
    const anon = await createClient(env.url, env.anonKey).rpc("confirm_mcp_command_service", args);
    expect(signedIn.error).not.toBeNull();
    expect(anon.error).not.toBeNull();
    await aliceMcp.call("cancelPendingAction", { confirmationId: id });
  });
});

describe("session and customer isolation", () => {
  it("another session of the same user cannot execute or cancel the proposal", async () => {
    const other = await connect(alice);
    const id = await aliceMcp.propose("proposeAddExpense", expense("other-session"));
    expect((await other.call("confirmMcpAction", { confirmationId: id })).isError).toBe(true);
    expect((await other.call("cancelPendingAction", { confirmationId: id })).isError).toBe(true);
    expect(await recorded("other-session")).toHaveLength(0);
    const [proposal] = await rows("pending_confirmations", { id });
    expect(proposal.status).toBe("pending");
    await aliceMcp.call("cancelPendingAction", { confirmationId: id });
  });

  it("another customer cannot see, execute, or cancel the proposal", async () => {
    const id = await aliceMcp.propose("proposeAddExpense", expense("cross-customer"));
    expect((await malloryMcp.call("getActionStatus", { confirmationId: id })).isError).toBe(true);
    expect((await malloryMcp.call("confirmMcpAction", { confirmationId: id })).isError).toBe(true);
    expect((await malloryMcp.call("cancelPendingAction", { confirmationId: id })).isError).toBe(true);
    expect(await recorded("cross-customer")).toHaveLength(0);
    await aliceMcp.call("confirmMcpAction", { confirmationId: id });
  });

  it("refuses another customer's account and category in a proposal", async () => {
    const reply = await malloryMcp.call("proposeAddExpense", { ...expense("foreign-ids") });
    expect(reply.isError).toBe(true);
    expect(await rows("pending_confirmations", { user_id: mallory.userId, command_type: "createTransaction" })).toHaveLength(0);
  });

  it("ignores a user id supplied by the client", async () => {
    const id = await aliceMcp.propose("proposeAddExpense", { ...expense("spoofed-user"), userId: mallory.userId, user_id: mallory.userId });
    await aliceMcp.call("confirmMcpAction", { confirmationId: id });
    const [transaction] = await recorded("spoofed-user");
    expect(transaction.user_id).toBe(alice.userId);
  });

  it("revoking the session blocks execution of what it already proposed", async () => {
    const doomed = await connect(alice);
    const id = await doomed.propose("proposeAddExpense", expense("revoked"));
    await revoke(alice, doomed.sessionId);
    expect((await doomed.call("confirmMcpAction", { confirmationId: id })).isError).toBe(true);
    expect(await recorded("revoked")).toHaveLength(0);
  });

  it("a read-only session cannot propose", async () => {
    const reader = await connect(alice, { scopes: ["read"] });
    expect((await reader.call("proposeAddExpense", expense("read-only"))).isError).toBe(true);
    expect(await recorded("read-only")).toHaveLength(0);
  });

  it("an expired proposal cannot be confirmed", async () => {
    const id = await aliceMcp.propose("proposeAddExpense", expense("expired"));
    await alice.web.serviceRoleSupabase.from("pending_confirmations").update({ expires_at: new Date(Date.now() - 1000).toISOString() }).eq("id", id);
    expect((await aliceMcp.call("confirmMcpAction", { confirmationId: id })).isError).toBe(true);
    expect(await recorded("expired")).toHaveLength(0);
  });

  it("confirmMcpAction rejects a Spensa-sourced proposal (source !== 'mcp')", async () => {
    // Simulate a Spensa (non-MCP) proposal inserted into pending_confirmations. The MCP
    // direct-action gate must refuse it — an MCP client cannot confirm Spensa proposals.
    const id = await aliceMcp.propose("proposeAddExpense", expense("spensa-source-reject"));
    await alice.web.serviceRoleSupabase
      .from("pending_confirmations")
      .update({ source: "spensa" })
      .eq("id", id);
    expect((await aliceMcp.call("confirmMcpAction", { confirmationId: id })).isError).toBe(true);
    expect(await recorded("spensa-source-reject")).toHaveLength(0);
  });
});
