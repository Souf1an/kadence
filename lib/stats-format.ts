// KPI number formats shared by the server render and the client Roll (components/stats/roll.tsx), so both print
// IDENTICAL text (Sales motion, step 3). Pure: no server-only imports, safe in the browser bundle.
import { formatNumber, formatPrice, intlLocale } from "./format";

export type RollKind = "money" | "int" | "percent";
export type RollFormat = { kind: RollKind; locale: string; currency?: string };

/** A whole amount (no centimes) drops ".00" on the KPI cards. */
export const isWholeAmount = (centimes: number) => centimes % 100 === 0;

/**
 * Intl parts of a KPI amount: the number large, the currency small (the page styles the "currency" part). The parts and
 * their order come from Intl, so every language keeps its own order. `whole` defaults to "no centimes", the rule of
 * the final value; a rolling frame passes it explicitly so its decimals stay stable from frame to frame.
 */
export function moneyParts(centimes: number, currency: string, locale: string, whole: boolean = isWholeAmount(centimes)): Intl.NumberFormatPart[] {
  return new Intl.NumberFormat(intlLocale(locale), {
    style: "currency",
    currency,
    ...(whole ? { minimumFractionDigits: 0, maximumFractionDigits: 0 } : {}),
  }).formatToParts(centimes / 100);
}

/** The value of one rolling frame, rounded to what the frame shows (whole units for whole amounts, else centimes). */
export function frameValue(kind: RollKind, v: number, whole: boolean): number {
  if (kind === "money") return whole ? Math.round(v / 100) * 100 : Math.round(v);
  return Math.round(v);
}

/** The text a screen reader gets: always the FINAL value, in the full formats of lib/format.ts ("—" for none). */
export function finalText(f: RollFormat, v: number | null): string {
  if (v === null) return "—";
  if (f.kind === "money") return formatPrice(v, f.currency ?? "MAD", f.locale);
  if (f.kind === "int") return formatNumber(v, f.locale);
  return `${v}%`;
}

/** The plain text of one visible frame (what Roll draws, without its markup). */
export function frameText(f: RollFormat, v: number | null, whole: boolean): string {
  if (v === null) return "—";
  if (f.kind === "money") return moneyParts(v, f.currency ?? "MAD", f.locale, whole).filter((p) => !(p.type === "literal" && p.value.trim() === "")).map((p) => p.value).join("");
  if (f.kind === "int") return formatNumber(v, f.locale);
  return `${v}%`;
}
