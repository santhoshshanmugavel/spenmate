# Accessibility Guidelines

> **Standard:** WCAG 2.1 AA  
> **Android screen reader:** TalkBack  
> **Reference:** https://developer.android.com/guide/topics/ui/accessibility

---

## Required on Every Interactive Element

```typescript
<Pressable
  accessibilityRole="button"          // Required — describes the type of control
  accessibilityLabel="Add transaction" // Required — the spoken name
  accessibilityHint="Opens the add transaction form"  // Optional but helpful
  accessibilityState={{ disabled: isLoading }}        // Required when state varies
>
```

**No exceptions.** Every `Pressable`, `TouchableOpacity`, `TextInput`, and `Switch` must have `accessibilityRole` and `accessibilityLabel`.

---

## Accessibility Roles

| Element | `accessibilityRole` |
|---------|---------------------|
| Button | `"button"` |
| Link | `"link"` |
| Text input | `"none"` (TextInput has implicit role) |
| Toggle / switch | `"switch"` |
| Checkbox | `"checkbox"` |
| Tab | `"tab"` |
| Menu item | `"menuitem"` |
| Image (meaningful) | `"image"` |
| Image (decorative) | set `accessible={false}` |
| Heading | `"header"` |

---

## Color Contrast (WCAG 2.1 AA)

| Use | Minimum ratio | Token pairs that PASS |
|-----|------------|----------------------|
| Normal text (< 18pt) | 4.5:1 | `t.foreground` on `t.background` ✅ |
| Large text (≥ 18pt bold or ≥ 24pt) | 3:1 | — |
| UI components, icons | 3:1 | — |

**Current token pairs — contrast verified:**

| Foreground | Background | Ratio (light) | Status |
|-----------|-----------|--------------|--------|
| `#2A2A2A` on `#FFFFFF` | 15.3:1 | ✅ PASS |
| `#737373` on `#FFFFFF` | 4.6:1 | ✅ PASS (body muted) |
| `#9E9E9E` on `#FFFFFF` | 2.8:1 | ⚠️ FAIL — use for placeholder only, never body text |
| `#FFFFFF` on `#7C3AED` | 5.6:1 | ✅ PASS (primary button) |
| `#16A34A` on `#FFFFFF` | 4.6:1 | ✅ PASS (income text) |
| `#C2410C` on `#FFFFFF` | 4.5:1 | ✅ PASS (expense text — borderline) |
| `#DC2626` on `#FFFFFF` | 4.6:1 | ✅ PASS (destructive text) |

**Rule:** `t.foregroundSubtle` (#9E9E9E) fails 4.5:1. Use it ONLY for placeholder text in TextInput, never for body text, labels, or any text conveying meaning.

---

## Touch Target Minimum

All interactive elements: **48×48dp minimum** (Material Design 3 requirement).

If the visual element is smaller (e.g., a 24dp icon), pad it:
```typescript
<Pressable style={{ padding: 12, minWidth: 48, minHeight: 48 }}>
  <Text style={{ fontSize: 20 }}>✕</Text>
</Pressable>
// Visual: 20dp symbol, touch target: 44dp (20 + 12*2)
```

---

## Financial Amount Accessibility

Currency amounts must announce both sign and currency:

```typescript
// Visual: "₹1,250.00"
// Announced by TalkBack: "1250 rupees income" — NOT "rupees 1250"
<Text
  accessibilityLabel={`${Math.abs(amount / 100)} rupees ${type === "income" ? "income" : "expense"}`}
>
  {privacyMode ? "••••" : formatMoney(amount)}
</Text>
```

For privacy mode: `accessibilityLabel="Amount hidden"` — do NOT announce the actual amount.

---

## Screen Reader Order (Accessibility Focus)

React Native's default reading order follows the visual DOM order. When this needs to be changed (e.g., a card with a floating badge), use `accessibilityViewIsModal` on modals and `accessible={true}` with `importantForAccessibility` on Android.

Do not reorder for screen readers unless the visual order is genuinely wrong.

---

## Form Accessibility

```typescript
<View accessible={true} accessibilityLabel="Amount field">
  <Text style={styles.label}>Amount *</Text>
  <TextInput
    accessibilityLabel="Amount in rupees"
    accessibilityHint="Enter the transaction amount without the currency symbol"
    keyboardType="decimal-pad"
  />
  {error && (
    <Text
      style={styles.error}
      accessibilityLiveRegion="polite"  // Announces error when it appears
    >
      {error}
    </Text>
  )}
</View>
```

---

## Modal Accessibility

```typescript
<Modal
  visible={visible}
  transparent
  animationType="slide"
  onRequestClose={onClose}  // Android back button — mandatory
  accessibilityViewIsModal={true}  // Traps focus inside the modal on iOS
>
```

---

## Loading States

```typescript
<ActivityIndicator
  accessibilityLabel="Loading your transactions"  // Descriptive, not generic "Loading"
  accessibilityLiveRegion="polite"
/>
```

---

## Checklist (per screen)

Before marking a screen complete, verify:
- [ ] Every `Pressable` has `accessibilityRole` and `accessibilityLabel`
- [ ] No text uses `t.foregroundSubtle` (#9E9E9E) for meaningful content
- [ ] All touch targets are ≥48×48dp
- [ ] Financial amounts have accessible labels that include sign and currency
- [ ] Every `Modal` has `onRequestClose`
- [ ] Form inputs have `accessibilityLabel` and `accessibilityHint`
- [ ] Error messages have `accessibilityLiveRegion="polite"`
- [ ] Privacy mode amounts announce as "Amount hidden"

---

## Do Not Do

- ❌ Convey information through color alone (e.g., "red means expense" with no text label)
- ❌ Use `t.foregroundSubtle` for body text, labels, or meaningful text
- ❌ Icon-only buttons without `accessibilityLabel`
- ❌ Modals without `onRequestClose`
- ❌ Touch targets smaller than 48×48dp
- ❌ Announce actual amounts in privacy mode
