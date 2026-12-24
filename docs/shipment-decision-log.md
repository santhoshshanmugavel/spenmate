# Shipment Decision Log — 2026-12 train

Decisions made by the Engineering Lead from the four workstream status reports.
Anything marked PENDING needs the user or a specialist owner.

| ID | Decision | Rationale | Status |
|----|----------|-----------|--------|
| D-01 | `a2-mcp-approval` owns the final MCP approval contract. Rebrand MCP line is frozen at `aae61fd`. | The two lines are complementary, not supersets: rebrand reduces capability surface, a2 hardens approval authority. One owner prevents a third variant. | Decided |
| D-02 | Account-auth checkpoint commits only the auth/security set. Exclude `.codex/config.toml`, the zero-byte backup, and the `agents/`/`skills/` copies. | Unrelated work and non-committable files must not ride along. | Done — `344da96` |
| D-03 | A26 currency fix is deferred out of this shipment unless proven P1. It failed two transaction tests and was reverted. | A shipment is not a place to land an unverified financial fix. | Decided |
| D-04 | Do not reset the dev DB. Verify migrations on the clean replay DB (`supabase_db_spencare_e4replay`, 204/204); the drifted dev DB (14 missing, 1 extra ledger entry) stays untouched until a dump is taken. Never edit applied migrations. | Reset destroys evidence and local state; the clean replay already proves the migration set. | Decided |
| D-05 | Runtime base URL comes from `NEXT_PUBLIC_APP_URL` (`appBaseUrl()`). The old domain keeps serving until the pg_cron migration is applied. | Domain cutover must not break cron, webhooks or OAuth callbacks mid-flight. | Decided; final domain value PENDING |
| D-06 | Loans makes no further changes to the MCP contract. Its H2 changes are handed to the MCP owner and reconciled after rebase. | The contract has one owner. | Done — handover in `59e69e5` |
| D-07 | Integration order: rebrand → MCP → loans → account auth, all into `integration/ship-2026-12`. No PRs to `main` during integration. | Rebrand defines the base; MCP reconciles on top; loans consumes it; account auth lands last with DB gates. | Decided; merge authorization PENDING |
| D-08 | Verified: pgTAP is not used in this repo (no `plan()`/`no_plan()`/pgtap references, no extension in `supabase/config.toml`). DB tests are shell/.mjs/.py/.sql smoke scripts. AGENTS.md §19 is stale and should be corrected. | The Loans agent verified it against `supabase/tests/` and `supabase/config.toml`. | Verified |
| D-09 | Rebrand a11y sign-off covers navigation and changed surfaces. An app-wide audit is a separate release task. | Keeps the workstream bounded without dropping accessibility coverage. | Decided |
| D-10 | Privacy Mode default is fail-closed: do not transmit documents while Privacy Mode is on, and always mask currency. | Matches the data-layer Privacy Mode invariant. Product can override explicitly. | Decided pending product confirmation |
| D-11 | `NEXT_PUBLIC_APP_URL` must exist in Vercel production before the deploy that contains `95cbb73`. | The rebrand branch fails fast when it is unset. | PENDING user authorization |

## Pushed checkpoints

| Workstream | Branch | SHA |
|---|---|---|
| Rebrand/domain | `rebrand/spenmate-phase1` | `95cbb73` |
| MCP approval | `a2-mcp-approval` | `4beb55f` |
| Loans | `feature/loans-experience` | `59e69e5` |
| Account auth | `feat/cc-shared-limit-mad` | `344da96` |

Integration branch `integration/ship-2026-12` exists locally from `origin/main`; nothing merged.

## Open decisions

- Final production domain name (needed for `NEXT_PUBLIC_APP_URL` and the pg_cron Vault secret).
- Vault secret name/value for the DB-side base URL.
- Merchant-logo URL stored in data: update or leave the old host serving.
- Production BYPASSRLS / ACL verification owner (loans blocker).
- AS-05 outcome contract: whether a post-commit read-back failure is reported retryable.
- Loans model decisions: D1 canonical model, D7 repayment representation, D15 Safe-to-Spend/Net Worth/Spensa, D18 production inventory.
- SEC-14 classifier completion and independent PASS (account auth).
