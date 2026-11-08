# Screen State Guidelines

> Every screen in Spencare must handle all states that can realistically occur. A screen is not complete because its default state renders correctly.

---

## Required States Per Screen

| State | Required for | Notes |
|-------|-------------|-------|
| Loading | All data-fetching screens | Show spinner, block interaction |
| Empty | All list/collection screens | Show empty state with CTA where applicable |
| Error | All network-dependent screens | Show message + retry action |
| Offline | All network-dependent screens | Distinguish "no network" from "server error" |
| Default (populated) | All screens | The normal functional state |
| Privacy Mode | All screens showing amounts | Show `••••` for every currency value |

---

## Loading State

**Full-screen loading (initial load):**
```typescript
if (loading) {
  return (
    <View style={{ flex: 1, justifyContent: "center", alignItems: "center", backgroundColor: t.background }}>
      <ActivityIndicator size="large" color={t.primary} accessibilityLabel="Loading" />
    </View>
  );
}
```

**Pull-to-refresh (subsequent refresh — not full-screen):**
Use `RefreshControl` on `ScrollView`. The screen continues showing stale data while refreshing.

**Inline loading (button action):**
Disable the button, show `ActivityIndicator` inside it. Do NOT replace the entire screen with a spinner for a simple write action.

**Rules:**
- Never show a full-screen spinner for a background refresh. Only for the initial load.
- Never show a full-screen spinner for more than 10 seconds without a timeout error state.
- Loading must disable interactive elements that could trigger a second request.

---

## Empty State

An empty state is shown when data loads successfully but returns zero items.

**Structure:**
```typescript
<View style={{ flex: 1, justifyContent: "center", alignItems: "center", padding: spacing.xxl }}>
  <Text style={{ fontSize: typography.size.lg, fontWeight: typography.weight.semibold, color: t.foreground, textAlign: "center", marginBottom: spacing.sm }}>
    {emptyTitle}
  </Text>
  <Text style={{ fontSize: typography.size.base, color: t.foregroundMuted, textAlign: "center", marginBottom: spacing.xl }}>
    {emptySubtitle}
  </Text>
  {ctaLabel && (
    <Pressable onPress={onCta} style={styles.ctaButton} accessibilityRole="button">
      <Text style={styles.ctaLabel}>{ctaLabel}</Text>
    </Pressable>
  )}
</View>
```

| Screen | Empty title | Subtitle | CTA |
|--------|------------|---------|-----|
| Transactions | "No transactions yet" | "Tap + to add your first transaction." | Add transaction |
| Goals | "No goals yet" | "Create a goal to start saving." | Create goal |
| Budgets | "No budgets yet" | "Set a budget to track your spending." | Create budget |
| Upcoming | "Nothing upcoming" | "Bills and upcoming payments appear here." | — |
| Capture inbox | "No capture events" | "Notification alerts from your bank will appear here." | — |

---

## Error State

**Network error (no connectivity):**
```typescript
// Distinguish no network from server error
const isNetworkError = error.message?.includes("Network request failed") ||
                       error.message?.includes("Failed to fetch");

<View style={{ padding: spacing.lg, backgroundColor: t.destructiveSubtle, borderRadius: radius.md, margin: spacing.lg }}>
  <Text style={{ color: t.destructive, fontWeight: typography.weight.semibold, fontSize: typography.size.base }}>
    {isNetworkError ? "Could not connect" : "Something went wrong"}
  </Text>
  <Text style={{ color: t.destructive, fontSize: typography.size.sm, marginTop: spacing.xs }}>
    {isNetworkError
      ? "Check your internet connection and try again."
      : error.message || "Please try again."}
  </Text>
  <Pressable onPress={onRetry} style={styles.retryButton} accessibilityRole="button" accessibilityLabel="Retry">
    <Text style={styles.retryLabel}>Try again</Text>
  </Pressable>
</View>
```

**Rules:**
- Always show a Retry button for network errors.
- Distinguish "no network" from "server error" in the message text.
- Never show a raw API error message to the user — sanitize to a human-readable message.
- After 3 failed retries, suggest the user check their connection or try later.

---

## Offline State

Spencare does not currently implement offline data persistence. When the network is unavailable:
1. Show the last cached data (from the most recent successful fetch, stored in React state) with a banner indicating it may be stale.
2. If no cached data exists, show the error state.

**Future:** When offline caching is implemented, the offline state should show a persistent banner: "You're offline — showing last synced data."

---

## Privacy Mode State

When `privacyMode === true`:
- Replace every currency amount with `"••••"`
- Replace account balance with `"••••"`
- Replace net worth components with `"••••"`
- Do NOT remove the labels (account name, transaction type) — only amounts are masked

```typescript
function formatAmount(minor: number, currency: string, privacyMode: boolean): string {
  if (privacyMode) return "••••";
  // ... normal formatting
}
```

The privacy mode value must be fetched from the API (`/api/mobile/dashboard` returns `privacyMode`). Never infer it client-side only.

---

## Permission Denied State

For screens requiring Notification Access (`capture.tsx`, `capture-inbox.tsx`):

```typescript
// When BIND_NOTIFICATION_LISTENER_SERVICE permission is not granted
<View style={{ flex: 1, justifyContent: "center", alignItems: "center", padding: spacing.xxl }}>
  <Text style={{ fontSize: typography.size.lg, fontWeight: typography.weight.semibold, textAlign: "center", color: t.foreground, marginBottom: spacing.sm }}>
    Notification access required
  </Text>
  <Text style={{ fontSize: typography.size.base, color: t.foregroundMuted, textAlign: "center", marginBottom: spacing.xl }}>
    Allow Spencare to read notification alerts in your phone's Settings.
  </Text>
  <Pressable onPress={openNotificationSettings} accessibilityRole="button">
    <Text style={{ color: t.primary, fontWeight: typography.weight.semibold }}>
      Open Settings
    </Text>
  </Pressable>
</View>
```

---

## First-Time User State

Screens that the user has not yet configured (e.g., no accounts set up) should show a first-run prompt, not an empty state. The distinction:
- **Empty state:** "You have no transactions." (data exists, the list is empty)
- **First-time state:** "Set up your first account to get started." (prerequisite not completed)

Onboarding handles the main first-time flows. Individual screens handle post-onboarding first-time states.

---

## Partial Data State

When a screen loads some data but other data fails:
- Show the available data.
- Show an inline error for the failed section only.
- Do NOT fail the entire screen for one failed section.

---

## Expired Session State

When an API call returns 401:
- Clear the local session.
- Redirect to `/(auth)/sign-in` via `router.replace()`.
- Show a brief message: "Your session expired. Please sign in again."

The `api.ts` client handles this transparently for most routes. Screens should not need to handle 401 manually.

---

## State Machine Summary

```
Screen mounts
│
├── loading = true → show ActivityIndicator (full-screen)
│
├── fetch succeeds
│   ├── data.length === 0 → show EmptyState
│   └── data.length > 0  → show List/Content
│
└── fetch fails
    ├── isNetworkError → show "Could not connect" + retry
    └── isServerError → show specific error message + retry
```

For refresh (pull-to-refresh or focus-triggered):
- Keep showing the existing data.
- Show `RefreshControl` spinner.
- Replace data on success; show a toast/snackbar on failure (do not replace the whole screen).
