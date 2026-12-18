import { describe, expect, it } from "vitest";
import {
  classifyAndSanitize,
  MASKED_AMOUNT,
  MASKED_CIRCULAR_REFERENCE,
  MASKED_PII,
  MASKED_UNSUPPORTED_TYPE,
  MASKED_VALUE,
  type BoundaryFinding,
  type ProviderBoundaryPolicy,
  type ProviderBoundaryResult,
} from "./providerBoundary.js";

function classify(value: unknown, policy?: ProviderBoundaryPolicy): ProviderBoundaryResult {
  return classifyAndSanitize(value, policy);
}

function codes(result: ProviderBoundaryResult): string[] {
  return result.findings.map((finding) => finding.code);
}

function findingPaths(result: ProviderBoundaryResult): string[] {
  return result.findings.map((finding) => finding.path);
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object") {
    for (const key of Object.keys(value)) {
      deepFreeze((value as Record<string, unknown>)[key]);
    }
    Object.freeze(value);
  }
  return value;
}

describe("currency classification", () => {
  it.each([
    ["₹12,500.50"],
    ["INR 1,25,000"],
    ["$1,250.00"],
    ["€2.450,75"],
    ["USD 12,000"],
    ["GBP 350.25"],
    ["12,000 USD"],
    ["(₹500)"],
    ["-$500"],
    ["₹ 12,500"],
  ])("masks %s as one fixed token", (text) => {
    const result = classify(text);
    expect(result.action).toBe("mask");
    expect(result.safeValue).toBe(MASKED_AMOUNT);
    expect(result.findings).toEqual([
      { code: "currency_amount", path: "$", category: "currency", severity: "medium" },
    ]);
  });

  it.each([
    ["₹ 1 250 000"],
    ["INR 12 34 567"],
    ["1 250 000 ₹"],
    ["₹ 1\u202F250\u202F000"],
    ["CHF 1,250.00"],
    ["AUD 10"],
    ["AED 100"],
    ["₩12,000"],
    ["＄1,250.00"],
    ["₹ १२,५००"],
  ])("masks the entire span of %s (no raw fragments)", (text) => {
    const result = classify(text);
    expect(result.action).toBe("mask");
    expect(result.safeValue).toBe(MASKED_AMOUNT);
  });

  it("masks a between-range as a single span", () => {
    const result = classify("between ₹5,000 and ₹8,000");
    expect(result.action).toBe("mask");
    expect(result.safeValue).toBe(MASKED_AMOUNT);
    expect(codes(result)).toEqual(["currency_amount"]);
  });

  it("masks a dash range as a single span", () => {
    expect(classify("₹5,000-₹8,000").safeValue).toBe(MASKED_AMOUNT);
    expect(classify("$5-$8").safeValue).toBe(MASKED_AMOUNT);
  });

  it("masks approximately-qualified amounts including the qualifier", () => {
    expect(classify("approximately $900").safeValue).toBe(MASKED_AMOUNT);
    expect(classify("~€40").safeValue).toBe(MASKED_AMOUNT);
  });

  it("honours the preferredCurrency marker", () => {
    expect(classify("XOF 25.00").action).toBe("allow");
    const result = classify("XOF 25.00", { preferredCurrency: "XOF" });
    expect(result.action).toBe("mask");
    expect(result.safeValue).toBe(MASKED_AMOUNT);
  });

  it("masks amounts embedded in prose and keeps the surrounding text", () => {
    const result = classify("Paid ₹500 for lunch");
    expect(result.safeValue).toBe("Paid [MASKED_AMOUNT] for lunch");
  });

  it("does not bind a currency marker to a preceding year and leak the amount", () => {
    const result = classify("2024-2025 ₹500");
    expect(result.safeValue).toContain(MASKED_AMOUNT);
    expect(result.safeValue).not.toContain("500");
  });

  it.each([["12000"], ["1,25,000"], ["350.25"], ["42"], ["2024"]])(
    "does not treat the bare number %s as financial",
    (text) => {
      const result = classify(text);
      expect(result.action).toBe("allow");
      expect(result.safeValue).toBe(text);
    },
  );
});

