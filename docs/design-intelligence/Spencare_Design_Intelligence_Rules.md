---
title: "Spencare Design Intelligence — UX Principles, Product Rules & Agent Skills"
version: "1.0"
reviewed: "2026-12-13"
status: "Working design governance baseline; distinguish approved product requirements from recommendations"
---

# Spencare Design Intelligence

## Purpose

This is the reusable design and UX knowledge base for every Spencare experience: web, responsive web, PWA, Android/mobile, and conversational AI surfaces. It exists so that every new feature, redesign, screen, flow, component, prototype, or UI-affecting engineering task uses the same decision quality.

**North star:** Help people understand their financial situation and confidently take the right next step, with as little friction as possible and without compromising trust, financial correctness, accessibility, or user control.

This document combines:
1. Product-specific requirements and existing Spencare design instructions.
2. External design principles and platform guidance.
3. Agent skill patterns and implementation workflows.
4. Explicitly labelled recommendations that still need product approval.

Do not treat every recommendation here as an already-approved business rule. Where product specifications conflict, follow the authoritative current product/engineering specification and surface the conflict rather than silently resolving it.

## 0. Authority, evidence and precedence

### 0.1 Precedence order

When making a design or implementation decision, use this order:

1. Explicit current task scope and user instruction.
2. Current approved product requirements, PRD, financial rules, security/privacy rules, and engineering architecture.
3. Existing Spencare product design skill and established design-system tokens/components.
4. This knowledge base's Spencare-specific design principles.
5. Platform guidance (Apple HIG, Google/Material, web accessibility standards).
6. General UX laws, design patterns, community skills, and visual references.
7. Personal preference.

Never override financial calculations, permissions, API contracts, privacy rules, or product behavior because an external design pattern appears more elegant.

### 0.2 Evidence labels

- **[PRODUCT]** Explicitly supported by Spencare product specifications or current product design skill.
- **[PLATFORM]** Platform-owner guidance or established platform convention.
- **[SOURCE]** Principle or method described by a cited design source.
- **[RECOMMENDATION]** Proposed Spencare application; validate against product owner, users, and engineering before treating as a hard requirement.
- **[OPEN]** Ambiguity, inconsistency, or decision not settled in the source material.

### 0.3 Source boundary

A web page's category listing, summary, or skill directory card is not the full contents of the underlying skill. This research captures what was visible in each source and links to the original for ongoing reading. It does not claim verbatim extraction of every repository file when not individually fetched.

---

# PART I — SPENCARE PRODUCT DESIGN FOUNDATION

## 1. Product context and user promise

### 1.1 What Spencare is

[PRODUCT] Spencare/Spensa is a context-aware financial intelligence experience. It brings accounts, transactions, budgets, goals, bills/recurring obligations, and credit into a coherent financial context so users can understand and manage money decisions.

[PRODUCT] Spensa is not merely a chatbot. It is a context engine: responses must be grounded in structured financial data and derived state. No guessing, no invented financial facts, and no unqualified claims.

### 1.2 Experience promise

Every screen or conversation should help the user answer one or more of these questions:

- What is happening with my money?
- Why is this number or insight true?
- What can I safely do next?
- What information is missing or uncertain?
- What action will change my financial records, and what will not?

### 1.3 Product values

1. **Trust before data extraction.** Earn confidence before requesting sensitive financial data.
2. **Clarity before cleverness.** Explain financial meaning in plain language.
3. **Truth before reassurance.** Never make a comforting claim that data cannot support.
4. **User control before automation.** Make consequential actions clear, reversible where possible, and confirmed when required.
5. **Useful intelligence before decoration.** Every chart, metric, badge, animation, or AI insight must help comprehension or action.
6. **Consistency without rigidity.** Reuse design patterns but adapt to task and device.
7. **Dignity without judgment.** Money can be emotionally sensitive; never shame or moralize.

## 2. Product-specific non-negotiables

### 2.1 Financial truth and data integrity

[PRODUCT]
- Use real application data and authoritative business logic.
- Never invent balances, spending values, budget status, due dates, income, or account state.
- Never assume missing data means zero.
- Show the relevant currency, period, account scope, data freshness, and source where needed to interpret a number.
- Distinguish confirmed facts, calculations, estimates, predictions, and AI suggestions.
- Explain when data is incomplete, stale, inconsistent, or manually entered.
- Do not present investment advice or market predictions; Spensa's source spec explicitly restricts this.
- Do not act on consequential user data without the required confirmation.

### 2.2 Money concepts must remain distinct

[PRODUCT]
- Bank/cash balance is owned money.
- Credit is borrowed spending capacity, not owned money.
- Available credit = credit limit − used credit.
- Credit availability must not increase safe-to-spend cash.
- Investment value contributes to net worth but is excluded from spending cash and safe-to-spend.
- Goals logically reserve money; they do not physically move or lock funds unless a specific confirmed transfer action occurs.
- Upcoming bills are predictions/expected obligations, not already-completed transactions.
- Budget remaining and account balance are different concepts.

**UX rule:** Never use one visual treatment or label that makes these amounts appear interchangeable. Pair values with explicit labels, time windows, and supporting context.

### 2.3 Safe-to-spend display

The uploaded Spensa AI spec expresses a safe-to-spend formula based on cash balance, goal allocation, and upcoming bills. The Spencare MVP notes define multiple states: available balance only; budget remaining; goal-protected amount; or both budget and goal protection. These are not fully identical formulations.

[PRODUCT] The interface must always show the correct authoritative computed metric and explain its composition.

[OPEN] Engineering/product must resolve the authoritative formula and precedence across budget, goal reservations, upcoming bills, account filters, and credit-card views. Do not copy a simplified formula into UI code or agent prompt without checking the latest implementation contract.

**Presentation rules:**
- Label the state accurately: “Available balance”, “Safe to spend”, or “Available credit”.
- State which accounts are included and which are excluded.
- Show goal reservations and upcoming obligations as explanatory subtext when applicable.
- Do not show negative safe-to-spend values if product logic clamps them; explain the limiting condition.
- If there are no eligible accounts, do not fabricate a metric; show the appropriate setup state.

### 2.4 AI and conversational behavior

[PRODUCT]
- AI responses must use structured financial context, current UI context, intent, and recent actions.
- Default response structure: Answer → Reason → optional Suggestion.
- Use calm, clear, non-judgmental language.
- Provide relevant next steps without forcing extra actions.
- Main chat can handle supported everyday operations and information retrieval; structural changes to budgets, goals, and accounts route through the structured sidekick/configuration flow where specified.
- Contextual quick replies must reflect user state; the MVP notes cap contextual quick replies at three, with decision buttons taking precedence and global quick buttons kept separate.
- Do not infer facts from a user's emotional language. Acknowledge the feeling, then offer verifiable facts and user-controlled steps.
- If data is missing, say what is missing and how to provide it.

[PLATFORM/SOURCE] Google's conversation principles reinforce brevity, natural language, contextual relevance, conversational turn-taking, and not pretending to read minds.

### 2.5 Trust-first onboarding and demo boundary

[PRODUCT] The MVP onboarding direction uses non-sensitive context first: locale, currency, time zone, basic intent, budget familiarity, and optional spending-area interests. It proposes a chat-like onboarding and personalized demo before encouraging sensitive data sharing.

