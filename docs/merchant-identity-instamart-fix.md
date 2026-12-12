# Automatic merchant identity and Instamart branding

## Root causes

- Instamart was absent from the shared catalogue and incorrectly appeared as a
  Swiggy Food alias.
- Exact curated names and aliases were not classified as high-confidence matches.
- Manual entry launched an unawaited identity link after saving; database
  confirmations and import writes did not use that application-only path.
- Display code guessed `merchant-id/logo_dev.png`, ignoring the catalogue's
  selected official asset and actual storage path.

## Fix

- The shared, security-invoker SQL matcher accepts only a unique exact verified
  canonical name or alias. Deliberate user-confirmed corrections take precedence.
- The transaction write trigger resolves identities atomically for manual RPCs,
  confirmation RPCs, receipts/splits, bank/CSV imports, Gmail and bulk writes.
  Existing associations, transfers and deleted records are left alone.
- Input case and explicit order/reference descriptors are normalized. Website
  hints must agree with the catalogue's verified domain or exact verified alias.
  Unknown, ambiguous and unrelated partial matches stay unresolved.
- Application resolution and recovery reuse the same SQL matcher. Batch
  resolution caches identical names and hints across invoice lines.
- Lists, detail actions and merchant search use the selected asset. Official
  artwork takes precedence over domain-provider images. Stored SVG/PNG paths
  are read rather than guessed. Failed images use the standard fallback, and
  refreshed URLs are retried.
- Instamart's exact official PNG from https://instamart.in/ is mirrored in
  `apps/web/public/merchant-logos/instamart-c343377d.png`. Its source and checksum
  are documented alongside the asset.
- Unresolved writes produce privacy-safe Postgres log entries. Unexpected
  lookup errors propagate instead of silently leaving partial success.

## Database operations

- The eight reported records were linked to one shared Instamart identity.
  A transactional before/after comparison verified preservation of every column
  except `merchant_identity_id` and the automatic `updated_at` timestamp.
- Migration: `20261212220000_automatic_merchant_identity_resolution.sql`.
- A concurrent legacy seed introduced an unused second shared Instamart row.
  `20261213000100_instamart_canonical_catalogue_guard.sql` preserves all IDs
  and associations while downgrading that duplicate's verification status.
  The official, already-linked identity remains the only curated match.
- `20261213000200_identical_curated_merchant_deduplication.sql` consolidates
  only identical seeded brands/names/verified domains, retains their verified
  aliases and all existing associations, and adds a narrow uniqueness index.
  Repeated catalogue seeds are idempotent; genuinely different domains/brands
  and private identities are never merged.
- Exact-only, null-only backfill:
  `supabase/backfills/20261212_verified_merchant_identities.sql`. It locks matched
  records, resolves distinct owner/raw-name pairs once without losing domain
  hints, and checks preservation.

## Verification

Run the rollback-only SQL regression:

```bash
node supabase/tests/run_automatic_merchant_identity.mjs
```

The runner uses only a local Docker database. Older local snapshots may need
its explicitly reported, rollback-only confirmation-audit compatibility shim;
that shim is never applied to production.

Then run `pnpm test` and `pnpm typecheck`.

Regression coverage includes verified names/aliases/case, references, exact
domains, unknown/ambiguous/unrelated names, private-owner isolation, manual
creation, proposal confirmation, import write boundaries, eight invoice splits,
backfill, official logo selection, actual SVG storage paths and image fallback.

### Verified on 12 December 2026

- Local rollback-only SQL regression passed, including the actual backfill,
  canonical duplicate guard and identical-seed uniqueness/alias retention.
- All repository type checks passed.
- Domain/core, infra, application, AI, MCP, validation and mobile tests passed.
  The full web rerun is pending after an import-test timing correction that
  waits for the enabled Continue button and asynchronous confirmation dialog.
- Production's shared resolver/trigger were already applied by a concurrent
  release; they were verified rather than reapplied.
- Both append-only catalogue guards were applied. Recognized Instamart aliases,
  case variations, order references and its verified domain resolve correctly;
  unrelated names and domains remain unresolved.
- The production raw-name-safe backfill linked 10 additional eligible records
  across five identities and passed the financial-data preservation check.
- The eight originally reported records remain linked to their official identity.

Production application/deployment and hosted-logo verification remain pending
until both the backend dependency commit and the coordinated UI commit deploy.