describe("PII classification", () => {
  it.each([
    ["user@example.com", "pii_email"],
    ["first.last+tag@sub.example.co.in", "pii_email"],
    ["+91 98765 43210", "pii_phone"],
    ["+1 (555) 123-4567", "pii_phone"],
    ["123-456-7890", "pii_phone"],
    ["4111 1111 1111 1111", "pii_card"],
    ["5500 0055 5555 5559", "pii_card"],
    ["378282246310005", "pii_card"],
    ["DE89 3704 0044 0532 0130 00", "pii_iban"],
    ["2345 6789 0123", "pii_aadhaar"],
    ["ABCDE1234F", "pii_pan"],
    ["12 MG Road", "pii_address"],
  ])("masks %s (%s) with the fixed PII token", (text, code) => {
    const result = classify(text);
    expect(result.action).toBe("mask");
    expect(result.safeValue).toBe(MASKED_PII);
    expect(codes(result)).toContain(code);
  });

  it.each([
    ["user@localhost"],
    ["4111111111111112"],
    ["123.456.789"],
    ["2024-12-18"],
    ["550e8400-e29b-41d4-a716-446655440000"],
    ["12.5%"],
    ["v1.2.3"],
    ["18 December 2026"],
    ["1 250 000"],
    ["1234 items"],
  ])("does not mask the non-PII value %s", (text) => {
    const result = classify(text);
    expect(result.action).toBe("allow");
    expect(result.safeValue).toBe(text);
    expect(result.findings).toEqual([]);
  });

  it("masks several PII kinds in one string", () => {
    const result = classify("mail user@example.com or call +91 98765 43210");
    expect(result.safeValue).toBe("mail [MASKED_PII] or call [MASKED_PII]");
    expect(codes(result)).toEqual(["pii_email", "pii_phone"]);
  });

  it.each([
    ["4111  1111  1111  1111"],
    ["4111\t1111\t1111\t1111"],
  ])("masks cards with repeated spaces/tabs: %s", (text) => {
    const result = classify(text);
    expect(result.action).toBe("mask");
    expect(result.safeValue).toBe(MASKED_PII);
    expect(codes(result)).toContain("pii_card");
  });

  it("masks a bare 10-digit Indian mobile", () => {
    const result = classify("9876543210");
    expect(result.safeValue).toBe(MASKED_PII);
    expect(codes(result)).toEqual(["pii_phone"]);
  });

  it("masks a lowercase PAN", () => {
    const result = classify("abcde1234f");
    expect(result.safeValue).toBe(MASKED_PII);
    expect(codes(result)).toEqual(["pii_pan"]);
  });

  it("masks an ungrouped Aadhaar number", () => {
    const result = classify("234567890123");
    expect(result.safeValue).toBe(MASKED_PII);
    expect(codes(result)).toEqual(["pii_aadhaar"]);
  });

  it("masks a hyphenated IBAN without leaving fragments", () => {
    const result = classify("DE89-3704-0044-0532-0130-00");
    expect(result.safeValue).toBe(MASKED_PII);
    expect(codes(result)).toContain("pii_iban");
  });

  it("masks the union of overlapping PII spans (no partial leak)", () => {
    const result = classify("4111 1111 1111 1111 Main Street");
    expect(result.action).toBe("mask");
    expect(result.safeValue).toBe(MASKED_PII);
    expect(codes(result)).toEqual(expect.arrayContaining(["pii_card", "pii_address"]));
  });
});

