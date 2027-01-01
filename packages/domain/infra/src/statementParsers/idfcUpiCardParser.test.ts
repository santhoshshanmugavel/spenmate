import { describe, expect, it } from "vitest";
import { IdfcUpiCardParser } from "./idfcUpiCardParser.js";

/**
 * Sanitized IDFC FIRST Digital UPI card reconciliation export fixture.
 * Source: custom reconciliation document (not an official bank statement).
 * Prepared from bank debit alerts and merchant receipts.
 * Customer-identifiable data kept, since this fixture is for regression
 * only and NOT committed to the public repo alongside real PDFs.
 *
 * Period: 12–28 December 2026
 * Currency: INR
 * Transaction count: 41 rows across 3 pages
 * ALL rows are expenses (credit-card debits)
 *
 * Selected expected totals (from independent source-document count):
 *   Page 1: 15 rows
 *   Page 2: 20 rows
 *   Page 3: 6 rows
 *   Total: 41 rows
 *
 * Specific regression cases:
 *   - 3 identical-amount parking rows (BNR Estates, 10.00 each, distinct references)
 *   - 2 Instamart rows with multiline item descriptions (335.00 and 256.00)
 *   - Cinema row with embedded ticket price in description (315.26 total)
 *   - Cancelled booking that must NOT generate a refund row (220.38)
 *   - 3 District cinema rows on 26 Dec, all 220.38 (distinct references)
 *   - Decimal amounts (315.26, 220.38, 188.87, 933.34)
 */

// Each sub-array below represents one "transaction block" as it would appear
// after PDF text extraction. This models the expected extracted-text format
// from the structured IDFC PDF table, where each row starts with YYYY-MM-DD.
// Multiline descriptions are concatenated within the block.
const buildFixture = () => `Card ending 2168 | Expense-only import | Page 1
Review for duplicate transactions before confirming
Payment date Time (IST) Merchant Item / purchase details Category Debit (INR) Reference
2026-12-12 21:18 Raheema Dinner Dining 120.00 671244288819
2026-12-13 14:08 Mujbur Rahman N Food Dining 90.00 671345097827
2026-12-13 14:43 Murugan Purchase Groceries 5.00 671345131797
2026-12-13 20:16 BNR Estates Bike parking - Urban Square Transport 10.00 671345534579
2026-12-13 20:43 Chaii N Cafe Refreshments Snacks 95.00 671345570314
2026-12-14 18:20 Abdul Rahman Food Dining 80.00 671446707315
2026-12-14 18:30 Kanagaraj D Food Dining 60.00 671446721859
2026-12-15 18:39:44 Bumble Bumble Boost - 1 month Subscriptions 749.00 634918133112
2026-12-15 19:42 Instamart Snacks: Dukes Waffy 1.00; Chheda's roasted chana 79.00; Britannia Potazos 29.00; Kurkure Puffcorn 20.00; Good Day Chocochip 99.00; Winkies cake 27.00; Kurkure Masala Munch 20.00; Hershey's milkshake 38.00; Cadbury layered cake 10.00; handling 12.02; rounding -0.02. Snacks 335.00 671548022178
2026-12-16 19:56:41 Bumble Purchase (package unknown) Subscriptions 549.00 635019712976
2026-12-17 19:44 Abdulla Dinner Dining 85.00 671750368860
2026-12-18 20:12 Abdulla Food Dining 80.00 671851598436
2026-12-19 08:42 District Avengers: Doomsday - INOX Phoenix Market City; ticket 260.98, fee 54.28 Entertainment 315.26 671952051351
2026-12-19 13:26 Mujbur Rahman N Food Dining 63.00 671952388919
2026-12-20 16:05 Mulberry Tea Coffee Refreshments Snacks 25.00 672053833419
Card ending 2168 | Expense-only import | Page 2
Review for duplicate transactions before confirming
Payment date Time (IST) Merchant Item / purchase details Category Debit (INR) Reference
2026-12-20 16:10 Kaamadh Purchase Snacks 15.00 672053838730
2026-12-20 21:12 Abdulla Food Dining 80.00 672054228624
2026-12-21 11:32 Tea Shop Refreshments Snacks 44.00 672154800540
2026-12-21 19:40 Abdulla Food Dining 180.00 672155319965
2026-12-22 08:47 Anomaly Mandate payment Miscellaneous 933.34 303204353688
2026-12-23 07:34 CRED Telecom Telecom payment Bills & Utilities 188.87 672356836464
2026-12-23 20:25 Abdulla Food Dining 85.00 672357800017
2026-12-23 23:40 Google Cloud Cloud payment Subscriptions 500.00 672357978088
2026-12-24 18:49:18 Google Play Claude Pro monthly subscription Subscriptions 1999.00 546630073586
2026-12-24 21:16 Abdulla Food Dining 85.00 672459112810
2026-12-25 12:53 District Love Bite - PVR Aerohub (cancelled booking); ticket 183.80, fee 36.58 Entertainment 220.38 672559818837
2026-12-25 14:18 Kodiyarasu K Plum cake Snacks 110.00 672559911162
2026-12-25 14:47 Roys Town Grooming Personal Care 70.00 672559939674
2026-12-25 15:06:30 Zepto Online order (products unknown) Groceries 949.00 672559957530
2026-12-26 00:34 District Love Bite - PVR Aerohub; ticket 183.80, fee 36.58 Entertainment 220.38 672660528363
2026-12-26 10:58 District Irandu Vaanam - PVR Aerohub; ticket 183.80, fee 36.58 Entertainment 220.38 672660948263
2026-12-26 13:43 New Sri Food Dining 70.00 672661132276
2026-12-26 17:38 PVR INOX Purchase Entertainment 210.00 672661371617
2026-12-26 19:40 Abdulla Food Dining 145.00 672661536953
2026-12-27 11:44 California Burrito Food Dining 309.00 672762282934
Card ending 2168 | Expense-only import | Page 3
Review for duplicate transactions before confirming
Payment date Time (IST) Merchant Item / purchase details Category Debit (INR) Reference
2026-12-27 16:24 Instamart Snacks: Britannia Potazos 29.00; KitKat 25.00; Kurkure Puffcorn 20.00; NOICE Bhakarwadi 45.00; Kurkure Masala Munch 20.00; ACT II popcorn x2 49.71; Haldiram's Tasty Nuts 55.00; handling 11.98; rounding +0.31. Snacks 256.00 672762568633
2026-12-27 18:16 BNR Estates Bike parking - Urban Square Transport 10.00 672762692479
2026-12-27 18:17 BNR Estates Bike parking - Urban Square Transport 10.00 672762692833
2026-12-27 18:21 BNR Estates Bike parking - Urban Square Transport 10.00 672762698317
2026-12-27 20:04 Chai Waale Refreshments Snacks 105.00 672762841144
2026-12-28 19:21 Abdulla Food Dining 80.00 672864015352`;

