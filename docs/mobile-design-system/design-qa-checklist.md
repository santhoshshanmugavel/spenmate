# Design QA Checklist

> Run this checklist on every screen before marking it ready for release. It is not optional. Incomplete screens must be listed as "NOT VERIFIED" in reports, not "PASS".

---

## How to Use This Checklist

For each screen:
1. Load the screen in the app (emulator or device)
2. Run through each section below
3. Record the result: ✅ PASS / ❌ FAIL / ⏭ NOT APPLICABLE / ⚠ PARTIAL

A screen passes only when every applicable item is ✅.

---

## 1. Screen States

| Check | Method |
|-------|--------|
| Loading state renders correctly | Force slow network or add `await delay(2000)` temporarily |
| Empty state renders correctly | Log out and use a fresh account; or delete all test data |
| Error state renders correctly | Temporarily throw an error in the data fetch |
| Error state has a Retry button that works | Tap Retry after an error |
| Populated state renders correctly | Standard usage |
| Privacy mode masks all amounts with "••••" | Toggle privacy mode in Settings |
| Pull-to-refresh works | Pull down on a scroll view |

---

## 2. Layout and Spacing

| Check | Method |
|-------|--------|
| Screen uses 16pt horizontal gutter | Visual inspection |
| No horizontal overflow at 360dp width | Test on emulator with 360dp viewport |
| Cards use `radius.lg` (14pt) corners | Visual inspection |
| Space between cards is `spacing.lg` (16pt) | Visual inspection |
| Screen content is not obscured by the tab bar | Scroll to the bottom |
| Safe areas are respected (top/bottom) | Test on a device with notch or nav bar |

---

## 3. Typography

| Check | Method |
|-------|--------|
| Section labels are uppercase, 12pt, semibold, `foregroundMuted` | Visual inspection |
| Body text is ≥14pt | Visual inspection |
| Financial amounts are ≥18pt, semibold | Visual inspection |
| Income amounts use `t.income` color | Visual inspection |
| Expense amounts use `t.expense` color | Visual inspection |
| No text uses `t.foregroundSubtle` for meaningful content | Inspect the code |

---

## 4. Color and Theming

| Check | Method |
|-------|--------|
| Screen works in light mode | Default |
| Screen works in dark mode | Toggle system dark mode |
| No hardcoded color values in the screen file | Search for `#` in the file |
| Primary actions use `t.primary` | Visual inspection |
| Destructive actions use `t.destructive` | Visual inspection |

---

## 5. Interaction and Touch

| Check | Method |
|-------|--------|
| All tappable elements are ≥48pt tall | Inspect `minHeight` or `paddingVertical` |
| Tappable elements have pressed state feedback | Tap and hold |
| Android ripple present on list items and buttons | Tap on Android emulator |
| Double-tap protection on submit buttons | Tap submit button twice rapidly |
| Long-press shows context menu where implemented | Long-press list items |

---

## 6. Accessibility

| Check | Method |
|-------|--------|
| Every `Pressable` has `accessibilityRole` | Search for `Pressable` in the file |
| Every interactive element has `accessibilityLabel` | Search for `Pressable` in the file |
| Icon-only buttons have descriptive `accessibilityLabel` | Inspect icon buttons |
| Financial amounts have accessible labels with sign and currency | Inspect `accessibilityLabel` props |
| Privacy mode amounts announce "Amount hidden" | Check `accessibilityLabel` in privacy mode code path |
| TalkBack can navigate the screen logically | Enable TalkBack, navigate the screen |
| Error messages have `accessibilityLiveRegion="polite"` | Inspect error Text elements |

---

## 7. Forms (if applicable)

| Check | Method |
|-------|--------|
| All form fields have visible labels | Visual inspection |
| Required fields marked with `*` | Visual inspection |
| Validation errors are specific and shown below the field | Submit invalid data |
| Submit button disabled while submitting | Submit and observe |
| Keyboard is dismissed when tapping outside | Tap outside an active input |
| Keyboard does not cover form inputs | Focus the bottom input, check if it scrolls into view |
| Amount inputs use `decimal-pad` keyboard | Tap an amount field |
| `returnKeyType` connects inputs in sequence | Tab through form fields |

---

## 8. Navigation

| Check | Method |
|-------|--------|
| Android system back gesture works | Press back |
| Screen title is correct | Visual inspection |
| Navigation to this screen from its entry points works | Follow each entry point |
| Deep link works (if applicable) | `adb shell am start -W -a android.intent.action.VIEW -d "spencare://..."` |

---

## 9. Data Integrity (financial screens)

| Check | Method |
|-------|--------|
| Amounts displayed are in major units (₹), not minor units | Compare displayed amount with database value ÷ 100 |
| Transfer transactions are not counted as income/expense | Check if any transfers appear in income/expense totals |
| Deleted transactions do not appear | Soft-delete a transaction, verify it disappears |
| `occurred_at` date is used for display, not `created_at` | Verify the date matches what the user entered |

---

## 10. Performance

| Check | Method |
|-------|--------|
| Screen loads in < 2 seconds on a mid-range device | Time the load |
| Long lists use `FlatList`, not `ScrollView` with `.map()` | Inspect the code |
| No unnecessary re-renders on theme change | Toggle dark mode while screen is open |

---

## Screen-Specific Checklists

### Home (Dashboard)
- [ ] Safe-to-Spend is the visually dominant element
- [ ] Net Worth shows assets minus liabilities
- [ ] Credit card available balance is NOT included in Safe-to-Spend

### Transactions
- [ ] Transfers are visually distinguished (not labeled income/expense)
- [ ] Deleted transactions do not appear in any list

### Goals
- [ ] "Already saved" metadata does NOT create a transaction
- [ ] Goal contributions DO debit the funding account

### Budgets
- [ ] Budget spending excludes transfers

### Upcoming / Bills
- [ ] Overdue bills are highlighted differently from upcoming bills

### Spensa
- [ ] Privacy mode: Spensa receives masked amounts, not real amounts

---

## Sign-Off Template

```
Screen: [name]
Date: [YYYY-MM-DD]
Tester: [name]
Device: [device or emulator model + Android version]

Section 1 — Screen States:    [ ] PASS  [ ] FAIL  [ ] PARTIAL
Section 2 — Layout/Spacing:   [ ] PASS  [ ] FAIL  [ ] PARTIAL
Section 3 — Typography:       [ ] PASS  [ ] FAIL  [ ] PARTIAL
Section 4 — Color/Theming:    [ ] PASS  [ ] FAIL  [ ] PARTIAL
Section 5 — Interaction:      [ ] PASS  [ ] FAIL  [ ] PARTIAL
Section 6 — Accessibility:    [ ] PASS  [ ] FAIL  [ ] PARTIAL
Section 7 — Forms:            [ ] PASS  [ ] FAIL  [ ] N/A
Section 8 — Navigation:       [ ] PASS  [ ] FAIL  [ ] PARTIAL
Section 9 — Data Integrity:   [ ] PASS  [ ] FAIL  [ ] N/A
Section 10 — Performance:     [ ] PASS  [ ] FAIL  [ ] PARTIAL

Overall: [ ] READY  [ ] NEEDS FIXES

Outstanding issues:
-
```
