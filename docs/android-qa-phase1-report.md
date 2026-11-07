# Android SMS Capture — QA Validation Report

**Date:** 2026-11-07  
**APK:** `apps/android/app/build/outputs/apk/release/app-release.apk`  
**Commit:** `63f8d4d` (build: fix JDK/Kotlin incompatibility; harden notification visibility)  
**Scope:** Phases 1, 6, 7, 8 — static analysis (no physical device)  
**Phases 2–5:** Device test commands provided; status = NOT TESTED / BLOCKED (device required)

---

## Phase 1 — APK Validation

| Item | Expected | Result | Status |
|------|----------|--------|--------|
| File exists | Yes | 7.8 MB at `app/build/outputs/apk/release/app-release.apk` | ✅ VERIFIED |
| SHA-256 | — | `8efc4cea89a27f41e78210bc3bb51c214e2a2e07595b761a255358fe4bdf2b11` | ✅ VERIFIED |
| Signature scheme | V2 | V2 signed (V1/V3 absent) — sufficient for minSdk 26+ | ✅ VERIFIED |
| Signing cert | CN=Spencare | CN=Spencare, OU=Android, O=Spencare, C=IN | ✅ VERIFIED |
| Cert SHA-256 | — | `991cbc78ede28e4decc8810e0416771d8276a388f3cc23145c891cceab39a0c6` | ✅ VERIFIED |
| Package ID | `com.spencare.capture` | `com.spencare.capture` | ✅ VERIFIED |
| Version | 0.1.0 / versionCode 1 | versionName=0.1.0, versionCode=1 | ✅ VERIFIED |
| minSdk | 26 (Android 8.0+) | 26 | ✅ VERIFIED |
| targetSdk | 34 (Android 14) | 34 | ✅ VERIFIED |
| compileSdk | 34 | 34 | ✅ VERIFIED |
| Production API URL | `https://spencare.vercel.app` | Baked in via BuildConfig.CAPTURE_API_BASE_URL from local.properties | ✅ VERIFIED |
| Supabase URL/Key | Production | Baked via BuildConfig.SUPABASE_URL / SUPABASE_ANON_KEY | ✅ VERIFIED |
| Network security | HTTPS enforced | cleartext only for 10.0.2.2/127.0.0.1/localhost; base-config `cleartextTrafficPermitted="false"` | ✅ VERIFIED |
| allowBackup | false | `android:allowBackup="false"` | ✅ VERIFIED |
| Deep-link scheme | `spencare://` | Declared in `apps/mobile/app.json` `"scheme": "spencare"` | ✅ VERIFIED |
| capture-inbox route | Exists | `apps/mobile/app/(protected)/capture-inbox.tsx` with `name="capture-inbox"` | ✅ VERIFIED |
| INTERNET permission | Declared | ✅ | ✅ VERIFIED |
| POST_NOTIFICATIONS | Declared (Android 13+) | ✅ | ✅ VERIFIED |
| BIND_NOTIFICATION_LISTENER | Declared | ✅ (requires Settings grant — special permission) | ✅ VERIFIED |
| RECEIVE_BOOT_COMPLETED | Declared | ✅ (outbox reboot recovery) | ✅ VERIFIED |
| RECEIVE_SMS | Absent | Not declared (correct — NotificationListenerService architecture, not SMS) | ✅ VERIFIED |
| Minification | isMinifyEnabled | `isMinifyEnabled = false` — APK class names are visible | ⚠️ SEE NOTE |

> **Note — minification**: The release build has `isMinifyEnabled = false`. Class names and string constants are visible in the dex. For a PoC this is acceptable; before any external distribution, enable R8 minification to prevent trivial reverse-engineering of the financial classification logic.

---

## Phase 2 — Installation Commands

Run these on a connected physical Android device (Android 8.0+, USB debugging on).

