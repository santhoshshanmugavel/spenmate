# RC Gate 1 — Release Gate Matrix
**Date:** 2026-11-08  
**Scope:** Spencare Android mobile app, Sprint 1 release candidate

---

## Phase G — Full Regression Results

| Check | Result | Notes |
|-------|--------|-------|
| domain-core tests | ✅ 912 passing | 0 failures |
| domain-application tests | ✅ 592 passing | 0 failures |
| ai package tests | ✅ 165 passing | 0 failures |
| mcp-server tests | ✅ 43 passing | 0 failures |
| web tests | ✅ 1,287 passing | 0 failures |
| **Total test suite** | **✅ 3,039 passing** | 0 failures across all packages |
| TypeScript (web) | ✅ 0 errors | `tsc --noEmit` clean |
| TypeScript (mobile) | ✅ 0 errors | `tsc --noEmit` clean |
| Android unit tests | ✅ SUCCESSFUL | `:app:testDebugUnitTest` — Spencare app module only |
| Android debug APK | ✅ 139 MB | `assembleDebug` BUILD SUCCESSFUL |
| Android release AAB | ✅ 30 MB | `bundleRelease` BUILD SUCCESSFUL in 24s |
| Production web build | ✅ SUCCESSFUL | `next build` compiled in 1865ms, 86 static pages, 1 Turbopack warning (not an error) |

---

## Phase H — Web / Mobile Design Parity

### Mobile tab navigation (what ships in Sprint 1)
| Tab | Mobile screen | Web equivalent | Gap |
|-----|--------------|----------------|-----|
| Home | `home.tsx` (906 lines) | `/home` | No gap — Safe-to-Spend, accounts, upcoming bills |
| Transactions | `transactions.tsx` (1,389 lines) | `/cash-flow/transactions` | **Missing: CSV import, analytics** |
| Goals | `goals.tsx` (1,209 lines) | `/goals` | No gap — contribute, withdraw, progress |
| Budgets | `budgets.tsx` | `/cash-flow/budgets` | Assess on device; screen exists |
| Upcoming | `upcoming.tsx` | `/cash-flow/upcoming` + `/cash-flow/bills` | Bills management is read-only on mobile (no create/edit bill) |
| Spensa | `spensa.tsx` (507 lines) | `/spensa` | No gap for MVP; full chat with streaming |

### Features on web not in mobile Sprint 1 (accepted gaps)
| Feature | Web route | Mobile status | Disposition |
|---------|----------|---------------|-------------|
| CSV import | `/cash-flow/import` | Not implemented | **Accepted gap** — desktop-first feature; file picker on mobile is complex |
| Analytics charts | `/cash-flow/analytics` | Not implemented | **Accepted gap** — chart library not bundled in mobile |
| Commitments | `/cash-flow/commitments` | Not implemented | **Accepted gap** — Sprint 2 |
| Plans | `/plans` | Not implemented | **Accepted gap** — Sprint 2 |
| Bill create/edit | `/cash-flow/bills` | Upcoming shows bills; create/edit missing | **Accepted gap** — Sprint 2 |
| Vehicles (top-level) | `/vehicles` | In settings/vehicles | **No gap** — same data, different navigation depth |

### Features on mobile not on web (mobile-first)
| Feature | Description |
|---------|------------|
| Notification Capture | `capture-inbox.tsx` + `settings/capture.tsx` — NLS-based bank alert capture; Android-only |

### Design system parity
- Mobile uses a custom `theme.ts` token system (colours, typography, spacing) derived from the same Sera design language
- Dark mode: `userInterfaceStyle: "automatic"` in `app.json` — follows OS setting ✅
- Font: system default (not Google Sans Flex — web uses Google Sans Flex as primary typeface)
- **Gap:** Mobile does not load Google Sans Flex. Web and mobile will have different typography. This is accepted for Sprint 1 (custom font loading in React Native requires bundling the TTF/OTF and is non-trivial).

---

## Phase I — SMS Capture & Play Store Feasibility

See [`docs/sms-nls-gap-2026-11-08.md`](sms-nls-gap-2026-11-08.md) for the full disclosure.

### Summary
| Question | Answer |
|---------|--------|
| Does Spencare read the SMS inbox? | No — NLS only; `READ_SMS` not declared |
| Will Play Store flag the app? | **Low risk** — NLS (Notification Access) has no Play Store sensitive-permissions review; `READ_SMS` and `RECEIVE_SMS` do |
| Can the user miss bank SMS? | Yes — if the SMS arrives on an unlisted SMS app, or while the service is frozen by OFreezer |
| Is historical SMS import in scope? | No — out of scope for Sprint 1 |
| Does the app declare any sensitive permissions? | `BIND_NOTIFICATION_LISTENER_SERVICE` — requires user to grant Notification Access manually; not auto-granted; not flagged by Play Store policy |

### AndroidManifest permissions declared
```
INTERNET, RECEIVE_BOOT_COMPLETED, FOREGROUND_SERVICE,
FOREGROUND_SERVICE_DATA_SYNC, POST_NOTIFICATIONS,
BIND_NOTIFICATION_LISTENER_SERVICE
```
None of these trigger Play Store's sensitive-permissions review (which covers `READ_SMS`, `RECEIVE_SMS`, `READ_CONTACTS`, `READ_CALL_LOG`, location, camera, microphone, accessibility services).

---

## Phase J — Release Hardening

### P0 — Blockers (must fix before Play Store submission)

