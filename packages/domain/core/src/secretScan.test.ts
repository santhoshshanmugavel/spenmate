import { describe, expect, it } from "vitest";
import { SECRET_RULES, containsSecret, formatSecretFinding, scanSecretText } from "./secretScan.js";

// Synthetic credentials are built by concatenation so this file itself never
// contains a value that the scanner (or any other scanner) would flag.
const fill = (prefix: string, n = 32) => prefix + "A1b2C3d4E5".repeat(n);

function jwt(payload: Record<string, unknown>): string {
  const b64 = (s: string) => btoa(s).replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
  return `${b64(JSON.stringify({ alg: "HS256", typ: "JWT" }))}.${b64(JSON.stringify(payload))}.${"s".repeat(24)}`;
}

describe("scanSecretText -- one positive and one negative per rule family", () => {
  it.each([
    ["private-key-block", ["-----BEGIN ", "RSA PRIVATE KEY-----"].join("")],
    ["supabase-secret-key", ["sb", "_secret_", fill("x")].join("")],
    ["supabase-access-token", ["sb", "p_", "0123456789abcdef0123456789abcdef01234567"].join("")],
    ["google-oauth-client-secret", ["GOC", "SPX-", fill("x")].join("")],
    ["anthropic-api-key", ["sk", "-ant-", fill("api")].join("")],
    ["openai-api-key", ["sk", "-proj-", fill("api")].join("")],
    ["google-api-key", ["AI", "za", "A".repeat(35)].join("")],
    ["github-token", ["gh", "p_", fill("abc")].join("")],
    ["slack-token", ["xo", "xb-", "1234567890-abcdefghij"].join("")],
    ["aws-access-key-id", ["AK", "IA", "IOSFODNN7EXAMPLE"].join("")],
    ["telegram-bot-token", ["123456789", ":AA", fill("Hh")].join("")],
    ["stripe-live-key", ["sk", "_live_", fill("key")].join("")],
    ["resend-api-key", ["re", "_", fill("key")].join("")],
    ["credentialed-connection-string", ["postgres", "ql://app:", "hunter2hunter2", "@db.example.com:5432/app"].join("")],
    ["supabase-service-role-jwt", jwt({ role: "service_role", iss: "supabase" })],
    ["assigned-credential", `TELEGRAM_WEBHOOK_SECRET = "${fill("wh")}"`],
  ])("detects %s", (ruleId, text) => {
    const findings = scanSecretText(text);
    expect(findings.map((f) => f.ruleId)).toContain(ruleId);
  });

  it.each([
    ["a UUID", "9f1c2d3e-0000-4000-8000-000000000001"],
    ["an ISO date", "2026-12-19T10:00:00.000Z"],
    ["a plain sentence", "You spent some money on groceries and 3 bills are due."],
    ["an anon Supabase JWT", jwt({ role: "anon" })],
    ["a placeholder assignment", `SUPABASE_SERVICE_ROLE_KEY = "${"<your-service-role-key>"}"`],
    ["an env indirection", "OPENAI_API_KEY=process.env.OPENAI_API_KEY"],
    ["a changeme placeholder", `API_TOKEN = "${"changeme-please-123456"}"`],
    ["a prose value under a token-ish key", `notification_token : "${"notifications enabled"}"`],
  ])("does not flag %s", (_name, text) => {
    expect(scanSecretText(text)).toEqual([]);
  });

  it("never includes the matched value in a finding, and formats a safe diagnostic", () => {
    const secret = fill("sk-ant-");
    const [finding] = scanSecretText(`key: ${secret}`);
    expect(finding).toBeDefined();
    expect(JSON.stringify(finding)).not.toContain(secret);
    expect(JSON.stringify(finding)).not.toContain(secret.slice(10));
    const line = formatSecretFinding(finding!, "src/x.ts");
    expect(line).toContain("src/x.ts:1:");
    expect(line).toContain("[anthropic-api-key]");
    expect(line).toContain("value hidden");
    expect(line).not.toContain(secret.slice(10));
  });

  it("reports 1-based positions in multiline text", () => {
    const text = `clean line one\nanother clean line\nleak ${fill("sk-ant-")} here`;
    const [finding] = scanSecretText(text);
    expect(finding!.line).toBe(3);
    expect(finding!.column).toBe(6);
  });

  it("is deterministic and total (repeated calls, empty and huge inputs)", () => {
    const text = `a ${fill("sk-ant-")} b ${fill("sb_secret_")}`;
    expect(scanSecretText(text)).toEqual(scanSecretText(text));
    expect(scanSecretText("")).toEqual([]);
    expect(() => scanSecretText("x".repeat(1_000_000))).not.toThrow();
  });

  it("containsSecret is a boolean view of the same scan", () => {
    expect(containsSecret(fill("sk-ant-"))).toBe(true);
    expect(containsSecret("nothing to see")).toBe(false);
  });

  it("scans an adversarial JWT-shaped run in linear time (bounded segments)", () => {
    const started = Date.now();
    scanSecretText("eyJ-".repeat(8192)); // 32 KB
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it("every rule has a unique id and a global pattern", () => {
    const ids = SECRET_RULES.map((r) => r.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const rule of SECRET_RULES) expect(rule.pattern.flags, rule.id).toContain("g");
  });

  it("detects an assigned credential inside JSON-escaped text (provider payloads are JSON strings)", () => {
    const payload = JSON.stringify({ API_TOKEN: fill("tok"), note: "keep" });
    expect(scanSecretText(payload).map((f) => f.ruleId)).toContain("assigned-credential");
    expect(scanSecretText(payload).find((f) => f.ruleId === "assigned-credential")!.index).toBeLessThan(payload.indexOf("keep"));
  });

  it("does not mutate a caller-supplied rule's lastIndex", () => {
    const rule = SECRET_RULES.find((r) => r.id === "anthropic-api-key")!;
    rule.pattern.lastIndex = 0;
    scanSecretText(`x ${fill("sk-ant-")} y`, [rule]);
    expect(rule.pattern.lastIndex).toBe(0);
  });
});

describe("scan profiles -- strict at the provider boundary, pragmatic for the repository", () => {
  const placeholderKey = ["sk", "-ant-", "test-placeholder-value-123456"].join("");
  const interpolated = `API_TOKEN = "${"${DEPLOY_TOKEN}"}"`;
  const localDemoJwt = jwt({ role: "service_role", iss: "supabase-demo" });

  it("strict (default) reports placeholder-looking credentials", () => {
    expect(scanSecretText(placeholderKey).map((f) => f.ruleId)).toContain("anthropic-api-key");
  });

  it("repository profile skips obvious placeholders and interpolated values", () => {
    expect(scanSecretText(placeholderKey, SECRET_RULES, { profile: "repository" })).toEqual([]);
    expect(scanSecretText(interpolated, SECRET_RULES, { profile: "repository" })).toEqual([]);
    expect(scanSecretText(`API_TOKEN = "${fill("tok")}"`, SECRET_RULES, { profile: "repository" }).length).toBeGreaterThan(0);
  });

  it("never flags the well-known local Supabase demo service key in either profile", () => {
    expect(scanSecretText(localDemoJwt)).toEqual([]);
    expect(scanSecretText(localDemoJwt, SECRET_RULES, { profile: "repository" })).toEqual([]);
  });

  it("does not flag a URL assigned to a token-named field", () => {
    expect(scanSecretText(`GOOGLE_TOKEN_ENDPOINT = "${"https://oauth2.googleapis.com/token"}"`)).toEqual([]);
  });
});
