# Agent Collaboration & Quality Gates

> **PAUSED — NOT CANCELLED:** the platform-default AI (OpenCode). Do not work on it unless the owner says to resume. BYOK is unaffected. See [docs/default-ai-paused.md](../docs/default-ai-paused.md).

## Default delivery sequence
1. Product Manager frames the problem, scope, non-goals, and acceptance criteria.
2. Product Designer / Researcher / Service Designer clarify user journey and evidence when relevant.
3. Engineering Lead assigns implementation owner and bounded supporting specialists.
4. Architect reviews boundaries and data flow for cross-package or high-risk work.
5. Implementer works on a feature branch and adds tests.
6. QA validates acceptance criteria and regression paths.
7. Security, accessibility, visual QA, performance, or data specialists review when risk warrants.
8. Independent Code Reviewer reviews the complete diff.
9. Lead summarizes evidence, risks, and PR readiness.
10. Human approves merge and production release.

## Design-critique routing

- Every agent loads `spenmate-design-critique` when its task includes reviewing or materially changing a user-facing design or journey; do not load it for unrelated backend-only work.
- Use `spenmate-design-critic` for an independent, read-only review when a major journey, consequential financial action, accessibility risk, trust issue, or cross-platform experience needs a separate critique.
- The critique informs the responsible designer and lead; it does not replace user research, accessibility testing, financial-integrity review, product approval, or QA.

## Required handoff format
- Task and acceptance criteria
- Findings and verified source paths
- Decisions made and rationale
- Files changed
- Checks run and exact outcomes
- Risks, unknowns, and blocked items
- Next owner and requested action

## Escalation
- Financial calculation or transaction semantics → Financial Integrity skill + Backend/Data specialist.
- Auth, RLS, secrets, OAuth, or data exposure → Database & Security + Application Security.
- Spensa tools, prompts, provider adapters → AI Systems + MCP Platform.
- Sera tokens/components or responsive interaction → Design Systems + Product Designer + Design Engineer.
- Conflicting requirements or unresolved product trade-offs → Product Manager, then human decision if consequential.

## Approval gates
Agents may prepare branches and pull requests when authorized. Only a human may authorize merging, production deployment, destructive production operations, or secret/permission changes. Never interpret a green test suite as deployment approval.
