import { beforeAll, describe, expect, it } from "vitest";
import { createClient } from "@supabase/supabase-js";
import { approveInWeb, connect, createTestUser, env, revoke, rows, type McpConnection, type TestUser } from "./harness.js";
import { createBank, createCategory } from "./fixtures.js";

/** Adversarial checks of the consent boundary, with two isolated users. */
let alice: TestUser;
let mallory: TestUser;
let aliceMcp: McpConnection;
let malloryMcp: McpConnection;
let accountId: string;
let categoryId: string;

beforeAll(async () => {
  [alice, mallory] = await Promise.all([createTestUser(), createTestUser()]);
  [aliceMcp, malloryMcp] = await Promise.all([connect(alice), connect(mallory)]);
  accountId = await createBank(alice, aliceMcp);
  categoryId = await createCategory(alice, aliceMcp, "Integration Snacks");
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
const approving = { answer: () => ({ action: "accept" as const, content: { approve: true } }) };

describe("a model cannot approve its own proposal", () => {
  it("confirmMcpAction without client elicitation executes nothing, however it is called", async () => {
    const id = await aliceMcp.propose("proposeAddExpense", expense("no-elicitation"));
    for (const extra of [{}, { approved: true }, { approve: true, userConfirmed: "yes" }]) {
      const reply = await aliceMcp.call("confirmMcpAction", { confirmationId: id, ...extra });
      expect(reply.data).toMatchObject({ executed: false, status: "awaiting_user_approval" });
      expect(reply.data.approvalPath).toContain(id);
    }
    expect(await recorded("no-elicitation")).toHaveLength(0);
    expect((await aliceMcp.call("getActionStatus", { confirmationId: id })).data).toMatchObject({ executed: false });
  });

  it("the web approval then runs it exactly once", async () => {
    const id = await aliceMcp.propose("proposeAddExpense", expense("web-approved"));
    expect((await approveInWeb(alice, id)).ok).toBe(true);
    expect((await approveInWeb(alice, id)).ok).toBe(false);
    expect(await recorded("web-approved")).toHaveLength(1);
    expect((await aliceMcp.call("getActionStatus", { confirmationId: id })).data).toMatchObject({ status: "confirmed", executed: true });
  });

  it("the database function is unreachable for a signed-in or anonymous client", async () => {
    const id = await aliceMcp.propose("proposeAddExpense", expense("direct-rpc"));
    const args = { p_user_id: alice.userId, p_session_id: aliceMcp.sessionId, p_confirmation_id: id };
    const signedIn = await alice.web.supabase.rpc("confirm_mcp_command_service" as never, args as never);
    const anon = await createClient(env.url, env.anonKey).rpc("confirm_mcp_command_service", args);
    expect(signedIn.error).not.toBeNull();
    expect(anon.error).not.toBeNull();
    expect(await recorded("direct-rpc")).toHaveLength(0);
  });
});

describe("client elicitation", () => {
  it("falls back to web approval when the client does not advertise elicitation support", async () => {
    // No elicitation script → no elicitation capability declared → server auto-detects
    // getClientCapabilities()?.elicitation?.form = undefined → canElicit = false.
    // This is exactly what happens on the stateless remote HTTP transport.
    const mcp = await connect(alice);
    const id = await mcp.propose("proposeAddExpense", expense("remote-elicit"));
    expect((await mcp.call("confirmMcpAction", { confirmationId: id })).data).toMatchObject({ executed: false, status: "awaiting_user_approval" });
    expect(await recorded("remote-elicit")).toHaveLength(0);
  });

  it("runs the stored proposal only when the user approves the prompt", async () => {
    const prompts: string[] = [];
    const mcp = await connect(alice, {
      elicitation: {
        answer: (message) => {
          prompts.push(message);
          return { action: "accept", content: { approve: true } };
        },
      },
    });
    const id = await mcp.propose("proposeAddExpense", expense("elicited"));
    const reply = await mcp.call("confirmMcpAction", { confirmationId: id });
    expect(reply.data).toMatchObject({ executed: true });
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain("Everyday Bank");
    const [transaction] = await recorded("elicited");
    expect(transaction.amount_minor).toBe(1234);
    expect(transaction.creation_source).toBe("mcp");
    const replay = await mcp.call("confirmMcpAction", { confirmationId: id });
    expect(replay.isError).toBe(true);
    expect(await recorded("elicited")).toHaveLength(1);
  });

  it.each([
    ["declines", { action: "decline" as const }, "cancelled"],
    ["leaves the box unticked", { action: "accept" as const, content: { approve: false } }, "cancelled"],
    ["dismisses the prompt", { action: "cancel" as const }, "pending"],
  ])("executes nothing when the user %s", async (label, answer, status) => {
    const mcp = await connect(alice, { elicitation: { answer: () => answer } });
    const id = await mcp.propose("proposeAddExpense", expense(`elicit-${label}`));
    const reply = await mcp.call("confirmMcpAction", { confirmationId: id });
    expect(reply.data.executed).toBe(false);
    expect(await recorded(`elicit-${label}`)).toHaveLength(0);
    const [proposal] = await rows("pending_confirmations", { id });
    expect(proposal.status).toBe(status);
  });

  it("concurrent confirmations record one transaction", async () => {
    const mcp = await connect(alice, { elicitation: approving });
    const id = await mcp.propose("proposeAddExpense", expense("concurrent"));
    const replies = await Promise.all([1, 2, 3].map(() => mcp.call("confirmMcpAction", { confirmationId: id })));
    expect(replies.filter((reply) => reply.data?.executed === true)).toHaveLength(1);
    expect(await recorded("concurrent")).toHaveLength(1);
  });

  it("concurrent web approvals record one transaction", async () => {
    const id = await aliceMcp.propose("proposeAddExpense", expense("concurrent-web"));
    const results = await Promise.all([approveInWeb(alice, id), approveInWeb(alice, id)]);
    expect(results.filter((result) => result.ok)).toHaveLength(1);
    expect(await recorded("concurrent-web")).toHaveLength(1);
  });
});

describe("session and customer isolation", () => {
  it("another session of the same user cannot execute or cancel the proposal", async () => {
    const other = await connect(alice, { elicitation: approving });
    const id = await aliceMcp.propose("proposeAddExpense", expense("other-session"));
    expect((await other.call("confirmMcpAction", { confirmationId: id })).isError).toBe(true);
    expect((await other.call("cancelPendingAction", { confirmationId: id })).isError).toBe(true);
    expect(await recorded("other-session")).toHaveLength(0);
    const [proposal] = await rows("pending_confirmations", { id });
    expect(proposal.status).toBe("pending");
  });

  it("another customer cannot see, execute, cancel or approve it", async () => {
    const intruder = await connect(mallory, { elicitation: approving });
    const id = await aliceMcp.propose("proposeAddExpense", expense("cross-customer"));
    expect((await intruder.call("getActionStatus", { confirmationId: id })).isError).toBe(true);
    expect((await intruder.call("confirmMcpAction", { confirmationId: id })).isError).toBe(true);
    expect((await intruder.call("cancelPendingAction", { confirmationId: id })).isError).toBe(true);
    expect((await approveInWeb(mallory, id)).ok).toBe(false);
    expect(await recorded("cross-customer")).toHaveLength(0);
  });

  it("refuses another customer's account and category in a proposal", async () => {
    const reply = await malloryMcp.call("proposeAddExpense", { ...expense("foreign-ids") });
    expect(reply.isError).toBe(true);
    expect(await rows("pending_confirmations", { user_id: mallory.userId, command_type: "createTransaction" })).toHaveLength(0);
  });

  it("ignores a user id supplied by the client", async () => {
    const id = await aliceMcp.propose("proposeAddExpense", { ...expense("spoofed-user"), userId: mallory.userId, user_id: mallory.userId });
    expect((await approveInWeb(alice, id)).ok).toBe(true);
    const [transaction] = await recorded("spoofed-user");
    expect(transaction.user_id).toBe(alice.userId);
  });

  it("revoking the session blocks approval of what it already proposed", async () => {
    const doomed = await connect(alice, { elicitation: approving });
    const id = await doomed.propose("proposeAddExpense", expense("revoked"));
    await revoke(alice, doomed.sessionId);
    expect((await approveInWeb(alice, id)).ok).toBe(false);
    expect((await doomed.call("confirmMcpAction", { confirmationId: id })).isError).toBe(true);
    expect(await recorded("revoked")).toHaveLength(0);
  });

  it("a read-only session cannot propose", async () => {
    const reader = await connect(alice, { scopes: ["read"] });
    expect((await reader.call("proposeAddExpense", expense("read-only"))).isError).toBe(true);
    expect(await recorded("read-only")).toHaveLength(0);
  });

  it("an expired proposal cannot be approved", async () => {
    const id = await aliceMcp.propose("proposeAddExpense", expense("expired"));
    await alice.web.serviceRoleSupabase.from("pending_confirmations").update({ expires_at: new Date(Date.now() - 1000).toISOString() }).eq("id", id);
    expect((await approveInWeb(alice, id)).ok).toBe(false);
    expect(await recorded("expired")).toHaveLength(0);
  });
});
