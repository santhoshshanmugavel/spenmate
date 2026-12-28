import { describe, expect, it } from "vitest";
import { normalizeMerchantName, extractDomainHint } from "./merchantNormalizer.js";

describe("normalizeMerchantName", () => {
  it.each([
    ["Instamart", "instamart"],
    ["INSTAMART", "instamart"],
    ["Swiggy Instamart Online", "swiggy instamart online"],
    ["Instamart order #261211IMALR00409", "instamart"],
    ["Instamart REF: 261211IMALR00409", "instamart"],
    ["Instamart 123456789", "instamart"],
    ["Instamart Pharmacy", "instamart pharmacy"],
    ["Amazon Forest Shop", "amazon forest shop"],
  ])("normalizes %s conservatively", (raw, expected) => {
    expect(normalizeMerchantName(raw)).toBe(expected);
  });
  // UPI descriptors
  it("strips UPI/ prefix", () => {
    expect(normalizeMerchantName("UPI/SWIGGY/9876543210")).toBe("swiggy");
  });
  it("strips upi- prefix lowercase", () => {
    expect(normalizeMerchantName("upi-phonepe")).toBe("phonepe");
  });
  it("strips IMPS prefix", () => {
    expect(normalizeMerchantName("IMPS/HDFC BANK/REF123")).toBe("hdfc bank");
  });
  it("strips NEFT prefix", () => {
    expect(normalizeMerchantName("NEFT/AMAZON")).toBe("amazon");
  });
  it("takes only first segment before /", () => {
    expect(normalizeMerchantName("SWIGGY/9876543210/FOOD")).toBe("swiggy");
  });

  // Bank names
  it("normalizes HDFC Bank Ltd", () => {
    expect(normalizeMerchantName("HDFC Bank Ltd")).toBe("hdfc bank");
  });
  it("normalizes State Bank of India", () => {
    expect(normalizeMerchantName("State Bank of India")).toBe("state bank of india");
  });
  it("strips trailing pvt ltd", () => {
    expect(normalizeMerchantName("Swiggy Pvt Ltd")).toBe("swiggy");
  });
  it("strips trailing Technologies Ltd", () => {
    expect(normalizeMerchantName("Infosys Technologies Ltd")).toBe("infosys");
  });
  it("preserves multi-word names after noise stripping", () => {
    expect(normalizeMerchantName("One97 Communications Ltd")).toBe("one97 communications");
  });

  // Punctuation
  it("removes punctuation", () => {
    expect(normalizeMerchantName("Netflix, Inc.")).toBe("netflix");
  });
  it("collapses extra whitespace", () => {
    expect(normalizeMerchantName("  ZOMATO   FOOD  ")).toBe("zomato food");
  });
  it("lowercases", () => {
    expect(normalizeMerchantName("AMAZON IN")).toBe("amazon in");
  });
  it("strips asterisks and special chars", () => {
    expect(normalizeMerchantName("*UBER* INDIA")).toBe("uber india");
  });

  // Edge cases
  it("returns empty string for empty input", () => {
    expect(normalizeMerchantName("")).toBe("");
  });
  it("returns empty string for whitespace-only input", () => {
    expect(normalizeMerchantName("   ")).toBe("");
  });
  it("handles single word", () => {
    expect(normalizeMerchantName("Paytm")).toBe("paytm");
  });
  it("preserves internal hyphen in compound names", () => {
    expect(normalizeMerchantName("Ola-Cabs")).toBe("ola-cabs");
  });
  it("UPI reference suffix stripped", () => {
    expect(normalizeMerchantName("HDFC-TXN123ABC")).toBe("hdfc");
  });

  // Domain TLD stripping (added Phase 5: district.in → district)
  it("strips .in TLD suffix", () => {
    expect(normalizeMerchantName("district.in")).toBe("district");
  });
  it("strips .com TLD suffix", () => {
    expect(normalizeMerchantName("bookmyshow.com")).toBe("bookmyshow");
  });
  it("strips .co.in TLD suffix", () => {
    expect(normalizeMerchantName("irctc.co.in")).toBe("irctc");
  });
  it("handles mixed case TLD", () => {
    expect(normalizeMerchantName("District.In")).toBe("district");
  });
  it("preserves .india as not a TLD", () => {
    expect(normalizeMerchantName("amazon.india")).toBe("amazon india");
  });
  it("preserves mid-string dots as word separators (not TLD)", () => {
    // ".cabs" is 4 chars, not a TLD — the dot splits into two words.
    expect(normalizeMerchantName("ola.cabs")).toBe("ola cabs");
  });

  // Domain hint extraction
  describe("extractDomainHint", () => {
    it("extracts .com domain", () => {
      expect(extractDomainHint("Visit swiggy.com for details")).toBe("swiggy.com");
    });
    it("strips www prefix", () => {
      expect(extractDomainHint("www.netflix.com")).toBe("netflix.com");
    });
    it("returns null when no domain present", () => {
      expect(extractDomainHint("No domain here")).toBeNull();
    });
    it("returns null for empty string", () => {
      expect(extractDomainHint("")).toBeNull();
    });
    it("extracts .co.in domain", () => {
      expect(extractDomainHint("irctc.co.in booking")).toBe("irctc.co.in");
    });

    it("stays fast on a long adversarial string with no '.' (regression guard)", () => {
      // No current production caller passes unbounded text (merchantSchema
      // caps raw names at 120 chars), but a future caller wiring up
      // rawDescription (currently dead code) must not reintroduce quadratic
      // backtracking. Bounded [a-z0-9-]{1,63} keeps this linear.
      const adversarial = "a".repeat(50_000);
      const start = performance.now();
      const result = extractDomainHint(adversarial);
      const elapsed = performance.now() - start;
      expect(result).toBeNull();
      expect(elapsed).toBeLessThan(100);
    });
  });
});
