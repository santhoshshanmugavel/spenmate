# MCP Confirmation Source Authorization: Replacing a Caller-Supplied `actor` Gate With the Proposal's Own Stored `source`

**Scope:** `packages/domain/application/src/commands/confirmation.ts` (fixed, TypeScript layer),
`supabase/migrations/20261227000002_mcp_confirmation_source_authorization.sql` (new, **unapplied** SQL layer),
`supabase/tests/mcp_confirmation_source_authorization.sql` (new, **unexecuted** pgTAP suite),
`packages/domain/application/src/commands/confirmation.test.ts` (TS regression suite, passing)

**Status:** The TypeScript fix is implemented and covered by passing unit tests. The SQL migration and its pgTAP
test are authored and independently reviewed by static/simulation analysis only — **neither has ever run against a
live Postgres/Supabase instance**, and the migration is applied nowhere, including production. See §8 for the
exact, honest verification status. This document records what changed, why it was necessary at two layers, and
what remains outstanding.

---

## 1. The gap, in plain terms

`pending_confirmations.source` is a `NOT NULL` enum column (`'web' | 'spensa' | 'mcp' | 'gmail'`), populated once at
propose time by `proposeCommand` and never mutated afterward. It is exactly the kind of value an authorization
check should trust: server-written, immutable, not caller-suppliable at confirm time.

`confirmCommand` (`packages/domain/application/src/commands/confirmation.ts`) is the generic confirm path shared by
every surface. Before this fix, every MCP-specific restriction it enforced — blocking confirmation of
`updatePrivacyMode` and `updateProfile` proposals, and routing `transfer` proposals to a dedicated approval RPC
instead of the generic one — was gated on a caller-supplied `actor` parameter, not on `pending.source`.

That would have been fine if `actor` reliably reflected which surface was actually confirming. It doesn't, because
the one production caller of this generic path, `confirmCommandAction` (`apps/web/app/spensa/actions.ts`),
**always hardcodes `actor: "spensa"`**, regardless of the stored proposal's true origin. So a proposal genuinely
created with `source: "mcp"` — via `proposeTransfer`, `proposeUpdateProfile`, or `proposeUpdatePrivacyMode` — could
be confirmed through the ordinary web/Spensa confirm path with `actor` always `"spensa"`, and none of the
MCP-specific restrictions that exist specifically to constrain those three command types ever triggered.

In short: the authoritative, trustworthy signal (`source`) existed and was populated correctly on every row, but
nothing read it for this purpose. The thing that was read (`actor`) was a parameter with no real-world variation in
production. Three command types documented and designed as MCP-restricted had, in effect, no real restriction.

This is a **same-user, authenticated** authorization-consistency gap — not cross-user, not unauthenticated.
Ownership checks on `pending_confirmations` held throughout; the issue is that an MCP-sourced proposal didn't get
the extra scrutiny its own origin was supposed to trigger.

## 2. Exact exploit mechanics

1. An MCP client (a legitimate session the user authorized, a prompt-injected/compromised client, or the user
   themselves via a devtools console call or pasted snippet) calls `proposeTransfer`, `proposeUpdateProfile`, or
   `proposeUpdatePrivacyMode`. Each inserts a `pending_confirmations` row with `source = 'mcp'` and returns its own
   `confirmationId` directly in the tool result — `confirmationId`s are not secret by design, every `propose*` tool
   returns one.
2. The user's own authenticated web session calls `confirmCommandAction` with that `confirmationId` — the normal
   Spensa chat "Confirm" button does this, and so does any other authenticated call to that same Server Action
   (it is a directly POST-able endpoint, not sandboxed to only be reachable from the chat UI's own tool-call flow).
3. `confirmCommandAction` always passes `actor: "spensa"`. Before the fix, `confirmCommand`'s MCP-specific checks
   only ran inside `if (actor === "mcp")` branches — a branch this real call never enters.
4. Result, for `transfer`: the proposal is confirmed through the generic RPC path entirely, bypassing every one of
   the dedicated transfer-approval page's extra checks (`approve_mcp_transfer` / `confirm_approved_mcp_transfer`,
   at `apps/web/app/settings/mcp/approve/`) — session binding to the approving MCP session, a 5-minute approval
   window, a payload-unchanged re-check, and a Privacy Mode block. None of those ran.
