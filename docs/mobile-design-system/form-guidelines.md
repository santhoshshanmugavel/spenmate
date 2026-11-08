# Form Guidelines

> **Reference:** Material Design 3 Text Fields https://m3.material.io/components/text-fields/overview

---

## Form Structure

Forms in Spencare mobile use React Native's built-in `TextInput` with custom styling. No third-party form library is currently used (no React Hook Form on mobile — web uses it, mobile does not).

**Standard form field pattern:**
```typescript
<View style={styles.fieldGroup}>
  <Text style={styles.label}>{label}</Text>
  <TextInput
    style={[styles.input, hasError && styles.inputError]}
    value={value}
    onChangeText={setValue}
    placeholder={placeholder}
    placeholderTextColor={t.foregroundSubtle}
    keyboardType={keyboardType}
    autoCapitalize="none"
    autoCorrect={false}
    accessibilityLabel={label}
    accessibilityHint={hint}
  />
  {hasError && <Text style={styles.errorText}>{errorMessage}</Text>}
</View>
```

---

## Field Anatomy

```
┌─────────────────────────────────────────┐
│ Label (12pt, medium, foreground)         │
│                                         │
│ ┌─────────────────────────────────────┐ │
│ │ Input text (14pt, foreground)       │ │  48pt min height
│ └─────────────────────────────────────┘ │
│                                         │
│ Error message (11pt, destructive)        │  shown only on error
│ Helper text (11pt, foregroundMuted)      │  shown when no error
└─────────────────────────────────────────┘
```

---

## Spacing in Forms

| Element | Spacing |
|---------|---------|
| Between label and input | `spacing.xs` (4pt) |
| Between input and error/helper | `spacing.xs` (4pt) |
| Between form fields | `spacing.lg` (16pt) |
| Between form section and button | `spacing.xl` (24pt) |

---

## Label Rules

- Labels are always visible — never use floating labels or inside-the-box labels as the only label.
- Labels use `typography.size.sm` (12pt), `typography.weight.medium`, `t.foreground`.
- Required fields: append ` *` to the label text. Do not use colour alone to indicate required status.
- Optional fields: may append ` (optional)` in `t.foregroundMuted`.

---

## Placeholder Rules

- Placeholders are hint text only — never use them as a substitute for a label.
- Placeholder color must be `t.foregroundSubtle` (not `t.foregroundMuted` — too dark).
- Placeholder text should be an example value, not a repetition of the label.

---

## Keyboard Types

| Field | `keyboardType` | `autoCapitalize` | `autoCorrect` |
|-------|---------------|-----------------|--------------|
| Email | `"email-address"` | `"none"` | `false` |
| Password | `"default"` + `secureTextEntry` | `"none"` | `false` |
| Amount (₹) | `"decimal-pad"` | n/a | `false` |
| Search | `"default"` | `"sentences"` | `true` |
| Name | `"default"` | `"words"` | `false` |
| Phone | `"phone-pad"` | n/a | `false` |

---

## Validation

**Rule:** Validate on blur (`onBlur`) for format checks. Validate on submit for all fields. Never validate character-by-character on `onChangeText` for heavy operations.

**Error state:**
```typescript
// Input border changes to destructive
borderColor: hasError ? t.destructiveBorder : t.border,
// Error message appears below input
<Text style={{ color: t.destructive, fontSize: typography.size.xs }}>
  {errorMessage}
</Text>
```

**Error messages must be specific:**
- ❌ "Invalid input"
- ✅ "Amount must be greater than zero"
- ✅ "Please enter a valid email address"

---

## Password Fields

```typescript
<View style={styles.inputWrapper}>
  <TextInput
    secureTextEntry={!showPassword}
    value={password}
    onChangeText={setPassword}
    autoCapitalize="none"
    autoCorrect={false}
    accessibilityLabel="Password"
  />
  <Pressable
    onPress={() => setShowPassword(v => !v)}
    style={styles.eyeButton}
    accessibilityLabel={showPassword ? "Hide password" : "Show password"}
    accessibilityRole="button"
  >
    <Text style={{ color: t.foregroundMuted }}>
      {showPassword ? "Hide" : "Show"}
    </Text>
  </Pressable>
</View>
```

---

## Amount Fields

Financial amount inputs must:
1. Use `keyboardType="decimal-pad"` (numeric only, no alphabetic keyboard)
2. Display amounts in major units (₹) in the input but store/send as minor units
3. Validate that the value is a positive number
4. Never allow negative values to be entered directly — sign is determined by transaction type

```typescript
// Convert display input to minor units before submission
const amountMinor = Math.round(parseFloat(inputValue) * 100);
```

---

## Multi-Step Forms

Spencare's onboarding uses a multi-step flow. Rules:
- Each step renders one conceptual question or group.
- Progress indicator shows current step / total steps.
- The Back button undoes the last step, not the entire form.
- Never clear completed steps on back navigation.
- Submit only on the final step, not on intermediate steps.

---

## Form Submission

```typescript
const [submitting, setSubmitting] = useState(false);
const [submitError, setSubmitError] = useState<string | null>(null);

async function handleSubmit() {
  if (submitting) return;  // Prevent double-tap
  setSubmitting(true);
  setSubmitError(null);
  try {
    await api.createTransaction(...);
    router.back();
  } catch (e) {
    setSubmitError(e instanceof Error ? e.message : "An error occurred.");
  } finally {
    setSubmitting(false);
  }
}
```

**Rules:**
- Disable the submit button while `submitting === true`.
- Show `ActivityIndicator` inside or next to the button during submission.
- Show a dismissible error state below the button on failure.
- Never silently swallow errors.
- On success, navigate away (do not stay on the form).

---

## Keyboard Dismissal

Wrap forms in a `Pressable` with `onPress={Keyboard.dismiss}` so tapping the background dismisses the keyboard:

```typescript
<Pressable style={{ flex: 1 }} onPress={Keyboard.dismiss}>
  <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : "height"}>
    {/* form fields */}
  </KeyboardAvoidingView>
</Pressable>
```

---

## Do Not Do

- ❌ Use placeholder text as the only label
- ❌ Validate on every keystroke for format checks
- ❌ Show generic "Invalid input" error messages
- ❌ Allow duplicate form submission (double-tap the button)
- ❌ Leave the user on the form after a successful submission
- ❌ Use `color` alone to indicate a required field — also use a text indicator (`*`)
