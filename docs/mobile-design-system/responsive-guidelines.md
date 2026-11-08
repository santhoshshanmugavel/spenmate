# Responsive Guidelines

> Spencare mobile currently targets Android phones only. Tablet and foldable support is a post-release goal. This document covers phone responsiveness only.

---

## Supported Screen Sizes

| Category | Width range | Notes |
|----------|------------|-------|
| Compact phones | 360–390dp | Most Android phones. Design baseline. |
| Standard phones | 390–430dp | Pixel 7, Samsung Galaxy S series |
| Large phones | 430–480dp | Samsung Galaxy Ultra series |

The UI must render correctly at 360dp wide without horizontal overflow. Test on a 360dp device (or emulator) before marking a screen complete.

---

## Safe Area Handling

**Always use `SafeAreaView` from `react-native-safe-area-context`**, not React Native's built-in `SafeAreaView`.

```typescript
import { SafeAreaView } from "react-native-safe-area-context";

export default function HomeScreen() {
  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: t.background }}>
      <ScrollView>
        {/* content */}
      </ScrollView>
    </SafeAreaView>
  );
}
```

**Edges to handle:**
- `top`: status bar inset (device-specific — especially cutouts/notches)
- `bottom`: system navigation bar / gesture bar

The tab bar handles its own bottom safe area via `tabBarStyle.paddingBottom`.

---

## Screen Layout Width

Horizontal padding on a screen: `spacing.lg` (16pt) each side. This is the standard screen gutter.

```typescript
{
  paddingHorizontal: spacing.lg,  // 16pt gutter — standard
}
```

Cards and list items fill the full width minus the screen's horizontal padding. Never set a fixed width on a card.

---

## Flexible Layouts

Use `flex` for width, not fixed pixel values:

```typescript
// Two-column layout
<View style={{ flexDirection: "row", gap: spacing.sm }}>
  <View style={{ flex: 1 }}>{/* left column */}</View>
  <View style={{ flex: 1 }}>{/* right column */}</View>
</View>

// Three-column layout
<View style={{ flexDirection: "row", gap: spacing.xs }}>
  {items.map(item => (
    <View key={item.id} style={{ flex: 1 }}>
      {/* column */}
    </View>
  ))}
</View>
```

**Never use `width: 180` or similar fixed widths in content areas.** Use `flex` or `%` widths.

---

## Text Scaling

Spencare uses explicit `fontSize` values from the type scale. Do not set `allowFontScaling={false}` globally.

However, for financial amounts displayed in a constrained layout (e.g., the Safe-to-Spend hero number), you may set `adjustsFontSizeToFit` with a `minimumFontScale`:

```typescript
<Text
  style={{ fontSize: typography.size["3xl"] }}  // 26pt
  adjustsFontSizeToFit
  minimumFontScale={0.75}
  numberOfLines={1}
>
  {formattedAmount}
</Text>
```

This prevents overflow without truncation. Use sparingly — only for single-line amount displays.

---

## Keyboard Avoidance

Forms must not have their inputs obscured by the keyboard:

```typescript
<KeyboardAvoidingView
  style={{ flex: 1 }}
  behavior={Platform.OS === "ios" ? "padding" : "height"}
  keyboardVerticalOffset={Platform.OS === "ios" ? 64 : 0}
>
  <ScrollView keyboardShouldPersistTaps="handled">
    {/* form fields */}
  </ScrollView>
</KeyboardAvoidingView>
```

`keyboardShouldPersistTaps="handled"` allows tapping buttons inside a ScrollView while the keyboard is up without first dismissing the keyboard.

---

## Landscape Orientation

Spencare is portrait-only. The app is locked to portrait in `app.json`:
```json
"orientation": "portrait"
```

Do not add landscape-specific layout code.

---

## Image Sizing

Images (profile photos, goal images, etc.) use `width: "100%"` with an `aspectRatio`:

```typescript
<Image
  source={{ uri: imageUrl }}
  style={{ width: "100%", aspectRatio: 16 / 9, borderRadius: radius.md }}
/>
```

Never set a fixed height on an image that spans the full width — it will render incorrectly on larger screens.

---

## Do Not Do

- ❌ Fixed-width content (`width: 300`)
- ❌ React Native's built-in `SafeAreaView` — always use `react-native-safe-area-context`
- ❌ Hardcode pixel offsets for safe areas — use the safe area context values
- ❌ `allowFontScaling={false}` on body text
- ❌ Fixed image heights on full-width images
- ❌ Landscape-specific layout code (app is portrait-only)
