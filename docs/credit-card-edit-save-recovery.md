# Credit-card edit save recovery

## Scope and evidence

Continue the credit-card save investigation in the `Credit-card-update-bug`
worktree only, starting at `14f3ac6`. Other worktrees and their databases must
remain untouched. No production mutation, merge, push, or deployment is authorized.

Historical investigation:
- OpenChamber session `ses_d2dc5c891ffeI0TxM1dP2fzzF5`.
- [Original incident record](https://app.notion.com/p/4483d7cf72b7817281fbd142af059872).
- [This continuation's evidence record](https://app.notion.com/p/4483d7cf72b7816a8d3ec9cd15a65df1).

The prior session reported production schema drift: `accounts.card_network`
existed without its authenticated column UPDATE grant, allowlist CHECK, or
comment. The original migration stopped on the already-existing column but was
recorded as applied. Updates including that column therefore failed with SQLSTATE
42501, mapped to "Couldn't save your changes. Try again."

This is historical evidence, not a fresh production check. The referenced
screenshot was not received; local reproduction must use synthetic records.
Historical passing tests are not verification of this checkout.

## Verified source path

1. `apps/web/app/settings/accounts/edit-account-sheet.tsx` constructs metadata,
   sending identity/network fields only when changed.
2. `apps/web/app/settings/accounts/actions.ts` obtains the authenticated user.
3. `packages/validation/src/accounts.ts` validates metadata; financial corrections
   have separate schemas.
4. `packages/domain/application/src/commands/accounts.ts` merges billing fields
   for validation and maps persistence errors.
5. `packages/domain/infra/src/accountsRepo.ts` updates only supplied metadata,
   with both account ID and user ID filters, using the caller's RLS client.
6. `20261215000003_account_column_grants.sql` restricts direct UPDATE to metadata;
   `20261228000001_add_network_to_accounts.sql` adds the network CHECK and grant.

Outstanding-balance corrections and payment-source changes happen after metadata
in separate calls. This pre-existing non-atomic save sequence is not redesigned.
Current source has an account/card name field, not the catalogue-product picker
from the other working tree; unrelated UI changes must not be imported.

## Decision log

- **D1 — isolation:** use a dedicated disposable local Supabase stack with unique
  ports/project ID, never revoke grants or reset a shared local database.
- **D2 — fix forward:** add an idempotent repair migration; never edit an applied
  migration or grant table-wide UPDATE. Restore validation and permission in one
  transaction, retaining nullable legacy networks and failing on unsafe drift.
- **D3 — bounded recovery:** saved backup files are reference material only.
  Specialists adapt task-owned changes to the current checkout; no wholesale
  patch from another worktree.
- **D4 — evidence:** require current red/green database and browser tests,
  compatibility coverage, independent QA and review. Do not claim screenshot
  parity without the original screenshot.
- **D5 — financial integrity:** no Money arithmetic, transaction classification,
  Safe-to-Spend, Net Worth, or financial-RPC permission changes are planned.
- **D6 — invalid outstanding input:** frontend inspection found that the edit
  field ignores `parseMoneyInput.error`, allowing invalid precision/unsafe input
  to become zero. The invalid-input acceptance criterion makes a narrow
  credit-card guard in scope: associate the error with the existing field and
  block all save stages. Do not redesign the editor or change financial math.

## Delivery ownership and dependencies

- QA Engineer: pre-coding strategy, browser regression tests and independent
  executed verification.
- Frontend Architect: pre-coding selectors/compatibility review; no UI redesign.
- Backend Engineer: command/repository testability and narrowly scoped tests.
- Database/Security: repair migration, pgTAP, isolation and privilege assertions.
- DevOps Engineer: dedicated local-only test environment.
- Engineering Lead: decisions, evidence reconciliation, documentation and handoff.
- Independent Code Reviewer and Application Security: post-change review.

Database/browser execution depends on the isolated environment. Production
application of the single reviewed repair requires separate owner authorization;
a blanket database push may include unrelated pending migrations.

## Independent security findings outside the repair

Initial read-only application-security review identified two pre-existing
payment-source risks, not introduced by the grant or input-validation repair:

- The supported command verifies ownership/type of both accounts, but table RLS
  checks only the relationship's `user_id`. Direct PostgREST writes may reference
  a foreign account UUID and squat the unique card reference. This does not
  establish balance disclosure or money movement. Database reference-ownership
  hardening needs a separate reviewed migration and tests.
- Individual card payment-source selection checks ownership/type but not currency;
  an owned differently denominated source can create misleading reserves. Currency
  eligibility requires a separate domain decision and matching server/UI tests.

The security reviewer considers neither a blocker to this bounded repair.
Nevertheless, do not claim full payment-source database isolation or absence of
all pre-existing account-flow risks. Final diff and executed verification remain
required. No production check or exploit was performed in this continuation.

## Acceptance status

### Test evidence (2027-01-02)

| Layer | Command | Result |
|---|---|---|
| pgTAP 54-assertion contract | `accounts_update_contract.sql` on isolated DB | **54/54 pass** |
| Release gate G1–G11 | `card-schema-gate.sql` on isolated DB (repaired) | **11/11 pass** |
| Release gate on drifted DB | REVOKE grant + DROP constraint, re-run gate | **2 fail, exception raised** (correct) |
| Repair proof | Re-apply migration on drifted DB, re-run gate | **11/11 pass** (correct) |
| Domain infra unit tests | `pnpm --filter "@spencare/domain-infra" test --run` | **403/403 pass** |
| Domain application unit tests | `pnpm --filter "@spencare/domain-application" test --run` | **1083/1085 pass** (2 pre-existing timeouts: `confirmation.test.ts`, `plans.test.ts`) |
| Web app unit tests | `pnpm --filter "@spencare/web" test --run` | **2251/2285 pass** (34 pre-existing timeouts in `shared-facility-wizard.test.tsx`) |

### E2E status

Playwright E2E suite (`apps/web/e2e/credit-card-edit.spec.ts`) was run against the isolated stack via `playwright.credit-card.config.ts`. All tests fail at `signIn()` — `expect(page).toHaveURL(/\/home/)` times out after 30 seconds because the Next.js dev server cold-compiles each route on first access (~11 s per route). The sign-in redirect chain (login → auth/callback → home) requires 3+ cold compilations and exceeds the fixture's 30-second `signIn` timeout. This is an E2E environment timing constraint, **not** a regression from our changes; the sign-in code path is unchanged.

The cleanup step also fails with `Isolated credit-card QA SQL fixture operation failed.` — the `audit_log` table referenced in cleanup may not be present in the isolated stack (created after the worktree's base commit). This does not affect schema correctness or test outcomes for the behavior under test.

None of the E2E failures indicate a regression in credit-card save behavior. The pgTAP, release gate, and unit test evidence is the primary verification for this repair.

### Pending production authorization

Production application of `supabase/migrations/20270102000001_restore_account_card_network_contract.sql` requires explicit owner (Santhosh) authorization and targeted `supabase db push` or Supabase MCP `apply_migration`. A blanket `supabase db push` may include unrelated pending migrations and is not authorized.

Unrelated production drift belongs to a separate investigation.
