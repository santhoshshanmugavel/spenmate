---
title: Spencare Design Intelligence
version: 1.0
reviewed: 2026-12-13
---

# Spencare Design Intelligence

> This document is the canonical design governance and UX knowledge base for every Spencare feature, redesign, screen, flow, component, prototype, and UI-affecting engineering task.

## Authority and evidence

Use this precedence order: explicit task scope; approved product/security/privacy/financial/engineering requirements; existing Spencare design skill and design-system tokens; this knowledge base; platform guidance; general UX laws/skills; personal taste.

Label information as [PRODUCT], [PLATFORM], [SOURCE], [RECOMMENDATION], or [OPEN]. Do not silently turn recommendations into approved product requirements. A directory listing is not the full underlying skill; the source register and coverage limits are explicit.

## Product foundation

Spencare/Spensa is a context-aware financial intelligence experience—not merely a chatbot. AI answers must use structured financial data and derived state. No guessing or invented balances, transactions, budgets, due dates, or capabilities.

Product principles: trust before data extraction; clarity before cleverness; truth before reassurance; user control before automation; useful intelligence before decoration; dignity without judgment.

Keep these concepts distinct:
- Bank/cash balance is owned money.
- Credit is borrowed spending capacity, not owned money; available credit is limit minus usage and must not increase safe-to-spend cash.
- Investments may contribute to net worth but are not daily spending cash.
- Goals reserve funds logically and do not lock or move funds unless a confirmed transfer occurs.
- Upcoming bills are predictions/expected obligations, not completed transactions.
- Budget remaining and account balance are different concepts.

The supplied Spensa AI spec and Spencare MVP describe overlapping but non-identical safe-to-spend formulations and states. The canonical formula/precedence across budgets, goal reserves, bills, account filters, cards, and investments is [OPEN]. UI and agent prompts must use the authoritative computed metric, never duplicate calculations or resolve this conflict by guessing.

## UX and human behaviour

Use Laws of UX as design prompts, not universal laws: aesthetic-usability, choice overload, chunking, cognitive bias/load, Doherty threshold, Fitts, flow, goal gradient, Hick, Jakob, common region, proximity, Prägnanz, similarity, uniform connectedness, mental models, Miller, Occam, active-user paradox, Pareto, Parkinson, peak-end, Postel, selective attention, serial position, Tesler, Von Restorff, working memory, and Zeigarnik.

Operational questions: Is the hierarchy honest? Are options grouped? Is required information easy to find? Do controls communicate purpose? Are related items grouped? Does the flow reduce avoidable recall and friction? Are consequential choices framed neutrally? Does the system accept reasonable input while validating financial ambiguity safely? Does feedback make state and recovery clear?

Affordances/signifiers, visual hierarchy, grids/spacing, typography, colour, dark mode, shadows/elevation, icon/button hierarchy, feedback states, micro-interactions, and overlays must all serve comprehension and task success.

## Platform guidance

Use Apple HIG for Apple-native experiences and as a quality reference elsewhere—not as a mandate to make web/PWA look like iOS. Apply clarity, deference, depth, readable/scalable typography, semantic/adaptive colour, safe-area/layout conventions, meaningful materials, platform inputs, VoiceOver, focus, contrast, and reduced motion. Apple point sizes and touch targets are context-specific, not automatic CSS tokens. 8-point grid is a common convention, not a universal platform mandate.

Google conversational principles: keep it short; give users credit; optimise relevance; delight without distracting; support beginners and experts; take turns; do not pretend to read minds. Material themes: purposeful surfaces, intentional graphic hierarchy, adaptable components, meaningful motion.

## Visual, interaction, responsive and accessibility quality

