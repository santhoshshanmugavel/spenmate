# SMS vs NLS Feasibility Gap
**Date:** 2026-11-08  
**RC Gate 1 constraint:** "Do not pretend notification access is equivalent to direct SMS inbox access."

---

## 1. What Spencare's Capture Feature Actually Does

Spencare uses Android's **NotificationListenerService (NLS)** via `SpencareNotificationService`.

NLS receives a callback whenever the system posts or removes a notification to the status bar.
The service reads the notification's `packageName`, `title`, and `text` fields, runs them through
`NotificationParser` to extract financial transaction signals, and POSTs candidates to
`/api/capture/event`.

**NLS is not SMS access.** It is a notification listener.

---

## 2. What NLS Can Capture

| Source | Captured? | Mechanism |
|--------|-----------|-----------|
| Bank app push notifications (SBI YONO, HDFC, ICICI iMobile, etc.) | ✅ Yes | Direct — notification from the bank app's package |
| Bank SMS arriving on **Google Messages** (default SMS app on most Indian Android devices) | ✅ Indirectly | Google Messages posts a notification whose body contains the SMS text; NLS reads that notification body |
| Bank SMS arriving on **Samsung Messages** | ✅ Indirectly | Same as above — notification body contains SMS text |
| Bank SMS arriving on a **custom or OEM SMS app not in `KNOWN_FINANCIAL_PACKAGES`** | ❌ No | The package name is not in the allowlist; notification is ignored |
| SMS inbox **history** (messages received before the service was enabled) | ❌ No | NLS receives only live notifications, not historical data |
| SMS inbox history via `content://sms` content provider | ❌ No | Spencare does NOT request `READ_SMS` permission; this path is not implemented |
| Notifications received while the service is **not running** | ❌ No | NLS is only active when Android has started the service |

---

## 3. The Honest Statement (RC Gate 1)

**Notification access (NLS) is NOT equivalent to direct SMS inbox access (`READ_SMS`).**

Specific differences:

1. **No historical read.** NLS cannot read SMS messages that arrived before the service was
   enabled. `READ_SMS` can enumerate the full inbox. Spencare captures only new notifications
   from the moment the user grants Notification Access.

2. **Indirect for SMS.** Spencare captures bank SMS content by reading the Google/Samsung
   Messages notification body, not by reading the SMS layer directly. If the user has dismissed
   the notification before the service processes it, the transaction is missed.

3. **Package allowlist dependency.** Only packages in `KNOWN_FINANCIAL_PACKAGES` are processed.
   An OEM SMS app not in the list silently drops the notification. The list must be maintained
   as new SMS apps gain market share.

4. **Service must be running.** On devices with aggressive battery optimisation (Realme/ColorOS
   OplusHans, Xiaomi MIUI, etc.) the service may be frozen or killed while the screen is off.
   The OFreezer retry in `api.ts` mitigates the subsequent network failure, but missed
   notifications while frozen cannot be recovered.

5. **`adb shell cmd notification post` does not trigger NLS on Android 16.** Device E2E test
   (Part B in `capture-qa-report-2026-11-08.md`) requires physical interaction: the user must
   receive an actual bank SMS on the device under test.

---

## 4. What the UI Discloses

`apps/mobile/app/(protected)/settings/capture.tsx` already states:

> "This feature uses Android's **Notification Access** permission, not SMS permission.
>  It reads transaction alerts from your bank app notifications and SMS alerts delivered
>  through your messaging app."

This disclosure is accurate. No code path, marketing copy, or in-app text should claim that
Spencare reads the SMS inbox or has access to historical SMS data.

---

## 5. If Full SMS Inbox Access Were Needed (Out of Scope)

For historical SMS import, the `READ_SMS` permission and content-provider approach would be
required:

```kotlin
val cursor = contentResolver.query(
    Uri.parse("content://sms/inbox"),
    arrayOf("address", "body", "date"),
    null, null, "date DESC"
)
```

This requires a separate `READ_SMS` permission declaration in `AndroidManifest.xml` and an
explicit user grant. It also triggers Google Play's sensitive-permissions review.

**This is not implemented and is not planned for Sprint 1.**

---

## 6. Risk Register Entry

| Risk | Likelihood | Impact | Mitigation |
|------|-----------|--------|-----------|
| User with custom OEM SMS app misses bank SMS | Medium | Medium | Expand `KNOWN_FINANCIAL_PACKAGES` list; add "SMS app not recognised" in-app guidance |
| OFreezer kills service while user is away | High (Realme/ColorOS) | Medium | 3-attempt OFreezer retry on reconnect; encourage users to whitelist Spencare in battery settings |
| Bank SMS arrives while notification dismissed | Low | Low | No mitigation — by design; NLS is a live listener, not an inbox |
| Historical transactions not imported | Certain | Low | In-app disclosure set; user must enter historical transactions manually or via CSV import on web |
