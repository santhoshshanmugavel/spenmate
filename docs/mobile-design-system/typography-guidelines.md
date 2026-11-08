# Typography Guidelines

> **Source of truth:** `typography` export from `apps/mobile/lib/theme.ts`

---

## Type Scale

```typescript
export const typography = {
  size: {
    xs:    11,  // Timestamps, metadata, secondary footnotes
    sm:    12,  // Section headers (uppercase), captions, badges
    base:  14,  // Default body text, list item descriptions
    md:    15,  // List item primary labels, form labels
    lg:    16,  // Screen section titles, button labels
    xl:    18,  // Card primary figures (amounts, percentages)
    "2xl": 22,  // Dashboard summary numbers
    "3xl": 26,  // Safe-to-Spend headline amount
    "4xl": 32,  // Reserved for hero numbers
    "5xl": 36,  // Reserved for special emphasis (Goal completed)
  },
  weight: {
    regular:   "400",
    medium:    "500",
    semibold:  "600",
    bold:      "700",
    extrabold: "800",
  },
} as const;
```

---

## Typographic Roles

| Role | Size token | Weight | Color token | Use |
|------|-----------|--------|-------------|-----|
| Hero amount | `"3xl"` (26) | `bold` | `t.foreground` | Safe-to-Spend, Net Worth headline |
| Section amount | `"2xl"` (22) | `semibold` | `t.foreground` | Card primary figure |
| Row amount | `xl` (18) | `semibold` | `t.income` / `t.expense` | Transaction amount |
| Screen title | `lg` (16) | `semibold` | `t.foreground` | Section or card heading |
| Body / list primary | `md` (15) | `medium` | `t.foreground` | Primary list label, form label |
| Body regular | `base` (14) | `regular` | `t.foreground` | Description text, body copy |
| Section header | `sm` (12) | `semibold` | `t.foregroundMuted` | Uppercase section label |
| Caption / metadata | `xs` (11) | `regular` | `t.foregroundMuted` | Timestamps, account names under amounts |
| Button label | `base` (14) | `semibold` | Context-dependent | Standard CTA |
| Tab label | `xs` (11) | `medium` | `t.tabBarActive` / `t.tabBarInactive` | Tab bar text |

---

## Section Headers (Uppercase Labels)

The pattern used in `home.tsx` and all screens for section separators:

```typescript
// SectionLabel pattern
fontSize:        typography.size.sm,     // 12
fontWeight:      typography.weight.semibold,
color:           t.foregroundMuted,
textTransform:   "uppercase",
letterSpacing:   0.5,
marginBottom:    spacing.sm,
marginTop:       spacing.xs,
```

This is the **only** context where `textTransform: "uppercase"` is used. Do not apply uppercase to body text, amounts, or interactive elements.

---

## Number / Amount Typography

Financial figures follow a consistent pattern:

```typescript
// Large summary (Safe-to-Spend, Net Worth hero)
fontSize:    typography.size["3xl"],  // 26
fontWeight:  typography.weight.bold,
color:       t.foreground,

// Card-level amount
fontSize:    typography.size["2xl"],  // 22
fontWeight:  typography.weight.semibold,
color:       t.foreground,

// Row amount (transaction list)
fontSize:    typography.size.xl,      // 18
fontWeight:  typography.weight.semibold,
color:       isIncome ? t.income : t.expense,

// Supporting amount (goal progress, budget used)
fontSize:    typography.size.base,    // 14
fontWeight:  typography.weight.medium,
color:       t.foregroundMuted,
```

---

## Hierarchy Rules

1. **One hero amount per screen.** The dashboard has Safe-to-Spend as the visual hero; all other numbers are secondary.
2. **Use weight, not size, to establish intra-section hierarchy.** Primary label: `medium`/`semibold`; supporting text: `regular`.
3. **Section headers must be `sm` / `semibold` / `foregroundMuted` / uppercase.** No other label style creates a visual section break.
4. **Body text uses `base` (14pt) at minimum.** Do not use `xs` or `sm` for paragraph text.

---

## Line Height

React Native does not set `lineHeight` by default. Set it explicitly for multi-line text:

| Font size | lineHeight |
|-----------|-----------|
| 11 (xs) | 15 |
| 12 (sm) | 16 |
| 14 (base) | 20 |
| 15 (md) | 21 |
| 16 (lg) | 22 |
| 18 (xl) | 24 |
| 22 (2xl) | 28 |
| 26+ | 1.1× the font size |

---

## Text Truncation

For list labels that might overflow:

```typescript
<Text numberOfLines={1} ellipsizeMode="tail" style={styles.label}>
  {item.name}
</Text>
```

For descriptions:

```typescript
<Text numberOfLines={2} ellipsizeMode="tail" style={styles.description}>
  {item.description}
</Text>
```

---

## Font Loading

**Current state:** Spencare mobile uses the system default font (Roboto on Android). The web app uses Google Sans Flex.

**Rule:** Do not add `fontFamily` declarations pointing to a custom font until `expo-font` is configured and the font files are bundled. Attempting to use `fontFamily: "GoogleSans"` without loading will fall back to the system font silently — it doesn't crash, but it deviates unexpectedly.

---

## Dynamic Type / Accessibility Font Scaling

React Native's `Text` component respects the OS accessibility font-size setting by default. **Do not set `allowFontScaling={false}`** unless the text is inside a component that has a measured, fixed-height container (e.g., a tab bar icon badge).

For amounts specifically: amounts should scale so users with accessibility settings can read them. Only suppress scaling for decorative elements (badges with numbers where layout would break).

---

## Do Not Do

- ❌ `fontSize: 16` without `typography.size.lg` import
- ❌ Mix `semibold` and `bold` on the same screen hierarchy without intent
- ❌ `textTransform: "uppercase"` on anything other than section headers
- ❌ Render amounts without the semantic color (`t.income` / `t.expense`)
- ❌ Use `fontFamily` without loading the font first
- ❌ Set `allowFontScaling={false}` on body or amount text
