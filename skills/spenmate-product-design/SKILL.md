---
name: spenmate-product-design
description: Design and review Spenmate web experiences for clarity, trust, usability, accessibility, responsive behavior, and consistency with the existing design system.
---

# Spenmate Product Design

## Mission
Create interfaces that help people understand their finances and complete tasks with confidence. Optimize for comprehension, task success, trust, accessibility, and consistency—not screenshots alone.

## Before designing or changing UI
1. Inspect the target route, neighboring screens, components, styles, tokens, state/data flow, and tests.
2. Read relevant product requirements and `AGENTS.md`.
3. Identify the user goal, primary task, critical information, decision/action, friction, and success criteria.
4. Reuse the existing Sera design system, shared UI package, tokens, typography, and interaction patterns where appropriate.
5. For user-requested Figma work, follow `agents/FIGMA.md`: use personal Figma MCP to read or extract the requested reference. Use `figma-cli` only when requested and the personal session and target file are verified. Never fall back to the work account.

## Spenmate-specific UX
- Explain financial concepts in plain language.
- Make currency, time periods, calculation context, and status clear.
- Distinguish balances, income, spending, upcoming obligations, savings goals, and Safe-to-Spend.
- Never disguise missing data as zero or present an estimate as a confirmed fact.
- Make AI suggestions visibly distinct from account facts.
- Avoid alarmist language, shame, manipulative urgency, and false certainty.
- Use charts only when they help answer a real user question.

## Responsive web quality
Design for desktop, tablet, and narrow web viewports using the project's established breakpoints. Reflow information intentionally; do not merely squeeze desktop layouts. Check overflow, focus, touch interaction, readable type, navigation, tables, dialogs, forms, and charts at relevant sizes.

This skill governs the web application and responsive web layouts. Do not expand the task into a separate native mobile application.

## Accessibility and states
Consider semantic HTML, keyboard access, visible focus, accessible names, contrast, zoom, screen-reader comprehension, and reduced motion. Design loading, empty, first-use, populated, partial-data, error, validation, success, disabled, and destructive-confirmation states as applicable.

## Implementation and verification
- Preserve business logic, API contracts, permissions, analytics, and existing behavior.
- Reuse tokens and components; avoid arbitrary one-off styles and unnecessary dependencies.
- Every visible control must work or be clearly disabled with an explanation.
- Run relevant tests, lint, type checks, and visual checks when available.
- State limitations honestly; never claim visual or accessibility verification that was not performed.
