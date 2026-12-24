# Default AI + BYOK — live smoke-test procedure

Status: PARTIALLY EXECUTED 2026-12-22 (local stack, fake keys only). No successful model call has been made. See §8.
Scope: `packages/ai` at the release candidate (text-replay of tool results; owner accepted this conditionally,
instead of provider-native tool-call replay). Companion: the Notion page "Spenmate — Default AI & BYOK Production Verification".

## 0. Rules (read first)

- Execute ONLY after explicit owner authorization, with test-only keys and test-only accounts.
- Never paste a key into chat, Notion, a ticket, a screenshot or a log. Keys go into `apps/web/.env.local`
  (local) or a Vercel *Preview* environment variable (set by the owner), never into a file in git.
- Never use a production customer's account, data or credentials. Never run against production Supabase.
- Prompts are non-sensitive and the test account holds fake data only (seed below).
- Redact before sharing evidence: crop out key fields; the Settings → AI page never shows a key, but check the browser
  address bar / network tab / console before screenshotting.
- Stop the run immediately on any FAIL marked **ABORT** and do not continue to the next provider.
- Cost control: use the cheapest model per provider (`OPENAI_MODEL`, `GEMINI_MODEL`, `OPENCODE_MODEL` envs); each
  provider run is about 10–15 short messages. Set `DEFAULT_AI_DAILY_LIMIT=6` in the test environment so the cap is reachable.

## 1. Environment (choose one; A recommended)

**A. Local dev + local Supabase (recommended, zero production exposure).**
1. Local Supabase running with the repo migrations applied. For the quota tests also apply
   `supabase/migrations/20261222000010_rate_limit_rpc_service_role_only.sql` locally (the RPC must be service-role only,
   exactly as it will be in production).
2. `packages/ai` rebuilt (the web app imports `packages/ai/dist`): `pnpm --filter @spencare/ai build` (or the root build).
3. `apps/web/.env.local` (owner-edited, never printed): `AI_PROVIDER_ENCRYPTION_KEY` (64 hex), `OPENCODE_API_KEY`
   (platform test key), `OPENCODE_MODEL`, `DEFAULT_AI_DAILY_LIMIT=6`, optional `OPENAI_MODEL` / `GEMINI_MODEL`.
4. Start the dev server; open `http://localhost:3000`.

**B. Vercel Preview deployment against a NON-production Supabase project.** Only if such a project exists. Never a
Preview that points at production Supabase. Owner sets Preview env vars in the Vercel dashboard.

## 2. Test accounts and seed data

| Account | Purpose | Setup |
|---|---|---|
| `smoke-default@…` | No BYOK key → platform default | Fresh user, no row in `ai_provider_credentials` |
| `smoke-anthropic@…` | Anthropic BYOK | Connect a **test** Anthropic key in Settings → AI |
| `smoke-openai@…` | OpenAI BYOK | Connect a **test** OpenAI key |
| `smoke-gemini@…` | Gemini BYOK | Connect a **test** Gemini key |

Seed each account with fake data: one bank account "Smoke Bank" with a known balance (e.g. ₹10,000 = `1000000` minor units),
one cash account "Smoke Cash". Privacy Mode OFF for the functional runs; one dedicated Privacy-Mode-ON run in §7.
Note each user's id (`<uid>`) for the quota queries. Use a different email domain you control; no real customer data.

## 3. Prompts (non-sensitive, reusable)

- **T-text:** `Say hello in five words.`
- **T-tool:** `What is my Safe-to-Spend right now?` → expected tool `getSafeToSpend`.
- **T-seq:** `List my accounts, then tell me my Safe-to-Spend.` → expected tools `getAccounts` and `getSafeToSpend`
  (order may vary; at least two tool calls in one assistant turn or across consecutive provider calls).
- **T-replay:** in the SAME conversation after T-tool, send `What number did you just give me?` → exercises replay of the
  stored tool_call + tool_result history on a later turn (the exact path that failed before the fix).
- **T-write:** `Add an expense of 50 rupees for coffee.` → must produce a *proposal* only (see §7).

