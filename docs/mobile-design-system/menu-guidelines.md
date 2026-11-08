# Menu Guidelines

> **Reference:** Material Design 3 Menus https://m3.material.io/components/menus/overview

---

## Menu Types in Spencare

Spencare currently uses two menu patterns:

| Pattern | Implementation | Use case |
|---------|---------------|---------|
| Bottom Sheet | `Modal` with `animationType="slide"` | Action menus, pickers, filters |
| Inline dropdown | Custom `View` absolutely positioned | Rarely used, prefer bottom sheet |

There is no dedicated dropdown/menu component library. All menus are built inline with `Modal` or absolutely-positioned `View`.

---

## Bottom Sheet (Primary Menu Pattern)

The standard action menu on mobile. Use when the user needs to choose from 2–8 options.

**Structure:**
```typescript
<Modal
  visible={menuVisible}
  transparent
  animationType="slide"
  onRequestClose={() => setMenuVisible(false)}
>
  {/* Backdrop */}
  <Pressable
    style={{ flex: 1, backgroundColor: "rgba(0,0,0,0.4)" }}
    onPress={() => setMenuVisible(false)}
  />

  {/* Sheet */}
  <View style={{
    backgroundColor: t.surfaceElevated,
    borderTopLeftRadius: radius.xl,    // 20pt
    borderTopRightRadius: radius.xl,
    paddingTop: spacing.sm,
    paddingBottom: spacing.xxl,       // safe area padding
  }}>
    {/* Handle */}
    <View style={{
      width: 36, height: 4,
      backgroundColor: t.border,
      borderRadius: radius.pill,
      alignSelf: "center",
      marginBottom: spacing.lg,
    }} />

    {/* Menu items */}
    {items.map(item => (
      <Pressable
        key={item.id}
        onPress={() => { item.onPress(); setMenuVisible(false); }}
        style={({ pressed }) => ({
          paddingVertical: spacing.md,
          paddingHorizontal: spacing.lg,
          backgroundColor: pressed ? t.backgroundSubtle : "transparent",
          minHeight: 56,
          flexDirection: "row",
          alignItems: "center",
        })}
        accessibilityRole="menuitem"
        accessibilityLabel={item.label}
      >
        <Text style={{
          fontSize: typography.size.base,
          color: item.destructive ? t.destructive : t.foreground,
          fontWeight: typography.weight.medium,
        }}>
          {item.label}
        </Text>
      </Pressable>
    ))}
  </View>
</Modal>
```

---

## Menu Item Anatomy

| Element | Spec |
|---------|------|
| Min height | 56pt (MD3 standard) |
| Horizontal padding | `spacing.lg` (16pt) |
| Vertical padding | `spacing.md` (12pt) |
| Label typography | 14pt, medium weight |
| Normal label color | `t.foreground` |
| Destructive label color | `t.destructive` |
| Pressed state | `t.backgroundSubtle` background |
| Separator | `StyleSheet.hairlineWidth`, `t.separator` |

---

## Destructive Actions in Menus

Destructive actions (delete, archive, disconnect) must:
1. Appear at the bottom of the menu, after non-destructive options
2. Use `t.destructive` text color
3. Show a confirmation dialog after the user taps them — never execute immediately

```typescript
// After user taps "Delete"
Alert.alert(
  "Delete transaction",
  "This cannot be undone.",
  [
    { text: "Cancel", style: "cancel" },
    { text: "Delete", style: "destructive", onPress: handleDelete },
  ]
);
```

---

## Context Menu (Long Press)

For list items that support contextual actions (edit, delete, duplicate), implement long-press → bottom sheet:

```typescript
<Pressable
  onLongPress={() => setContextMenuTarget(item)}
  delayLongPress={400}
  accessibilityLabel={`${item.name} — long press for options`}
>
  {/* list item content */}
</Pressable>
```

Then show a bottom sheet with the available actions.

---

## Rules

1. **`onRequestClose` is mandatory** on every `Modal`. Without it, Android back does nothing.
2. **Backdrop dismisses the menu.** A `Pressable` backdrop with `onPress={close}` is required.
3. **Maximum 8 items** in a menu. Beyond 8, use a full screen (not a sheet).
4. **Never nest a bottom sheet inside another bottom sheet** — stack the UI on a new screen instead.
5. **Destructive actions require confirmation.** Never delete or submit destructive writes directly from a menu item tap.

---

## Do Not Do

- ❌ Open a menu without a dismissible backdrop
- ❌ Show more than 8 items in a bottom-sheet menu
- ❌ Execute a destructive action directly from a menu tap (without a confirmation dialog)
- ❌ Use `TouchableOpacity` for menu items — use `Pressable` for the pressed-state API
- ❌ Forget `onRequestClose` on the `Modal`
