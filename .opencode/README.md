# Spenmate agent configuration

This directory holds the local OpenChamber/OpenCode configuration for the Spenmate
specialist team. The canonical definitions live in the GitHub repository
`santhoshshanmugavel/spenmate` under `agents/` and `skills/`.

## Layout

| Path | Purpose |
|---|---|
| `agents/` | 26 generated agent files (1 primary Lead + 25 subagents) |
| `sync-agents.mjs` | Regenerates `agents/` from `agents/registry.json` + `agents/<slug>/AGENT.md` |
| `sync-skills.sh` | Installs the six shared skills into `~/.agents/skills/` |
| `backups/` | Previous hand-written agent files, kept for rollback |

## Source of truth

The scripts read from `origin/main` by default, so a dirty or behind checkout does not
change the generated configuration.

```bash
node .opencode/sync-agents.mjs            # regenerate agents
node .opencode/sync-agents.mjs --check    # verify agents + installed skills
.opencode/sync-skills.sh                  # reinstall shared skills
```

`--check` validates registry duplicates, missing agent definitions or skills, YAML
frontmatter, per-agent skill assignments, and permission invariants (default deny,
read-only Design Critic, GitHub merge denied, Vercel only for DevOps, Supabase allow-list,
per-role personal Figma tiers with named tools only and `figma-cli` gated, Figma work account
denied, delegation only for the Lead). A write run backs up every
changed file under `backups/pre-sync-<timestamp>/` before overwriting it.

Generated agents have no model pin. Subagents inherit the parent session's selected
model, and existing sessions retain their own selection. The check rejects pinned
models; provider availability and usage limits still apply.

Use `SPENMATE_AGENT_REF=<ref>` for the agent sync and `SPENMATE_SKILL_REF=<ref>` for
the skill sync. Set `SPENMATE_AGENT_SOURCE=local` to use the working tree for either.

## Shared skills

The six skills from `skills/` are installed in `~/.agents/skills/`:

- `spenmate-product-context`
- `spenmate-architecture`
- `spenmate-financial-integrity`
- `spenmate-spensa-ai`
- `spenmate-product-design`
- `spenmate-design-critique`

OpenChamber already has a GitHub-backed skill catalog for
`santhoshshanmugavel/spenmate` / `skills`. The catalog handles discovery; the installed
copies above are what agents actually load.

## Permission model

Every agent starts from a default deny and receives only what its role needs.

| Capability | Who has it |
|---|---|
| Shell | Implementation, QA, DevOps, security, performance, data, MCP, design engineering, Lead |
| File writes | Lead, implementers, QA, product/design/UX/doc roles |
| Subagent delegation | Lead only |
| Private secret requests | Lead, DevOps, Database & Security, Application Security, AI Systems, MCP Platform |
| Supabase MCP | Database & Security + Data (reads allowed, mutations ask); Backend + App Security (everything asks) |
| Vercel MCP | DevOps only (production actions ask, deletes denied) |
| Figma (personal), author | Product Designer, Design Systems Architect, Interaction/Motion Designer, Service Designer, Design Engineer: read tools plus canvas and Code Connect write tools, only when explicitly requested. `figma-cli` allowed. |
| Figma (personal), read-only | Lead, Product Manager, Frontend Architect, UX Writer, UX Researcher, Visual QA, Accessibility Specialist, Design Critic: read and extract tools only. `figma-cli` denied. |
| Figma (personal), none | All other roles. Every `figma-personal_*` tool and `figma-cli` is denied. |

Figma tiers live in `AGENT_POLICY` (`figma: 'author' | 'read'`, omitted for none) in
`sync-agents.mjs`. Tools are granted by name from `FIGMA_READ_TOOLS` and
`FIGMA_AUTHOR_TOOLS`; there is no `figma-personal_*` allow, so account-level tools (Weave,
custom skills, generative plugins, shaders, library-guideline updates, comment resolution,
branch creation, AI image generation) stay denied for every agent. `figma-cli` edits Figma
live from the shell and bypasses MCP permissions, so shell-capable roles below the author
tier have it denied by shell rule. Work account and Google Drive are denied for everyone.

GitHub is available to agents for inspection and PR work, except the read-only Design
Critic, which has no GitHub MCP access. Merging a pull request, deleting a repository,
creating/forking repositories, and deleting files through GitHub are denied for every
agent; those stay human-only.

## Important limitations

- A sync overwrites the generated agent files. Rules added to them by hand (for example a
  `docker_*` allow appended to each agent) are lost on the next write run, and the backup is
  the only record. Put lasting policy in `rulesFor` / `AGENT_POLICY` instead.
- Agent definitions are loaded when a session starts. Reload OpenChamber (or start a new
  session) after changing `agents/`.
- The global permission mode is currently `auto`. OpenChamber's runtime upgrades any
  `ask` rule to `allow` in that mode. Set the permission mode to `ask` or `safety` for the
  approval gates above to actually prompt.
- The duplicate `product-context-copy` skill was archived on 2026-12-19; the six
  `spenmate-*` skills above are the installed project skills.
