# Spencare Agent Registry

This directory is the version-controlled source of truth for the Spencare specialist-agent definitions. It contains portable role instructions, not executable OpenChamber configuration.

## Use
1. Open an agent definition and copy its role prompt into the matching OpenChamber agent.
2. Assign only the listed shared skills that are available in the catalog.
3. Configure tool permissions in OpenChamber using `agents/PERMISSIONS.md`; prompts are not a security boundary.
4. Keep the OpenChamber agent name/slug aligned with the registry.
5. Change definitions through pull requests and update `registry.json` when adding, renaming, or retiring agents.

## Model selection
Do not pin a model or variant in the agent registry, agent frontmatter, or generated
OpenCode/OpenChamber agents. Subagents without a model inherit the parent session's
selected model; primary agents use the session's selected model. Agent sync tools must
preserve this behavior and reject model pins in their checks.

Run `node agents/check-model-policy.mjs` to check the versioned registry and agent
definitions. This does not check local OpenChamber settings or provider availability.
Existing sessions retain their selected model, and provider usage limits still apply.

## Files
- `registry.json`: machine-readable list of agent identities, roles, and skill assignments.
- `<slug>/AGENT.md`: canonical system instructions for each specialist.
- `PERMISSIONS.md`: least-privilege permission guidance.
- `COLLABORATION.md`: handoffs, approvals, and quality gates.
- `workflows/`: shared delivery playbooks.

## Shared skill IDs
Only these five skills currently exist in `skills/`: `spencare-product-context`, `spencare-architecture`, `spencare-financial-integrity`, `spencare-spensa-ai`, and `spencare-product-design`. Agent assignments use these real IDs; do not assume other proposed skills exist.

## Important
The registry does not automatically create or synchronize OpenChamber agents. Import/copy each definition using the supported OpenChamber workflow and configure tool access there. Do not treat instructions in an agent prompt as enforcement of permissions.
