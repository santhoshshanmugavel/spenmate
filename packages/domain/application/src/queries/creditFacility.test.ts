import { describe, expect, it } from "vitest";
import { summarizeCreditLimits, utilizationPercent } from "./creditFacility.js";

const card = (id: string, extra: Record<string, unknown> = {}) => ({
  type: "credit_card", is_archived: false, id, ...extra,
});

describe("summarizeCreditLimits", () => {
  it("counts a relationship limit once regardless of member count", () => {
    const s = summarizeCreditLimits(
      [card("a", { credit_relationship_id: "rel-1" }), card("b", { credit_relationship_id: "rel-1" })],
      { "rel-1": 7_500_000 },
    );
    expect(s.sharedLimitMinor).toBe(7_500_000);
    expect(s.totalLimitMinor).toBe(7_500_000);
  });

  it("adds standalone limits but never member-card limits", () => {
    const s = summarizeCreditLimits(
      [
        card("m", { credit_relationship_id: "rel-1", credit_limit_minor: 999 }), // ignored
        card("s", { credit_limit_minor: 5_000_000 }),
      ],
      { "rel-1": 7_500_000 },
    );
    expect(s.standaloneLimitMinor).toBe(5_000_000);
    expect(s.sharedLimitMinor).toBe(7_500_000);
    expect(s.totalLimitMinor).toBe(12_500_000);
  });

  it("ignores archived and non-card accounts", () => {
    const s = summarizeCreditLimits(
      [
        card("arch", { is_archived: true, credit_limit_minor: 100 }),
        { type: "bank", credit_limit_minor: 100 },
      ],
      {},
    );
    expect(s.totalLimitMinor).toBe(0);
  });
});

describe("utilizationPercent", () => {
  it("returns 0 for zero or invalid limits (no division error)", () => {
    expect(utilizationPercent(50_000, 0)).toBe(0);
    expect(utilizationPercent(50_000, -1)).toBe(0);
    expect(utilizationPercent(50_000, Number.NaN)).toBe(0);
  });

  it("clamps negative signed positions (issuer credit) to 0", () => {
    expect(utilizationPercent(-500_000, 10_000_000)).toBe(0);
  });

  it("clamps over-limit to 100", () => {
    expect(utilizationPercent(20_000_000, 10_000_000)).toBe(100);
  });

  it("computes the shared example", () => {
    // 35000 outstanding on 75000 limit -> 46.67% -> rounds to 47
    expect(utilizationPercent(35_000, 75_000)).toBe(47);
  });
});
