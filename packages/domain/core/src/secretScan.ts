/**
 * Mandatory-security secret scanner (D4 of the SEC-14 / R1 decision memo).
 *
 * Always-on, content-based detection of credential material -- it does NOT
 * depend on field annotations or Privacy Mode (spec B.3/E: "runs in both
 * modes and is not annotation-only"). Pure, deterministic, no I/O, no
 * environment access: callers decide where to run it (the provider boundary
 * in packages/ai, the repository scan in scripts/secret-scan.mjs).
 *
 * A finding NEVER contains the matched value -- only the rule, its
 * description and a safe location -- so diagnostics can be printed or logged
 * without disclosing the secret.
 */

export type SecretSeverity = "critical" | "high";

export interface SecretRule {
  /** Stable identifier used in diagnostics, allowlists and tests. */
  id: string;
  /** Human description; never includes a value. */
  description: string;
  severity: SecretSeverity;
  /** Global regular expression matching the credential material. */
  pattern: RegExp;
  /** Optional extra check on the matched text (e.g. a JWT's role claim). */
  validate?: (match: string) => boolean;
}

/**
 * `strict` (the default, used at the provider boundary) reports every rule hit.
 * `repository` additionally skips obvious placeholders and low-entropy values --
 * practical for scanning a whole codebase, where test fixtures and env
 * indirection are everywhere. Never use `repository` for the provider boundary.
 */
export type ScanProfile = "strict" | "repository";

export interface ScanOptions {
  profile?: ScanProfile;
}

export interface SecretFinding {
  ruleId: string;
  description: string;
  severity: SecretSeverity;
  /** Offset of the match in the scanned text. */
  index: number;
  /** 1-based line and column of the match start. */
  line: number;
  column: number;
  /** Length of the match (never the value itself). */
  length: number;
}

/** Values that look like a credential slot but are placeholders. */
const PLACEHOLDER = /^(?:<[^>]*>|\$\{[^}]*\}|process\.env\.[A-Za-z0-9_.]+|env\([^)]*\)|your[-_ ].*|change[-_]?me.*|example.*|placeholder.*|dummy.*|fake.*|test[-_]?secret.*|xxx+|\*+|\.{3,}|redacted|todo)$/i;

function isPlaceholder(value: string): boolean {
  return PLACEHOLDER.test(value.trim());
}

/** base64url -> string, environment-agnostic (atob exists in Node >=16 and browsers). */
function decodeBase64Url(segment: string): string | null {
  try {
    const padded = segment.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (segment.length % 4)) % 4);
    if (typeof globalThis.atob !== "function") return null;
    return globalThis.atob(padded);
  } catch {
    return null;
  }
}

/**
 * A JWT whose payload declares the Supabase service role. The anon key is a
 * public identifier and is deliberately NOT flagged; a service-role key
 * bypasses RLS and is the highest-value secret in this product.
 */
function isServiceRoleJwt(match: string): boolean {
  const payload = decodeBase64Url(match.split(".")[1] ?? "");
  if (payload === null) return true; // cannot prove it is safe -> treat as sensitive (fail closed)
  if (!/"role"\s*:\s*"service_role"/.test(payload)) return false;
  // The Supabase CLI's local demo key ("iss":"supabase-demo") is a documented
  // local default, identical on every machine -- not a credential.
  return !/"iss"\s*:\s*"supabase-demo"/.test(payload);
}

// Segments are bounded so a long run of "eyJ-" cannot be rescanned from every
// start position (quadratic). 2048 is far above a real JWT's header/payload/
// signature segments (a Supabase service JWT is a few hundred bytes).
const JWT_SEGMENT = "[A-Za-z0-9_-]{8,1024}";
const JWT = `eyJ${JWT_SEGMENT}\\.${JWT_SEGMENT}\\.${JWT_SEGMENT}`;

