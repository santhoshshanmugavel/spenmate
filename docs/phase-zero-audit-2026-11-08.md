# Phase Zero — Mobile App Audit & Traceability Matrix
**Date:** 2026-11-08  
**Branch:** main

---

## 1. Mobile App File Inventory

### Auth screens (`app/(auth)/`)
| File | Purpose | Status |
|------|---------|--------|
| `_layout.tsx` | Auth route group layout | ✅ |
| `sign-in.tsx` | Email + password + Google sign-in | ✅ |
| `sign-up.tsx` | New account registration | ✅ |
| `forgot-password.tsx` | Password reset request | ✅ |
| `verify-mfa.tsx` | TOTP 2FA challenge | ✅ |

### Protected screens (`app/(protected)/`)
| File | Purpose | Status |
|------|---------|--------|
| `_layout.tsx` | Tab bar (7 visible tabs) | ✅ |
| `home.tsx` | Dashboard — STS, cash flow, accounts, goals, budgets, bills | ⚠️ Net Worth data fetched but NOT rendered |
| `transactions.tsx` | Transaction list + add/edit/delete + filter | ✅ |
| `budgets.tsx` | Budget list + add/edit/delete | ✅ |
| `goals.tsx` | Goal list + contribute/withdraw/edit/archive | ✅ |
| `upcoming.tsx` | Bills + commitments + mark paid/skip | ✅ |
| `spensa.tsx` | AI chat with SSE streaming | ✅ |
| `profile.tsx` | Profile + privacy mode toggle | ✅ |
| `settings/accounts.tsx` | Account list + add/edit/archive | ✅ |
| `settings/ai.tsx` | AI provider connect/update/disconnect | ✅ |
| `settings/categories.tsx` | Category list + add/edit/delete | ✅ |
| `settings/change-password.tsx` | Change password (current + new) | ✅ |
| `settings/vehicles.tsx` | Vehicle list + detail + fuel/expenses/maintenance/docs | ✅ |
| `settings/capture.tsx` | Notification capture settings | ✅ |
| `capture-inbox.tsx` | ATC candidate review inbox | ✅ |

### Other screens
| File | Purpose | Status |
|------|---------|--------|
| `index.tsx` | Root redirect — checks onboarding status | ✅ |
| `_layout.tsx` | Root layout — AuthProvider + ThemeProvider | ✅ |
| `auth/callback.tsx` | Google OAuth callback | ✅ |
| `onboarding/_layout.tsx` | Onboarding group layout | ✅ |
| `onboarding/index.tsx` | First-run wizard | ✅ |

### Lib files
| File | Purpose | Status |
|------|---------|--------|
| `lib/api.ts` | Typed fetch wrapper — all `/api/mobile/*` endpoints | ✅ 3-attempt retry, idempotency keys |
| `lib/auth.tsx` | AuthProvider + SecureStore token persistence | ✅ |
| `lib/supabase.ts` | Supabase client (mobile anon key, session storage) | ✅ |
| `lib/theme.ts` | Light/dark tokens, spacing, typography, radius | ✅ |
| `lib/captureModule.ts` | Native Android notification capture bridge | ✅ |

---

## 2. Web → Mobile Traceability Matrix

