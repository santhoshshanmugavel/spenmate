# SEC-14 / R1 Provider-Bound Privacy Specification v2.1

Status: DESIGN APPROVED WITH CONDITIONS. Package 1B.43 implementation is NOT authorized.
SEC-14 / R1 remain OPEN. This document specifies; it does not implement.

## A. Decision record
Five independent reviews of the schema-aware R1 design (all PASS WITH CONDITIONS):
| Reviewer | Session ID |
|---|---|
| Application Security | ses_d7e65b7c6ffeMJ5qolifwd45qT |
| QA | ses_d7e65b7c4ffezMPhFiak64jtZm |
| Financial Domain | ses_d7e65b77affeCpgEoIVbm5aMOm |
| Backend | ses_d7e57d02bffe5WVQ0Xn5OclG2C |
| Code Reviewer | ses_d7e57d022ffeFexEq1fN5eBUhT |

Confirmed user decisions:
1. Missing/invalid currency -> the affected Money value is fully opaque and masked. Never default to INR. Preserve valid ISO currency.
2. No-Number scope for 1B.43 = classifier and provider serialization boundary. Upstream precision debt is tracked separately.
3. Receipt extraction's second provider call is included in boundary coverage.

Earlier approved decisions (still authoritative): Privacy OFF disables optional financial masking but mandatory security protections stay active; credentials/tokens/service-role secrets never reach a provider regardless of Privacy Mode; the privacy contract applies to all Spencare-controlled MCP provider-bound paths (third-party MCP storage/retention redesign excluded).

## B. Normative processing contract
1. **Normalize** - plain objects/arrays only; Money/Date via their `toJSON`; bigint -> exact decimal string; guard cycles and throwing getters; never invoke getters on class instances.
2. **Classify** - walk (value, schema): per-field annotation; per-element array schema; monotonic ancestor path-taint; most-restrictive union; unknown/malformed -> opaque mask. Fail closed.
3. **Mandatory-security scan** - always on, independent of Privacy Mode; detects credentials/tokens/service-role secrets by content, not annotation.
4. **Serialize** - `JSON.stringify` once; adapters receive only the final string.

Guarantees: no fail-open path; deterministic output (no clock/randomness); original domain values never mutated.

## C. Money and precision contract
- Handle Money/MoneyJSON/`{amountMinor,currency}`/Date/bigint before generic recursion.
- Exact decimal string for minor units (`MoneyJSON.amountMinorUnits`); register it (or map to `amountMinor`) as protected before classification.
- Preserve valid ISO currency; missing/invalid currency -> whole value opaque and masked.
- No implicit currency default anywhere in the classifier.
- No arithmetic in the classifier; no `Money.toString()` provider-bound form; no JS `Number` conversion in the classifier/serialization boundary.
- Regression tests above `Number.MAX_SAFE_INTEGER`.

## D. Schema and classification contract
- Annotation vocabulary + classifier + canonical policy live in `packages/domain/core` (dependency-free), re-exported by `packages/domain/application`; `apps/mcp-server` must not import `packages/ai` (`.dependency-cruiser.cjs` no-mcp-imports-ai).
- Categories: money, ratio, count, identifier, date, currency, private(text), opaque.
- Object field -> its annotation. Array element -> element schema (never parent key).
- Monotonic path-taint: a descendant can never declassify a sensitive ancestor.
- Union: evaluate all branches, most restrictive wins; discriminated unions validate the discriminator, unknown -> opaque.
- Unknown field inside a financial object -> fail closed. Unknown top-level -> only if schema-declared safe, never by name.
- Missing annotation / malformed payload / parse failure -> fail closed (mask or block), never passthrough.
- Sibling inference: object-level taint, or a `sensitiveGroup` with a reviewed non-derivability justification.
- Money-derived ratios masked under Privacy ON; only schema-declared non-financial ratios survive.

## E. Mandatory-security and Privacy Mode contract
- Mandatory security layer runs in both modes and is not annotation-only.
- Privacy ON: optional financial masking per schema sensitivity. Privacy OFF: no optional masking; mandatory protections still apply.
- Privacy resolved once per turn; retries reuse identical serialized bytes; no retry may be less protected.

