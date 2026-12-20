/**
 * Integration tests for the repository secret scanner (D4 execution point).
 * Each test spawns the REAL CLI entrypoint against a temporary directory and
 * asserts on its exit code and its (value-free) diagnostics.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const CLI = path.resolve(import.meta.dirname, "secret-scan.mjs");
const roots: string[] = [];

function tempRoot(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "secret-scan-"));
  roots.push(dir);
  return dir;
}

function write(root: string, rel: string, content: string | Buffer): void {
  const file = path.join(root, rel);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, content);
}

function run(args: string[]): { status: number; stderr: string; stdout: string } {
  const result = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8" });
  return { status: result.status ?? -1, stderr: result.stderr ?? "", stdout: result.stdout ?? "" };
}

// Synthetic credential, assembled at runtime so this file contains no literal secret.
const SECRET = ["sk", "-ant-", "A1b2C3d4E5".repeat(4)].join("");

afterEach(() => {
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("secret-scan CLI", () => {
  it("exits 0 on a clean tree", () => {
    const root = tempRoot();
    write(root, "src/clean.ts", "export const hello = 'world';\n");
    const result = run(["--root", root]);
    expect(result.status).toBe(0);
    expect(result.stderr).toContain("0 finding(s)");
  });

  it("exits 1 on a finding and never echoes the secret", () => {
    const root = tempRoot();
    write(root, "src/leak.ts", `const note = "provider ${SECRET}";\n`);
    const result = run(["--root", root]);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("src/leak.ts:1:");
    expect(result.stderr).toContain("[anthropic-api-key]");
    expect(result.stderr).toContain("value hidden");
    expect(result.stderr).not.toContain(SECRET);
    expect(result.stderr).not.toContain(SECRET.slice(10));
    expect(result.stdout).not.toContain(SECRET);
  });

  it("suppresses exactly an allowlisted path+rule and keeps the count visible", () => {
    const root = tempRoot();
    const supabaseSecret = ["sb", "_secret_", "A1b2C3d4E5".repeat(3)].join("");
    write(root, "src/leak.ts", `const x = "${supabaseSecret}";\n`);
    write(root, "allow.json", JSON.stringify([{ path: "src/leak.ts", ruleId: "supabase-secret-key", reason: "synthetic fixture in a unit test" }]));
    const suppressed = run(["--root", root, "--allowlist", path.join(root, "allow.json")]);
    expect(suppressed.status).toBe(0);
    expect(suppressed.stderr).toContain("1 suppressed");

    // A different rule id at the same path is NOT suppressed.
    write(root, "allow.json", JSON.stringify([{ path: "src/leak.ts", ruleId: "private-key-block", reason: "synthetic fixture in a unit test" }]));
    expect(run(["--root", root, "--allowlist", path.join(root, "allow.json")]).status).toBe(1);
  });

  it("fails closed (exit 2) on invalid or expired allowlists", () => {
    const root = tempRoot();
    write(root, "allow.json", "{ not json");
    expect(run(["--root", root, "--allowlist", path.join(root, "allow.json")]).status).toBe(2);

    write(root, "allow.json", JSON.stringify([{ path: "a.ts", ruleId: "x", reason: "no expiry but a reason", expires: "2000-01-01" }]));
    const expired = run(["--root", root, "--allowlist", path.join(root, "allow.json")]);
    expect(expired.status).toBe(2);
    expect(expired.stderr).toContain("expired");

    write(root, "allow.json", JSON.stringify([{ path: "a.ts", ruleId: "x" }]));
    expect(run(["--root", root, "--allowlist", path.join(root, "allow.json")]).status).toBe(2);
  });

  it("fails closed (exit 2) on a missing root or unknown argument", () => {
    expect(run(["--root", path.join(tempRoot(), "does-not-exist")]).status).toBe(2);
    expect(run(["--bogus"]).status).toBe(2);
  });

  it("fails closed (exit 2) when a file cannot be read", () => {
    const root = tempRoot();
    write(root, "locked.ts", "const x = 1;\n");
    chmodSync(path.join(root, "locked.ts"), 0o000);
    const result = run(["--root", root]);
    chmodSync(path.join(root, "locked.ts"), 0o600);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("cannot read");
  });

  it("skips binary and oversized files without failing", () => {
    const root = tempRoot();
    write(root, "image.bin", Buffer.from([0, 1, 2, 3, 0, 255]));
    write(root, "big.txt", "x".repeat(1024 * 1024 + 1));
    write(root, "nested/node_modules/ignored.ts", `const k = "${SECRET}";\n`);
    const result = run(["--root", root]);
    expect(result.status).toBe(0);
    expect(result.stderr).toContain("skipped");
  });

  it("scans files listed by git (tracked and untracked), respecting .gitignore", () => {
    const root = tempRoot();
    write(root, ".gitignore", "ignored.ts\n");
    write(root, "tracked-clean.ts", "const ok = 1;\n");
    write(root, "ignored.ts", `const k = "${SECRET}";\n`);
    execFileSync("git", ["init", "-q"], { cwd: root });
    execFileSync("git", ["add", "tracked-clean.ts", ".gitignore"], { cwd: root });
    expect(run(["--root", root]).status).toBe(0); // ignored file is not scanned

    write(root, "untracked-leak.ts", `const k = "${SECRET}";\n`);
    const result = run(["--root", root]);
    expect(result.status).toBe(1); // untracked, non-ignored files are scanned
    expect(result.stderr).toContain("untracked-leak.ts");
  });
});