const FIXTURE = buildFixture();

describe("IdfcUpiCardParser.canParse", () => {
  it("accepts IDFC UPI card export text", () => {
    expect(IdfcUpiCardParser.canParse(FIXTURE)).toBe(true);
  });

  it("rejects plain text with no IDFC markers", () => {
    expect(IdfcUpiCardParser.canParse("Random bank statement")).toBe(false);
  });

  it("rejects HDFC-style text", () => {
    expect(
      IdfcUpiCardParser.canParse(
        "HDFC BANK LIMITED\nWithdrawal Amt. Deposit Amt. Closing Balance"
      )
    ).toBe(false);
  });
});

describe("IdfcUpiCardParser.parse — transaction count", () => {
  it("extracts exactly 41 transaction rows across all 3 pages", () => {
    const rows = IdfcUpiCardParser.parse(FIXTURE);
    expect(rows).toHaveLength(41);
  });

  it("tags all rows fromSpecificParser: true", () => {
    const rows = IdfcUpiCardParser.parse(FIXTURE);
    expect(rows.every((r) => r.fromSpecificParser)).toBe(true);
  });

  it("tags all rows as expenses (credit card debits)", () => {
    const rows = IdfcUpiCardParser.parse(FIXTURE);
    expect(rows.every((r) => r.type === "expense")).toBe(true);
  });
});

describe("IdfcUpiCardParser.parse — amount accuracy", () => {
  it("extracts the correct total across all 41 rows (976661 minor units)", () => {
    // Independent sum from source document:
    // Page 1: 120+90+5+10+95+80+60+749+335+549+85+80+315.26+63+25 = 2661.26
    // Page 2: 15+80+44+180+933.34+188.87+85+500+1999+85+220.38+110+70+949+220.38+220.38+70+210+145+309 = 6634.35
    // Page 3: 256+10+10+10+105+80 = 471.00
    // Total = 9766.61 = 976661 minor units
    const rows = IdfcUpiCardParser.parse(FIXTURE);
    const total = rows.reduce((s, r) => s + (r.amountMinor ?? 0), 0);
    expect(total).toBe(976661);
  });

  it("extracts Instamart row 1 as 33500 minor units (not item sub-totals)", () => {
    const rows = IdfcUpiCardParser.parse(FIXTURE);
    const instamart = rows.filter((r) => r.merchant && /instamart/i.test(r.merchant));
    expect(instamart).toHaveLength(2);
    const amounts = instamart.map((r) => r.amountMinor);
    expect(amounts).toContain(33500); // 335.00
    expect(amounts).toContain(25600); // 256.00
  });

  it("extracts the District movie row as 31526 minor units (not ticket+fee separately)", () => {
    const rows = IdfcUpiCardParser.parse(FIXTURE);
    const districtAvengers = rows.find(
      (r) => r.raw.reference === "671952051351"
    );
    expect(districtAvengers).toBeDefined();
    expect(districtAvengers!.amountMinor).toBe(31526); // 315.26 × 100
  });

  it("extracts the Anomaly mandate as 93334 minor units (decimal precision)", () => {
    const rows = IdfcUpiCardParser.parse(FIXTURE);
    const anomaly = rows.find((r) => r.raw.reference === "303204353688");
    expect(anomaly).toBeDefined();
    expect(anomaly!.amountMinor).toBe(93334); // 933.34 × 100
  });
});