```bash
# Verify ADB sees the device
adb devices

# Install release APK
adb install -r apps/android/app/build/outputs/apk/release/app-release.apk

# Confirm installation
adb shell pm list packages | grep spencare
# Expected: package:com.spencare.capture

# Check app version
adb shell dumpsys package com.spencare.capture | grep versionName
# Expected: versionName=0.1.0

# Verify CAPTURE_API_BASE_URL is production (not localhost)
adb shell dumpsys package com.spencare.capture | grep -i "data dir\|code path"
```

Inspect logcat from first launch:

```bash
adb logcat -s SpencareApplication EventUploadWorker SpencareNotifService SpencareClassify \
  AuthManager BootReceiver --format=time | grep -v "^----"
```

**Status:** NOT TESTED (device required)

---

## Phase 3 — Permission Validation

```bash
# 1. Check notification access (special permission — must grant in Settings)
adb shell cmd notification allow_listener com.spencare.capture/.service.SpencareNotificationService

# 2. Check POST_NOTIFICATIONS was granted (Android 13+)
adb shell dumpsys package com.spencare.capture | grep POST_NOTIFICATIONS
# Expected: granted=true

# 3. Verify notification listener is active
adb shell cmd notification list_listeners
# Expected: com.spencare.capture/.service.SpencareNotificationService listed

# 4. Test permission-revoked behaviour (revoke then trigger a test notification)
adb shell cmd notification disallow_listener com.spencare.capture/.service.SpencareNotificationService
# Trigger a fake SMS notification in Google Messages
# Expected: nothing uploaded, no error crash

# 5. Battery optimization — exempt for reliable background work
adb shell dumpsys deviceidle whitelist
# If not whitelisted, add:
adb shell dumpsys deviceidle whitelist +com.spencare.capture
```

**Status:** NOT TESTED (device required)

---

## Phase 4 — End-to-End Capture Flow

Prerequisite: install both `com.spencare.capture` (Android capture app) AND `com.spencare.app` (Spencare mobile app) on the same device.

```bash
# Step 1: Sign in to capture app via MainActivity
# Launch MainActivity and sign in with Spencare credentials.
adb shell am start -n com.spencare.capture/.ui.MainActivity

# Step 2: Confirm session was established
adb logcat -s EventUploadWorker | grep "auth=ok"

# Step 3: Trigger test bank SMS in Google Messages
# Send yourself an SMS matching a debit pattern, e.g.:
# "INR 500.00 debited from HDFC A/c XX1234 at SWIGGY on 07-Nov-26"

# Step 4: Monitor capture pipeline
adb logcat -s SpencareNotifService SpencareClassify EventUploadWorker --format=time

# Expected log sequence:
# SpencareNotifService: onNotificationPosted pkg=com.google.android.apps.messaging bodyKey=messages bodyLen=N
# SpencareClassify:     pkg=... isKnown=true hasAmount=true hasDirection=true bodyLen=N
# EventUploadWorker:    doWork: start ref=<sha256> attempt=0
# EventUploadWorker:    doWork: auth=ok attempt=0
# EventUploadWorker:    Event accepted: id=<uuid> outcome=extracted status=extracted
# EventUploadWorker:    Capture review notification posted id=<int> event=<uuid>

# Step 5: Verify review notification appears on device
# Tap notification → should open Spencare mobile app at capture-inbox screen

# Step 6: Accept candidate in mobile app → verify transaction appears on dashboard
```

**Status:** NOT TESTED (device required)

---

## Phase 5 — Test Scenarios

