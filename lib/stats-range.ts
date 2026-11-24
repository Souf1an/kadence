// Date ranges for the Stats page. Plain module (no database, no time-zone data): it works on
// LOCAL calendar dates ("YYYY-MM-DD") in the restaurant time zone. "Today" is supplied by the
// caller from the database (getLocalToday in lib/stats-core.ts), and the database turns these
// dates into instants with the same rules it uses for bucketing, so the two never disagree.
//
// Periods are half-open: [start, end), end exclusive.
// Comparison periods (documented choice):
//   today      -> yesterday                      (today counts so far, vs. the full day before)
//   yesterday  -> the day before
//   7d, 30d    -> the 7 / 30 days before         (both include today so far)
//   month      -> the same number of days at the start of the previous month
//                 (1st..Nth of this month vs. 1st..Nth of last month, capped at its length)
//   lastmonth  -> the calendar month before it   (whole months; lengths can differ by up to 3 days)

export const RANGE_KEYS = ["today", "yesterday", "7d", "30d", "month", "lastmonth"] as const;
export type RangeKey = (typeof RANGE_KEYS)[number];
export const DEFAULT_RANGE: RangeKey = "7d";

export type LocalDate = string; // "YYYY-MM-DD"
export type Period = { start: LocalDate; end: LocalDate; days: number };
export type ResolvedRange = { key: RangeKey; today: LocalDate; current: Period; previous: Period };

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const DAY_MS = 86_400_000;

export function isLocalDate(value: string): boolean {
  const m = DATE_RE.exec(value);
  if (!m) return false;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return toLocalDate(d) === value;
}

// Calendar arithmetic on UTC midnights: pure date math, no time zone involved.
function toUtc(date: LocalDate): Date {
  if (!isLocalDate(date)) throw new Error(`Not a calendar date: ${date}`);
  return new Date(`${date}T00:00:00Z`);
}
function toLocalDate(d: Date): LocalDate {
  return d.toISOString().slice(0, 10);
}

export function addDays(date: LocalDate, days: number): LocalDate {
  return toLocalDate(new Date(toUtc(date).getTime() + days * DAY_MS));
}

export function daysBetween(start: LocalDate, end: LocalDate): number {
  return Math.round((toUtc(end).getTime() - toUtc(start).getTime()) / DAY_MS);
}

function firstOfMonth(date: LocalDate, monthOffset = 0): LocalDate {
  const d = toUtc(date);
  return toLocalDate(new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + monthOffset, 1)));
}

function period(start: LocalDate, end: LocalDate): Period {
  return { start, end, days: daysBetween(start, end) };
}

// Unknown, missing or repeated (?range=a&range=b) values fall back to the default.
export function parseRange(value: string | string[] | undefined): RangeKey {
  return typeof value === "string" && (RANGE_KEYS as readonly string[]).includes(value)
    ? (value as RangeKey)
    : DEFAULT_RANGE;
}

export function resolveRange(key: RangeKey, today: LocalDate): ResolvedRange {
  const tomorrow = addDays(today, 1);
  let current: Period;
  let previous: Period;
  switch (key) {
    case "today":
      current = period(today, tomorrow);
      previous = period(addDays(today, -1), today);
      break;
    case "yesterday":
      current = period(addDays(today, -1), today);
      previous = period(addDays(today, -2), addDays(today, -1));
      break;
    case "7d":
    case "30d": {
      const n = key === "7d" ? 7 : 30;
      const start = addDays(today, -(n - 1));
      current = period(start, tomorrow);
      previous = period(addDays(start, -n), start);
      break;
    }
    case "month": {
      const start = firstOfMonth(today);
      current = period(start, tomorrow);
      const prevStart = firstOfMonth(today, -1);
      const prevLength = daysBetween(prevStart, start);
      previous = period(prevStart, addDays(prevStart, Math.min(current.days, prevLength)));
      break;
    }
    case "lastmonth": {
      const start = firstOfMonth(today, -1);
      current = period(start, firstOfMonth(today));
      previous = period(firstOfMonth(today, -2), start);
      break;
    }
  }
  return { key, today, current, previous };
}

// Every calendar day of a period, in order.
export function listDays(p: Period): LocalDate[] {
  return Array.from({ length: p.days }, (_, i) => addDays(p.start, i));
}
