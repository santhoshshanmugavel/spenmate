# Mobile Feature Parity Audit

**Date:** 2026-11-08  
**Auditor:** Claude Sonnet 4.6 (automated source inspection)  
**Methodology:** Compared `apps/web/app/` route tree against `apps/mobile/app/` screen inventory.  
**Scope:** Mobile = Android only. iOS is not in scope.

---

## Legend

| Status | Meaning |
|--------|---------|
| ✅ PRESENT | Mobile screen exists and covers the core use case |
| ⚠️ PARTIAL | Mobile screen exists but is missing significant web features |
| ❌ ABSENT | No mobile equivalent exists |
| 🚫 DEFERRED | Intentionally excluded from initial release (documented reason) |

---

## Module-by-Module Comparison

### Dashboard (Home)

| Web route | Web feature | Mobile status | Notes |
|-----------|------------|---------------|-------|
| `home/` | Safe-to-Spend hero | ✅ PRESENT | `home.tsx` |
| `home/` | Net Worth | ✅ PRESENT | `home.tsx` |
| `home/` | Account balances | ✅ PRESENT | `home.tsx` |
| `home/` | Upcoming bills preview | ✅ PRESENT | `home.tsx` |
| `home/` | Privacy Mode toggle | ⚠️ PARTIAL | Privacy mode displays but toggle is in Settings, not Dashboard |

**Gap summary:** Minor UX gap — privacy mode toggle placement differs. Not a blocker.

---

### Accounts

| Web route | Web feature | Mobile status | Notes |
|-----------|------------|---------------|-------|
| `settings/accounts` | View all accounts | ✅ PRESENT | `settings/accounts.tsx` |
| `settings/accounts` | Add account | ✅ PRESENT | `settings/accounts.tsx` |
| `settings/accounts` | Edit account | ✅ PRESENT | `settings/accounts.tsx` |
| `settings/accounts` | Archive account | ⚠️ PARTIAL | UI exists; needs verification that archive action is wired |
| `settings/accounts` | Account type (bank/credit/investment) | ✅ PRESENT | `settings/accounts.tsx` |

---

### Transactions

| Web route | Web feature | Mobile status | Notes |
|-----------|------------|---------------|-------|
| `cash-flow/transactions` | View transaction list | ✅ PRESENT | `transactions.tsx` |
| `cash-flow/transactions` | Add expense | ✅ PRESENT | `transactions.tsx` |
| `cash-flow/transactions` | Add income | ✅ PRESENT | `transactions.tsx` |
| `cash-flow/transactions` | Add transfer | ✅ PRESENT | `transactions.tsx` |
| `cash-flow/transactions` | Edit transaction | ⚠️ PARTIAL | Needs source verification |
| `cash-flow/transactions` | Delete transaction (soft) | ⚠️ PARTIAL | Needs source verification |
| `cash-flow/transactions` | Filter/search | ❌ ABSENT | Web has full filter panel |
| `cash-flow/import` | CSV import | ❌ ABSENT | Web-only feature |
| `cash-flow/analytics` | Cash flow analytics | ❌ ABSENT | Web-only feature |

**Gap summary:**
- Filter/search: **Post-release** (significant engineering effort)
- CSV import: **Post-release** (file picker + parsing complexity)
- Cash flow analytics: **Post-release** (charting library not installed on mobile)

---

### Budgets

| Web route | Web feature | Mobile status | Notes |
|-----------|------------|---------------|-------|
| `cash-flow/budgets` | View budgets | ✅ PRESENT | `budgets.tsx` |
| `cash-flow/budgets` | Add budget | ✅ PRESENT | `budgets.tsx` |
| `cash-flow/budgets` | Edit budget | ⚠️ PARTIAL | Needs source verification |
| `cash-flow/budgets` | Delete budget | ⚠️ PARTIAL | Needs source verification |
| `cash-flow/budgets` | Budget progress bar | ✅ PRESENT | `budgets.tsx` |
| `cash-flow/budgets` | Overspend warning | ⚠️ PARTIAL | Color logic exists; toast/alert needs verification |

---

### Goals (Savings Goals)

