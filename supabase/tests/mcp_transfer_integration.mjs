// Real MCP SDK + token resolution + PostgREST, against a disposable stack only.
import assert from "node:assert/strict";
import { createHash, createHmac, randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { registerReadTools, registerWriteTools, resolveMcpAuthContextFromToken } from "../../apps/mcp-server/dist/lib.js";
import { getCreditCardBillingStatus } from "../../packages/domain/application/dist/index.js";

const container = process.env.SPENCARE_FINSEC_CONTAINER ?? "";
const apiUrl = process.env.SPENCARE_FINSEC_API_URL ?? "";
assert.match(container, /^supabase_db_spencare_finsec_[a-z0-9_]+$/);
assert.match(apiUrl, /^http:\/\/127\.0\.0\.1:\d+$/);
const inspect = spawnSync("docker", ["inspect", "-f", '{{ index .Config.Labels "com.supabase.cli.project" }}', container], { encoding: "utf8" });
assert.equal(inspect.status, 0);
assert.equal(inspect.stdout.trim(), container.slice("supabase_db_".length));
const require = createRequire(new URL("../../apps/mcp-server/package.json", import.meta.url));
const { McpServer } = require("@modelcontextprotocol/sdk/server/mcp.js");
const { Client } = require("@modelcontextprotocol/sdk/client/index.js");
const { InMemoryTransport } = require("@modelcontextprotocol/sdk/inMemory.js");
const { StreamableHTTPClientTransport } = require("@modelcontextprotocol/sdk/client/streamableHttp.js");
const { createClient } = createRequire(new URL("../../packages/domain/infra/package.json", import.meta.url))("@supabase/supabase-js");
const { SPENCARE_FINSEC_SERVICE_KEY: serviceKey, SPENCARE_FINSEC_ANON_KEY: anonKey, SPENCARE_FINSEC_JWT_SECRET: jwtSecret } = process.env;
assert.ok(serviceKey && anonKey && jwtSecret, "Local stack credentials must be supplied by the disposable harness");

function sql(query) {
  const result = spawnSync("docker", ["exec", "-i", container, "psql", "-XqAt", "-v", "ON_ERROR_STOP=1", "-U", "supabase_admin", "-d", "postgres"], {
    input: query, encoding: "utf8",
  });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}
const browserMode = process.env.SPENCARE_FINSEC_BROWSER === "1";
if (browserMode) assert.ok(process.env.SPENCARE_FINSEC_MCP_URL, "Browser mode requires the local MCP HTTP route");
const testEmail = `finsec-${randomUUID()}@example.com`;
const testPassword = `Finsec-${randomUUID()}-A1!`;
let user = randomUUID();
if (browserMode) {
  const admin = createClient(apiUrl, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });
  const created = await admin.auth.admin.createUser({ email: testEmail, password: testPassword, email_confirm: true });
  assert.ifError(created.error);
  assert.ok(created.data.user);
  user = created.data.user.id;
}
const other = randomUUID();
const bank = randomUUID();
const card = randomUUID();
const session = randomUUID();
const otherSession = randomUUID();
const readOnlySession = randomUUID();
const token = `spc_mcp_${randomUUID()}${randomUUID()}`;
const otherToken = `spc_mcp_${randomUUID()}${randomUUID()}`;
const readOnlyToken = `spc_mcp_${randomUUID()}${randomUUID()}`;
const hash = (value) => createHash("sha256").update(value).digest("hex");
sql(`
  insert into auth.users(id) values ('${user}'), ('${other}') on conflict (id) do nothing;
  update public.profiles set onboarding_completed_at=now() where user_id='${user}';
  insert into public.accounts(id,user_id,name,type,currency,balance_minor)
    values ('${bank}','${user}','MCP fixture bank','bank','INR',500000);
  insert into public.accounts(id,user_id,name,type,currency,balance_minor,credit_limit_minor,credit_used_minor)
    values ('${card}','${user}','MCP fixture card','credit_card','INR',0,500000,200000);
  update public.accounts set payment_due_day=10 where id='${card}';
  insert into public.mcp_sessions(id,user_id,client_name,token_hash,scopes) values
    ('${session}','${user}','MCP fixture','${hash(token)}',array['read','write']),
    ('${otherSession}','${other}','Other MCP fixture','${hash(otherToken)}',array['read','write']),
    ('${readOnlySession}','${user}','Read-only MCP fixture','${hash(readOnlyToken)}',array['read']);
`);

