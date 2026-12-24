import { describe, expect, it } from "vitest";
import { computeQuotaPeriod, formatResetTime } from "./quotaPeriod.js";

function utcDate(isoString: string): Date {
  return new Date(isoString);
}

describe("computeQuotaPeriod — basic date extraction", () => {
  it("extracts IST local date correctly", () => {
    // 2024-12-24 23:00 IST = 2024-12-24T17:30:00Z
    const now = utcDate("2024-12-24T17:30:00Z");
    const period = computeQuotaPeriod("Asia/Kolkata", now);
    expect(period.periodDate).toBe("2024-12-24");
    expect(period.timezone).toBe("Asia/Kolkata");
    expect(period.isUtcFallback).toBe(false);
  });

  it("advances to next day correctly at IST midnight", () => {
    // 2024-12-24 23:59:59 IST = 2024-12-24T18:29:59Z (still Dec 24)
    const before = utcDate("2024-12-24T18:29:59Z");
    // 2024-12-25 00:00:01 IST = 2024-12-24T18:30:01Z (now Dec 25 IST)
    const after = utcDate("2024-12-24T18:30:01Z");

    expect(computeQuotaPeriod("Asia/Kolkata", before).periodDate).toBe("2024-12-24");
    expect(computeQuotaPeriod("Asia/Kolkata", after).periodDate).toBe("2024-12-25");
  });

  it("extracts UTC date correctly", () => {
    const now = utcDate("2024-12-25T10:00:00Z");
    const period = computeQuotaPeriod("UTC", now);
    expect(period.periodDate).toBe("2024-12-25");
    expect(period.isUtcFallback).toBe(false);
  });

  it("extracts America/New_York date correctly (UTC−5 EST)", () => {
    // 2024-12-24 22:00 EST = 2024-12-25T03:00Z
    const now = utcDate("2024-12-25T03:00:00Z");
    const period = computeQuotaPeriod("America/New_York", now);
    expect(period.periodDate).toBe("2024-12-24");
  });

  it("extracts Europe/London date correctly", () => {
    // Winter: UTC+0 (GMT). 2024-12-25 09:00 = 2024-12-25T09:00Z
    const now = utcDate("2024-12-25T09:00:00Z");
    const period = computeQuotaPeriod("Europe/London", now);
    expect(period.periodDate).toBe("2024-12-25");
  });
});

describe("computeQuotaPeriod — UTC fallback", () => {
  it("falls back to UTC for null timezone", () => {
    const now = utcDate("2024-12-25T05:00:00Z");
    const period = computeQuotaPeriod(null, now);
    expect(period.timezone).toBe("UTC");
    expect(period.isUtcFallback).toBe(true);
    expect(period.periodDate).toBe("2024-12-25");
  });

  it("falls back to UTC for undefined timezone", () => {
    const now = utcDate("2024-12-25T05:00:00Z");
    const period = computeQuotaPeriod(undefined, now);
    expect(period.isUtcFallback).toBe(true);
  });

  it("falls back to UTC for empty string timezone", () => {
    const period = computeQuotaPeriod("", utcDate("2024-12-25T05:00:00Z"));
    expect(period.isUtcFallback).toBe(true);
  });

  it("falls back to UTC for invalid timezone string", () => {
    const period = computeQuotaPeriod("Not/ATimezone", utcDate("2024-12-25T05:00:00Z"));
    expect(period.timezone).toBe("UTC");
    expect(period.isUtcFallback).toBe(true);
  });
});

describe("computeQuotaPeriod — period boundaries", () => {
  it("periodStart is local midnight (IST)", () => {
    // IST = UTC+5:30. Local midnight Dec 25 IST = Dec 24 18:30 UTC
    const now = utcDate("2024-12-25T10:00:00Z");
    const period = computeQuotaPeriod("Asia/Kolkata", now);
    expect(period.periodDate).toBe("2024-12-25");
    // Local midnight Dec 25 IST = 2024-12-24T18:30:00Z
    expect(period.periodStart.toISOString()).toBe("2024-12-24T18:30:00.000Z");
  });

  it("resetAt is next local midnight (IST)", () => {
    const now = utcDate("2024-12-25T10:00:00Z");
    const period = computeQuotaPeriod("Asia/Kolkata", now);
    // Next local midnight Dec 26 IST = 2024-12-25T18:30:00Z
    expect(period.resetAt.toISOString()).toBe("2024-12-25T18:30:00.000Z");
  });

  it("resetAt is next local midnight (UTC)", () => {
    const now = utcDate("2024-12-25T10:00:00Z");
    const period = computeQuotaPeriod("UTC", now);
    expect(period.resetAt.toISOString()).toBe("2024-12-26T00:00:00.000Z");
  });

  it("resetAt is next local midnight (America/New_York EST, UTC−5)", () => {
    // Now: 2024-12-25T10:00:00Z = Dec 25 05:00 EST
    const now = utcDate("2024-12-25T10:00:00Z");
    const period = computeQuotaPeriod("America/New_York", now);
    expect(period.periodDate).toBe("2024-12-25");
    // Local midnight Dec 26 EST = 2024-12-26T05:00:00Z
    expect(period.resetAt.toISOString()).toBe("2024-12-26T05:00:00.000Z");
  });
});