[PRODUCT] Demo mode must behave like a real interactive preview but remain sandboxed:
- Uses pre-seeded mock data and precomputed demo context.
- Simulated additions, edits, goals, budgets, and balances stay within the demo.
- No real data persisted, no external APIs or bank connections triggered, and no exports.
- Demo and real financial data must never be visually or verbally confused.
- On exit, clear the demo state and initialize the real workspace as specified.

[RECOMMENDATION] Add persistent but unobtrusive “Demo data” labeling to all demo surfaces, plus a clear transition confirmation when moving into the user's real workspace.

### 2.6 User control and destructive actions

[PRODUCT] Clearly disclose the effect of edits, transfers, deletion, goal funding/withdrawal, and account changes. Destructive account deletion in the MVP spec requires a warning and 2FA confirmation and must account for linked goals.

[RECOMMENDATION] For every destructive or irreversible action, show: object affected, amount or count affected, downstream consequences, recovery options, and the explicit confirmation action. Do not make a destructive action the default or place it adjacent to common primary actions without sufficient separation.

---

# PART II — HUMAN-CENTRED UX PRINCIPLES

## 3. The 30 Laws of UX — practical interpretation for Spencare

The Laws of UX research already captured in Notion lists these 30 principles. Use them as design hypotheses and critique prompts, not universal laws or substitutes for research.

### 3.1 Perception, grouping and visual organisation

1. **Aesthetic–Usability Effect** — People may perceive attractive interfaces as easier to use. Apply: visual quality should support clarity and confidence, never mask poor usability or financial uncertainty.
2. **Law of Common Region** — Elements inside a shared boundary are perceived as related. Apply: group account totals, budget detail, and goal reservations with clear semantic boundaries.
3. **Law of Proximity** — Nearby elements are perceived as related. Apply: keep labels, values, periods, and explanatory context close together.
4. **Law of Similarity** — Similar-looking items appear related. Apply: use consistent styles for the same transaction type/status; never make unlike financial concepts look equivalent.
5. **Law of Uniform Connectedness** — Visually connected elements are perceived as one group. Apply: connect chart legends, series, and values clearly; avoid decorative connectors that imply false relationships.
6. **Law of Prägnanz** — People tend to perceive the simplest organised form. Apply: simplify complex financial information while preserving the distinctions that matter.
7. **Von Restorff Effect** — A distinctive item attracts attention. Apply: reserve strong emphasis for a genuinely important next action, unusual financial event, or critical status—not routine decoration.
8. **Visual hierarchy** — Not a named law in the 30 list, but a core practice. Apply: establish importance through order, scale, contrast, grouping, and whitespace; keep the primary task obvious.

### 3.2 Choice, decision-making and attention

9. **Choice Overload** — Too many options can impair decisions. Apply: progressive disclosure, focused choices, sensible defaults, and clear recommended next steps.
10. **Hick’s Law** — More choices generally increase decision time. Apply: reduce simultaneous choices in onboarding, account setup, and financial configuration; do not hide necessary options merely to reduce choice count.
11. **Selective Attention** — People focus on selected information and miss other content. Apply: surface the most decision-relevant number first, then provide context and disclosure for details.
12. **Cognitive Bias** — People use mental shortcuts that can distort judgment. Apply: avoid framing that exaggerates risk, induces guilt, or exploits loss aversion; show balanced comparisons.
13. **Peak-End Rule** — People remember emotionally intense moments and endings. Apply: make high-stakes moments—first insight, import completion, transaction correction, onboarding exit—clear and reassuring through evidence, not hype.
14. **Goal-Gradient Effect** — Motivation can increase as people approach goals. Apply: show accurate progress and achievable next steps; avoid manipulative streaks or guilt when users pause.
15. **Zeigarnik Effect** — Unfinished tasks may remain mentally salient. Apply: show setup progress and saved incomplete work, while avoiding anxiety-inducing nagging.
16. **Serial Position Effect** — People may remember first and last items best. Apply: place critical setup items and final review/confirmation information where it is easy to notice.
17. **Pareto Principle** — A minority of causes may account for a majority of effects. Apply: highlight major spend drivers only when data supports the pattern; never assume a universal 80/20 split.

### 3.3 Memory and cognitive effort

18. **Chunking** — Group information into meaningful units. Apply: group transactions by date, financial summaries by category, and setup tasks into clear steps.
19. **Cognitive Load** — Mental effort should be managed. Apply: make one key decision at a time, use progressive disclosure, avoid dense jargon, and keep supporting context close.
20. **Miller’s Law** — A commonly cited memory limit; do not treat the “7±2” number as a universal UI constraint. Apply: chunk content and test comprehension rather than enforcing a fixed item count.
21. **Working Memory** — Users cannot reliably hold many pieces of information in mind. Apply: show relevant values and consequences in the same view; avoid making users remember figures from previous screens.
22. **Mental Model** — Users bring expectations about how a system works. Apply: reuse familiar financial patterns and explain where Spencare behaves differently—especially budgets, goals, credit, and predicted bills.
23. **Jakob’s Law** — Users expect familiar conventions from other products. Apply: use recognisable navigation, controls, and platform patterns unless there is a clear, tested reason to diverge.
24. **Paradox of the Active User** — People often learn by doing, not by reading first. Apply: provide safe examples, inline hints, and reversible exploration rather than front-loading lengthy tutorials.

### 3.4 Interaction, time and effort

25. **Fitts’s Law** — Larger and closer targets are easier to acquire. Apply: make primary touch actions large enough, place them within comfortable reach on mobile, and ensure sufficient separation between dangerous and frequent actions.
26. **Doherty Threshold** — Responsive feedback helps users stay engaged. Apply: acknowledge taps and actions promptly; for longer tasks, show progress and meaningful status rather than a frozen screen.
27. **Flow** — A flow state benefits from clear goals and immediate feedback. Apply: keep task progression visible and remove irrelevant interruptions from expense entry, import, and goal setup.
28. **Parkinson’s Law** — Work can expand to fill available time. Apply: make routine logging and setup efficient; avoid adding steps that do not improve accuracy or control.
29. **Tesler’s Law** — Complexity cannot always be removed; it must be managed. Apply: let the system handle parsing, aggregation, and calculations, but expose assumptions and give users control over consequential outcomes.
30. **Occam’s Razor** — Prefer the simpler explanation when evidence is otherwise equal. Apply: choose the least complex design that still handles real financial edge cases, accessibility, and user control.
31. **Postel’s Law** — The original maxim concerns protocol robustness; do not blindly apply “be liberal in what you accept” to financial inputs. Apply cautiously: accept common, well-defined formats where safe, validate strictly, and never silently reinterpret ambiguous money data.

### 3.5 Other useful laws referenced in the original site list

- **Miller’s Law vs. Chunking:** Do not confuse a memorable number with a prescriptive maximum. Test the actual task.
- **Serial Position vs. hierarchy:** Order helps memory but must not replace semantic prominence.
- **Choice Overload vs. user control:** Fewer visible choices should not mean removing the user's ability to inspect or change a decision.
- **Aesthetic–Usability Effect vs. trust:** Attractive UI may bias perceived usability; financial confidence must be earned through truthful data and predictable behavior.

