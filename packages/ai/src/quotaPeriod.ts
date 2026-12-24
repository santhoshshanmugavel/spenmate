/**
 * Timezone-aware quota period calculation.
 *
 * A "quota period" is the local calendar day in the user's saved IANA
 * timezone. The period starts at midnight of the current local date and
 * ends at midnight of the next local date. All calculations use the
 * authoritative server clock; browser timezone is never trusted.
 *
 * DST handling: midnight always exists in every IANA timezone (clocks
 * skip forward at 2am in spring, never at midnight). The iterative UTC
 * search below converges in ≤ 2 steps for all known DST transitions.
 */

export interface QuotaPeriod {
  /** Current local date in the user's timezone, e.g. "2024-12-25". */
  periodDate: string;
  /** UTC instant for the start of this local calendar day (local midnight). */
  periodStart: Date;
  /** UTC instant for the end of this local calendar day (= next local midnight). */
  periodEnd: Date;
  /** Same as periodEnd: the moment the allowance resets. */
  resetAt: Date;
  /** Canonical IANA timezone used (or "UTC" if fallen back). */
  timezone: string;
  /** Short display abbreviation, e.g. "IST", "EST", "GMT". */
  timezoneAbbr: string;
  /** True if the user's saved timezone was absent or invalid; UTC was used. */
  isUtcFallback: boolean;
}

/**
 * Compute the quota period for the given timezone and reference time.
 *
 * @param timezone  IANA timezone string from profiles.timezone; null/undefined → UTC fallback.
 * @param now       Reference instant; defaults to current server time.
 */
export function computeQuotaPeriod(
  timezone: string | null | undefined,
  now: Date = new Date(),
): QuotaPeriod {
  let tz = "UTC";
  let isUtcFallback = false;

  if (timezone?.trim()) {
    if (isValidIanaTimezone(timezone.trim())) {
      tz = timezone.trim();
    } else {
      isUtcFallback = true;
    }
  } else {
    isUtcFallback = true;
  }

  const periodDate = getLocalDateString(now, tz);
  const [year, month, day] = periodDate.split("-").map(Number) as [number, number, number];

  const periodStart = getUTCForLocalMidnight(year, month, day, tz);
  const nextDate = advanceLocalDay(year, month, day);
  const periodEnd = getUTCForLocalMidnight(nextDate[0], nextDate[1], nextDate[2], tz);

  const timezoneAbbr = getTimezoneAbbr(now, tz);

  return {
    periodDate,
    periodStart,
    periodEnd,
    resetAt: periodEnd,
    timezone: tz,
    timezoneAbbr,
    isUtcFallback,
  };
}

/** Advance a local date by one calendar day, handling month/year rollover. */
function advanceLocalDay(year: number, month: number, day: number): [number, number, number] {
  const d = new Date(Date.UTC(year, month - 1, day + 1));
  return [d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate()];
}

/** YYYY-MM-DD string for `instant` in the given timezone. */
function getLocalDateString(instant: Date, tz: string): string {
  const f = new Intl.DateTimeFormat("en-CA", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  // en-CA format is "YYYY-MM-DD" natively
  return f.format(instant);
}

/**
 * Find the UTC instant corresponding to midnight of the local date
 * (year, month, day) in timezone `tz`.
 *
 * Uses an iterative correction to handle DST transitions correctly. The
 * iteration starts with UTC midnight as the initial guess and adjusts by
 * the observed offset at the guess, converging in ≤ 2 steps for all IANA
 * timezones (the maximum offset change at any DST transition is 1 hour).
 */
function getUTCForLocalMidnight(
  year: number,
  month: number,
  day: number,
  tz: string,
): Date {
  const targetDate = `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;

  // Start with UTC midnight as initial guess
  let guess = new Date(Date.UTC(year, month - 1, day, 0, 0, 0));

  for (let i = 0; i < 4; i++) {
    const local = getLocalTimeParts(guess, tz);
    const localStr = `${local.year}-${String(local.month).padStart(2, "0")}-${String(local.day).padStart(2, "0")}`;

    // Offset: how many milliseconds the local clock is behind UTC for `guess`
    const guessMs = guess.getTime();
    const localMs = Date.UTC(local.year, local.month - 1, local.day, local.hour, local.minute, local.second);
    const offsetMs = localMs - guessMs;

    // Target local midnight in UTC
    const targetLocalMidnightMs = Date.UTC(year, month - 1, day, 0, 0, 0);
    guess = new Date(targetLocalMidnightMs - offsetMs);

    // Verify convergence
    const check = getLocalTimeParts(guess, tz);
    const checkDate = `${check.year}-${String(check.month).padStart(2, "0")}-${String(check.day).padStart(2, "0")}`;
    if (
      checkDate === targetDate &&
      check.hour === 0 &&
      check.minute === 0 &&
      check.second === 0
    ) {
      return guess;
    }
    void localStr; // only used for debugging
  }

  return guess;
}

function getLocalTimeParts(
  instant: Date,
  tz: string,
): { year: number; month: number; day: number; hour: number; minute: number; second: number } {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  })
    .formatToParts(instant)
    .reduce(
      (acc, p) => ({ ...acc, [p.type]: p.value }),
      {} as Record<string, string>,
    );

  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    // Some locales return "24" for midnight; normalise to 0
    hour: parts.hour === "24" ? 0 : Number(parts.hour),
    minute: Number(parts.minute),
    second: Number(parts.second),
  };
}

function getTimezoneAbbr(instant: Date, tz: string): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    timeZoneName: "short",
  }).formatToParts(instant);
  return parts.find((p) => p.type === "timeZoneName")?.value ?? tz;
}

function isValidIanaTimezone(tz: string): boolean {
  try {
    Intl.DateTimeFormat("en-US", { timeZone: tz }).format(new Date());
    return true;
  } catch {
    return false;
  }
}

/**
 * Format the reset instant as a human-readable string in the user's timezone.
 * Example: "12:00 AM IST on Dec 25"
 */
export function formatResetTime(resetAt: Date, timezone: string, timezoneAbbr: string): string {
  const datePart = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    month: "short",
    day: "numeric",
  }).format(resetAt);
  // Midnight always formats as 12:00 AM in 12-hour display
  return `12:00 AM ${timezoneAbbr} on ${datePart}`;
}
