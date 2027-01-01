import { GenericCsvParser } from "./genericCsvParser.js";
import { GenericPdfParser } from "./genericPdfParser.js";
import { HdfcBankParser } from "./hdfcBankParser.js";
import { IdfcUpiCardParser } from "./idfcUpiCardParser.js";
import type { StatementParser } from "./types.js";

/**
 * StatementParser registry (ADR-0008, import-architecture.md §4): tried
 * in order of specificity, generic fallback last. Bank-specific parsers
 * are registered first so they take priority over the generic fallbacks
 * when their canParse() signal fires. Adding further bank-specific parsers
 * is purely additive — no changes required in the Imports domain.
 */
const PARSERS: readonly StatementParser[] = [
  // Bank-specific parsers — higher confidence, checked first.
  IdfcUpiCardParser,
  HdfcBankParser,
  // Generic fallbacks — lower confidence.
  GenericCsvParser,
  GenericPdfParser,
];

export function resolveStatementParser(extractedText: string): StatementParser | null {
  for (const parser of PARSERS) {
    if (parser.canParse(extractedText)) return parser;
  }
  return null;
}

export { GenericCsvParser, GenericPdfParser, HdfcBankParser, IdfcUpiCardParser };
export type { StatementParser, RawParsedRow } from "./types.js";
export { detectCsvColumnMapping, parseCsvWithMapping, type CsvColumnMapping } from "./genericCsvParser.js";
export { extractPdfText } from "./genericPdfParser.js";