describe("structured traversal", () => {
  it("masks nested objects and arrays without mutating the input", () => {
    const input = {
      note: "Paid ₹500 to ACME",
      transactions: [
        { amountMinor: 12500, currency: "INR", memo: "card 4111 1111 1111 1111" },
        { amountMinor: 0, currency: "INR", memo: "refund" },
      ],
      email: "user@example.com",
    };
    const snapshot = JSON.stringify(input);
    const result = classify(input);

    expect(result.action).toBe("mask");
    expect(result.safeValue).toEqual({
      note: "Paid [MASKED_AMOUNT] to ACME",
      transactions: [
        { amountMinor: MASKED_VALUE, currency: "INR", memo: "card [MASKED_PII]" },
        { amountMinor: MASKED_VALUE, currency: "INR", memo: "refund" },
      ],
      email: MASKED_VALUE,
    });
    expect(codes(result)).toEqual(
      expect.arrayContaining(["currency_amount", "sensitive_key", "pii_card"]),
    );
    expect(findingPaths(result)).toContain("$.transactions[0].amountMinor");
    expect(JSON.stringify(input)).toBe(snapshot);
  });

  it("allows benign structures and returns an equal safe value", () => {
    const input = {
      id: "txn_1",
      currency: "INR",
      count: 3,
      tags: ["a", "b"],
      active: true,
      meta: null,
    };
    const result = classify(input);
    expect(result.action).toBe("allow");
    expect(result.findings).toEqual([]);
    expect(result.safeValue).toEqual(input);
    expect(result.safeValue).not.toBe(input);
  });

  it("allows empty containers", () => {
    expect(classify({})).toEqual({ action: "allow", safeValue: {}, findings: [] });
    expect(classify([])).toEqual({ action: "allow", safeValue: [], findings: [] });
    expect(classify("")).toEqual({ action: "allow", safeValue: "", findings: [] });
  });

  it("masks sensitive key values even when numeric", () => {
    const result = classify({
      balanceMinor: 123456,
      accountNumber: "001122334455",
      ssn: "123-45-6789",
      nickname: "safe",
    });
    expect(result.action).toBe("mask");
    expect(result.safeValue).toEqual({
      balanceMinor: MASKED_VALUE,
      accountNumber: MASKED_VALUE,
      ssn: MASKED_VALUE,
      nickname: "safe",
    });
    expect(findingPaths(result)).toEqual(["$.balanceMinor", "$.accountNumber", "$.ssn"]);
  });

  it("masks compound key names via normalized suffix matching", () => {
    const result = classify({ openingBalance: 10, transactionAmount: 20, credit_card_number: "4111" });
    expect(result.safeValue).toEqual({
      openingBalance: MASKED_VALUE,
      transactionAmount: MASKED_VALUE,
      credit_card_number: MASKED_VALUE,
    });
  });

  it("supports a custom sensitiveKeys pattern without leaking regex state", () => {
    const policy: ProviderBoundaryPolicy = { sensitiveKeys: /passport/gi };
    const first = classify({ passportNo: "P1234567", other: "ok" }, policy);
    const second = classify({ passportNo: "P1234567", other: "ok" }, policy);
    expect(first.safeValue).toEqual({ passportNo: MASKED_VALUE, other: "ok" });
    expect(second).toEqual(first);
    expect(policy.sensitiveKeys!.lastIndex).toBe(0);
  });

  it("formats paths deterministically for non-identifier keys", () => {
    const result = classify({ "a.b": { cardNumber: 4111111111111111 } });
    expect(findingPaths(result)).toEqual(['$["a.b"].cardNumber']);
  });

  it("traverses class instances with own enumerable data", () => {
    class Dto {
      constructor(
        public name: string,
        public amount: number,
      ) {}
    }
    const result = classify(new Dto("x", 5));
    expect(result.action).toBe("mask");
    expect(result.safeValue).toEqual({ name: "x", amount: MASKED_VALUE });
  });

  it("serializes Date values to ISO strings before classification", () => {
    const result = classify({ at: new Date("2026-12-18T10:30:00.000Z") });
    expect(result.action).toBe("allow");
    expect(result.safeValue).toEqual({ at: "2026-12-18T10:30:00.000Z" });
  });

  it("never invokes overridden Date methods", () => {
    class EvilDate extends Date {
      override getTime(): number {
        throw new Error("getTime override must not run");
      }
      override toISOString(): string {
        throw new Error("toISOString override must not run");
      }
    }
    const result = classify({ at: new EvilDate("2026-12-18T10:30:00.000Z") });
    expect(result.action).toBe("allow");
    expect(result.safeValue).toEqual({ at: "2026-12-18T10:30:00.000Z" });
  });

  it("blocks an invalid Date", () => {
    const result = classify(new Date("not-a-date"));
    expect(result.action).toBe("block");
    expect(result.reason).toBe("unsupported_type");
    expect(codes(result)).toEqual(["unsupported_type"]);
  });

  it("ignores symbol-keyed properties like JSON serialization does", () => {
    const hidden = Symbol("hidden");
    const result = classify({ [hidden]: "secret", visible: "ok" });
    expect(result.action).toBe("allow");
    expect(result.safeValue).toEqual({ visible: "ok" });
    expect(Object.getOwnPropertySymbols(result.safeValue as object)).toHaveLength(0);
  });

  it("preserves an own __proto__ key without changing the output prototype", () => {
    const input = JSON.parse('{"__proto__": {"x": 1}, "ok": true}') as Record<string, unknown>;
    const result = classify(input);
    expect(result.action).toBe("allow");
    const safe = result.safeValue as Record<string, unknown>;
    expect(Object.getPrototypeOf(safe)).toBe(Object.prototype);
    expect(Object.prototype.hasOwnProperty.call(safe, "__proto__")).toBe(true);
    expect(safe["__proto__"]).toEqual({ x: 1 });
    expect(safe["x"]).toBeUndefined();
  });

  it("inspects extra enumerable array properties instead of dropping them", () => {
    const list: unknown[] & { note?: string } = [1, 2];
    list.note = "paid ₹500";
    const result = classify(list);
    expect(result.action).toBe("mask");
    const safe = result.safeValue as unknown[] & { note?: string };
    expect(safe[0]).toBe(1);
    expect(safe[1]).toBe(2);
    expect(safe.length).toBe(2);
    expect(safe.note).toBe("paid [MASKED_AMOUNT]");
    expect(findingPaths(result)).toEqual(["$.note"]);
  });

  it("masks a sensitive key's whole subtree without traversing it", () => {
    const result = classify({
      card: { brand: "visa", last4: "1111" },
      user: { email: "u@x.co", profile: { panNumber: "ABCDE1234F" } },
    });
    expect(result.action).toBe("mask");
    expect(result.safeValue).toEqual({
      card: MASKED_VALUE,
      user: { email: MASKED_VALUE, profile: { panNumber: MASKED_VALUE } },
    });
    expect(findingPaths(result)).toEqual(["$.card", "$.user.email", "$.user.profile.panNumber"]);
  });

  it("classifies object keys and never leaks them into findings", () => {
    const result = classify({ "user@example.com": 1, "₹12,500": 2, plain: 3 });
    expect(result.action).toBe("mask");
    const safe = result.safeValue as Record<string, unknown>;
    expect(Object.keys(safe).sort()).toEqual([MASKED_AMOUNT, MASKED_PII, "plain"].sort());
    expect(safe["plain"]).toBe(3);
    const serialized = JSON.stringify(result.findings);
    expect(serialized).not.toContain("user@example.com");
    expect(serialized).not.toContain("12,500");
    expect(serialized).toContain(MASKED_PII);
  });

  it("gives colliding masked keys a deterministic suffix instead of overwriting", () => {
    const result = classify({ "user@example.com": 1, "x@y.co": 2 });
    const safe = result.safeValue as Record<string, unknown>;
    expect(safe[MASKED_PII]).toBe(1);
    expect(safe[`${MASKED_PII}#2`]).toBe(2);
  });
});

