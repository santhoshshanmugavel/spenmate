# MCP Write-Scope Documentation Discrepancy — and a Deeper Finding It Surfaced

**Status:** Findings/analysis document for an owner decision. This document does not implement anything — no
code, migration, or `AGENTS.md` edit was made in this pass. It records fully independently-verified findings from
Backend Engineer, MCP Platform Engineer, Application Security (two rounds), and Code Reviewer, with no remaining
disagreements.

---

## 1. The discrepancy

`AGENTS.md` §11 currently states:

> "Proposal scope is minimal: MCP exposes `proposeTransfer` only (the one proposal type with an authenticated web
> confirmation lifecycle), plus the non-executing `cancelPendingAction`, which can only cancel MCP-created
> proposals. MCP clients can never confirm or execute a proposal."

and:

> "Exposes the MCP read tools plus `proposeTransfer` and `cancelPendingAction`."

**The actual, verified implementation is broader than this text describes.**

- `McpScope` (`packages/domain/infra/src/mcpSessionsRepo.ts:10`) is only `"read" | "write"` — no finer-grained or
  per-tool scope exists anywhere in the codebase. Confirmed via session issuance in
  `apps/web/app/settings/actions.ts`, the Settings → MCP UI, and the OAuth consent screen — none of them offer or
  store anything more granular than `read`/`write`.
- `apps/mcp-server/src/tools/writeTools.ts` registers 49 tools: 48 `propose*` tools spanning transactions,
  accounts, goals, bills, categories, commitments, financial plans, profile, privacy mode, and MCP session
  revocation, plus `cancelPendingAction`. Confirmed NOT including `confirmPendingAction`, which is not registered
  as an MCP tool at all — per `writeTools.test.ts`'s explicit assertion.
- Every one of the 49 is gated only by the identical coarse `"write"` scope string via `runScopedTool`
  (`apps/mcp-server/src/tools/helpers.ts:43-64`) — no tool-name allowlist exists anywhere in that function or its
  callers.
- `apps/web/app/api/mcp/route.ts:133-135` registers the identical full set, unconditionally, for the remote HTTP
  endpoint. Both transports (stdio and remote HTTP) are confirmed to share the exact same tool registration code,
  so the discrepancy applies identically to both.

**This stale description exists in three places, not one:**

1. `AGENTS.md` §11 (quoted above).
2. `apps/web/app/settings/mcp/mcp-session-manager.tsx:30` — the Settings UI hint text repeats the same "transfer
   only" claim.
3. `apps/web/app/oauth/authorize/page.tsx:28` — the OAuth consent screen describes a different, broader set
   ("Propose expenses, income, contributions, and budgets") — but this is *also* inaccurate: the three budget
   propose tools are deliberately disabled stubs that always throw, and the text omits the ~40 other real tools
   (accounts, goals, bills, categories, commitments, plans, profile, session revocation).

**Do not present the OAuth screen as the accurate baseline to copy from.** All three human-facing surfaces
(`AGENTS.md` §11, the Settings UI hint, the OAuth consent screen) independently need correction to converge on
something like:

> "A coarse `write` scope gates 48 propose-only tools plus cancellation; there is no per-domain or per-tool scope
> granularity; only `proposeTransfer` has a dedicated human-approval RPC beyond the generic confirm path."

---

## 2. Why this is a documentation gap, not by itself a live vulnerability

Every one of the 48 `propose*` tools terminates in a plain, RLS-scoped insert into `pending_confirmations`
(`proposeCommand` → `persistProposal`) — none calls a mutation function directly. No MCP tool can confirm anything
(`confirmPendingAction` is not registered at all). The only path that executes a financial mutation from an
MCP-created proposal is a *separate*, independently-authenticated web session calling `confirmCommandAction`
(`apps/web/app/spensa/actions.ts`) or the dedicated transfer-approval flow (`apps/web/app/settings/mcp/approve/`).
So the broader-than-documented *propose* surface alone does not let an MCP client execute anything by itself.

---

