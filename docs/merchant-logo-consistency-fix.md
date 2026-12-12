# Merchant logo consistency

## Root cause

The transaction list and cash-flow dashboard resolve merchant displays through
`buildMerchantById`, including historical rows without `merchant_identity_id`.
The detail drawer ignored that display and fetched only linked identities.
Its separate asset lookup also assumed the `logo_dev` provider rather than the
catalogue's selected asset. Historical unlinked transactions therefore showed
a category icon while their list rows showed a merchant logo.

## Shared fix

- List, search results, and dashboard pass their exact `MerchantDisplay` to the
  detail drawer. Editing receives that same logo.
- Standalone detail entry points resolve the authenticated user's transaction
  by transaction ID through `buildMerchantById`, including historical rows.
  Transaction ownership and soft-delete filtering precede asset resolution.
- The shared display resolver reads selected asset IDs and actual storage paths,
  prefers approved assets, and batches signed URLs. Merchant autocomplete/search
  uses this same asset pipeline.
- Historical raw names resolve by normalized exact names or catalogue aliases.
  Explicit merchant IDs take precedence over payment/title text. Ambiguous
  aliases and unrelated website domains are not guessed.
- Named merchants use a normalized, category-independent Store fallback.
  Category icons remain available when no merchant information exists.
- Editing binds a selected logo to its merchant ID: selecting a merchant with
  no logo cannot inherit the previous merchant's image. Unlinked historical
  merchants get a preview without silently changing their identity.
- Pending responses cannot overwrite a different transaction's display.
  Failed images can retry when a refreshed logo URL arrives.

No transaction/account/amount/date/category changes or database backfill are
required for the display correction. Historical rows benefit on their next
read, for any authenticated user. Catalogue enrichment and durable merchant
identity backfill are coordinated as a separate backend release.

## Automated coverage

Regression cases cover expense and income list-to-detail/reopen, server search,
dashboard-to-detail, historical detail-to-edit, standalone detail resolution,
late responses, exact aliases/casing, ambiguous aliases, multiple account/date
fixtures, shared merchants for existing/future users, unauthorized/deleted
transactions, selected asset ownership, actual storage paths, image failures,
consistent fallbacks, sizing, and existing accessibility checks.

## Verification status

Focused ESLint: passed with only the existing `next/no-img-element` warning for
external merchant images. Repository typecheck passed all 14 tasks. Tests passed
in every package: other packages through `pnpm test --filter=!@spencare/web`,
and all 135 web files / 1,506 tests through
`pnpm --filter @spencare/web exec vitest run --maxWorkers=2 --testTimeout=15000`.
Reduced web concurrency avoids machine-pressure timeouts without skipping tests.
Two existing test fixtures were corrected to the current paginated search API
and multiple Clear-filter buttons; no unrelated production behavior was changed.

The repository-wide conformance command is not green: it reports existing
server-action/import boundary violations, a billing-service cycle, and an AI
SDK placement violation. Rules were not relaxed for this release.
Production deployment verification is pending the push.

Real authenticated production refresh/sign-out/sign-in, multiple real-user
accounts, mobile viewport/dark-mode screenshots, and native apps have not been
manually verified. Text-only CSV exports/notifications do not contain image
avatars; this fix does not invent image support for those formats.
