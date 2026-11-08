# Layout and Spacing

> **Source of truth:** `spacing` and `radius` exports from `apps/mobile/lib/theme.ts`

---

## Spacing Scale

All spacing values come from the `spacing` constant. Never use a raw number for padding, margin, or gap unless it is a computed or animated value that changes at runtime.

```typescript
import { spacing } from "@/lib/theme";

export const spacing = {
  xs:  4,   // 4pt  — icon gaps, badge padding
  sm:  8,   // 8pt  — compact row padding, icon margins
  md:  12,  // 12pt — section padding (compact)
  lg:  16,  // 16pt — standard horizontal page margin, card padding
  xl:  24,  // 24pt — section vertical gaps, large card padding
  xxl: 32,  // 32pt — full-screen section breaks
} as const;
```

| Value | Token | Use case |
|-------|-------|---------|
| 4pt | `spacing.xs` | Micro gaps (icon-to-label, badge internal padding) |
| 8pt | `spacing.sm` | Row internal padding, icon margins, chip padding |
| 12pt | `spacing.md` | Compact list item padding, narrow section gap |
| 16pt | `spacing.lg` | **Standard horizontal margin**, card padding, standard row height padding |
| 24pt | `spacing.xl` | Section-level vertical gap, large card padding |
| 32pt | `spacing.xxl` | Between major sections, large vertical breathing room |

**8pt grid principle:** spacing values are multiples of 4pt. Avoid intermediate values like 6, 10, 14, 18 unless layout math requires it.

---

## Border Radius Scale

```typescript
import { radius } from "@/lib/theme";

export const radius = {
  sm:   4,     // Tags, badges, chips
  md:   8,     // Buttons, text inputs
  lg:   14,    // Cards, panels, section surfaces
  xl:   20,    // Bottom sheets, modals
  pill: 9999,  // Fully rounded (pills, avatar containers)
} as const;
```

| Token | Use case |
|-------|---------|
| `radius.sm` | Chips, status badges, small tags |
| `radius.md` | Buttons, text inputs, dropdowns |
| `radius.lg` | Cards, list sections, info panels |
| `radius.xl` | Modal dialogs, bottom sheets |
| `radius.pill` | Full-pill buttons (optional variant), avatar rings |

---

## Page Layout

### Standard screen structure

```
<SafeAreaView style={{ flex: 1, backgroundColor: t.background }}>
  <ScrollView
    contentContainerStyle={{
      paddingHorizontal: spacing.lg,
      paddingBottom: spacing.xxl,
    }}
    showsVerticalScrollIndicator={false}
  >
    {/* content */}
  </ScrollView>
</SafeAreaView>
```

### Horizontal margins

| Context | Value | Token |
|---------|-------|-------|
| Standard page content | 16pt both sides | `spacing.lg` |
| Cards inside a scroll | 16pt horizontal | `spacing.lg` |
| Full-bleed elements | 0pt | Explicit negation if inside a padded container |
| List section headers | 16pt | `spacing.lg` |

### Vertical rhythm

| Context | Gap | Token |
|---------|-----|-------|
| Between cards | 16pt | `spacing.lg` |
| Section header to first card | 8pt | `spacing.sm` |
| Between major page sections | 24pt | `spacing.xl` |
| Bottom scroll padding | 32pt | `spacing.xxl` |
| Top page padding | 8–12pt | `spacing.sm` / `spacing.md` |

---

## Card Layout

Standard card pattern (from `home.tsx`):

```typescript
// Card surface
backgroundColor: t.card,
borderRadius:    radius.lg,
padding:         spacing.lg,
marginBottom:    spacing.lg,

// Card shadow (iOS elevation illusion + Android)
shadowColor:    "#000",
shadowOffset:   { width: 0, height: 1 },
shadowOpacity:  0.04,
shadowRadius:   4,
elevation:      2,
```

**Rules:**
- Cards always use `radius.lg` (14pt). Never `radius.sm` or `radius.md` for a card.
- Shadow `elevation: 2` is the standard. Modals can use `elevation: 8`.
- Never use a card inside a card — use a list item instead.

---

## Safe Areas

Always use `SafeAreaView` or `useSafeAreaInsets` for screens. Never hardcode top/bottom insets.

```typescript
import { SafeAreaView } from "react-native-safe-area-context";

export default function MyScreen() {
  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: t.background }}>
      {/* content */}
    </SafeAreaView>
  );
}
```

**Never use** React Native's built-in `SafeAreaView` from `react-native` — it does not handle notches correctly on all devices.

---

## List Layout

Standard list item (no card wrapper):

```
paddingVertical:   spacing.md   (12pt)
paddingHorizontal: spacing.lg   (16pt)
borderBottomWidth: 1
borderBottomColor: t.separator
minHeight:         56pt          (accessible touch target)
```

---

## Keyboard-Aware Layout

When a screen has a text input, wrap content in a component that shifts when the keyboard appears:

```typescript
import { KeyboardAvoidingView, Platform } from "react-native";

<KeyboardAvoidingView
  behavior={Platform.OS === "ios" ? "padding" : "height"}
  style={{ flex: 1 }}
>
  {/* form content */}
</KeyboardAvoidingView>
```

Always give the last input field a bottom margin of at least `spacing.xxl` (32pt) to ensure it scrolls above the keyboard.

---

## Do Not Do

- ❌ `padding: 16` without importing `spacing` — use `padding: spacing.lg`
- ❌ `borderRadius: 10` — use `radius.md` (8) or `radius.lg` (14)
- ❌ Arbitrary spacing values not in the scale (6, 10, 15, 18, 20, 28)
- ❌ `SafeAreaView` from `react-native` — use `react-native-safe-area-context`
- ❌ Hardcoded status bar or notch heights
- ❌ No bottom padding on scroll content — always add `paddingBottom: spacing.xxl`