describe("computeQuotaPeriod — month and year boundaries", () => {
  it("handles month boundary (Dec 31 → Jan 1)", () => {
    // 2024-12-31 10:00 UTC
    const now = utcDate("2024-12-31T10:00:00Z");
    const period = computeQuotaPeriod("UTC", now);
    expect(period.periodDate).toBe("2024-12-31");
    expect(period.resetAt.toISOString()).toBe("2025-01-01T00:00:00.000Z");
  });

  it("handles year boundary (Dec 31 → Jan 1 IST)", () => {
    // 2024-12-31 23:00 IST = 2024-12-31T17:30:00Z
    const now = utcDate("2024-12-31T17:30:00Z");
    const period = computeQuotaPeriod("Asia/Kolkata", now);
    expect(period.periodDate).toBe("2024-12-31");
    // Next day Jan 1 IST midnight = 2024-12-31T18:30:00Z
    expect(period.resetAt.toISOString()).toBe("2024-12-31T18:30:00.000Z");
  });
});

describe("computeQuotaPeriod — DST transitions", () => {
  it("handles US spring-forward day (2024-03-10, America/New_York)", () => {
    // Clocks spring forward at 2am EST → 3am EDT. The day is 23 hours long.
    // Midnight is still at 05:00 UTC (before the spring-forward).
    const now = utcDate("2024-03-10T12:00:00Z"); // noon UTC = 08:00 EDT
    const period = computeQuotaPeriod("America/New_York", now);
    expect(period.periodDate).toBe("2024-03-10");
    // Start: local midnight 2024-03-10 00:00:00 EST = 2024-03-10T05:00:00Z
    expect(period.periodStart.toISOString()).toBe("2024-03-10T05:00:00.000Z");
    // End: local midnight 2024-03-11 00:00:00 EDT = 2024-03-11T04:00:00Z
    expect(period.resetAt.toISOString()).toBe("2024-03-11T04:00:00.000Z");
  });

  it("handles US fall-back day (2024-11-03, America/New_York)", () => {
    // Clocks fall back at 2am EDT → 1am EST. The day is 25 hours long.
    const now = utcDate("2024-11-03T12:00:00Z"); // noon UTC = 07/08 EST/EDT
    const period = computeQuotaPeriod("America/New_York", now);
    expect(period.periodDate).toBe("2024-11-03");
    // Start: local midnight 2024-11-03 00:00:00 EDT = 2024-11-03T04:00:00Z
    expect(period.periodStart.toISOString()).toBe("2024-11-03T04:00:00.000Z");
    // End: local midnight 2024-11-04 00:00:00 EST = 2024-11-04T05:00:00Z
    expect(period.resetAt.toISOString()).toBe("2024-11-04T05:00:00.000Z");
  });

  it("handles UK spring-forward (2024-03-31, Europe/London)", () => {
    // UK BST starts 2024-03-31 01:00:00 UTC → 02:00:00 BST
    const now = utcDate("2024-03-31T10:00:00Z");
    const period = computeQuotaPeriod("Europe/London", now);
    expect(period.periodDate).toBe("2024-03-31");
    // Midnight is at 00:00 GMT = 2024-03-31T00:00:00Z
    expect(period.periodStart.toISOString()).toBe("2024-03-31T00:00:00.000Z");
    // Next midnight is BST: 2024-04-01T00:00:00 BST = 2024-03-31T23:00:00Z
    expect(period.resetAt.toISOString()).toBe("2024-03-31T23:00:00.000Z");
  });
});

describe("computeQuotaPeriod — leap day", () => {
  it("handles Feb 29 (2024 is a leap year)", () => {
    const now = utcDate("2024-02-29T10:00:00Z");
    const period = computeQuotaPeriod("UTC", now);
    expect(period.periodDate).toBe("2024-02-29");
    expect(period.resetAt.toISOString()).toBe("2024-03-01T00:00:00.000Z");
  });
});

describe("computeQuotaPeriod — timezone abbreviation", () => {
  it("returns a non-empty abbreviation for Asia/Kolkata (IST or GMT+5:30 depending on ICU data)", () => {
    const period = computeQuotaPeriod("Asia/Kolkata", utcDate("2024-12-25T10:00:00Z"));
    expect(typeof period.timezoneAbbr).toBe("string");
    expect(period.timezoneAbbr.length).toBeGreaterThan(0);
    // Both "IST" and "GMT+5:30" are acceptable depending on Node ICU data version
    expect(["IST", "GMT+5:30"]).toContain(period.timezoneAbbr);
  });

  it("returns GMT or UTC for UTC in winter", () => {
    const period = computeQuotaPeriod("UTC", utcDate("2024-12-25T10:00:00Z"));
    expect(["GMT", "UTC"]).toContain(period.timezoneAbbr);
  });
});

describe("formatResetTime", () => {
  it("formats reset time as 12:00 AM with abbreviation and date", () => {
    const resetAt = utcDate("2024-12-24T18:30:00Z"); // IST midnight Dec 25
    const result = formatResetTime(resetAt, "Asia/Kolkata", "IST");
    expect(result).toContain("12:00 AM IST");
    expect(result).toContain("Dec 25");
  });
});
