# Secret scanning (D4 mandatory-security control)

Status: implemented in the working tree; independent review pending. D4 is one part of
SEC-14 / R1. SEC-14 / R1 is not closed by this document.

## Policy

Credential material must never reach an external AI provider, and must not be committed to
this repository. The scan is always on: it is independent of Privacy Mode and of field
annotations, and it inspects content, not schema.

Source of the requirement: the Product Manager decision memo (D4), OpenChamber session
`ses_d717ee638ffe1Utmh0zmNdvdx6`, restating the approved SEC-14/R1 specification
(`docs/security/sec-14-r1-provider-boundary-spec.md`, sections B.3 and E).

## One rule set, two profiles

The rules live in `packages/domain/core/src/secretScan.ts` and are the single definition of
credential material.

| Profile | Used by | Behaviour |
| --- | --- | --- |
| `strict` (default) | the provider boundary in `packages/ai/src/orchestrator.ts` | every rule hit blocks the provider call, in both privacy modes |
| `repository` | `apps/web/scripts/secret-scan.mjs` | additionally skips obvious placeholders, interpolated values and low-entropy assignments, because a whole codebase contains many test fixtures |

The provider boundary is never scanned with the `repository` profile.

Also scanned (same rule set, no second scanner):
- `receiptExtraction`'s direct Anthropic call: the prompt and the decoded document bytes are
  scanned before the SDK call; a hit throws `ReceiptExtractionBlockedError` (route: 422, safe
  message). Raster pixel data is opaque to a text scanner, and so are compressed PDF streams (most PDFs compress their text layer) - documented limitations, not silent passes.
- MCP tool envelopes (`apps/mcp-server/src/tools/helpers.ts`, shared by stdio and remote `/api/mcp`):
  every success and error envelope is scanned before it crosses to the MCP client; a hit is
  replaced by a fixed `SECRET_BLOCKED` envelope with no payload content.

Both are unconditional (neither path has a Privacy Mode switch).

## Detected categories

- Private key blocks (PEM/OpenSSH).
- Supabase service-role JWTs (the local CLI demo key, `iss: supabase-demo`, is excluded) and
  `sb_secret_` keys.
- Anthropic, OpenAI, Google, GitHub, Slack, Stripe (live), Resend and Telegram credentials.
- AWS access key ids.
- Connection strings with an embedded password (local `postgres:postgres` defaults excluded).
- Credential-like values assigned to secret-named fields (`*_SECRET`, `*_TOKEN`, `*PASSWORD`,
  `*_API_KEY`, `*_SERVICE_ROLE`, ...).

Each rule has positive and negative tests in `packages/domain/core/src/secretScan.test.ts`.

## Execution points

| Point | Command | Enforcement |
| --- | --- | --- |
| Provider boundary | built in: before every provider call made by the Spensa orchestrator (`packages/ai/src/orchestrator.ts`) | a hit blocks the call and returns a safe error; the value is never sent or logged |
| Local / pre-commit | `pnpm secret:scan` (hook in `.githooks/pre-commit`) | exit 1 on a finding, exit 2 on any scanner error |
| CI | `.github/workflows/secret-scan.yml` on every pull request and push to `main` | a non-zero exit fails the job |

Enable the hook once per clone:

```bash
git config core.hooksPath .githooks
```

The hook is a convenience gate and is bypassable (`git commit --no-verify`, or overriding
`core.hooksPath`). CI is the authoritative gate. The hook scans the working tree, not the index,
and builds `domain-core` first so it never runs on a stale rule set.

Requiring the CI check before merge (branch protection) is a repository setting and therefore
an owner action; this repository's files cannot configure it.

## Fail-closed behaviour

- Exit 0 only when every finding is either absent or explicitly allowlisted.
- Exit 1 when at least one finding is not allowlisted.
- Exit 2 when the scan cannot complete safely: invalid arguments, unreadable file, invalid or
  expired allowlist.
- There is no bypass flag. `--root` and `--allowlist` only choose what is scanned.

## Diagnostics

Findings print `file:line:column [ruleId] description (value hidden)`. Matched values are never
printed, logged or stored in findings.

## Exceptions

`.secret-scan-allowlist.json` holds narrow entries: exact path + exact rule id + a reason of at
least 10 characters, with an optional `expires` date after which the scanner fails. There are no
directory-wide exclusions. Every entry is reviewed with the file it covers.

## Limitations

- Git history is not scanned; the scan covers tracked and untracked (non-ignored) working-tree
  files. Scanning every historical blob is a separate, slower mode, and a credential that was
  ever committed must be rotated regardless.
- Files larger than 1 MiB and binary files are skipped.
- Detection is pattern-based. A credential in an unrecognised format can be missed, which is why
  the provider boundary also redacts by field and why this control complements, rather than
  replaces, key rotation and least privilege.
