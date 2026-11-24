const INTL_LOCALE: Record<string, string> = {
  en: "en",
  fr: "fr-MA",
  ar: "ar-MA-u-nu-latn", // Latin digits, as used in Morocco
};

export function intlLocale(locale: string) {
  return INTL_LOCALE[locale] ?? locale;
}

// Dates (formatDate) only: French uses plain "fr" month abbreviations ("1 mars 2026"; fr-MA
// writes "1 mar. 2026"). Prices and times keep INTL_LOCALE (fr-MA: "1.234,50 MAD", "12:00").
const DATE_LOCALE: Record<string, string> = { ...INTL_LOCALE, fr: "fr" };

export function formatPrice(centimes: number, currency: string, locale: string) {
  return new Intl.NumberFormat(intlLocale(locale), {
    style: "currency",
    currency,
  }).format(centimes / 100);
}

// Times and dates in the restaurant time zone (RESTAURANT_TIME_ZONE). The UTC offset is NOT
// taken from Node's Intl tz data, which can be out of date (Morocco moved to permanent UTC+0
// on 2026-09-20; Node runtimes with tz data before 2026c still say UTC+1). Callers pass the
// offset computed by the database: getLocalOffsets in lib/local-time.ts. The instant is
// shifted by that offset and formatted in UTC, so Intl only supplies the locale's wording.
function shifted(date: Date, offsetMinutes: number) {
  if (!Number.isInteger(offsetMinutes)) throw new Error("formatTime/formatDate need an integer offset in minutes");
  return new Date(date.getTime() + offsetMinutes * 60_000);
}

export function formatTime(date: Date, locale: string, offsetMinutes: number) {
  return new Intl.DateTimeFormat(intlLocale(locale), {
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23", // kitchens use 24-hour time in every language
    timeZone: "UTC",
  }).format(shifted(date, offsetMinutes));
}

export function formatDate(date: Date, locale: string, offsetMinutes: number) {
  return new Intl.DateTimeFormat(DATE_LOCALE[locale] ?? locale, {
    dateStyle: "medium",
    timeZone: "UTC",
  }).format(shifted(date, offsetMinutes));
}

export function formatNumber(value: number, locale: string) {
  return new Intl.NumberFormat(intlLocale(locale)).format(value);
}

// A calendar date that is ALREADY local ("YYYY-MM-DD", for example from the database).
// Formatted in UTC on purpose: no time-zone conversion happens, so the label is exactly
// the date the database bucketed, whatever tz data the server's Node has.
export function formatLocalDay(isoDate: string, locale: string, style: "short" | "medium" = "medium") {
  const options: Intl.DateTimeFormatOptions =
    style === "short" ? { day: "numeric", month: "short", timeZone: "UTC" } : { dateStyle: "medium", timeZone: "UTC" };
  return new Intl.DateTimeFormat(intlLocale(locale), options).format(new Date(`${isoDate}T00:00:00Z`));
}

// Relative change from previous to current, or null when there is no basis (previous 0).
export function changeRatio(current: number, previous: number): number | null {
  if (!Number.isFinite(current) || !Number.isFinite(previous) || previous === 0) return null;
  return (current - previous) / previous;
}

// "+12 %", "−5 %", "0 %"; "—" when the previous value is 0 (never Infinity or NaN).
export function formatChange(current: number, previous: number, locale: string) {
  const ratio = changeRatio(current, previous);
  if (ratio === null) return "—";
  return new Intl.NumberFormat(intlLocale(locale), {
    style: "percent",
    maximumFractionDigits: 0,
    signDisplay: "exceptZero",
  }).format(ratio);
}

// A share between 0 and 1, for example 0.25 -> "25 %".
export function formatShare(ratio: number, locale: string) {
  return new Intl.NumberFormat(intlLocale(locale), { style: "percent", maximumFractionDigits: 0 }).format(
    Number.isFinite(ratio) ? ratio : 0,
  );
}