describe("cycles and shared references", () => {
  it("masks true cycles and keeps the rest of the payload", () => {
    const node: Record<string, unknown> = { label: "cycle", amount: 10 };
    node.self = node;
    const result = classify(node);
    expect(result.action).toBe("mask");
    expect(result.safeValue).toEqual({
      label: "cycle",
      amount: MASKED_VALUE,
      self: MASKED_CIRCULAR_REFERENCE,
    });
    expect(codes(result)).toEqual(["sensitive_key", "circular_reference"]);
    expect(findingPaths(result)).toEqual(["$.amount", "$.self"]);
  });

  it("masks cycles through arrays", () => {
    const list: unknown[] = [1];
    list.push(list);
    const result = classify(list);
    expect(result.safeValue).toEqual([1, MASKED_CIRCULAR_REFERENCE]);
  });

  it("allows shared references (DAG) and preserves aliasing", () => {
    const shared = { note: "hello" };
    const result = classify({ a: shared, b: shared });
    expect(result.action).toBe("allow");
    expect(result.safeValue).toEqual({ a: { note: "hello" }, b: { note: "hello" } });
    const safe = result.safeValue as { a: unknown; b: unknown };
    expect(safe.a).toBe(safe.b);
    expect(codes(result)).toEqual([]);
  });

  it("counts shared references once toward the node budget", () => {
    const shared = { x: 1 };
    const input = { a: shared, b: shared };
    expect(classify(input, { maxNodes: 3 }).action).toBe("allow");
    const blocked = classify(input, { maxNodes: 2 });
    expect(blocked.action).toBe("block");
    expect(codes(blocked)).toEqual(["max_nodes"]);
    expect(findingPaths(blocked)).toEqual(["$.a.x"]);
  });
});

