# Official References

This document lists the authoritative external resources for mobile design and development decisions in Spencare.

> **Rule:** Always check an official reference before inventing a platform convention. When in doubt, link your decision here.

---

## Apple Human Interface Guidelines (HIG)

**URL:** https://developer.apple.com/design/human-interface-guidelines/

Spencare currently targets Android. HIG is referenced for universal UX principles that apply to both platforms — layout logic, interactive feedback, accessibility minimums — not for iOS-specific chrome conventions.

| Topic | URL |
|-------|-----|
| Layout | https://developer.apple.com/design/human-interface-guidelines/layout |
| Navigation | https://developer.apple.com/design/human-interface-guidelines/navigation-and-search |
| Accessibility | https://developer.apple.com/design/human-interface-guidelines/accessibility |
| Buttons | https://developer.apple.com/design/human-interface-guidelines/buttons |
| Text fields | https://developer.apple.com/design/human-interface-guidelines/text-fields |
| Color | https://developer.apple.com/design/human-interface-guidelines/color |
| Typography | https://developer.apple.com/design/human-interface-guidelines/typography |
| Motion | https://developer.apple.com/design/human-interface-guidelines/motion |

**HIG touch-target minimum:** 44×44 pt (Apple) → used as universal baseline.

---

## Material Design 3 (Android Primary Reference)

**URL:** https://m3.material.io/

Spencare targets Android. Material Design 3 is the primary authoritative reference for Android-specific UX patterns.

| Topic | URL |
|-------|-----|
| Color system | https://m3.material.io/styles/color/overview |
| Typography | https://m3.material.io/styles/typography/overview |
| Elevation | https://m3.material.io/styles/elevation/overview |
| Shape | https://m3.material.io/styles/shape/overview |
| Navigation bar | https://m3.material.io/components/navigation-bar/overview |
| Buttons | https://m3.material.io/components/buttons/overview |
| Cards | https://m3.material.io/components/cards/overview |
| Text fields | https://m3.material.io/components/text-fields/overview |
| Bottom sheets | https://m3.material.io/components/bottom-sheets/overview |
| Dialogs | https://m3.material.io/components/dialogs/overview |
| Menus | https://m3.material.io/components/menus/overview |
| Snackbars | https://m3.material.io/components/snackbar/overview |
| Motion | https://m3.material.io/styles/motion/overview |
| Accessibility | https://m3.material.io/foundations/accessible-design/accessibility-basics |

**MD3 touch-target minimum:** 48×48 dp — mandatory for Android.

---

## Android Developer Documentation

**URL:** https://developer.android.com/

| Topic | URL |
|-------|-----|
| Edge-to-edge layouts | https://developer.android.com/develop/ui/views/layout/edge-to-edge |
| System bar insets | https://developer.android.com/develop/ui/views/layout/insets |
| Navigation patterns | https://developer.android.com/guide/navigation |
| Back navigation | https://developer.android.com/guide/navigation/backstack |
| Predictive back gesture | https://developer.android.com/guide/navigation/predictive-back-gesture |
| Accessibility (TalkBack) | https://developer.android.com/guide/topics/ui/accessibility |
| Notifications | https://developer.android.com/guide/topics/ui/notifiers/notifications |
| NotificationListenerService | https://developer.android.com/reference/android/service/notification/NotificationListenerService |
| Play Core policy | https://support.google.com/googleplay/android-developer/answer/9888170 |

---

## React Native Documentation

**URL:** https://reactnative.dev/docs/getting-started

| Topic | URL |
|-------|-----|
| StyleSheet | https://reactnative.dev/docs/stylesheet |
| Flexbox | https://reactnative.dev/docs/flexbox |
| Text | https://reactnative.dev/docs/text |
| View | https://reactnative.dev/docs/view |
| TextInput | https://reactnative.dev/docs/textinput |
| ScrollView | https://reactnative.dev/docs/scrollview |
| FlatList | https://reactnative.dev/docs/flatlist |
| Pressable | https://reactnative.dev/docs/pressable |
| Modal | https://reactnative.dev/docs/modal |
| Animated | https://reactnative.dev/docs/animated |
| Accessibility | https://reactnative.dev/docs/accessibility |
| useColorScheme | https://reactnative.dev/docs/usecolorscheme |
| Platform | https://reactnative.dev/docs/platform |
| SafeAreaView | https://reactnative.dev/docs/safeareaview |

---

## Expo Documentation

**URL:** https://docs.expo.dev/

| Topic | URL |
|-------|-----|
| Expo Router | https://docs.expo.dev/router/introduction/ |
| expo-router navigation | https://docs.expo.dev/router/navigating-pages/ |
| expo-secure-store | https://docs.expo.dev/versions/latest/sdk/securestore/ |
| expo-status-bar | https://docs.expo.dev/versions/latest/sdk/status-bar/ |
| Safe area context | https://docs.expo.dev/versions/latest/sdk/safe-area-context/ |
| expo-dev-client | https://docs.expo.dev/develop/development-builds/introduction/ |
| App signing | https://docs.expo.dev/app-signing/app-credentials/ |
| App config | https://docs.expo.dev/workflow/configuration/ |

---

## WCAG Accessibility

| Standard | URL |
|---------|-----|
| WCAG 2.1 AA (minimum) | https://www.w3.org/TR/WCAG21/ |
| Color contrast checker | https://webaim.org/resources/contrastchecker/ |
| Android TalkBack testing | https://support.google.com/accessibility/android/answer/6283677 |

**Contrast minimums (WCAG 2.1 AA):**
- Normal text (<18pt / <14pt bold): 4.5:1
- Large text (≥18pt / ≥14pt bold): 3:1
- UI components and graphical objects: 3:1

---

## Internal References

| File | Purpose |
|------|---------|
| `apps/mobile/lib/theme.ts` | Token definitions — single source of truth |
| `apps/mobile/app/(protected)/_layout.tsx` | Tab navigation configuration |
| `apps/mobile/android/app/src/main/AndroidManifest.xml` | Permissions |
| `docs/sms-nls-gap-2026-11-08.md` | NLS vs SMS disclosure |
| `docs/rc-gate1-matrix-2026-11-08.md` | Release gate matrix |
