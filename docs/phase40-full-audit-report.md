# Spencare — Full Audit Report
## Track A: ATC Capture Pipeline · Track B: Product-Wide Security & E2EE

**Date:** 2026-11-07  
**Auditor:** Claude Sonnet 4.6 (automated, read-only)  
**Branch/commit:** main @ fb41bae  
**Tests at audit time:** 1287 passed / 0 failed (1295 after Phase 3 ATC commit)  
**Status key:** VERIFIED · PARTIAL · MISSING · UNVERIFIED · BLOCKED

---

## 1. Baseline Status

### 1.1 ATC Phase 3 delivery (commit fb41bae)

| Deliverable | Status | Evidence |
|---|---|---|
| `occurred_at` date picker in ReviewModal | VERIFIED | `capture-inbox.tsx` lines 302-311 — TextInput with YYYY-MM-DD validation, initialized from candidate or today |
| Edit-then-accept two-call flow | VERIFIED | `handleAccept` calls `editCaptureCandidate` before `acceptCaptureCandidate` |
| Silent error fix in `load()` | VERIFIED | `loadError` state, Retry button present |
| Candidates route test suite (22 tests) | VERIFIED | `route.test.ts` exists; all 22 described cases cover auth, rate limit, GET, PATCH with every action |
| CLG TypeScript removal | VERIFIED | `credit-limit-group-manager.tsx` deleted; `limit_group_id` removed from `AccountRow`; CLG queries removed from `accounts.ts` |

### 1.2 Production migration state (as of this session)

| Migration | Applied |
|---|---|
| `20261107000001_drop_statement_generation.sql` | YES — applied this session |
| `20261107000002_drop_credit_limit_groups.sql` | YES — applied this session |
| `20261101000003_billing_lifecycle_constraints.sql` | YES — repair applied this session |

---

## 2. Phase 3 Outstanding Issues (A1–A7)

### A1 — Race condition in `acceptCaptureCandidate` — PARTIAL

**File:** [`packages/domain/application/src/commands/captureReview.ts`](../packages/domain/application/src/commands/captureReview.ts)  
**Lines:** 71-125

```typescript
// Status check
if (candidate.review_status !== "pending" && candidate.review_status !== "edited") {
  return err({code: "already_actioned"...});
}
// gap — concurrent request passes here too
await proposeCommand(...);
await confirmCommand(...);
await updateCaptureCandidate(..., {reviewStatus: "accepted"});
```

The check and update are **not wrapped in a database transaction**. Two concurrent PATCH requests from the same device (network retry, double-tap) both pass the status check before either updates it, producing two transactions from one notification.

**Fix path:** Wrap in a Postgres transaction or use a `SELECT ... FOR UPDATE` advisory lock in an RPC. Alternatively, add a `UNIQUE(capture_event_id)` partial index on `pending_confirmations` to make the second `proposeCommand` fail at the DB level.

**Risk:** Medium. Requires concurrent requests within milliseconds. More likely on a slow connection with an auto-retry.

---

### A2 — HTTP 204 crash in `acceptCaptureCandidate` mobile call — MISSING

**File:** [`apps/mobile/lib/api.ts`](../apps/mobile/lib/api.ts) line 404

```typescript
async function patch<T>(path: string, body: unknown, accessToken: string): Promise<T> {
  const res = await fetch(...);
  const data = await res.json(); // ← throws SyntaxError on 204 (no body)
  ...
}
```

The `dismiss` action returns `204 No Content`. The `accept` action returns `200 JSON`. **The route currently returns 200 for accept**, so this bug is not triggered today. However, the generic `patch<T>` will silently break if the route is ever changed to return 204 (consistent with REST conventions), or if `dismissCaptureCandidate` is ever refactored to use the helper.

`del<T>` (line ~430) and `dismissCaptureCandidate`'s inline fetch (line ~1030) already handle 204 correctly.

**Fix path:** Add `if (res.status === 204) return undefined as T;` before `res.json()` in `patch<T>`. One line.

**Risk:** Low immediate (accept returns 200), medium future (latent footgun).

---

### A3 — No date provenance in `capture_candidates` — MISSING

**File:** `supabase/migrations/20261031000001_capture_candidates.sql`

