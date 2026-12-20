/**
 * Date/time evidence parsing for email content.
 *
 * Only explicit date forms are accepted. A numeric date whose day/month
 * order cannot be determined is returned as ambiguous instead of guessed.
 * Email-received time is never substituted for the transaction time.
 */

const MONTHS: Record<string, number> = {
  jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3, apr: 4, april: 4,
  may: 5, jun: 6, june: 6, jul: 7, july: 7, aug: 8, august: 8, sep: 9,
  sept: 9, september: 9, oct: 10, october: 10, nov: 11, november: 11,
  dec: 12, december: 12,
};

const MONTH_ALT = Object.keys(MONTHS).join("|");

export interface DateCandidate {
  /** YYYY-MM-DD, or YYYY-MM-DDTHH:mm+05:30 when a time was stated. */
  readonly value: string;
  readonly raw: string;
  readonly index: number;
  /** True when day/month order was undecidable. */
  readonly ambiguous: boolean;
  /** True when a clock time was attached and IST was assumed. */
  readonly timeAssumedIst: boolean;
}

function pad2(n: number): string {
  return n.toString().padStart(2, "0");
}

function normalizeYear(year: number): number | null {
  if (year >= 1000 && year <= 9999) return year;
  if (year >= 0 && year <= 99) return 2000 + year;
  return null;
}

function validDate(year: number, month: number, day: number): boolean {
  if (month < 1 || month > 12 || day < 1) return false;
  const d = new Date(Date.UTC(year, month - 1, day));
  return d.getUTCFullYear() === year && d.getUTCMonth() === month - 1 && d.getUTCDate() === day;
}

/** Returns HH:mm in 24h form, or null when invalid. */
function parseTime(hourRaw: number, minute: number, meridiem: string | undefined): string | null {
  let hour = hourRaw;
  if (meridiem) {
    const pm = meridiem.toUpperCase() === "PM";
    if (hour === 12) hour = pm ? 12 : 0;
    else if (pm) hour += 12;
  }
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return null;
  return `${pad2(hour)}:${pad2(minute)}`;
}

/** Finds a clock time within a window after a date match. */
function findTimeNear(text: string, from: number): string | null {
  const window = text.slice(from, from + 40);
  const m = /(?:^|\s|at\s+|,)(\d{1,2}):(\d{2})\s*(am|pm)?/i.exec(window);
  if (!m) return null;
  return parseTime(Number(m[1]), Number(m[2]), m[3]);
}

export function findDates(text: string): DateCandidate[] {
  const out: DateCandidate[] = [];

  const push = (year: number, month: number, day: number, raw: string, index: number, timeFrom: number) => {
    if (!validDate(year, month, day)) return;
    const time = findTimeNear(text, timeFrom);
    const datePart = `${year}-${pad2(month)}-${pad2(day)}`;
    out.push({
      value: time ? `${datePart}T${time}+05:30` : datePart,
      raw,
      index,
      ambiguous: false,
      timeAssumedIst: time !== null,
    });
  };

  // 1. ISO: 2026-12-11
  for (const m of text.matchAll(/\b(\d{4})-(\d{2})-(\d{2})\b/g)) {
    push(Number(m[1]), Number(m[2]), Number(m[3]), m[0], m.index ?? 0, (m.index ?? 0) + m[0].length);
  }

  // 2. Day Month Year: 11 December 2026 / 11 Dec 26
  const dmy = new RegExp(`\\b(\\d{1,2})\\s+(${MONTH_ALT})\\.?,?\\s+(\\d{4}|\\d{2})\\b`, "gi");
  for (const m of text.matchAll(dmy)) {
    const year = normalizeYear(Number(m[3]));
    const month = MONTHS[m[2]!.toLowerCase()];
    if (year === null || month === undefined) continue;
    push(year, month, Number(m[1]), m[0], m.index ?? 0, (m.index ?? 0) + m[0].length);
  }

  // 3. Month Day, Year: December 11, 2026
  const mdy = new RegExp(`\\b(${MONTH_ALT})\\.?\\s+(\\d{1,2}),?\\s+(\\d{4}|\\d{2})\\b`, "gi");
  for (const m of text.matchAll(mdy)) {
    const year = normalizeYear(Number(m[3]));
    const month = MONTHS[m[1]!.toLowerCase()];
    if (year === null || month === undefined) continue;
    push(year, month, Number(m[2]), m[0], m.index ?? 0, (m.index ?? 0) + m[0].length);
  }

  // 4. Numeric: 11/12/2026 or 11-12-26
  for (const m of text.matchAll(/\b(\d{1,2})[/-](\d{1,2})[/-](\d{4}|\d{2})\b/g)) {
    const a = Number(m[1]);
    const b = Number(m[2]);
    const year = normalizeYear(Number(m[3]));
    if (year === null) continue;
    const raw = m[0];
    const index = m.index ?? 0;
    const timeFrom = index + raw.length;
    if (a > 12 && b <= 12) {
      push(year, b, a, raw, index, timeFrom);
    } else if (b > 12 && a <= 12) {
      push(year, a, b, raw, index, timeFrom);
    } else {
      // Both components could be day or month: do not guess. `value` holds the
      // raw text so it can never be mistaken for a resolved date.
      out.push({
        value: raw,
        raw,
        index,
        ambiguous: true,
        timeAssumedIst: false,
      });
    }
  }

  return out;
}