## 4. Universal UX rules to apply beyond Laws of UX

### 4.1 User-centred design

- Start from the user's goal, context, knowledge, emotional state, and device.
- Identify what the user needs to understand before asking them to act.
- Validate assumptions with research, support evidence, analytics, or observed behaviour.
- Do not confuse internal business convenience with user value.

### 4.2 Navigation and information architecture

- Make current location and available next steps clear.
- Use familiar labels; avoid clever names that obscure meaning.
- Keep navigation consistent across screen sizes.
- Avoid dead ends; every empty, error, and completion state should offer a useful next step.
- Preserve context when opening side panels, modals, or detail views.

### 4.3 Frictionless workflows

- Remove steps that do not increase safety, accuracy, comprehension, or user control.
- Preserve confirmation where the action is consequential or ambiguous.
- Use progressive disclosure for advanced settings, not for essential consequences.
- Prefer sensible defaults only when the default is safe, explainable, and reversible.
- Keep forms focused; ask only for information needed at that moment.

### 4.4 Consistency

- Reuse the same label for the same concept across UI and AI.
- Use shared tokens and components for repeated patterns.
- Keep control behaviour predictable across web and mobile, while respecting platform conventions.
- Consistency means semantic and behavioural coherence, not copying every layout literally.

### 4.5 Feedback and states

Every meaningful interaction should have appropriate feedback:
- Hover/focus/pressed/selected states.
- Loading, progress, and delayed response states.
- Success and failure states.
- Empty, first-use, and partial-data states.
- Validation and recovery states.
- Disabled states with an explanation when useful.
- Destructive confirmation and completion states.

Do not add feedback animation without a reason. Do not let a control appear clickable if it has no working behaviour.

### 4.6 Accessibility

- Keyboard navigation and visible focus.
- Correct semantic structure, labels, roles, and accessible names.
- Sufficient contrast; never rely on colour alone.
- Scalable text and layouts that survive larger accessibility settings.
- Screen-reader-friendly charts and tables, with text alternatives.
- Touch targets that are practical and sufficiently large.
- Respect reduced-motion preferences.
- Support zoom, text scaling, different input methods, and non-colour status indicators.

### 4.7 Visual craft

- Build hierarchy from typography, contrast, spacing, alignment, grouping, and proportion.
- Use colour with a semantic role, not as decoration.
- Make shadows, borders, blur, and materials clarify layers rather than add noise.
- Choose icons for recognisability and consistency; label ambiguous icons.
- Use whitespace intentionally to separate priorities and reduce density.
- Use tables for comparison and charts only when they improve the user's understanding.
- Avoid generic AI-looking interfaces: repeated cards, gratuitous gradients, random badges, oversized headings, arbitrary icons, decorative charts, and unnecessary glass effects.

---

# PART III — PLATFORM AND DESIGN SYSTEM GUIDANCE

## 5. Apple Human Interface Guidelines (HIG)

### 5.1 Core philosophy

[PLATFORM] Apple's guidance is organised around design principles, foundations, patterns, components, inputs, and technologies. It emphasises platform-appropriate experiences rather than a one-style-fits-all design.

Apple design principles include:
- **Clarity:** make content and controls easy to understand.
- **Deference:** interface elements serve content rather than compete with it.
- **Depth:** layers and motion help explain hierarchy and relationships.
- **Simplicity:** include what is necessary; simplicity is not the same as minimalism.
- **Flexibility:** support different people, contexts, configurations, and input methods.
- **Craft:** polish details, prototype, experiment, and iterate.

### 5.2 HIG foundations to consult for native Apple experiences

- Accessibility
- App icons
- Colour
- Layout
- Materials
- Typography
- Motion

### 5.3 Typography

[PLATFORM]
- Prioritise legibility across distances and conditions.
- Use the platform's recommended default/minimum text sizes as references, not one fixed typography scale for every platform.
- Avoid overly light weights at small sizes.
- Use typography hierarchy to communicate importance.
- Support Dynamic Type and larger accessibility sizes; adapt layouts rather than clipping text.
- Avoid overusing typefaces; keep hierarchy coherent.

Apple's current HIG typography page shows iOS/iPadOS default body size 17 pt and minimum 11 pt, while other platforms have their own values. Do not copy iOS point sizes directly into web CSS or Android dp.

### 5.4 Colour

[PLATFORM]
- Use colour consistently for meaning, identity, status, and feedback.
- Prefer semantic/adaptive system colour roles on Apple platforms.
- Do not assume a published RGB/hex value is a stable system token across appearances or OS versions.
- Never rely solely on colour to communicate status.
- Test contrast and appearance across light/dark, increased contrast, and visual contexts.

### 5.5 Layout

[PLATFORM]
- Place important content where people naturally begin scanning: top and leading side.
- Align related content; use indentation and spacing to express hierarchy.
- Group related elements through whitespace, containers, and separators.
- Adapt to reading direction and platform environment.
- Use safe areas and platform conventions appropriately.

### 5.6 Materials and depth

[PLATFORM]
- Materials create separation between foreground controls and background content.
- Use translucent materials sparingly and only where they clarify functional layering.
- Do not apply a glass material to every card or content surface.
- Protect legibility over complex or bright backgrounds; test dimming/contrast.
- On Apple's current platforms, Liquid Glass is primarily a functional layer for navigation and controls; standard materials serve content-layer grouping.

### 5.7 Motion and gestures

[PLATFORM]
- Motion should communicate change, relationship, hierarchy, or feedback.
- Gestures should be discoverable and consistent with platform conventions.
- Respect Reduce Motion and avoid unnecessary parallax, zoom, spinning, or repetitive movement.
- Maintain user context across transitions.
- Make motion interruptible when users may need to change direction.

### 5.8 Inputs and components

Consult platform guidance for action buttons, keyboards, focus and selection, gestures, pointing devices, and native controls. Do not implement an interaction that looks native but violates platform behaviour without a user-tested reason.

## 6. Google design principles and Material Design

### 6.1 Google conversation principles

[PLATFORM/SOURCE]
1. Keep it short.
2. Give users credit; do not force them into rigid phrases.
3. Optimise for relevance.
4. Use personality without distracting from the task.
5. Serve beginners and experts.
6. Take turns; when asking a question, allow the user to respond.
7. Do not read minds; give facts and let users decide.

**Spensa application:** concise answer first, contextual explanation second, optional next step third. Ask one missing question at a time. Do not stack instructions after asking for a decision. Do not claim to know a user's intent or emotional state beyond what is supported.

### 6.2 Material Design principles

[PLATFORM/SOURCE]
- Material metaphor: surfaces, edges, light, and motion communicate relationships and affordances.
- Bold, graphic, intentional: use colour, typography, and imagery purposefully.
- Motion provides meaning: show what changed and where attention should go.
- Adaptive design: layouts, components, and interactions should adapt to device and input context.

Use Material as a design-system reference where relevant to Android/web; do not mix Material conventions and Apple conventions arbitrarily in one native platform experience.

### 6.3 Google AI/PAIR design principles

[RECOMMENDATION BASED ON SOURCE INDEX] When designing AI features, explicitly handle user goals, expectations, mental models, feedback, explainability, control, uncertainty, and safe recovery. Treat the source index's PAIR overview as a starting point and consult the primary Google PAIR materials before detailed implementation decisions.

