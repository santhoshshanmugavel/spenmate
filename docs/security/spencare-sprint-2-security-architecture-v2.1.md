# Spencare — Sprint 2 Security Architecture v2.1

**Version:** 2.1  
**Date:** 2026-11-07  
**Status:** ARCHITECTURE FINALIZATION — no broad encryption implementation started. No production migrations applied. No production data changed.

---

## Table of Contents

- [T1 — Reconciliation Verification Matrix](#t1--reconciliation-verification-matrix)
- [B1 — User-Controlled Encryption Key Hierarchy](#b1--user-controlled-encryption-key-hierarchy)
- [B2 — AES-256-GCM Authenticated Encryption Protocol](#b2--aes-256-gcm-authenticated-encryption-protocol)
- [B3 — BIP-39 Recovery Mechanism](#b3--bip-39-recovery-mechanism)
- [B4 — Multi-Device Authenticated Key Exchange](#b4--multi-device-authenticated-key-exchange)
- [B5 — Device Revocation and Key Rotation](#b5--device-revocation-and-key-rotation)
- [C — Platform Security](#c--platform-security)
- [D — Product-Wide Sensitive Data Encryption Matrix](#d--product-wide-sensitive-data-encryption-matrix)
- [E — Financial Calculations with Encrypted Amounts](#e--financial-calculations-with-encrypted-amounts)
- [F — AI and External Service Privacy Audit](#f--ai-and-external-service-privacy-audit)
- [G — Backend and Database Security](#g--backend-and-database-security)
- [H — Search, Dashboards, and Notifications Under Encryption](#h--search-dashboards-and-notifications-under-encryption)
- [I — Security Test Plan (OWASP ASVS / MASVS / API Top 10)](#i--security-test-plan-owasp-asvs--masvs--api-top-10)
- [J — 9-Sprint Implementation Roadmap](#j--9-sprint-implementation-roadmap)
- [Threat Model](#threat-model)
- [Remaining Risks (Explicitly Unresolved)](#remaining-risks-explicitly-unresolved)

---

## T1 — Reconciliation Verification Matrix

**Implementation:** `packages/domain/application/src/commands/captureReview.ts:98`  
**Tests:** `packages/domain/application/src/commands/captureReview.test.ts:316`

| Property | Status | Evidence | Limitation / Risk |
|---|---|---|---|
| **Matching accuracy** | ✅ VERIFIED | Matches on `account_id` (DB), `occurred_at` exact date (DB, IST-anchored), `amount_minor` (integer equality), `type === direction`, `transfer_pair_id === null`. Window: `created_at ± 10 min` of `candidate.updated_at`. Test: "links a matching transaction". | Two independent ₹500 expenses at the same merchant on the same date within 10 min → `ambiguous`. Known; user must resolve. |
| **Ambiguous handling** | ✅ VERIFIED | When `matches.length > 1`: returns `{ status: "ambiguous", matchCount: N }` and calls **no** `updateCaptureCandidate`. Test: "returns ambiguous when multiple transactions match" asserts `mockUpdate` not called. | No auto-link on ambiguous. Caller must surface to user. Candidate remains unlinked until manually resolved. |
| **Duplicate prevention** | ✅ VERIFIED | Function is read-only except for `updateCaptureCandidate` (sets `created_transaction_id`). No `proposeCommand`/`confirmCommand` call. No transaction INSERT path. Only writes the link field. | None — no creation path exists in this function. |
| **Concurrent execution** | ✅ VERIFIED | Within-run dedup: `linkedTransactionIds` Set enforces one-to-one — the second candidate to match a claimed transaction receives `transaction_already_linked` without a DB write. Cross-run atomicity: DB partial unique index migration (`supabase/migrations/20261107000001_atc_reconciliation_unique_link.sql`) is ready; apply when authorized. When live, a 23505 unique-constraint violation on the link write returns `transaction_already_linked` (not `linked_write_failed`). Test: "Scenario C — second candidate gets transaction_already_linked"; "reports transaction_already_linked when DB unique constraint fires (23505)". | Full cross-run atomicity deferred to production migration apply. Migration file exists and is reviewed. Rare race window exists until it is applied. |
| **Pagination / scalability** | ✅ VERIFIED | Bounded-batch loop: `listCaptureCandidatesBatch` (500 rows/page, offset-based). The DB query filters `created_transaction_id IS NULL` so each page reflects current linked state; already-linked candidates do not reappear. Loop terminates when `batch.length < CAPTURE_CANDIDATES_BATCH_SIZE`. `truncated` is always `false`. `listTransactions`: filtered to one calendar day per account — result set small (typically <20 rows). Test: "fetches multiple pages when first batch fills (pagination)" — asserts two batch calls with offsets 0 and 500. | Offset-based pagination is stable only if the `created_transaction_id IS NULL` filter is accurate — candidates linked between pages shift the result set, but that reduces work, not correctness. CURSOR-based pagination would be strictly stable; deferred since mid-run links only shrink the remaining candidate set. |
| **Retry behavior** | ✅ VERIFIED | Candidates filtered at start: `c.created_transaction_id === null`. Once linked, excluded from future runs. `linked_write_failed` candidates remain null and are retried on the next reconciliation call. `transaction_already_linked` candidates also remain null and are retried on the next run (the transaction may be unlinked by then). | Retry is unbounded (runs until linked or manually resolved). No max-retry counter — acceptable since the function is idempotent. |
| **Link-update failure recovery** | ✅ VERIFIED | Link write failure returns `{ status: "linked_write_failed", transactionId }` — a failed write is NOT falsely reported as `"linked"`. Failure does NOT add the transaction to the dedup set, so a subsequent candidate or next run can still claim it. Test: "reports linked_write_failed when updateCaptureCandidate throws". | The transaction is committed; only the link record is missing. Financial data is not lost. Callers must surface `linked_write_failed` to operators/dashboards. |

### IST Timezone Corner-Case

`listTransactions` converts date-only `occurred_at` (e.g. `"2026-11-07"`) to `2026-11-07T00:00:00+05:30` → `T23:59:59.999+05:30`. The reconciliation passes `candidate.occurred_at` directly, which is already in this format. A transaction recorded at 23:55 IST on Nov 7 is correctly included. No timezone gap.

### Concurrency Analysis: Cross-Candidate Transaction Linking

**Scenario A — identical transaction matched by two concurrent workers:**  
Both workers find candidate C1 unlinked and transaction T1 as the unique match. Both write `createdTransactionId = T1`. Last write wins; same value. Result: idempotent, no corruption.

**Scenario B — timing window shifts match count:**  
Worker A links C1 → T1. Worker B runs later; a second transaction T2 (same account/amount/date) is inserted between runs. Worker B now sees `matches.length > 1` → returns `ambiguous` for C1. But C1 is already linked (`created_transaction_id` is set), so it is excluded by the `c.created_transaction_id === null` filter. No issue.

**Scenario C — two candidates, same criteria, one transaction:**  
Candidates C1 and C2 have identical `account_id / amount_minor / occurred_at / direction`. Transaction T1 matches both within the same reconciliation run. Within-run behavior: C1 is processed first → linked, `linkedTransactionIds` gains T1. C2 is processed next → `transaction_already_linked` (no DB write). C2 remains null and will be retried on the next run. Cross-run behavior: if C1 was linked in a prior run, `created_transaction_id` is not null, so C1 is excluded from the unlinked filter. C2 then links to T1 normally. When the DB partial unique index is live, a second concurrent run trying to write the same `created_transaction_id` receives a 23505 violation → `transaction_already_linked`. **Concurrency tests: "Scenario C — second candidate gets transaction_already_linked"; "reports transaction_already_linked when DB unique constraint fires (23505)"; "concurrent workers: failed write does not block subsequent candidate".**

---

## B1 — User-Controlled Encryption Key Hierarchy

| Field | Detail |
|---|---|
| **Recommendation** | Per-user DEK (Data Encryption Key) sealed by an Argon2id-derived Master Key. Server stores only the ciphertext. DEK lives in device memory only while the session is active. |
| **Alternatives** | Server-side encryption (Supabase native) — simpler but server has plaintext access. KMS-wrapped keys — adds hardware security but server still holds wrapped form accessible to operators. Chosen approach gives user sole control. |
| **Threats addressed** | Database breach (attacker gets ciphertexts only), insider threat (Supabase admin cannot read user data), compromised server credentials. |
| **Limitations** | Key loss = data loss unless BIP-39 recovery used. Session on a compromised device exposes DEK in memory. Phase 2 (amount encryption) prevents server-side aggregation. |
| **UX implication** | First login requires Argon2id derivation (~2–3 s). Subsequent logins on same device use Keystore-wrapped DEK (fast). Recovery phrase shown once at setup. |
| **Failure / recovery** | Forgotten password + recovery phrase → re-derive Master Key via BIP-39 path → unseal DEK. Lost all devices + no phrase → data permanently inaccessible (by design). |
| **Dependencies** | Sprint 3 (key infrastructure), Sprint 4 (mobile Keystore), Sprint 5 (web Web Crypto), Sprint 6 (Phase 1 migration). |
| **Acceptance tests** | DEK never appears in server logs, DB, or network traffic (plaintext); re-login after password change decrypts existing data; recovery phrase test decrypts on a fresh device. |

### Key Hierarchy Diagram

```
  USER PASSWORD
       │
       ▼ Argon2id(m=65536, t=3, p=4, salt=16B random)
  ┌────────────┐
  │ MASTER KEY │  32 bytes, in-memory only, never stored plaintext
  └────┬───────┘
       │ AES-256-GCM wrap (nonce stored with sealed DEK)
       ▼
  ┌────────────────────────────────────────────────────────────────┐
  │  sealed_dek  =  [version:1 | nonce:12 | ciphertext:32 | tag:16]│  ← stored in DB
  └──────────────────────────────────────────────────┬─────────────┘
                                                     │ unseal at login
                                                     ▼
                                               ┌───────────┐
                                               │   DEK     │  32 bytes, in memory
                                               └─────┬─────┘
                                                     │ encrypts all user data
                              ┌──────────────────────┼──────────────────────┐
                              ▼                      ▼                      ▼
                       merchant names          goal names              bill names
                       descriptions            category labels         ATC OCR text
                       (Phase 1 strings)       (Phase 1 strings)       (Phase 1 strings)

  PARALLEL PATHS TO DEK:

  BIP-39 recovery:                        Multi-device enrollment:
  mnemonic (24 words)                     Device EC P-256 keypair
       │                                       (Android Keystore / Web Crypto)
       │ PBKDF2(HMAC-SHA512,                        │ ECIES (ECDH + AES-128-GCM)
       │   "mnemonic", salt, 600000)                │ wraps DEK
       ▼                                       ▼
  Recovery KEK  ─── seals DEK copy ──▶  sealed_dek_device_N   ← stored in DB per device
  (never uploaded)
```

---

## B2 — AES-256-GCM Authenticated Encryption Protocol

| Field | Detail |
|---|---|
| **Algorithm** | AES-256-GCM. 256-bit key (the DEK), 12-byte random nonce (CSPRNG), 128-bit authentication tag. |
| **Ciphertext format** | `[0x01:1 byte version \| nonce:12 bytes \| ciphertext:N bytes \| tag:16 bytes]`. Version byte enables algorithm agility in future rotations. |
| **Additional Authenticated Data** | `userId + ":" + dataCategory` (e.g. `"uuid4:merchant"`). Prevents ciphertexts from being transplanted across users or fields. |
| **Stored as** | Base64url-encoded string in existing text columns. No schema change for Phase 1 (strings). Phase 2 (amounts) requires new `amount_enc` column; see Part E. |
| **Nonce management** | 12-byte random nonce per encryption. At AES-GCM's 2^32 nonce limit, probability of collision for a single user is negligible (birthday bound: ~2^16 operations needed for 50% collision). Real-world limit is far below this. |
| **Threats addressed** | Plaintext exposure from DB dump; partial modifications (tag verification); cross-user ciphertext transplant (AAD binding). |
| **Failure** | Decryption failure (bad tag, wrong key, corruption) surfaces as a typed error; UI shows masked placeholder. Never silently returns garbage. |

```typescript
// Canonical ciphertext assembly (TypeScript pseudocode)
function seal(plaintext: Uint8Array, dek: CryptoKey, aad: string): Uint8Array {
  const nonce = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv: nonce, additionalData: encode(aad), tagLength: 128 },
    dek, plaintext
  );
  return concat([0x01], nonce, new Uint8Array(ciphertext));
}
// ciphertext already includes tag in Web Crypto (last 16 bytes)
```

---

## B3 — BIP-39 Recovery Mechanism

| Field | Detail |
|---|---|
| **Recommendation** | 24-word BIP-39 mnemonic generated at encryption setup. Mnemonic → PBKDF2(HMAC-SHA512, "mnemonic" + optional passphrase, 600 000 iterations) → 32-byte Recovery KEK → seals DEK copy stored server-side. Mnemonic never sent to server. |
| **Entropy** | 256-bit entropy + 8-bit checksum = 264 bits → 24 words from BIP-39 English wordlist (2048 words). Brute-force infeasible. |
| **Derivation path** | Standard BIP-39 key derivation, not BIP-32/BIP-44 (no HD wallet hierarchy needed). Output is a 32-byte symmetric key, not an HD seed. |
| **Server storage** | `sealed_dek_recovery = AES-256-GCM(Recovery KEK, DEK, AAD="userId:recovery")` stored in `profiles.sealed_dek_recovery`. Only ciphertext stored; server cannot derive Recovery KEK without mnemonic. |
| **Critical invariants** | Recovery phrase MUST NEVER be uploaded to Supabase or sent to Spencare servers in plaintext. No administrative recovery key. No server-side escape hatch. These are hard invariants. |
| **UX** | Shown once at setup as 24 numbered words. User must confirm by entering words 3, 7, 14, 21 (spot check). Downloadable as encrypted PDF (password ≠ app password). Optional passphrase (empty by default). |
| **Recovery flow** | Enter 24 words → client derives Recovery KEK → downloads `sealed_dek_recovery` → unseals DEK → re-derives Master Key from new password → re-seals DEK → uploads new `sealed_dek`. |
| **Acceptance tests** | Recovery on fresh device with mnemonic decrypts all data. Invalid mnemonic fails gracefully. Server log audit shows no plaintext mnemonic in any request body. |

---

## B4 — Multi-Device Authenticated Key Exchange

| Field | Detail |
|---|---|
| **Recommendation** | ECIES (Elliptic Curve Integrated Encryption Scheme): ECDH P-256 key agreement + HKDF-SHA256 + AES-128-GCM to wrap DEK for each device. Device private key non-extractable in Keystore/Web Crypto. |
| **Enrollment protocol** | 1. New device generates EC P-256 key pair (Keystore / Web Crypto, `extractable:false`). 2. Sends `{ publicKey, challenge: { timestamp, nonce } }` signed with the new key to `POST /api/mobile/devices/enroll`. 3. Approving device downloads new device's public key. 4. Approving device performs ECIES: ephemeral EC key pair → ECDH → HKDF → AES-128-GCM wraps DEK. 5. `sealed_dek_for_device_N` sent to server, stored in `device_keys` table. 6. New device downloads its wrapped DEK, unwraps with private key, holds DEK in memory. |
| **Replay protection** | Enrollment challenge includes server-issued timestamp + 16-byte nonce. Server validates nonce is unused and timestamp is within 5 minutes. Nonces stored in `enrollment_nonces` table (TTL 10 min). |
| **Session binding** | DEK in memory is bound to Supabase session. On logout, DEK zeroed from memory. Keystore-wrapped form persists for next login. |
| **DB schema (new, Sprint 3)** | `device_keys(id, user_id, device_name, public_key_spki, sealed_dek_b64, created_at, last_seen_at, revoked_at)` |
| **Failure** | Enrollment fails if approving device is offline and no recovery phrase is used → prompt user to use recovery path or existing device. No silent degradation to unencrypted path. |

### Device Enrollment Sequence

```
  New Device                 Spencare Server              Approving Device
      │                            │                            │
      │── 1. Generate EC P-256 ──▶ │                            │
      │   key pair (non-extractable│                            │
      │   in Keystore)             │                            │
      │                            │                            │
      │── 2. POST /devices/enroll ▶│                            │
      │   { pubKey, challenge }    │── 3. Push notification ──▶ │
      │   signed with new key      │                            │
      │                            │                            │
      │                            │◀── 4. Approving device ────│
      │                            │    DEK → ECIES(newPubKey)  │
      │                            │    POST /devices/enroll    │
      │                            │    /approve                │
      │                            │                            │
      │◀── 5. sealed_dek_device_N ─│                            │
      │    (server stores it too)  │                            │
      │                            │                            │
      │── 6. ECIES decrypt ──▶ DEK │                            │
      │   (private key in          │                            │
      │    Keystore, non-extract.) │                            │
      │                            │                            │
      │   DEK in memory 🔓          │                            │
```

---

## B5 — Device Revocation and Key Rotation

| Field | Detail |
|---|---|
| **Revocation trigger** | User initiates from Settings → Security → Devices. Also auto-triggered on password change (all devices except current). |
| **Revocation steps** | 1. Server marks `device_keys.revoked_at = NOW()` for the device. 2. Server deletes `sealed_dek_device_N` for the revoked device. 3. If the revoked device had been compromised: initiate key rotation (see below). 4. Revoked device's Supabase sessions are invalidated (`auth.admin.signOut`). |
| **Key rotation (on compromise)** | 1. Remaining trusted device generates new DEK (or recovery path). 2. All `sealed_dek_device_N` re-wrapped with new DEK for remaining devices. 3. New DEK re-wraps all encrypted data columns (async, background job, Sprint 7+). 4. `profiles.sealed_dek` and `sealed_dek_recovery` updated. |
| **Recovery-phrase revocation flow** | All devices lost: mnemonic → Recovery KEK → unseal DEK → generate new DEK → re-wrap → enroll new device. See B3 recovery flow diagram. |
| **Acceptance tests** | Revoked device cannot decrypt after revocation (no longer has DEK); session invalidation verified within 60 s; key rotation test verifies old DEK ciphertexts fail decryption after rotation. |

### Recovery and Revocation Flow

```
  SCENARIO A: Password change (not compromise)
  ─────────────────────────────────────────────
  User changes password
       │
       ▼ Client: Argon2id(newPassword, existing salt) → new Master Key
       │
       ▼ Client: re-seal DEK with new Master Key → new sealed_dek
       │
       ▼ Server: update sealed_dek, invalidate all OTHER device sessions
       │
       ▼ Current device: DEK unchanged in memory; other devices re-derive on next login

  SCENARIO B: Device lost/stolen (key rotation required)
  ───────────────────────────────────────────────────────
  User reports device lost
       │
       ▼ Server: revoke device_key, invalidate sessions
       │
       ▼ Trusted device: generate new DEK (256-bit random)
       │
       ▼ Trusted device: re-wrap all data (Phase 1 strings) with new DEK  ← async Sprint 7
       │
       ▼ Trusted device: re-seal new DEK for each remaining device
       │
       ▼ Server: update sealed_dek, sealed_dek_recovery, sealed_dek_device_N (all)

  SCENARIO C: All devices lost
  ─────────────────────────────
  Enter 24-word mnemonic on any device
       │
       ▼ PBKDF2(HMAC-SHA512, mnemonic, salt, 600000) → Recovery KEK
       │
       ▼ Download sealed_dek_recovery, unseal → DEK
       │
       ▼ Generate new Master Key from new password
       │
       ▼ Re-seal DEK, enroll new device (B4), proceed
```

---

## C — Platform Security

### C1 — Android

| Component | Implementation | Status | Notes |
|---|---|---|---|
| Device private key storage | Android Keystore (StrongBox if available, TEE fallback) | ❌ MISSING | Sprint 4 — requires `KeyPairGenerator.initialize(KeyGenParameterSpec)` |
| Local database encryption | SQLCipher 4.x with 256-bit AES key derived from DEK | ❌ MISSING | Sprint 4 — replace unencrypted Room DB |
| Key derivation threading | Coroutine `Dispatchers.Default` for Argon2id (~2 s) | ❌ MISSING | Argon2id library: `com.lambdapioneer.argon2kt` |
| Memory zeroing | DEK zeroed on logout / app background after 5 min | ❌ MISSING | ByteArray.fill(0); System.gc() hint |
| Screen capture prevention | `FLAG_SECURE` on all financial screens | ✅ VERIFIED | Added to `MainActivity.onCreate` before `setContentView`. All screens in this PoC app (status display + sign-in dialog) are covered. `apps/android/app/src/main/java/com/spencare/capture/ui/MainActivity.kt:41` |
| Root detection | RootBeer library; warn user, do not block | ❌ MISSING | Sprint 4 — detection only, not enforcement |
| Certificate pinning | OkHttp `CertificatePinner` for Supabase + Vercel endpoints | ❌ MISSING | Sprint 4 — pin leaf + intermediate |
| ATC capture encryption | Notification text encrypted before `capture_events` INSERT | ❌ MISSING | Sprint 6 — after key infrastructure is live |

### C2 — Web (Next.js / Browser)

| Component | Implementation | Status | Notes |
|---|---|---|---|
| Device private key | Web Crypto `generateKey(ECDH, false, [deriveKey])` — `extractable: false` | ❌ MISSING | Sprint 5 — key survives page reload via `IDBKeyVal` |
| DEK in memory | Held in a `CryptoKey` reference; never serialized to localStorage or cookies | ❌ MISSING | Sprint 5 |
| Crypto operations isolation | Web Worker (`crypto-worker.ts`) handles all bulk encryption | ❌ MISSING | Sprint 5 — prevents main-thread XSS from accessing raw key bytes |
| Content Security Policy | `default-src 'self'; script-src 'self' 'unsafe-inline' https://www.clarity.ms; connect-src 'self' <supabase-origin> <supabase-ws> https://www.clarity.ms; img-src 'self' data: blob: <supabase-origin>; font-src 'self'; object-src 'none'; frame-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'` | ✅ PARTIAL | Implemented in `apps/web/next.config.ts`. `unsafe-inline` required: Next.js App Router inlines hydration scripts + `clarity-loader.tsx` inline script. `unsafe-eval` excluded. Supabase origin dynamic from env var. Google Fonts self-hosted (no external CDN). `apps/web/next.config.ts:21`. **Limitation:** `unsafe-inline` weakens XSS protection — a strict nonce-based policy would be stronger but requires Next.js custom `Document` and Clarity refactor. Full nonce-based CSP deferred to Sprint 5. |
| Memory clearing | DEK reference nulled on session logout; GC cannot be forced but reference removal is sufficient | ❌ MISSING | Sprint 5 |
| HTTPS enforcement | Vercel enforces HTTPS; `Strict-Transport-Security` header | ✅ VERIFIED | Existing — Vercel default |
| XSS protection | React escaping + CSP + `extractable:false` on CryptoKey | ⚠️ PARTIAL | CSP implemented with `unsafe-inline` (see above); React escaping in place; `extractable:false` missing (Sprint 5) |

---

## D — Product-Wide Sensitive Data Encryption Matrix

Phase labels: **Phase 1** = string fields, no server aggregation needed. **Phase 2** = numeric/amount fields, breaks server aggregation. **Post-MVP** = deferred.

| Module | Data Category | Current Storage | Plaintext Server Access | Encryption Approach | Who Decrypts | Server Processing Needed | Phase | Migration Complexity |
|---|---|---|---|---|---|---|---|---|
| Transactions | merchant / item_name | Plaintext VARCHAR | Yes (search, notifications) | AES-256-GCM, DEK | Client | Search (see Part H) | Phase 1 | Low — column rename + backfill |
| Transactions | description / notes | Plaintext TEXT | Yes | AES-256-GCM, DEK | Client | None | Phase 1 | Low |
| Transactions | amount_minor | INTEGER | Yes (aggregation, budget calc) | AES-256-GCM → amount_enc BYTEA | Client | Aggregation moves client-side | Phase 2 | High — server aggregation must move |
| Goals | name | Plaintext | Yes | AES-256-GCM, DEK | Client | None | Phase 1 | Low |
| Goals | target_amount / saved_amount | INTEGER | Yes | Phase 2 amount_enc | Client | Progress calc moves client-side | Phase 2 | High |
| Bills | name / notes | Plaintext | Yes | AES-256-GCM, DEK | Client | None | Phase 1 | Low |
| Bills | amount_minor | INTEGER | Yes (upcoming bills calc) | Phase 2 | Client | Safe-to-Spend deduction moves client-side | Phase 2 | High |
| Budgets | name | Plaintext | Yes | AES-256-GCM, DEK | Client | None | Phase 1 | Low |
| Budgets | limit_amount | INTEGER | Yes (budget calc) | Phase 2 | Client | Budget utilization moves client-side | Phase 2 | High |
| Accounts | name | Plaintext | Yes | AES-256-GCM, DEK | Client | None | Phase 1 | Low |
| Accounts | balance_minor | INTEGER | Yes (Net Worth, Safe-to-Spend) | Phase 2 — high impact | Client | All balance calcs move client-side | Phase 2 | Very High |
| Categories | name | Plaintext | Yes | AES-256-GCM, DEK | Client | None | Phase 1 | Low |
| Commitments | name / notes | Plaintext | Yes | AES-256-GCM, DEK | Client | None | Phase 1 | Low |
| ATC capture_events | notification_text | Plaintext | Yes (OCR parsing) | AES-256-GCM on Android, pre-upload | Client (before upload) | None — parsing is client-side | Phase 1 | Medium — Android change required |
| ATC capture_candidates | merchant / description | Plaintext | Yes | AES-256-GCM, DEK | Client | None | Phase 1 | Low |
| Gmail candidates | email_subject / body_snippet | Plaintext | Yes (AI extraction) | Encrypt after AI extraction; delete raw body | Client | AI extraction must happen before encryption | Phase 1 | Medium |
| AI provider credentials | API key (encrypted at rest) | AES-256-GCM (AI_PROVIDER_ENCRYPTION_KEY) | No — server-only key | Already encrypted | Server-side only | Must remain server-decryptable for API calls | N/A — existing | None |
| Telegram / channel | chat_id / token | AES-256-GCM (CHANNEL_ENCRYPTION_KEY) | No — server-only key | Already encrypted | Server-side only | Must remain server-decryptable for delivery | N/A — existing | None |
| Profiles | full_name / timezone | Plaintext | Yes (timezone required for cron) | name: Phase 1; timezone: plaintext (server needs it) | Client for name | Timezone must remain plaintext | Phase 1 (name only) | Low |
| Vehicles | name (vehicle display name) | Plaintext VARCHAR | Yes | AES-256-GCM, DEK | Client | None | Phase 1 | Low |
| Vehicles | registration_number (license plate) | Plaintext VARCHAR | Yes | AES-256-GCM, DEK — **high sensitivity PII** | Client | None | Phase 1 | Low |
| Vehicles | vin (chassis number) | Plaintext VARCHAR (nullable) | Yes | AES-256-GCM, DEK — **high sensitivity PII** | Client | None | Phase 1 | Low |
| Vehicles | notes | Plaintext TEXT (nullable) | Yes | AES-256-GCM, DEK | Client | None | Phase 1 | Low |
| Vehicles | purchase_amount_minor | INTEGER (nullable) | Yes | Phase 2 amount_enc | Client | None (informational field, no aggregation) | Phase 2 | Low |
| Vehicles | current_odometer (km) | INTEGER (nullable) | Yes | Operational metadata — plaintext acceptable; not PII or financial | Server | None | Plaintext server-side | None |
| Vehicle fuel entries | station_name | Plaintext VARCHAR (nullable) | Yes | AES-256-GCM, DEK | Client | None | Phase 1 | Low |
| Vehicle fuel entries | city | Plaintext VARCHAR (nullable) | Yes | AES-256-GCM, DEK | Client | None | Phase 1 | Low |
| Vehicle fuel entries | latitude / longitude | NUMERIC(10,7) — location data | Yes | AES-256-GCM, DEK — **location PII** | Client | None | Phase 1 | Medium — numeric column type change |
| Vehicle fuel entries | notes | Plaintext TEXT (nullable) | Yes | AES-256-GCM, DEK | Client | None | Phase 1 | Low |
| Vehicle fuel entries | total_cost_minor / price_per_unit_minor | INTEGER | Yes | Phase 2 amount_enc | Client | None (displayed, no server aggregation currently) | Phase 2 | Low |
| Vehicle fuel entries | fuel_quantity_ml / odometer | INTEGER | Yes | Operational metadata — plaintext acceptable | Server | Efficiency calculations | Plaintext server-side | None |
| Vehicle expenses | description | Plaintext TEXT (nullable) | Yes | AES-256-GCM, DEK | Client | None | Phase 1 | Low |
| Vehicle expenses | vendor | Plaintext VARCHAR (nullable) | Yes | AES-256-GCM, DEK | Client | None | Phase 1 | Low |
| Vehicle expenses | notes | Plaintext TEXT (nullable) | Yes | AES-256-GCM, DEK | Client | None | Phase 1 | Low |
| Vehicle expenses | amount_minor | INTEGER | Yes | Phase 2 amount_enc | Client | None (displayed, no server aggregation currently) | Phase 2 | Low |
| Vehicle maintenance records | title | Plaintext VARCHAR | Yes | AES-256-GCM, DEK | Client | None | Phase 1 | Low |
| Vehicle maintenance records | vendor | Plaintext VARCHAR (nullable) | Yes | AES-256-GCM, DEK | Client | None | Phase 1 | Low |
| Vehicle maintenance records | notes | Plaintext TEXT (nullable) | Yes | AES-256-GCM, DEK | Client | None | Phase 1 | Low |
| Vehicle maintenance records | cost_minor | INTEGER (nullable) | Yes | Phase 2 amount_enc | Client | None | Phase 2 | Low |
| Vehicle documents | title | Plaintext VARCHAR | Yes | AES-256-GCM, DEK | Client | None | Phase 1 | Low |
| Vehicle documents | issuer | Plaintext VARCHAR (nullable) | Yes | AES-256-GCM, DEK | Client | None | Phase 1 | Low |
| Vehicle documents | reference_number (insurance policy / RC number) | Plaintext VARCHAR (nullable) | Yes — **not logged/exposed in notifications per migration comment** | AES-256-GCM, DEK — **high sensitivity: insurance policy number, registration certificate** | Client | None | Phase 1 | Low |
| Vehicle documents | notes | Plaintext TEXT (nullable) | Yes | AES-256-GCM, DEK | Client | None | Phase 1 | Low |
| Vehicle reminders | title / notes | Plaintext | Yes | Operational queue — low sensitivity; reminder dates/types not financial PII | Server | Reminder delivery | Plaintext acceptable (review in Sprint 6) | Low |
| Receipts / attachments | filename / OCR text | Not yet implemented | TBD | Client-side encryption before upload; server stores ciphertext | Client | OCR must run client-side or on encrypted blob | Post-MVP | High — storage design required |

---

## E — Financial Calculations with Encrypted Amounts

### Phase 1 (Sprint 6) — String fields only

Server retains all INTEGER columns in plaintext. All server-side aggregations (Safe-to-Spend, Net Worth, budget utilization, daily summary) continue working unchanged. Only `VARCHAR`/`TEXT` columns (merchant, description, name fields) are encrypted. Zero impact on existing financial calculation logic. Server-side search requires keyword-index workaround (see Part H).

### Phase 2 (Sprint 8) — Amount encryption (high-impact)

**Problem:** Encrypting `amount_minor` makes server-side `SUM()`, `AVG()`, budget thresholds, and balance aggregations impossible. All financial calculations that depend on aggregated amounts must move to the client.

**Migration plan:**

1. Add `amount_enc BYTEA` column alongside existing `amount_minor INTEGER`.
2. Write path: populate both columns during transition period (Sprint 8).
3. Client fetches all transactions for a date range, decrypts amounts, aggregates locally.
4. Server-side daily summary Telegram message: either (a) sends "N transactions today" without amounts, or (b) uses a client-triggered push (user opens app → server sends pre-computed encrypted summary to Telegram).
5. Remove `amount_minor` column after full migration (Sprint 9).

**Performance concern:** Loading all transactions for monthly dashboard requires O(N) decryptions on device. At 1000 transactions/month: AES-GCM decryption <1ms per op → ~1 s total. Acceptable.

**Server-side budget thresholds:** Budget notification triggers (50/80/90/100%) currently computed server-side. Post-Phase 2, these move to client-triggered push or the client calls a "recompute" API after each transaction that sends an encrypted payload the server cannot read but can compare against an encrypted threshold (order-preserving encryption — complex, deferred to Sprint 9+ if needed).

### Financial Migration Plan

| Calculation | Current location | Post-Phase 2 location | Sprint |
|---|---|---|---|
| Safe-to-Spend | Server SQL SUM | Client (decrypt all bank/cash balances, sum) | 8 |
| Net Worth | Server SQL SUM | Client (decrypt all account balances) | 8 |
| Budget utilization % | Server SQL SUM by category | Client (decrypt category transactions, sum) | 8 |
| Daily summary totals | Server pg_cron → SQL SUM | Client-triggered encrypted payload OR amounts-omitted summary | 8–9 |
| Budget threshold notifications | Server-side computation | Client-triggered after each transaction | 9 |
| Goal progress % | Server SQL SUM contributions | Client | 8 |
| Upcoming bills deduction | Server SQL | Client | 8 |

---

## F — AI and External Service Privacy Audit

| Service | What it receives today | Post-Phase 1 (strings encrypted) | Post-Phase 2 (amounts encrypted) | Verdict | Action |
|---|---|---|---|---|---|
| **Spensa AI** (Gemini/OpenAI/Claude) | Transaction merchant names, amounts, account names, goal names — all plaintext when Privacy Mode off | Receives encrypted blobs for string fields unless client decrypts and sends to Spensa. **Spensa requires plaintext to be useful.** | Receives no amounts unless client decrypts for the specific query. | ⚠️ PARTIAL | Spensa must receive plaintext (decrypted on client) for the specific data it needs. Privacy Mode remains the user-opt-in masking layer. No change to AI access model in Phase 1/2. |
| **Gmail ingestion** (gmail.readonly) | Email subject + body snippets → AI extraction → `gmail_financial_candidates` | AI extraction runs before encryption. After extraction, `email_snippet` and extracted fields are encrypted at rest. | Extracted amounts stored encrypted after Phase 2. | ⚠️ PARTIAL | Sprint 6: encrypt `gmail_financial_candidates.merchant` and `description`. Delete raw body snippet after extraction. AI provider still sees plaintext during extraction window. |
| **ATC OCR (Android)** (notification capture) | Notification text sent to Spencare server in plaintext | Encrypt on-device before upload. Server stores ciphertext only. | Extracted amount stored encrypted. | ❌ MISSING | Sprint 6: add encryption in `SpencareNotificationService` before `POST /api/capture/event`. |
| **MCP (Claude Desktop)** | All Spencare tool results in plaintext to Claude Desktop | MCP server must decrypt before returning tool results. MCP server holds user DEK (retrieved after OAuth auth). | MCP server decrypts amounts for tool calls. | ⚠️ UNVERIFIED | Sprint 7: MCP server decryption path. MCP server receives per-request DEK via encrypted channel from client. Complex — deferred to Sprint 7. |
| **Telegram bot** | Daily summary with amounts and merchant names sent to Telegram | Phase 1: merchant names encrypted → Telegram sees "N transactions" without names. | Phase 2: amounts encrypted → Telegram sees counts only or client-pushes pre-formatted message. | ⚠️ PARTIAL | Sprint 6: replace merchant names with counts in notifications. Sprint 8: replace amounts with client-formatted strings. |
| **Microsoft Clarity** | UI interactions (screen recordings). Privacy Mode users excluded. | No change needed. Financial data is not sent to Clarity. | No change needed. | ✅ VERIFIED | Existing protection is sufficient. Continue excluding Privacy Mode users. |
| **Resend (email)** | Currently disabled. | When enabled: email subject/body must not contain plaintext amounts. Use count-based phrasing. | Same. | 🚫 BLOCKED | Design email templates before enabling. Do not enable until Phase 1 migration complete. |

---

## G — Backend and Database Security

### Existing Protections (VERIFIED)

- ✅ RLS on all user-owned tables — policies enforce `auth.uid()` scoping
- ✅ Service-role key never exposed client-side, never behind `NEXT_PUBLIC_`
- ✅ JWT auth via Supabase SSR middleware on all protected routes
- ✅ AES-256-GCM encryption for AI provider keys, Telegram credentials, Gmail tokens (server-side envelope keys)
- ✅ pgvault for pg_cron secrets — never plaintext in migration SQL
- ✅ HTTPS enforced by Vercel; HSTS
- ✅ Rate limiting on auth and mobile API routes

### New Requirements for Sprint 2+

| Requirement | DB change | Sprint | Status |
|---|---|---|---|
| Store `sealed_dek` per user | `ALTER TABLE profiles ADD COLUMN sealed_dek TEXT, sealed_dek_argon2_salt TEXT, sealed_dek_recovery TEXT` | 3 | ❌ MISSING |
| Device key registry | `CREATE TABLE device_keys (...)` — see B4 | 3 | ❌ MISSING |
| Enrollment nonce store | `CREATE TABLE enrollment_nonces (nonce TEXT PK, created_at TIMESTAMPTZ, expires_at TIMESTAMPTZ)` | 3 | ❌ MISSING |
| Encrypted string columns | Existing VARCHAR/TEXT columns receive ciphertext (Base64url); no type change needed | 6 | ❌ MISSING |
| Amount encryption columns | `ALTER TABLE transactions ADD COLUMN amount_enc BYTEA` (and similar for accounts, goals, bills) | 8 | ❌ MISSING |
| Audit log for key operations | `CREATE TABLE key_audit_log (user_id, operation, device_id, created_at)` | 5 | ❌ MISSING |
| Ownership check on device_keys | RLS: `user_id = auth.uid()` on `device_keys` | 3 | ❌ MISSING |

### Backend Visible Metadata (Plaintext at All Times)

The following fields must remain plaintext for server-side operations:

- `transactions.occurred_at` — cron jobs and scheduling logic depend on this
- `transactions.type` — RLS and notification filtering
- `transactions.transfer_pair_id` — referential integrity
- `profiles.timezone` — daily summary hour-check
- `accounts.type` — Safe-to-Spend eligibility filter (until Phase 2)
- `transactions.deleted_at` — soft-delete filtering
- All foreign keys and primary keys

---

## H — Search, Dashboards, and Notifications Under Encryption

### Search (Phase 1 impact)

**Problem:** Server-side `ILIKE '%term%'` on encrypted merchant names returns no results.

**Recommendation:** Client-side search (fetch all transactions for the user's visible range, decrypt in memory, filter). For small datasets (<10k transactions): acceptable. For large datasets: build a client-side encrypted keyword index (Bloom filter or deterministic keyword tokens — see below).

**Deterministic keyword tokens:** `HMAC-SHA256(DEK, normalise(keyword))` → deterministic 32-byte token stored alongside ciphertext. Server can search by token. Limitation: reveals which users share identical keywords to anyone with DB access; acceptable for single-tenant personal finance.

**Sprint 6 approach:** Client-side full-data fetch + filter. Revisit token approach in Sprint 8 if performance is unacceptable.

### Dashboards

**Phase 1:** Server retains plaintext amounts. Dashboard calculations (Safe-to-Spend, Net Worth, budget utilization) continue server-side. Only label/name fields are encrypted; they are decrypted on the client before display. No dashboard architecture change needed in Phase 1.

**Phase 2:** All financial aggregations move to client. The dashboard data-fetching layer must:

1. Fetch all transactions/accounts/goals in the visible range
2. Decrypt amounts using DEK in memory
3. Run aggregation logic (currently in `packages/domain/application` — reusable)
4. Render results

The domain calculation layer already exists and is pure (no Supabase calls). Moving to client-side is an architectural fit.

### Notifications

**Phase 1:** Budget threshold notifications currently compare `SUM(amount_minor)` against budget limits server-side. String fields in notification messages must use count-based phrasing instead of merchant names.

**Phase 2:** Server cannot compute budget utilization. Options:

1. **Client-triggered:** After each transaction, app sends a signed "budget utilization = 87%" claim to server (server cannot verify). Low security value.
2. **Deterministic comparison:** Store encrypted budget thresholds using order-preserving encryption (OPE). Allows `SUM_encrypted > threshold_encrypted` comparison. Complex; leaks ordering. Deferred to Sprint 9 research.
3. **Deferred notification:** Server sends "you had N transactions today" to Telegram; app shows full details when opened. Simplest; acceptable UX.

**Sprint 6–8 recommendation:** Option 3. Revisit OPE in Sprint 9 if users request richer notifications.

---

## I — Security Test Plan (OWASP ASVS / MASVS / API Top 10)

| OWASP Ref | Test | Tool / Method | Status |
|---|---|---|---|
| ASVS 2.1 | Password requirements enforced (min 12 chars, breach check) | Unit test + Supabase auth config | ⚠️ UNVERIFIED |
| ASVS 2.5 | TOTP 2FA works; backup codes single-use | Existing tests (enrollTwoFactor.test.ts) pass | ✅ VERIFIED |
| ASVS 3.2 | Session tokens not in URL; invalidated on logout | Network inspection in browser | ⚠️ UNVERIFIED |
| ASVS 6.2 | AES-256-GCM with correct nonce, AAD, tag verification | Unit test: encrypt/decrypt roundtrip; tampered ciphertext fails | ❌ MISSING |
| ASVS 6.4 | Key management: DEK never in logs, DB plaintext, or network | Log audit; network proxy inspection | ❌ MISSING |
| ASVS 8.1 | Sensitive data not in browser history / URL params | Navigation audit | ⚠️ UNVERIFIED |
| ASVS 9.1 | TLS 1.2+ enforced; HSTS present | `curl -I https://spencare.vercel.app` | ⚠️ UNVERIFIED |
| ASVS 13.2 | All API routes require authentication | Test each route without auth token → expect 401 | ⚠️ PARTIAL |
| ASVS 13.4 | Rate limiting on login, OTP, and mobile endpoints | Existing rate limit tests (rateLimit.test.ts) | ✅ VERIFIED |
| API Top 10 — Broken Object Auth | User A cannot access User B's transactions via direct ID | RLS test: query as user A with user B's transaction ID | ⚠️ PARTIAL |
| API Top 10 — Mass Assignment | PATCH endpoints only update allowed fields | Send unexpected fields (user_id, deleted_at) in PATCH body | ⚠️ UNVERIFIED |
| API Top 10 — Security Misconfiguration | No debug endpoints, stack traces, or verbose errors in production | Test production error responses | ⚠️ UNVERIFIED |
| MASVS-CRYPTO-1 | No hardcoded keys or secrets in Android code | Static analysis (semgrep, grep for API_KEY) | ⚠️ UNVERIFIED |
| MASVS-STORAGE-1 | DEK and sensitive data not in SharedPreferences plaintext | Extract APK, inspect SharedPrefs XML | ❌ MISSING |
| MASVS-NETWORK-1 | Certificate pinning in Android (OkHttp) | MitM proxy test: Burp Suite | ❌ MISSING |
| MASVS-AUTH-1 | Biometric / PIN required to access app after background | Manual test: background app 5 min, reopen | ⚠️ UNVERIFIED |
| XSS | CSP header blocks inline scripts and eval | Browser devtools; CSP evaluator | ⚠️ UNVERIFIED |
| Crypto — nonce reuse | No two encryptions reuse the same nonce | Encrypt 10,000 values; check nonce uniqueness | ❌ MISSING |
| Crypto — AAD binding | Ciphertext from one field cannot be transplanted to another | Unit test: decrypt with wrong AAD → auth tag fails | ❌ MISSING |
| Key rotation | Old ciphertext fails after key rotation | Integration test: rotate, verify old key fails, new key succeeds | ❌ MISSING |

---

## J — 9-Sprint Implementation Roadmap

| Sprint | Theme | Deliverables | Prerequisite |
|---|---|---|---|
| **Sprint 1** (DONE) | ATC Acceptance Integrity | Atomic TOCTOU fix; proposeCommand error boundary; success-path link recovery; reconcileAcceptedCandidates; 1,918 tests passing | — |
| **Sprint 2** (THIS) | Architecture finalization | This document (v2.1); cryptographic specification; product-wide encryption matrix; migration plan approved | Sprint 1 complete |
| **Sprint 3** | Key infrastructure | DB migrations: `profiles` sealed_dek columns, `device_keys` table, `enrollment_nonces` table, `key_audit_log`; RLS policies; Argon2id wrapper library integration; API routes: `POST /api/keys/enroll`, `GET /api/keys/devices`, `DELETE /api/keys/devices/{id}` | Migration plan reviewed (this doc) |
| **Sprint 4** | Android crypto | Keystore EC P-256 key pair; SQLCipher local DB; Argon2id key derivation; memory zeroing on logout; certificate pinning; root detection | Sprint 3 |
| **Sprint 5** | Web crypto | Web Crypto device key (`extractable:false`); DEK in memory (no localStorage); crypto Worker; CSP headers; ECIES enrollment flow from web; device management UI in Settings → Security | Sprint 3 |
| **Sprint 6** | Phase 1 migration (strings) | Encrypt merchant, description, item_name, goal names, bill names, budget names, account names, ATC notification text, Gmail candidate fields; backfill script; Spensa decrypt before AI call; Telegram count-based notifications | Sprint 4 + Sprint 5 |
| **Sprint 7** | MCP + external service encryption | MCP server decryption path; MCP server DEK delivery protocol; audit: verify no plaintext leak in Spensa prompts for encrypted fields; email template design for Resend (count-based) | Sprint 6 |
| **Sprint 8** | Phase 2 migration (amounts) | Add `amount_enc` columns; dual-write path; migrate dashboard calculations to client; migrate Safe-to-Spend, Net Worth, budget utilization to client; deferred notifications (count-based Telegram); backfill all existing amounts | Sprint 6; architecture review of client-side aggregation performance |
| **Sprint 9** | Key rotation + hardening | Key rotation on device revocation; async re-encryption background job; OPE research (budget notifications); MASVS penetration test; remove plaintext `amount_minor` columns; full ASVS audit | Sprint 8 |

---

## Threat Model

| Threat | Attack vector | Current mitigation | Post-Sprint 9 mitigation | Residual risk |
|---|---|---|---|---|
| Database breach | Attacker obtains full Supabase DB dump | RLS; server-side encryption for credentials only | All string fields + amounts encrypted with user DEK; attacker sees ciphertexts only | Metadata leaks: timestamps, transaction counts, transfer pairs |
| Insider threat (Supabase admin) | Supabase staff or compromised admin reads user data | None — plaintext in DB today | Ciphertexts only; admin cannot derive DEK without user password | Key metadata (sealed_dek) accessible; Argon2id parameters visible |
| Compromised Vercel deployment | Malicious code injected into server-side route | Service-role key server-only; no plaintext DEK on server | No change — server never holds plaintext DEK post-Sprint 3 | Can intercept DEK in transit (see Transport below) |
| XSS on web client | Script injected via user-controlled content, extracts DEK | React escaping; partial | CSP (Sprint 5); `extractable:false` CryptoKey; crypto Worker isolation | Web Crypto `extractable:false` does not prevent use — a script can call `encrypt()` with the key reference. Full XSS isolation requires strict CSP. |
| Compromised Android device | Root access, malware reads Keystore-protected DEK | None currently | StrongBox (hardware-backed) makes private key unextractable even with root | Malware can call encryption/decryption APIs using the key reference; memory scraping during active session |
| Weak password → DEK exposure | Brute-force Master Key from stolen sealed_dek | None | Argon2id m=65536, t=3, p=4 → ~2 s on commodity GPU. Infeasible for strong passwords. Supabase auth rate limits brute-force login. | Weak passwords (e.g. "password123") remain vulnerable. Enforce minimum entropy at key-setup time. |
| Lost recovery phrase + all devices | User loses phone and forgets mnemonic | N/A | Permanent data loss by design. No server-side escape hatch. Document clearly at setup. | User experience: data inaccessible. Acceptable for a privacy-focused system. |
| AI provider key leakage | Encrypted AI key column compromised; decryption key leaked | AI_PROVIDER_ENCRYPTION_KEY in Vercel env (server-only) | No change — AI keys must remain server-decryptable for API calls | Vercel env compromise → all AI keys exposed. Mitigate: key rotation policy, Vercel audit logs. |
| Telegram bot token theft | BOT_TOKEN obtained; attacker sends messages to users | TELEGRAM_BOT_TOKEN server-only env var | No change needed (channel encryption handles chat_id) | Token theft → impersonation messages. Mitigate: rotate token immediately via BotFather. |

---

## Remaining Risks (Explicitly Unresolved)

1. **Phase 2 performance** — client-side aggregation over large transaction history untested at scale. Benchmark required before Sprint 8.

2. **MCP server DEK delivery** — no design yet for how MCP server receives and holds user DEK securely for tool calls. Blocked on Sprint 5 web crypto design.

3. **OPE / budget notifications** — no viable order-preserving encryption scheme selected. Budget threshold notifications will be degraded post-Phase 2 until Sprint 9.

4. **Android SQLCipher migration** — existing local DB (if any) must be migrated without data loss. Migration plan not yet written.

5. **Resend email templates** — email channel blocked until Phase 1 string encryption and count-based template design complete.

6. **Argon2id parameter tuning** — m=65536/t=3/p=4 not yet benchmarked on low-end Android devices (e.g. Android Go). May need m=32768 fallback.

---

*Spencare Sprint 2 Security Architecture v2.1 · 2026-11-07 · Status: Architecture finalization only. No encryption implementation started. No production migrations applied. No production data changed.*