- One clear primary purpose and action per screen; establish hierarchy through grouping, position, contrast, typography, and whitespace.
- Do not make every card equally prominent. Use charts only when they answer a real question; label axes, periods, series and values; provide accessible alternatives.
- Use semantic typography, tabular numerals where useful, semantic colour tokens, light/dark themes, non-colour status cues, and contrast checks.
- Reuse tokens/components; distinguish primary, secondary, tertiary and destructive actions; no unlabeled icon-only controls.
- Motion must clarify cause/effect, state change, or continuity. Respect reduced-motion, avoid layout shifts, test interrupted animation and fast repeated input.
- Treat desktop, tablet, mobile web/PWA and native mobile as distinct contexts. Do not squeeze desktop columns into mobile. Test 320–375px, 390–430px, tablet and desktop as relevant; verify overflow, focus, touch, virtual keyboard, safe areas, dialogs, tables, charts and navigation.
- [RECOMMENDATION] WCAG 2.2 AA for web/PWA plus native platform accessibility checks; confirm exact conformance target with product owner.

## UX writing and AI conversation

Use concise, specific, verb-led, human language. Error messages explain what happened, why (if known), and how to recover; do not blame the user. Success states confirm only completed actions. Label facts, estimates, predictions, and suggestions distinctly. Never shame users about money or create fake urgency.

For meaningful copy decisions, consider safe/direct, warm/human, and distinctive variants with rationale and risk. Avoid unnecessary variants for routine microcopy.

Main chat is scoped to answer, summarise, and perform approved simple transaction actions. Structural budget/goal/account changes use the required structured sidekick/flow. Use no more than three contextual quick replies, no duplicates, reflect current user state, and let explicit decision/confirmation buttons take precedence. Ask when essential information is missing; do not invent amount, account, category, or permission.

Trust: explain why sensitive financial data is requested and what value it enables. Demo data must be clearly sandboxed and must never be confused with real records or trigger real external actions. Confirm consequential/destructive actions. Do not overstate security or privacy claims.

## Design skill routing

Use the right focused method, not every skill at once:
- Design critique/accessibility audit for reviews; prioritise by severity, impact, and concrete fixes.
- Frontend design for purposeful, distinctive production UI; avoid generic repeated cards, decorative gradients/charts, and arbitrary icons.
- UX flow/wireframing for entry points, decision points, states, confirmation, completion, and recovery.
- UX copy for contextual, consistent, localised, accessible messaging.
- Design-system audit/extend for tokens, components, semantic mapping, and cross-surface consistency.
- Animation/gesture methods for motion opportunities, choreography, performance, reduced motion, and touch-native interactions.
- Visual taste/art direction for considered type, colour, composition, and finish; avoid blindly copying one aesthetic into finance UX.
- Cook-style production loop: brief/success bar → inspect references → prototype/build → render target sizes → compare → critique → iterate → approve.
- Stress tests: long labels, large values, empty lists, slow networks, layout shift, interrupted animations, odd inputs.

Emil Kowalski skill family reviewed: emil-design-eng, animate, animate-expo, review-animations, improve-animations, find-animation-opportunities, remove-animations, choreograph, animation-performance, animation-vocabulary, apple-design, gestures, pick-ui-library, prototype, mobile-native, break-ui, fix-layout-shift, interrupt-ui, learn-taste, ask-emil, ask-sonner. Use the matching subskill only when appropriate.

Third-party skills are executable instruction/code. Inspect provenance, files, permissions, hooks, and install scripts. Do not automatically install. Pin approved versions/SHAs and maintain an allowlist.

## Required workflow for every UI task

1. Read task scope, current product specs/PRD, current route/components, design tokens, state/data flow, tests, and adjacent screens.
2. Frame user/context/device, primary task, critical information, next action, friction/risk, and observable success.
3. Map journey and all relevant first-use, empty, partial, loading, error, success, disabled, offline, confirmation and recovery states.
4. For significant work, compare at least two plausible layouts/flows and trade-offs; keep small fixes lightweight.
5. Choose using product evidence, user signals, platform guidance, UX laws and accessibility. Label assumptions and surface unresolved money/security/consent decisions.
6. Implement with existing architecture, components and tokens. Keep logic separate from presentation. Every control must work or be clearly disabled with an explanation. No unrelated refactors.
7. Verify relevant tests, lint/type/build/browser/device checks; responsive sizes, dark mode, keyboard/touch/accessibility, real data, long labels, large/zero/missing values, slow loading, and interrupted actions.
8. Critique and fix meaningful issues before completion. Never claim a check not run.
9. Record significant decisions: problem, evidence, ambiguity, options, trade-offs, decision, UI changes, result, open questions.

