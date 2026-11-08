# Navigation Guidelines

> **Source:** `apps/mobile/app/(protected)/_layout.tsx`, Expo Router 4, Material Design 3 Navigation bar spec.  
> **Reference:** https://m3.material.io/components/navigation-bar/overview

---

## Navigation Architecture

Spencare uses **Expo Router 4** (file-system routing) with a **bottom tab bar** as the primary navigation pattern.

```
app/
├── index.tsx                    — root redirect (unauthenticated → sign-in)
├── (auth)/                      — auth group (sign-in, sign-up, forgot-password, verify-mfa)
├── (protected)/                 — authenticated group
│   ├── _layout.tsx              — Tab navigator (6 tabs)
│   ├── home.tsx                 — Dashboard
│   ├── transactions.tsx         — Transactions
│   ├── goals.tsx                — Goals
│   ├── budgets.tsx              — Budgets
│   ├── upcoming.tsx             — Upcoming bills
│   ├── spensa.tsx               — AI assistant
│   ├── capture-inbox.tsx        — Notification capture inbox
│   ├── profile.tsx              — Profile
│   └── settings/                — Settings sub-screens (stack within tab)
│       ├── accounts.tsx
│       ├── ai.tsx
│       ├── capture.tsx
│       ├── categories.tsx
│       ├── change-password.tsx
│       └── vehicles.tsx
├── onboarding/                  — First-run onboarding
└── auth/callback.tsx            — Supabase OAuth callback
```

---

## Bottom Tab Bar

### Current tabs (in order)

| Tab | Screen | Icon | Label |
|-----|--------|------|-------|
| 1 | Home | `⌂` (text) | Home |
| 2 | Transactions | `↔` (text) | Transactions |
| 3 | Goals | `⚑` (text) | Goals |
| 4 | Budgets | `◈` (text) | Budgets |
| 5 | Upcoming | `📅` (emoji) | Upcoming |
| 6 | Spensa | (defined in layout) | Spensa |

### Tab bar visual specification

| Property | Value | Token |
|---------|-------|-------|
| Background | `t.tabBarBackground` | `#FFFFFF` / `#1F1F1F` |
| Top border | `t.tabBarBorder` | `#E2E8F0` / rgba(255,255,255,0.10) |
| Height | 60pt | Hardcoded in layout |
| Bottom padding | 8pt | Hardcoded in layout |
| Active tint | `t.tabBarActive` | `#7C3AED` / `#A78BFA` |
| Inactive tint | `t.tabBarInactive` | `#94A3B8` / `#737373` |
| Label font size | `typography.size.xs` = 11pt | — |
| Label weight | `typography.weight.medium` | `"500"` |
| Header | `headerShown: false` | — |

### Material Design 3 requirements (Android)
- Minimum of 3 tabs, maximum of 5 on the bottom bar. Spencare currently has 6 — this may cause crowding on narrow screens. Future sprint should consider consolidating capture-inbox with settings.
- Each icon must have a minimum 24×24dp touch area; the full tab must be ≥48dp tall.
- Active tab indicator: MD3 uses a pill/indicator behind the icon. Current implementation uses color differentiation only. Consider adding an indicator pill for stronger affordance.

---

## Stack Navigation (within tabs)

Settings screens use Expo Router's stack navigation within the protected group. The settings tab (accessed via the profile screen) pushes sub-screens:

```
(protected)/profile.tsx
└── push → settings/accounts.tsx
└── push → settings/ai.tsx
└── push → settings/capture.tsx
└── push → settings/categories.tsx
└── push → settings/change-password.tsx
└── push → settings/vehicles.tsx
```

### Stack screen conventions
- **Back button:** Always visible. Uses the system back gesture AND the header back arrow.
- **Header:** `headerShown: false` is set at the tab level. Stack screens must render their own top bar or use `Stack.Screen options={{ ... }}` within the layout.
- **Transitions:** Use default Expo Router transitions (slide on Android, slide on iOS).

---

## Android Back Behavior

**Rule:** Every screen must handle the Android system back gesture correctly.

| Screen type | Expected back behavior |
|------------|----------------------|
| Root tab screen (Home, Transactions, etc.) | Exit app (or confirm exit dialog) |
| Stack screen pushed over a tab | Pop back to the tab root |
| Modal dialog | Dismiss the dialog |
| Bottom sheet | Dismiss the bottom sheet |
| Auth screen (sign-in) | Minimize app (do not go back to protected area) |

**Expo Router handles most of this automatically** via the file-system route structure. Only override back behavior when absolutely necessary, and document the reason.

---

## Deep Linking

Spencare uses `scheme: "spencare"` (from `app.json`). Deep links follow the Expo Router file-system pattern:

```
spencare://home              → (protected)/home.tsx
spencare://goals             → (protected)/goals.tsx
spencare://capture-inbox     → (protected)/capture-inbox.tsx
spencare://settings/capture  → (protected)/settings/capture.tsx
```

---

## Navigation State Preservation

Expo Router preserves tab state when switching between tabs. Each tab maintains its own navigation stack. This means:
- If the user has scrolled down on the Transactions tab, the scroll position is preserved when they navigate to Goals and back.
- `useFocusEffect` is used to refresh data when a tab regains focus (not `useEffect` which only runs on mount).

---

## Auth Guard

The root `index.tsx` and `_layout.tsx` guards redirect unauthenticated users to `/(auth)/sign-in` and authenticated users to `/(protected)/home`. The auth guard runs on the client — the server does not enforce it.

---

## Rules

1. **Never use `useNavigation` from `@react-navigation/native` directly.** Use `useRouter()` from `expo-router`.
2. **For programmatic navigation use `router.push()`, `router.replace()`, or `router.back()`.**
3. **Never push a tab screen onto the stack from another tab.** Use `router.navigate()` to switch tabs; use `router.push()` for stack screens within a tab.
4. **Modal screens must use `router.dismiss()` or `router.back()` — not `router.navigate()`.** 
5. **Deep links must be tested manually** before marking a feature complete.

---

## Do Not Do

- ❌ Build a custom navigator — Expo Router's file system routing covers all current needs
- ❌ Use `navigation.navigate()` from React Navigation directly
- ❌ Break the Android system back gesture
- ❌ Show a tab that is behind a feature flag without hiding it in `_layout.tsx`
- ❌ Skip `useFocusEffect` for screens that show data that could change while another tab is active