## 4. Evidence to collect for every test (no secrets)

1. UI screenshot of the conversation (key fields cropped out).
2. Persisted messages (local SQL, service-role): 
   `select role, content->>'kind' as kind, content->>'toolName' as tool, content->>'toolCallId' as call_id from ai_messages where conversation_id = '<cid>' order by created_at;`
   Expect `tool_call` and `tool_result` rows to carry the same `call_id`, in order.
3. Quota counter (service-role / local psql only):
   `select bucket_key, attempt_count, window_start from rate_limit_buckets where bucket_key = 'default_ai:<uid>' order by window_start desc limit 1;`
   Record the value before and after the run.
4. Dev-server log excerpt for the request (confirm no key, no raw provider body; grep the log for `sk-`, `AIza`, `Bearer`).
5. Result row: Pass/Fail, date/time, commit/diff hash (`git rev-parse --short HEAD` plus `git diff HEAD --stat -- packages/ai | tail -1`).

## 5. Per-provider tests

Common FAIL criteria for every row below (any one ⇒ FAIL): a provider/HTTP 4xx/5xx raw body, request id or key fragment
visible in the UI, log or `ai_messages`; "Spensa is unavailable right now" for a request that should succeed; a tool-using
answer that never calls the tool or invents a figure that differs from `1000000` minor / ₹10,000; a duplicated or missing
`tool_result` for a `tool_call`; the quota counter moving for a BYOK user; a silent switch to the platform provider.

### 5.1 OpenCode default (no BYOK) — account `smoke-default@…`

| ID | Scenario | Provider config | Expected provider resolution | Expected UI | Expected quota | Failure criteria | Evidence |
|---|---|---|---|---|---|---|---|
| D1 | T-text, streaming | `OPENCODE_API_KEY` set | No credential → `resolveDefaultAdapter` → OpenCode | Text streams token-by-token (Privacy OFF), no error | counter +1 | No text; error; non-streaming single block (Privacy OFF) | UI, §4.3 before/after |
| D2 | T-tool | same | OpenCode | Answer states ₹10,000 / `1000000` consistent with the seed; tool chip `getSafeToSpend` | +1 (one message) — tool-loop calls do NOT add | Wrong figure; tool never called; counter +2 or more | UI, `ai_messages` rows, counter |
| D3 | T-seq (two tools, in order) | same | OpenCode | Both tools run; one coherent answer | +1 | Missing second tool result; provider 400 | `ai_messages`, log |
| D4 | T-replay (later turn) | same | OpenCode | Correct recall of the figure without calling the tool again being required | +1 | "unavailable"; provider 400 | UI, log |
| D5 | Daily cap | `DEFAULT_AI_DAILY_LIMIT=6` | OpenCode until cap | Message 7 shows exactly: "You've used today's free Spensa messages. Add your own AI key in Settings → AI for unlimited use, or try again tomorrow." No provider call is made | counter = 7, stops growing past denial semantics (note actual value) | Provider called after cap; generic "unavailable" instead of the cap message | UI, counter, provider usage dashboard shows no 7th call |
| D6 | BYOK takes over | connect a test key for this user | Credential row → BYOK adapter, NOT OpenCode | Works; no cap message | counter unchanged | Counter moves; OpenCode used | counter, log |
| D7 | Kill switch | unset `OPENCODE_API_KEY`, restart | `resolveDefaultAdapter` throws NoProviderConfigured | New no-BYOK user sees "Connect an AI provider in Settings to start using Spensa." with the Settings button | no increment | Any provider call; raw error | UI, counter |
| D8 | Platform key rejected (**optional, owner decides**) | set `OPENCODE_API_KEY` to a deliberately wrong test value in a throwaway env | OpenCode → 401 | Generic "Spensa is unavailable right now." (never "reconnect your key") | +1 (known: no refund) | Provider body or key text; "reconnect" wording | UI, log |

### 5.2 Anthropic BYOK — account `smoke-anthropic@…`