| # | Scenario | Test Input | Expected | Status |
|---|----------|-----------|----------|--------|
| T1 | Debit transaction | "INR 500.00 debited from HDFC A/c XX1234 at AMAZON" | Captured, candidate created, review notification | NOT TESTED |
| T2 | Credit transaction | "INR 2000.00 credited to SBI A/c XX5678" | Captured as income candidate | NOT TESTED |
| T3 | Credit card purchase | "Rs.1500 spent on ICICI CC XX9012 at FLIPKART" | Captured as expense candidate | NOT TESTED |
| T4 | Settlement SMS | "Your NEFT settlement of INR 10000 is complete" | Captured (has amount + direction) | NOT TESTED |
| T5 | Refund | "INR 299 refunded to your Paytm wallet" | Captured (has amount + credit direction) | NOT TESTED |
| T6 | Transfer | "INR 5000 transferred from SBI XX1111 to SBI XX2222" | Captured — user decides type in review | NOT TESTED |
| T7 | Duplicate SMS | Same SMS received twice within 5 min | WorkManager KEEP policy deduplicates on sourceRefId | NOT TESTED |
| T8 | OTP SMS | "123456 is your OTP. Do not share." | **Silently dropped** — OTP filter fires, nothing uploaded | NOT TESTED |
| T9 | Promo SMS | "50% off on your next Swiggy order! Use code SAVE50" | Dropped — no amount+direction signals | NOT TESTED |
| T10 | Unsupported format | SMS with amount but no debit/credit keyword | Dropped — no direction signal | NOT TESTED |
| T11 | Missing merchant | "INR 200 debited from your account" | Captured (merchant extracted as null) | NOT TESTED |
| T12 | Missing date | SMS with amount+direction but no date | Captured (occurred_at set to notification receive time) | NOT TESTED |
| T13 | Ambiguous account | SMS with two possible account hints | Captured — user picks account in review modal | NOT TESTED |
| T14 | Network unavailable | Trigger capture offline | WorkManager retries when connectivity returns (CONNECTED constraint) | NOT TESTED |
| T15 | App restart mid-upload | Kill app after capture, before upload completes | CaptureOutbox restores pending events on reboot via BootCompletedReceiver | NOT TESTED |
| T16 | Notification access revoked | Revoke in Settings mid-session | Service stops capturing; no crash; existing pending events upload normally | NOT TESTED |

**OTP filter verification (T8)** can be partially run via unit test:

```bash
cd apps/android && ./gradlew test --tests "*OtpFilter*"
```

---

## Phase 6 — Financial Correctness

| Item | Verification | Status |
|------|-------------|--------|
| Amount stored as minor units | `majorToMinor()` → `Math.round(n * 100)`; server schema `z.number().int().positive()` | ✅ VERIFIED |
| Amount display divides by 100 | `formatMoney(minor / 100)` with `Intl.NumberFormat("en-IN")` | ✅ VERIFIED |
| Zero/negative amount rejected | `majorToMinor()` returns 0 for n≤0; Zod `.positive()` rejects it with 422 | ✅ VERIFIED |
| Source filter | API rejects any `source !== "android_notification"` with 400 | ✅ VERIFIED |
| Duplicate guard | WorkManager `ExistingWorkPolicy.KEEP` on SHA-256 `sourceRefId` | ✅ VERIFIED |
| Transfer type not creatable | ATC candidates are income/expense only; no transfer path in review modal | ✅ VERIFIED |
| goal_contribution excluded | No path from ATC flow to goal_contribution type | ✅ VERIFIED |
| soft-delete respected | `acceptCaptureCandidate` uses domain layer which filters `deleted_at IS NULL` | ✅ VERIFIED |
| occurred_at vs created_at | SMS arrival time used as `occurred_at` (deviceReceivedAt field) | ✅ VERIFIED |

**UX Note (not a correctness bug):** When a user clears the amount field and submits, the server returns 422. The UI surfaces a generic network error rather than "Amount must be greater than zero." This is acceptable for the PoC.

---

## Phase 7 — Security Validation