5. Result, for `updateProfile` / `updatePrivacyMode`: the documented invariant "MCP cannot change Privacy Mode or
   profile" was bypassed entirely — an MCP-originated proposal to flip Privacy Mode off or change profile fields
   could be confirmed exactly like a normal Spensa-originated one.

## 3. The two-layer fix

**TypeScript layer (`confirmCommand`, implemented and tested):** the function now calls `getPendingConfirmation`
once, up front, and gates the three restrictions on `pending.source === "mcp"` — a value the caller of
`confirmCommand` cannot influence — instead of on the `actor` argument. `actor` keeps its original, narrower job:
an audit-trail label passed through to `callConfirmCommand`'s `p_actor`, and the gate for the pre-existing
budget-family block (`createBudget`/`updateBudget`/`deleteBudget`/`deleteBudgetAndUpcoming`), which was already
correct and untouched by this fix.

**SQL layer (new migration `20261227000002_mcp_confirmation_source_authorization.sql`, unapplied):** patches
`confirm_command`'s inline `transfer` branch and `confirm_command_pre_refund`'s dispatch to independently raise the
same two exceptions (`mcp_confirmation_requires_dedicated_approval`, `mcp_confirmation_not_allowed`) when
`v_confirmation.source = 'mcp'` and the command type matches, before any mutation runs and before the row is
marked `confirmed`.

**Why both layers are needed, not just one:** the TypeScript layer gives a clean, specific, user-facing error
message and short-circuits before any RPC round-trip. But it is not the real trust boundary. `confirm_command` has
had `GRANT EXECUTE ... TO authenticated` throughout this engagement (`service_role`'s grant was separately revoked
by `20261215000007_confirm_command_authenticated_only.sql`, but `authenticated` was never touched) — meaning a
user's own Supabase JWT can call `confirm_command` directly via a PostgREST RPC call, bypassing
`confirmCommandAction`, `confirmCommand`, and all of `packages/domain/application` entirely. A purely
TypeScript-layer check cannot see or stop that call. The SQL migration is the actual enforcement boundary; the TS
fix is the clean error message for the one path most users will ever take.

## 4. Why the fix had to touch two SQL functions, not one

`confirm_command` was last fully redefined by migration `20261210130000_lockdown_refund_cc_definer_routines.sql`.
That body intercepts `command_type = 'transfer'` **inline, at the top of its own function body**, calling
`public.transfer(...)` directly and returning — per its own comment, it does this because "the current legacy
delegate contains a stale `create_transfer()` call" and transfers need the canonical RPC that also performs
card-payment allocation atomically. It never delegates a `transfer` confirmation to `confirm_command_pre_settlement`
or `confirm_command_pre_refund`. Confirmed by grepping every migration after `20261210130000` for any further
`create or replace function ... confirm_command(` or rename: none exists, so that body is still the live one.

`confirm_command_pre_refund` (current body from `20261226000001_fix_mcp_createaccount_identity_bypass.sql`) does
have a `'transfer'` case branch in its own dispatch — but that branch is **dead code for this purpose**, unreachable
for any transfer confirmed through the live `confirm_command`, because `confirm_command` already returned before
ever delegating that far. `updateProfile`/`updatePrivacyMode`, by contrast, genuinely do reach
`confirm_command_pre_refund`'s dispatch (they are not intercepted inline by `confirm_command`).

Consequently the migration patches both functions, for different reasons:
- `confirm_command`'s inline `transfer` branch gets the new check, because that is the only place a `transfer`
  confirmation is actually evaluated.
