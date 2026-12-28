import { describe, it, expect } from "vitest";
import {
  searchCardProducts,
  CARD_PRODUCT_CATALOGUE,
  CARD_NETWORKS,
  CARD_NETWORK_META,
  type CardNetwork,
} from "./cardProducts";

describe("CARD_NETWORK_META", () => {
  it("has an entry for every network in CARD_NETWORKS", () => {
    for (const n of CARD_NETWORKS) {
      expect(CARD_NETWORK_META[n]).toBeDefined();
      expect(CARD_NETWORK_META[n].id).toBe(n);
    }
  });

  it("all entries have non-empty labels", () => {
    for (const n of CARD_NETWORKS) {
      expect(CARD_NETWORK_META[n].label.length).toBeGreaterThan(0);
      expect(CARD_NETWORK_META[n].shortLabel.length).toBeGreaterThan(0);
    }
  });

  it("includes all owner-approved networks", () => {
    const networks = CARD_NETWORKS as readonly string[];
    expect(networks).toContain("visa");
    expect(networks).toContain("mastercard");
    expect(networks).toContain("amex");
    expect(networks).toContain("discover");
    expect(networks).toContain("diners");
    expect(networks).toContain("jcb");
    expect(networks).toContain("unionpay");
    expect(networks).toContain("rupay");
    expect(networks).toContain("interac");
    expect(networks).toContain("eftpos");
    expect(networks).toContain("cartes_bancaires");
    expect(networks).toContain("elo");
    expect(networks).toContain("nets");
    expect(networks).toContain("other");
  });
});

describe("searchCardProducts", () => {
  it("finds IDFC FIRST Millennia by exact name", () => {
    const results = searchCardProducts("IDFC FIRST Millennia");
    expect(results[0]?.id).toBe("idfc-first-millennia");
  });

  it("finds IDFC cards by issuer 'idfc'", () => {
    const results = searchCardProducts("idfc");
    expect(results.length).toBeGreaterThan(0);
    expect(results.every(r => r.issuer === "IDFC FIRST Bank")).toBe(true);
  });

  it("finds IDFC FIRST Power+ by alias", () => {
    const results = searchCardProducts("idfc power+");
    expect(results.some(r => r.id === "idfc-first-power-plus")).toBe(true);
  });

  it("finds Amazon Pay ICICI by co-brand search", () => {
    const results = searchCardProducts("amazon pay icici");
    expect(results.some(r => r.id === "amazon-pay-icici")).toBe(true);
  });

  it("finds Amazon Pay ICICI by 'amazon'", () => {
    const results = searchCardProducts("amazon");
    expect(results.some(r => r.id === "amazon-pay-icici")).toBe(true);
  });

  it("finds OneCard by fintech name", () => {
    const results = searchCardProducts("onecard");
    expect(results.some(r => r.id === "onecard")).toBe(true);
  });

  it("finds Scapia by fintech name", () => {
    const results = searchCardProducts("scapia");
    expect(results.some(r => r.id === "scapia")).toBe(true);
  });

  it("finds Slice by fintech name", () => {
    const results = searchCardProducts("slice");
    expect(results.some(r => r.id === "slice")).toBe(true);
  });

  it("finds HDFC PIXEL", () => {
    const results = searchCardProducts("hdfc pixel");
    expect(results.some(r => r.id === "hdfc-pixel")).toBe(true);
  });

  it("finds Amex by 'amex'", () => {
    const results = searchCardProducts("amex");
    expect(results.some(r => r.issuer === "American Express")).toBe(true);
  });

  it("finds Amex by 'american express'", () => {
    const results = searchCardProducts("american express");
    expect(results.some(r => r.issuer === "American Express")).toBe(true);
  });

  it("finds Diners Club card via HDFC search", () => {
    const results = searchCardProducts("hdfc diners");
    expect(results.some(r => r.id === "hdfc-diners-club-black")).toBe(true);
  });

  it("is case-insensitive", () => {
    const upper = searchCardProducts("SLICE");
    const lower = searchCardProducts("slice");
    expect(upper.map(r => r.id)).toEqual(lower.map(r => r.id));
  });

  it("returns at most limit results", () => {
    const results = searchCardProducts("credit card", { limit: 3 });
    expect(results.length).toBeLessThanOrEqual(3);
  });

  it("returns empty for nonsensical query", () => {
    expect(searchCardProducts("zzzznotacard")).toHaveLength(0);
  });

  it("returns empty for empty query", () => {
    expect(searchCardProducts("")).toHaveLength(0);
  });

  it("filters by country", () => {
    const results = searchCardProducts("visa", { country: "IN" });
    expect(results.every(r => r.country === "IN")).toBe(true);
  });

  it("all catalogue entries have unique ids", () => {
    const ids = CARD_PRODUCT_CATALOGUE.map(e => e.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("all catalogue entries have at least one network or empty array (never undefined)", () => {
    for (const entry of CARD_PRODUCT_CATALOGUE) {
      expect(Array.isArray(entry.networks)).toBe(true);
      for (const n of entry.networks) {
        expect(CARD_NETWORKS.includes(n as CardNetwork)).toBe(true);
      }
    }
  });

  it("finds DBS cards by 'dbs'", () => {
    const results = searchCardProducts("dbs", { country: "IN" });
    expect(results.some(r => r.issuer === "DBS Bank India")).toBe(true);
  });
});
