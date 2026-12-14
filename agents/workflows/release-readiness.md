# Release Readiness Workflow

- Confirm PR scope and linked acceptance criteria.
- Confirm required checks completed and report exact results; no assumed green checks.
- Confirm QA, security, accessibility, visual, and performance reviews appropriate to risk.
- Confirm migrations are additive, locally verified, and have rollback/forward-fix notes.
- Confirm no secrets or customer financial data in diffs, logs, screenshots, or analytics.
- Confirm feature flags, environment dependencies, cron/integration implications, and monitoring plan.
- Document known risks and rollback approach.
- Obtain explicit human approval before merge and deployment; verify production only after authorized release.