## Review checklist

- [ ] User goal and success criteria are explicit.
- [ ] Authoritative requirements and existing patterns inspected.
- [ ] Financial data/calculations come from source of truth.
- [ ] Fact/estimate/prediction/suggestion are distinguishable.
- [ ] Cash, credit, investments, budget, goals, and bills are not conflated.
- [ ] Primary action and hierarchy are clear.
- [ ] Copy is specific, human, and non-judgmental.
- [ ] Relevant states and recovery are covered.
- [ ] Confirmation and destructive behaviour are clear.
- [ ] Responsive and accessibility checks are considered and performed where possible.
- [ ] Tokens/components reused or extension justified.
- [ ] No decorative chart, badge, gradient, or animation without purpose.
- [ ] Relevant tests and visual checks are honestly reported.
- [ ] Outcome and unresolved risks recorded.

## Quality rubric

Score 1–5 for task clarity, financial truth, hierarchy, consistency, accessibility, responsiveness, states/feedback, visual craft, performance, and trust. A score of 1–2 in financial truth, accessibility, task clarity, or action safety blocks release until resolved.

## Decision story format

For meaningful design decisions record: (1) direct title; (2) hook/evidence; (3) before state; (4) turning point and trade-offs; (5) actions/UI changes; (6) result. Show iterations and failures honestly. Distinguish measured impact from expected impact. Brainstorm 20–30 decisions, shortlist 7–10, and curate 3–4 for a long-form case study as a portfolio workflow—not a product requirement.

## Open decisions

1. Canonical safe-to-spend formula/precedence.
2. Whether onboarding can be skipped/deferred.
3. Google/email account linking when email already exists.
4. Exact accessibility conformance scope.
5. Canonical semantic colour tokens.
6. Third-party agent-skill allowlist and version policy.
7. Spencare motion durations/easing conventions.
8. Current UI framework and design-system conventions to confirm from codebase.

## Source register

- Laws of UX: https://lawsofux.com/ (detailed research already in Notion: https://app.notion.com/p/4353d7cf72b78194a2d0d9dcd65be316)
- UXPeak: https://www.uxpeak.com/
- AgenticSkills Design: https://agenticskills.io/category/design
- Apple HIG: https://developer.apple.com/design/human-interface-guidelines
- Superdesign Apple Design System: https://superdesign.dev/blog/apple-design-system
- Google principles: https://principles.design/authors/google/
- Collective Brain UX Copy/catalogue: https://collectivebrain.de/en/skills/design-ux-copy/ ; https://collectivebrain.de/en/skills/
- UiChemy UX Copy: https://uichemy.com/design-skills/ux-copy/
- Get Claude Skills UX Copy/UI: https://www.getclaudeskills.com/skills/ux-copy-anthropics ; https://www.getclaudeskills.com/skills/ui-design-skill-tw93
- UI Skills: https://www.ui-skills.com/ ; https://agenticskills.io/skills/ui-skills
- MuchSkills: https://www.muchskills.com/roles/skills-for-ui-designer
- Snyk: https://snyk.io/articles/top-claude-skills-ui-ux-engineers/
- Emil skills: https://agenticskills.io/skills/emilkowalski-skills ; https://github.com/emilkowalski/skills
- Cook: https://github.com/Leonxlnx/cook
- Taste Skill: https://github.com/Leonxlnx/taste-skill
- Existing Spencare skill: https://github.com/santhoshshanmugavel/spencare/blob/main/spencare-product-design-skill.md
- Spencare MVP 1, Spensa AI Spec, UX Portfolio Master Playbook, and Mastering Decision Stories for UX Portfolios uploads were inspected.

Coverage note: This is a source-based synthesis, not a verbatim copy of source pages. Several catalogues are dynamic and some linked skill folders were not exhaustively fetched; consult the original links for complete/latest content. Apple HIG and platform documentation should be reopened at implementation time.

## Maintenance

Review when a major feature, design system, financial rule, platform guidance, WCAG requirement, or approved agent skill changes. Add dated sources and evidence labels, preserve historic reasoning, resolve conflicts through the precedence rule, and keep a concise changelog.

**Changelog:** 2026-12-13 — initial knowledge base assembled.