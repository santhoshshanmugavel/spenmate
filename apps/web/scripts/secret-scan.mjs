#!/usr/bin/env node
/**
 * Repository secret scanner (D4 execution points: local command + CI).
 *
 * Reuses the canonical rule set from @spencare/domain-core -- the same rules
 * the provider boundary applies -- so there is exactly one definition of what
 * counts as a credential.
 *
 * Usage: node scripts/secret-scan.mjs [--root <dir>] [--allowlist <file>]
 *
 * Exit codes (fail closed):
 *   0  no unsuppressed findings
 *   1  at least one finding
 *   2  the scan could not complete safely (bad arguments, unreadable file,
 *      invalid or expired allowlist, ...) -- never treated as success
 *
 * Diagnostics never include the matched value: only file:line:column, the
 * rule id and its description.
 */
import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { formatSecretFinding, scanSecretText } from "@spencare/domain-core";

const MAX_FILE_BYTES = 1024 * 1024;
const SKIP_DIRS = new Set(["node_modules", ".git", "dist", ".next", "coverage", ".turbo", ".vercel"]);
const ALLOWLIST_FILE = ".secret-scan-allowlist.json";

function fail(message) {
  console.error(`secret-scan: ${message}`);
  process.exit(2);
}

function parseArgs(argv) {
  const options = { root: process.cwd(), allowlist: null };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--root" || arg === "--allowlist") {
      const value = argv[i + 1];
      if (!value) fail(`${arg} needs a value`);
      if (arg === "--root") options.root = path.resolve(value);
      else options.allowlist = path.resolve(value);
      i += 1;
    } else if (arg === "--help" || arg === "-h") {
      console.log("Usage: node scripts/secret-scan.mjs [--root <dir>] [--allowlist <file>]");
      process.exit(0);
    } else {
      fail(`unknown argument: ${arg}`);
    }
  }
  return options;
}

function listViaGit(root) {
  try {
    const out = execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], {
      cwd: root,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      maxBuffer: 64 * 1024 * 1024,
    });
    return out.split("\0").filter((entry) => entry.length > 0);
  } catch {
    return null; // not a git work tree -- fall back to walking
  }
}

function walk(root, dir = "") {
  const found = [];
  const abs = path.join(root, dir);
  for (const entry of readdirSync(abs, { withFileTypes: true })) {
    const rel = dir ? path.posix.join(dir, entry.name) : entry.name;
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) found.push(...walk(root, rel));
    } else if (entry.isFile()) {
      found.push(rel);
    }
  }
  return found;
}

function loadAllowlist(file) {
  if (!existsSync(file)) return [];
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    fail(`allowlist is not valid JSON (${file})`);
  }
  if (!Array.isArray(parsed)) fail("allowlist must be a JSON array");
  const today = new Date().toISOString().slice(0, 10);
  return parsed.map((entry, index) => {
    const at = `allowlist entry ${index}`;
    if (!entry || typeof entry !== "object") fail(`${at}: not an object`);
    if (typeof entry.path !== "string" || entry.path.length === 0) fail(`${at}: missing path`);
    if (typeof entry.ruleId !== "string" || entry.ruleId.length === 0) fail(`${at}: missing ruleId`);
    if (typeof entry.reason !== "string" || entry.reason.trim().length < 10) fail(`${at}: a reason (10+ chars) is required`);
    if (entry.expires !== undefined) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(entry.expires)) fail(`${at}: expires must be YYYY-MM-DD`);
      if (entry.expires < today) fail(`${at}: expired on ${entry.expires} -- remove it or renew it with a reason`);
    }
    return { path: entry.path.replace(/\\/g, "/"), ruleId: entry.ruleId, reason: entry.reason, expires: entry.expires };
  });
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  if (!existsSync(options.root)) fail(`root does not exist: ${options.root}`);
  const allowlistFile = options.allowlist ?? path.join(options.root, ALLOWLIST_FILE);
  const allowlist = loadAllowlist(allowlistFile);

  const files = listViaGit(options.root) ?? walk(options.root);
  const findings = [];
  let scanned = 0;
  let skipped = 0;

  for (const rel of [...files].sort()) {
    const abs = path.join(options.root, rel);
    let stat;
    try {
      stat = lstatSync(abs);
    } catch {
      continue; // listed by git but gone from the working tree
    }
    if (!stat.isFile() || stat.size === 0 || stat.size > MAX_FILE_BYTES) {
      skipped += 1;
      continue;
    }
    let buffer;
    try {
      buffer = readFileSync(abs);
    } catch {
      fail(`cannot read ${rel} -- refusing to report success on a partial scan`);
    }
    if (buffer.subarray(0, 8192).includes(0)) {
      skipped += 1; // binary
      continue;
    }
    scanned += 1;
    const text = buffer.toString("utf8");
    for (const finding of scanSecretText(text, undefined, { profile: "repository" })) findings.push({ file: rel, finding });
  }

  const suppressed = [];
  const reported = [];
  for (const entry of findings) {
    const allowed = allowlist.find((a) => a.path === entry.file && a.ruleId === entry.finding.ruleId);
    if (allowed) suppressed.push({ ...entry, allowed });
    else reported.push(entry);
  }

  for (const entry of reported) {
    console.error(formatSecretFinding(entry.finding, entry.file));
  }
  if (suppressed.length > 0) {
    console.error(`secret-scan: ${suppressed.length} finding(s) suppressed by allowlist -- review them regularly`);
  }
  console.error(`secret-scan: ${reported.length} finding(s), ${suppressed.length} suppressed, ${scanned} file(s) scanned, ${skipped} skipped`);

  if (reported.length > 0) {
    console.error("secret-scan: remove the credential from the file (and rotate it if it was real), then re-run.");
    process.exit(1);
  }
}

try {
  main();
} catch (error) {
  fail(error instanceof Error ? error.message : String(error));
}