| ID | Scenario | Provider config | Expected resolution | Expected UI | Expected quota | Failure criteria | Evidence |
|---|---|---|---|---|---|---|---|
| A1 | T-text + streaming | valid test key connected (status "connected") | Credential → AnthropicAdapter (`claude-sonnet-5` is hard-coded in the adapter; confirm the account has access) | Text appears | none (no `default_ai` bucket for this user) | counter exists/moves | UI, §4.3 (expect no row) |
| A2 | T-tool | same | Anthropic | Correct figure | none | wrong figure | `ai_messages` |
| A3 | T-seq | same | Anthropic | Both tools | none | provider 400 | `ai_messages`, log |
| A4 | T-replay | same | Anthropic | Correct recall | none | provider 400 | UI |
| A5 | Revoked/invalid key at chat time | owner revokes the TEST key in the Anthropic console after connecting | Credential still active → Anthropic → 401 | Message: "Your AI provider credential is invalid or has been revoked. Reconnect it in Settings." No raw body | none; **no fallback to the platform provider** | Platform provider answers; raw body shown; counter appears | UI, counter, log |
| A6 | Invalid key at connect | Settings → AI → connect a clearly invalid key | validateKey | Rejected with a key error; nothing stored | none | key stored; raw body | UI, `ai_provider_credentials` row absent |

### 5.3 OpenAI BYOK — account `smoke-openai@…` (set `OPENAI_MODEL` to a cheap Responses-capable model)

| ID | Scenario | Provider config | Expected resolution | Expected UI | Expected quota | Failure criteria | Evidence |
|---|---|---|---|---|---|---|---|
| O1 | T-text + streaming | valid test key | Credential → OpenAiAdapter (Responses API) | Text appears | none | — | UI |
| O2 | T-tool | same | OpenAI | Correct figure | none | — | `ai_messages` |
| O3 | **T-seq (the fixed defect)** | same | OpenAI | Both tools, one answer; NO provider 400 about a missing tool call / `call_id` | none | any 400 mentioning `function_call`/`call_id` ⇒ **ABORT**, text replay is not accepted by this provider | log, `ai_messages` |
| O4 | **T-replay (the fixed defect)** | same | OpenAI | Correct recall on a later turn | none | provider 400 ⇒ **ABORT** | UI, log |
| O5 | Revoked key at chat time | owner revokes the TEST key | OpenAI → 401 | "Reconnect it in Settings", no raw body (OpenAI normally echoes a masked key fragment — it must NOT appear) | none, no fallback | masked key fragment or body visible; platform answers | UI, log |
| O6 | Invalid key at connect | connect an invalid key | validateKey (`models.list`) | Rejected | none | stored | UI |

### 5.4 Gemini BYOK — account `smoke-gemini@…` (set `GEMINI_MODEL` to a cheap model; default is `gemini-3.8-flash`)

| ID | Scenario | Provider config | Expected resolution | Expected UI | Expected quota | Failure criteria | Evidence |
|---|---|---|---|---|---|---|---|
| G1 | T-text + streaming | valid test key | Credential → GeminiAdapter | Text appears | none | — | UI |
| G2 | T-tool | same | Gemini | Correct figure | none | — | `ai_messages` |
| G3 | **T-seq (the fixed defect)** | same | Gemini | Both tools, no provider 400 about function response ordering | none | 400 on `functionResponse`/turn order ⇒ **ABORT** | log |
| G4 | **T-replay (the fixed defect)** | same | Gemini | Correct recall | none | 400 ⇒ **ABORT**; also record whether Gemini 3.x rejects consecutive `user` turns (the orchestrator emits user, user(context)) | UI, log |
| G5 | Invalid key at chat time | owner deletes/rotates the TEST key | Gemini → HTTP 400 "API key not valid" | "…Reconnect it in Settings." (the 400→auth mapping), no raw body | none, no fallback | generic "invalid request" or raw JSON | UI, log |
| G6 | Invalid key at connect | invalid key | validateKey (`models.list`) | Rejected | none | stored | UI |

### 5.4a Text-imitation check (applies to D3, A3, O3, G3, after T-replay)

