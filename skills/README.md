# Spencare Skills Catalog

This directory contains reusable, repository-grounded skills for agents working on Spencare.

## Install

Register this repository as a skills catalog and use `skills/` as the optional subpath.

## Skills

- `spencare-product-context`: product vocabulary, user outcomes, and source-of-truth discovery.
- `spencare-architecture`: monorepo boundaries, framework conventions, and safe change workflow.
- `spencare-financial-integrity`: money arithmetic and financial-domain invariants.
- `spencare-spensa-ai`: Spensa AI architecture, tool boundaries, and response safety.
- `spencare-product-design`: UX, design-system reuse, accessibility, and responsive web quality.

## Maintenance rules

- Treat the repository implementation and current product specifications as authoritative.
- Inspect current code before assuming a path, API, package, or behavior exists.
- Update a skill when its underlying architecture or product rule changes.
- Keep skills focused; do not copy the entire repository handbook into every skill.
- Never place secrets, credentials, real customer financial data, or environment values in skills.