| Web Route | Web Feature | Mobile Screen | Mobile Status | Gap |
|-----------|-------------|---------------|---------------|-----|
| `/home` | Dashboard (STS, Net Worth, accounts, upcoming) | `home.tsx` | ⚠️ Partial | Net Worth card missing (data present in API response) |
| `/cash-flow/transactions` | Transaction list + add/edit/delete + detail dialog + capture candidates | `transactions.tsx` + `capture-inbox.tsx` | ⚠️ Partial | No transaction detail screen; capture candidates split to separate tab |
| `/cash-flow/budgets` | Budget dashboard + add/edit/delete + apply-to-upcoming | `budgets.tsx` | ✅ Functional | No apply-to-upcoming shortcut |
| `/cash-flow/bills` | Bills list + add/edit/delete/mark-paid | `upcoming.tsx` | ✅ Functional | Bills and commitments merged; no separate bills tab |
| `/cash-flow/commitments` | Commitments + mark paid/skip/pause/resume | `upcoming.tsx` | ✅ Functional | — |
| `/cash-flow/analytics` | Cash flow analytics by category/period | **MISSING** | ❌ | Entire analytics screen absent |
| `/cash-flow/import` | CSV import | N/A | N/A | Mobile uses notification capture; not needed |
| `/goals` | Goals grid + contribute/withdraw/edit/archive + contribution plans | `goals.tsx` | ⚠️ Partial | No contribution plan UI; no goal detail dialog |
| `/spensa` | AI chat + conversation history | `spensa.tsx` | ⚠️ Partial | Needs audit of history/session handling |
| `/settings/accounts` | Account list + add/edit/archive | `settings/accounts.tsx` | ✅ Functional | — |
| `/settings/ai` | AI provider settings | `settings/ai.tsx` | ✅ Functional | — |
| `/settings/categories` | Category CRUD | `settings/categories.tsx` | ✅ Functional | — |
| `/settings/profile` | Profile + timezone + currency | `profile.tsx` | ✅ Functional | — |
| `/settings/security` | Password change + 2FA management | `settings/change-password.tsx` | ⚠️ Partial | No 2FA setup/disable UI on mobile |
| `/settings/privacy` | Privacy mode toggle | `profile.tsx` | ✅ Functional | Embedded in profile, not dedicated screen |
| `/settings/notifications` | Notification preferences + channels | **MISSING** | ❌ | Entire notifications settings absent |
| `/settings/data-backup` | Export / import data | **MISSING** | ❌ | Absent |
| `/settings/gmail` | Gmail OAuth connection | **MISSING** | ❌ | Absent |
| `/settings/mcp` | MCP token management | N/A | N/A | Not applicable to mobile |
| `/vehicles` | Vehicle list | `settings/vehicles.tsx` | ✅ Functional | Placed in settings not dedicated tab |
| `/vehicles/[id]` | Vehicle detail + fuel + expenses + maintenance + docs | `settings/vehicles.tsx` | ✅ Functional | All combined in one large screen |
| `/plans` | Financial plans | **MISSING** | ❌ | Absent (newer feature) |

---

## 3. API Endpoint Coverage

### Auth
| Endpoint | Mobile API call | Status |
|----------|----------------|--------|
| `POST /auth/sign-in` | `api.signIn` | ✅ |
| `POST /auth/sign-up` | `api.signUp` | ✅ |
| `POST /auth/forgot-password` | `api.forgotPassword` | ✅ |
| `POST /auth/change-password` | `api.changePassword` | ✅ |
| `POST /auth/verify-2fa` | `api.verifyMfa` | ✅ |
| `POST /auth/sign-out` | `api.signOut` | ✅ |
| `POST /auth/refresh` | `api.refresh` | ✅ |
| `POST /auth/google` | `api.googleAuth` | ✅ |

### Data
| Endpoint | Mobile API call | Status |
|----------|----------------|--------|
| `GET /dashboard` | `api.getDashboard` | ✅ |
| `GET/POST/PATCH /transactions` | `api.getTransactions / createTransaction / updateTransaction / deleteTransaction` | ✅ |
| `GET/POST/PATCH /goals` | `api.getGoals / createGoal / updateGoal / archiveGoal / addContribution / withdrawGoal` | ✅ |
| `GET/POST/PATCH /budgets` | `api.getBudgets / createBudget / updateBudget / deleteBudget` | ✅ |
| `GET/POST/PATCH /bills` | `api.getBills / createBill / markBillPaid / updateBill / deleteBill` | ✅ |
| `GET/POST/PATCH /commitments` | `api.getUpcoming / createCommitment / pauseCommitment / resumeCommitment / markCommitmentPaid / skipCommitmentOccurrence` | ✅ |
| `GET/POST/PATCH /accounts` | `api.getAccounts / createAccount / updateAccount / archiveAccount` | ✅ |
| `GET/POST/PATCH /categories` | `api.getCategories / createCategory / updateCategory / deleteCategory` | ✅ |
| `GET/POST/PATCH /vehicles` | `api.listVehicles / createVehicle / getVehicle / updateVehicle / deleteVehicle` | ✅ |
| `GET/POST/PATCH /vehicles/:id/fuel-entries` | `api.listFuelEntries / addFuelEntry / editFuelEntry / deleteFuelEntry` | ✅ |
| `GET/POST /vehicles/:id/expenses` | `api.listExpenses / addExpense / deleteExpense` | ✅ |
| `GET/POST /vehicles/:id/maintenance` | `api.listMaintenance / addMaintenance / deleteMaintenance` | ✅ |
| `GET/POST /vehicles/:id/documents` | `api.listDocuments / addDocument / deleteDocument` | ✅ |
| `GET/PATCH /vehicles/:id/reminders` | `api.listReminders / dismissReminder` | ✅ |
| `GET/POST /profile/me` | `api.getProfile / updateProfile` | ✅ |
| `GET/PATCH /profile/privacy-mode` | `api.getPrivacyMode / updatePrivacyMode` | ✅ |
| `GET/POST/PATCH /ai-provider` | `api.getAiProvider / connectAiProvider / updateAiProviderKey / disconnectAiProvider` | ✅ |
| `GET/PATCH /capture/candidates` | `api.listCaptureCandidates / dismissCaptureCandidate / editCaptureCandidate / acceptCaptureCandidate` | ✅ All calls via `patch()` wrapper (retry + idempotency key) |
| `POST /spensa` | `api.spensaChat` | ⚠️ Raw fetch — SSE stream, no retry (correct for streaming) |
| `GET/POST /onboarding` | `api.getOnboardingStatus / saveOnboardingStep / completeOnboarding` | ✅ |