The `occurred_at date` column is set to `event.extracted_occurred_at ?? null`. When null, `acceptCaptureCandidate` returns `{code:"incomplete"}` and the mobile ReviewModal defaults to today's ISO date.

There is no field distinguishing:
- `parser_extracted` — the notification body contained a parseable date
- `user_confirmed` — the user typed a date in the ReviewModal
- `estimated` — today was used as a fallback

**Impact:** The user cannot tell whether the displayed date is reliable or a guess. If accepted without editing, today's date is silently embedded as the transaction's `occurred_at`.

**Fix path:** Migration adding `date_source text CHECK (date_source IN ('parser_extracted','user_confirmed','estimated'))`, populated in `promoteCaptureEvent` and updated on edit. Mobile UI shows an amber indicator when `date_source = 'estimated'`.

---

### A4 — Dead `creditLimitGroupsRepo.ts` still exported — MISSING

**Files:**
- [`packages/domain/infra/src/creditLimitGroupsRepo.ts`](../packages/domain/infra/src/creditLimitGroupsRepo.ts) — full file still present
- [`packages/domain/infra/src/index.ts`](../packages/domain/infra/src/index.ts) line 35: `export * from "./creditLimitGroupsRepo.js"`

The repo queries `"credit_limit_groups" as never` — the `as never` cast is a workaround for the dropped table. The function will silently return `[]` at runtime (PostgREST returns an error for a non-existent table, which is caught by the `.data ?? []` fallback). No callers were found in the application layer, but the export pollutes the public API.

**Fix path:** Delete `creditLimitGroupsRepo.ts`, remove its line from `infra/src/index.ts`.

---

### A5 — Dead `creditCardPayment.test.ts` references dropped tables — MISSING

**File:** [`packages/domain/application/src/services/creditCardPayment.test.ts`](../packages/domain/application/src/services/creditCardPayment.test.ts)

Lines 528, 542, 549 reference `credit_card_statement_line_items` and `finalized_at` in mock test code. These tables/columns were dropped in `20261107000001`. The tests continue to compile (the references are inside mock objects typed as `any` or `never`), but they test code paths that no longer exist in production.

**Fix path:** Remove the dead mock data and the test cases that exercised the dropped feature.

---

### A6 — Stale generated TypeScript types — MISSING

**File:** [`packages/domain/infra/src/generated/database.types.ts`](../packages/domain/infra/src/generated/database.types.ts)

Lines 27, 45, 63, 74-77, 779, 3371, 3532 reference:
- `limit_group_id` column on `accounts`
- `credit_limit_groups` table
- Foreign key `accounts_limit_group_id_fkey`

These were all dropped by `20261107000002`. The generated types are out of sync. TypeScript inference on queries that touch `accounts` may reference a phantom column.

**Fix path:** `supabase gen types typescript --project-id wjaxxoselhlbjrtuhqlq > packages/domain/infra/src/generated/database.types.ts`

---

### A7 — No in-app notification when a capture candidate is created — MISSING

**File:** [`packages/domain/application/src/commands/captureEvent.ts`](../packages/domain/application/src/commands/captureEvent.ts)

`processCaptureEvent` → `promoteCaptureEvent` creates a `capture_candidates` row but fires no notification. The user discovers pending captures only by opening the mobile app and seeing the banner on the Transactions screen.

No `notification_event_type` for `new_capture_candidate` exists in the schema or `messageComposer.ts`.

**Fix path:** After `promoteCaptureEvent` succeeds, call `deliverNotification` with a new `new_capture_candidate` event type, delivering in-app (and optionally Telegram). This follows the same pattern as `large_transaction` and `unusual_transaction`.

---

## 3. Track A — Transaction Capture Completeness Matrix

