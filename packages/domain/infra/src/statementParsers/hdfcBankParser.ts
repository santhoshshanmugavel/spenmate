import { normalizeStagedDate } from "@spencare/domain-core";
import type { RawParsedRow, StatementParser } from "./types.js";

/**
 * HDFC savings/current account bank statement parser.
 *
 * Format: official HDFC Bank PDF statement with columns:
 *   Date | Narration | Chq./Ref.No. | Value Dt | Withdrawal Amt. | Deposit Amt. | Closing Balance
 *
 * Key characteristics:
 * - Date format: DD/MM/YY (two-digit year, century inferred ≥2000)
 * - Narration is multiline — wraps across 2–4 lines in the PDF
 * - The value date and two amounts always appear at the END of the transaction
 *   data block: `VALUE_DATE AMOUNT CLOSING_BALANCE`
 * - Withdrawal and deposit amounts occupy the same visual position in extracted
 *   text (column alignment is lost); direction is derived by balance arithmetic
 * - Opening balance is extracted from the statement summary table
 * - Closing balance row, opening balance row, header row, and summary rows are
 *   NOT transactions and are excluded
 */

// Matches a transaction data line ending with: VALUE_DATE AMOUNT BALANCE
// Examples: "17/12/26 100.00 22,854.46"  "24/12/26 2,000.00 20,327.46"
const DATA_LINE_RE =
  /(\d{2}\/\d{2}\/\d{2})\s+([\d,]+\.\d{2})\s+([\d,]+\.\d{2})\s*$/;

// Matches a date at the start of a line — indicates the start of a new
// transaction block.
const BLOCK_START_RE = /^(\d{2}\/\d{2}\/\d{2})\s/;

// Detects HDFC format: both withdrawal and deposit column headers present.
const DETECT_RE = /Withdrawal\s+Amt\./i;

function parseAmount(token: string): number {
  return Math.round(parseFloat(token.replace(/,/g, "")) * 100);
}

/** Convert DD/MM/YY to ISO date (YYYY-MM-DD), treating YY ≥ 00 as 20xx. */
function hdfcDateToIso(ddmmyy: string): string | null {
  const parts = ddmmyy.split("/");
  if (parts.length !== 3) return null;
  const [dd, mm, yy] = parts;
  if (!dd || !mm || !yy) return null;
  const year = `20${yy}`;
  return normalizeStagedDate(`${dd}/${mm}/${year}`) ?? null;
}

/** Extract opening balance from the statement summary block. */
function extractOpeningBalance(text: string): number | null {
  // The summary table header is: "Opening Balance Dr Count Cr Count ..."
  // followed on the next line by the actual values.
  const summaryHeaderIdx = text.search(/Opening\s+Balance/i);
  if (summaryHeaderIdx === -1) return null;

  // Find the next line after the header.
  const afterHeader = text.slice(summaryHeaderIdx);
  const newlineIdx = afterHeader.indexOf("\n");
  if (newlineIdx === -1) return null;

  const dataLine = afterHeader.slice(newlineIdx + 1).trimStart();
  const firstAmount = dataLine.match(/^([\d,]+\.\d{2})/);
  if (!firstAmount) return null;
  return parseAmount(firstAmount[1]!);
}

/** Clean the narration by removing the reference number and known structural tokens. */
function extractNarration(blockLines: string[]): string {
  const joined = blockLines.join(" ");
  return joined
    .replace(/\d{16}/g, "") // remove 16-digit ref numbers
    .replace(/[A-Z]{3}\d{13}/g, "") // remove EPR-style refs
    .replace(/\d{2}\/\d{2}\/\d{2}/g, "") // remove dates
    .replace(/[\d,]+\.\d{2}/g, "") // remove amounts
    .replace(/\s{2,}/g, " ")
    .trim();
}

