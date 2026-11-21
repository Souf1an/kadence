const INTL_LOCALE: Record<string, string> = {
  en: "en",
  fr: "fr-MA",
  ar: "ar-MA-u-nu-latn", // Latin digits, as used in Morocco
};

export function formatPrice(centimes: number, currency: string, locale: string) {
  return new Intl.NumberFormat(INTL_LOCALE[locale] ?? locale, {
    style: "currency",
    currency,
  }).format(centimes / 100);
}

export function formatTime(date: Date, locale: string) {
  return new Intl.DateTimeFormat(INTL_LOCALE[locale] ?? locale, {
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23", // kitchens use 24-hour time in every language
    timeZone: "Africa/Casablanca",
  }).format(date);
}

export function formatDate(date: Date, locale: string) {
  return new Intl.DateTimeFormat(INTL_LOCALE[locale] ?? locale, {
    dateStyle: "medium",
    timeZone: "Africa/Casablanca",
  }).format(date);
}