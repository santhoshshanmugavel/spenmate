# Agent Permission Model

Prompts describe responsibilities; OpenChamber tool permissions and GitHub protections enforce access. Apply least privilege in the UI.

| Role group | Recommended access | Keep restricted |
|---|---|---|
| Lead / Product / Operations | Read repository, issues, PRs; create branches and PRs | Merge, deploy, secrets, production data |
| Design / UX / Writing / Research | Read code/docs/design references; propose docs and UI changes | Production data, secrets, deploy |
| Frontend / Backend / Data / MCP / AI | Scoped source read/write on feature branches; tests; PR creation | Production secrets/data, direct main writes, merge, deploy |
| Database & Security | Read schema/migrations; propose migration and policy changes | Production SQL execution, secret access |
| QA / Visual QA / Accessibility / Performance | Read code, run tests/audits, report findings; PR only when assigned | Production mutation, deploy |
| Code Reviewer | Read-only repository and PR access; submit review findings | Editing reviewed branch, merging |
| Design Critic | Read-only local product/design inspection and personal Figma references | Shell, file edits, Figma authoring, GitHub/Notion access, production data/secrets |
| DevOps | Read CI/deployment configuration; propose workflow changes | Production deploy, env var/secret mutation without approval |

## Non-negotiable controls
- No agent receives service-role keys, provider API keys, OAuth tokens, or raw production customer data.
- No agent writes directly to `main`; use a feature branch and pull request.
- Require human approval for merge, production deployment, destructive migrations, permission changes, and secret rotation.
- Production database access is not a default development tool.
- Keep MCP tool access scoped to the task. Do not connect every MCP server to every agent.
- Recheck OpenChamber's actual permission controls; a system prompt is not a security boundary.
- Personal Figma access is tiered by role and granted per tool, never by wildcard. Author (read plus canvas and Code Connect writes): Product Designer, Design Systems Architect, Interaction/Motion Designer, Service Designer, Design Engineer. Read-only: Lead, Product Manager, Frontend Architect, UX Writer, UX Researcher, Visual QA, Accessibility Specialist, Design Critic. All other roles have none. `figma-cli` can edit Figma from the shell, so it is denied below the author tier. Work MCP stays denied for everyone. See [Figma access and design handoff](FIGMA.md).
- The Design Critic is configured without shell, repository-write, Figma-authoring, GitHub, or Notion access. Its findings are delivered in the session for an authorized owner to act on.
