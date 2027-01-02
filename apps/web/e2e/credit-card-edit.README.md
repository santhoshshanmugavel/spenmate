# Isolated credit-card edit browser regression

This suite deliberately does **not** use/change the shared auth fixture, default
Playwright config, or `.env` files. No production data or external provider is used.

## Environment handoff

DevOps owns the existing disposable stack and app; QA does not start/reset them.
The lead must confirm the app's **server-side** environment uses this API too.
Browser request blocking alone cannot validate a server's private environment.

Supply these variables through the private DevOps-provided environment file
(do not print its contents or paste credentials into chat):

- `CC_E2E_PROJECT_ID=spencare_cc_worktree_20270101`
- `CC_E2E_BASE_URL=http://127.0.0.1:3063`
- `CC_E2E_SUPABASE_URL=http://127.0.0.1:56321`
- `CC_E2E_DB_CONTAINER=supabase_db_spencare_cc_worktree_20270101`
- `CC_E2E_TARGET_CONFIRMED=spencare_cc_worktree_20270101` — only after lead readiness
- `CC_E2E_ANON_KEY` and `CC_E2E_SERVICE_ROLE_KEY` — local runtime credentials only
- `CC_E2E_RUN_LABEL` — optional plain label such as `red` or `green`

The fixture refuses all other project/origin/container combinations, default
shared ports, Docker host/context overrides, and execution via the shared config.
It verifies the named DB container's port mapping before creating QA data.
`--list` requires the three non-secret project/origin variables but no credentials,
container connection, user creation, or readiness acknowledgment.

From `apps/web`, after loading the private environment without echoing it:

```bash
pnpm exec playwright test --config playwright.credit-card.config.ts --list
pnpm exec playwright test --config playwright.credit-card.config.ts --project credit-card-desktop --grep CCE-01
pnpm exec playwright test --config playwright.credit-card.config.ts
```

DB/Security owns the missing-grant red window and forward-repair green window.
Run the **same CCE-01 success assertion** in both windows; it must fail red and
pass green. The suite never revokes grants or applies a migration itself.

## Coverage and limits

- Original HDFC Pixel NULL-network save; legacy all-NULL/partial identity,
  unchanged saves, individual fields, combinations, new browser create→edit.
- Shared two-card facility: sibling, membership, limit and owner preservation.
- Billing, balance correction, payment-source set/remove, exact integer money,
  no transaction/money movement from metadata/source configuration.
- Invalid identity/billing/amount input, valid zero and decimal recovery.
- Real authenticated action validation/ownership boundaries; explicit NULL values.
- Sequential save failures at metadata, debt and source stages, with safe retry.
- Drawer keyboard/cancel/focus, axe and horizontal-overflow evidence in desktop
  Chrome and Chromium mobile emulation (Pixel 7), not native mobile or WebKit.

Stage failures/NULL/ownership tests intentionally rewrite the browser's genuine
Server Action argument arrays, **not** fake successful responses or action IDs.
The server still validates and authorizes every write. Interception fails loudly
if serialization changes.

Current checkout has separate name, institution and network controls, **no
CardProductPicker**. The original customer screenshot is unavailable; screenshots
here demonstrate current synthetic-data behavior, not original-screenshot parity.
Network/day selectors offer no clear option: explicit NULL tests are wire-level,
not a claim that the UI supports clearing them. Complete identity cannot be cleared.
Partial-save semantics are existing behavior: later failures do not roll back
earlier successful stages; this suite does not redesign them.

Each test creates UUID-namespaced synthetic users. Historical legacy rows use a
transaction-local replica-mode INSERT; browser mutations never bypass triggers/RLS.
New cards/shared facilities use normal validated paths. Teardown verifies exact
QA email ownership, deletes only populated per-user fixture tables, deletes the
Auth user, and checks residue. No shared stack/schema/constraint changes occur.
All assertion reads include the tracked user ID; monetary helper values use `Money`.

## Evidence

Per-run JSON results, HTML report, traces retained on failure, automatic failure
screenshots, explicit HDFC/drawer screenshots and scoped route/action attachments
are under `apps/web/test-results/credit-card-edit/<run-label>/`. Do not commit them.
No service-role credential is added to browser requests or report metadata.

This suite is bounded bug regression coverage, **not** evidence that the full
application E2E/Vitest/pgTAP regression set passed. Other specialists own the latter
two layers. Record every executed project/test title/outcome and remaining blocks
in the lead's evidence handoff; discovery/typechecking is not a passing E2E run.
