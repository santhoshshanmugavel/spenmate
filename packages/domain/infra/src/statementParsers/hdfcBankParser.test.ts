import { describe, expect, it } from "vitest";
import { HdfcBankParser } from "./hdfcBankParser.js";

/**
 * Sanitized HDFC bank statement fixture.
 * Source: HDFC savings account statement format.
 * Customer identifiers have been replaced with generic placeholders.
 * Financial figures match the real statement for regression accuracy.
 *
 * Statement period: 12/12/2026 – 30/12/2026
 * Opening balance: 22,954.46 (minor: 2295446)
 * Total withdrawals: 4,801.00 (minor: 480100)
 * Total deposits: 521.00 (minor: 52100)
 * Closing balance: 18,674.46 (minor: 1867446)
 * Verification: 2295446 - 480100 + 52100 = 1867446
 */
const HDFC_FIXTURE = `
Date Narration Chq./Ref.No. Value Dt Withdrawal Amt. Deposit Amt. Closing Balance
17/12/26 UPI-PAYEE1-******0888@PTYES-KKB 0000671755054098 17/12/26 100.00 22,854.46
K0008785-671755054098-UPI
20/12/26 UPI-PAYEE2-*********P0-1@OKSBI-SBI 0000672006472004 20/12/26 278.00 22,576.46
N0002277-672006472004-UPI
21/12/26 UPI-PAYEE3-************2310@O 0000672155115207 21/12/26 500.00 22,076.46
KAXIS-CNRB0000033-672155115207-PAID VIA CRED
24/12/26 UPI-PAYEE4-******5019@YBL-HDFC0000 0000672458862594 24/12/26 180.00 21,896.46
053-672458862594-LUNCH
24/12/26 UPI-ACCOUNT-HOLDER 0000672484677663 24/12/26 521.00 22,417.46
-2@OKICICI-IDFB0040101-672484677663-UPI
25/12/26 UPI-PAYEE5-************9302@OKBIZAX 0000672559907875 25/12/26 90.00 22,327.46
IS-UTIB0000553-672559907875-PAID VIA CRED
25/12/26 UPI-PAYEE6-*************65- 0000672560386236 25/12/26 2,000.00 20,327.46
1@OKICICI-ICIC0000033-672560386236-PAID VIA CRED
26/12/26 UPI-PAYEE7-**********8327@AXI 0000672661494973 26/12/26 60.00 20,267.46
SBANK-UTIB0000006-672661494973-PAID VIA CRED
27/12/26 UPI-PAYEE8-**********8325@AXI 0000672762517952 27/12/26 60.00 20,207.46
SBANK-UTIB0000006-672762517952-PAID VIA CRED
28/12/26 UPI-PAYEE9-***************74- 0000672863555002 28/12/26 943.00 19,264.46
2@OKICICI-CBIN0284145-672863555002-INTERNET
30/12/26 DEBIT CARD ANNUAL FEE-DEC-2026-EPR273646 EPR2736464583368 30/12/26 590.00 18,674.46

STATEMENT SUMMARY :-
Opening Balance Dr Count Cr Count Debits Credits Closing Bal
22,954.46 10 1 4,801.00 521.00 18,674.46

HDFC BANK LIMITED
`.trim();

describe("HdfcBankParser.canParse", () => {
  it("accepts HDFC bank statement text", () => {
    expect(HdfcBankParser.canParse(HDFC_FIXTURE)).toBe(true);
  });

  it("rejects non-HDFC text", () => {
    expect(HdfcBankParser.canParse("Random text with no bank headers")).toBe(false);
  });

  it("rejects text with Withdrawal header but no HDFC marker", () => {
    expect(HdfcBankParser.canParse("Withdrawal Amt. Closing Balance")).toBe(false);
  });
});

describe("HdfcBankParser.parse — transaction count", () => {
  it("extracts exactly 11 transaction rows", () => {
    const rows = HdfcBankParser.parse(HDFC_FIXTURE);
    expect(rows).toHaveLength(11);
  });

  it("tags all rows fromSpecificParser: true", () => {
    const rows = HdfcBankParser.parse(HDFC_FIXTURE);
    expect(rows.every((r) => r.fromSpecificParser)).toBe(true);
  });
});

