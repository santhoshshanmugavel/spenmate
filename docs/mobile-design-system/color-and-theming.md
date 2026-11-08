# Color and Theming

> **Source of truth:** `apps/mobile/lib/theme.ts`  
> Never hardcode a color value. Always use `useTheme()` and reference a named token.

---

## Token Architecture

```
lib/theme.ts
├── lightTokens       — full token map for light mode
├── darkTokens        — full token map for dark mode
├── radius            — border-radius scale (not theme-dependent)
├── spacing           — spacing scale (not theme-dependent)
├── typography        — type scale (not theme-dependent)
├── ThemePreferenceProvider — wraps the app; persists preference to SecureStore
├── useTheme()        — returns current Theme (light or dark tokens)
└── useThemePreference() — returns {preference, setPreference, t}
```

**Usage in every screen and component:**
```typescript
import { useTheme, spacing, radius, typography } from "@/lib/theme";

function MyComponent() {
  const t = useTheme();
  // ...
  return <View style={{ backgroundColor: t.card, padding: spacing.lg }} />;
}
```

**Memoize StyleSheet when the theme token is the only dependency:**
```typescript
const styles = useMemo(() => makeStyles(t), [t]);
```

---

## Light Theme Tokens

| Token | Hex | Purpose |
|-------|-----|---------|
| `background` | `#FFFFFF` | Full-screen page background |
| `backgroundSubtle` | `#F7F7F7` | Muted section backgrounds, header zones |
| `card` | `#FFFFFF` | Card and list-item surfaces |
| `surfaceElevated` | `#FFFFFF` | Elevated surfaces (bottom sheets, modals) |
| `surfaceOverlay` | `#FAFAFA` | Overlay backgrounds |
| `foreground` | `#2A2A2A` | Primary body text |
| `foregroundMuted` | `#737373` | Secondary labels, metadata |
| `foregroundSubtle` | `#9E9E9E` | Placeholders, tertiary labels, disabled text |
| `primary` | `#7C3AED` | Brand violet — CTA buttons, active tab, links |
| `primaryForeground` | `#FFFFFF` | Text on primary-colored surfaces |
| `primarySubtle` | `#F5F0FF` | Tinted chip backgrounds, selected rows |
| `destructive` | `#DC2626` | Delete, error state, danger |
| `destructiveFg` | `#FFFFFF` | Text on destructive surfaces |
| `destructiveSubtle` | `#FEF2F2` | Error banner backgrounds |
| `destructiveBorder` | `#FECACA` | Error input borders |
| `income` | `#16A34A` | Income amounts, positive delta |
| `incomeFg` | `#FFFFFF` | Text on income-colored badges |
| `incomeSubtle` | `#F0FDF4` | Income row backgrounds |
| `expense` | `#C2410C` | Expense amounts, negative delta |
| `expenseFg` | `#FFFFFF` | Text on expense-colored badges |
| `expenseSubtle` | `#FFF7ED` | Expense row backgrounds |
| `warning` | `#B45309` | Warning states |
| `warningFg` | `#FFFFFF` | Text on warning surfaces |
| `warningSubtle` | `#FFFBEB` | Warning banner backgrounds |
| `border` | `#E5E5E5` | Card borders, input borders, dividers |
| `separator` | `#F1F5F9` | List row dividers (subtle blue-grey) |
| `tabBarBackground` | `#FFFFFF` | Tab bar surface |
| `tabBarBorder` | `#E2E8F0` | Tab bar top border |
| `tabBarActive` | `#7C3AED` | Active tab icon and label |
| `tabBarInactive` | `#94A3B8` | Inactive tab icon and label |

---

## Dark Theme Tokens