## 3. A deeper, separately-tracked finding this discrepancy review surfaced

**Requires a dedicated security follow-up, not just a documentation fix.** Per Application Security's
independently-verified, reconciled finding:

The SQL function that actually executes confirmed proposals, `confirm_command_pre_refund`
(`supabase/migrations/20261226000001_fix_mcp_createaccount_identity_bypass.sql:60-768`, reached via the live
`confirm_command` dispatcher, `supabase/migrations/20261209132013_add_refund_confirm_command_branch.sql`),
authorizes purely on `auth.uid() = p_user_id` plus confirmation ownership and `status = 'pending'`. **It never
reads `pending_confirmations.source` (a real, populated, non-null column) at all.**

The documented MCP-specific protections (no budget confirmation, no Privacy Mode confirmation, transfers routed
to a dedicated re-validating RPC) are enforced ONLY by a caller-supplied `actor` string inside the TypeScript
wrapper (`packages/domain/application/src/commands/confirmation.ts:255-307`), never by the proposal's own
tamper-evident stored provenance.

The one production caller of the generic confirm path, `confirmCommandAction`
(`apps/web/app/spensa/actions.ts:30-39`), is a Next.js Server Action — a directly POST-able endpoint, not
sandboxed to only be reachable from the Spensa chat UI's own tool-call flow — and it **hardcodes
`actor: "spensa"`** for every confirmation it is given, regardless of that confirmation's true source.
`confirmationId`s are not secret by design (every MCP `propose*` tool returns its own `confirmationId` directly in
the tool result).

Application Security confirmed this path is reachable, not merely theoretical: a signed-in user's own
authenticated session (e.g. a devtools console call, a pasted snippet, or a prompt-injected/compromised MCP client
persuading the user to run one) can call `confirmCommandAction` directly with the `confirmationId` from one of
their own MCP-created proposals, bypassing both the chat tool-call flow and (for transfers) the dedicated approval
page's extra account/session/currency re-validation and approval window.

This is **NOT** a cross-user or unauthenticated vulnerability — ownership checks hold throughout, and
exploitation requires either the user's own action or a delivery mechanism getting that exact authenticated
request made (Next.js's built-in Server Action origin validation narrows, but doesn't eliminate, third-party-
delivery scenarios).

**Recommendation:** track this as its OWN dedicated, prioritized security follow-up ticket — scoped separately
from the `AGENTS.md` wording fix — recommending (not implementing) that `confirm_command`/
`confirm_command_pre_refund` itself check `pending_confirmations.source` server-side and refuse to let a
non-"spensa"/non-approved-transfer-path confirmation execute the MCP-restricted command types, rather than relying
on a TS-layer-only, caller-supplied label. This is not a 3am/cross-user emergency, but it is a real
authorization-design gap, not merely a stale sentence in `AGENTS.md`, and should not be deferred to a routine
documentation-cleanup cycle.

---

## 4. Two neutral owner-decision options for the AGENTS.md §11 wording itself

(Separate from §3's escalated item.)

**(a) Documentation-only fix:** rewrite `AGENTS.md` §11 (and the Settings UI hint and OAuth consent screen text)
to accurately describe the current coarse read/write model. Fast, zero behavior change, but the de facto
write-tool surface remains broader than a privacy-conscious user would expect from reading any of the three
current descriptions.

**(b) Implementation change** (would need its own separately-scoped, approved follow-up — NOT implemented here):
restrict `registerWriteTools`/`runScopedTool` so a write-scoped session only gets `proposeTransfer` +
`cancelPendingAction`, matching `AGENTS.md`'s current text. This would remove propose-only functionality for every
other financial object (accounts, goals, bills, commitments, plans, categories) that MCP clients currently rely
on — a product/feature regression, not a pure security fix.

---

## 5. No code, migration, or AGENTS.md edit was made in this pass

This document is analysis only. The fuller multi-session engagement record is maintained in Notion, page
`4413d7cf72b78159a1c2f07fae68b7af`. That page is the source of full decision history; this document does not
attempt to reproduce it.
