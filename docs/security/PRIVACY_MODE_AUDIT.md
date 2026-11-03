# Privacy Mode Audit

**Audit:** Spencare Phase-25 Enterprise Security Audit  
**Date:** 2026-11-03

---

## What Privacy Mode Does

Privacy Mode is a per-user toggle stored in `profiles.privacy_mode_enabled`. When active:

1. All financial figures in the **web UI** are replaced with masked values  
2. Spensa (AI) receives masked figures — it cannot reconstruct real amounts  
3. **Mobile API** endpoints zero out all `amount_minor` / `minorUnits` fields in responses  
4. Microsoft Clarity session recording is disabled (users are not tracked)  

Privacy Mode is enforced at the **data layer**, not just the display layer. The design goal: even if a client-side rendering bug occurred, sensitive financial values would not be present in the API response.

---

## Enforcement Points (post-remediation)

### 1. Web App — Server Components

Server Components query `profiles.privacy_mode_enabled` in the Supabase client and pass it as a prop to child components. The display layer substitutes `•••` for any financial value when `privacyMode === true`.

**Status:** ✅ Implemented

### 2. Mobile API — Dashboard (`/api/mobile/dashboard`)

**Pre-remediation issue:** `safeToSpend` was masked by spreading a wrong-shaped object; nested `Money` objects with `.minorUnits` fields were not zeroed. `netWorth` used wrong field names.

**Fix:** Added `maskPrivacyAmounts<T>(obj: T): T` recursive helper:

```typescript
function maskPrivacyAmounts<T>(obj: T): T {
  if (typeof obj !== "object" || obj === null) return obj;
  if (Array.isArray(obj)) return obj.map(maskPrivacyAmounts) as unknown as T;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
    if (k === "minorUnits" || k.endsWith("_minor") || k.endsWith("Minor")) {
      out[k] = 0;
    } else {
      out[k] = maskPrivacyAmounts(v);
    }
  }
  return out as T;
}
```

Applied to `summary.safeToSpend`, `summary.netWorth`, and all per-account balance fields.

**Status:** ✅ Remediated

### 3. Mobile API — Transactions (`/api/mobile/transactions`)

**Pre-remediation issue:** Privacy mode not queried; all `amount_minor` values returned.

**Fix:** Route queries `profiles.privacy_mode` via `ctx.supabase.from("profiles")...maybeSingle()`. When enabled:

```typescript
amount_minor: privacyMode ? 0 : t.amount_minor,
```

**Status:** ✅ Remediated

### 4. Mobile API — Goals (`/api/mobile/goals`)

**Pre-remediation issue:** Privacy mode not queried; `target_amount_minor` and `saved_amount_minor` returned as-is.

**Fix:** Same pattern as transactions. When privacy mode enabled:

```typescript
target_amount_minor: privacyMode ? 0 : g.target_amount_minor,
saved_amount_minor: privacyMode ? 0 : g.saved_amount_minor,
```

**Status:** ✅ Remediated

### 5. Mobile API — Accounts (`/api/mobile/accounts`)

**Pre-remediation issue:** Account balances not masked.

**Fix:** All balance fields zeroed when privacy mode active:

```typescript
balance_minor: privacyMode ? 0 : a.balance_minor,
credit_limit_minor: privacyMode ? 0 : a.credit_limit_minor,
credit_used_minor: privacyMode ? 0 : a.credit_used_minor,
market_value_minor: privacyMode ? 0 : a.market_value_minor,
```

**Status:** ✅ Remediated

### 6. Spensa AI Chat (`/api/spensa/chat`)

Privacy Mode is enforced server-side before the AI sees any data. When active:

- Tool responses that return financial data are passed through `maskPrivacyAmounts` before being returned to the AI model
- The AI cannot reconstruct original amounts from its tool results

**Status:** ✅ Implemented (pre-existing)

### 7. Notification System

Notifications containing financial figures (budget alerts, balance warnings) do **not** suppress amounts when privacy mode is active. This is by design — notifications are delivered to the user's own devices (Telegram, email, in-app) and the user has consented to receiving those notifications.

**Status:** ✅ By design

---

## Privacy Mode Invariant

> Privacy Mode is enforced at the data layer, not just the display layer.

This means:
- No financial amounts should appear in API responses when `privacy_mode_enabled = true`
- Amounts zeroed in responses: `amount_minor`, `balance_minor`, `target_amount_minor`, `saved_amount_minor`, `credit_limit_minor`, `credit_used_minor`, `market_value_minor`, `minorUnits` (Money object field)
- Non-financial metadata (transaction IDs, merchant names, categories, dates, account names) are **not** masked

---

## Gaps and Accepted Risks

| Gap | Risk | Decision |
|-----|------|----------|
| Merchant names and category names visible in transaction list when privacy mode on | Low — these are not financial values | Accepted — masking merchant names would break the transaction list UI |
| Bill amounts visible in upcoming bills API | Medium | **Recommended fix:** add privacy mode masking to `/api/mobile/upcoming` |
| Budget limits visible in budgets API | Medium | **Recommended fix:** add privacy mode masking to `/api/mobile/budgets` |
