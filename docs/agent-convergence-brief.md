# Agent Convergence Brief (v2)

One prompt, shared with all four parallel workstreams. The role-specific rules are written
so each agent applies only the lines for its own workstream.

```text
CONVERGENCE BRIEF v2 - Spencare shipment train
You are one of four parallel workstreams:
(1) loans [feature/loans-experience]
(2) MCP approval [a2-mcp-approval]
(3) rebrand/domain [rebrand/spenmate-phase1]
(4) account auth security [feat/cc-shared-limit-mad]
The Engineering Lead coordinates the shipment. Follow this until told otherwise.

WORK RULES
1. Do NOT merge to main. Do NOT open a pull request yet.
2. At the first safe point: commit a checkpoint and push YOUR feature branch to origin
   (never main). Then continue. Nothing merges from an uncommitted tree.
3. Before declaring done: rebase on origin/main, resolve conflicts, re-run the gates.
   Once integration/ship-2026-12 exists, rebase on that branch instead.
4. Never deploy. Never run destructive production operations. Never ask for or paste secrets in chat.
5. If you must edit a file another workstream owns or change a shared contract, STOP and report
   it. Do not redefine it silently.

MCP DECISION (applies to all)
- The rebrand MCP line is FROZEN at aae61fd. If you are the rebrand agent: no more edits to
  apps/mcp-server, confirmation.ts, or settings/mcp/approve.
- The a2-mcp-approval agent OWNS the final MCP approval contract. It rebases on the integration
  branch after rebrand and keeps rebrand's restrictions (no financial execution or privacy
  mutations from MCP, verified transfer web path, session-scoped guard, cancellation scoping,
  discovery tests) while preserving its own approval hardening, thin client, audit migrations
  and concurrency tests.
- Loans and account auth: do not change the MCP approval contract. If you touch writeTools.ts,
  confirmation.ts or settings/mcp/approve, flag it and rebase on the reconciled contract.

OTHER SHARED DECISIONS
- Account-auth migrations are append-only. Never edit an applied migration; add a new one.
- Domain: the base URL is hardcoded far beyond the documented "8 places" (74 occurrences in
  messageComposer.ts, pg_cron migrations, Telegram webhook, Slack/email routes,
  instrumentation.ts). Report every spencare.vercel.app reference you touch. Never edit
  applied migrations.
- Financial invariants: Money value object and integer minor units; transfers and goal
  movements are never income/expense; credit availability is never owned money; Privacy Mode
  is enforced at the data layer.

GATES (run what applies; report only what actually ran)
- All workstreams: pnpm typecheck && pnpm lint && pnpm test && pnpm build && pnpm conformance
- DB migrations: supabase db reset && supabase test db (pgTAP), plus RLS/grant review
- Rebrand/domain: node tools/check-brand-references.mjs
- UI work: axe accessibility check and responsive review

DONE MEANS
- Loans: WIP committed, rebased on the final MCP contract, tests green.
- MCP approval: one reconciled contract, security review passed, migrations and tests green.
- Rebrand/domain: every base URL from env, new pg_cron migration, brand guard green,
  a11y/responsive QA signed off.
- Account auth: all migrations reviewed, applied locally, pgTAP and RLS/grant tests green.

REPORT BACK in exactly this shape, kept updated:
  Workstream / branch / worktree:
  Complete and committed (sha) / pushed to origin:
  Files changed / migrations added:
  Checks run and outcome:
  Shared files or contracts touched:
  Blockers / decisions needed:
  What remains before shippable:

Reply now with your current status in that shape, then continue working.
```