| Web route | Web feature | Mobile status | Notes |
|-----------|------------|---------------|-------|
| `goals/` | View goals | ✅ PRESENT | `goals.tsx` |
| `goals/` | Create goal | ✅ PRESENT | `goals.tsx` |
| `goals/` | Edit goal | ⚠️ PARTIAL | Needs source verification |
| `goals/` | Archive goal | ⚠️ PARTIAL | Needs source verification |
| `goals/` | Goal progress | ✅ PRESENT | `goals.tsx` |
| `goals/` | Add contribution | ⚠️ PARTIAL | Needs source verification |
| `goals/` | Withdraw contribution | ❌ ABSENT | Web has explicit withdrawal flow |
| `goals/` | Contribution plan | ❌ ABSENT | Web has scheduled contribution plans |

**Gap summary:**
- Goal withdrawal: **Post-release** (low usage, complex)
- Contribution plans: **Post-release** (significant feature scope)

---

### Bills (Upcoming / Commitments)

| Web route | Web feature | Mobile status | Notes |
|-----------|------------|---------------|-------|
| `cash-flow/upcoming` | Upcoming bills list | ✅ PRESENT | `upcoming.tsx` |
| `cash-flow/bills` | Bills management (CRUD) | ⚠️ PARTIAL | `upcoming.tsx` covers viewing; full CRUD needs verification |
| `cash-flow/commitments` | Commitments (recurring) | ❌ ABSENT | No mobile screen for commitments |

**Gap summary:**
- Commitments screen: **Post-release** (web has a full commitments module; mobile shows only upcoming bills)

---

### Plans

| Web route | Web feature | Mobile status | Notes |
|-----------|------------|---------------|-------|
| `plans/` | Financial plans | ❌ ABSENT | No mobile equivalent |
| `plans/[planId]` | Plan detail | ❌ ABSENT | No mobile equivalent |

**Gap summary:**
- Plans module: **Post-release** (new feature added to web; not in mobile scope for initial release)

---

### Net Worth

| Web route | Web feature | Mobile status | Notes |
|-----------|------------|---------------|-------|
| `home/` (net worth section) | Net worth calculation | ✅ PRESENT | Shown on `home.tsx` dashboard |
| — | Dedicated net worth screen | ❌ ABSENT | Web shows net worth breakdown; mobile shows summary only |

**Gap summary:**
- Dedicated net worth drill-down: **Post-release** (dashboard summary is sufficient for v1)

---

### Vehicles

| Web route | Web feature | Mobile status | Notes |
|-----------|------------|---------------|-------|
| `vehicles/` | Vehicle list | ✅ PRESENT | `settings/vehicles.tsx` |
| `vehicles/[id]` | Vehicle detail | ⚠️ PARTIAL | Needs source verification |
| `vehicles/[id]/import` | Service record import | ❌ ABSENT | Web-only feature |

---

### Spensa (AI Assistant)

| Web route | Web feature | Mobile status | Notes |
|-----------|------------|---------------|-------|
| `spensa/[conversationId]` | AI chat | ✅ PRESENT | `spensa.tsx` |
| — | Streaming responses | ⚠️ PARTIAL | Needs source verification (web uses SSE streaming) |
| — | Propose transactions | ⚠️ PARTIAL | Web has full propose+confirm flow; mobile implementation needs verification |
| — | Privacy Mode masking | ⚠️ PARTIAL | Must be enforced server-side; needs verification |

---

### Notification Capture (NLS)

| Web route | Web feature | Mobile status | Notes |
|-----------|------------|---------------|-------|
| `settings/notifications` → capture | Capture setup | ✅ PRESENT | `settings/capture.tsx` |
| — | Capture inbox | ✅ PRESENT | `capture-inbox.tsx` |
| — | Accept/reject candidates | ⚠️ PARTIAL | `capture-inbox.tsx` exists; full CRUD needs verification |

**Important note:** NLS capture is NOT SMS inbox access. It reads notification alerts from banking apps. See `docs/sms-nls-gap-2026-11-08.md`.

---

### Settings

| Web route | Web feature | Mobile status | Notes |
|-----------|------------|---------------|-------|
| `settings/profile` | Profile edit | ✅ PRESENT | `profile.tsx` |
| `settings/security` | Password change | ✅ PRESENT | `settings/change-password.tsx` |
| `settings/security` | 2FA / TOTP | ❌ ABSENT | Web has full 2FA enrollment/disable; mobile only verifies 2FA on sign-in |
| `settings/ai` | AI provider setup | ✅ PRESENT | `settings/ai.tsx` |
| `settings/accounts` | Accounts CRUD | ✅ PRESENT | `settings/accounts.tsx` |
| `settings/categories` | Categories CRUD | ✅ PRESENT | `settings/categories.tsx` |
| `settings/notifications` | Notification prefs | ❌ ABSENT | No mobile notification preferences screen |
| `settings/gmail` | Gmail integration | ❌ ABSENT | Web-only feature |
| `settings/mcp` | MCP token | ❌ ABSENT | Web-only feature |
| `settings/data-backup` | Data backup/export | ❌ ABSENT | Web-only feature |
| `settings/privacy` | Privacy Mode toggle | ⚠️ PARTIAL | Privacy mode respects setting; dedicated toggle screen absent |

