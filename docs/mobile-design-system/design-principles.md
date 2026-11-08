# Design Principles

These are the core values that guide every Spencare mobile UI decision. They are not aspirational — they constrain what can be built and how.

---

## 1. Financial clarity first

Every screen's primary job is to help the user understand their money, not to look impressive. When there is tension between visual density and legibility, choose legibility. When there is tension between feature richness and comprehension, choose comprehension.

**In practice:**
- Income and expense amounts always use semantic color (green / orange) — never neutral grey.
- Safe-to-Spend is the hero number on the dashboard. Nothing competes with it in visual weight.
- Privacy Mode is a first-class feature: when active, `••••` replaces all amounts consistently.

---

## 2. Explicit over surprising

The app handles real money. Ambiguous interactions are unacceptable. Every destructive or financial write action requires deliberate confirmation. The user must always know what will happen before they tap.

**In practice:**
- Delete or destructive actions require an explicit confirmation dialog.
- Financial write actions (Spensa proposals) require user confirmation in the UI before execution.
- Loading states are always shown — never leave the user looking at stale data with no feedback.

---

## 3. Consistent, not rigid

The design system exists to create consistency, not to prevent good judgment. When a one-off decision would genuinely serve the user better, document the deviation and get it approved. Never silently ignore a standard.

**In practice:**
- Reuse existing inline sub-components (Card, SectionLabel, etc.) before creating new ones.
- If a new pattern is needed, add it to `development-guidelines.md` and `component-guidelines.md` before or alongside the implementation.

---

## 4. Progressive disclosure

Show summary first, detail on demand. The dashboard shows balances and Safe-to-Spend. Transaction detail is one tap away. Goal progress is a number; contribution history is behind a tap.

**In practice:**
- Lists show the essential details (name, amount, date). Avoid showing more than 3 pieces of information in a list row without a deliberately designed layout.
- Error messages name the specific problem. "Something went wrong" is not an error message.

---

## 5. Native, not foreign

The app targets Android. Use Android platform conventions. Bottom navigation bar, back gesture, system status bar integration, edge-to-edge layout, TalkBack accessibility — these are Android conventions and must be respected.

**In practice:**
- The Android system back gesture must always work and must navigate back or dismiss the current screen.
- System bars (status bar, navigation bar) must be handled with `SafeAreaView` from `react-native-safe-area-context`.
- Use `Pressable` (not `TouchableOpacity`) for interactive elements — it supports `android_ripple`.

---

## 6. Honest about limitations

Spencare mobile does not claim capabilities it does not have. Notification capture via NLS is not SMS inbox access. Spensa proposals are not automatic transactions. Privacy Mode masking is enforced at the data layer, not just display.

**In practice:**
- In-app text must accurately describe what the feature does (see `docs/sms-nls-gap-2026-11-08.md`).
- Do not display loading spinners indefinitely — show an error state after a reasonable timeout.
- Never show stale data as if it is current.

---

## 7. Accessible by default

Every new component must pass WCAG 2.1 AA contrast. Every interactive element must meet the 48×48dp minimum touch target. Screen readers (TalkBack) must receive meaningful labels.

**In practice:**
- `accessibilityLabel` is required on every `Pressable` and `TouchableOpacity`.
- Icon-only buttons must have `accessibilityLabel`.
- Financial amounts must have an `accessibilityLabel` that includes both the sign and the currency (e.g., `"Income 500 rupees"`).

---

## 8. Performance is a feature

A financial app that lags loses trust. Avoid unnecessary re-renders. Memoize `StyleSheet.create()` calls that depend on the theme. Use `FlatList` for long lists, never `ScrollView` with `.map()`.

**In practice:**
- `StyleSheet.create(makeXxxStyles(t))` calls are memoized with `useMemo(() => makeXxxStyles(t), [t])`.
- Lists longer than 10 items use `FlatList` with `keyExtractor`.
- `useFocusEffect` is used instead of `useEffect` for data fetches that must refresh on screen focus.
