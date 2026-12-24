# Spenmate merchant intelligence: audit and rollout

## Product identity and compatibility

- **Branding:** Spenmate is the canonical product name for new copy and task
  documentation. Spensa and Sera retain their existing identities.
- **Technical identifiers:** Preserve existing `@spencare/*` package imports,
  merchant database objects, API contracts, migration filenames and the local
  `supabase_db_spencare` test container until separately reviewed and approved.
- **Historical references:** Existing migration records, previous product
  names and prior audit evidence remain unchanged for traceability.
- **External integrations:** The existing `spencare.vercel.app` merchant-asset
  URL is an operational dependency, not a branding string. Any host or stored
  asset-reference change requires a separate, verified cutover and approval.

This identity update does not change merchant-matching acceptance criteria,
financial preservation, security boundaries or this task's scope. It does not
authorize a deployment, backfill or production database change.

## Status

This is not a completed platform-wide release. The checkpointed backfill in
`20261213000000_merchant_backfill_checkpoint.sql` is an exact-catalogue-only
building block; it does not implement AI identification or verify logos. It
must not be applied to production or scheduled until the local tests, migration
history reconciliation, catalogue review and rollout checks below pass.

## Audit findings

- Transaction writes currently depend on a database trigger and an exact
  merchant-name/alias matcher. This does not evaluate item, invoice, location,
  or other evidence, and the trigger preserves an existing identity when the
  merchant text changes.
- The previous recovery cron repeatedly selected the first 50 unresolved
  records, so unknown merchants could starve later records. Its separate
  read/resolve/write also allowed a concurrent user correction to be overwritten.
- The administrative backfill uses offset pagination over a changing result
  set, so applying updates can skip records. Its optional provider-name search
  can create and link an unverified identity. Do not use it for this rollout.
- Domain-based Logo.dev delivery, including a cached image, does not by itself
  prove an official logo or its provenance. Identity curation and logo
  verification are separate requirements. Existing paths can serve provider
  images without an explicit asset verification state.
- Historical SQL in `supabase/backfills/20261212_verified_merchant_identities.sql`
  passes normalized text rather than the original descriptor to the resolver,
  losing domain evidence. It is not suitable for the requested global repair.
- A production read-only snapshot found 527 active expense/income transactions
  across six customers: 422 lacked an identity and 98 linked transactions had
  no selected asset. These are counts at audit time, not measured error rates.
- Production has merchant-related migrations recorded under versions different
  from some local filenames, including resolver corrections. Reconcile the
  actual definitions and migration history before applying further migrations;
  do not edit previously applied migrations.

## Checkpointed backfill building block

The new worker scans a bounded UUID range with a durable checkpoint. A row lock
protects the transaction while the resolver evaluates its original merchant
descriptor and links only a unique verified catalogue match. It records the
last outcome and attempt count per transaction in a service-role-only audit
table. Each batch and its checkpoint commit atomically; unknown names do not
block later records. A completed cycle can revisit unresolved rows.

The initial implementation intentionally does not:

- assign logos or claim that provider images are verified;
- infer a merchant from a generic item name, partial token or AI response;
- overwrite any existing association, including incorrect associations;
- perform external discovery or use customers' AI credentials;
- update item-level merchant identities.

The scheduled endpoint processes at most 1,000 candidate rows per invocation.
Deploy the migration before enabling the updated endpoint. Monitor its error
count and completed cycles; daily scheduling may be too slow for a large
rollout and needs an appropriately rate-limited scheduler.

## Remaining release gates

1. Reconcile production migrations and resolver definitions with the repository;
   reproduce production schema locally without modifying applied migrations.
2. Test checkpoint recovery, concurrent edits, permissions, RLS, financial
   preservation, 100/1,000+ row histories and multiple customers against the
   production-equivalent schema. Review an aggregate dry run before any writes.
3. Replace unverified logo fallbacks with explicit provenance and verification
   states, permitted asset acquisition, safe storage and neutral fallbacks.
   Domain ownership or visual similarity alone is not proof of brand identity.
4. Design evidence-based resolution with ambiguity handling, outlet/parent and
   item-level support, user correction protection, and consistent creation/edit
   paths. Respect the existing per-user AI-key and privacy-mode policies;
   external discovery requires data-minimization and SSRF protections.
5. Validate web, mobile, MCP, receipt, PDF, SMS and import paths individually;
   a common database trigger alone does not prove that each source supplies
   suitable evidence or that its UI refreshes.
6. Establish monitoring, accuracy review, retries, error alerts, historical
   coverage metrics, a staged all-customer rollout and rollback procedures.
   Perform a canary and verify financial invariants before expanding.
7. Only after the release gates pass: deploy the tested code, run the controlled
   backfill to completion, and verify the production application and metrics.
