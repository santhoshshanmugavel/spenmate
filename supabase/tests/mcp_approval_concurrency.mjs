// A2b1 concurrency test: two concurrent execute_mcp_approval sessions must
// execute exactly once. Disposable local stack only.
//
//   node supabase/tests/mcp_approval_concurrency.mjs
//
// Uses the local Supabase Postgres container (override with SPENCARE_DB_CONTAINER).
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";

const container = process.env.SPENCARE_DB_CONTAINER ?? "supabase_db_spencare";
const USER = "33333333-3333-3333-3333-333333333333";
const SESSION = "a0000000-0000-0000-0000-000000000010";
const ACCOUNT = "b0000000-0000-0000-0000-000000000010";
const CATEGORY = "c0000000-0000-0000-0000-000000000010";
const PROPOSAL = "d0000000-0000-0000-0000-000000000030";
const PAYLOAD = JSON.stringify({
  accountId: ACCOUNT,
  type: "expense",
  amountMinor: 777,
  categoryId: CATEGORY,
  occurredAt: "2026-12-17T10:00:00+05:30",
  merchant: "QA concurrency",
  description: "QA concurrency",
});

function psql(query, { async = false } = {}) {
  const args = ["exec", "-i", container, "psql", "-XqAt", "-v", "ON_ERROR_STOP=1", "-U", "postgres", "-d", "postgres", "-c", query];
  if (!async) {
    const result = spawnSync("docker", args, { encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  }
  const child = spawn("docker", args, { stdio: ["ignore", "pipe", "pipe"] });
  const done = new Promise((resolve, reject) => {
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.on("close", (code) => code === 0 ? resolve(stdout.trim()) : reject(new Error(stderr)));
  });
  return done;
}

const cleanup = () => {
  try {
    psql(`
      delete from public.audit_log where user_id = '${USER}';
      delete from public.mcp_approvals where user_id = '${USER}';
      delete from public.pending_confirmations where user_id = '${USER}';
      delete from public.transactions where user_id = '${USER}';
      delete from public.mcp_sessions where user_id = '${USER}';
      delete from public.accounts where user_id = '${USER}';
      delete from public.categories where user_id = '${USER}';
      delete from public.profiles where user_id = '${USER}';
      delete from auth.users where id = '${USER}';
    `);
  } catch {
    // best effort on a disposable database
  }
};

cleanup();
try {
  psql(`
    insert into auth.users (id) values ('${USER}');
    insert into public.mcp_sessions (id, user_id, client_name, token_hash, scopes)
      values ('${SESSION}', '${USER}', 'QA concurrency', 'qa-conc-hash', array['read','write']);
    insert into public.accounts (id, user_id, type, name, currency, balance_minor)
      values ('${ACCOUNT}', '${USER}', 'bank', 'QA concurrency bank', 'INR', 100000);
    insert into public.categories (id, user_id, name, is_system)
      values ('${CATEGORY}', '${USER}', 'QA concurrency category', false);
    insert into public.pending_confirmations
      (id, user_id, source, command_type, payload, preview, status, expires_at, session_id)
      values ('${PROPOSAL}', '${USER}', 'mcp', 'createTransaction', '${PAYLOAD}', '{}', 'pending',
              now() + interval '1 hour', '${SESSION}');
    insert into public.mcp_approvals
      (confirmation_id, user_id, session_id, approved_payload, command_type, expires_at)
      values ('${PROPOSAL}', '${USER}', '${SESSION}', '${PAYLOAD}', 'createTransaction',
              now() + interval '5 minutes');
  `);

  // Session A holds the row locks for ~2s; session B starts while A is in
  // flight and must wait, then return A's stored result instead of executing.
  const call = `set local role service_role; select public.execute_mcp_approval('${PROPOSAL}');`;
  const first = psql(`${call} select pg_sleep(2);`, { async: true });
  await new Promise((resolve) => setTimeout(resolve, 400));
  const second = psql(call, { async: true });
  const [firstOut, secondOut] = await Promise.all([first, second]);
  const parse = (out) => JSON.parse(out.split("\n").filter(Boolean)[0]);
  const firstResult = parse(firstOut);
  const secondResult = parse(secondOut);
  assert.deepEqual(secondResult, firstResult);

  const txnCount = psql(`select count(*) from public.transactions
    where user_id = '${USER}' and description = 'QA concurrency' and deleted_at is null`);
  assert.equal(txnCount, "1");
  const used = psql(`select count(*) from public.mcp_approvals
    where confirmation_id = '${PROPOSAL}' and used_at is not null and result is not null`);
  assert.equal(used, "1");
  console.log("PASS two concurrent execute_mcp_approval sessions execute exactly once");
} finally {
  cleanup();
}