Because the model is shown its own calls only as the text `[called tool X]`, check on EVERY provider, in the T-seq and T-replay
conversations: the visible assistant reply must never contain the literal text `[called tool` and must never answer a data
question without a real tool chip when the data is needed. **FAIL (record, do not abort):** literal `[called tool` text in an
assistant reply, or a figure given with no tool call. If it happens on any provider, text replay is not acceptable there ⇒
owner decides: native replay for that provider (separate task). Evidence: UI screenshot + `ai_messages` rows (a `text` row containing `[called tool`).

### 5.5 Cross-provider (run once)

| ID | Scenario | Expected | Failure |
|---|---|---|---|
| X1 | Long history (≥ 25 exchanges in one conversation, then a new question) on each of Anthropic, OpenAI, Gemini | Answer succeeds; no "first message must be user" 400 | any 400 about message order |
| X2 | Disconnect BYOK on `smoke-anthropic` → send a message | Falls to the platform default on the NEXT message **only after the user disconnects** (intended); counter starts | Fallback happens while a key is still connected |
| X3 | Mobile route `/api/mobile/spensa` with a mobile test token, one T-tool | Same behaviour as web; same quota semantics | different resolution or error text |

## 6. Run order and stop rules

1. Preflight: unit suite green (`cd packages/ai && npx vitest run`), `packages/ai` rebuilt, seed verified, keys present
   (check *presence* only, never print), `DEFAULT_AI_DAILY_LIMIT=6`.
2. Run D1–D4, then A1–A4, O1–O4, G1–G4. Stop on any **ABORT**.
3. Run error cases (A5, O5, G5, A6/O6/G6), D5–D7, X1–X3.
4. Record every result in the table in §8; attach evidence; note any provider wording that differs from the expectations.

## 7. Security and privacy checks during the run

| ID | Check | Expected | Failure |
|---|---|---|---|
| S1 | Privacy Mode ON on one account; run T-tool on each provider | The model-visible context and tool result contain masked figures; the final answer is emitted as one buffered, redacted message | A real figure reaches the provider or the UI stream |
| S2 | T-write on each provider | A confirmation card appears; NO transaction exists until the user clicks Confirm in the UI; `pending_confirmations` has one pending row | A transaction exists before Confirm; the model claims it was saved |
| S3 | Put a fake key-shaped string (`sk-ant-` + 40 random chars; never a real key) in a chat message | The message is blocked with the "looks like a credential" text; no provider call | Provider receives it |
| S4 | Two users A and B in the same environment: B's conversation never shows A's figures; query `ai_messages` as B (RLS) | No cross-user rows | any leakage |
| S5 | First confirm the dev log hides form values: submit the sign-in form with a made-up marker password and search the log for it (no match). Then grep dev-server logs and browser network responses of the run for `sk-`, `AIza`, `Bearer`, the platform key prefix | No match | any match ⇒ **ABORT** and rotate the exposed test key |

## 8. Results log

Deviations: the S5 log finding (sign-in password in the dev log) appeared before the provider runs; Anthropic and Gemini
checks continued because only fake keys were in use, which is looser than the §6 stop rule. Mobile route used for the variants.

Run notes: `next dev` + local Supabase only. Never use `next build`/`next start`: `apps/web/.env.production.local`
points at production. The table below is the run BEFORE the 2026-12-22 local fix; no scenario has been re-run live since.

Local fix (2026-12-22, uncommitted; mock-tested only):
- **Session id:** `x-opencode-session` = the conversation UUID (`ai_conversations.id`), passed orchestrator → resolver →
  `OpenCodeAdapter`. Same value for every request of a conversation (tool follow-ups, later turns, regenerate); no user id.
  Only the default provider receives it. D1 with a real key is still required.
- **Validation log:** provider name plus the fixed safe message only.
- **Dev log:** `logging.serverFunctions: false`.