| Stage | Component | Status | Notes |
|---|---|---|---|
| Android notification capture | `SpencareNotificationService` | VERIFIED | Allowlist filter, OTP filter, financial classifier, WorkManager backoff |
| Capture event ingestion | `POST /api/capture/event` | VERIFIED | Zod validation, rate limit, idempotent on `(user_id, source, source_ref_id)` |
| Notification parsing | `extractNotification` (domain-core) | VERIFIED | Returns `{amount, merchant, occurredAt?}` |
| Candidate creation | `promoteCaptureEvent` | VERIFIED | One candidate per event (unique constraint), service-role only |
| Candidate retrieval (mobile) | `GET /api/mobile/capture/candidates` | VERIFIED | RLS via `resolveUser()` JWT, status filter |
| Candidate review UI | `capture-inbox.tsx` | VERIFIED | Date picker, field editing, error surface |
| Accept flow | `acceptCaptureCandidate` | PARTIAL | Passes through `proposeCommand`/`confirmCommand`; race condition (A1) |
| Dismiss flow | `dismissCaptureCandidate` | VERIFIED | 204, inline fetch correctly handles no-body response |
| Transaction creation | `confirmCommand` | VERIFIED | canonical path, same as manual entry |
| Cross-user isolation | All candidate endpoints | VERIFIED | `userId` derived exclusively from verified JWT, never request body |
| Pending candidates banner | `transactions.tsx` | VERIFIED | Shows count, navigates to inbox |
| Candidate creation notification | `captureEvent.ts` | MISSING | A7 — no notification fired |
| Date provenance | `capture_candidates` schema | MISSING | A3 — no `date_source` field |

---

## 4. Track B — Product-Wide Security Audit

### 4.1 Authentication & Session

| Control | Status | Evidence |
|---|---|---|
| Session validated with `auth.getUser()` (not stale cookie) | VERIFIED | `middleware.ts` calls `supabase.auth.getUser()` |
| Mobile API auth via JWT (not session cookie) | VERIFIED | `resolveUser()` calls `anonClient.auth.getUser(token)` |
| TOTP 2FA available | VERIFIED | `security_settings` table, `TOTP_ENCRYPTION_KEY` env var |
| Open-redirect prevention | VERIFIED | `safeRedirectTarget()` in `middleware.ts` |
| Self-authenticating paths correctly exempted | VERIFIED | `/api/mobile`, `/api/capture` in `SELF_AUTHENTICATING_API_PATHS` |

### 4.2 Row Level Security

| Control | Status | Evidence |
|---|---|---|
| RLS enabled, policies use `auth.uid()` | VERIFIED | `20260825043725_rls_policies.sql` — every user table |
| Service-role bypasses RLS (intentional) | VERIFIED | Used only in cron, Gmail sync, notification delivery |
| `SUPABASE_SERVICE_ROLE_KEY` never client-side | VERIFIED | No `NEXT_PUBLIC_SUPABASE_SERVICE_ROLE_KEY` anywhere in codebase |
| Capture candidates: insert service-role only | VERIFIED | `20261031000001_capture_candidates.sql` RLS policy |

### 4.3 Secrets & Encryption at Rest

| Secret | Protection | Status |
|---|---|---|
| AI provider keys | AES-256-GCM, `AI_PROVIDER_ENCRYPTION_KEY`, never selected in client queries | VERIFIED |
| TOTP secrets | AES-256-GCM, `TOTP_ENCRYPTION_KEY` | VERIFIED |
| Gmail OAuth tokens | AES-256-GCM, `GMAIL_TOKEN_ENCRYPTION_KEY` | VERIFIED |
| Telegram/Slack credentials | AES-256-GCM, `CHANNEL_ENCRYPTION_KEY` | VERIFIED |
| pg_cron secrets | Supabase Vault (`pgvault`), read at runtime only | VERIFIED |
| All env secrets | No `NEXT_PUBLIC_` prefix on server-only vars | VERIFIED |

Encryption implementation: `packages/domain/infra/src/crypto.ts` — Node.js `createCipheriv` / `createDecipheriv`, AES-256-GCM, format `IV(12) || AuthTag(16) || Ciphertext`. Correct authenticated encryption.

### 4.4 Network Security

| Control | Status | Evidence |
|---|---|---|
| Android: HTTPS required for all production traffic | VERIFIED | `network_security_config.xml` — `base-config cleartextTrafficPermitted="false"` |
| Android: cleartext only for local dev (10.0.2.2, 127.0.0.1, localhost) | VERIFIED | `domain-config` restricted to known emulator/loopback addresses |
| Certificate pinning | MISSING | No pinning configured; relies on Android system trust store |

### 4.5 Data Exposure

