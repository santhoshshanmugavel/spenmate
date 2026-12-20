import { describe, expect, it } from "vitest";
import { Money } from "./Money.js";
import { classifyProviderValue, serializeForProvider, PROVIDER_MASK, ALL_ROLES } from "./providerBoundary.js";

describe("providerBoundary classifier", () => {
  it("preserves bigint exactly as a decimal string when not masked", () => {
    const out = classifyProviderValue({ total: 9007199254740993n }, { total: "count" }, false) as Record<string, unknown>;
    expect(out.total).toBe("9007199254740993");
  });

  it("masks bigint under Privacy Mode for an opaque key", () => {
    const out = classifyProviderValue({ amount: 12345678901234567890n }, {}, true) as Record<string, unknown>;
    expect(out.amount).toBe(PROVIDER_MASK);
  });

  it("normalizes Money-like values losslessly (no Number conversion)", () => {
    const out = classifyProviderValue(
      { m: { amountMinorUnits: "9007199254740993", currency: "INR" } },
      {},
      false,
    ) as { m: { amountMinorUnits: string; currency: string } };
    expect(out.m).toEqual({ amountMinorUnits: "9007199254740993", currency: "INR" });
  });

  it("masks Money-like values under Privacy Mode", () => {
    const out = classifyProviderValue(
      { m: { amountMinorUnits: "73421", currency: "INR" } },
      { m: "money" },
      true,
    ) as Record<string, unknown>;
    // Spec §C: the amount is masked; a valid ISO currency is preserved.
    expect(out.m).toEqual({ amountMinorUnits: PROVIDER_MASK, currency: "INR" });
  });

  it("does not expose an amount when currency is invalid/missing", () => {
    const serialized = serializeForProvider(
      { m: { amountMinorUnits: "73421", currency: "usd" } },
      { privacyMode: true },
    );
    expect(serialized).not.toContain("73421");
  });

  it("survives cyclic structures without throwing", () => {
    const a: Record<string, unknown> = { name: "x" };
    a.self = a;
    let out: Record<string, unknown> = {};
    expect(() => { out = classifyProviderValue(a, {}, true) as Record<string, unknown>; }).not.toThrow();
    expect(out.self).toBe(PROVIDER_MASK);
  });

  it("survives throwing getters without throwing", () => {
    const o: Record<string, unknown> = {};
    Object.defineProperty(o, "boom", { enumerable: true, get() { throw new Error("boom"); } });
    expect(() => classifyProviderValue(o, {}, false)).not.toThrow();
  });

  it("preserves declared counts under Privacy Mode", () => {
    const out = classifyProviderValue({ count: 5 }, { count: "count" }, true) as Record<string, unknown>;
    expect(out.count).toBe(5);
  });

  it("keeps ancestor taint monotonic (descendant cannot declassify)", () => {
    const out = classifyProviderValue(
      { amountMinor: { value: 73421 } },
      { amountMinor: "money" },
      true,
    );
    expect(JSON.stringify(out)).not.toContain("73421");
  });

  it("normalizes Date to ISO and fails closed for unsupported instances", () => {
    class Foo { y = 1; }
    const out = classifyProviderValue({ d: new Date("2020-01-01T00:00:00Z"), f: new Foo() }, {}, false) as Record<string, unknown>;
    expect(out.d).toBe("2020-01-01T00:00:00.000Z");
    expect(out.f).toBe(PROVIDER_MASK);
  });

  it("serializeForProvider returns valid JSON", () => {
    const s = serializeForProvider({ a: 1, b: "x" }, { privacyMode: false });
    expect(() => JSON.parse(s)).not.toThrow();
  });
});

describe("providerBoundary policy drift", () => {
  it("role registry is exhaustive and duplicate-free", () => {
    expect(ALL_ROLES).toContain("money");
    expect(ALL_ROLES).toContain("opaque");
    expect(new Set(ALL_ROLES).size).toBe(ALL_ROLES.length);
  });
});

describe("providerBoundary sibling inference", () => {
  it("masks every member of a sensitive group, preserving independent safe siblings", () => {
    const out = classifyProviderValue(
      { creditLimitMinor: 100000, creditUsedMinor: 40000, note: "safe" },
      { creditLimitMinor: "money", creditUsedMinor: "count", note: "text" },
      true,
      [["creditLimitMinor", "creditUsedMinor"]],
    ) as Record<string, unknown>;
    expect(out.creditLimitMinor).toBe(PROVIDER_MASK);
    expect(out.creditUsedMinor).toBe(PROVIDER_MASK);
    expect(out.note).toBe("safe");
  });
  it("does not group-mask when no group member is sensitive", () => {
    const out = classifyProviderValue(
      { a: 1, b: 2 },
      { a: "count", b: "count" },
      true,
      [["a", "b"]],
    ) as Record<string, unknown>;
    expect(out.a).toBe(1);
    expect(out.b).toBe(2);
  });
});