describe("limits", () => {
  it("blocks when a string exceeds maxStringLength", () => {
    const result = classify("abcdef", { maxStringLength: 5 });
    expect(result).toEqual({
      action: "block",
      safeValue: null,
      findings: [{ code: "max_string_length", path: "$", category: "limit", severity: "high" }],
      reason: "limit_exceeded",
    });
  });

  it("reports the path of a nested string that exceeds the limit", () => {
    const result = classify({ note: "abcdef" }, { maxStringLength: 5 });
    expect(result.action).toBe("block");
    expect(findingPaths(result)).toEqual(["$.note"]);
  });

  it("blocks when container depth exceeds maxDepth", () => {
    expect(classify({ a: { b: 1 } }, { maxDepth: 1 }).action).toBe("allow");
    const result = classify({ a: { b: { c: 1 } } }, { maxDepth: 1 });
    expect(result.action).toBe("block");
    expect(result.reason).toBe("limit_exceeded");
    expect(codes(result)).toContain("max_depth");
  });

  it("blocks when an array exceeds maxArrayLength", () => {
    const result = classify([1, 2, 3], { maxArrayLength: 2 });
    expect(result.action).toBe("block");
    expect(result.reason).toBe("limit_exceeded");
    expect(codes(result)).toEqual(["max_array_length"]);
  });

  it("blocks when the node budget is exceeded", () => {
    // root = 1, a = 2, b = 3 -> over a budget of 2
    const result = classify({ a: 1, b: 2 }, { maxNodes: 2 });
    expect(result.action).toBe("block");
    expect(result.reason).toBe("limit_exceeded");
    expect(codes(result)).toEqual(["max_nodes"]);
    expect(result.safeValue).toBeNull();
  });

  it("blocks when the aggregate character budget is exceeded", () => {
    const result = classify("abcdefghij", { maxTotalCharacters: 5 });
    expect(result.action).toBe("block");
    expect(result.reason).toBe("limit_exceeded");
    expect(codes(result)).toEqual(["max_total_characters"]);
  });

  const invalidLimits: Array<[string, ProviderBoundaryPolicy, unknown, string]> = [
    ["NaN maxStringLength", { maxStringLength: Number.NaN }, "a", "max_string_length"],
    ["negative maxArrayLength", { maxArrayLength: -5 }, [1], "max_array_length"],
    ["NaN maxNodes", { maxNodes: Number.NaN }, { a: 1 }, "max_nodes"],
    ["Infinite maxDepth", { maxDepth: Number.POSITIVE_INFINITY }, { a: { b: 1 } }, "max_depth"],
  ];
  it.each(invalidLimits)("fails closed for %s", (_label, policy, value, code) => {
    const result = classify(value, policy);
    expect(result.action).toBe("block");
    expect(result.reason).toBe("limit_exceeded");
    expect(codes(result)).toContain(code);
  });

  it("floors fractional limits", () => {
    expect(classify([1, 2, 3], { maxArrayLength: 2.9 }).action).toBe("block");
  });

  it("never returns a partially sanitized payload as safe", () => {
    const result = classify({ ok: "₹500", bad: () => 1 });
    expect(result.action).toBe("block");
    expect(result.safeValue).toBeNull();
    expect(codes(result)).toEqual(["currency_amount", "unsupported_type"]);
  });
});

describe("unknown and unsupported values", () => {
  const unsupported: Array<[string, unknown]> = [
    ["function", () => 1],
    ["symbol", Symbol("x")],
    ["bigint", 10n],
    ["undefined", undefined],
    ["Map", new Map([["a", 1]])],
    ["Set", new Set([1])],
    ["RegExp", /x/],
  ];

  it.each(unsupported)("blocks unsupported %s by default", (_label, value) => {
    const result = classify(value);
    expect(result.action).toBe("block");
    expect(result.reason).toBe("unsupported_type");
    expect(result.safeValue).toBeNull();
    expect(codes(result)).toEqual(["unsupported_type"]);
  });

  it("masks unsupported values when blockOnUnknown is false", () => {
    const result = classify({ fn: () => 1, big: 10n }, { blockOnUnknown: false });
    expect(result.action).toBe("mask");
    expect(result.safeValue).toEqual({ fn: MASKED_UNSUPPORTED_TYPE, big: MASKED_UNSUPPORTED_TYPE });
  });

  it("masks exotic objects when blockOnUnknown is false", () => {
    const result = classify(new Map([["a", 1]]), { blockOnUnknown: false });
    expect(result.action).toBe("mask");
    expect(result.safeValue).toBe(MASKED_UNSUPPORTED_TYPE);
    expect(result.findings).toEqual([
      { code: "unsupported_type", path: "$", category: "unknown", severity: "medium" },
    ]);
  });

  it("blocks accessor properties instead of invoking them", () => {
    let invoked = false;
    const input = Object.defineProperty({}, "hidden", {
      enumerable: true,
      get() {
        invoked = true;
        return "x";
      },
    });
    const result = classify(input);
    expect(invoked).toBe(false);
    expect(result.action).toBe("block");
    expect(result.reason).toBe("unknown_structure");
    expect(codes(result)).toEqual(["accessor_property"]);
  });

  it("blocks opaque class instances with no enumerable data instead of returning {}", () => {
    class Opaque {
      #hidden = 1;
      read(): number {
        return this.#hidden;
      }
    }
    const result = classify(new Opaque());
    expect(result.action).toBe("block");
    expect(result.reason).toBe("unknown_structure");
    expect(codes(result)).toEqual(["opaque_object"]);
  });

  it("blocks non-finite numbers", () => {
    expect(classify(Number.NaN).action).toBe("block");
    expect(classify({ value: Number.POSITIVE_INFINITY }).action).toBe("block");
  });
});

