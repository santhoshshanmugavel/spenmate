# Iconography Guidelines

> **Current state:** Spencare mobile has no icon library. The tab bar uses Unicode text symbols (`⌂`, `↔`, `⚑`, `◈`, `📅`). This is a known limitation, not the intended long-term approach.

---

## Current Icon Approach

All icons in the current codebase are plain text symbols or emoji embedded in `<Text>` components:

```typescript
// Tab bar icons — from (protected)/_layout.tsx
{ tabBarIcon: ({ focused }) => (
    <Text style={{ color: focused ? t.tabBarActive : t.tabBarInactive, fontSize: 20 }}>
      ⌂
    </Text>
  )
}
```

This works but has known limitations:
- Symbols render differently across Android versions and OEM fonts
- No consistent weight/style across symbols
- Emoji (`📅`) have color imposed by the OS — cannot be tinted

---

## Recommended Icon Library (Future)

**`@expo/vector-icons`** (already bundled with Expo) provides access to MaterialIcons, MaterialCommunityIcons, Ionicons and others. It is the recommended upgrade path.

**Do NOT add `@expo/vector-icons` to this release.** It is a post-release enhancement. The current symbol approach is good enough for the initial launch.

When adopting it, follow the Material Design 3 icon system:
- Use outlined icons for inactive states, filled icons for active/selected states
- 24dp standard size, 20dp for dense contexts
- Always set `accessibilityLabel` on icon-only buttons

---

## Rules for the Current Symbol System

1. **Use only the symbols already in the codebase** for tab icons. Do not introduce new emoji icons in the tab bar — they will not tint correctly.
2. **Text symbols in list items** (e.g., a category icon, a transaction type indicator): use `t.foregroundMuted` color and `typography.size.lg` (16pt) or smaller.
3. **Status indicators** (income/expense sign prefix, `+` / `-`): use color semantics (`t.income` / `t.expense`). The `+` / `-` prefix is text, not an icon.
4. **Minimum touch target** still applies when a symbol acts as a button: wrap it in a `Pressable` with `minWidth: 48, minHeight: 48`.

---

## Color Rules

| State | Color token |
|-------|------------|
| Tab active | `t.tabBarActive` |
| Tab inactive | `t.tabBarInactive` |
| Icon in body content | `t.foregroundMuted` |
| Destructive action icon | `t.destructive` |
| Income amount prefix | `t.income` |
| Expense amount prefix | `t.expense` |

---

## Accessibility

For any icon-only button (no visible label):
```typescript
<Pressable
  accessibilityRole="button"
  accessibilityLabel="Delete transaction"  // Required — descriptive action
  accessibilityHint="Removes this transaction permanently"
>
  <Text style={{ color: t.destructive }}>✕</Text>
</Pressable>
```

An icon plus a visible label: the icon is `accessibilityElementsHidden` (iOS) / `importantForAccessibility="no"` (Android); the label carries the accessible name.

---

## Do Not Do

- ❌ Use emoji in body content — OS-tinted emoji clash with the design token color system
- ❌ Add a new icon dependency before the initial Play Store release
- ❌ Icon-only buttons without `accessibilityLabel`
- ❌ Scale icons above `typography.size.xl` (18pt) in body content — use them decoratively, not as hero graphics