#### J-1: Release signing uses debug keystore ❌ BLOCKER
**File:** `apps/mobile/android/app/build.gradle`, line ~100  
**Current:**
```groovy
buildTypes {
    release {
        signingConfig signingConfigs.debug   // ← debug keystore
    }
}
```
**Required:** A production keystore signed with the app's permanent release key.  
**Risk:** Play Console will reject the AAB. The debug keystore cannot be used for production. If the app is ever submitted with a temporary key, changing it later requires a new package ID or Play App Signing migration.  
**Action required (user):**
1. Generate a keystore: `keytool -genkey -v -keystore spencare-release.jks -alias spencare -keyalg RSA -keysize 2048 -validity 10000`
2. Store the JKS file and passwords in a secure vault — never commit to git
3. Configure in `build.gradle` or via environment variables in CI
4. Enable Play App Signing in Play Console to let Google re-sign for distribution

#### J-2: ProGuard/R8 disabled in release ⚠️ RECOMMENDED FIX
**File:** `apps/mobile/android/app/build.gradle`  
**Current:** `enableProguardInReleaseBuilds = false`  
**Risk:** Release APK/AAB ships with unobfuscated class names. For a fintech app this increases reverse-engineering risk. Also: without shrinking, the AAB is ~30MB; with R8 shrinking it would be ~8–12MB.  
**Action:** Set `enableProguardInReleaseBuilds = true` and test the release build. Standard React Native ProGuard rules are already bundled by Expo.

#### J-3: App icon foreground not configured in app.json ⚠️ SHOULD FIX
**File:** `apps/mobile/app.json`  
**Current:**
```json
"adaptiveIcon": {
  "backgroundColor": "#ffffff"
}
```
**Missing:** `"foregroundImage"` field — Expo needs a path to a foreground PNG for the adaptive icon foreground layer. Without it, the adaptive icon launcher will show only the background color.  
**Action:** Add `"foregroundImage": "./assets/ic_launcher_foreground.png"` and supply a 108×108dp PNG with 72dp safe zone. The mipmap webp files currently in `/res/mipmap-*/` appear to be the fallback legacy icon, which is sufficient for pre-API-26 devices, but API 26+ adaptive launchers will render incorrectly.

#### J-4: versionCode and versionName not updated ℹ️ INFO
**File:** `apps/mobile/android/app/build.gradle`  
**Current:** `versionCode 1`, `versionName "1.0.0"`  
These are correct for an initial Play Store submission. No action needed for Sprint 1.

#### J-5: targetSdkVersion bumped to 35 ✅ FIXED
**File:** `apps/mobile/android/build.gradle`, line 8  
Changed `'34'` → `'35'`. `compileSdkVersion` was already 35 so no new API surface is introduced. Play Console requires `targetSdkVersion >= 35` for new app submissions after August 31, 2025.

---

## Phase K — Final Release Gate Matrix

| Gate | Status | Owner | Notes |
|------|--------|-------|-------|
| All tests passing (3,039) | ✅ PASS | — | Verified 2026-11-08 |
| TypeScript 0 errors (web + mobile) | ✅ PASS | — | Verified 2026-11-08 |
| Android debug build | ✅ PASS | — | 139MB APK |
| Android release AAB builds | ✅ PASS (build) | — | 30MB; signed with debug key (see J-1) |
| Production web build | ✅ PASS | — | 1 warning, 0 errors |
| Idempotency enforcement | ✅ PASS | — | `mobile_idempotency_keys` migration applied; 3 routes wrapped |
| OFreezer retry | ✅ PASS | — | 3-attempt retry in `api.ts` |
| Spensa conversationId continuity | ✅ PASS | — | `useRef` fix committed |
| NLS ≠ READ_SMS disclosure | ✅ PASS | — | `docs/sms-nls-gap-2026-11-08.md` committed |
| **Release signing (production keystore)** | **❌ BLOCKER** | **User** | J-1 above — debug keystore cannot go to Play Store |
| ProGuard/R8 enabled | ⚠️ RECOMMENDED | User | J-2 above |
| Adaptive icon foreground image | ⚠️ SHOULD FIX | User | J-3 above |
| targetSdkVersion 35 | ✅ FIXED | — | J-5: `build.gradle` updated to `'35'` |
| Device regression test (Realme physical) | ⏳ PENDING | User | Not automatable; requires physical device testing |
| Play Console account & app listing | ⏳ PENDING | User | Not in scope for Claude |
| pg_cron cleanup for idempotency keys | ⏳ PENDING | Requires production DB change | Commented out in migration; needs `SELECT cron.schedule(...)` with explicit approval |

### Go / No-Go
**Current verdict: NO-GO for Play Store submission.**

Blocker: J-1 (release keystore). No other gate is blocking a submission attempt, but the app will be rejected by Play Console without a production keystore.

Once J-1 is resolved (user generates and configures a keystore), the app can be submitted. J-2 and J-3 are strongly recommended before submission but will not cause an outright rejection on first submission.

---

## Open Items After RC Gate 1

1. **pg_cron cleanup job** (Phase F follow-up) — the `SELECT cron.schedule('cleanup-idempotency-keys', ...)` line is commented out in migration `20261108000001_mobile_idempotency_keys.sql`. Nightly cleanup of expired rows requires enabling it. Requires explicit approval before applying to production.

2. **Custom font on mobile** — Google Sans Flex is not loaded on mobile. Typography differs from web. Sprint 2 item.

3. **NLS package allowlist** — `KNOWN_FINANCIAL_PACKAGES` must be maintained as new SMS apps gain market share. Ongoing.

4. **targetSdkVersion 35** — one-line change; should be done before first submission.
