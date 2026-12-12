const DATE_ONLY_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

/**
 * Converts an inclusive Asia/Kolkata calendar date to the exclusive
 * timestamp bound immediately after it. Calendar arithmetic is performed
 * on the date components (not through local-time Date parsing), so the
 * resulting instant is independent of the host timezone and retains all
 * PostgreSQL timestamp precision below the next midnight.
 */
export function istDateExclusiveUpperBound(date: string): string {
  const match = DATE_ONLY_PATTERN.exec(date);
  if (!match) throw new RangeError(`Expected an ISO calendar date, received "${date}".`);

  let year = Number(match[1]);
  let month = Number(match[2]);
  let day = Number(match[3]);
  const leapYear = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const daysInMonth = [31, leapYear ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

  if (month < 1 || month > 12 || day < 1 || day > daysInMonth[month - 1]!) {
    throw new RangeError(`Invalid ISO calendar date "${date}".`);
  }

  day += 1;
  if (day > daysInMonth[month - 1]!) {
    day = 1;
    month += 1;
    if (month > 12) {
      month = 1;
      year += 1;
    }
  }

  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}T00:00:00+05:30`;
}
