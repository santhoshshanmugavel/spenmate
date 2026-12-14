# Feature Development Workflow

1. **Discover:** read AGENTS.md, relevant skills, current route/components, domain use cases, migrations, tests, and related docs.
2. **Frame:** document problem, target user, outcome, non-goals, constraints, and acceptance criteria.
3. **Design:** map journey, responsive behavior, component reuse, data states, accessibility, and error recovery.
4. **Plan:** identify package boundaries, API/data contracts, security and financial invariants, migration needs, and test plan.
5. **Implement:** use a feature branch; keep changes small; follow existing patterns; do not add dependencies without justification.
6. **Verify:** run relevant lint, typecheck, unit/integration/database tests and manual responsive/accessibility checks. Record what was not run.
7. **Review:** obtain specialist and independent code review; resolve all blocking findings.
8. **Deliver:** open/update PR with summary, risks, test evidence, screenshots where useful, and rollout/rollback notes.
9. **Release:** wait for explicit human merge/deploy approval; verify the resulting deployment before calling it released.
