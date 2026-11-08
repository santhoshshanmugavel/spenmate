# Motion Guidelines

> **Reference:** Material Design 3 Motion https://m3.material.io/styles/motion/overview  
> **Current state:** Spencare mobile uses React Native's built-in animation APIs and Expo Router's default screen transitions. No custom animation library is installed.

---

## Principles

**Motion serves the user, not the app.** Animations must:
1. Provide feedback (confirm an action happened)
2. Orient the user (show where they came from / are going)
3. Never delay the user (no animation longer than 300ms for a simple interaction)

---

## Available Animation Tools

| Tool | Use for |
|------|---------|
| `Animated` (React Native built-in) | Simple transitions, opacity, scale, position |
| `LayoutAnimation` (React Native built-in) | Height/layout changes |
| Expo Router transitions | Screen-to-screen navigation |
| `Modal animationType` | Sheet/modal entry |

**Do NOT add `react-native-reanimated` or `Framer Motion` before the initial release.** The built-in `Animated` API is sufficient for all current needs.

---

## Timing Standards

| Animation type | Duration | Easing |
|----------------|---------|--------|
| Button press feedback | 100ms | `Animated.spring` |
| Modal / bottom sheet enter | 300ms | `Animated.spring` |
| Modal / bottom sheet exit | 200ms | `Animated.timing`, ease-in |
| Toast / snackbar enter | 200ms | ease-out |
| Screen transition (Expo Router default) | ~350ms | Platform default |
| List item appear | 150ms | ease-out |

**Rule:** Never exceed 300ms for a micro-interaction. Users should not feel the app is slow.

---

## Screen Transitions

Expo Router handles screen transitions automatically. The defaults are:
- **Stack push:** slide-left (Android) / slide-up (iOS)
- **Tab switch:** instant (no animation)
- **Modal:** slide-up

Do not override Expo Router's default transitions unless there is a strong reason. The defaults are platform-idiomatic.

---

## Modal / Bottom Sheet Entry

The `Modal` component's `animationType="slide"` provides a 300ms slide-up. This is the only animation applied to bottom sheets.

Do not add additional Animated calls to the sheet's content on entry — it creates double-animation artifacts.

---

## Loading Transitions

When a screen transitions from loading to loaded:
- Do not animate the content in. Show it immediately.
- Exception: a list that loads progressively (infinite scroll) may fade in new items with a 150ms opacity animation.

---

## Reduced Motion

Respect the device's "Reduce Motion" accessibility setting:

```typescript
import { AccessibilityInfo } from "react-native";

const [reduceMotion, setReduceMotion] = useState(false);

useEffect(() => {
  AccessibilityInfo.isReduceMotionEnabled().then(setReduceMotion);
  const sub = AccessibilityInfo.addEventListener("reduceMotionChanged", setReduceMotion);
  return () => sub.remove();
}, []);

// Use in animations
const animDuration = reduceMotion ? 0 : 200;
```

When `reduceMotion` is true: use duration 0 (instant) for all custom animations. Expo Router and `Modal animationType` are handled by the OS.

---

## What Not to Animate

- ❌ Financial data changing (amounts updating) — instant change only
- ❌ Error messages appearing — show immediately with `accessibilityLiveRegion="polite"`
- ❌ Every list item on mount — only animate items that appear after the initial render
- ❌ Background gradients or looping decorative animations — performance cost, distracting
- ❌ Any animation that could cause content reflow (layout thrash)

---

## Current Animation Inventory

| Location | Animation | Type |
|----------|-----------|------|
| All modals / bottom sheets | Slide-up entry, slide-down exit | `Modal animationType="slide"` |
| Screen transitions | Platform default | Expo Router |
| Onboarding steps | Instant (no animation) | — |
| Pull-to-refresh | System spinner | `RefreshControl` |

There are no custom `Animated` or `LayoutAnimation` calls in the current codebase. Any addition must follow these guidelines.

---

## Do Not Do

- ❌ Animations longer than 300ms for user-triggered actions
- ❌ Decorative looping animations (they drain battery)
- ❌ Add `react-native-reanimated` or any animation library before release
- ❌ Ignore the Reduce Motion accessibility setting
- ❌ Animate financial amounts changing value