---

# PART IV — VISUAL SYSTEM, COMPONENTS AND INTERACTION

## 7. Visual design foundations

### 7.1 Visual hierarchy

For every screen define:
- Primary user goal.
- Primary metric or message.
- Primary action.
- Secondary evidence/details.
- Optional/advanced content.

Use one clear focal point at a time. Emphasis should follow decision importance, not marketing priority.

### 7.2 Grid, layout and spacing

- Inspect existing Spencare tokens and layout primitives first.
- Use a consistent spacing scale; do not introduce arbitrary values for one component.
- Keep alignment consistent across related screens.
- Use whitespace to separate groups and establish hierarchy.
- Use density intentionally: financial dashboards may need compact information, but dense content must remain scannable and accessible.
- Adapt layout rather than merely shrinking desktop columns on mobile.

### 7.3 Typography system

- Define roles: display/hero, page title, section heading, body, label, helper, caption, numeric, and data table.
- Use tabular numerals for comparable financial values where it improves scanning.
- Maintain readable line lengths and adequate line height.
- Use weight, size, and colour semantically.
- Avoid ultra-light text, excessive uppercase labels, and too many type families.
- Preserve hierarchy at zoom and larger text sizes.

### 7.4 Colour system

Create semantic tokens rather than only aesthetic palettes:
- Background and surface levels.
- Primary text, secondary text, muted text.
- Border and separator.
- Brand/action accent.
- Success, warning, danger, and informational status.
- Income, expense, transfer, asset, liability, credit, goal, and forecast categories where colour adds a real semantic distinction.

Rules:
- A colour should not mean two different things in the same context.
- Pair status colour with text/icon/shape.
- Test light and dark themes separately.
- Check contrast for text, icons, borders, and focus indicators.
- Do not use saturated colour as a substitute for hierarchy.

### 7.5 Dark mode

- Rebuild the semantic surface hierarchy; do not simply invert every colour.
- Preserve readable contrast and hierarchy.
- Use elevation, border, and surface distinctions intentionally.
- Avoid pure black/white extremes unless required by context.
- Check data visualisation, status colours, overlays, and focus visibility in both themes.

### 7.6 Shadows, borders and elevation

- Use elevation to clarify interactive layers, floating panels, and overlays.
- Use borders for grouping or control boundaries, not decoration.
- Avoid heavy, repeated card shadows and inconsistent corner radii.
- Keep elevation consistent with interaction hierarchy.

### 7.7 Icons, buttons and controls

- Choose a single icon family and consistent stroke/weight.
- Use text labels when icon meaning is ambiguous.
- Buttons must communicate action through specific verbs.
- Distinguish primary, secondary, tertiary, destructive, and quiet/ghost actions.
- Avoid multiple competing primary buttons.
- Maintain consistent sizes, hit areas, focus, disabled, hover, pressed, and loading states.
- Do not make an icon-only action the sole route to a critical feature unless the meaning is well understood and accessible.

### 7.8 Data visualisation

Every chart must answer a clear question.
- Choose chart form according to comparison, composition, distribution, or trend.
- Label units, currency, periods, axes, and legends.
- Make zero, missing, stale, and partial values distinguishable.
- Do not exaggerate scale or use misleading axes.
- Provide a textual summary or table alternative for screen readers and users who cannot interpret the chart.
- Do not use decorative charts with no decision value.

## 8. Interaction design and micro-interactions

### 8.1 Affordance and signifier

- A control should look and behave like its function.
- Interactive elements must have clear hover/focus/pressed states where supported.
- Avoid fake buttons, misleading toggles, or ambiguous icons.
- Make drag, swipe, and advanced gestures discoverable with visible alternatives.

### 8.2 Feedback

- Acknowledge actions promptly.
- For operations that take longer, show a meaningful progress state and prevent accidental duplicate submissions.
- Confirm completion using clear result language.
- Keep error recovery close to the error.

### 8.3 Motion craft

- Animate only when it explains state change, spatial relationship, or feedback.
- Prefer transform/opacity for performant web motion where appropriate.
- Use easing that matches the movement purpose: enter, exit, reposition, or direct manipulation.
- Avoid animating everything on page load.
- Keep motion short and purposeful; verify on actual target devices and low-power conditions.
- Respect reduced-motion preferences.
- Ensure animations can be interrupted where user input may continue.

### 8.4 Overlay and blur

- Overlays must preserve the user's sense of place.
- Keep the content behind a modal secondary but understandable.
- Use dimming/blur only where it helps focus and legibility.
- Ensure foreground text and controls remain readable over images or translucent materials.

### 8.5 Responsive interaction

- Desktop hover interactions need a keyboard and touch equivalent.
- Side panels should become appropriate mobile sheets/pages when necessary.
- Avoid tiny table row actions on touch screens.
- Keep key actions reachable and avoid overlapping sticky controls.
- Do not rely on hover as the only route to transaction details or actions.

---

# PART V — UX WRITING AND CONVERSATIONAL COPY

## 9. UX copy principles

### 9.1 Microcopy rules

[ SOURCE: Anthropic UX Copy skill as surfaced via Collective Brain and UIChemy ]
1. Verb over noun: “Send order” rather than “Order submission”.
2. Specific over generic: “Save as draft” rather than “Save”.
3. Human over robotic: write naturally without sounding like a machine.
4. Error helps; it does not blame the user.
5. Keep language clear, concise, and consistent.
6. Use the same term for the same concept everywhere.
7. Explain what happened, why it happened, and how to recover when appropriate.
8. Adapt copy to the screen, user state, tone, and space constraints.

### 9.2 Spencare voice

[PRODUCT]
- Friendly partner.
- Calm, clear, human, and non-judgmental.
- Helpful without pretending to be a financial adviser.
- Encouraging without manipulative pressure.
- Precise about data, estimates, and uncertainty.

### 9.3 Money-related language rules

- Prefer “You spent ₹X on dining this month” over jargon-heavy category language.
- Explain “safe to spend” rather than assuming the user understands its formula.
- Avoid moralising words such as “bad”, “irresponsible”, or “wasteful”.
- Avoid false certainty: “This looks like a recurring payment” is safer than “This is definitely a subscription” when detection is probabilistic.
- Avoid alarmist phrasing; calibrate urgency to actual risk and evidence.
- Make the next step clear and optional where possible.

### 9.4 Copy output workflow for agents

For a copy request, provide:
- Recommended copy.
- Alternative variants when useful (safe/direct/expressive).
- One-sentence rationale.
- Risk or ambiguity note.
- Localisation/character-limit notes when relevant.

Do not generate multiple variants when the user requests a single final string or when extra choice would slow a simple task.

---

# PART VI — DESIGN AGENT SKILL LIBRARY

## 10. Agent skills and workflows discovered

This section maps the user-provided skill directories and selected public GitHub sources into practical capability areas. Directory entries are discovery sources, not endorsements or security audits. Review skill source code and permissions before installing or executing third-party instructions.

### 10.1 UI Skills (ibelick)

Source: https://www.ui-skills.com/ and https://agenticskills.io/skills/ui-skills

The directory's top-level skill router selects a narrowly scoped skill based on task type, stack, and intent. Discovered skills include:

