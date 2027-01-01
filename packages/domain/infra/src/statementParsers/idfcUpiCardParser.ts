import { normalizeStagedDate } from "@spencare/domain-core";
import type { RawParsedRow, StatementParser } from "./types.js";

/**
 * IDFC FIRST UPI card reconciliation export parser.
 *
 * Format: a custom multi-page reconciliation document (not an official bank
 * statement) prepared from bank debit alerts and merchant receipts.
 *
 * Key characteristics:
 * - Detected by header text: "Expense-only import" and "Debit (INR)"
 * - Date format: YYYY-MM-DD (ISO)
 * - Optional time: HH:MM or HH:MM:SS following the date on the same line
 * - ALL rows are credit-card expenses (debit column only — no income/refund rows)
 * - Reference: 12-digit integer at the very end of the transaction block
 * - The debit amount is the last decimal (NN.NN) immediately before the reference
 * - Descriptions can span multiple lines; item prices embedded in descriptions
 *   (e.g. "Dukes Waffy 1.00; KitKat 25.00") are NOT separate transactions
 * - Repeated page headers ("Card ending 2168 | Expense-only import | Page N")
 *   and column headers are skipped
 */

// Matches the date at the start of a new transaction line: YYYY-MM-DD with
// optional HH:MM[:SS] following.
const TXN_DATE_RE =
  /^(\d{4}-\d{2}-\d{2})(?:\s+(\d{1,2}:\d{2}(?::\d{2})?))?\s/;

// Matches a 12-digit or longer reference integer at the very end of a line.
const REFERENCE_RE = /\b(\d{12,})\s*$/;

// A decimal amount token (not a reference — has decimal point).
const AMOUNT_RE = /\b(\d{1,3}(?:,\d{3})*\.\d{2}|\d+\.\d{2})\b/g;

// Lines that are structural (page headers, column headers) — not transactions.
const SKIP_LINE_RE =
  /Card ending\s+\d+|Expense-only import|Page\s+\d+|Payment date|Time \(IST\)|Item \/ purchase|Merchant|Category|Debit \(INR\)|Reference/i;

export const IdfcUpiCardParser: StatementParser = {
  bankId: "idfc-upi-card",

  canParse(extractedText: string): boolean {
    return (
      /Expense-only import/i.test(extractedText) &&
      /Debit \(INR\)/i.test(extractedText)
    );
  },

  parse(extractedText: string): RawParsedRow[] {
    const lines = extractedText
      .split(/\r\n|\r|\n/)
      .map((l) => l.trim())
      .filter(Boolean);

    // Group lines into transaction blocks. Each block starts with a line
    // beginning with YYYY-MM-DD (optionally followed by HH:MM[:SS]).
    // Structural/header lines are discarded.
    const blocks: { dateStr: string; timeStr: string | null; lines: string[] }[] =
      [];
    let current: { dateStr: string; timeStr: string | null; lines: string[] } | null =
      null;

    for (const line of lines) {
      if (SKIP_LINE_RE.test(line)) continue;

      const dateMatch = line.match(TXN_DATE_RE);
      if (dateMatch) {
        if (current) blocks.push(current);
        current = {
          dateStr: dateMatch[1]!,
          timeStr: dateMatch[2] ?? null,
          lines: [line],
        };
      } else if (current) {
        current.lines.push(line);
      }
    }
    if (current) blocks.push(current);

    const rows: RawParsedRow[] = [];

    for (const block of blocks) {
      const blockText = block.lines.join(" ");

      // Reference: the last 12+ digit integer in the block.
      const refMatch = blockText.match(/\b(\d{12,})\b(?!.*\b\d{12,}\b)/);
      const reference = refMatch?.[1] ?? null;

      // The debit amount: the last decimal number that appears in the block
      // BEFORE the reference (or at the end if no reference found).
      // We scan from right-to-left: find the last decimal amount that is NOT
      // simply the reference itself.
      let amountMinor: number | null = null;

      // Build a text to search: up to (and not including) the reference.
      const searchText = reference
        ? blockText.slice(0, blockText.lastIndexOf(reference))
        : blockText;

      // Find all decimal amounts in the search region.
      const allAmounts: number[] = [];
      for (const m of searchText.matchAll(AMOUNT_RE)) {
        const v = parseFloat(m[1]!.replace(/,/g, ""));
        if (Number.isFinite(v) && v > 0) {
          allAmounts.push(Math.round(v * 100));
        }
      }

      if (allAmounts.length > 0) {
        // The last decimal amount before the reference is the transaction total.
        amountMinor = allAmounts[allAmounts.length - 1]!;
      }

      if (amountMinor === null || amountMinor <= 0) continue;

      const dateIso = normalizeStagedDate(block.dateStr);
      if (!dateIso) continue;

      // Extract merchant: text after date+time on the first line, before
      // the first descriptive or category text. Strip the date, time, amounts,
      // and reference from the first line.
      const firstLine = block.lines[0] ?? "";
      const afterDateTime = firstLine
        .replace(TXN_DATE_RE, "")
        .trim();
      // The merchant is the first significant word sequence before any digits-heavy content.
      const merchantCandidate = afterDateTime
        .replace(AMOUNT_RE, "")
        .replace(REFERENCE_RE, "")
        .replace(/\s{2,}/g, " ")
        .trim();

      const merchant = merchantCandidate || null;

      // Build a clean timestamp for occurred_at: date + time if available.
      const occurredAt = block.timeStr
        ? `${block.dateStr}T${block.timeStr}:00+05:30`
        : block.dateStr;

      rows.push({
        raw: {
          date: block.dateStr,
          time: block.timeStr,
          rawLines: block.lines,
          reference,
          occurredAt,
        },
        dateIso,
        amountMinor,
        // All rows in this document are credit-card debits (expenses).
        type: "expense",
        merchant,
        fromSpecificParser: true,
      });
    }

    return rows;
  },
};
