# Spenmate Skills Catalog

This directory contains reusable, repository-grounded skills for agents working on Spenmate.

## Install

Register `santhoshshanmugavel/spenmate` as a skills catalog with `skills` as its subpath.
The skills use the session's selected model and declare no model, variant, or fallback.

## Skills

- `spenmate-product-context`: product vocabulary, user outcomes, and source-of-truth discovery.
- `spenmate-architecture`: monorepo boundaries, framework conventions, and safe change workflow.
- `spenmate-financial-integrity`: money arithmetic and financial-domain invariants.
- `spenmate-spensa-ai`: Spensa AI architecture, tool boundaries, and response safety.
- `spenmate-product-design`: UX, design-system reuse, accessibility, and responsive web quality.
- `spenmate-design-critique`: evidence-led product-design review; assigned to all agents and activated for design/UX work only.

## Maintenance rules

- Treat the repository implementation and current product specifications as authoritative.
- Inspect current code before assuming a path, API, package, or behavior exists.
- Update a skill when its underlying architecture or product rule changes.
- Keep skills focused; do not copy the entire repository handbook into every skill.
- Never place secrets, credentials, real customer financial data, or environment values in skills.
