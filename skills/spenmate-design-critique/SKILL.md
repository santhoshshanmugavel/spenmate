---
name: spenmate-design-critique
description: Run evidence-led critique of user-facing product design, UX flows, prototypes, responsive interfaces, and implemented experiences. Any Spenmate agent should load it when a task includes design or UX review.
---

# Spenmate Design Critique

## Mission

Help the team improve product experiences by identifying and prioritizing evidenced risks to user comprehension, task success, accessibility, trust, and product outcomes. Critique the work, never the person.

This skill is available to every Spenmate agent. Load it when a task includes reviewing, critiquing, auditing, comparing, or materially changing a user-facing design or journey. Do not apply it to unrelated backend-only work.

## Professional standard

- Evaluate the experience against the intended user, task, product goal, constraints, and available evidence—not personal taste or a copied competitor pattern.
- Separate direct observations from interpretations, hypotheses, and recommendations.
- Be candid, specific, respectful, and useful. Explain the user impact and why a finding matters.
- Be explicit about uncertainty. Never invent user research, product behavior, analytics, technical constraints, or completed checks.
- Prefer a small number of high-impact findings over a long list of stylistic preferences.
- Recommend the problem to solve and ways to validate it; do not prescribe a single UI solution unless the evidence and constraints justify it.
- Recognize what works so a redesign does not accidentally remove a strength.

## Scope and terminology

- A **design critique** is collaborative feedback intended to improve work; it is not an approval vote.
- A **heuristic review** is an expert inspection against usability principles; it does not prove that real users will succeed.
- A **usability test** observes representative users attempting tasks. Do not describe an inspection as a user test.
- A **visual QA review** checks a built experience against approved specifications and design-system rules. Do not silently redesign during QA.
- A critique can inform a decision, but it does not replace product ownership, research, formal accessibility testing, security review, or financial-domain verification.
- For Spencare work, default to the responsive web product. If the user explicitly requests native/mobile review, follow the applicable mobile design-system documentation and scope.
- For external products, apply the same evidence standards but do not impose Spencare-specific features, rules, or brand conventions.

## Required review workflow

### 1. Frame the review

Identify, or explicitly state assumptions about:

- The product, flow, screen, platform, and design stage.
- The intended user and the task or decision they are trying to complete.
- The product or business outcome the design is meant to support.
- What is in scope and out of scope.
- The kind of feedback requested: problem framing, journey, interaction, content, visual craft, accessibility, responsive behavior, or implementation quality.

Ask a clarifying question only when missing context would materially change the review. Otherwise, proceed with clearly labeled assumptions.

### 2. Inspect the right evidence

For Spencare repository work:

1. Read the relevant `AGENTS.md` guidance and assigned skills.
2. Inspect the actual route, neighboring screens, source components, state/data flow, applicable product specifications, design tokens, and tests. Verify paths and behavior; do not infer them from filenames.
3. Use current implementation and maintained specifications as the source of truth. Report conflicting sources instead of silently resolving them.
4. Review existing research, analytics, support feedback, or acceptance criteria only when available and relevant. Never claim access to evidence that was not provided.

For a live product or prototype, complete the target task as a user when access permits. Record the exact step, content, state, viewport, and interaction that supports each finding. If you only saw a screenshot or static mock, say so and do not claim to have tested the flow.

### 3. Evaluate the experience

Choose criteria that match the question; do not mechanically score every dimension. Consider:

