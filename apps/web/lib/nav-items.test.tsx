import { describe, expect, it } from "vitest";
import {
  MOBILE_PRIMARY_NAV_ITEMS,
  MOBILE_SECONDARY_NAV_ITEMS,
  PRIMARY_NAV_ITEMS,
} from "./nav-items";

describe("mobile navigation split", () => {
  it("accounts for every primary destination exactly once", () => {
    const mobile = [...MOBILE_PRIMARY_NAV_ITEMS, ...MOBILE_SECONDARY_NAV_ITEMS];
    expect(mobile).toHaveLength(PRIMARY_NAV_ITEMS.length);
    expect(new Set(mobile.map((item) => item.key)).size).toBe(PRIMARY_NAV_ITEMS.length);
    expect(new Set(mobile.map((item) => item.key))).toEqual(
      new Set(PRIMARY_NAV_ITEMS.map((item) => item.key)),
    );
  });

  it("pins the exact bar and More contents, in canonical rail order", () => {
    expect(MOBILE_PRIMARY_NAV_ITEMS.map((item) => item.key)).toEqual([
      "home",
      "spensa",
      "cash-flow",
      "goals",
    ]);
    expect(MOBILE_SECONDARY_NAV_ITEMS.map((item) => item.key)).toEqual([
      "plans",
      "smart-save",
      "vehicles",
      "settings",
    ]);
  });
});
