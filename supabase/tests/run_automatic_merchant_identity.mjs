import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";

// Only a local Docker database, never a production connection string.
const container = process.argv[2] ?? "supabase_db_spencare";
if (!/^supabase_db_[a-zA-Z0-9_-]+$/.test(container)) {
  throw new Error("Expected a local Supabase database container name.");
}
const migration = readFileSync(new URL("../migrations/20261212220000_automatic_merchant_identity_resolution.sql", import.meta.url), "utf8");
const tests = readFileSync(new URL("./automatic_merchant_identity.sql", import.meta.url), "utf8");
const canonicalGuard = readFileSync(new URL("../migrations/20261213000100_instamart_canonical_catalogue_guard.sql", import.meta.url), "utf8");
const duplicateGuard = readFileSync(new URL("../migrations/20261213000200_identical_curated_merchant_deduplication.sql", import.meta.url), "utf8");
const backfill = readFileSync(new URL("../backfills/20261212_verified_merchant_identities.sql", import.meta.url), "utf8")
  .replace(/^BEGIN;\s*$/m, "").replace(/^COMMIT;\s*$/m, "");
const backfillChecks = `
DO $checks$
BEGIN
  IF EXISTS (
    SELECT 1 FROM merchant_backfill_test_cases c JOIN public.transactions t ON t.id=c.transaction_id
    WHERE t.merchant_identity_id IS DISTINCT FROM c.expected_merchant_id OR t.amount_minor<>c.amount_minor
  ) THEN RAISE EXCEPTION 'Backfill changed money or falsely matched an unverified domain'; END IF;
  IF (SELECT count(*) FROM public.merchants WHERE user_id IS NULL AND normalized_name='duplicate test brand' AND verification_status='curated')<>1
    OR NOT EXISTS (SELECT 1 FROM public.merchants WHERE normalized_name='duplicate test brand' AND verification_status='curated'
      AND aliases @> ARRAY['duplicate verified alias one','duplicate verified alias two'])
  THEN RAISE EXCEPTION 'Equivalent catalogue seeds were not safely consolidated'; END IF;
  INSERT INTO public.merchants(canonical_name,normalized_name,website_domain,verification_status,identity_source)
  VALUES('Duplicate Test Brand','duplicate test brand','duplicate-test.invalid','curated','seed')
  ON CONFLICT DO NOTHING;
  IF (SELECT count(*) FROM public.merchants WHERE normalized_name='duplicate test brand')<>2
  THEN RAISE EXCEPTION 'Repeated curated seeds were not idempotent'; END IF;
  RAISE NOTICE 'PASS: actual null-only backfill preserves financial data and unverified domain hints';
END;
$checks$;
`;
// Older local snapshots have a historical confirmation audit/schema mismatch.
// Adapt only its audit INSERT inside this rollback-only test transaction.
// Production migration/function bodies are not changed by this compatibility shim.
const localAuditCompatibility = `
DO $compat$
DECLARE definition text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='audit_log' AND column_name='event_type') THEN
    definition := pg_get_functiondef('public.confirm_command(uuid,uuid,public.audit_actor)'::regprocedure);
    IF position('insert into audit_log (user_id, actor, event_type, payload)' in definition) > 0 THEN
      definition := replace(definition,
        'insert into audit_log (user_id, actor, event_type, payload)',
        'insert into audit_log (user_id, actor, action, entity_type, "after")');
      definition := replace(definition,
        'values (p_user_id, p_actor, ''command_confirmed'', jsonb_build_object(',
        'values (p_user_id, p_actor, ''command_confirmed'', ''confirmation'', jsonb_build_object(');
      EXECUTE definition;
      RAISE NOTICE 'Local historical confirmation audit compatibility shim (rolled back)';
    END IF;
  END IF;
END;
$compat$;
`;
const result = spawnSync("docker", [
  "exec", "-i", container, "psql", "-X", "-U", "postgres", "-d", "postgres", "-v", "ON_ERROR_STOP=1",
], { input: `BEGIN;\n${migration}\n${localAuditCompatibility}\n${tests}\n${canonicalGuard}\n${duplicateGuard}\n${backfill}\n${backfillChecks}\nROLLBACK;\n`, encoding: "utf8" });
process.stdout.write(result.stdout ?? "");
process.stderr.write(result.stderr ?? "");
if (result.error) throw result.error;
process.exit(result.status ?? 1);
