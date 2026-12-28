# Gmail Parsing ReDoS Remediation

**Scope:** `packages/domain/core/src/gmailEmail/parse.ts`, `packages/domain/core/src/gmailEmail/amount.ts`,
`packages/domain/core/src/merchantNormalizer.ts`, `packages/domain/infra/src/gmailApiClient.ts`,
`packages/domain/application/src/commands/gmailSync.ts`

**Status:** The regex bounding, the HTML-to-text rewrite, the per-message quarantine mechanism (including
its independent rate-limit-abort cap and its mid-run `GmailAuthError` handling — see §6), the
truncation-signal fix, and the raised body-size cap (§4) are implemented and covered by passing tests
(see §8). The new quarantine-ledger migration has **not** been applied to any database. Gmail sync remains
disabled and unwired into any route or cron regardless of this hardening work — see §7.

This doc is a durable technical record for anyone who next touches Gmail email parsing or Gmail sync. It
is not an audit log; it does not restate every benchmark from the investigation.

---

## 1. Vulnerability class

Several hand-written extraction regexes combined an **unbounded quantifier** (`*`, `+`, or an unbounded
`{n,}`) with a **required literal that the input is free to never contain** (an `@`, a `.`, a trailing
currency token, a closing mask character, a closing `>`). When that literal is absent, the regex engine
doesn't fail fast: at every position inside a long matching run it backtracks across the unbounded
portion before giving up, producing roughly O(n²) total work for a single `.match()`/`.exec()`/`.test()`
call. A single attacker-controlled Gmail subject or body containing a long run of one character class,
with the terminating literal withheld, could block the Node.js event loop for tens of seconds to minutes
on otherwise-ordinary-looking input (exact measured timings are cited per fix in §2–§3, drawn from this
engagement's own regression tests, not restated here in full).

This is the standard "catastrophic backtracking" pattern. No lookahead or capture-group trickery was
required to trigger it — plain unbounded character classes were sufficient.

## 2. Fix pattern: bound every vulnerable quantifier to a domain-realistic maximum

| Location | Vulnerable construct | Bound applied | Standard/rationale (as stated in the code) |
|---|---|---|---|
| `parse.ts` `extractRail` — `vpaShaped` | unbounded `[a-z0-9._-]*` before a possibly-absent `@`/domain | local-part `[a-z0-9._-]{0,63}` (64 chars incl. the required first char); domain `[a-z0-9.-]{0,252}` (253 chars incl. the required first char) | RFC 5321 64-octet local-part limit; RFC 1035 253-char max domain-name length |
| `parse.ts` `extractRail` — `amountLike` | unbounded `[\d,]*` before a possibly-absent currency marker | `\d[\d,]{0,17}` — 18 characters total | "No real transaction amount needs more than 18 digits (including comma separators)" |
| `parse.ts` `extractInstrument` — `MASK_PREFIX` | unbounded `[x*•]{2,}` / `\.{2,}` / `…{1,}` mask run | capped to `{2,12}` / `{2,12}` / `{1,12}` | Real masked instrument numbers in alert emails are short; no legitimate mask run approaches 12 characters |
| `amount.ts` `findAmounts` — suffix-form regex | unbounded `[\d,]*` before a possibly-absent trailing currency token | `\d[\d,]{0,17}` — 18 characters total | Same 18-digit cap, same rationale as above |
| `merchantNormalizer.ts` `extractDomainHint` | unbounded `[a-z0-9-]+` before a possibly-absent `.` | `[a-z0-9-]{1,63}` | RFC 1035 DNS label length limit (63 chars) |

Each bound is documented inline, at its definition, with the same citation shown above — read the literal
regex in the file for the exact character class before changing it.

`extractDomainHint` is defense-in-depth: every current caller already passes length-capped text
(`merchantSchema` caps raw names at 120 chars), so this specific bound is not closing a live production
exploit today, but it keeps a future caller (e.g. a currently-dead-code `rawDescription` path) from
silently reintroducing the same class of bug.

## 3. gmailApiClient.ts: a separate, two-part bug, fixed without regex

Independently of the regex bounds above, `getGmailMessageText` had two pre-existing bugs that this
engagement also fixed:

1. **HTML was never actually stripped** before being handed to the extraction engine.
2. **`multipart/alternative` concatenated both the `text/plain` and `text/html` children** instead of
   preferring `text/plain` and only falling back to `text/html` when no `text/plain` sibling exists.

Fixing bug 1 the obvious way — a regex tag-stripper like `/<[^>]*>/g` — would have *introduced* a new
ReDoS vector rather than closed one: an unbounded `[^>]*` followed by a `>` that may never appear
re-triggers a failing scan at every `<` in the input, which is quadratic overall (a naive stripper of this
shape, and a lazy `[\s\S]*?` variant for unterminated `<script>` blocks, were both measured and are cited
inline in `gmailApiClient.ts`'s own comments).

The fix instead is `stripHtmlBlock` / `stripHtmlTags` / `htmlToText`: a **bounded, `indexOf`/`slice`-based
scanner that always advances its cursor forward**, so total work is O(n) regardless of how many tags are
malformed or unterminated. `collectTextParts` now explicitly prefers a `multipart/alternative`'s
`text/plain` child and only falls back to its `text/html` child when no `text/plain` sibling exists.

**Takeaway for future changes to this file:** do not replace this scanner with a regex-based tag stripper,
even one that looks obviously safe (a negated character class is not automatically bounded — see §1).

## 4. Current input-size limits

- `MAX_BODY_LENGTH` in `parse.ts` = **50,000** characters (raised from 8,000 — see §4.2).
- `MAX_BODY_CHARS` in `gmailApiClient.ts` = **50,000** characters — must stay in sync with the above; both
  files' own comments say so explicitly.

`gmailApiClient.ts`'s own comment is explicit that this cap is **not itself a ReDoS mitigation** — the
extraction regexes are independently bounded per §2 — it is defense-in-depth to cap worst-case processing
and avoid retaining excess boilerplate.

### 4.1 Bug: `body_truncated` was dead code for every real Gmail message

Independently of the 8,000-vs-50,000 question, a second review found that `getGmailMessageText` returned a
plain `string`, already sliced to `MAX_BODY_CHARS`. `normalizeEmailEvidence` (`parse.ts`) then computed its
own `truncated = body.length > MAX_BODY_LENGTH` — but since the string it received could never be longer
than the cap it had already been sliced to, this comparison was always `false` for any body that actually
went through `getGmailMessageText` (i.e. every real Gmail sync message, via `gmailSync.ts`'s single real
call site). The `body_truncated` warning, the "Email truncated" review-queue badge, and its plain-language
explanation were correct UI code that could never fire for a real message — only for a test fixture that
bypassed `getGmailMessageText` and called `extractFinancialEmail` directly with an already-oversized string.

**Fix:** `getGmailMessageText` now returns `{ text, truncated }`, with `truncated` computed by comparing
the **pre-slice** joined-parts length to `MAX_BODY_CHARS` before the `.slice()` call — this is the only
point in the pipeline that ever sees the un-truncated length, so it is the only correct source for this
signal. `GmailMessageEvidence` (`types.ts`) gained an optional `bodyTruncated` field; `gmailSync.ts` threads
`truncated` through to it. `normalizeEmailEvidence` now computes `truncated = input.bodyTruncated === true
|| body.length > MAX_BODY_LENGTH` — the caller's real signal OR'd with the existing length check, so a
caller that bypasses `getGmailMessageText` (tests, or any future caller) still gets the length-based safety
net it had before.

### 4.2 Bug: realistic long legitimate emails could lose real transaction evidence entirely

At the original 8,000-character cap, a realistic bank/UPI alert email — boilerplate, fraud warnings, and
disclaimers genuinely included — could push the actual transaction content a few hundred characters past
the cap before it even started, silently dropping all of it: amount degrading to `missing`/`ambiguous`,
the message misclassified `non_financial`, and zero candidate created (no warning shown either, prior to
the §4.1 fix, compounding the problem).

**Fix:** the cap was raised from 8,000 to 50,000, justified on three separate grounds, not one performance
assumption:

1. Every extraction regex in this module is independently linear per §2 — a 1,000,000-character body
   measures in single-digit milliseconds, so the cap is no longer doing any ReDoS-mitigation work and
   raising it introduces no new performance risk.
2. No raw body text is ever persisted regardless of cap size (confirmed by reading
   `gmailFinancialCandidatesRepo.ts` and `persistGmailCandidate` — only derived fields and the `warnings`
   string array are stored), so a larger cap costs nothing from a storage or privacy angle.
3. 50,000 is still a deliberate, meaningfully bounded ceiling (about 6x the realistic-template headroom
   benchmarked during this fix), not a reversion to the original unbounded-feeling 200,000 figure used
   before this module's regex-bounding work began.

**Scope boundary — not fixed, and not in scope:** raising the cap reduces how often truncation happens, but
truncation at any finite cap can still, in principle, strip an amount's true pairing date while leaving an
unrelated date as the only survivor (`extractAmountEvidence`/`extractDateEvidence` each independently scan
the whole text and only resolve to `present` when exactly one candidate survives — normally a safety
feature, inverted by truncation). This mis-pairing risk is an acknowledged, inherent limitation of
heuristic extraction under truncation, not something this fix attempts to solve; see
`packages/domain/core/src/gmailEmail/truncation-pairing.test.ts` for the documented scope and its
regression coverage. Every resulting row is still only ever an unconfirmed candidate requiring human
review before any transaction is created — the correct, scoped response to this risk is the honest
`body_truncated` warning from §4.1, not a change to the pairing heuristic itself.

## 5. Standing constraint — read this before adding a timeout-based "fix" here

**A timeout or cancellation mechanism does not mitigate catastrophic regex backtracking in Node.js.**

Node.js runs JavaScript on a single thread. A catastrophically-backtracking `RegExp.prototype.test` /
`.exec` / `String.prototype.match` call is a single synchronous call that occupies that thread until it
returns. A `setTimeout`, an `AbortSignal.timeout()`, or a `Promise.race` against a timer cannot preempt
it: the timer's callback is only *queued* on the event loop and cannot run until the current synchronous
call finishes and the stack unwinds — which, for a hung regex, does not happen within the timeout window
at all. This was proven empirically during this engagement: a scheduled timer intended to interrupt the
blocking call did not fire until after that call had already completed on its own.

**Implication:** the only correct fix for this vulnerability class is to make the regex linear (bound
every such quantifier, per §2), or to move untrusted-length text processing off the regex engine entirely
(per §3). Do not reach for `setTimeout`/`AbortSignal.timeout`/`Promise.race` as a guard around a regex
call on untrusted text in this codebase — it provides no actual protection in-process and should not be
reintroduced as a "defense in depth" layer for this class of bug.

## 6. Gmail sync quarantine mechanism (`gmailSync.ts`, `gmailSyncMessageAttemptsRepo.ts`)

This is a durable, per-message retry ledger — not a processing log. A row only exists while a message has
failed or stalled at least once; a message that succeeds, or is skipped as non-financial, never gets a row
(or has its row deleted).

- **Attempt limit:** `GMAIL_SYNC_MESSAGE_MAX_ATTEMPTS = 3` (`gmailSync.ts`).
- **Pre-commit before risky work:** `beginGmailSyncMessageAttempt` durably increments and writes
  `attempts` **before** metadata/body fetch or extraction runs for that message, not only after an
  outcome is known. This is what gives back liveness even for a message that never throws (e.g. a
  catastrophic-backtracking regex, or any other future silent-hang cause) and whose whole invocation gets
  killed by the host's execution-duration limit mid-attempt: the pre-commit already happened, so the next
  run can see the exhausted budget.
- **On success:** `resolveGmailSyncMessageAttempt` deletes the row.
- **On a thrown failure** (not a rate limit): `recordGmailSyncMessageAttemptFailure` records the new
  attempt count, a closed-set `category` (`metadata_fetch_error` / `body_fetch_error` /
  `extraction_error`), and a `detail` that is **only the error's constructor name** (e.g. `"TypeError"`) —
  never the raw thrown message, because extraction-stage errors close over the raw email body and a raw
  message string could leak a body fragment. Status becomes `"failed"` while `attempts < 3`, or
  `"quarantined"` once `attempts` reaches 3.
- **Rate limits are environmental, not a property of the message:** a `GmailRateLimitError` reverts the
  pre-commit via `revertGmailSyncMessageAttemptBegin` (so the message's retry budget is not spent) and, in
  the ordinary case, re-throws to abort the whole pass through the normal rate-limit handling — the common
  case is that Gmail is actually rate-limiting the account right now, and the correct response is to stop
  calling the API for the rest of the batch, not to keep going.
- **Rate-limit aborts have their own separate, independently-bounded counter — a second, distinct
  quarantine path from the `GMAIL_SYNC_MESSAGE_MAX_ATTEMPTS` lifecycle above (AppSec Bug A fix):**
  reverting and re-throwing forever has no resolution path if the SAME message id is always the first one
  to hit a 429 — either genuine persistent rate-limiting of that one message, or any future bug that
  misclassifies some other error as `GmailRateLimitError`. `consecutive_rate_limit_aborts` is a second
  counter on the same ledger row, incremented by `recordGmailSyncMessageRateLimitAbort` and reset to 0 on
  any non-rate-limit outcome (an ordinary `recordGmailSyncMessageAttemptFailure`, or row deletion on
  success) — so it only ever reflects a true unbroken streak of consecutive aborts, never a lifetime
  count. Once it reaches `GMAIL_SYNC_MESSAGE_MAX_RATE_LIMIT_ABORTS = 5`, that one message is quarantined
  instead of reverted-and-rethrown, and — unlike an ordinary still-under-the-cap rate limit, which still
  aborts the whole run exactly as before — the run *continues processing the rest of the batch*, so the
  chronic blocker no longer holds up every message listed after it. 5 is deliberately more lenient than
  `GMAIL_SYNC_MESSAGE_MAX_ATTEMPTS`'s 3 (matching `smart_save_outbox`'s 5-attempt dead-letter bound,
  `20261122000012_smart_save_outbox_worker.sql`): this counter waits out an external condition rather than
  diagnosing a deterministic processing bug, so the more lenient precedent is the right one to reuse.
  **Two independent counters now exist on this ledger** — `attempts` (deterministic per-message processing
  failures, cap 3) and `consecutive_rate_limit_aborts` (environmental rate-limit streaks, cap 5) — a
  future reader should not assume quarantine has only one cause or one counter.
- **A mid-run `GmailAuthError` is special-cased the same way as a rate limit (QA Bug B fix):** if Gmail
  credentials are revoked or expire partway through the extraction pass — e.g. the user revokes access
  from their Google account while a sync is already in progress — every remaining Gmail API call in that
  run fails identically, for a reason that has nothing to do with any individual message. The in-flight
  message's pre-commit is reverted exactly like a rate limit (never debited from its attempt budget) and
  the error is re-thrown immediately, aborting the rest of the batch instead of letting each remaining
  message separately burn an attempt and get recorded as its own `metadata_fetch_error`/
  `body_fetch_error`. The run reports the connection-level `"auth_error"` status — the same status already
  used when the access-token refresh fails before the extraction pass even starts — so an account-level
  credential problem is never misreported as a pile of unrelated per-message failures.
- **Silent-hang detection:** if a message's existing row already shows `attempts >= 3` but its status is
  still `"in_progress"` or `"failed"` (the signature of a prior invocation being killed mid-attempt before
  its `catch` block could run), the *next* run calls `quarantineStalledGmailSyncMessageAttempt` with
  category `"attempt_budget_exhausted_without_result"` — **without calling the Gmail API again** for that
  message.
- **Once quarantined:** the message is skipped on every future run (checked explicitly before any API
  call) and is never retried automatically.
- **Identifying quarantined messages:** `listQuarantinedGmailSyncMessageAttempts(serviceClient, userId,
  limit = 50)` returns rows with `status = "quarantined"`, most recent `quarantined_at` first. Exposed via
  `gmailSync.ts`'s `listQuarantinedGmailMessages(ctx, limit)`. **Not wired into any route** — the
  documented path is a direct service-role call (ops script or the Supabase SQL editor).
- **Replaying a quarantined message:** `requeueGmailSyncMessageAttempt(serviceClient, userId, messageId)`
  deletes the ledger row entirely (clearing both the quarantine and the attempt count), returning `true`
  if a row existed. Exposed via `gmailSync.ts`'s `requeueQuarantinedGmailMessage(ctx, messageId)`. **Not
  wired into any route.**
  - **Important:** deleting the ledger row alone does not force reprocessing. The message id must still
    surface again in a future scan's `messageIds` (via a new Gmail History event, e.g. a label change) to
    re-enter the extraction pass. To force that after fixing a root cause, the documented manual step is
    to **also** clear the user's `gmail_connections.history_id` — the same recovery mechanism already used
    when a history cursor expires — so the next sync performs a bounded initial rescan and re-lists the
    message if it is still present in the mailbox. Both steps are explicit, manual, operator-only actions;
    neither happens automatically.
- **Storage and privacy:** `gmail_sync_message_attempts` is service-role only — RLS is enabled with no
  policies for any role (default-deny), plus an explicit `revoke all ... from public, anon, authenticated`.
  It never stores raw email body or subject content; `sender_domain` is domain-only, mirroring
  `gmail_financial_candidates.sender`. A `gmail_connections.messages_quarantined_last_sync` column
  (column-level `select` granted to `authenticated`) surfaces the per-run quarantine count distinct from
  `candidates_found_last_sync`.
- **Account deletion:** `user_id` is `references auth.users(id)` with no `ON DELETE` action (Postgres
  default `NO ACTION`) — the same gap already fixed twice before for other tables
  (`20261128000001_fix_account_deletion_smart_save.sql`,
  `20261130000004_smart_save_account_lifecycle.sql`). The same migration that creates this table also
  redefines `delete_own_account()` to delete from it before `delete from auth.users`, so the table can
  never reach any database in a state where it would block a user's own account deletion once Gmail sync
  is enabled.

## 7. Not yet done

- **Migration `supabase/migrations/20261226000002_gmail_sync_message_attempts.sql` has NOT been applied
  to any database**, local or production. Its own header states the reason: Docker/local Supabase was
  unresponsive for the entirety of this engagement, so the migration was written carefully against the
  existing schema and grant conventions but never executed. Before relying on it: apply and verify it
  locally, and regenerate `packages/domain/infra/src/generated/database.types.ts` from the real schema.
- **Gmail sync remains disabled and unwired** into any route or cron, independent of this hardening work.
  The production activation gates listed at the top of `gmailSync.ts` (Google branding verification and
  restricted-scope `gmail.readonly` data-access verification) are unrelated to this remediation and are
  unaffected by it.

### 7.1 Notes for whoever builds the future Gmail-sync cron/route (not yet built)

No Gmail-sync route or cron exists yet. This subsection records three findings from a later investigation
into that future route's eventual `maxDuration`, cadence, and fan-out shape, so they don't have to be
rediscovered:

1. **`maxDuration` pattern to follow:** `apps/web/app/api/admin/seed-merchant-logos/route.ts` sets
   `export const maxDuration = 60;` with an inline comment in the same file justifying the number against
   measured per-item timing (`MAX_BATCH = 6` merchants × ~1–2s each + a 700ms inter-request delay ≈
   6–12s total, "well within 60s"). A future Gmail-sync route should set `maxDuration` the same way: a
   number chosen from, and justified inline against, this module's own measured per-message timing — not
   an unexamined default.

2. **The platform facts behind an older "sub-daily Gmail sync requires a Vercel Pro upgrade" assumption are
   outdated as of December 2026** (independently verified against Vercel's current documentation, not
   restated from memory — re-verify again before building the route, since these are platform limits that
   can change):
   - Fluid Compute — on by default for every project since April 2025 — now gives every plan, including
     Hobby, a 300-second default *and* maximum function duration
     (`vercel.com/docs/functions/limitations`, `vercel.com/docs/fluid-compute`). Pre-Fluid-Compute Hobby
     functions were capped at 60 seconds.
   - Vercel Schedules (beta) allows cadence down to once every 15 minutes on Hobby, versus legacy Cron
     Jobs' once-per-calendar-day-only limit on Hobby (`vercel.com/docs/schedules/limits`).
   - This app's own `daily-summary` feature (`AGENTS.md` §13) already proves hourly-equivalent cadence is
     achievable today, on Hobby, without either of the above: Supabase `pg_cron` calls the Vercel route
     directly over `pg_net`, sidestepping Vercel's native scheduler limit entirely.
   - **Conclusion: neither "sub-daily cadence" nor "longer duration" categorically requires a plan upgrade
     as of this writing.**

3. **Design warning — do not rely on `maxDuration` tuning alone to solve what is actually a fan-out
   problem.** The original (since-removed) Gmail-sync design looped sequentially over every connected user
   inside one cron invocation, with its own comments warning never to `Promise.all`-parallelize that loop.
   Per-message cost here is roughly 0.2–1s (two sequential Gmail API round-trips per message; extraction
   itself, per §2's benchmarks, is sub-millisecond). A single user's own `EXTRACTION_PASS_MAX = 200`
   -message batch (`gmailSync.ts`) alone is plausibly 60–200+ seconds; multiplying that across every
   connected user inside one invocation would exceed even the highest available `maxDuration` ceiling at
   fairly modest user counts, regardless of what number is configured. This codebase already has two
   working precedents for sharding work across invocations instead of inflating one invocation's duration:
   `daily-summary`'s per-local-timezone-hour sharding (each hourly `pg_cron` invocation only processes
   users whose local hour currently matches, not the full user base every run) and `smart_save_outbox`'s
   queue-based fan-out (`claim_capture_retries`, `20261122000012_smart_save_outbox_worker.sql`). A future
   Gmail-sync route should shard this way, not rely on `maxDuration` tuning alone.

## 8. Where this is verified

The regex bounds and the HTML-to-text rewrite each have a dedicated regression-guard test asserting both
correct behavior and a wall-clock ceiling on adversarial input:

- `packages/domain/core/src/gmailEmail/adversarial.test.ts` — oversized body truncation, `extractRail`'s
  VPA-shaped and amount-like detection, and `amount.ts`'s suffix regex, each on inputs up to ~250k
  characters.
- `packages/domain/infra/src/gmailApiClient.test.ts` — the `indexOf`-based HTML stripper on a 200k-char
  run of unmatched `<` and 50,000 repeated unterminated `<script>` tags, plus a `multipart/alternative`
  text/plain-preference test.
- `packages/domain/core/src/merchantNormalizer.test.ts` — `extractDomainHint` on a 50k-char run with no
  `.`.
- `packages/domain/application/src/commands/gmailSync.test.ts` and
  `packages/domain/infra/src/gmailSyncMessageAttemptsRepo.test.ts` — the quarantine/resolve/revert
  lifecycle, including the "fails every time → quarantined after the bounded limit, never retried again"
  and "fails once, succeeds later → resolved, never quarantined" cases.
- `packages/domain/application/src/commands/gmailSync.test.ts`'s rate-limit-abort-streak tests — a chronic
  429 on the same message id tracked as its own independently-bounded streak that never spends the
  ordinary attempt budget, quarantined once `GMAIL_SYNC_MESSAGE_MAX_RATE_LIMIT_ABORTS` is reached without
  blocking the rest of the batch (AppSec Bug A fix) — and its "a Gmail auth error DURING the extraction
  pass... is special-cased like a rate limit" test, confirming a mid-run `GmailAuthError` is reverted and
  surfaces as `auth_error` rather than being swallowed as an ordinary per-message failure (QA Bug B fix).
- `packages/domain/infra/src/gmailApiClient.test.ts`'s `getGmailMessageText` and
  "MIME parts are concatenated BEFORE the cap applies" describe blocks — the pre-slice `truncated` signal
  at and past the real `MAX_BODY_CHARS` boundary, and the real production pipeline (MIME parts → cap →
  `extractFinancialEmail`) now correctly reporting `body_truncated` (§4.1).
- `packages/domain/core/src/gmailEmail/truncation-pairing.test.ts` — the §4.2 scope boundary: a realistic
  verbose single-transaction alert still extracts correctly after truncation at the new cap; a long
  multi-transaction digest still reports conflicting evidence rather than a false pairing; the adversarial
  mis-pairing construction is reproduced and documented as an acknowledged, unfixed limitation.
- `packages/domain/application/src/commands/gmailSync.test.ts`'s "threads getGmailMessageText's real
  truncated signal through to processGmailMessageForCandidates" test, and
  `apps/web/app/cash-flow/review/gmail-review.test.tsx`'s "Email truncated" badge test — confirm the fix
  end-to-end from `gmailSync.ts`'s real call site through to the review-queue UI.

This document records that these test suites and the full monorepo typecheck were reported green at the
time of writing; it does not re-run them.
