import { describe, it, expect } from "vitest";
import { logoDevCandidateMatches, isValidDomain } from "./logo-dev-merchant-matcher";

describe("isValidDomain", () => {
  it("accepts valid domains", () => {
    expect(isValidDomain("swiggy.com")).toBe(true);
    expect(isValidDomain("irctc.co.in")).toBe(true);
    expect(isValidDomain("blinkit.com")).toBe(true);
    expect(isValidDomain("zepto.in")).toBe(true);
    expect(isValidDomain("jio.com")).toBe(true);
  });

  it("rejects invalid domains", () => {
    expect(isValidDomain("")).toBe(false);
    expect(isValidDomain("nodot")).toBe(false);
    expect(isValidDomain("ex.c")).toBe(false); // TLD too short
    expect(isValidDomain("http://example.com")).toBe(false); // has protocol
    expect(isValidDomain("ab.co")).toBe(true); // 2-letter domain is valid
  });
});

describe("logoDevCandidateMatches — exact matches should return true", () => {
  it("Blinkit", () => expect(logoDevCandidateMatches("Blinkit", "Blinkit", "blinkit.com")).toBe(true));
  it("Zepto", () => expect(logoDevCandidateMatches("Zepto", "Zepto", "zepto.in")).toBe(true));
  it("Zomato", () => expect(logoDevCandidateMatches("Zomato", "Zomato", "zomato.com")).toBe(true));
  it("Swiggy", () => expect(logoDevCandidateMatches("Swiggy", "Swiggy", "swiggy.com")).toBe(true));
  it("Flipkart", () => expect(logoDevCandidateMatches("Flipkart", "Flipkart", "flipkart.com")).toBe(true));
  it("Jio", () => expect(logoDevCandidateMatches("Jio", "Jio", "jio.com")).toBe(true));
  it("Uber", () => expect(logoDevCandidateMatches("Uber", "Uber", "uber.com")).toBe(true));
  it("IRCTC", () => expect(logoDevCandidateMatches("IRCTC", "IRCTC", "irctc.co.in")).toBe(true));
  it("case-insensitive", () => expect(logoDevCandidateMatches("swiggy", "SWIGGY", "swiggy.com")).toBe(true));
  it("punctuation stripped", () => expect(logoDevCandidateMatches("Swiggy!", "Swiggy", "swiggy.com")).toBe(true));
});

describe("logoDevCandidateMatches — fuzzy match (Levenshtein ≤1, both ≥5 chars) should return true", () => {
  it("Swiggy vs Swiggys (trailing s)", () => {
    expect(logoDevCandidateMatches("Swiggy", "Swiggys", "swiggy.com")).toBe(true);
  });
  it("Flipkart vs Flipkartz (1 extra char)", () => {
    expect(logoDevCandidateMatches("Flipkart", "Flipkartz", "flipkart.com")).toBe(true);
  });
  it("Blinkit vs Blinkits", () => {
    expect(logoDevCandidateMatches("Blinkit", "Blinkits", "blinkit.com")).toBe(true);
  });
});

describe("logoDevCandidateMatches — false matches should return false", () => {
  it("completely different brands", () => {
    expect(logoDevCandidateMatches("Swiggy", "Amazon", "amazon.com")).toBe(false);
  });

  it("generic candidate name 'Pay'", () => {
    expect(logoDevCandidateMatches("GooglePay", "Pay", "pay.com")).toBe(false);
  });

  it("generic candidate name 'Store'", () => {
    expect(logoDevCandidateMatches("Apple", "Store", "store.com")).toBe(false);
  });

  it("generic candidate name 'App'", () => {
    expect(logoDevCandidateMatches("MyApp", "App", "app.com")).toBe(false);
  });

  it("invalid domain", () => {
    expect(logoDevCandidateMatches("Swiggy", "Swiggy", "nodot")).toBe(false);
  });

  it("very short names (< 3 chars) rejected", () => {
    expect(logoDevCandidateMatches("AB", "AB", "ab.com")).toBe(false);
  });

  it("short names (3-4 chars) with 1 edit do NOT fuzzy match", () => {
    // "Jio" (3 chars) vs "Gio" (3 chars): Levenshtein=1 but < 5 chars
    expect(logoDevCandidateMatches("Jio", "Gio", "gio.com")).toBe(false);
    // "Uber" (4 chars) vs "Uder" (4 chars): Levenshtein=1 but < 5 chars
    expect(logoDevCandidateMatches("Uber", "Uder", "uder.com")).toBe(false);
  });

  it("partial brand vs full company name does not match", () => {
    // "Swiggy" (6 chars) vs "Swiggy India" → slug "swiggyindia" (11 chars)
    // Levenshtein distance is 5, way above threshold
    expect(logoDevCandidateMatches("Swiggy", "Swiggy India", "swiggy.in")).toBe(false);
  });

  it("domain with protocol rejected", () => {
    expect(logoDevCandidateMatches("Blinkit", "Blinkit", "https://blinkit.com")).toBe(false);
  });

  it("two-edit fuzzy distance rejected", () => {
    // "Swiggy" vs "Swiggyz" = 1 edit (passes), vs "Swiggyzy" = 2 edits (fails)
    expect(logoDevCandidateMatches("Swiggy", "Swiggyzx", "other.com")).toBe(false);
  });
});
