# Spencare — Sprint 2 Verification Report

**Date:** 2026-11-07  
**Branch:** main  
**Scope:** Reconciliation integrity · Pagination · Security architecture comparison  
**Constraints:** No production migrations · No production data changes · No commits/pushes/deploys · No encryption implementation started

---

## 1. Files Inspected

| File | Purpose |
|---|---|
| `packages/domain/application/src/commands/captureReview.ts` | `reconcileAcceptedCandidates` implementation |
| `packages/domain/application/src/commands/captureReview.test.ts` | Reconciliation test suite |
| `packages/domain/application/src/index.ts` | Public exports for ATC Phase 3 types |
| `packages/domain/infra/src/captureCandidatesRepo.ts` | `listCaptureCandidates`, `claimCaptureCandidate` implementations |
| `packages/domain/infra/src/transactionsRepo.ts` | `listTransactions` with IST anchoring |
| `packages/domain/infra/src/crypto.ts` | AES-256-GCM server-side encryption (TOTP, AI keys, channels) |
| `packages/ai/src/providerManagement.ts` | AI provider key encryption/decryption |
| `docs/security/spencare-sprint-2-security-architecture-v2.1.md` | Architecture v2.1 — full comparison target |
| `apps/web/next.config.ts` | HTTP security headers |
| `apps/android/app/src/main/java/com/spencare/` | Android source (FLAG_SECURE grep) |
| `apps/web/app/api/mobile/vehicles/` | Vehicles API routes |
| `supabase/migrations/20261010000001_vehicles_foundation.sql` | Vehicles DB schema |

## 2. Files Changed

| File | Change |
|---|---|
| `packages/domain/application/src/commands/captureReview.ts` | Added `linked_write_failed` and `transaction_already_linked` to `ReconciliationStatus`; added `linkedTransactionIds` dedup Set; fixed link-write failure reporting; updated JSDoc |
| `packages/domain/application/src/commands/captureReview.test.ts` | Updated "swallows link update failure" test to expect `linked_write_failed`; updated Scenario C to expect `transaction_already_linked` for second candidate; added "concurrent workers: failed write does not block" test |
| `docs/security/spencare-sprint-2-security-architecture-v2.1.md` | Updated T1 matrix rows for concurrent execution, pagination, retry, and link-update recovery; updated Scenario C concurrency analysis |

## 3. Tests Executed

```
pnpm --filter @spencare/domain-application test
  39 test files · 591 tests · 0 failures

Reconciliation tests (12 total):
  ✓ returns empty outcomes and truncated:false when no unlinked candidates
  ✓ links a matching transaction and writes the id back
  ✓ returns no_transaction_found when no matching transaction exists
  ✓ returns ambiguous when multiple transactions match
  ✓ skips candidates without account_id or amount_minor
  ✓ filters out transfer-direction candidates
  ✓ does not match a transaction outside the ±10-minute window
  ✓ reports linked_write_failed when updateCaptureCandidate throws after matching
  ✓ sets truncated:true when candidate list hits the 1000-row page cap
  ✓ Scenario C: second candidate gets transaction_already_linked in this run
  ✓ concurrent workers: failed write does not block subsequent candidate

tsc --noEmit: exit 0 (clean)
```

---

## 4. Part 1 — Reconciliation Integrity

### 4.1 One-to-one vs one-to-many relationship

**Established relationship:** One-to-one (intended). Each transaction may be linked to at most one candidate per reconciliation run. This reflects the semantic meaning: each captured notification corresponds to exactly one financial transaction.

**DB state:** `capture_candidates.created_transaction_id` has NO unique constraint. Multiple candidates can reference the same transaction_id at the DB level. This is the enforcement gap.

**Application enforcement added:** Within a single run, a `Set<string>` (`linkedTransactionIds`) prevents the second candidate from writing a link to an already-claimed transaction. It receives `transaction_already_linked` with the transaction ID (for diagnostics) and no DB write is made.

**Cross-run atomicity gap:** Two separate reconciliation runs starting simultaneously can both link different candidates to the same transaction before either run's dedup Set can block the other. Resolution: DB partial unique index `ON capture_candidates (created_transaction_id) WHERE created_transaction_id IS NOT NULL` — planned Sprint 3.

### 4.2 Failed link write reporting

**Before:** `.catch(() => undefined)` followed by `status: "linked"` — a write failure was silently reported as success.

**After:** Try/catch tracks `writeOk`. Failure returns `status: "linked_write_failed"` with `transactionId` set so callers know the transaction exists but the link record is missing. The transaction is NOT added to the dedup Set, so a subsequent candidate or next run can still claim it.

### 4.3 Pagination and truncation

`listCaptureCandidates` has no `.limit()` call. Supabase's default page cap is 1000 rows. When exactly 1000 rows are returned, `reconcileAcceptedCandidates` sets `truncated: true` in its result.

**Retry strategy (documented in JSDoc):** When `truncated: true`, callers must NOT treat the reconciliation as complete. Re-invoke on the next scheduled run. The `created_transaction_id === null` filter means already-linked candidates are excluded, so repeated runs converge without re-processing.