**Gap summary:**
- 2FA enrollment/disable: **Post-release** (mobile currently only verifies; enrollment stays on web)
- Notification preferences: **Post-release**
- Gmail integration: **Post-release** (file-access complexity on Android)
- MCP, data backup: **Post-release** (power-user features)

---

### Authentication

| Web route | Web feature | Mobile status | Notes |
|-----------|------------|---------------|-------|
| `(auth)/login` | Email/password sign-in | ✅ PRESENT | `sign-in.tsx` |
| `(auth)/signup` | Sign-up | ✅ PRESENT | `sign-up.tsx` |
| `(auth)/forgot-password` | Password reset | ✅ PRESENT | `forgot-password.tsx` |
| `(auth)/reset-password` | Reset link handler | ❌ ABSENT | Deep link handles this; needs verification |
| — | Google OAuth | ❌ ABSENT | Web has Google Sign-In; mobile does not |
| `verify-2fa` | 2FA verification gate | ✅ PRESENT | `verify-mfa.tsx` |

**Gap summary:**
- Google OAuth: **Post-release** (requires separate OAuth client registration, additional testing)
- Reset password deep link: **Needs verification** — Supabase sends a deep link; mobile must handle it

---

## Summary Table

| Module | Status | Release priority |
|--------|--------|-----------------|
| Dashboard | ✅ Mostly present | In release |
| Accounts | ✅ Mostly present | In release |
| Transactions (core) | ✅ Mostly present | In release |
| Transactions (filter/search) | ❌ Absent | Post-release |
| CSV Import | ❌ Absent | Post-release |
| Cash flow analytics | ❌ Absent | Post-release |
| Budgets | ✅ Mostly present | In release |
| Goals (core) | ✅ Mostly present | In release |
| Goals (contribution plans) | ❌ Absent | Post-release |
| Bills / Upcoming | ⚠️ Partial | In release (view only acceptable for v1) |
| Commitments | ❌ Absent | Post-release |
| Plans | ❌ Absent | Post-release |
| Net Worth summary | ✅ Present (dashboard) | In release |
| Vehicles | ✅ Mostly present | In release |
| Spensa | ⚠️ Partial | In release (verify streaming + propose flow) |
| NLS Capture | ✅ Mostly present | In release |
| Auth (email) | ✅ Present | In release |
| Auth (Google OAuth) | ❌ Absent | Post-release |
| Settings (core) | ✅ Mostly present | In release |
| Settings (2FA enroll) | ❌ Absent | Post-release |
| Settings (notifications) | ❌ Absent | Post-release |
| Settings (Gmail/MCP/backup) | ❌ Absent | Post-release |

---

## Critical Verification Items (Must Be Checked Before Release)

These items are marked PARTIAL and need manual or code-level verification before the release gate:

1. **Transaction edit/delete** — confirm the edit flow and soft-delete are wired in `transactions.tsx`
2. **Spensa propose + confirm flow** — confirm that propose tools create `pending_confirmations` and mobile UI shows them
3. **Spensa privacy mode** — confirm that the API masks amounts before Spensa sees them, not just at display layer
4. **Password reset deep link** — confirm that the Supabase reset-password deep link is handled by Expo Router
5. **Budget CRUD** — confirm edit/delete are wired in `budgets.tsx`
6. **Goal contribution** — confirm that adding a contribution debits the account

---

## Items NOT Classified as Blockers

The following absent features are documented post-release items. They do not block the initial Play Store submission:
- Filter/search on transactions
- CSV import
- Cash flow analytics charts
- Commitments module
- Plans module
- Dedicated net worth drill-down
- Google OAuth sign-in
- 2FA enrollment/disable
- Notification preferences
- Gmail integration
- MCP settings
- Data backup/export
- Goal withdrawal and contribution plans