- `confirm_command_pre_refund`'s dispatch gets checks for `updateProfile`/`updatePrivacyMode` (where they are
  reachable) and, defensively, for `transfer` too (currently unreachable, kept only so that a future change
  removing `confirm_command`'s inline transfer short-circuit doesn't silently reopen this gap by delegating
  transfers back down this chain without this check following them).

A fix placed only in `confirm_command_pre_refund` would have had **zero effect** on the `transfer` bypass, since
live transfer confirmations never reach it.

## 5. What's explicitly NOT restricted, and why that's correct

The ~44 other MCP propose tools (`createTransaction`, `createAccount`, goal/bill/category/commitment/plan
operations, `archiveGoal`, etc.) remain fully confirmable through the normal web/Spensa Confirm button regardless
of the proposal's `source`. This is the intended propose-via-MCP, confirm-via-web hand-off — not a gap this fix
needed to close. MCP's own tool registration never includes a `confirmPendingAction` tool at all (verified
separately by `writeTools.test.ts`'s explicit assertion); every MCP write is propose-only, and the generic confirm
path handing those proposals to the authenticated web/Spensa surface for confirmation is the system working as
designed.

The budget-family types (`createBudget`, `updateBudget`, `deleteBudget`, `deleteBudgetAndUpcoming`) were never
affected by this gap, in either direction: they are blocked at propose time for every source via `proposeCommand`
(manual budget creation/edits/deletion must go through the authenticated Budgets interface), and `confirmCommand`'s
pre-existing `actor === "mcp"` budget block is independent of, and unchanged by, this fix.

MCP's `reverseRefund` command type (reached via `proposeDeleteTransaction`'s linked-refund branch) is also outside
this fix's scope: `confirm_command` handles it inline as one of its 7 refund-type branches, but neither the
pre-existing TypeScript code nor this migration applies any MCP-specific restriction to it — there is no asymmetric
`actor`-based gate for `reverseRefund` to fix, so none was added.

## 6. The deliberately untouched, already-correct dedicated flow

`approve_mcp_transfer` and `confirm_approved_mcp_transfer` (both added by
`20261210130000_lockdown_refund_cc_definer_routines.sql`) are the dedicated, already-hardened MCP transfer
approval pair — reachable from `apps/web/app/settings/mcp/approve/`. They independently enforce
`source <> 'mcp' or command_type <> 'transfer'` exclusion logic, session binding to the approving MCP session, a
5-minute approval window, a payload-unchanged check, and a Privacy Mode block.

Neither function is touched by the TypeScript diff or the SQL migration, and the pgTAP suite's Section E asserts
this executably (not just by inspection): both functions' live bodies are checked with `unlike(...)` against the
two new exception identifiers this fix introduces, confirming neither identifier leaked into either function by
accident.

This is deliberate, not an oversight: that dedicated pair never called through `confirmCommand` or
`confirm_command_pre_refund` in the first place — it is a structurally separate confirmation lifecycle for exactly
one command type. This fix's job was only to stop the **generic** path from also silently accepting what was
always supposed to go only through the dedicated one. Fixing the dedicated pair itself would have been solving a
problem it didn't have.

## 7. Test coverage

**TypeScript (`packages/domain/application/src/commands/confirmation.test.ts`, passing):**
- `describe("confirmCommand — SECURITY FIX: MCP restrictions key off the proposal's own stored \`pending.source\`, never the caller-supplied \`actor\` argument")`, specifically:
  - `"REJECTS an MCP-sourced %s proposal confirmed via the generic path with actor='spensa'"` (parameterized over `updatePrivacyMode`, `updateProfile`)
  - `"REJECTS an MCP-sourced transfer proposal confirmed via the generic path with actor='spensa', pointing to the dedicated approval page"`
  - `"still allows a %s-sourced transfer/updateProfile/updatePrivacyMode proposal to be confirmed normally"` (parameterized over `spensa`, `web`)
  - `"does NOT block a web-sourced transfer just because the caller passes actor='mcp' -- the gate is pending.source, never actor"`
  - `"still allows an MCP-sourced createTransaction proposal to be confirmed via the normal web Confirm button, unaffected by the transfer/privacy/profile restrictions"`