## F. Provider boundary inventory (verified paths)
- `packages/ai/src/orchestrator.ts` - historical replay (`toChatMessages`), AiContext message, live tool result (the three `JSON.stringify` sites).
- `apps/mcp-server/src/tools/helpers.ts` - `runScopedTool` success envelope and error envelope (shared by stdio and remote `/api/mcp`).
- `packages/ai/src/receiptExtraction.ts` (`extractReceiptFromImage`) - direct Anthropic SDK call (second provider call; included per decision 3).
Adapters (`anthropicAdapter.ts`, `openaiAdapter.ts`, `geminiAdapter.ts`) receive serialized strings only and must remain wire-format-only.

## G. Failure and retry contract
- Cycle / throwing getter / unsupported instance / serialization error -> mask and continue, or block the provider call with a safe error; never retry raw.
- Invalid currency -> opaque.
- Unknown/malformed schema -> opaque or block.
- Secret-scanner hit -> block (never send).
- Provider error -> redacted text; classification/retryability preserved.
- Retry -> resend the exact serialized payload.

## H. Test and verification contract
Layers: pure classifier unit (mock-free), schema-contract + registry completeness, property-based, sentinel no-leak invariants, mutation, integration, real adapter boundary, MCP boundary, regression corpus. Scenarios: Money instance/spread/structuredClone/MoneyJSON, bigint, Date, cycle; comma/Indian numeric strings and non-INR text; known/unknown financial keys; normalized key above MAX_SAFE_INTEGER; nested object and per-element array path-taint; mixed array; discriminated union valid/invalid; missing annotation; malformed payload; unknown key in financial object; sibling-derivation groups; over-redaction preservation (counts, pages, ids, dates, non-financial ratios); Privacy ON/OFF differential; retry byte-equality; all three AI boundaries; MCP success+error; receipt extraction.

## Condition register (IDs traced; exact source wording lives in the reviewer sessions above)
| Reviewer | IDs | Themes | Status |
|---|---|---|---|
| AppSec | 7 conditions | total fail-closed; always-on mandatory-security + secret scanner; union/array/inheritance; output schemas + drift; branded type; text/error path; MCP scope + fix fail-open | OPEN (design adopted; implementation pending) |
| QA | 9 conditions | allowlist oracle; registry completeness; property-based + mutation; fix MCP fail-open; ratio taxonomy; real registry; leak corpus; retry byte-equality; state free-text limit | OPEN |
| Financial | F1-F11, C1-C8 | bigint/Money normalization, normalized-key registration, opaque invalid currency, Money.toString, family keys, INR defaults, upstream Number, non-plain instances, array key reuse, no Money regression test; C1-C8 contracts | OPEN |
| Backend | C1-C10 + F1-F13 | serializer at orchestrator sites; Money/bigint safety; domain-core ownership; MCP runScopedTool success+error; lossless amounts; no INR default; retry determinism; reuse envelopes; unified marker; dependency conformance; receipt extraction | OPEN |
| Code Reviewer | B1-B3, H1-H5, M1-M4 + 8 conditions | fail-open default; boundary not repo-wide; normalization order; ancestor taint; registry incomplete; sibling inference; compile-time completeness; union/opaque semantics; test architecture; retry/snapshot; design precision | OPEN |

No condition is marked implemented or verified. Conditions are consolidated into the contract above; implementation remains pending.

## S0-S8 (Backend's proposed sequence)
- S0 failing boundary fixtures (tests only).
- S1 `providerBoundary.ts` classifier/normalizer + unit tests.
- S2 canonical field policy + `satisfies` drift tests.
- S3 re-export from `domain-application`.
- S4 `serializeForProvider` + replace three orchestrator sites (byte-equality retry test).
- S5 apply in MCP `runScopedTool` success+error, privacy resolved once, fail closed.
- S6 lossless amounts at AI/MCP boundaries.
- S7 remove implicit INR at provider-bound paths.
- S8 verification (typecheck, targeted suites, conformance).
S1-S3 are behavior-neutral; S4/S5 are independent once S1-S3 land; S6/S7 are the multi-call-site steps to split per package.

## Open risks
- Condition register not yet implemented or independently verified.
- Notion record not updated from this session (no access).
- Two decisions still need product input only if scope changes: none of the three confirmed decisions; upstream precision debt tracked separately.

## Preservation
No implementation performed. Package 1B.43 not authorized. SEC-14 / R1 remain OPEN.
