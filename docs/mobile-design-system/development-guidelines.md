# Development Guidelines

> This document codifies the patterns, conventions, and anti-patterns in the Spencare mobile codebase. Read it before writing a new screen or modifying an existing one.

---

## File Structure

```
apps/mobile/
├── app/
│   ├── (auth)/                 ← Auth screens (sign-in, sign-up, etc.)
│   ├── (protected)/            ← Authenticated screens (requires session)
│   │   ├── _layout.tsx         ← Tab navigator
│   │   ├── home.tsx
│   │   ├── transactions.tsx
│   │   └── settings/
│   ├── onboarding/             ← First-run onboarding
│   └── auth/callback.tsx
├── lib/
│   ├── theme.ts                ← Design tokens (lightTokens, darkTokens, spacing, etc.)
│   ├── api.ts                  ← API client (fetch wrapper)
│   ├── auth.tsx                ← Auth context provider
│   └── supabase.ts             ← Supabase client
├── android/                    ← Android native project
└── package.json
```

---

## Screen Template

Every new screen must follow this structure:

```typescript
import React, { useState, useEffect, useMemo, useCallback } from "react";
import { View, Text, ScrollView, StyleSheet, Pressable, ActivityIndicator } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useFocusEffect } from "expo-router";
import { useTheme } from "../../lib/theme";
import { spacing, radius, typography, type Theme } from "../../lib/theme";

// ─── Styles ───────────────────────────────────────────────────────────────────

function makeStyles(t: Theme) {
  return StyleSheet.create({
    container: { flex: 1, backgroundColor: t.background },
    content: { padding: spacing.lg },
    // ... screen-specific styles
  });
}

// ─── Component ────────────────────────────────────────────────────────────────

export default function ExampleScreen() {
  const t = useTheme();
  const styles = useMemo(() => makeStyles(t), [t]);

  const [data, setData] = useState<YourDataType | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useFocusEffect(
    useCallback(() => {
      loadData();
    }, [])
  );

  async function loadData() {
    setLoading(true);
    setError(null);
    try {
      const result = await api.getYourData();
      setData(result);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load data.");
    } finally {
      setLoading(false);
    }
  }

  if (loading) {
    return (
      <SafeAreaView style={styles.container}>
        <View style={{ flex: 1, justifyContent: "center", alignItems: "center" }}>
          <ActivityIndicator size="large" color={t.primary} />
        </View>
      </SafeAreaView>
    );
  }

  if (error) {
    return (
      <SafeAreaView style={styles.container}>
        <View style={{ flex: 1, justifyContent: "center", alignItems: "center", padding: spacing.xl }}>
          <Text style={{ color: t.destructive, textAlign: "center" }}>{error}</Text>
          <Pressable onPress={loadData} style={{ marginTop: spacing.lg }} accessibilityRole="button" accessibilityLabel="Retry">
            <Text style={{ color: t.primary, fontWeight: typography.weight.semibold }}>Try again</Text>
          </Pressable>
        </View>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={styles.container}>
      <ScrollView contentContainerStyle={styles.content}>
        {/* screen content */}
      </ScrollView>
    </SafeAreaView>
  );
}
```

---

## Theme Usage Rules

1. **Call `useTheme()` once per component** — at the top level, not inside loops or sub-renders.
2. **Pass `t: Theme` to StyleSheet factory functions** — do not call `useTheme()` inside `makeXxxStyles`.
3. **Memoize StyleSheet calls**: `useMemo(() => makeStyles(t), [t])`.
4. **Never hardcode color values** — always use theme tokens.

---

## Data Fetching Rules

1. **Use `useFocusEffect` + `useCallback`** for screens that need to refresh when re-focused.
2. **Use `useEffect`** only for fetches that happen once on mount (not tabs).
3. **Never fetch in render** — all fetches go in `useEffect`, `useFocusEffect`, or event handlers.
4. **Always handle loading + error states** — a screen is not complete without them.
5. **API client** (`lib/api.ts`) handles auth headers and 401 redirects. Use it, do not use `fetch` directly.

---

## Financial Data Rules

These are invariants from `CLAUDE.md` §9, restated for mobile context:

- **Minor units everywhere.** API returns `amount_minor` as integer. Display with `formatMoney(minor)`.
- **Never floating-point arithmetic** on amounts. `Math.round(parseFloat(input) * 100)` to convert to minor.
- **Transfers are not income/expense.** Filter `transfer_pair_id IS NULL` server-side.
- **Soft-delete aware.** `deleted_at IS NULL` is applied server-side by all mobile API routes.
- **Privacy mode.** When `privacyMode === true`, display `"••••"` for all amounts.

---

## State Management

There is no Redux, Zustand, or other state management library. State is local to each screen via `useState`. Data is re-fetched on focus.

For user preferences that need to persist across screens (privacy mode, theme preference):
- Stored in the user's profile on the server
- Fetched per-screen via `useFocusEffect`
- `ThemePreferenceProvider` in `lib/theme.ts` handles dark/light mode locally

Do not add a state management library before the initial release.

---

## Navigation Rules

1. **`router.push()`** for navigating to a new screen (adds to stack).
2. **`router.replace()`** for replacing the current screen (auth flows, post-submit redirects).
3. **`router.back()`** for going back.
4. **Never use `useNavigation()` from `@react-navigation/native`** — use `useRouter()` from `expo-router`.

---

## Code Style

- TypeScript strict mode is on. No `any` types without a comment explaining why.
- `async/await` over `.then()` chains.
- Named exports for screens (required by Expo Router).
- Destructure props at the function signature.
- No default exports from non-screen files (components, utils).

---

## Adding a New Screen

1. Create the file at the correct path under `app/`
2. Follow the screen template above
3. Add the route to `_layout.tsx` if it's a tab screen
4. Test: loading state, error state, empty state, populated state, privacy mode
5. Add `accessibilityRole` and `accessibilityLabel` to all interactive elements
6. Test on a 360dp viewport

---

## Do Not Do

- ❌ Hardcode color values — always use theme tokens
- ❌ Use `fetch` directly — use `lib/api.ts`
- ❌ Call `useTheme()` inside a StyleSheet factory function
- ❌ Create a screen without loading + error states
- ❌ Store sensitive data (auth tokens, amounts) in `AsyncStorage` unencrypted
- ❌ Use `useEffect` for tab-screen data that should refresh on focus — use `useFocusEffect`
- ❌ Add state management, animation, or icon libraries before release