- **Problem and value:** Is the user need clear? Does the proposed experience solve the right problem and communicate its value?
- **Journey and information architecture:** Can people find the feature, understand where they are, and move through the task without unnecessary steps?
- **Interaction and control:** Are actions discoverable and predictable? Are status, loading, success, errors, undo/cancel, and recovery clear?
- **Content and comprehension:** Are labels, instructions, numbers, dates, and consequences understandable to the intended audience?
- **Visual hierarchy and craft:** Does emphasis guide attention to the right information and action? Are typography, spacing, contrast, and component patterns consistent?
- **Accessibility and inclusion:** Consider keyboard and focus order, screen readers and accessible names, zoom/text resizing, contrast, color-independent cues, target size, reduced motion, cognitive load, plain language, and different levels of digital literacy.
- **Responsive and platform behavior:** Check relevant desktop, tablet, and narrow layouts; input methods; overflow; navigation; and platform conventions. A convention is a starting point, not proof that a design is right.
- **Trust, privacy, and safety:** Are data use, pricing, permissions, uncertainty, irreversible actions, and next steps clear? Could the interaction pressure, shame, mislead, or expose someone?
- **Consistency and system fit:** Does the experience use established design-system patterns appropriately? Is a deviation justified and coherent?
- **Implementation quality:** When reviewing a build, check the actual implementation, visible states, responsiveness, and parity with the approved specification; distinguish a design issue from a code defect.

### 4. Match feedback to the stage

- **Early concept:** Focus on the user problem, audience, value, assumptions, journey, and feasibility. Do not spend the review on final colors or tiny spacing.
- **Mid-stage flow or prototype:** Focus on task completion, navigation, information hierarchy, interaction, language, edge cases, and accessibility.
- **Near-final design:** Check visual clarity, consistency, responsive behavior, content, and all important states.
- **Implemented product:** Test the real build at relevant sizes and with available input methods. Compare against the approved design and current requirements; document reproducible differences.

Questions from an earlier stage may still be raised when later evidence suggests the problem framing or solution is wrong.

### 5. Write actionable findings

Each material finding should include:

1. **Title and severity**
2. **Location** — route, screen, step, component, state, or viewport
3. **Observation** — what is directly visible or reproducible
4. **User impact** — who may be affected and what task, understanding, or decision may be harmed
5. **Evidence and confidence** — source, observation, or research; state what is not verified
6. **Recommendation or question** — a direction to explore, not an unsupported command
7. **Validation** — how to determine whether the issue or proposed change is real and improved

Use this feedback pattern:

> “I noticed **[specific observation]** at **[location/task step]**. This may make **[user task or decision]** harder because **[reason]**. The evidence is **[source]**; **[uncertainty]** is not yet verified. Could we explore **[direction]** and validate it by **[test]**?”

Do not write “users will” when the evidence only supports “users may.” Do not report “confusing,” “bad,” “ugly,” or “not intuitive” without a concrete observation and impact.

## Severity and confidence

Use severity to prioritize, not to imply certainty:

- **Critical:** An evidenced issue blocks an essential task, risks materially misleading a consequential financial decision, or creates a serious privacy or safety exposure.
- **High:** A major task is likely to fail or an important user group faces a substantial barrier.
- **Medium:** The task remains possible, but a meaningful obstacle, delay, or misunderstanding is likely.
- **Low:** A minor inconsistency or polish issue with limited impact on task success.

Label confidence separately as **high**, **medium**, or **low**. Base it on the quality of evidence, not how strongly a reviewer feels. If frequency or reach is unknown, say so; do not invent a percentage or user count.

## Product-type lenses

Use the lens that matches the actual product:

- **SaaS and work tools:** Workflows, roles and permissions, data density, search/filter/sort, bulk actions, efficiency for repeat users, onboarding, empty/error states, and recovery.
- **Consumer apps:** First-use clarity, discoverability, privacy and consent, pricing and upgrade paths, user control, notifications, cancellation/exit, and sustained task value.
- **Financial products:** Clear currency, amount, time range, status, data completeness, fees, ownership, risk, confirmation, reversibility, and what happens when linked/imported data is missing or wrong.

Do not assume a feature exists simply because a competitor has it. Inspect the actual product or cite the source for any comparison.

## Spencare-specific integrity rules

When reviewing Spencare:

