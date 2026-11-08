# Component Guidelines

> **Current state:** Spencare mobile has no shared component library. Sub-components are defined inline in screen files. This document codifies the patterns that have emerged and establishes the canonical implementations.
>
> **Rule:** Before creating a new component, grep for existing implementations across all screen files.

---

## Component Architecture Pattern

The project uses a StyleSheet factory pattern:

```typescript
// At the top of a screen or sub-component
function makeCardStyles(t: Theme) {
  return StyleSheet.create({
    card: {
      backgroundColor: t.card,
      borderRadius: radius.lg,
      // ...
    },
  });
}

// Inside the component
function Card({ children, t }: { children: React.ReactNode; t: Theme }) {
  const styles = useMemo(() => makeCardStyles(t), [t]);
  return <View style={styles.card}>{children}</View>;
}
```

This is the **established pattern** for all new components. Follow it.

---

## Card

The fundamental content container.

**Canonical definition (from `home.tsx`):**
```typescript
StyleSheet.create({
  card: {
    backgroundColor: t.card,
    borderRadius: radius.lg,      // 14pt
    padding: spacing.lg,           // 16pt
    marginBottom: spacing.lg,      // 16pt
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.04,
    shadowRadius: 4,
    elevation: 2,
  },
});
```

**Rules:**
- Always `radius.lg` (14pt) — never `radius.md` or `radius.sm` for a card
- `elevation: 2` standard; `elevation: 8` for modals/sheets
- `marginBottom: spacing.lg` between cards; `spacing.xl` between card sections
- Never nest a Card inside a Card — use a list item instead

---

## Section Label

The uppercase category separator above groups of content.

**Canonical definition:**
```typescript
{
  fontSize:      typography.size.sm,     // 12
  fontWeight:    typography.weight.semibold,
  color:         t.foregroundMuted,
  textTransform: "uppercase",
  letterSpacing: 0.5,
  marginBottom:  spacing.sm,
  marginTop:     spacing.xs,
}
```

**Rule:** This is the **only** correct section label style. Do not vary the font size, weight, case, or color.

---

## List Item (Row)

Standard pattern for flat list rows:

```typescript
{
  flexDirection:    "row",
  alignItems:       "center",
  paddingVertical:  spacing.md,     // 12pt
  paddingHorizontal: spacing.lg,    // 16pt
  minHeight:        56,              // MD3 minimum
  borderBottomWidth: StyleSheet.hairlineWidth,
  borderBottomColor: t.separator,
  backgroundColor:  t.card,
}
```

**Amount column (right-aligned):**
```typescript
{
  fontSize:   typography.size.xl,   // 18
  fontWeight: typography.weight.semibold,
  color:      isExpense ? t.expense : t.income,
  textAlign:  "right",
}
```

**Primary label (left):**
```typescript
{
  fontSize:   typography.size.md,   // 15
  fontWeight: typography.weight.medium,
  color:      t.foreground,
}
```

**Secondary label / metadata:**
```typescript
{
  fontSize: typography.size.xs,    // 11
  color:    t.foregroundMuted,
}
```

---

## Button — Primary

```typescript
{
  container: {
    backgroundColor:  t.primary,
    borderRadius:     radius.md,     // 8pt
    paddingVertical:  spacing.md,    // 12pt
    paddingHorizontal: spacing.xl,   // 24pt
    alignItems:       "center",
    minHeight:        48,            // MD3 minimum touch target
  },
  label: {
    fontSize:   typography.size.base,   // 14
    fontWeight: typography.weight.semibold,
    color:      t.primaryForeground,
  },
}
```

**Use `Pressable`, not `TouchableOpacity`:**
```typescript
<Pressable
  style={({ pressed }) => [
    styles.button,
    pressed && { opacity: 0.85 },
  ]}
  onPress={handleSubmit}
  accessibilityRole="button"
  accessibilityLabel="Submit"
>
  <Text style={styles.buttonLabel}>Submit</Text>
</Pressable>
```

**Android ripple:**
```typescript
android_ripple={{ color: "rgba(255,255,255,0.2)", borderless: false }}
```

---

## Button — Destructive

Same as primary but with `backgroundColor: t.destructive`.

---

## Button — Secondary / Outline

```typescript
{
  container: {
    borderWidth:      1,
    borderColor:      t.border,
    borderRadius:     radius.md,
    paddingVertical:  spacing.md,
    paddingHorizontal: spacing.xl,
    alignItems:       "center",
    minHeight:        48,
  },
  label: {
    fontSize:   typography.size.base,
    fontWeight: typography.weight.semibold,
    color:      t.foreground,
  },
}
```

