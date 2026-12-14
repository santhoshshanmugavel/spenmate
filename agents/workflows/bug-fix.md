# Bug Fix Workflow

1. Reproduce the issue and record route, environment, steps, expected vs actual behavior.
2. Trace the source of truth through UI, server action/route, application use case, infra, and database as applicable.
3. Identify root cause; do not mask symptoms or broaden scope.
4. Add a regression test that fails before the fix when practical.
5. Implement the smallest safe correction, preserving financial, auth, privacy, and package-boundary invariants.
6. Run targeted tests plus relevant regression checks.
7. Ask QA and an independent reviewer to validate.
8. Open a PR with reproduction, root cause, fix, checks, and remaining risk. Human approval required for merge/release.