| Control | Status | Evidence |
|---|---|---|
| AI provider encrypted keys never returned to client | VERIFIED | `getActiveEncryptedCredential` returns Buffer; never in client-facing query select list |
| Privacy Mode enforced at data layer | PARTIAL | Masking in `packages/ai/src/context.ts` (`describeAmountForProvider`); plaintext still in DB |
| Financial figures not in URL parameters | VERIFIED | No financial data in route params |
| Microsoft Clarity: Privacy Mode users not tracked | VERIFIED | `ClarityProvider` checks privacy mode before initializing |

### 4.6 Input Validation

| Control | Status | Evidence |
|---|---|---|
| All mobile API inputs validated with Zod | VERIFIED | Every route handler uses `z.object(...)` schema before processing |
| Candidate fields treated as untrusted | VERIFIED | Notification body never stored raw; parsed fields go through Zod schema |
| SQL injection: Supabase PostgREST parameterized queries | VERIFIED | No raw SQL string concatenation in application code |

### 4.7 Android App Security

| Control | Status | Evidence |
|---|---|---|
| OTP notifications discarded before WorkManager | VERIFIED | `SpencareNotificationService` — OTP filter before `enqueueWork` |
| Device fingerprint storage | PARTIAL | Stored in `SharedPreferences` (Phase 2 PoC) — not Android Keystore |
| Notification body storage | VERIFIED | `notificationBodyRetained: false` default in migration comment; bodies not persisted unless opted in |

---

## 5. Plaintext Data-Flow Inventory

The following financial data is stored as plaintext in Supabase PostgreSQL. No E2EE exists.

| Data category | Table(s) | Plaintext field(s) | Who can read |
|---|---|---|---|
| Transaction amounts | `transactions` | `amount_minor` (integer) | User via RLS; service-role for cron/notifications |
| Account balances | `accounts` | `balance_minor`, `credit_used_minor`, `market_value_minor` | User via RLS |
| Budget limits & spending | `budgets` | `limit_minor`; derived from `transactions` | User via RLS |
| Goal amounts | `goals` | `target_minor`, `current_amount_minor` | User via RLS |
| Bill amounts | `bills` | `amount_minor` | User via RLS |
| Merchant names | `transactions` | `merchant` (text) | User via RLS |
| Category labels | `categories` | `name` (text) | User via RLS |
| Notification message text | `notifications` | `message` (text — may contain amounts/merchants) | User via RLS |
| Capture candidates (pre-review) | `capture_candidates` | `amount_minor`, `merchant` | User + service-role |
| Extracted Gmail candidates | `gmail_financial_candidates` | `amount`, `merchant`, `description` | User + service-role |
| AI provider keys | `ai_provider_credentials` | `encrypted_api_key` (AES-256-GCM) | Service-role only |
| TOTP secrets | `security_settings` | `totp_secret_encrypted` (AES-256-GCM) | Service-role only |

**Spensa AI path:** Transaction data is retrieved server-side by domain queries, assembled into an `AiContext`, and sent as plaintext to the user's configured AI provider (Gemini/OpenAI/Anthropic). The AI provider's API receives real financial figures. Privacy Mode masks these figures before the AI call, but only when the user has enabled it.

**Gmail ingestion path:** Gmail email bodies (potentially containing bank statements, amounts, merchant names) are sent to the user's AI provider for extraction. This is an intentional, user-initiated disclosure to their own provider.

---

## 6. E2EE Architecture Assessment

### 6.1 Current state

**No E2EE exists.** All financial data is stored as plaintext integers in Supabase. The Supabase service role (held by the Vercel server) can read all user data. The AI provider (user-configured external service) also receives financial figures in cleartext.

### 6.2 What E2EE can and cannot protect

| Threat | E2EE mitigates? |
|---|---|
| Supabase database breach | Yes — encrypted at rest, Supabase cannot decrypt |
| Vercel server-side breach | No — server holds the key (or derives it from user password/token) |
| AI provider receiving financial data | No — AI must receive plaintext to be useful |
| Supabase service-role abuse | Yes — ciphertext only |
| Network interception (HTTPS already mitigates) | Yes (redundant) |

### 6.3 Viable E2EE model for Spencare

The only practical model for a personal finance app with server-side AI is **per-user client-side encryption with a server-side key derivation gateway** — not pure E2EE (AI makes pure E2EE impossible), but significantly stronger than the current baseline.