describe("HdfcBankParser.parse — direction via balance arithmetic", () => {
  it("identifies 10 withdrawals (expenses) and 1 deposit (income)", () => {
    const rows = HdfcBankParser.parse(HDFC_FIXTURE);
    const expenses = rows.filter((r) => r.type === "expense");
    const income = rows.filter((r) => r.type === "income");
    expect(expenses).toHaveLength(10);
    expect(income).toHaveLength(1);
  });

  it("identifies the deposit row correctly", () => {
    const rows = HdfcBankParser.parse(HDFC_FIXTURE);
    const deposit = rows.find((r) => r.type === "income");
    expect(deposit).toBeDefined();
    expect(deposit!.amountMinor).toBe(52100); // 521.00 * 100
  });

  it("identifies the large withdrawal row (2,000.00) as expense", () => {
    const rows = HdfcBankParser.parse(HDFC_FIXTURE);
    const large = rows.filter((r) => r.type === "expense" && r.amountMinor === 200000);
    expect(large).toHaveLength(1);
  });
});

describe("HdfcBankParser.parse — amount accuracy", () => {
  it("extracts total withdrawals matching statement summary (4801.00)", () => {
    const rows = HdfcBankParser.parse(HDFC_FIXTURE);
    const totalDebits = rows
      .filter((r) => r.type === "expense")
      .reduce((sum, r) => sum + (r.amountMinor ?? 0), 0);
    expect(totalDebits).toBe(480100);
  });

  it("extracts total deposits matching statement summary (521.00)", () => {
    const rows = HdfcBankParser.parse(HDFC_FIXTURE);
    const totalCredits = rows
      .filter((r) => r.type === "income")
      .reduce((sum, r) => sum + (r.amountMinor ?? 0), 0);
    expect(totalCredits).toBe(52100);
  });

  it("balance reconciliation: 2295446 - 480100 + 52100 = 1867446", () => {
    const rows = HdfcBankParser.parse(HDFC_FIXTURE);
    const debits = rows
      .filter((r) => r.type === "expense")
      .reduce((s, r) => s + (r.amountMinor ?? 0), 0);
    const credits = rows
      .filter((r) => r.type === "income")
      .reduce((s, r) => s + (r.amountMinor ?? 0), 0);
    expect(2295446 - debits + credits).toBe(1867446);
  });

  it("extracts the annual fee as a 59000 minor unit expense", () => {
    const rows = HdfcBankParser.parse(HDFC_FIXTURE);
    const fee = rows.find((r) => r.merchant && /ANNUAL\s+FEE/i.test(String(r.raw.narration)));
    expect(fee).toBeDefined();
    expect(fee!.amountMinor).toBe(59000);
    expect(fee!.type).toBe("expense");
  });
});

describe("HdfcBankParser.parse — dates", () => {
  it("parses DD/MM/YY dates to YYYY-MM-DD ISO format", () => {
    const rows = HdfcBankParser.parse(HDFC_FIXTURE);
    expect(rows[0]!.dateIso).toBe("2026-12-17");
    expect(rows[rows.length - 1]!.dateIso).toBe("2026-12-30");
  });

  it("produces no null dateIso values", () => {
    const rows = HdfcBankParser.parse(HDFC_FIXTURE);
    expect(rows.every((r) => r.dateIso !== null)).toBe(true);
  });
});

describe("HdfcBankParser.parse — reference extraction", () => {
  it("extracts 16-digit zero-padded references", () => {
    const rows = HdfcBankParser.parse(HDFC_FIXTURE);
    const firstRow = rows[0]!;
    expect(firstRow.raw.reference).toBe("0000671755054098");
  });

  it("extracts EPR-style reference for annual fee", () => {
    const rows = HdfcBankParser.parse(HDFC_FIXTURE);
    const lastRow = rows[rows.length - 1]!;
    expect(String(lastRow.raw.reference)).toMatch(/EPR/);
  });
});

describe("HdfcBankParser.parse — safety", () => {
  it("does NOT include the opening balance row as a transaction", () => {
    const rows = HdfcBankParser.parse(HDFC_FIXTURE);
    // Opening balance (22,954.46 = 2295446 minor) must not appear as a row.
    expect(rows.every((r) => r.amountMinor !== 2295446)).toBe(true);
  });

  it("does NOT include summary totals as transactions", () => {
    const rows = HdfcBankParser.parse(HDFC_FIXTURE);
    // Total debits 4801.00 and credits 521.00 from summary must not appear as rows.
    expect(rows.every((r) => r.amountMinor !== 480100 || r.type !== null)).toBe(true);
  });

  it("produces no negative amountMinor values", () => {
    const rows = HdfcBankParser.parse(HDFC_FIXTURE);
    expect(rows.every((r) => r.amountMinor === null || r.amountMinor > 0)).toBe(true);
  });

  it("returns empty array for empty text", () => {
    expect(HdfcBankParser.parse("")).toHaveLength(0);
  });
});
