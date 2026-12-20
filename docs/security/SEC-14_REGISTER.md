# SEC-14 Register

Status: **compiled 20 Dec 2026 by the Engineering Lead; NOT security sign-off.**
The security owner must review and accept this register before SEC-14 can be
declared closed. There is no prior SEC-14 register in the repository; the
existing `VULNERABILITY_REGISTER.md` and `SECURITY_FINDINGS.md` contain no
SEC-14 entries.

Scope: the SEC-14 AI/MCP secret-and-privacy boundary workstream (Spensa
provider requests, Privacy Mode, MCP tool privacy). Severity reflects impact
and likelihood at the time of recording.

## Findings

| ID | Finding | Severity | Component | Remediation | Verification evidence | Residual risk | Owner | Status |
|---|---|---|---|---|---|---|---|---|
| SEC-14-01 | MCP privacy helper `isPrivacyModeEnabled` used `?? false`, so a null profile or null flag exposed unmasked financial figures | Medium | `apps/mcp-server/src/tools/helpers.ts` | `?? true` in `158141b` | `helpers.test.ts`: null profile, undefined flag, false, true; MCP suite 81/81 | None known | MCP platform engineer | **CLOSED** |
| SEC-14-02 | The fail-closed privacy default had no regression test; a revert would pass unnoticed | Low | `apps/mcp-server` tests | `0347510` | Four tests; reverting `?? true` fails the null/undefined cases | None known | QA | **CLOSED** |
| SEC-14-03 | `approve_mcp_transfer` SQL used `coalesce(..., false)` while `mint_mcp_approval` uses `true`; the transfer web action did not re-check Privacy Mode | Low | `supabase/migrations/20261218000001_mcp_transfer_approval_audit.sql:45`; `apps/web/app/settings/mcp/approve/actions.ts` | App gate in `0a6a3f0`; SQL migration `20261220000001` in `ddf5e98` | Web approve suite 30/30; migration applied to the LOCAL Supabase DB only, function has `coalesce(..., true)` and no `false` default | Until the migration is applied to production, a direct authenticated RPC call can still approve a transfer with a missing profile row | DB security owner + Product owner | **OPEN** — owner-authorized production migration required |
| SEC-14-04 | `SPENCARE_MANAGED_AI_PROVIDER` could pair the SubQ platform key with a non-SubQ adapter and fail only at request time | Low | `packages/ai/src/resolver.ts`; `apps/web/lib/managed-ai.ts` | SubQ-only restriction in `0347510` | Resolver and managed-ai tests; no fallback path | None known | AI systems engineer | **CLOSED** |
| SEC-14-05 | Stale managed-AI comments and test titles referenced the removed flag and unwired adapter | Low | AI package comments/tests; `.env.example` | `0347510`, `4b5adfc` | No tracked source or test reference remains to `MANAGED_AI_ENABLED` / `managed_ai_disabled` (explanatory prose only in `docs/managed-ai-operations.md`; an untracked `dist` artifact may contain stale strings) | None known | Technical documentation | **CLOSED** |
| SEC-14-06 | Other `?? false` privacy defaults remain in web display, notifications and the mobile API | Low | `apps/web/lib/notifications/engine.ts:105`; `apps/web/app/api/mobile/dashboard/route.ts:91`; `apps/web/app/api/privacy-mode/route.ts:32`; display components | Not changed | Code inspection; `profiles.privacy_mode_enabled` is NOT NULL and the profile row normally exists | Defense-in-depth gap if a profile row is ever missing | Product owner + Web engineering | **OPEN** — owner disposition (fix or explicitly accept) |
| SEC-14-07 | The boundary classifier does not detect free-text credentials (e.g. a pasted `sk-…` key in prose) | Low | `packages/domain/core/src/providerBoundary.ts` | Not changed | Structured `{ apiKey }` is masked; prose patterns are a documented limit | A pasted bare key in prose could cross to a provider | AI systems engineer | **OPEN** — backlog |
| SEC-14-08 | Product decision pending: the boundary masks currency amounts and sensitive financial keys on every provider request, independent of Privacy Mode | Decision | `packages/ai/src/providerRequest.ts:22-27` | Conservative default kept deliberately | Documented in code | Policy may be stricter than the owner intends | Product owner | **OPEN** — owner decision |
| SEC-14-09 | Product decision pending: receipt extraction is refused while Privacy Mode is on | Decision | `packages/ai/src/receiptExtraction.ts:81-88` | Conservative default (refuse) | Documented in code | User friction versus an unredactable document | Product owner | **OPEN** — owner decision |
| SEC-14-10 | No SEC-14 register existed, so closure could not be proven | Process | `docs/security/` | This file | n/a | Register is Lead-compiled and not yet accepted by the security owner | Security owner | **ADDRESSED** — awaiting security-owner acceptance |
| SEC-14-11 | The provider guard is in-process, not a sandbox; a direct adapter import can bypass it | Residual | `packages/ai/src/providerRequest.ts:43-52` | Documented | Architecture note | Malicious in-process code could bypass the guard | Architecture owner | **RESIDUAL** — owner acknowledgment required |
| SEC-14-12 | Binary attachment bytes are forwarded uninspected; only metadata is classified | Residual | `packages/ai/src/providerRequest.ts:29-34` | Documented | Architecture note | Opaque binary content could carry data | AI systems engineer | **RESIDUAL** — owner acknowledgment required |
| SEC-14-13 | Bare numbers without currency or context markers in prose are not masked | Residual | `packages/domain/core/src/providerBoundary.ts:75-80` | Documented | Transition-matrix test | An unmarked amount could cross | AI systems engineer | **RESIDUAL** — owner acknowledgment required |

## Control inventory (implemented passes)

| Pass | Control | Primary location |
|---|---|---|
| 1 | Provider boundary classifier | `packages/domain/core/src/providerBoundary.ts` |
| 2 | Guarded provider-request factory | `packages/ai/src/providerRequest.ts` |
| 3 | Parse-before-limit and sanitized provider errors | `providerRequest.ts`, `provider.ts` |
| 4 | Log/error sanitization | adapters, `providerManagement.ts` |
| 5 | Privacy policy resolution and truncation safety | `privacyMode.ts`, `orchestrator.ts`, `receiptExtraction.ts` |
| 6 | Validation metadata grammar | `providerManagement.ts` |
| 7 | MCP privacy fail-closed | `apps/mcp-server/src/tools/helpers.ts` |

## Sign-off conditions

SEC-14 remains **NOT SIGNED OFF** until:

1. `SEC-14-03` is applied to production under owner authorization.
2. The security owner accepts this register and signs off in writing.
3. `SEC-14-08` and `SEC-14-09` are decided by the product owner.
4. `SEC-14-06` is fixed or explicitly accepted.
5. Residual items 11–13 are acknowledged.

Separately, Managed AI customer activation also requires Subquadratic's
written authorization for financial data (DPA §3.3).