describe("providerBoundary union semantics", () => {
  it("mask-if-any-branch-masks is independent of branch order", () => {
    const a = classifyProviderValue({ x: 5 }, { x: { union: ["count", "money"] } }, true) as Record<string, unknown>;
    const b = classifyProviderValue({ x: 5 }, { x: { union: ["money", "count"] } }, true) as Record<string, unknown>;
    expect(a.x).toBe(PROVIDER_MASK);
    expect(b.x).toBe(PROVIDER_MASK);
    expect(a).toEqual(b);
  });
  it("a union of safe roles stays visible and is order-independent", () => {
    const a = classifyProviderValue({ x: 5 }, { x: { union: ["count", "identifier"] } }, true) as Record<string, unknown>;
    const b = classifyProviderValue({ x: 5 }, { x: { union: ["identifier", "count"] } }, true) as Record<string, unknown>;
    expect(a.x).toBe(5);
    expect(b.x).toBe(5);
  });
});

describe("providerBoundary totality and invalid currency", () => {
  it("malformed runtime schema fails closed without throwing", () => {
    expect(() => classifyProviderValue({ x: 5 }, { x: { union: [] } } as never, true)).not.toThrow();
    expect(() => classifyProviderValue({ x: 5 }, { x: null } as never, true)).not.toThrow();
    const out = classifyProviderValue({ x: 5 }, { x: null } as never, true) as Record<string, unknown>;
    expect(out.x).toBe(PROVIDER_MASK);
  });
  it("Money-shaped value with invalid currency is opaque in both Privacy modes", () => {
    const on = serializeForProvider({ m: { amountMinorUnits: "73421", currency: "usd" } }, { privacyMode: true });
    const off = serializeForProvider({ m: { amountMinorUnits: "73421", currency: "usd" } }, { privacyMode: false });
    expect(on).not.toContain("73421");
    expect(off).not.toContain("73421");
  });
});

describe("providerBoundary hardenings", () => {
  it("unknown role strings are masked, not treated as visible", () => {
    const out = classifyProviderValue({ x: 5 }, { x: "PRIVATE" as never }, true) as Record<string, unknown>;
    expect(out.x).toBe(PROVIDER_MASK);
  });
  it("throwing currency getter never escapes", () => {
    const o: Record<string, unknown> = {};
    Object.defineProperty(o, "currency", { enumerable: true, get() { throw new Error("boom"); } });
    Object.defineProperty(o, "amountMinorUnits", { enumerable: true, value: "73421" });
    expect(() => classifyProviderValue(o, {}, true)).not.toThrow();
  });
  it("does not pollute Object.prototype via a __proto__ key", () => {
    const input = JSON.parse('{"__proto__":{"polluted":true}}') as Record<string, unknown>;
    classifyProviderValue(input, {}, false);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });
  it("serializeForProvider always returns a string", () => {
    expect(typeof serializeForProvider(undefined, { privacyMode: false })).toBe("string");
  });
});

describe("providerBoundary totality (prototype keys, root defaults)", () => {
  it("prototype-chain keys do not crash the classifier", () => {
    expect(() => classifyProviderValue({ constructor: 1, toString: 2, valueOf: 3 }, {}, true)).not.toThrow();
  });
  it("unknown root scalars/arrays are masked under Privacy ON, root objects stay neutral", () => {
    expect(classifyProviderValue(73421, {}, true)).toBe(PROVIDER_MASK);
    expect((classifyProviderValue([73421], {}, true) as unknown[])[0]).toBe(PROVIDER_MASK);
    expect(classifyProviderValue({ safe: 5 }, { safe: "count" }, true)).toEqual({ safe: 5 });
  });
});

describe("providerBoundary taint and money-role hardening", () => {
  it("Money cannot bypass Privacy ON through a safe role", () => {
    const out = classifyProviderValue({ m: { amountMinorUnits: "73421", currency: "INR" } }, { m: "count" }, true) as Record<string, unknown>;
    // The amount can never be declassified by a safe role; the currency code alone is preserved (spec §C).
    expect(out.m).toEqual({ amountMinorUnits: PROVIDER_MASK, currency: "INR" });
  });
  it("boolean and Date preserve ancestor taint", () => {
    const out = classifyProviderValue({ b: true, d: new Date("2020-01-01T00:00:00Z") }, { b: "private", d: "private" }, true) as Record<string, unknown>;
    expect(out.b).toBe(PROVIDER_MASK);
    expect(out.d).toBe(PROVIDER_MASK);
  });

  it("handles a real Money instance: masks the amount and preserves the ISO currency", () => {
    const out = classifyProviderValue({ m: Money.fromMinorUnits(9007199254740993n, "INR") }, {}, true) as Record<string, unknown>;
    expect(out.m).toEqual({ minorUnits: "***", currency: "INR" });
  });
});