**Proposed approach:**

1. **Key derivation:** When the user logs in, derive a user-specific 256-bit key using HKDF(master_secret, user_id, salt). The master secret lives in `FIELD_ENCRYPTION_KEY` env var on Vercel. The derived key is never stored — it is recomputed on each server request.

2. **Encrypted fields:** `amount_minor`, `merchant`, `notes`, `account.name`, `goal.name` are encrypted with AES-256-GCM using the derived key before INSERT/UPDATE, decrypted after SELECT. Integer fields (`amount_minor`) are wrapped as `bigint → bytes → ciphertext`.

3. **Spensa / AI path:** Decrypt just before sending to the AI provider. Privacy Mode intercepts at this layer. The AI provider still receives plaintext — this is unavoidable by design.

4. **Supabase storage:** Ciphertext blobs in existing columns (or dedicated `_enc` columns). Supabase indexes on encrypted columns are impossible — full-text search on `merchant` moves to application-layer filtering.

5. **Search impact:** `searchTransactions` currently uses PostgREST `.ilike("merchant", ...)`. With encrypted merchant names this must move to application-layer fetch-and-filter. This is a significant query-pattern change.

**Verdict:** Implementable, but the query-pattern change (no DB-level filtering on encrypted fields) is a substantial architectural lift for marginal security gain given that the Vercel server holds the key anyway. The primary value is protection against a Supabase-only breach.

**Recommendation:** Before committing to E2EE, harden the existing model:
- Enable Supabase Transparent Data Encryption (available on Pro tier) — protects against disk-level breach without application changes.
- Rotate `SUPABASE_SERVICE_ROLE_KEY` to a scoped key with per-table read restrictions via Postgres roles.
- Audit Vercel function logs for inadvertent financial data logging.

---

## 7. Required Database and Application Changes

### 7.1 Immediate (correctness / safety)

| # | Change | Type | File |
|---|---|---|---|
| DB-1 | Regenerate `database.types.ts` | TypeScript regen | `packages/domain/infra/src/generated/database.types.ts` |
| DB-2 | Add `date_source` column to `capture_candidates` | Migration | New `20261108000001_capture_candidates_date_source.sql` |
| APP-1 | Fix `patch<T>` 204 crash | 1-line code fix | `apps/mobile/lib/api.ts` |
| APP-2 | Wrap `acceptCaptureCandidate` status check in RPC transaction | Code + migration | `captureReview.ts` + new RPC migration |
| APP-3 | Delete `creditLimitGroupsRepo.ts` + remove export | File deletion | `packages/domain/infra/src/` |
| APP-4 | Remove dropped-schema references from `creditCardPayment.test.ts` | Test cleanup | `packages/domain/application/src/services/` |

### 7.2 Short-term (product completeness)

| # | Change | Type |
|---|---|---|
| APP-5 | New capture candidate notification (A7) | New notification event type + messageComposer entry + deliverNotification call |
| APP-6 | Date source indicator in ReviewModal (A3) | Mobile UI — amber warning for `estimated` date |
| APP-7 | Android Keystore for device fingerprint | Android security hardening |

### 7.3 Long-term / optional

| # | Change | Type |
|---|---|---|
| SEC-1 | Certificate pinning for Android API calls | Android security |
| SEC-2 | Supabase TDE (Transparent Data Encryption) | Infrastructure |
| SEC-3 | Per-user field encryption for `amount_minor`/`merchant` | Architecture — see §6.3 |

---

## 8. Risk Register

