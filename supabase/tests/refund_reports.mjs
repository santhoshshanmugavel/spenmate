// Exercise real package entry points against a loopback PostgREST connected
// exclusively to the disposable fixture database. Never needs a service key.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { createHmac } from "node:crypto";
import { READ_TOOLS } from "../../packages/ai/dist/tools/readTools.js";
import { registerReadTools } from "../../apps/mcp-server/dist/tools/readTools.js";
import {
  getDashboardSummary, getCashFlowOverview, getCashFlowByCategory, getCashFlowTrend,
  listBudgetsWithUsage, searchTransactions, recordRefund, transitionRefund, reverseRefund,
} from "../../packages/domain/application/dist/index.js";

const require = createRequire(new URL("../../packages/domain/infra/package.json", import.meta.url));
const { createClient } = require("@supabase/supabase-js");
const [userId, accountId, transactionId, day] = process.argv.slice(2);
const month = day.slice(0, 7);
const encode = value => Buffer.from(JSON.stringify(value)).toString("base64url");
const body = `${encode({ alg: "HS256", typ: "JWT" })}.${encode({ role: "authenticated", sub: userId, exp: Math.floor(Date.now()/1000)+600 })}`;
const token = `${body}.${createHmac("sha256", process.env.REFUND_TEST_SIGNING_KEY).update(body).digest("base64url")}`;
const supabase = createClient("http://127.0.0.1:54361", "fixture", {
  global: { headers: { Authorization: `Bearer ${token}` },
    fetch: (url, options) => fetch(String(url).replace("/rest/v1/", "/"), options) },
  auth: { persistSession: false, autoRefreshToken: false },
});
const ctx = { userId, supabase, mcpScopes: ["read"] };
const handlers = {};
registerReadTools({ registerTool(name, _, fn) { handlers[name] = fn; } }, ctx);
const aiSummary = READ_TOOLS.find(t => t.definition.name === "getDashboardSummary");
async function verify(expense, owned, receiptCount) {
  const period = { periodStart: `${month}-01`, periodEnd: day };
  const overview = await getCashFlowOverview(ctx, period);
  assert.equal(overview.expenseMinor, expense);
  assert.equal(overview.incomeMinor, 0);
  const slices = await getCashFlowByCategory(ctx, period, "expense");
  assert.equal(slices[0]?.amountMinor, expense);
  const trend = await getCashFlowTrend(ctx, 1, period.periodStart);
  assert.equal(trend[0].totals.expenseMinor, expense);
  const [budget] = await listBudgetsWithUsage(ctx, period.periodStart);
  assert.equal(budget.spentMinor, expense);
  const dashboard = await getDashboardSummary(ctx);
  assert.equal(dashboard.cashFlow.expenseMinor, expense);
  assert.equal(Number(dashboard.safeToSpend.ownedSpendableTotal.amountMinorUnits), owned);
  assert.equal((await searchTransactions(ctx, { type: "income" })).transactions.length, 0);
  assert.equal((await searchTransactions(ctx, { type: "refund" })).transactions.length, receiptCount);
  const ai = await aiSummary.execute({ ctx, privacyModeEnabled: false }, {});
  const result = await handlers.getDashboardSummary({});
  assert.ok(!result.isError, result.content[0].text);
  const mcp = JSON.parse(result.content[0].text);
  for (const summary of [ai, mcp]) {
    assert.equal(summary.cashFlow.expense.amountMinor, expense);
    assert.equal(summary.cashFlow.income.amountMinor, 0);
  }
  console.log(`PASS reports: expense=${expense}, earned=0, owned=${owned}, linked rows=${receiptCount}`);
}
await verify(150000, 3850000, 0);
const created = await recordRefund.execute(ctx, { originalTransactionId: transactionId, accountId,
  eventType: "partial_refund", amountMinor: 80000, destinationType: "same_account", occurredAt: day, status: "pending" });
assert.ok(created.ok, JSON.stringify(created));
await verify(150000, 3850000, 0);
const refundId = created.value.refund.id;
const completed = await transitionRefund.execute(ctx, { refundId, newStatus: "completed" });
assert.ok(completed.ok, JSON.stringify(completed));
await verify(70000, 3930000, 1);
const reversed = await reverseRefund.execute(ctx, { refundId });
assert.ok(reversed.ok, JSON.stringify(reversed));
// The compensation is an expense row; the refund filter remains the original
// income-side receipt, as documented by transactionsRepo's type classification.
await verify(150000, 3850000, 1);
