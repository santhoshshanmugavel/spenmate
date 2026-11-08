# Interaction Guidelines

> **Reference:** Material Design 3 Interaction states https://m3.material.io/foundations/interaction/states/overview

---

## Touch Targets

Every interactive element must meet the minimum touch target:

| Platform | Minimum | Spencare standard |
|---------|---------|------------------|
| Android (MD3) | 48×48dp | 48pt height, full-width where appropriate |
| iOS (HIG) | 44×44pt | 48pt (Android target wins — higher bar) |

```typescript
// Minimum tappable element
<Pressable style={{ minWidth: 48, minHeight: 48, justifyContent: "center", alignItems: "center" }}>
  <Text>×</Text>
</Pressable>
```

**Exception:** Tab bar icons — the entire tab is 60pt tall, so the touch target is naturally large.

---

## Pressable vs TouchableOpacity

Use `Pressable` for all new interactive elements. Never use `TouchableOpacity` for new code (it is in some older screens — do not introduce it in new screens).

**Why Pressable:**
- Supports `android_ripple` natively
- `style` callback receives `{ pressed }` for precise pressed-state control
- More composable with accessibility APIs

```typescript
<Pressable
  style={({ pressed }) => [
    styles.item,
    pressed && { backgroundColor: t.backgroundSubtle },
  ]}
  android_ripple={{ color: "rgba(0,0,0,0.08)", borderless: false }}
  onPress={handlePress}
  accessibilityRole="button"
  accessibilityLabel="Open transaction details"
>
  {children}
</Pressable>
```

---

## Press States

| Element type | Pressed visual |
|-------------|---------------|
| List item | `t.backgroundSubtle` background fill |
| Primary button | `opacity: 0.85` |
| Destructive button | `opacity: 0.85` |
| Secondary/outline button | `t.backgroundSubtle` background |
| Tab bar item | Color shift handled by React Navigation |
| Icon button | `t.backgroundSubtle` circular background |

---

## Android Ripple

Add `android_ripple` to list items and buttons for the native Material Design feedback:

```typescript
// List item ripple
android_ripple={{ color: "rgba(0,0,0,0.08)", borderless: false }}

// Icon button ripple (circular)
android_ripple={{ color: "rgba(0,0,0,0.08)", borderless: true, radius: 24 }}

// Primary button ripple (white on purple)
android_ripple={{ color: "rgba(255,255,255,0.2)", borderless: false }}
```

---

## Scroll Behavior

| List type | Implementation |
|-----------|--------------|
| Short list (≤10 items) | `ScrollView` |
| Long list (>10 items) | `FlatList` with `keyExtractor` |
| Infinite scroll | `FlatList` with `onEndReached` |
| Pull-to-refresh | `RefreshControl` on `ScrollView` or `FlatList` |

**Rules:**
- Never use `ScrollView` with `.map()` for lists longer than 10 items — use `FlatList`
- `keyExtractor` must return a stable, unique string (database row ID, not array index)
- `onEndReachedThreshold={0.5}` — triggers loading when 50% from the bottom

---

## Swipe-to-Delete

Not currently implemented in Spencare mobile. If added, follow these rules:
- Use `react-native-gesture-handler` (already in Expo dependencies)
- Show a red delete action background at >50% swipe threshold
- Provide a confirmation step before executing the delete
- Never delete immediately on swipe completion

---

## Long Press

Long-press is for secondary/contextual actions only. The primary action is always a single tap.

```typescript
<Pressable
  onPress={handlePrimaryAction}
  onLongPress={showContextMenu}
  delayLongPress={400}
>
```

Do not use long-press as the only way to reach an action — it is not discoverable.

---

## Keyboard Interactions

Forms dismiss the keyboard on:
1. Tapping outside the input (via `Pressable` + `Keyboard.dismiss` on the scroll backdrop)
2. Pressing the Done/Return key (configure `returnKeyType="done"` or `"next"`)
3. Submitting the form

```typescript
// Connect inputs in a form
<TextInput
  returnKeyType="next"
  onSubmitEditing={() => emailRef.current?.focus()}
  blurOnSubmit={false}
/>
<TextInput
  ref={emailRef}
  returnKeyType="done"
  onSubmitEditing={handleSubmit}
/>
```

---

## Haptics

Not currently implemented. If added in a future sprint, use Expo's `expo-haptics`:
- `Haptics.impactAsync(ImpactFeedbackStyle.Light)` — confirming an action
- `Haptics.notificationAsync(NotificationFeedbackType.Success)` — completing a goal
- `Haptics.notificationAsync(NotificationFeedbackType.Error)` — form submission failure

Do not add `expo-haptics` before the initial Play Store release.

---

## Do Not Do

- ❌ Tappable elements smaller than 48×48pt
- ❌ `TouchableOpacity` in new screens — use `Pressable`
- ❌ `ScrollView` with `.map()` for lists over 10 items
- ❌ Long-press as the only way to reach an action
- ❌ Execute destructive actions on a single tap without confirmation
- ❌ `keyExtractor` returning array index — use the row's database ID
