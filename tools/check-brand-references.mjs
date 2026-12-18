#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Brand-reference guard.
 *
 * Scans tracked text files for the capitalized display name "Spencare" and
 * requires every occurrence to match an auditable rule in
 * tools/brand-reference-allowlist.json. Lowercase technical identifiers are
 * documented in that file's retainedIdentifiers and are intentionally not
 * flagged. A new customer-facing "Spencare" string in code will not match the
 * source-comment rule and therefore fails the check.
 *
 * Usage:
 *   node tools/check-brand-references.mjs             # scan tracked files
 *   node tools/check-brand-references.mjs --paths a b # scan specific files
 *   node tools/check-brand-references.mjs --list-rules
 */

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "..");
const allowlist = JSON.parse(readFileSync(resolve(here, "brand-reference-allowlist.json"), "utf8"));
const { token } = allowlist.scan;
const tokenPattern = new RegExp(`\\b${token}\\b`, "g");

const TEXT_EXTENSIONS = new Set([
  "ts", "tsx", "js", "mjs", "cjs", "json", "md", "sql", "sh", "toml",
  "kt", "kts", "java", "gradle", "xml", "css", "html", "example", "yaml", "yml", "py",
]);

const isCommentLine = (line) => /^\s*(\/\/|\/\*|\*|<!--|--|#)/.test(line);

function classify(file, line) {
  for (const rule of allowlist.rules) {
    if (!new RegExp(rule.pathPattern).test(file)) continue;
    if (rule.lineKind === "comment" && !isCommentLine(line)) continue;
    if (rule.linePattern && !new RegExp(rule.linePattern).test(line)) continue;
    return rule;
  }
  return null;
}

function trackedFiles() {
  const out = execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], {
    cwd: repoRoot,
    encoding: "utf8",
  });
  return out.split("\0").filter(Boolean);
}

function filesFromArgs() {
  const index = process.argv.indexOf("--paths");
  if (index === -1) return null;
  return process.argv.slice(index + 1).map((p) => relative(repoRoot, resolve(process.cwd(), p)));
}

if (process.argv.includes("--list-rules")) {
  console.log(`Token: ${token} (${allowlist.scan.caseSensitive ? "case-sensitive" : "case-insensitive"})`);
  console.log("\nRetained identifiers:");
  for (const id of allowlist.retainedIdentifiers) {
    console.log(`- [${id.category}] ${id.value} (${id.deferred ? "deferred" : "owner review"})`);
  }
  console.log("\nDisplay-name rules:");
  for (const rule of allowlist.rules) {
    console.log(`- ${rule.id}: ${rule.pathPattern}${rule.lineKind ? ` (${rule.lineKind})` : ""} -> ${rule.category}`);
  }
  process.exit(0);
}

const files = filesFromArgs() ?? trackedFiles();
const counts = new Map();
const unclassified = [];
let total = 0;
let scanned = 0;

for (const file of files) {
  const extension = file.split(".").pop() ?? "";
  if (!TEXT_EXTENSIONS.has(extension)) continue;
  let content;
  try {
    content = readFileSync(resolve(repoRoot, file), "utf8");
  } catch {
    continue;
  }
  if (content.includes("\0")) continue;
  scanned += 1;
  content.split("\n").forEach((line, index) => {
    const matches = line.match(tokenPattern);
    if (!matches) return;
    total += matches.length;
    const rule = classify(file, line);
    if (!rule) {
      unclassified.push({ file, line: index + 1, text: line.trim().slice(0, 160) });
      return;
    }
    counts.set(rule.category, (counts.get(rule.category) ?? 0) + matches.length);
  });
}

console.log(`Brand reference scan: token "${token}", ${scanned} text files, ${total} references`);
for (const [category, count] of [...counts.entries()].sort((a, b) => b[1] - a[1])) {
  console.log(`  ${category}: ${count}`);
}
if (unclassified.length > 0) {
  console.error(`\nUNCLASSIFIED references: ${unclassified.length}`);
  for (const item of unclassified) {
    console.error(`  ${item.file}:${item.line}: ${item.text}`);
  }
  console.error("\nAdd an auditable rule to tools/brand-reference-allowlist.json or rename the reference.");
  process.exit(1);
}
console.log("  unclassified: 0");