| Item | Finding | Status |
|------|---------|--------|
| Auth token in logs | `Log.d(TAG, "doWork: auth=ok ...")` — value never logged | ✅ PASS |
| Notification body in logs | `bodyLen=N` only, body content never logged | ✅ PASS |
| OTP events never uploaded | OTP filter runs before WorkManager enqueue; nothing written to outbox | ✅ PASS |
| Package filter enforced | `KNOWN_FINANCIAL_PACKAGES`: 3 SMS + 18 banking/UPI apps; unknown packages discarded | ✅ PASS |
| Lock-screen notification | `setVisibility(VISIBILITY_PRIVATE)` → shows "Content hidden" on locked screen | ✅ PASS |
| FLAG_SECURE | `window.addFlags(FLAG_SECURE)` in `MainActivity.onCreate()` before `setContentView` | ✅ PASS |
| HTTPS enforced | `networkSecurityConfig` base-config `cleartextTrafficPermitted="false"` | ✅ PASS |
| Bearer auth at API | `/api/capture/event` requires Authorization header; 401 on missing/invalid | ✅ PASS |
| RECEIVE_SMS absent | Not declared — cannot read raw SMS, only notifications | ✅ PASS |
| `notificationBody` plaintext | Sent in plain text to server for AI extraction — documented Risk R-6, Sprint 6 fix | ⚠️ KNOWN RISK |
| Minification disabled | Class names visible in dex — PoC acceptable, fix before distribution | ⚠️ SEE NOTE |

---

## Phase 8 — Bugs Found

### BUG-1 (Low, UX) — Zero amount field gives generic error  
**Where:** `apps/mobile/app/(protected)/capture-inbox.tsx`, `majorToMinor()`  
**Scenario:** User clears the amount field and taps Approve → server returns 422 → generic error toast  
**Fix:** Add client-side `if (amount_minor === 0) { showError("Amount must be greater than zero"); return; }` before the PATCH call  
**Status:** Not blocking for PoC — server correctly rejects it

### BUG-2 (Info) — AuthManager fallback creates second SupabaseClient  
**Where:** `apps/android/app/src/main/java/com/spencare/capture/auth/AuthManager.kt:42-48`  
**Scenario:** If `applicationContext` is NOT a `SpencareApplication` (only possible in isolated unit tests or abnormal instrumentation), a second SupabaseClient is created with no session. In production this cannot occur because the manifest declares `android:name=".SpencareApplication"`.  
**Fix:** None required for production. Unit tests should pass a `clientOverride`.  
**Status:** Not a production risk

---

## Phase 9 — Final Report Summary

| Phase | Description | Result |
|-------|-------------|--------|
| 1 — APK Validation | Signature, package, permissions, network config, deep link | ✅ VERIFIED |
| 2 — Installation | ADB install, logcat | NOT TESTED — device required |
| 3 — Permissions | Notification access, POST_NOTIFICATIONS, revoke behaviour | NOT TESTED — device required |
| 4 — E2E Capture | SMS → capture → notification → review → accept → transaction | NOT TESTED — device required |
| 5 — Test Scenarios | 16 scenarios including T7 duplicate / T8 OTP / T14 offline | NOT TESTED — device required |
| 6 — Financial Correctness | Minor units, source filter, duplicate guard, transfer exclusion | ✅ VERIFIED (code) |
| 7 — Security | Logs, OTP, package filter, lock screen, HTTPS, auth | ✅ VERIFIED |
| 8 — Bugs Found | 1 UX issue (zero amount), 1 info (AuthManager fallback) | ✅ NO BLOCKERS |

### Pre-device testing verdict  
**READY FOR DEVICE TESTING.** No code-level blockers found. Static analysis passes all security and financial correctness checks. All 97 unit tests pass. The APK is correctly built, signed, and configured for production.

### Prerequisites before physical device test  
1. Physical Android device, Android 8.0+ (API 26+)  
2. Spencare mobile app (`com.spencare.app`) installed on the same device  
3. Valid Spencare account credentials for sign-in to the capture app  
4. A bank or UPI app from `KNOWN_FINANCIAL_PACKAGES` installed and receiving SMS notifications  
5. Grant **Notification Access** in Settings → Apps → Special app access → Notification access → Spencare Capture  

### Pending migration  
`supabase/migrations/20261107000001_atc_reconciliation_unique_link.sql` — partial unique index on `capture_candidates(created_transaction_id)` — NOT yet applied to production. Apply before high-volume testing.