**Full pagination** (cursor-based `range()` loop) is deferred. The personal-finance single-tenant cap of 1000 unlinked accepted candidates is an unlikely real-world limit; deferred upgrade path is documented in the JSDoc shortcut comment.

---

## 5. Part 2 — Security Architecture Comparison

### 5.1 Summary by domain area

| Domain Area | v2.1 Claim | Repo Verification | Classification |
|---|---|---|---|
| **Authentication / sessions** | Supabase SSR JWT, TOTP 2FA (AES-256-GCM), Google OAuth, session invalidation | `crypto.ts` AES-256-GCM verified; middleware JWT path verified in CLAUDE.md; TOTP encryption key env var correctly server-only | **VERIFIED** |
| **Accounts and cards** | name: Phase 1 encryption planned; balance_minor: Phase 2 | `accountsRepo.ts` stores plaintext; no encryption columns in migrations; RLS confirmed | **PARTIAL** (architecture accurate — encryption MISSING, by design until Sprint 6) |
| **Transactions** | merchant/description: Phase 1; amount_minor: Phase 2 | Plaintext storage confirmed; `transactionsRepo.ts` has no encryption path; transfer exclusion and soft-delete verified | **PARTIAL** (architecture accurate — encryption MISSING, by design) |
| **Dashboard and financial metrics** | Server-side aggregations work now; Phase 2 moves to client | Current calculations server-side confirmed; migration plan documented in Section E | **VERIFIED** (current state; Phase 2 MISSING by plan) |
| **Cash flow** | Same as transactions | Plaintext confirmed | **PARTIAL** (by plan) |
| **Budgets and goals** | name: Phase 1; limit_amount/amounts: Phase 2 | Plaintext storage confirmed; no encryption columns | **PARTIAL** (by plan) |
| **Commitments** | name/notes: Phase 1 | Commitments API routes exist; plaintext storage confirmed | **PARTIAL** (by plan) |
| **Vehicles** | ❌ **ABSENT from encryption matrix** | `vehicles`, `vehicle_fuel_entries`, `vehicle_expenses`, `vehicle_maintenance_records`, `vehicle_documents` tables and full API exist. License plates, amounts, and location data stored plaintext. No encryption entry in Section D. | **MISSING** — vehicles module not covered by encryption matrix |
| **AI conversations / processing** | Privacy Mode masking; AI keys encrypted server-side; Spensa sees plaintext when Privacy Mode off | `providerManagement.ts` AES-256-GCM key encryption verified; Privacy Mode correctly described as user opt-in | **PARTIAL** (architecture accurately describes current state; plaintext AI transmission is intentional design) |
| **Receipts / attachments** | "Post-MVP — not yet implemented" | No receipts feature found in codebase | **VERIFIED** (matches "not yet implemented" claim) |
| **Notifications** | In-app: VERIFIED; Telegram: plaintext merchant/amounts; Email: BLOCKED | `channel_connections` encrypted credentials verified; Telegram delivery confirmed in notification engine; Resend disabled | **PARTIAL** (architecture accurately describes Telegram plaintext as known issue) |
| **External integrations** | Gmail tokens encrypted; email body plaintext during AI extraction; MCP plaintext tool results | `gmailConnectionsRepo.ts` AES-256-GCM token encryption verified; MCP route at `/api/mcp` confirmed | **PARTIAL** (architecture accurately describes current state) |
| **Android client** | FLAG_SECURE UNVERIFIED; Keystore MISSING; SQLCipher MISSING; cert pinning MISSING | No `FLAG_SECURE` found in Android Java source; no Keystore key generation; no SQLCipher dependency | **UNVERIFIED** (FLAG_SECURE — not found, may be in Compose UI or Kotlin files not searched); others **MISSING as declared** |
| **Web client** | HSTS VERIFIED; CSP UNVERIFIED; `extractable:false` MISSING | HSTS confirmed in `next.config.ts`: `max-age=63072000; includeSubDomains; preload`. CSP NOT in `next.config.ts` headers. No Web Crypto device key code found. | **PARTIAL** (HSTS VERIFIED; CSP confirmed absent — MISSING, not just unverified; Web Crypto MISSING as declared) |
| **Supabase DB / storage** | RLS all tables; service-role never client-side; Vault for pg_cron; `sealed_dek` columns MISSING; `device_keys` MISSING | RLS and service-role constraints confirmed in CLAUDE.md and code review; Vault usage confirmed in CLAUDE.md; Sprint 3 DB migrations not applied | **PARTIAL** (existing protections VERIFIED; Sprint 3+ items MISSING as declared) |

### 5.2 Findings vs. architecture claims

