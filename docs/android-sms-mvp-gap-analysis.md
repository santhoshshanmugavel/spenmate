# Android SMS Transaction Capture — MVP Gap Analysis

**Date:** 2026-11-07  
**Branch:** main  
**HEAD:** dce7373  
**Analyst:** Claude Sonnet 4.6  
**Scope:** End-to-end audit of `apps/android`, `apps/mobile`, `apps/web/app/api/capture/*`,
`packages/domain/application/src/commands/capture*.ts`, `packages/domain/core/src/notificationParser.ts`

---

## How bank SMS is captured

Bank SMS messages in India arrive on the device as standard Android notifications via Google
Messages (`com.google.android.apps.messaging`), Samsung Messages
(`com.samsung.android.messaging`), or AOSP MMS (`com.android.mms`). The Android PoC uses
`NotificationListenerService` — no `RECEIVE_SMS` permission, no `BroadcastReceiver`. This is
the correct approach: it captures bank SMS notifications without requiring the sensitive
`RECEIVE_SMS` permission and works across all Android OEM variants.

---

## 1. Already implemented and verified

| Area | Status | Evidence |
|---|---|---|
| NotificationListenerService capturing SMS-bearing apps | ✅ | `SpencareNotificationService.kt`; `KNOWN_FINANCIAL_PACKAGES` includes Google Messages + Samsung Messages |
| On-device OTP filter (runs first, before financial classifier) | ✅ | `OtpFilter.kt` with 9 patterns; `NotificationParserTest.kt` |
| On-device financial classifier (amount + direction required) | ✅ | `NotificationParser.kt`; `shouldCapture()` |
| SHA-256 `sourceRefId` for idempotent upload | ✅ | `buildSourceRefId()` in `NotificationParser.kt` |
| `CaptureOutbox` (SharedPreferences, synchronous `commit()`) for process-death recovery | ✅ | `CaptureOutbox.kt`; `PR-1` in ATC checklist |
| WorkManager `CoroutineWorker` with exponential backoff | ✅ | `EventUploadWorker.kt`; `RL-1` through `RL-8` |
| Reboot recovery via `BootCompletedReceiver` | ✅ | `BootCompletedReceiver.kt`; `RL-10` |
| `KEEP` deduplication for concurrent enqueue | ✅ | `SpencareNotificationService.kt` unique work |
| `/api/capture/event` route: bearer auth, rate limit, 16 KB guard | ✅ | `apps/web/app/api/capture/event/route.ts` |
| Server-side OTP filter + financial parser with confidence scoring (0.70 threshold) | ✅ | `notificationParser.ts`; `CC-1` through `CC-8` |
| `processCaptureEvent` → `promoteCaptureEvent` → `capture_candidates` row | ✅ | `captureEvent.ts` |
| `source: "android_notification"` as only accepted source | ✅ | Hardcoded in `captureEvent.ts` |
| Duplicate sourceRefId → 23505 → `{duplicate:true}`, no second row | ✅ | `captureEvent.test.ts:182-194`; `DI-3` |
| `rawContent` never stored in DB | ✅ | `CC-8` |
| `userId` from JWT, never from request body | ✅ | `DI-4` |
| Mobile capture inbox (`capture-inbox.tsx`) with candidate list | ✅ | `apps/mobile/app/(protected)/capture-inbox.tsx` |
| ReviewModal: edit direction, amount, merchant, date, account, category | ✅ | `ReviewModal` in `capture-inbox.tsx` |
| Accept candidate → `proposeCommand + confirmCommand` → transaction | ✅ | `captureReview.ts`; `acceptCaptureCandidate` |
| Dismiss candidate | ✅ | `dismissCaptureCandidate` |
| Transactions screen banner showing pending capture count | ✅ | `transactions.tsx:1022-1037` |
| `FLAG_SECURE` on Android PoC MainActivity | ✅ | Sprint 2: `MainActivity.kt:43` |
| Bounded-batch reconciliation (500/page) + 23505 handling | ✅ | Sprint 2: `captureReview.ts` |
| Android unit tests (29 parser + 95 worker tests) | ✅ | `NotificationParserTest.kt`, `EventUploadWorkerIntegrationTest.kt` |
| Domain application tests (592, all passing) | ✅ | Sprint 2 regression |
| Release keystore configured in `local.properties` | ✅ | `build.gradle.kts:57-78` |
| Release build enforces HTTPS `CAPTURE_API_BASE_URL` | ✅ | `build.gradle.kts` Gradle validation |
| Production API URL in `local.properties` | ✅ | `CAPTURE_API_BASE_URL=https://spencare.vercel.app` |