| Token | Hex | Mapping |
|-------|-----|---------|
| `background` | `#1F1F1F` | Deep dark base |
| `backgroundSubtle` | `#383838` | Slightly lighter than base |
| `card` | `#2B2B2B` | Card surface |
| `surfaceElevated` | `#303030` | Elevated modal/sheet surface |
| `surfaceOverlay` | `#353535` | Overlay |
| `foreground` | `#F2F2F2` | Primary text on dark |
| `foregroundMuted` | `#9E9E9E` | Muted text |
| `foregroundSubtle` | `#737373` | Placeholder text |
| `primary` | `#A78BFA` | Lighter violet for legibility on dark |
| `primaryForeground` | `#1F1040` | Deep background for primary surfaces |
| `primarySubtle` | `#3A2960` | Tinted background chips |
| `destructive` | `#F87171` | Lightened red for dark bg |
| `income` | `#4ADE80` | Lightened green for dark bg |
| `expense` | `#FB923C` | Lightened orange for dark bg |
| `warning` | `#FBBF24` | Lightened amber |
| `border` | `rgba(255,255,255,0.10)` | Subtle white alpha border |
| `separator` | `rgba(255,255,255,0.06)` | Very subtle divider |
| `tabBarBackground` | `#1F1F1F` | Tab bar matches page bg |
| `tabBarActive` | `#A78BFA` | Lighter violet active tab |
| `tabBarInactive` | `#737373` | Muted inactive tab |

---

## Theme Preference

The user can override the OS theme via Settings. Preference is persisted to `expo-secure-store`.

| Preference value | Behavior |
|-----------------|---------|
| `"system"` | Follows OS dark/light mode (default) |
| `"light"` | Always light regardless of OS |
| `"dark"` | Always dark regardless of OS |

---

## Semantic Token Usage Rules

### ALWAYS use the semantic token, not the hex value

| ✅ Correct | ❌ Wrong |
|-----------|---------|
| `color: t.foreground` | `color: "#2A2A2A"` |
| `backgroundColor: t.card` | `backgroundColor: "#FFFFFF"` |
| `borderColor: t.border` | `borderColor: "rgba(0,0,0,0.1)"` |

### Pick the right semantic token

| Use case | Token |
|---------|-------|
| Page background | `t.background` |
| Card/list-item surface | `t.card` |
| Secondary sections, header | `t.backgroundSubtle` |
| Body text | `t.foreground` |
| Labels, timestamps | `t.foregroundMuted` |
| Placeholders, hints | `t.foregroundSubtle` |
| Primary action, link, active state | `t.primary` |
| CTA button text | `t.primaryForeground` |
| Positive amount (income) | `t.income` |
| Negative amount (expense) | `t.expense` |
| Delete / danger | `t.destructive` |
| Row dividers | `t.separator` |
| Input/card border | `t.border` |

### Financial amounts

```typescript
// Always use income / expense tokens for transaction amounts
const amountColor = txn.type === "income" ? t.income : t.expense;
```

### Error states

```typescript
// Error input border
borderColor: hasError ? t.destructiveBorder : t.border,
// Error message text
color: t.destructive,
// Error banner background
backgroundColor: t.destructiveSubtle,
```

---

## Contrast Compliance

| Pair | Light ratio | Dark ratio | WCAG AA |
|------|------------|-----------|---------|
| `foreground` on `background` | ~18:1 | ~13:1 | ✅ PASS |
| `foreground` on `card` | ~18:1 | ~11:1 | ✅ PASS |
| `primary` on `background` | ~5.5:1 | ~5.1:1 | ✅ PASS (large text 3:1 req) |
| `foregroundMuted` on `background` | ~4.5:1 | ~4.3:1 | ✅ PASS (borderline — do not use for critical info) |
| `tabBarActive` on `tabBarBackground` | ~5.5:1 | ~5.1:1 | ✅ PASS |

**Never use `foregroundSubtle` for important information.** It is at approximately 2.5:1 on light and fails WCAG for text below 18pt.

---

## Do Not Do

- ❌ Hardcode `"#7C3AED"` — use `t.primary`
- ❌ Create a new color outside the token system without updating `theme.ts`
- ❌ Use `opacity` to create color variants — use the `*Subtle` tokens
- ❌ Render money amounts in `t.foreground` — use `t.income` or `t.expense` as appropriate
- ❌ Show error state without `t.destructive` / `t.destructiveBorder` / `t.destructiveSubtle`