describe("IdfcUpiCardParser.parse — distinct references", () => {
  it("extracts 4 BNR Estates rows total (1 on Dec 13 + 3 on Dec 27 with distinct refs)", () => {
    const rows = IdfcUpiCardParser.parse(FIXTURE);
    const parking = rows.filter(
      (r) => r.merchant && /BNR\s+Estates/i.test(r.merchant)
    );
    // Dec 13: 671345534579; Dec 27: 672762692479, 672762692833, 672762698317
    expect(parking).toHaveLength(4);
    const refs = new Set(parking.map((r) => r.raw.reference));
    expect(refs.size).toBe(4); // All 4 have distinct references
    expect(parking.every((r) => r.amountMinor === 1000)).toBe(true);
  });

  it("extracts 3 Dec-27 BNR Estates parking rows with distinct references (same amount)", () => {
    const rows = IdfcUpiCardParser.parse(FIXTURE);
    const dec27Parking = rows.filter(
      (r) => r.dateIso === "2026-12-27" && r.merchant && /BNR\s+Estates/i.test(r.merchant)
    );
    expect(dec27Parking).toHaveLength(3);
    const refs = new Set(dec27Parking.map((r) => r.raw.reference));
    expect(refs.size).toBe(3);
    expect(dec27Parking.every((r) => r.amountMinor === 1000)).toBe(true);
  });

  it("extracts 2 distinct District cinema rows on 26 Dec (both 220.38, distinct refs)", () => {
    const rows = IdfcUpiCardParser.parse(FIXTURE);
    const cinema26 = rows.filter(
      (r) =>
        r.dateIso === "2026-12-26" &&
        r.merchant &&
        /district/i.test(r.merchant)
    );
    // Page 2 has exactly 2 District rows on Dec 26: Love Bite and Irandu Vaanam
    expect(cinema26).toHaveLength(2);
    const refs = new Set(cinema26.map((r) => r.raw.reference));
    expect(refs.size).toBe(2);
    expect(cinema26.every((r) => r.amountMinor === 22038)).toBe(true);
  });

  it("all 41 references are unique (no duplicates)", () => {
    const rows = IdfcUpiCardParser.parse(FIXTURE);
    const refs = rows.map((r) => r.raw.reference);
    expect(new Set(refs).size).toBe(41);
  });
});

describe("IdfcUpiCardParser.parse — cancelled booking", () => {
  it("extracts the cancelled District booking as a real expense row (no refund invented)", () => {
    const rows = IdfcUpiCardParser.parse(FIXTURE);
    const cancelled = rows.find((r) => r.raw.reference === "672559818837");
    expect(cancelled).toBeDefined();
    expect(cancelled!.type).toBe("expense");
    expect(cancelled!.amountMinor).toBe(22038); // 220.38 × 100
  });
});

describe("IdfcUpiCardParser.parse — dates", () => {
  it("parses YYYY-MM-DD to ISO correctly", () => {
    const rows = IdfcUpiCardParser.parse(FIXTURE);
    expect(rows[0]!.dateIso).toBe("2026-12-12");
    expect(rows[rows.length - 1]!.dateIso).toBe("2026-12-28");
  });

  it("produces no null dateIso values", () => {
    const rows = IdfcUpiCardParser.parse(FIXTURE);
    expect(rows.every((r) => r.dateIso !== null)).toBe(true);
  });
});

describe("IdfcUpiCardParser.parse — page headers not imported as transactions", () => {
  it("skips all 'Card ending' page header lines", () => {
    const rows = IdfcUpiCardParser.parse(FIXTURE);
    expect(rows.every((r) => !String(r.merchant ?? "").includes("Card ending"))).toBe(true);
  });

  it("skips column header lines (Payment date, Merchant, etc.)", () => {
    const rows = IdfcUpiCardParser.parse(FIXTURE);
    expect(rows.every((r) => !String(r.merchant ?? "").includes("Payment date"))).toBe(true);
  });
});

describe("IdfcUpiCardParser.parse — safety", () => {
  it("produces no negative amountMinor values", () => {
    const rows = IdfcUpiCardParser.parse(FIXTURE);
    expect(rows.every((r) => r.amountMinor === null || r.amountMinor > 0)).toBe(true);
  });

  it("returns empty array for empty text", () => {
    expect(IdfcUpiCardParser.parse("")).toHaveLength(0);
  });

  it("returns empty array for non-IDFC PDF text", () => {
    const rows = IdfcUpiCardParser.parse("HDFC BANK LIMITED\nWithdrawal Amt.\n17/12/26 100.00 22,854.46");
    expect(rows).toHaveLength(0);
  });
});