---

## Text Input

```typescript
{
  container: {
    borderWidth:   1,
    borderColor:   hasError ? t.destructiveBorder : t.border,
    borderRadius:  radius.md,         // 8pt
    paddingHorizontal: spacing.md,    // 12pt
    paddingVertical:   spacing.sm,    // 8pt
    backgroundColor: t.card,
    minHeight:     48,
  },
  input: {
    fontSize: typography.size.base,   // 14
    color:    t.foreground,
  },
  label: {
    fontSize:   typography.size.sm,   // 12
    fontWeight: typography.weight.medium,
    color:      t.foreground,
    marginBottom: spacing.xs,
  },
  error: {
    fontSize: typography.size.xs,     // 11
    color:    t.destructive,
    marginTop: spacing.xs,
  },
}
```

**Keyboard types:**
| Field type | `keyboardType` |
|-----------|----------------|
| Email | `"email-address"` |
| Amount | `"decimal-pad"` |
| Phone | `"phone-pad"` |
| Number | `"numeric"` |
| Default | `"default"` |

---

## Loading State

```typescript
<ActivityIndicator
  size="large"
  color={t.primary}
  accessibilityLabel="Loading"
/>
```

For full-screen loading:
```typescript
<View style={{ flex: 1, justifyContent: "center", alignItems: "center", backgroundColor: t.background }}>
  <ActivityIndicator size="large" color={t.primary} />
</View>
```

---

## Empty State

```typescript
<View style={{ flex: 1, justifyContent: "center", alignItems: "center", padding: spacing.xxl }}>
  <Text style={{ fontSize: typography.size.lg, fontWeight: typography.weight.semibold, color: t.foreground, textAlign: "center", marginBottom: spacing.sm }}>
    {title}
  </Text>
  <Text style={{ fontSize: typography.size.base, color: t.foregroundMuted, textAlign: "center" }}>
    {subtitle}
  </Text>
  {/* Optional CTA button */}
</View>
```

---

## Error State

```typescript
<View style={{ padding: spacing.lg, backgroundColor: t.destructiveSubtle, borderRadius: radius.md, margin: spacing.lg }}>
  <Text style={{ color: t.destructive, fontSize: typography.size.base }}>
    {errorMessage}
  </Text>
</View>
```

Always pair with a retry action where applicable.

---

## Pull-to-Refresh

All list screens must support pull-to-refresh using `RefreshControl`:

```typescript
<ScrollView
  refreshControl={
    <RefreshControl
      refreshing={refreshing}
      onRefresh={handleRefresh}
      tintColor={t.primary}
      colors={[t.primary]}
    />
  }
>
```

---

## Modal / Bottom Sheet

Spencare currently uses React Native's built-in `Modal` component for dialogs. Bottom sheets use a `Modal` with a slide-up animation.

```typescript
<Modal
  visible={visible}
  transparent
  animationType="slide"
  onRequestClose={onClose}  // Android back button support
>
  <Pressable style={styles.backdrop} onPress={onClose} />
  <View style={{
    backgroundColor: t.surfaceElevated,
    borderTopLeftRadius: radius.xl,
    borderTopRightRadius: radius.xl,
    padding: spacing.lg,
    paddingBottom: spacing.xxl,
  }}>
    {/* sheet content */}
  </View>
</Modal>
```

**Rule:** `onRequestClose` is mandatory on every `Modal`. Without it, the Android back button does nothing (broken).

---

## Chip / Badge

```typescript
{
  container: {
    backgroundColor: t.primarySubtle,
    borderRadius:    radius.pill,
    paddingVertical:   spacing.xs,    // 4pt
    paddingHorizontal: spacing.sm,    // 8pt
  },
  label: {
    fontSize:   typography.size.xs,  // 11
    fontWeight: typography.weight.medium,
    color:      t.primary,
  },
}
```

---

## Rules

1. **Grep first.** Before writing `makeCardStyles`, search for it in existing screens.
2. **Pass `t: Theme` as a prop or parameter.** Never call `useTheme()` inside a pure function.
3. **Memoize `StyleSheet.create()` calls** with `useMemo(() => makeXxx(t), [t])`.
4. **48pt minimum height** for all tappable elements.
5. **`Pressable` over `TouchableOpacity`** — supports ripple, pressed state API.
6. **`accessibilityRole` and `accessibilityLabel`** are mandatory on all interactive elements.
7. **`onRequestClose`** is mandatory on all `Modal` components.
