import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";

const container = process.argv[2] ?? "supabase_db_spencare";
if (!/^supabase_db_[a-zA-Z0-9_-]+$/.test(container)) {
  throw new Error("Expected a local Supabase database container name.");
}
const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
const result = spawnSync("docker", [
  "exec", "-i", container, "psql", "-X", "-U", "postgres", "-d", "postgres", "-v", "ON_ERROR_STOP=1",
], {
  input: `BEGIN;\n${read("../migrations/20261212220000_automatic_merchant_identity_resolution.sql")}\n${read("../migrations/20261213000000_merchant_backfill_checkpoint.sql")}\n${read("./merchant_backfill_checkpoint.sql")}\nROLLBACK;\n`,
  encoding: "utf8",
});
process.stdout.write(result.stdout ?? "");
process.stderr.write(result.stderr ?? "");
if (result.error) throw result.error;
process.exit(result.status ?? 1);
