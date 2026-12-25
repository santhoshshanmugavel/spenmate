# Spenmate Agent Registry

This directory is the version-controlled source of truth for the Spenmate specialist-agent definitions. The OpenChamber skill catalog uses `santhoshshanmugavel/spenmate` with `skills` as its subpath.

## Use
1. Open an agent definition and copy its role prompt into the matching OpenChamber agent.
2. Assign only the listed shared skills that are available in the catalog.
3. Configure tool permissions in OpenChamber using `agents/PERMISSIONS.md`; prompts are not a security boundary.
4. Keep the OpenChamber agent name/slug aligned with the registry.
5. Change definitions through pull requests and update `registry.json` when adding, renaming, or retiring agents.

## Model selection
Leave model, variant, and fallback settings out of agent and skill definitions.
Select a compatible chat model in OpenChamber for each session. Primary agents use
that selection, and delegated subagents inherit the parent session's model.
In OpenChamber's session defaults, leave Default model and Fallback model unset
and keep automatic routing off to avoid configuring a separate model switch.

Run `node agents/check-model-policy.mjs` to check the versioned registry, agents,
and shared skills. Existing sessions retain their selected model, and provider
usage limits still apply. OpenCode can suggest a catalog model for a new session
when no model is configured; select the intended model before sending.

## Files
- `registry.json`: machine-readable list of agent identities, roles, and skill assignments.
- `<slug>/AGENT.md`: canonical system instructions for each specialist.
- `FIGMA.md`: personal-account workflow for all roles, included in generated agent instructions.
- `spenmate-design-critic/AGENT.md`: independent, read-only design-critique specialist.
- `PERMISSIONS.md`: least-privilege permission guidance.
- `COLLABORATION.md`: handoffs, approvals, and quality gates.
- `workflows/`: shared delivery playbooks.

## Shared skill IDs
The shared skills in `skills/` are `spenmate-product-context`, `spenmate-architecture`, `spenmate-financial-integrity`, `spenmate-spensa-ai`, `spenmate-product-design`, and `spenmate-design-critique`. Agent assignments use these real IDs; do not assume other proposed skills exist.

## Important
Follow [the sync instructions](../.opencode/README.md) to install the OpenChamber agents and shared skills. Prompt instructions do not enforce permissions.
