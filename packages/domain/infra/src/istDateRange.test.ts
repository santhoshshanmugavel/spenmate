import { describe, expect, it } from "vitest";
import { istDateExclusiveUpperBound } from "./istDateRange.js";

describe("istDateExclusiveUpperBound", () => {
  it.each([
    ["2026-10-31", "2026-11-01T00:00:00+05:30"],
    ["2026-12-31", "2027-01-01T00:00:00+05:30"],
    ["2028-02-28", "2028-02-29T00:00:00+05:30"],
    ["2028-02-29", "2028-03-01T00:00:00+05:30"],
    ["2027-02-28", "2027-03-01T00:00:00+05:30"],
  ])("maps %s to the next IST midnight %s", (date, expected) => {
    expect(istDateExclusiveUpperBound(date)).toBe(expected);
  });

  it("covers final-day PostgreSQL microseconds but excludes exactly next IST midnight", () => {
    const upper = "2026-10-31T18:30:00.000000Z";
    const finalDay999000 = "2026-10-31T18:29:59.999000Z";
    const finalDay999999 = "2026-10-31T18:29:59.999999Z";
    const nextMidnight = new Date(istDateExclusiveUpperBound("2026-10-31")).toISOString()
      .replace(".000Z", ".000000Z");

    expect(finalDay999000 < upper).toBe(true);
    expect(finalDay999999 < upper).toBe(true);
    expect(nextMidnight).toBe(upper);
  });

  it("maps an IST midnight boundary to the equivalent prior-day UTC time", () => {
    expect(new Date(istDateExclusiveUpperBound("2026-10-31")).toISOString())
      .toBe("2026-10-31T18:30:00.000Z");
  });

  it.each(["2026-02-29", "2026-13-01", "2026-04-31", "2026-1-01"])(
    "rejects invalid date %s",
    (date) => expect(() => istDateExclusiveUpperBound(date)).toThrow(RangeError),
  );
});
