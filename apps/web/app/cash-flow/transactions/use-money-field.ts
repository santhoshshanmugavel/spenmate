import { useState } from "react";
import { parseMoneyInput } from "@/lib/money-input";

/** Amount-input state for transaction forms. Extracted verbatim from
 * add-transaction-sheet.tsx (behavior-preserving) so it can be tested directly. */
export function useMoneyField(initial = "", currency = "INR") {
  const [display, setDisplay] = useState(initial);
  function onChange(raw: string, set: (minor: number) => void) {
    const cleaned = raw.replace(/[^0-9.]/g, "");
    const parts = cleaned.split(".");
    const normalized = parts.length > 2 ? parts[0] + "." + parts.slice(1).join("") : cleaned;
    setDisplay(normalized);
    if (normalized === "" || normalized === ".") { set(0); return; }
    const { minor } = parseMoneyInput(normalized, currency);
    set(minor);
  }
  return { display, onChange, setDisplay };
}
