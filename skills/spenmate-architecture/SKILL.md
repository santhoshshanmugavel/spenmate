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

## QA handoff
Before declaring implementation complete, every implementing specialist must provide the QA Engineer with:
- Affected routes and pages (URL paths).
- Accessible selectors or test-id conventions for new interactive elements.
- Server action names, expected inputs, and expected data effects.
- Authorization rules — who can and cannot perform each action.
- Financial side effects, if any (which accounts or balances change and by how much).
- Known edge cases, error conditions, and loading/empty states.

The QA Engineer uses this to author or update Playwright specs for new user journeys and to identify existing tests that need regression re-verification. QA involvement during implementation is mandatory for any user-facing or financial behavior change. See the Lead orchestration instructions for the full mandate.

## Safety
- Never expose service-role credentials or secrets to browser code.
- Do not edit an already-applied migration; add a new migration for schema changes.
- Do not perform destructive production operations without explicit approval.
- Avoid unrelated refactors and dependency additions.
- Do not claim verification that was not performed.