/** The canonical rule set. One source of truth for every execution point. */
export const SECRET_RULES: readonly SecretRule[] = [
  {
    id: "private-key-block",
    description: "PEM/OpenSSH private key block",
    severity: "critical",
    pattern: /-----BEGIN (?:[A-Z0-9]+ )?PRIVATE KEY-----/g,
  },
  {
    id: "supabase-service-role-jwt",
    description: "JWT carrying the Supabase service role",
    severity: "critical",
    pattern: new RegExp(`\\b${JWT}`, "g"),
    validate: isServiceRoleJwt,
  },
  {
    id: "google-oauth-client-secret",
    description: "Google OAuth client secret",
    severity: "critical",
    pattern: /\bGOCSPX-[A-Za-z0-9_-]{20,}/g,
  },
  {
    id: "supabase-access-token",
    description: "Supabase personal access token",
    severity: "critical",
    pattern: /\bsbp_[a-f0-9]{20,}\b/g,
  },
  {
    id: "supabase-secret-key",
    description: "Supabase secret API key",
    severity: "critical",
    pattern: /\bsb_secret_[A-Za-z0-9_-]{16,}/g,
  },
  {
    id: "anthropic-api-key",
    description: "Anthropic API key",
    severity: "critical",
    pattern: /\bsk-ant-[A-Za-z0-9_-]{20,}/g,
  },
  {
    id: "openai-api-key",
    description: "OpenAI API key",
    severity: "critical",
    pattern: /\bsk-(?:proj-|svcacct-|admin-)?[A-Za-z0-9_-]{32,}/g,
  },
  {
    id: "google-api-key",
    description: "Google API key",
    severity: "high",
    pattern: /\bAIza[0-9A-Za-z_-]{35}\b/g,
  },
  {
    id: "github-token",
    description: "GitHub token",
    severity: "critical",
    pattern: /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{22,})\b/g,
  },
  {
    id: "slack-token",
    description: "Slack token",
    severity: "critical",
    pattern: /\bxox[abprs]-[A-Za-z0-9-]{10,}/g,
    validate: (match) => /\d/.test(match), // real tokens embed numeric ids; placeholders do not
  },
  {
    id: "aws-access-key-id",
    description: "AWS access key id",
    severity: "high",
    pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g,
  },
  {
    id: "telegram-bot-token",
    description: "Telegram bot token",
    severity: "critical",
    pattern: /\b\d{8,10}:AA[0-9A-Za-z_-]{30,}\b/g,
  },
  {
    id: "stripe-live-key",
    description: "Stripe live secret key",
    severity: "critical",
    pattern: /\b[rs]k_live_[A-Za-z0-9]{20,}\b/g,
  },
  {
    id: "resend-api-key",
    description: "Resend API key",
    severity: "critical",
    pattern: /\bre_[A-Za-z0-9]{20,}\b/g,
  },
  {
    id: "credentialed-connection-string",
    description: "Connection string with an embedded password",
    severity: "critical",
    pattern: /\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis|rediss):\/\/[^\s:/@]+:[^\s@/]{8,}@[^\s]+/g,
    validate: (match) => !/^\w+:\/\/postgres:postgres@(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?\//.test(match), // documented local default
  },
  {
    id: "assigned-credential",
    description: "Credential-like value assigned to a secret-named field",
    severity: "high",
    // key = value / "key": "value" when the key ENDS in a credential word.
    // No unbounded quantifier before the alternation: linear on adversarial
    // input (an unbounded leading class was measured to backtrack for minutes
    // on a 1 MB digit run in an early version).
    // \\? before each quote also matches JSON-escaped text (\"value\"), because
    // provider payloads are serialized JSON strings.
    pattern: /(?:secret|token|password|passwd|api[_-]?key|access[_-]?key|private[_-]?key|client[_-]?secret|webhook[_-]?secret|encryption[_-]?key|service[_-]?role)[A-Za-z0-9_.-]{0,40}\\?["']?\s*[:=]\s*\\?["']([^"'\\\s]{16,})\\?["']/gi,
    validate: (match) => {
      const value = /["']([^"'\s]{16,})["']\s*$/.exec(match)?.[1] ?? "";
      if (isPlaceholder(value)) return false;
      if (/^https?:\/\//i.test(value)) return false; // an endpoint URL is not a credential
      // Require some entropy: a letter AND (a digit or a symbol), so prose
      // such as "notifications enabled" assigned to a *token* key is not flagged.
      return /[A-Za-z]/.test(value) && /[0-9!@#$%^&*_+=:;?,.-]/.test(value);
    },
  },
];

function lineColumn(text: string, index: number): { line: number; column: number } {
  let line = 1;
  let lastLineStart = 0;
  for (let i = 0; i < index; i += 1) {
    if (text.charCodeAt(i) === 10) {
      line += 1;
      lastLineStart = i + 1;
    }
  }
  return { line, column: index - lastLineStart + 1 };
}

/**
 * Scan text for credential material. Total and deterministic: every rule is
 * applied with lastIndex reset, findings are ordered by position and never
 * include the matched value.
 */
const OBVIOUS_PLACEHOLDER = /(?:replace|placeholder|change[-_]?me|example|dummy|fake|mock|sample|do-not-use|redacted|your[-_]?(?:key|token|secret|bot)|test[-_]?(?:token|key|secret))/i;

export function scanSecretText(text: string, rules: readonly SecretRule[] = SECRET_RULES, options: ScanOptions = {}): SecretFinding[] {
  if (typeof text !== "string" || text.length === 0) return [];
  const repositoryProfile = options.profile === "repository";
  const findings: SecretFinding[] = [];
  for (const rule of rules) {
    const pattern = new RegExp(rule.pattern.source, rule.pattern.flags.includes("g") ? rule.pattern.flags : `${rule.pattern.flags}g`);
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(text)) !== null) {
      if (match[0].length === 0) {
        pattern.lastIndex += 1; // never loop on an empty match
        continue;
      }
      if (rule.validate && !rule.validate(match[0])) continue;
      if (repositoryProfile) {
        if (OBVIOUS_PLACEHOLDER.test(match[0])) continue;
        if (/\$\{/.test(match[0])) continue; // an interpolated value is not a hardcoded secret
        if (rule.id === "assigned-credential") {
          const value = /["']([^"'\s]{16,})["']\s*$/.exec(match[0])?.[1] ?? "";
          const entropy = /\d/.test(value) || (value.length >= 32 && /[a-z]/.test(value) && /[A-Z]/.test(value));
          if (!entropy) continue;
        }
      }
      const { line, column } = lineColumn(text, match.index);
      findings.push({ ruleId: rule.id, description: rule.description, severity: rule.severity, index: match.index, line, column, length: match[0].length });
    }
  }
  return findings.sort((a, b) => a.index - b.index || a.ruleId.localeCompare(b.ruleId));
}

/** True when the text contains credential material. Never returns the value. */
export function containsSecret(text: string, rules: readonly SecretRule[] = SECRET_RULES): boolean {
  return scanSecretText(text, rules).length > 0;
}

/** Stable, value-free diagnostic line, e.g. `src/x.ts:12:5 [anthropic-api-key] Anthropic API key (value hidden)`. */
export function formatSecretFinding(finding: SecretFinding, location: string): string {
  return `${location}:${finding.line}:${finding.column} [${finding.ruleId}] ${finding.description} (value hidden)`;
}