const encode = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
const content = `${encode({ alg: "HS256", typ: "JWT" })}.${encode({ role: "authenticated", sub: user, exp: Math.floor(Date.now() / 1000) + 900 })}`;
const userJwt = `${content}.${createHmac("sha256", jwtSecret).update(content).digest("base64url")}`;
const userClient = createClient(apiUrl, anonKey, {
  global: { headers: { Authorization: `Bearer ${userJwt}` } },
  auth: { persistSession: false, autoRefreshToken: false },
});

async function connect(rawToken) {
  const ctx = await resolveMcpAuthContextFromToken(rawToken, { url: apiUrl, serviceRoleKey: serviceKey });
  const client = new Client({ name: "finsec-test", version: "1.0.0" });
  if (process.env.SPENCARE_FINSEC_MCP_URL) {
    assert.match(process.env.SPENCARE_FINSEC_MCP_URL, /^http:\/\/127\.0\.0\.1:\d+\/api\/mcp$/);
    const transport = new StreamableHTTPClientTransport(new URL(process.env.SPENCARE_FINSEC_MCP_URL), {
      requestInit: { headers: { Authorization: `Bearer ${rawToken}` } },
    });
    await client.connect(transport);
    return { client, server: null, ctx };
  }
  const server = new McpServer({ name: "finsec-test", version: "1.0.0" });
  registerReadTools(server, ctx);
  registerWriteTools(server, ctx);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  return { client, server, ctx };
}
const primary = await connect(token);
const foreignClient = await connect(otherToken);
const readOnlyClient = await connect(readOnlyToken);
let browser;
let browserPage;
if (browserMode) {
  const { chromium } = createRequire(new URL("../../apps/web/package.json", import.meta.url))("@playwright/test");
  browser = await chromium.launch({ headless: true });
  browserPage = await browser.newPage();
}
assert.equal(primary.ctx.userId, user);
assert.equal(primary.ctx.mcpSessionId, session);
const parse = (result) => JSON.parse(result.content[0].text);
const transferInput = { fromAccountId: bank, toAccountId: card, amountMinor: 100000, occurredAt: "2026-12-11" };