- `ui-skills-root`: route to the smallest useful UI skill.
- `improve-ui`: read-only audit of a product against its own visual evidence; produce implementation plans, not code changes.
- `frontend-design`: create distinctive, production-grade frontend interfaces.
- `improve-animations`: read-only motion audit and prioritized plans.
- `improve-react`: read-only React audit.
- `improve` / `improve-shadcn`: broader code-quality/implementation improvement plans.
- `better-ui`: design-engineering polish—spacing, typography, borders, shadows, hover states, optical alignment, and micro-interactions.
- `design-lab`: interview, generate design variants, and refine through feedback.
- `ui-ux-pro-max`: searchable design intelligence covering styles, palettes, typography, UX guidelines, charts, and tech-stack-specific guidance.
- `interface-design`: dashboards, admin panels, and SaaS interface craft.
- `impeccable`: production-grade UI quality and anti-generic design guidance.
- `bencium-innovative-ux-designer`: distinctive, exploratory UX/frontend design.
- `gpt-tasteskill`: high-agency visual taste, layout variation, typography, and motion constraints.
- `interaction-design`: micro-interactions, motion, transitions, and feedback.
- `frontend-ui-engineering`: frontend architecture, responsive design, accessibility, and maintainability.
- `extract-taste`: derive palette, fonts, typography scale, visual signature, and key elements from a reference.
- `image-to-code`: translate a design image into implementation.
- `dxe-interrogate-animation`: diagnose animation glitches from recordings.

Practical Spencare use:
- Route audits to read-only skills first; implementation remains governed by the Spencare repository and scope rules.
- Use design-lab/prototype for meaningful alternatives when the task warrants them.
- Use extract-taste for analysing a visual reference, not for copying another product wholesale.
- Use better-ui and frontend-design only after reading existing tokens and component conventions.

### 10.2 Emil Kowalski's design and animation skills

Sources: https://github.com/emilkowalski/skills and https://agenticskills.io/category/design

The repository README lists these skills:

- `emil-design-eng` — broader UI craft and animation advice.
- `animate` — choose purpose, curve, duration, and properties before implementation.
- `animate-expo` — motion for React Native/Expo, including gestures, sheets, haptics, transitions, and JS-thread performance.
- `review-animations` — strict animation review.
- `improve-animations` — read-only codebase motion audit and prioritized plan.
- `find-animation-opportunities` — identify where motion helps and where it should not be added.
- `remove-animations` — remove unnecessary motion.
- `choreograph` — coordinate multi-element sequences.
- `animation-performance` — fix frame drops and expensive rendering.
- `animation-vocabulary` — communicate motion requirements precisely.
- `apple-design` — Apple-inspired interface principles and fluid motion adapted for web.
- `gestures` — drag/swipe/sheet interaction that tracks user input.
- `pick-ui-library` — choose a UI library from trusted options instead of hand-rolling common components.
- `prototype` — build several distinct UI variants with a switcher.
- `mobile-native` — phone-web details such as safe areas, hover/tap feedback, viewport sizing, and keyboard behaviour.
- `break-ui` — test edge-case content such as long strings, large numbers, empty lists, and unusual data.
- `fix-layout-shift` — detect and fix layout shifts across network/device conditions.
- `interrupt-ui` — test whether animations can be interrupted cleanly.
- `learn-taste` — capture design corrections as future design-system rules.
- `ask-emil` — route to an appropriate skill sequence.
- `ask-sonner` — Sonner-specific toast guidance.

Practical Spencare use:
- Animation should be functional, restrained, accessible, interruptible, and performant.
- `break-ui` is especially useful for financial data: long merchant names, unusual currencies, negative/large values, many transactions, empty accounts, missing periods, and high card utilization.
- `learn-taste` suggests a feedback loop: turn repeated design corrections into design tokens or stable documented rules, after review.

### 10.3 Taste Skill by Leonxlnx

Sources: https://github.com/Leonxlnx/taste-skill and https://agenticskills.io/skills/taste-skill

The skill is described as a structured build-and-review kit rather than a static style guide. The discovered page reports version 2.5 (November 2026) and describes:
- Classifying the brief by business/product type.
- Writing copy before choosing the hero, palette, typography, and sections.
- Selecting design direction through its own scripts/libraries.
- Working in a new static page or an existing React/Next/Vue/Svelte/Astro project.
- Checking the build in a real browser at several widths.
- A finish gate to prevent premature completion.

Spencare adaptation:
- Use the discipline of deliberate visual direction, real-browser checks, and completion gates.
- Do not adopt its opinionated visual restrictions as Spencare brand rules without review.
- Its “one section per screen” or other marketing-site assumptions should not be applied to dense financial dashboards or mobile task flows unless they serve the user task.

### 10.4 Cook Skill by Leonxlnx

Source: https://github.com/Leonxlnx/cook

Cook provides a reference-driven iteration loop:
1. Define target, quality bar, constraints, output, and permissions.
2. Inspect every visual reference and create a shot/reference list.
3. Set measurable/qualitative quality criteria.
4. Build a repeatable render/compare harness.
5. Iterate: implement → render → side-by-side compare → critique → log → refine.
6. Obtain user approval before final high-cost render/export.
7. Ship with honest measurement and verification notes.

Spencare adaptation:
- Use for screenshot-driven redesigns, motion studies, prototypes, and visual regression work.
- Do not claim a visual target was met without running the comparison.
- Do not allow long-running autonomous loops to change scope, spend, or publish without authorisation.

### 10.5 Collective Brain — Design & UX skill catalogue

Source: https://collectivebrain.de/en/skills/

The directory surfaced 18 Design & UX skills at review time, including:

- Design Critique — structured assessment of usability, hierarchy, consistency, and accessibility.
- Accessibility Review — WCAG 2.1 AA-oriented review of contrast, keyboard navigation, touch targets, and screen-reader concerns.
- UX Copy — microcopy, errors, empty states, CTAs.
- User Research Synthesis — convert interview data into themes, hypotheses, and backlog inputs.
- Design Handoff Spec — tokens, component props, interaction states, and edge cases.
- Design System Audit & Extend — find hardcoded values, inconsistent naming, and design-system drift.
- User Research Planning — create non-leading interview plans.
- Anthropic Frontend Design — distinctive production-ready UI.
- Vercel Web Design Guidelines — web UI heuristics, layout, and accessibility review.
- Figma to Code — translate design frames into implementation.
- Theme Factory — apply or create coherent themes.
- UX Flow & Wireframer — flows and low-fidelity layouts.
- Emil Design Eng — craft and motion.
- Review Animations — motion quality gate.
- Apple Design — gesture-driven web interface and spring-motion guidance.
- Animation Vocabulary — shared terminology for motion discussion.
- Animate — structured animation build workflow.
- Prototype — working UI variants for comparison.

Use these as capability categories. Check each underlying source and latest version before installation or operational use.

### 10.6 UX Copy skill sources

Sources:
- https://collectivebrain.de/en/skills/design-ux-copy/
- https://uichemy.com/design-skills/ux-copy/
- https://www.getclaudeskills.com/skills/ux-copy-anthropics

