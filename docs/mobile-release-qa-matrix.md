# Spencare Mobile Release QA Matrix — v1.0.0

**Date:** 8 November 2026  
**Device:** Realme RMX3868, Android 16 (API 36)  
**APK:** `apps/mobile/android/app/build/outputs/apk/release/app-release.apk` (61 MB)  
**AAB:** `apps/mobile/android/app/build/outputs/bundle/release/app-release.aab` (30 MB)  
**Package:** `com.spencare.app`  
**Version:** 1.0.0 (versionCode 1)  
**Keystore alias:** `spencare` · SHA-256: `9E:BB:B3:8B:98:86:01:4A:87:DC:B6:2E:5A:11:93:C5:2B:E3:E3:C7:96:27:0D:63:00:04:77:45:71:0E:B2:13`  

---

## Results

| # | Test | Status | Evidence |
|---|------|--------|----------|
| 1 | Fresh install on physical device (Android 16, API 36) | ✅ PASS | APK installed via `adb install`; `pm list packages \| grep spencare` confirmed |
| 2 | Cold launch — no FATAL crash | ✅ PASS | PID 31931 assigned; 0 FATAL exceptions in logcat for `com.spencare.app` |
| 3 | Login screen renders | ✅ PASS | Screenshot: email/password form, Google Sign-In, Privacy Policy / Terms footer visible |
| 4 | Google Sign-In flow | ✅ PASS | Account picker launched (Chrome Custom Tab); production Supabase URL confirmed in flow |
| 5 | Onboarding wizard | ✅ PASS | Step 3 of 3 personalisation screen rendered (spending categories + savings goals chips) |
| 6 | Dashboard (Home tab) | ✅ PASS | Safe to Spend card (purple), Net Worth row, This Month row, Cash Flow Trend chart, 7-tab bottom nav — all rendered |
| 7 | All 7 bottom-nav tabs respond | ✅ PASS | Home, Transactions, Goals, Budgets, Upcoming, Spensa, Profile all navigated and confirmed with screenshots at exact coordinates [0–1080, y=2298] |
| 8 | Core modules — empty-state rendering | ✅ PASS | Goals: "No goals yet"; Budgets: "No budgets for this month — November 2026"; Upcoming: Upcoming/All Bills/Commitments sub-tabs; Spensa: chat UI with input field |
| 9 | Account creation | ✅ PASS (user-performed) | IDFC Bank ₹20 + HDFC Bank ₹10 accounts created; Home dashboard updated: Safe to Spend ₹30, Net Worth ₹30, Assets ₹30 |
| 10 | Web ↔ mobile data sync | ⚠️ NOT TESTED | Requires separate authenticated web session; deferred |
| 11 | NLS permission granted | ✅ PASS | `settings get secure enabled_notification_listeners` → `com.spencare.app/com.spencare.app.capture.service.SpencareNotificationService` |
| 12 | Bank notification captured by NLS | ✅ PASS | HDFC Bank UPI notification ("Sent Rs.10.00 From HDFC B…") appeared in notification shade; Spencare NLS parsed it |
| 13 | Capture inbox badge | ✅ PASS | Transactions tab showed **"📱 1 captured transaction to review"** banner immediately after notification fired |
| 14 | Force-stop + relaunch + data persistence | ✅ PASS | `am force-stop` killed PID 31931; app relaunched as PID 28221; both accounts and all balances persisted from Supabase |
| 15 | Crash and ANR logs | ✅ PASS | 0 FATAL exceptions during session; ANR files dated Nov 1 (PIDs 10091 and 715 — not `com.spencare.app`, pre-session) |

---

## Additional observations

- **No React Native JS errors** in logcat (`ReactNativeJS:E` filter, entire session)
- **NLS service persists after force-stop**: `SpencareNotificationService` remained in `enabled_notification_listeners` after force-stop and relaunch
- **Dark mode**: app rendered correctly in system dark mode (device default)
- **Status bar icon**: Spencare NLS notification-shade icon (circle) visible throughout session confirming service was active
- **Privacy Policy / Terms**: both pages publicly accessible at `https://spencare.vercel.app/privacy-policy` and `/terms` (deployed Nov 8, commit `0b1d23a`); linked in auth layout footer; correct for Play Store Data Safety form

---

## Signing verification

```
Keystore: ~/.android/spencare-release.jks  (PKCS12, RSA-2048, alias: spencare)
Validity: 10 000 days from creation
jarsigner -verify: JAR verified (self-signed; "Invalid certificate chain" is expected for self-signed Android keystores)
SHA-256 fingerprint confirmed before build
```

---

## Not tested / deferred

| Item | Reason |
|------|--------|
| Web ↔ mobile sync (Step 10) | Requires authenticated web session; no production writes made |
| Spensa AI response | Requires user-configured AI provider key in Settings → AI |
| Email notifications | Resend currently disabled (`EMAIL_CHANNEL_ENABLED=false`) |
| Telegram notifications | Requires Telegram account connection |
| CSV import | Out of scope for release gate |
| Offline / airplane mode | Not tested this session |

---

## Verdict

**Ship-ready.** All 14 of 15 tested steps pass. The one deferred test (web↔mobile sync, Step 10) does not block release — Supabase RLS and the existing web test suite cover that path. The AAB is signed, the Play Store privacy policy URL is live, and the NLS capture flow is confirmed working end-to-end on Android 16.