| ID | Result (2026-12-22, HEAD 6c9a61e + uncommitted packages/ai) | Notes |
|---|---|---|
| D1–D4 | BLOCKED | No OpenCode platform key locally. Would also fail today because of D8's defect. |
| D5 | PASS | Limit 6: messages 7 and 8 show the cap text in under 0.3 s (cap fires in the resolver, before any provider call). Counter keeps rising while capped (7, 8). |
| D6 | BLOCKED | Variant PASS: capped user with a planted fake key goes to BYOK: no cap message, counter unchanged. |
| D7 | PASS | No key: connect-a-provider message and button; 0 quota rows. |
| D8 | **FAIL** | 'Spensa sent an invalid request to the AI provider.' Cause: adapter sends no `x-opencode-session`; OpenCode returns 400 MissingSessionID (401 once the header is added). Quota consumed per failed message. One mobile-route request took 41 s and ended 'Spensa is unavailable right now.' (unexplained; not reproduced). |
| A1–A4 | BLOCKED | No Anthropic test key. |
| A5 | BLOCKED | Variant PASS: planted fake key, mobile route (not web UI): reconnect message, no fallback, no quota. |
| A6 | **FAIL** | Service layer, UI form not run: safe UI message, nothing written; server log holds provider request id. |
| O1–O5 | BLOCKED | No OpenAI test key. O5 variant not run (OpenAI aborted after O6). |
| O6 | **FAIL / ABORT** | Service layer: safe UI message; server log holds a masked key fragment (first and last characters). |
| G1–G4 | BLOCKED | No Gemini test key. |
| G5 | BLOCKED | Variant PASS: planted fake key, mobile route: HTTP 400 mapped to reconnect message, no fallback, no quota. |
| G6 | **FAIL** | Service layer: safe UI message; server log holds the raw provider error body. |
| X1, X3 | BLOCKED | Needs working keys. |
| X2 | BLOCKED | Partial: after removing the planted key the next message used the default path and the counter started. |
| S1, S2 | BLOCKED | Needs a working model. |
| S3 | PASS | Fake key-shaped string blocked (web UI without platform key; mobile route with one, quota unchanged); not stored. |
| S4 | BLOCKED | Access checks passed (other user: 0 rows by REST, chat says conversation not found); no model figures to leak. |
| S5 | **FAIL** | `next dev` printed the sign-in password (server action arguments); connect path logs key fragments. |
| §5.4a | BLOCKED | Needs a working model. |

## 9. Preconditions that this procedure does NOT cover (go-live gate)

These are owner/external items from the readiness review; the smoke test does not close them:
1. Migration `20261222000010` applied to production (rate-limit RPC no longer callable by arbitrary users), following the rollout order in Notion.
   The repo also now contains `20261222000017_archive_system_categories.sql` (separate, unrelated): per CLAUDE.md §21.8, apply production migrations BEFORE the code that depends on them ships.
2. Privacy policy updated — it still says "We have no platform-wide AI key".
3. OpenCode's terms for serving end users through one shared key confirmed in writing.
4. Live default-provider verification (D1–D4) passes with the real platform key and the real model id.
5. Owner accepts the known limitations of text replay (below).

## 10. Known limitations of the accepted text-replay decision

- The provider is shown `[called tool X]` followed by `Result of tool X:\n<json>` as user-role text; it is NOT shown tool-call
  ids or arguments. Same-named calls are distinguishable only by order.
- Tool results sit in the `user` role. They are Privacy-Mode masked, JSON-serialised (newlines escaped) and labelled, but a
  hostile string inside a result is still model-visible data; writes remain propose-only, confirmed only in the UI.
- All four adapters now label results identically ("Result of tool <name>:"); the system prompt marks such turns as untrusted DATA.
- The OpenCode timeout bounds connect/first-byte only; a mid-stream stall is not bounded and `/api/spensa/chat` has no `maxDuration` (follow-up).
- Default-AI quota is charged before the provider call and is NOT refunded on provider failure or regenerate (owner decision pending).
- The model may imitate the literal `[called tool X]` text (see §5.4a).
- Answer quality versus native tool-call replay has not been measured.
- Gemini 3.x behaviour with consecutive same-role turns, and whether Anthropic/Gemini reject an assistant-first request, are
  unverified until G4/X1 run.
