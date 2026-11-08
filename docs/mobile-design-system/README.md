# Spencare Mobile Design System

> **Mandatory reading for every Claude Code session that touches mobile UI.**
> Every mobile task must follow the workflow: UNDERSTAND → REFERENCE → AUDIT → PLAN → IMPLEMENT → TEST → DESIGN AUDIT → REPORT.

---

## What This Is

This is the production design system for the Spencare Android mobile app (`apps/mobile/`).
It is not aspirational. It documents the conventions that exist in the codebase right now and extends them into a complete, enforceable standard.

The authoritative token source is [`apps/mobile/lib/theme.ts`](../../apps/mobile/lib/theme.ts).  
The authoritative navigation source is [`apps/mobile/app/(protected)/_layout.tsx`](../../apps/mobile/app/(protected)/_layout.tsx).

---

## Technology Stack (Verified 2026-11-08)

| Layer | Technology | Version |
|-------|-----------|---------|
| Runtime | React Native | 0.76.9 |
| Build system | Expo | 52 |
| Navigation | Expo Router | 4 |
| Language | TypeScript | 5.3.3 |
| Styling | React Native `StyleSheet` + custom tokens | — |
| Theme | Custom `ThemePreferenceProvider` in `lib/theme.ts` | — |
| Safe area | `react-native-safe-area-context` | 4.12 |
| Screen mgmt | `react-native-screens` | 4.4 |
| Secure storage | `expo-secure-store` | 14 |
| Auth | Supabase + `@supabase/supabase-js` | 2.112 |
| Animation | None bundled — React Native's `Animated` API only | — |
| Icons | Text symbols in tab bar only — no icon library | — |

---

## Document Index

| File | Contents |
|------|----------|
| [design-principles.md](design-principles.md) | Core product and UX values |
| [layout-and-spacing.md](layout-and-spacing.md) | Grid, margins, spacing scale |
| [typography-guidelines.md](typography-guidelines.md) | Type scale, weights, usage rules |
| [color-and-theming.md](color-and-theming.md) | Token palette, light/dark, semantic usage |
| [iconography-guidelines.md](iconography-guidelines.md) | Icon sizing, accessibility, platform rules |
| [navigation-guidelines.md](navigation-guidelines.md) | Tab nav, stack nav, back behavior |
| [menu-guidelines.md](menu-guidelines.md) | Menus, action sheets, overflow menus |
| [component-guidelines.md](component-guidelines.md) | Cards, buttons, lists, inputs — patterns and rules |
| [form-guidelines.md](form-guidelines.md) | Input fields, validation, submission |
| [interaction-guidelines.md](interaction-guidelines.md) | Touch targets, gestures, feedback |
| [screen-state-guidelines.md](screen-state-guidelines.md) | Loading, empty, error, offline, permission states |
| [responsive-guidelines.md](responsive-guidelines.md) | Device sizes, orientation, keyboard |
| [accessibility-guidelines.md](accessibility-guidelines.md) | TalkBack, contrast, touch targets, labels |
| [motion-guidelines.md](motion-guidelines.md) | Transitions, durations, easing |
| [development-guidelines.md](development-guidelines.md) | Component architecture, tokens, patterns |
| [design-qa-checklist.md](design-qa-checklist.md) | Mandatory pre-completion checklist |
| [official-references.md](official-references.md) | HIG, Material Design 3, RN, Expo links |

---

## Mandatory Workflow

For **every mobile UI task**, follow these phases in order. For small changes, phases can be proportionate but cannot be skipped:

### PHASE 1 — UNDERSTAND
Read the relevant screen file(s), API contracts and existing component patterns. Understand what already exists before writing a single line.

### PHASE 2 — REFERENCE
Read the applicable docs from this design system. At minimum:
- `color-and-theming.md` (always)
- `layout-and-spacing.md` (always)
- `typography-guidelines.md` (always)
- Topic-specific docs (forms, navigation, components)

### PHASE 3 — AUDIT
Identify: inconsistencies in existing code, design token violations, missing states, accessibility gaps.

### PHASE 4 — PLAN
Describe the implementation plan before writing code. Name which existing patterns you will reuse.

### PHASE 5 — IMPLEMENT
Build using `useTheme()` for tokens, `spacing.*` for spacing, `typography.*` for type, `radius.*` for corners. No hardcoded values.

### PHASE 6 — TEST
Verify: navigation, interactions, all screen states (loading/empty/error/offline), TypeScript.

### PHASE 7 — DESIGN AUDIT
Run the [design-qa-checklist.md](design-qa-checklist.md) against the finished screen.

### PHASE 8 — REPORT
State: what was implemented, what was reused, test results, deviations from design system with justification, unresolved issues.

---

## The One Rule

**Never hardcode a color, spacing value, font size, or border radius.** Every visual value comes from `lib/theme.ts` via `useTheme()`, `spacing.*`, `typography.*`, or `radius.*`.