- Pre-existing, still-passing regression coverage in the same file (`"rejects an MCP-sourced transfer confirmed via the generic path regardless of actor..."`, the budget-family `it.each` block, cross-user/cross-confirmation isolation tests) continues to pass unchanged.

**pgTAP (`supabase/tests/mcp_confirmation_source_authorization.sql`, authored, unexecuted — see §8):** 34 assertions (`plan(34)`), organized as:
- **B** — MCP-sourced `transfer`/`updateProfile`/`updatePrivacyMode` confirmed through the generic `confirm_command` RPC now raise the new exceptions, leave the proposal `pending` (not burned), and make no financial/profile change (B1–B3, with balance/status/field assertions per case).
- **C** — every other command type, MCP-sourced, is unaffected: `createTransaction`, `createAccount`, `archiveGoal` all still succeed through the same generic RPC (C1–C3).
- **D** — the same three restricted command types, sourced from `spensa` or `web` instead of `mcp`, still succeed through the generic RPC — proving the gate is `source`, not command type alone (D1–D3).
- **E** — `approve_mcp_transfer` and `confirm_approved_mcp_transfer` are confirmed, by live `pg_get_functiondef` inspection via `unlike(...)`, to not contain either of this fix's new exception identifiers (E1–E4).

**Real pass counts reported this round:** `@spencare/domain-application` 970/970 (plus 1 todo), `@spencare/ai`
372/372, `apps/mcp-server` 84/84.

## 8. Database verification status — explicit and honest

The SQL migration and the pgTAP test were authored and reviewed by three independent sessions across this
engagement, using **static text analysis and manual simulation** against the exact live function bodies (extracted
from `20261210130000` and `20261226000001`) — including the migration's own self-verifying guards (it `RAISE
EXCEPTION`s if the live function definition doesn't match what it expects, rather than silently misapplying a
splice).

**Neither the migration nor the pgTAP test has ever been executed against a live Postgres or Supabase instance.**
Docker/local Supabase has been unavailable every round of this multi-day engagement. This migration is applied
nowhere — not locally, not in any environment, and not in production.

Commands prepared for the first time Docker/Supabase is available:

```bash
npx supabase start
npx supabase test db supabase/tests/mcp_confirmation_source_authorization.sql
```

or, as a direct alternative against a running local Supabase Postgres container:

```bash
docker exec -i supabase_db_spencare psql -U postgres -d postgres \
  < supabase/tests/mcp_confirmation_source_authorization.sql
```

Until one of these runs clean, treat the SQL-layer fix as **reviewed but not proven** — the TypeScript-layer fix
(§7) is the only part of this remediation with actual test execution behind it.

## 9. One non-security cosmetic note, for the record

If an MCP-sourced restricted-type proposal (`transfer`/`updateProfile`/`updatePrivacyMode`) has already been
finalized (confirmed, cancelled, or expired) and is then replayed through the generic path, it now surfaces
`mcp_confirmation_not_allowed` or `mcp_confirmation_requires_dedicated_approval` — because those checks run before
the status check in both the TS and SQL layers — instead of a lifecycle-specific error code like
`confirmation_not_pending`. Both outcomes correctly reject the replay either way; this is only a message-wording
nuance (the user sees "this proposal was created by an MCP client..." instead of "this proposal was already
confirmed..."), not a behavior gap.

## 10. Full engagement record

This document covers the confirmation source-authorization gap in isolation. The fuller multi-session engagement
record is maintained in Notion:

- `4413d7cf72b78159a1c2f07fae68b7af` — the original master page, historical record of Prompts 1–10, including the
  initial discovery of this gap (recorded as the escalated §3 finding in
  `MCP_WRITE_SCOPE_DOCUMENTATION_DISCREPANCY.md`).
- `4433d7cf72b7816995d1e4b18ff1b806` — the active continuation page, Prompt 11 onward, and the current source of
  truth for this fix's design, implementation, and outstanding verification status.
