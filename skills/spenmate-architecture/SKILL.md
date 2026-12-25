---
name: spenmate-architecture
description: Apply Spenmate's verified monorepo architecture, package boundaries, implementation conventions, and safe engineering workflow.
---

# Spenmate Architecture

## Source of truth
Read `AGENTS.md` first. Inspect package manifests and the current implementation before relying on this summary. Do not assume paths or dependencies remain unchanged.

## Verified repository architecture (per AGENTS.md)
- Monorepo managed with pnpm workspaces and Turborepo.
- Web application: Next.js App Router, React, TypeScript.
- Shared packages include AI, validation, UI, and domain packages.
- Domain layers separate pure core logic, application use cases, and infrastructure adapters.
- Supabase PostgreSQL is the persistence layer.
- The repository includes an MCP server application.
- Package dependency boundaries are checked with dependency-cruiser.

## Boundary rules
Follow the exact current rules in `AGENTS.md` and `.dependency-cruiser.cjs`. In particular, keep pure domain logic free from framework and database dependencies. Do not introduce reverse dependencies or bypass package boundaries to make a change easier.

## Change workflow
1. Trace the feature from route/UI through server action or route handler, application use case, domain logic, and repository adapter as applicable.
2. Reuse existing patterns and shared packages.
3. Keep business rules out of presentation components.
4. Add or update tests at the layer where behavior belongs.
5. Run relevant lint, typecheck, test, build, and conformance commands when available.
6. Report exactly which checks ran and their outcomes.

## Safety
- Never expose service-role credentials or secrets to browser code.
- Do not edit an already-applied migration; add a new migration for schema changes.
- Do not perform destructive production operations without explicit approval.
- Avoid unrelated refactors and dependency additions.
- Do not claim verification that was not performed.