---

## 4. Sprint 1 Release Blockers Status

| Blocker | Status | Notes |
|---------|--------|-------|
| Login fails after screen lock (OFreezer) | ✅ Fixed | 3-attempt OFreezer retry on all verbs |
| POST retry idempotency | ✅ Fixed | `X-Idempotency-Key` header on all POST/PATCH/PUT/DELETE; server dedup pending |
| `put()` / `del()` missing retry | ✅ Fixed | 3-attempt retry added |
| Session persistence across app restart | ✅ Implemented | `lib/auth.tsx` uses SecureStore |
| Token refresh | ✅ Implemented | `api.refresh` wired in AuthProvider |
| Build config (Expo Dev Client vs production) | ⚠️ Needs verify | Signed build not tested |

---

## 5. Missing Screens for Sprint 3

Priority order (highest value first):

1. **Net Worth card on Home** — data already returned by `getDashboard`; just need a UI card
2. **Transaction detail screen** — web has a full detail dialog with edit/delete; mobile has no tap-to-view
3. **Cash Flow Analytics** — no equivalent on mobile at all
4. **Settings: Notifications** — users cannot manage Telegram/email prefs on mobile
5. **Goal contribution plan UI** — API exists (`api.createGoalContributionPlan` missing from mobile api.ts)
6. **Settings: Data Backup** — export not available on mobile
7. **Settings: Gmail** — Gmail connection not manageable from mobile
8. **Plans** — entirely absent from mobile

---

## 6. Missing Features — Sprint Classification

| # | Feature | Classification | Rationale |
|---|---------|---------------|-----------|
| 1 | **Net Worth card on Home** | **Required-for-launch** | Core financial metric; data already in `getDashboard` response; just needs a UI card. Users will notice its absence immediately — the web home prominently shows it. |
| 2 | **Transaction detail screen** | Required-post-release | List + add + swipe-edit works for Sprint 1. A dedicated detail/edit screen is a Sprint 2 quality-of-life improvement, not a blocker. |
| 3 | **Cash Flow Analytics** | Required-post-release | No mobile equivalent of `/cash-flow/analytics`. Important for power users but doesn't block daily tracking. Sprint 3 target. |
| 4 | **Settings: Notifications** | Required-post-release | Users can configure Telegram/email on web; mobile-only users cannot manage channels. Blocking for a pure-mobile user. Sprint 2. |
| 5 | **Goal contribution plan UI** | Optional | Manual contributions work. Contribution plans are advanced; most users won't miss them at launch. |
| 6 | **Settings: Data Backup** | Optional | Export/import accessible via web. Not needed for mobile-only use. |
| 7 | **Settings: Gmail** | Optional | Gmail connection manageable on web. Mobile has notification capture as the primary ingestion path. |
| 8 | **Plans** | Optional | Newer feature; not part of core daily finance tracking flow. |

**Summary:** 1 Required-for-launch (Net Worth card), 3 Required-post-release (transaction detail, analytics, notifications settings), 4 Optional.

## 7. Known Technical Debt

| Item | File | Severity |
|------|------|----------|
| `spensaChat` raw fetch (intentional for SSE) | `lib/api.ts:946` | Low — by design |
| No server-side idempotency key deduplication | Web API routes | High — migration prepared at `supabase/migrations/20261108000001_mobile_idempotency_keys.sql`, not yet applied |
| `verify-mfa` TOTP code is single-use; retrying it after a freeze would fail | `lib/api.ts:794` | Medium — TOTP server rejects replayed codes; retry is harmless (gets 422) but wastes time |
| ~~Two app packages~~ — RESOLVED: single `com.spencare.app` confirmed | — | — |