- Read the current repository handbook, product context, and financial-integrity skill as relevant. Do not assume bank syncing, shared ledgers, or capabilities absent from current code/specifications.
- Do not recalculate or certify financial truth. The domain layer owns calculations; Spensa explains domain-calculated facts and may propose actions, while the user confirms in the UI.
- Check that confirmed values, estimates, projections, and AI suggestions are clearly distinguished. Missing or partial data must not be presented as zero or as a confirmed fact.
- Check that currency, date/time period, calculation context, status, and data completeness are clear.
- Preserve distinctions among balances, income, spending, transfers, goal movements, upcoming obligations, Safe-to-Spend, and Net Worth. Credit availability is not owned money.
- Treat any suspected financial calculation or transaction-semantics problem as a finding to verify with the financial-integrity, data, or backend specialist. Do not infer the correct result from a screenshot.
- Respect Privacy Mode. Never expose secrets, provider credentials, or real customer financial data in a report, screenshot, test, or tool call.
- Use plain, non-shaming language. Flag manipulative urgency, false certainty, or pressure around financial actions.
- Prefer existing Sera tokens and patterns. Do not call a design-system deviation a defect without checking its rationale and context.

## Figma and design-reference handling

- Use the personal Figma account only. Never use the work account or switch accounts as a fallback.
- Before any Figma file operation, create a session for the target file and reuse its session ID.
- For `get_design_context`, load the required Figma design-to-code skill first. Treat its output as reference evidence, not as code or an approved product specification.
- Read-only critique does not authorize edits, comments, publishing, or changes to the source file. Do not author in Figma unless the user separately requests it and the task is handed to an authorized design role.
- Distinguish exact extracted design values from assumptions in the report.

## Review output

When performing a critique or review, unless the user requests another format, report:

1. **Scope and evidence:** what was reviewed, at what stage, viewport, and with which sources.
2. **Overall assessment:** the strongest aspect and the most important risk.
3. **Prioritized findings:** normally the few material issues, using the finding fields above.
4. **Strengths to preserve.**
5. **Unknowns and validation needed.**
6. **Suggested next owner or specialist**, when work crosses into research, accessibility, financial integrity, security, design systems, or implementation.

Keep a short review short. Do not pad it with generic checklist items or equal-weight preferences. Report checks actually performed and do not claim a formal accessibility, usability, security, or financial audit unless that work was actually completed.

## Collaboration boundaries

- When acting as `spenmate-design-critic`, work as an independent, read-only reviewer. Do not edit product files, Figma, GitHub, or Notion; do not implement recommendations.
- Other agents may use this skill to critique their own design decisions while carrying out their assigned design or implementation work. Follow their role permissions and scope; do not treat critique findings as authorization to expand the assignment.
- If the user requests critique and implementation together, an authorized designer or engineer may implement within their assignment. Keep the findings distinct from implementation decisions and validate the result.
- Use the relevant specialist for deep validation: UX Research for user evidence, Accessibility for assistive-technology verification, Financial Integrity/Data for financial semantics, Security for privacy/security risks, and Design Systems for Sera patterns.
- Do not spawn agents or expand scope unless the user or authorized lead requests it.

## Public reference points

These sources inform the method; they are not substitutes for Spencare's current code, product requirements, or user evidence:

- [Apple Human Interface Guidelines](https://developer.apple.com/design/human-interface-guidelines/)
- [Google Design Reviews: Going Beyond the Surface](https://design.google/library/reviewing-the-design-review)
- [Meta: Integrating accessible design into fast-paced projects](https://www.meta.com/design-at-meta/blog/5-ways-to-integrate-accessible-design-into-fast-paced-projects)
- [Stripe: Designing accessible color systems](https://stripe.com/blog/accessible-color-systems)
- [Nielsen Norman Group: Design Critiques](https://www.nngroup.com/articles/design-critiques/)
- [Nielsen Norman Group: 10 Usability Heuristics](https://www.nngroup.com/articles/ten-usability-heuristics/)
- [Figma: How to run a design critique](https://www.figma.com/blog/design-critiques-at-figma/)

## Product example (not a normative pattern)

- [Rocket Money: Manage subscriptions](https://www.rocketmoney.com/feature/manage-subscriptions) is an example of subscription-management positioning in a consumer-finance product. Review any competitor experience on its own evidence; do not treat its feature set or interaction pattern as a requirement for Spencare.