Commonly surfaced capability:
- Write/review microcopy, error messages, empty states, CTAs, onboarding text.
- Keep copy clear, concise, consistent, and human.
- Give the recommended wording plus useful alternatives, rationale, and localization notes.
- Error copy should communicate what happened, why, and what the user can do next.

### 10.7 MuchSkills — UI Designer capability taxonomy

Source: https://www.muchskills.com/roles/skills-for-ui-designer

The surfaced taxonomy includes:
- Core human skills: teamwork/collaboration, problem solving, empathy, active learning/growth mindset, attention to detail, storytelling, communication.
- Specialist skills: UI design, design systems, visual design, typography, colour theory, prototyping, Figma proficiency, accessibility/WCAG.

Spencare application: Treat design quality as both craft and collaboration. Every decision should be explainable to product, engineering, compliance, and support—not merely visually attractive.

### 10.8 Snyk — UI/UX engineering skill overview

Source: https://snyk.io/articles/top-claude-skills-ui-ux-engineers/

The article's surfaced examples cover:
- UI/UX Pro Max for searchable styles, palettes, type pairings, UX rules, charts, and implementation stacks.
- Bencium UX Designer for broad UX fundamentals, visual systems, interaction, accessibility, responsive design, and motion references.
- AccessLint for accessibility analysis and contrast tools.
- Vercel composition and React Native skills for component architecture and mobile performance.
- Security awareness: review third-party skills before running them because skill instructions can contain unsafe commands.

Spencare application: security-review agent skills as code, inspect requested permissions and scripts, pin versions, and do not give a skill access to secrets or production data unless essential and explicitly authorised.

### 10.9 Anthropic UX Copy and design plugin ecosystem

The listed pages identify Anthropic-origin skills for UX copy, critique, accessibility, research, design handoff, and design system tasks. Directory listings may be curated or summarised by third parties. Prefer the primary Anthropic repository for source content and licensing.

---

# PART VII — SPENCARE AGENT OPERATING SKILLS

## 11. Required design-agent workflow for every UI-affecting task

This workflow extends the existing `spencare-product-design` skill already present in the Spencare GitHub repository. It should be used whenever an agent creates, edits, redesigns, reviews, or fixes a user-facing interface.

### Step 1 — Inspect before changing

- Read the request and preserve its scope.
- Identify the target route/screen/component and platform.
- Inspect neighbouring screens and current navigation.
- Read the relevant product spec, financial rules, API contracts, design tokens, and components.
- Inspect existing implementation and data flow.
- Identify concurrent changes and areas that must not be disturbed.
- Inspect user-supplied references and platform standards where relevant.

### Step 2 — Frame the user problem

Write down briefly:
- User and context.
- Primary goal/task.
- Critical information.
- Main decision/action.
- Current friction or risk.
- Success criteria observable in the product.

Keep this lightweight for small bug fixes.

### Step 3 — Explore design options when warranted

- For a major screen or ambiguous redesign, compare at least two plausible directions.
- Evaluate each against comprehension, task success, financial truth, accessibility, responsive use, implementation cost, and consistency.
- Do not create unnecessary variants for a small, well-specified fix.
- Choose a direction and preserve rejected alternatives when they explain an important trade-off.

### Step 4 — Apply the design system

- Read current tokens, typography, colour roles, components, and patterns.
- Reuse before inventing.
- If the system is missing a pattern, propose a reusable token/component rather than a one-off solution.
- Avoid design drift and duplicated components.

### Step 5 — Design states, not just the happy path

Consider where relevant:
- Loading and delayed response.
- First-use and empty.
- Populated and high-volume.
- Partial or missing data.
- Stale/outdated data.
- Error and retry/recovery.
- Validation and ambiguous input.
- Success and confirmation.
- Disabled/permission-restricted.
- Offline/degraded network.
- Demo vs real account.
- Destructive/undo/reversal.
- Large numbers, long labels, currency/localisation, date and timezone boundaries.

### Step 6 — Implement within scope

- Follow existing architecture and component conventions.
- Keep business logic outside presentation components where the architecture expects it.
- Preserve API contracts, permissions, validation, data integrity, analytics, and existing user behaviour.
- Every visible control must work or be explicitly disabled with explanation.
- Do not replace real data with mock data outside a clearly sandboxed demo.
- Do not add dependencies without a clear need.
- Do not perform unrelated refactors or redesign adjacent screens without authorisation.

### Step 7 — Verify on actual target conditions

- Run relevant lint, typecheck, tests, and build.
- Use browser/device preview when available.
- Check target widths: narrow mobile (~320–375 CSS px), common mobile (~390–430 px), tablet/compact laptop, desktop/wide desktop—while respecting project breakpoints.
- Check keyboard, touch, focus, zoom, larger text, reduced motion, and screen-reader semantics where practical.
- Check financial edge data, not just ideal mock data.
- Compare against supplied reference if the task is reference-driven.
- Do not claim checks that were not run.

### Step 8 — Critique and refine

Ask:
- Can a first-time user understand the purpose?
- Is the primary action obvious?
- Are financial concepts and periods clear?
- Is any information misleading, missing, overemphasised, or falsely reassuring?
- Are all states covered?
- Does the design respect existing patterns and tokens?
- Is it accessible and responsive?
- Does each decorative detail earn its place?
- Could a user safely recover from a mistake?

Fix meaningful problems in scope.

### Step 9 — Report completion honestly

Report:
1. What changed and what user problem it addresses.
2. Important interaction, responsive, accessibility, or financial clarity choices.
3. Checks actually run and their results.
4. Known limitations or follow-up decisions.
5. Scope boundaries and anything deliberately left untouched.

## 12. Feature and redesign decision checklist

Use this on every Spencare feature build, redesign, or meaningful UX change.

### Product and user
- [ ] User goal is explicit.
- [ ] Product requirement and current financial logic are understood.
- [ ] The design solves a real problem rather than adding novelty.
- [ ] The main success measure is defined.

### Information and interaction
- [ ] Information hierarchy is clear.
- [ ] Terminology is plain and consistent.
- [ ] Primary action is obvious and specific.
- [ ] Affordances/signifiers are clear.
- [ ] Feedback exists for important actions.
- [ ] Error and recovery paths are designed.
- [ ] No dead ends.

### Financial trust
- [ ] Metric definitions, period, currency, scope, and source are accurate.
- [ ] Cash, credit, investments, goals, budget, and upcoming bills remain distinct.
- [ ] Missing data is not presented as zero.
- [ ] Estimates and AI suggestions are labelled appropriately.
- [ ] User control and confirmation are preserved.
- [ ] Demo data cannot be confused with live financial data.

### Visual system
- [ ] Existing design tokens and components are reused.
- [ ] Typography, spacing, colour, and iconography are consistent.
- [ ] Visual emphasis reflects importance.
- [ ] Charts and decorative elements have a clear purpose.
- [ ] Light and dark modes are checked where supported.

### Accessibility and responsive behaviour
- [ ] Keyboard and visible focus are supported.
- [ ] Colour is not the only status cue.
- [ ] Contrast and text scaling are checked.
- [ ] Touch targets and reachability are practical.
- [ ] Reduced motion is respected.
- [ ] Desktop hover has touch/keyboard alternatives.
- [ ] Layout adapts rather than merely shrinking.

