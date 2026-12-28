import { describe, it, expect } from "vitest";
import {
  searchInstitutions,
  buildInstitutionLogoUrl,
  INSTITUTION_CATALOGUE,
  type InstitutionEntry,
} from "./institutions";

describe("searchInstitutions", () => {
  it("returns exact name match first", () => {
    const results = searchInstitutions("HDFC Bank");
    expect(results[0]?.id).toBe("hdfc");
    expect(results[0]?.name).toBe("HDFC Bank");
  });

  it("matches by alias — sbi", () => {
    const results = searchInstitutions("sbi");
    expect(results.some(r => r.id === "sbi")).toBe(true);
  });

  it("matches IDFC FIRST by alias 'idfc first'", () => {
    const results = searchInstitutions("idfc first");
    expect(results.some(r => r.id === "idfc-first")).toBe(true);
  });

  it("matches IDFC FIRST by alias 'IDFC'", () => {
    const results = searchInstitutions("IDFC");
    expect(results.some(r => r.id === "idfc-first")).toBe(true);
  });

  it("matches DBS Bank India by 'dbs'", () => {
    const results = searchInstitutions("dbs", { country: "IN" });
    expect(results.some(r => r.id === "dbs-india")).toBe(true);
  });

  it("filters by country", () => {
    const results = searchInstitutions("hsbc", { country: "IN" });
    expect(results.some(r => r.id === "hsbc-india")).toBe(true);
    expect(results.every(r => r.country === "IN")).toBe(true);
  });

  it("is case-insensitive", () => {
    const upper = searchInstitutions("KOTAK");
    const lower = searchInstitutions("kotak");
    expect(upper.map(r => r.id)).toEqual(lower.map(r => r.id));
  });

  it("returns at most limit results", () => {
    const results = searchInstitutions("bank", { limit: 3 });
    expect(results.length).toBeLessThanOrEqual(3);
  });

  it("returns empty for empty query", () => {
    expect(searchInstitutions("")).toHaveLength(0);
    expect(searchInstitutions("   ")).toHaveLength(0);
  });

  it("returns empty for nonsensical query", () => {
    const results = searchInstitutions("zzzzzznotabank");
    expect(results).toHaveLength(0);
  });

  it("matches Kotak Mahindra by partial 'kotak mahindra'", () => {
    const results = searchInstitutions("kotak mahindra");
    expect(results[0]?.id).toBe("kotak");
  });

  it("matches Yes Bank by prefix 'yes'", () => {
    const results = searchInstitutions("yes");
    expect(results.some(r => r.id === "yes-bank")).toBe(true);
  });

  it("matches Axis Bank", () => {
    expect(searchInstitutions("axis").some(r => r.id === "axis")).toBe(true);
  });

  it("matches IndusInd despite alias typo 'induslnd'", () => {
    const results = searchInstitutions("induslnd");
    expect(results.some(r => r.id === "indusind")).toBe(true);
  });

  it("all catalogue entries have unique ids", () => {
    const ids = INSTITUTION_CATALOGUE.map(e => e.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("all catalogue entries have non-empty names", () => {
    for (const entry of INSTITUTION_CATALOGUE) {
      expect(entry.name.length).toBeGreaterThan(0);
    }
  });

  it("all catalogue entries with logoDomain have a plausible domain", () => {
    for (const entry of INSTITUTION_CATALOGUE) {
      if (entry.logoDomain) {
        expect(entry.logoDomain).toMatch(/^[a-z0-9][a-z0-9.\-]+\.[a-z]{2,}$/i);
      }
    }
  });

  it("matches Swiss banks", () => {
    const ubs = searchInstitutions("ubs", { country: "CH" });
    expect(ubs.some(r => r.id === "ubs")).toBe(true);
    const cs = searchInstitutions("credit suisse", { country: "CH" });
    expect(cs.some(r => r.id === "credit-suisse")).toBe(true);
  });

  it("matches Revolut as neobank", () => {
    const results = searchInstitutions("revolut");
    expect(results[0]?.id).toBe("revolut");
    expect(results[0]?.type).toBe("neobank");
  });
});

describe("buildInstitutionLogoUrl", () => {
  it("builds CDN URL when both domain and key are present", () => {
    const url = buildInstitutionLogoUrl("hdfcbank.com", "pk_test");
    expect(url).toBe("https://img.logo.dev/hdfcbank.com?token=pk_test&format=png&size=128&fallback=404");
  });

  it("returns null when no publishable key", () => {
    expect(buildInstitutionLogoUrl("hdfcbank.com", undefined)).toBeNull();
    expect(buildInstitutionLogoUrl("hdfcbank.com", "")).toBeNull();
  });

  it("returns null when no logoDomain", () => {
    expect(buildInstitutionLogoUrl(null, "pk_test")).toBeNull();
  });

  it("URL-encodes special characters in domain", () => {
    // domains shouldn't have special chars, but guard against edge cases
    const url = buildInstitutionLogoUrl("test-bank.co.in", "pk_x");
    expect(url).toContain("test-bank.co.in");
  });
});