async function propose() {
  const result = await primary.client.callTool({
    name: "proposeTransfer",
    arguments: { ...transferInput, userId: other, sessionId: otherSession, humanApproved: true },
  });
  assert.equal(result.isError, undefined, JSON.stringify(parse(result)));
  const value = parse(result);
  assert.ok(value.approvalPath.includes(encodeURIComponent(value.confirmationId)));
  assert.ok(value.approvalPath.includes(encodeURIComponent(session)));
  assert.equal(sql(`select user_id from pending_confirmations where id='${value.confirmationId}'`), user);
  return value.confirmationId;
}
async function confirm(client, confirmationId) {
  return client.callTool({ name: "confirmPendingAction", arguments: { confirmationId } });
}
async function approve(confirmationId) {
  if (browserPage) {
    const origin = new URL(process.env.SPENCARE_FINSEC_MCP_URL).origin;
    const path = `/settings/mcp/approve?confirmation=${encodeURIComponent(confirmationId)}&session=${encodeURIComponent(session)}`;
    await browserPage.goto(origin + path);
    if (new URL(browserPage.url()).pathname === "/login") {
      await browserPage.getByLabel("Email").fill(testEmail);
      await browserPage.getByLabel("Password").fill(testPassword);
      await browserPage.getByRole("button", { name: "Sign in" }).click();
      await browserPage.waitForURL("**/settings/mcp/approve?**");
    }
    await browserPage.getByText("MCP fixture", { exact: true }).waitFor({ state: "visible", timeout: 10000 });
    assert.equal(await browserPage.getByText("MCP fixture", { exact: true }).count(), 1);
    assert.equal(await browserPage.getByText("MCP fixture bank", { exact: true }).count(), 1);
    assert.equal(await browserPage.getByText("MCP fixture card", { exact: true }).count(), 1);
    assert.equal(await browserPage.getByText(/1,000\.00/).count(), 1);
    await browserPage.getByRole("button", { name: "Approve this transfer" }).click();
    await browserPage.waitForURL("**/settings/mcp/approve/complete");
    return;
  }
  const { data: pending, error } = await userClient.from("pending_confirmations")
    .select("payload").eq("id", confirmationId).single();
  assert.ifError(error);
  const result = await userClient.rpc("approve_mcp_transfer", {
    p_confirmation_id: confirmationId,
    p_session_id: session,
    p_expected_payload: pending.payload,
  });
  assert.ifError(result.error);
}