### Engineering and quality
- [ ] Scope is limited to the requested task.
- [ ] Existing behaviour and API/data contracts are preserved.
- [ ] Edge cases and large/long data are tested.
- [ ] No fake controls or dead interactions.
- [ ] Tests/build/browser checks are recorded honestly.
- [ ] No unrelated worktree, branch, or active agent work is disturbed.

## 13. Design critique rubric

Score each dimension from 1–5. A high average does not override a critical failure in financial correctness, accessibility, or scope.

| Dimension | 1 — Weak | 3 — Solid | 5 — Excellent |
|---|---|---|---|
| User comprehension | User has to guess | Main purpose and terms are mostly clear | Purpose, meaning, and next step are immediately clear |
| Financial truth | Misleading or unsupported | Mostly accurate with some missing context | Exact source, period, currency, confidence, and distinctions are clear |
| Information hierarchy | Competing priorities | Primary information identifiable | Attention is guided by task importance with no noise |
| Workflow friction | Unnecessary steps or dead ends | Usable path with some friction | Efficient while preserving safety and control |
| Consistency | Conflicting patterns | Mostly aligned with system | Reusable, coherent, predictable across flows |
| Visual craft | Generic or inconsistent | Polished and readable | Deliberate, distinctive, refined, and functional |
| Accessibility | Key barriers remain | Main accessibility needs addressed | Inclusive by default and verified across relevant conditions |
| Responsive quality | Broken or squeezed | Adapts at common sizes | Each form factor feels intentional and task-appropriate |
| Feedback and states | Missing states | Main states covered | Complete, clear, recoverable state model |
| Implementation quality | Fragile or out of scope | Maintains conventions | Maintainable, verified, minimal-risk implementation |

**Release gate:** Any score of 1 in financial truth, accessibility, or destructive-action safety is a blocker. Other low scores require explicit acceptance or refinement.

---

# PART VIII — SPENCARE MODULE APPLICATION MAP

## 14. How the design principles apply to core Spencare modules

### 14.1 Authentication and security

- Make login methods and recovery routes easy to recognise.
- Explain verification and security steps without exposing account existence or sensitive information.
- Preserve server-side validation, rate limits, secure sessions, CSRF protections, and other existing security requirements.
- Treat MFA setup and destructive confirmation as security flows, not decorative screens.
- Keep error language safe and non-enumerating where required.

### 14.2 Onboarding and personalisation

- Ask only high-value, low-sensitivity questions first.
- Explain why an answer improves the experience.
- Offer clear progress and a respectful path through the required onboarding steps.
- Personalise content without implying the system knows private financial facts it has not received.
- Never present mock persona transactions as actual user behaviour.

### 14.3 Demo experience

- Mark all demo data persistently.
- Allow exploration without real financial side effects.
- Make simulated state changes visible.
- Provide a clear exit and transition.
- Reset sandbox state before entering the real workspace.

### 14.4 Ask Spence / Spensa AI

- Answer first; explain briefly; offer relevant next action.
- Ask only for missing information needed to complete a task.
- Distinguish decision buttons from contextual quick replies.
- Limit contextual quick replies according to product spec.
- Use current state flags and structured context; never show a next action that is impossible in the current state.
- Route structural changes to the appropriate guided sidekick.
- Maintain a calm tone for emotional or stressful money conversations.

### 14.5 Cash Flow and transactions

- Group transactions in a way that supports scanning.
- Show amount, date, merchant, category, and account clearly.
- One-line AI insights must be contextual and truthful; provide a neutral fallback when evidence is weak.
- Keep row actions available to keyboard, mouse, and touch—not hover-only.
- On edit/delete, explain consequences and refresh all derived metrics as required by authoritative logic.
- Preserve context when transaction detail opens in a side panel or mobile alternative.

### 14.6 Budgets

- Distinguish planned limit, spent, remaining, and projection.
- Show the time period and category scope.
- Calibrate warnings to actual thresholds and avoid shame.
- Make AI-generated budgets reviewable and editable before activation.
- Explain how changes affect safe-to-spend and other modules.

### 14.7 Upcoming bills and recurring detection

- Label predictions as expected/likely, not guaranteed.
- Explain why the system believes a payment recurs (merchant, amount range, date pattern, repetitions) where useful.
- Make confirm, ignore, modify, and disable actions clear.
- Distinguish predicted entries from real transactions.
- Do not imply Spencare pays bills if it only forecasts them.

### 14.8 Goals

- Explain that goals reserve money logically unless a real transfer action is confirmed.
- Show target, saved, remaining, time, and contribution plan with clear units.
- Explain the impact on safe-to-spend.
- Preserve user ability to edit, withdraw, pause, or delete as specified.
- Avoid guilt-inducing progress language.

### 14.9 Accounts and credit cards

- Make account type and currency explicit.
- Keep cash/bank balances separate from credit limits and used credit.
- Show over-limit or high-utilisation states accurately and neutrally.
- Surface goal dependencies before account deletion.
- Make investment account values distinct from daily-spendable cash.

### 14.10 Settings and privacy

- Organise settings by user mental model (account, security, privacy, notifications, preferences, data/export).- Explain the impact of settings changes.
- Avoid exposing advanced configuration too early.
- Keep data access, deletion, export, and security controls discoverable.

---

# PART IX — DESIGN DECISION STORIES AND LEARNING LOOP

## 15. Decision stories for product quality

Use the uploaded UX portfolio material's decision-story approach internally for meaningful product decisions, not just for portfolio writing.

### 15.1 Six-part decision story

1. **Decision title** — clear statement of the choice.
2. **Hook** — user friction, evidence, support issue, or constraint that made the decision necessary.
3. **Before** — the existing or flawed state.
4. **Turning point** — options, trade-offs, constraints, and why one direction won.
5. **Actions** — concrete UI, interaction, or system changes.
6. **Result** — measured or qualitative impact; distinguish observed results from expectations.

### 15.2 Decision levels

- Strategic: changes direction of the product or flow.
- Tactical: shapes how a module or feature works.
- Micro: small but meaningful details in wording, hierarchy, labels, or feedback.

### 15.3 Required evidence discipline

- Do not invent research findings or user quotes.
- Do not describe an expected outcome as measured impact.
- Preserve rejected alternatives when they explain meaningful trade-offs.
- Show iterations and mistakes honestly.
- Connect research to the decision it informed.

### 15.4 Continuous design-system learning

When the same correction appears repeatedly:
1. Record the original issue and context.
2. Identify the underlying design rule.
3. Check whether it conflicts with product/platform requirements.
4. Propose a reusable token, component, copy rule, or agent instruction.
5. Validate with at least one additional flow.
6. Add it to the canonical design system only after review.

---

# PART X — SOURCE REGISTER AND RESEARCH COVERAGE

## 16. Sources reviewed

### User-specified sources