| ID | Description | Likelihood | Impact | Severity | Mitigation |
|---|---|---|---|---|---|
| R-1 | Duplicate transaction from race in `acceptCaptureCandidate` | Low (requires concurrent retries) | High (financial integrity) | **High** | APP-2 |
| R-2 | `patch<T>` 204 bug silently breaks accept if route changes | Low (latent) | Medium (silent failure) | **Medium** | APP-1 |
| R-3 | Stale `database.types.ts` causes phantom-column TypeScript bugs | Medium (ongoing drift) | Medium (compile-time false safety) | **Medium** | DB-1 |
| R-4 | Today's date silently used as `occurred_at` | High (every null-date capture) | Medium (incorrect transaction dates) | **Medium** | DB-2, APP-6 |
| R-5 | No candidate notification — user misses pending reviews | Medium (depends on usage) | Low (UX only) | **Low-Medium** | APP-5 |
| R-6 | Dead `creditLimitGroupsRepo.ts` referenced in public API | Low | Low (no active callers) | **Low** | APP-3 |
| R-7 | Supabase-level financial data exposure | Low (requires DB breach) | Critical | **High** | SEC-2, SEC-3 (long-term) |
| R-8 | AI provider receives plaintext financial figures | High (by design) | Medium (data leaves perimeter) | **Medium** | Privacy Mode (existing mitigation); document for users |
| R-9 | Android device fingerprint in SharedPreferences | Low (requires device compromise) | Low (affects capture correlation only) | **Low** | APP-7 |

---

## 9. Prioritized Implementation Roadmap

### Sprint 1 — Correctness (1–2 days)

1. **APP-1** — Fix `patch<T>` 204 bug (1 line, `apps/mobile/lib/api.ts`)
2. **DB-1** — Regenerate `database.types.ts` (`supabase gen types typescript`)
3. **APP-3** — Delete `creditLimitGroupsRepo.ts`, remove export from `index.ts`
4. **APP-4** — Remove dead dropped-schema tests from `creditCardPayment.test.ts`

### Sprint 2 — Race condition + date provenance (2–3 days)

5. **APP-2** — Atomic `acceptCaptureCandidate` via Postgres RPC transaction
6. **DB-2** — Migration: add `date_source` to `capture_candidates`
7. **APP-6** — Mobile UI: amber indicator for `date_source = 'estimated'`

### Sprint 3 — Notifications + polish (1 day)

8. **APP-5** — New `new_capture_candidate` notification event

### Sprint 4 — Security hardening (ongoing)

9. **APP-7** — Android Keystore for device fingerprint
10. **SEC-1** — Certificate pinning
11. **SEC-2** — Supabase TDE evaluation

---

## 10. Automated Test Plan

### New tests required

| ID | Test file | What to test |
|---|---|---|
| T-1 | `captureReview.test.ts` (new) | Concurrent `acceptCaptureCandidate` calls produce exactly one transaction (requires DB transaction or unique index) |
| T-2 | `api.test.ts` (mobile) | `patch<T>` with mocked 204 response returns `undefined` without throwing |
| T-3 | `captureReview.test.ts` | Edit sets `date_source = 'user_confirmed'`; promote from null `extracted_occurred_at` sets `date_source = 'estimated'` |
| T-4 | `captureEvent.test.ts` (new or extend) | After promotion, `deliverNotification` is called with `new_capture_candidate` event |
| T-5 | Infra index export test (optional lint rule) | No export from `index.ts` references a file that no longer exists |

### Existing tests to remove

| File | Lines | Reason |
|---|---|---|
| `creditCardPayment.test.ts` | ~528, ~542, ~549 | Reference dropped `credit_card_statement_line_items` table and `finalized_at` column |

### Existing tests that remain valid

All 1287 currently passing tests remain valid. The CLG-related fixture cleanup (removing `limit_group_id: null` from `AccountRow` fixtures) was already applied in this session and all tests pass.

---

## Summary Table

| Finding | Severity | Status | Sprint |
|---|---|---|---|
| A1 — Race condition in accept | High | PARTIAL | 2 |
| A2 — `patch<T>` 204 crash | Medium | MISSING | 1 |
| A3 — No date provenance field | Medium | MISSING | 2 |
| A4 — Dead CLG repo still exported | Low | MISSING | 1 |
| A5 — Dead dropped-schema tests | Low | MISSING | 1 |
| A6 — Stale generated types | Medium | MISSING | 1 |
| A7 — No candidate notification | Low-Medium | MISSING | 3 |
| Android network security | — | VERIFIED | — |
| RLS on all user tables | — | VERIFIED | — |
| Service-role never client-side | — | VERIFIED | — |
| Encryption at rest (AI keys, TOTP, Gmail) | — | VERIFIED | — |
| Input validation (Zod, all endpoints) | — | VERIFIED | — |
| E2EE | — | MISSING (by design) | Long-term |
| Privacy Mode (application-layer) | — | PARTIAL | Long-term |