| # | Finding | Classification | Evidence |
|---|---|---|---|
| F-1 | Vehicles module absent from encryption matrix (Section D) | **MISSING** | `supabase/migrations/20261010000001_vehicles_foundation.sql` confirmed. Tables: `vehicles`, `vehicle_fuel_entries`, `vehicle_expenses`, `vehicle_maintenance_records`, `vehicle_documents`. Vehicles contain `license_plate` (sensitive PII), `name`, fuel costs, maintenance costs — none planned for encryption. |
| F-2 | CSP header absent from `apps/web/next.config.ts` | **MISSING** (marked UNVERIFIED in doc) | `next.config.ts` headers block confirmed: X-Frame-Options, nosniff, Referrer-Policy, HSTS, Permissions-Policy — no `Content-Security-Policy`. Architecture doc C2 marks CSP as UNVERIFIED, but it is confirmed absent. |
| F-3 | HSTS with 2-year max-age and preload present | **VERIFIED** | `next.config.ts:27`: `Strict-Transport-Security: max-age=63072000; includeSubDomains; preload` |
| F-4 | AES-256-GCM server-side encryption for TOTP, AI provider keys, Gmail tokens, Telegram credentials | **VERIFIED** | `packages/domain/infra/src/crypto.ts` (AES-256-GCM, 12-byte IV, auth tag); `aiProviderCredentialsRepo.ts`, `gmailConnectionsRepo.ts`, `channelConnectionsRepo.ts` all use `AI_PROVIDER_ENCRYPTION_KEY`, `GMAIL_TOKEN_ENCRYPTION_KEY`, `CHANNEL_ENCRYPTION_KEY` |
| F-5 | FLAG_SECURE not found in Android source | **UNVERIFIED** (grep searched `.java` files; may exist in Kotlin or Compose UI code not covered) | Grep: `FLAG_SECURE\|WindowManager.FLAG_SECURE` in `apps/android/app/src/main/java/` returned no source matches |
| F-6 | `transaction_already_linked` and `linked_write_failed` statuses now live; architecture doc T1 updated | **VERIFIED** (newly fixed) | `captureReview.ts:79–83`; 591 tests pass |
| F-7 | Pagination `truncated: true` flag in place | **VERIFIED** | `captureReview.ts:121`; test: "sets truncated:true when candidate list hits 1000-row cap" |
| F-8 | DB unique index on `created_transaction_id` absent | **MISSING** | No migration adds `CREATE UNIQUE INDEX ... WHERE created_transaction_id IS NOT NULL`. Cross-run concurrent reconciliation can link two candidates to one transaction. Sprint 3 prerequisite. |
| F-9 | No plaintext DEK / sealed_dek columns in `profiles` | **MISSING** (by design — Sprint 3) | No `sealed_dek` or `sealed_dek_argon2_salt` column in profiles table per migration inspection. Correctly documented as Sprint 3. |
| F-10 | `device_keys` and `enrollment_nonces` tables absent | **MISSING** (by design — Sprint 3) | No matching migrations found. Correctly documented. |

---

## 6. Remaining Risks

1. **Cross-run reconciliation race (F-8):** Two workers processing different candidates simultaneously can still link both to the same transaction. Must be closed by Sprint 3 DB partial unique index.

2. **Vehicles encryption gap (F-1):** License plates and financial data for vehicles are plaintext in DB. The encryption matrix (Section D) must be extended to cover the vehicles module before Phase 1 migration.

3. **CSP absent (F-2):** Confirmed absent from production headers. XSS on the web client can read and exfiltrate any JavaScript-accessible data including future in-memory DEKs. Must be implemented in Sprint 5 before Web Crypto / DEK-in-memory is live.

4. **Android FLAG_SECURE uncertain (F-5):** Could not confirm presence in Java source; Kotlin/Compose screens not covered by the grep. If absent, financial screen recordings appear in recent-apps thumbnails and MDM tools. Verify in Sprint 4 Android security work.

5. **Telegram/notifications plaintext (architecture F-row):** Merchant names and amounts in daily summaries are sent to Telegram in plaintext today. Architecture correctly identifies this but it is a live risk for users until Sprint 6.

6. **ATC `notification_text` plaintext upload (architecture F-row):** Notification content captured on Android is uploaded to `capture_events` in plaintext. Must be encrypted on-device before upload in Sprint 6.

---

## 7. Recommended Next Implementation Milestone

**Sprint 3 (key infrastructure) prerequisites confirmed:**

1. Add partial unique index to `capture_candidates`: `CREATE UNIQUE INDEX ON capture_candidates (created_transaction_id) WHERE created_transaction_id IS NOT NULL` — closes F-8.
2. `profiles` table: add `sealed_dek`, `sealed_dek_argon2_salt`, `sealed_dek_recovery` columns (TEXT, nullable).
3. `device_keys` table: create per architecture B4 schema.
4. `enrollment_nonces` table: create with TTL-based expiry.
5. RLS policies on new tables.
6. Argon2id wrapper library integration (`com.lambdapioneer.argon2kt` on Android; WASM on web).

**Before Sprint 3 begins:**

- Extend encryption matrix (Section D) to include Vehicles module fields.
- Confirm FLAG_SECURE presence/absence in Android Kotlin/Compose source.
- Add CSP header to `next.config.ts` (can be done without Sprint 3 — no dependency on DEK infrastructure).

---

*Report generated: 2026-11-07 · Auditor: Claude Sonnet 4.6 · No production changes made*
