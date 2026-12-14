# Spencare Agent Registry

This directory is the version-controlled source of truth for the responsibilities, operating rules, and collaboration contracts of the Spencare specialist agents.

## Agent profiles

- [Spencare Engineering Lead](./spencare-lead/AGENT.md) — `spencare-lead`
- [Principal Product Manager](./spencare-product-manager/AGENT.md) — `spencare-product-manager`
- [Principal Product Designer](./spencare-product-designer/AGENT.md) — `spencare-product-designer`
- [Frontend Architect](./spencare-frontend-architect/AGENT.md) — `spencare-frontend-architect`
- [Backend Engineer](./spencare-backend-engineer/AGENT.md) — `spencare-backend-engineer`
- [Database & Security Engineer](./spencare-database-security/AGENT.md) — `spencare-database-security`
- [QA & Test Automation Engineer](./spencare-qa-engineer/AGENT.md) — `spencare-qa-engineer`
- [Independent Code Reviewer](./spencare-code-reviewer/AGENT.md) — `spencare-code-reviewer`
- [AI Systems Engineer](./spencare-ai-systems-engineer/AGENT.md) — `spencare-ai-systems-engineer`
- [DevOps Engineer](./spencare-devops-engineer/AGENT.md) — `spencare-devops-engineer`
- [Principal UX Writer & Content Designer](./spencare-ux-writer/AGENT.md) — `spencare-ux-writer`
- [Principal Visual QA Engineer](./spencare-visual-qa/AGENT.md) — `spencare-visual-qa`
- [Principal Software Architect](./spencare-software-architect/AGENT.md) — `spencare-software-architect`
- [Product Analytics Engineer](./spencare-product-analytics/AGENT.md) — `spencare-product-analytics`
- [Application Security Engineer](./spencare-application-security/AGENT.md) — `spencare-application-security`
- [Performance Engineer](./spencare-performance-engineer/AGENT.md) — `spencare-performance-engineer`
- [Technical Documentation Engineer](./spencare-technical-documentation/AGENT.md) — `spencare-technical-documentation`
- [Product Operations & Delivery Manager](./spencare-product-operations/AGENT.md) — `spencare-product-operations`
- [Principal UX Researcher](./spencare-ux-researcher/AGENT.md) — `spencare-ux-researcher`
- [Principal Design Systems Architect](./spencare-design-systems-architect/AGENT.md) — `spencare-design-systems-architect`
- [Senior Interaction & Motion Designer](./spencare-interaction-motion-designer/AGENT.md) — `spencare-interaction-motion-designer`
- [Accessibility Specialist](./spencare-accessibility-specialist/AGENT.md) — `spencare-accessibility-specialist`
- [Design Engineer](./spencare-design-engineer/AGENT.md) — `spencare-design-engineer`
- [Service Designer & Experience Strategist](./spencare-service-designer/AGENT.md) — `spencare-service-designer`
- [MCP & AI Platform Engineer](./spencare-mcp-ai-platform-engineer/AGENT.md) — `spencare-mcp-ai-platform-engineer`

## How to use

- Treat each `AGENT.md` as a portable role definition and source for configuring an agent in OpenChamber or another compatible agent runner.
- These files do **not** automatically create, import, or synchronize agents in OpenChamber. Use the platform's supported import/configuration mechanism and verify each agent after setup.
- Keep platform-specific metadata (model, color, mode, tool allowlist, MCP server names) in the platform configuration, not in role instructions unless it is portable and verified.
- Assign only the skills listed in each profile that exist under `skills/`. Do not assign a skill that has not been added and scanned.
- Agents should receive least-privilege tools. Read-only research/review roles should not receive write or production tools by default.
- Make changes through pull requests. Update the profile and this index together when adding, renaming, or retiring an agent.

## Shared operating contract

1. Read `AGENTS.md` and relevant skills before acting.
2. Inspect current code and tests; repository documentation is guidance, not proof that an implementation still exists.
3. Keep the task within the user's requested scope. Current agent implementation scope is the web application and responsive web experience unless the user explicitly expands it.
4. Never invent product behavior, data, test results, or tool capabilities.
5. Do not expose secrets, real customer financial data, or unrestricted credentials.
6. Do not change production, deploy, alter production data, or perform destructive operations without explicit authorization.
7. Report files changed, checks actually run, unresolved risks, and follow-up actions.
8. Escalate conflicting requirements, financial invariant changes, security concerns, and ambiguous authorization instead of guessing.
