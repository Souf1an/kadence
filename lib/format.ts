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