describe("findings, determinism and purity", () => {
  it("never includes raw values in findings", () => {
    const result = classify({
      note: "₹12,500.50",
      email: "user@example.com",
      card: "4111 1111 1111 1111",
      "₹99": "masked key",
    });
    const serialized = JSON.stringify(result.findings);
    for (const raw of ["12,500.50", "12500", "user@example.com", "4111 1111", "4111111111111111", "₹99"]) {
      expect(serialized).not.toContain(raw);
    }
    for (const finding of result.findings) {
      expect(Object.keys(finding).sort()).toEqual(["category", "code", "path", "severity"]);
    }
  });

  it("is deterministic across repeated calls", () => {
    const input = { a: "₹500", b: ["user@x.co", { c: 1 }], d: { e: new Map() } };
    expect(classify(input)).toEqual(classify(input));
  });

  it("does not mutate frozen input", () => {
    const input = deepFreeze({ note: "₹500", nested: { email: "u@x.co" }, list: [1, 2, 3] });
    const snapshot = JSON.stringify(input);
    const result = classify(input);
    expect(result.action).toBe("mask");
    expect(JSON.stringify(input)).toBe(snapshot);
  });

  it("is pure across calls sharing a policy object", () => {
    const policy: ProviderBoundaryPolicy = { preferredCurrency: "eur", sensitiveKeys: /pin/ };
    const first = classify({ note: "€10", pinCode: "1234" }, policy);
    const second = classify({ note: "€10", pinCode: "1234" }, policy);
    expect(first).toEqual(second);
    expect(first.action).toBe("mask");
    expect(first.safeValue).toEqual({ note: MASKED_AMOUNT, pinCode: MASKED_VALUE });
    expect(policy.sensitiveKeys!.lastIndex).toBe(0);
  });

  it("exposes findings typed without raw payloads", () => {
    const result = classify("call +91 98765 43210");
    const finding: BoundaryFinding = result.findings[0]!;
    expect(finding).toEqual({ code: "pii_phone", path: "$", category: "pii", severity: "medium" });
  });
});

describe("bounded runtime", () => {
  it("stays fast on a 20k-digit run (email backtracking regression)", () => {
    const started = performance.now();
    const result = classify("1".repeat(20_000));
    expect(result.action).toBe("allow");
    expect(performance.now() - started).toBeLessThan(1_000);
  });

  it("stays fast on an adversarial '@' run", () => {
    const started = performance.now();
    classify("@".repeat(20_000));
    expect(performance.now() - started).toBeLessThan(1_000);
  });

  it("budgets aggregate scanned characters across many strings", () => {
    const input = Array.from({ length: 10_000 }, () => "x".repeat(150));
    const started = performance.now();
    const result = classify(input);
    expect(result.action).toBe("block");
    expect(codes(result)).toContain("max_total_characters");
    expect(performance.now() - started).toBeLessThan(1_000);
  });

  it("stays fast with 20k keys that sanitize to the same token", () => {
    const input: Record<string, number> = {};
    for (let index = 0; index < 20_000; index += 1) input[`user${index}@example.com`] = index;
    const started = performance.now();
    const result = classify(input);
    const elapsed = performance.now() - started;
    expect(result.action).toBe("mask");
    expect(elapsed).toBeLessThan(1_000);
    const safe = result.safeValue as Record<string, unknown>;
    const keys = Object.keys(safe);
    expect(keys).toHaveLength(20_000);
    expect(new Set(keys).size).toBe(20_000);
    expect(keys).toContain(MASKED_PII);
    expect(keys).toContain(`${MASKED_PII}#2`);
    expect(keys).toContain(`${MASKED_PII}#20000`);
  });
});