export const HdfcBankParser: StatementParser = {
  bankId: "hdfc-bank",

  canParse(extractedText: string): boolean {
    return (
      DETECT_RE.test(extractedText) &&
      /HDFC\s+BANK/i.test(extractedText) &&
      /Closing\s+Balance/i.test(extractedText)
    );
  },

  parse(extractedText: string): RawParsedRow[] {
    const lines = extractedText
      .split(/\r\n|\r|\n/)
      .map((l) => l.trim())
      .filter(Boolean);

    const openingBalanceMinor = extractOpeningBalance(extractedText);
    let prevBalanceMinor = openingBalanceMinor;

    // Group lines into transaction blocks. A new block starts when a line
    // begins with DD/MM/YY. Lines that don't start with a date are
    // continuations of the current block.
    const blocks: { startDate: string; lines: string[] }[] = [];
    let currentBlock: { startDate: string; lines: string[] } | null = null;

    for (const line of lines) {
      const startMatch = line.match(BLOCK_START_RE);
      if (startMatch) {
        if (currentBlock) blocks.push(currentBlock);
        currentBlock = { startDate: startMatch[1]!, lines: [line] };
      } else if (currentBlock) {
        currentBlock.lines.push(line);
      }
    }
    if (currentBlock) blocks.push(currentBlock);

    const rows: RawParsedRow[] = [];

    for (const block of blocks) {
      // Find the transaction data line: the line ending with VALUE_DATE AMOUNT BALANCE.
      let dataLine: string | null = null;
      for (const line of block.lines) {
        if (DATA_LINE_RE.test(line)) {
          dataLine = line;
          // Use the last matching line in the block (some blocks have continuation).
        }
      }
      if (!dataLine) continue;

      const dataMatch = dataLine.match(DATA_LINE_RE);
      if (!dataMatch) continue;

      const [, _valueDate, amountStr, closingStr] = dataMatch;
      const amountMinor = parseAmount(amountStr!);
      const closingBalanceMinor = parseAmount(closingStr!);

      // Determine direction via balance arithmetic.
      let type: "income" | "expense" | null = null;
      if (prevBalanceMinor !== null) {
        const expectedAfterDebit = prevBalanceMinor - amountMinor;
        const expectedAfterCredit = prevBalanceMinor + amountMinor;
        const tolerance = 2; // 2 paise rounding tolerance
        if (Math.abs(expectedAfterDebit - closingBalanceMinor) <= tolerance) {
          type = "expense";
        } else if (
          Math.abs(expectedAfterCredit - closingBalanceMinor) <= tolerance
        ) {
          type = "income";
        }
        // If neither matches within tolerance, leave type null → needs review.
      }

      // Update running balance.
      prevBalanceMinor = closingBalanceMinor;

      const dateIso = hdfcDateToIso(block.startDate);
      // Skip header/summary rows that look like a block start but aren't transactions.
      if (!dateIso) continue;

      // Skip statement summary lines and opening-balance pseudo-rows.
      const firstLine = block.lines[0] ?? "";
      if (
        /Opening\s+Balance/i.test(firstLine) ||
        /statement\s+summary/i.test(firstLine) ||
        /Dr\s+Count/i.test(firstLine)
      ) {
        continue;
      }

      const merchant = extractNarration(block.lines) || null;

      // Extract a reference: prefer the 16-digit zero-padded HDFC ref, then
      // EPR-style refs, then anything that looks like a long numeric string.
      const refMatch =
        dataLine.match(/\b(0{4}\d{12})\b/) ||
        dataLine.match(/\b([A-Z]{3}\d{13})\b/) ||
        block.lines.join(" ").match(/\b(\d{12,16})\b/);
      const reference = refMatch?.[1] ?? null;

      rows.push({
        raw: {
          date: block.startDate,
          narration: block.lines.join(" "),
          reference,
          amountStr: amountStr,
          closingBalanceStr: closingStr,
          closingBalanceMinor,
        },
        dateIso,
        amountMinor: amountMinor > 0 ? amountMinor : null,
        type,
        merchant,
        fromSpecificParser: true,
      });
    }

    return rows;
  },
};