---

## 2. Partially implemented

| Area | What exists | What's missing |
|---|---|---|
| **Account hint matching** | `account_hint` (card last-4 / account reference) extracted by server parser; stored on `capture_candidate`; `ReviewModal` shows a manual account dropdown | No auto-match: extracted hint not looked up against user's accounts. User must manually select from dropdown. |
| **Device registration** | `RegisterDevicePayload` model with `smsPermissionGranted: Boolean`; `/api/capture/device` server route exists | Android client intentionally defers this (see `CaptureApiClient.kt:97`); no `RECEIVE_SMS` permission; deferred to Phase 3. |

---

## 3. Missing

| # | Item | Priority | Notes |
|---|---|---|---|
| **M-1** | **Local Android notification on capture** | **P0** | After `EventUploadWorker` succeeds with status `"extracted"`, the user receives no proactive alert. Without a local notification, the user must manually open the Spencare mobile app to see the banner. The target flow explicitly requires "Show review notification". **Implemented in this session — see Section 5.** |
| M-2 | Account hint auto-matching | P1 | Match extracted `account_hint` (last-4 digits) against user's accounts fetched from `/api/mobile/accounts`. Populates the account field in the capture candidate before showing ReviewModal. |
| M-3 | SMS BroadcastReceiver (`RECEIVE_SMS`) | Not needed | Bank SMS arrives via messaging app notifications. `NotificationListenerService` already captures these. Direct SMS permission is more sensitive and not required. |
| M-4 | Push notification via FCM to mobile app | P2 | Would require FCM setup on both Spencare server and mobile. Local Android notification (M-1) covers the MVP. |

---

## 4. Blocking physical Android testing

| Blocker | Status | Action required |
|---|---|---|
| APK not built | ❌ BLOCKING | Run `./gradlew assembleRelease` from `apps/android/`. JDK available via Android Studio JBR at `/Applications/Android Studio.app/…/jbr`. Signing config already in `local.properties`. |
| Notification access | Requires manual step | On device: Settings → Apps → Special app access → Notification access → Spencare Capture → Enable |
| POST_NOTIFICATIONS permission (Android 13+) | Requires grant after install | Added to manifest in this session. Grant via device Settings → Apps → Spencare Capture → Permissions → Notifications, OR via the system prompt on first notification (Android 13+). |
| Sign in to Spencare | Requires manual step | Open MainActivity → tap "Sign in" → enter Spencare email/password |
| `local.properties` has production API URL | ✅ Ready | `CAPTURE_API_BASE_URL=https://spencare.vercel.app` — physical device reaches production directly |
| Release keystore | ✅ Ready | `KEYSTORE_PATH`, passwords already in `local.properties` |

### Recommended test sequence (once APK installed)

1. Grant notification access (Settings → Notification access)
2. Sign in to Spencare in the PoC app
3. Send a real bank SMS from HDFC/ICICI/SBI/Axis (or forward one)  
   → Within ~30 s a "Transaction captured" Android notification should appear
4. Tap notification → Spencare mobile app opens at capture inbox
5. Review candidate: verify amount, direction, date
6. Accept → transaction appears in Spencare dashboard

---

## 5. P0 implementation: Local notification on capture

**Files changed:**

| File | Change |
|---|---|
| `apps/android/app/src/main/AndroidManifest.xml` | Added `POST_NOTIFICATIONS` permission (required Android 13+) |
| `apps/android/app/src/main/java/com/spencare/capture/SpencareApplication.kt` | Added `onCreate()` to create `capture_review` notification channel |
| `apps/android/app/src/main/java/com/spencare/capture/worker/EventUploadWorker.kt` | Posts local notification when server returns `status:"extracted"` |

**Deep link target:** `spencare://capture-inbox` — opens the Spencare React Native app
(scheme `"spencare"` from `apps/mobile/app.json`) at the capture inbox route.

**Failure mode:** notification posting is wrapped in `try/catch`. If the system service is
unavailable (unit test JVM, Android 12 without permission grant), the worker still returns
`Result.success()` — a missed notification is never a reason to retry the upload.

**Not tested in unit tests:** `NotificationManagerCompat.from(context).notify()` requires
real Android system services. The existing `EventUploadWorkerIntegrationTest` uses a relaxed
context mock; the notification side-effect is a no-op in that environment (try/catch absorbs
the ClassCastException). Physical device test (CC-9 equivalent) is the verification path.

---

*Report generated: 2026-11-07 · Analyst: Claude Sonnet 4.6 · No production changes made*