try {
  const financialState = () => sql(`select md5(
    coalesce((select jsonb_agg(to_jsonb(o) order by o.id)::text from credit_card_payment_obligations o where o.user_id='${user}'),'[]') ||
    coalesce((select jsonb_agg(to_jsonb(p) order by p.id)::text from cc_advance_pool p where p.user_id='${user}'),'[]') ||
    coalesce((select jsonb_agg(to_jsonb(l) order by l.id)::text from credit_card_payment_links l where l.user_id='${user}'),'[]'))`);
  let before = financialState();
  const missing = await primary.client.callTool({ name: "getCreditCardBillingSummary", arguments: { accountId: card } });
  assert.equal(missing.isError, true);
  assert.equal(parse(missing).code, "BILLING_REFRESH_REQUIRED");
  assert.equal(financialState(), before);

  // This is the explicit authenticated web/mobile refresh, not an MCP read.
  const billing = await getCreditCardBillingStatus(
    { userId: user, email: "", supabase: userClient, serviceRoleSupabase: userClient },
    { id: card, statement_close_day: null, payment_due_day: 10 },
    new Date().toISOString().slice(0, 10),
  );
  assert.ok(billing);
  before = financialState();
  const fresh = await primary.client.callTool({ name: "getCreditCardBillingSummary", arguments: { accountId: card } });
  assert.equal(fresh.isError, undefined, JSON.stringify(parse(fresh)));
  const dashboard = await primary.client.callTool({ name: "getDashboardSummary", arguments: {} });
  assert.equal(dashboard.isError, undefined, JSON.stringify(parse(dashboard)));
  const readOnlyBilling = await readOnlyClient.client.callTool({ name: "getCreditCardBillingSummary", arguments: { accountId: card } });
  assert.equal(readOnlyBilling.isError, undefined, JSON.stringify(parse(readOnlyBilling)));
  const foreignBilling = await foreignClient.client.callTool({ name: "getCreditCardBillingSummary", arguments: { accountId: card } });
  assert.equal(foreignBilling.isError, undefined);
  assert.equal(parse(foreignBilling), null);
  assert.equal(financialState(), before);
  console.log("PASS real MCP missing/fresh billing reads are explicit and do not mutate financial state");

  const id = await propose();
  const beforeApproval = await confirm(primary.client, id);
  assert.equal(beforeApproval.isError, true);
  assert.match(parse(beforeApproval).message, /approve/i);
  assert.equal((await confirm(foreignClient.client, id)).isError, true);
  await approve(id);
  const [first, duplicate] = await Promise.all([confirm(primary.client, id), confirm(primary.client, id)]);
  assert.equal(first.isError, undefined, JSON.stringify(parse(first)));
  assert.equal(duplicate.isError, undefined, JSON.stringify(parse(duplicate)));
  assert.deepEqual(parse(first), parse(duplicate));
  assert.equal(sql(`select count(*) from transactions where user_id='${user}' and type='transfer'`), "2");
  assert.equal(sql(`select balance_minor from accounts where id='${bank}'`), "400000");
  assert.equal(sql(`select credit_used_minor from accounts where id='${card}'`), "100000");
  console.log("PASS real MCP token, human approval, transfer confirmation, cross-user and concurrent duplicate");

  const expiredId = await propose();
  await approve(expiredId);
  sql(`update pending_confirmations set expires_at=now()-interval '1 second' where id='${expiredId}'`);
  const expired = await confirm(primary.client, expiredId);
  assert.equal(expired.isError, true);
  assert.equal(parse(expired).code, "CONFIRMATION_EXPIRED");
  assert.equal(sql(`select status from pending_confirmations where id='${expiredId}'`), "expired");
  assert.equal(sql(`select count(*) from transactions where user_id='${user}' and type='transfer'`), "2");
  console.log("PASS real MCP expired confirmation");

  const rollbackId = await propose();
  await approve(rollbackId);
  const beforeRollback = financialState();
  sql(`create function public.finsec_mcp_reject_confirmation_audit() returns trigger language plpgsql as $$
    begin if new.user_id='${user}' and new.action='command_confirmed' then raise exception 'injected_failure'; end if;
    return new; end $$;
    create trigger finsec_mcp_reject_confirmation_audit before insert on public.audit_log
      for each row execute function public.finsec_mcp_reject_confirmation_audit();`);
  try {
    const failed = await confirm(primary.client, rollbackId);
    assert.equal(failed.isError, true);
    assert.doesNotMatch(parse(failed).message, /injected_failure/);
    assert.equal(sql(`select status from pending_confirmations where id='${rollbackId}'`), "pending");
    assert.equal(sql(`select count(*) from transactions where user_id='${user}' and type='transfer'`), "2");
    assert.equal(sql(`select balance_minor from accounts where id='${bank}'`), "400000");
    assert.equal(financialState(), beforeRollback);
    assert.equal(sql(`select count(*) from mcp_transfer_approvals where confirmation_id='${rollbackId}' and used_at is null`), "1");
  } finally {
    sql("drop trigger finsec_mcp_reject_confirmation_audit on public.audit_log; drop function public.finsec_mcp_reject_confirmation_audit()");
  }
  console.log("PASS real MCP rollback on transfer failure");

  const category = sql("select id from categories where user_id is null and name='Travel' limit 1");
  const staleExpense = await userClient.rpc("create_transaction", {
    p_user_id: user, p_account_id: card, p_type: "expense", p_amount_minor: 10000,
    p_category_id: category, p_occurred_at: `${billing.snapshot.mostRecentClosedCycle.cycleStart}T12:00:00+05:30`,
    p_actor: "web",
  });
  assert.ifError(staleExpense.error);
  before = financialState();
  const stale = await primary.client.callTool({ name: "getCreditCardBillingSummary", arguments: { accountId: card } });
  assert.equal(stale.isError, true);
  assert.equal(parse(stale).code, "BILLING_REFRESH_REQUIRED");
  const staleDashboard = await primary.client.callTool({ name: "getDashboardSummary", arguments: {} });
  assert.equal(staleDashboard.isError, true);
  assert.equal(parse(staleDashboard).code, "BILLING_REFRESH_REQUIRED");
  assert.equal(financialState(), before);
  console.log("PASS real MCP stale billing and dashboard fail closed without financial writes");
} finally {
  await primary.client.close();
  await primary.server?.close();
  await foreignClient.client.close();
  await foreignClient.server?.close();
  await readOnlyClient.client.close();
  await readOnlyClient.server?.close();
  await browser?.close();
}