1. Laws of UX — https://lawsofux.com/
2. UXPeak — https://www.uxpeak.com/
3. AgenticSkills Design category — https://agenticskills.io/category/design
4. Apple Human Interface Guidelines — https://developer.apple.com/design/human-interface-guidelines
5. Superdesign Apple Design System breakdown — https://superdesign.dev/blog/apple-design-system
6. Google design principles index — https://principles.design/authors/google/
7. Collective Brain UX Copy skill — https://collectivebrain.de/en/skills/design-ux-copy/
8. Collective Brain skills catalogue — https://collectivebrain.de/en/skills/
9. UiChemy UX Copy — https://uichemy.com/design-skills/ux-copy/
10. Get Claude Skills UX Copy — https://www.getclaudeskills.com/skills/ux-copy-anthropics
11. UI Skills — https://www.ui-skills.com/
12. Get Claude Skills UI Design Skill — https://www.getclaudeskills.com/skills/ui-design-skill-tw93
13. AgenticSkills UI Skills — https://agenticskills.io/skills/ui-skills
14. MuchSkills UI Designer skills — https://www.muchskills.com/roles/skills-for-ui-designer
15. Snyk Top Claude Skills for UI/UX Engineers — https://snyk.io/articles/top-claude-skills-ui-ux-engineers/
16. AgenticSkills Emil Kowalski skills — https://agenticskills.io/skills/emilkowalski-skills
17. Emil Kowalski skills repository — https://github.com/emilkowalski/skills
18. Leonxlnx Cook repository — https://github.com/Leonxlnx/cook
19. Leonxlnx Taste Skill repository — https://github.com/Leonxlnx/taste-skill

### Additional primary/related pages opened during research

- Apple HIG design principles — https://developer.apple.com/design/human-interface-guidelines/design-principles
- Apple HIG typography — https://developer.apple.com/design/human-interface-guidelines/typography
- Apple HIG colour — https://developer.apple.com/design/human-interface-guidelines/color
- Apple HIG layout — https://developer.apple.com/design/human-interface-guidelines/layout
- Apple HIG materials — https://developer.apple.com/design/human-interface-guidelines/materials
- Apple HIG inputs — https://developer.apple.com/design/human-interface-guidelines/inputs/
- Apple HIG accessibility — https://developer.apple.com/design/human-interface-guidelines/accessibility
- Google conversation principles — https://principles.design/examples/google-conversation-principles
- Material Design principles — https://principles.design/examples/material-design
- AgenticSkills Taste Skill entry — https://agenticskills.io/skills/taste-skill
- AgenticSkills UI Skills entry — https://agenticskills.io/skills/ui-skills
- AgenticSkills Design category — https://agenticskills.io/category/design
- Collective Brain Design Critique — https://collectivebrain.de/en/skills/design-design-critique/
- Collective Brain Design Handoff — https://collectivebrain.de/en/skills/design-design-handoff/

### Existing Spencare sources inspected

- Existing repository skill: https://github.com/santhoshshanmugavel/spencare/blob/main/spencare-product-design-skill.md
- Existing Notion master product plan and current working specs were inspected for context.
- Uploaded `Spencare MVP 1.docx` and `Spensa AI Spec.docx` were used for product-specific requirements.
- Uploaded `Mastering Decision Stories for UX Portfolios` and `UX Portfolio Master Playbook` were used for decision-story and learning-loop principles.
- Existing Notion page “Laws of UX — Complete Website Research | Chat Session Capture” was found and treated as the baseline Laws of UX capture; this document supplements and operationalises it rather than duplicating the full research verbatim.

## 17. Coverage and limitations

- Laws of UX: existing Notion research contains the 30-law catalogue plus site structure, articles, book/cards, translations and other site pages. This document summarises application rules; it does not replace the detailed Laws of UX page.
- UXPeak: reviewed surfaced homepage content and learning focus (visual craft, UX, retention, conversion, AI prompting/design taste, teardowns, before/after, topic-specific deep-dives). The paid course library is dynamic; this document does not claim to contain every paid course lesson.
- AgenticSkills: reviewed category and selected skill pages; individual linked skill folders are not all fully reproduced.
- Apple HIG: reviewed main HIG and primary pages on design principles, typography, colour, layout, materials, inputs, and accessibility. The HIG is extensive and changes over time; use the linked official pages at implementation time.
- Google principles: reviewed author index, conversation principles, and Material Design principles. PAIR is identified as a further primary-source workstream, not exhaustively reproduced here.
- Collective Brain: reviewed the catalogue listing and detailed UX Copy, Design Critique, and Design Handoff pages; 18 design/UX items were visible on the catalogue at research time.
- UiChemy and Get Claude Skills: reviewed UX Copy skill descriptions and workflow summaries.
- UI Skills: reviewed current catalogue/skill overview, including the 14-skill bundle description.
- MuchSkills: reviewed UI Designer role taxonomy.
- Snyk: reviewed the current article and its surfaced skill descriptions and security warning.
- Emil Kowalski: fetched the repository README and enumerated the skill folder names; not every SKILL.md and reference file was reproduced in this document.
- Cook: reviewed the complete root SKILL.md through GitHub and the directory listing; supporting references/templates were not all reproduced.
- Taste Skill: reviewed the AgenticSkills listing and repository file tree; the complete 30 KB skill source and all supporting library/reference files were not reproduced. Treat this as a discovered workflow, not a complete transcription.

## 18. Maintenance protocol

Review this knowledge base when:
- A new feature or major redesign changes the experience model.
- The design system or token architecture changes.
- Financial logic, safe-to-spend, credit, goal, recurring, or onboarding rules change.
- Apple HIG, Material Design, WCAG, or agent skill sources materially change.
- Repeated design feedback reveals a stable new rule.

For each update:
1. Add the review date and changed source/version.
2. Mark each new rule as PRODUCT, PLATFORM, SOURCE, RECOMMENDATION, or OPEN.
3. Do not delete historical reasoning that still explains a product decision.
4. Resolve contradictions with the authority order in Section 0.
5. Keep a concise changelog.

## 19. Open decisions requiring product/engineering confirmation

1. Final authoritative safe-to-spend formula and precedence across budget, goal reserve, upcoming bills, account filters, credit cards, and investments.
2. Whether onboarding can ever be skipped or deferred; MVP notes indicate skip is not intended but explicitly note this is open for discussion.
3. Chosen Google/email account linking behaviour when email already exists.
4. Exact accessibility target and conformance scope for web/PWA/mobile (recommendation: WCAG 2.2 AA for web surfaces, with native platform accessibility checks).
5. Canonical semantic colour/token mapping for financial states and cross-platform themes.
6. Which third-party agent skills are approved for use, version-pinning policy, and security review requirements.
7. Approved motion durations/easing conventions in Spencare's design system; do not import arbitrary timing values from external skills.

## 20. Required agent invocation rule

For every new feature, redesign, screen, flow, component, prototype, or UI-affecting engineering task:

1. Read this knowledge base before proposing or implementing the UI.
2. Read the current authoritative product specification, existing route/components, design tokens, and relevant tests.
3. Apply the workflow and review checklist in Parts VII–VIII.
4. Treat PRODUCT, PLATFORM, SOURCE, RECOMMENDATION, and OPEN labels as binding evidence distinctions.
5. Do not treat this document as authority to change business logic, security, privacy, APIs, or product scope.
6. If the knowledge base is not available in the working context, locate it using the repository path in the existing Spencare Product Design Skill; do not proceed as though it was read.

## 21. Changelog

- 2026-12-13 — Initial Spencare Design Intelligence baseline assembled from the user-provided source list, existing Spencare design skill, uploaded product specifications, portfolio decision-story files, current Notion context, and selected public design/agent-skill sources.