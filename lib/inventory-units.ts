// Inventory quantities. Plain module (no database): pure, exact conversions.
//
// Storage: integers in THOUSANDTHS of the base unit (gram for MASS, millilitre for VOLUME,
// piece for COUNT), so 1 = 0.001 g. Inputs and displays use the ingredient's display unit.
// No floating point anywhere: conversions are string and integer arithmetic only (like
// parsePrice in lib/price.ts). All values stay far below Number.MAX_SAFE_INTEGER.
import { intlLocale } from "@/lib/format";

export const UNIT_KINDS = ["MASS", "VOLUME", "COUNT"] as const;
export type UnitKind = (typeof UNIT_KINDS)[number];
export const DISPLAY_UNITS = ["G", "KG", "ML", "L", "PC"] as const;
export type DisplayUnit = (typeof DISPLAY_UNITS)[number];

export const UNIT_KIND_OF: Record<DisplayUnit, UnitKind> = { G: "MASS", KG: "MASS", ML: "VOLUME", L: "VOLUME", PC: "COUNT" };
export const UNITS_BY_KIND: Record<UnitKind, DisplayUnit[]> = { MASS: ["G", "KG"], VOLUME: ["ML", "L"], COUNT: ["PC"] };

// Thousandths of the base unit per ONE display unit, and the decimals an input may have.
const SCALE: Record<DisplayUnit, number> = { G: 1_000, KG: 1_000_000, ML: 1_000, L: 1_000_000, PC: 1_000 };
const DECIMALS: Record<DisplayUnit, number> = { G: 3, KG: 6, ML: 3, L: 6, PC: 3 };

export const THOUSANDTHS_PER_BASE_UNIT = 1_000;
// One movement (and any typed quantity) at most 1,000,000 base units (1,000 kg, 1,000 l).
export const MAX_QUANTITY = 1_000_000 * THOUSANDTHS_PER_BASE_UNIT; // 1e9 thousandths
// The cached balance must stay within +/- 10^12 thousandths (1,000,000 kg).
export const ON_HAND_LIMIT = 1_000_000_000_000;

export function isDisplayUnit(value: unknown): value is DisplayUnit {
  return typeof value === "string" && (DISPLAY_UNITS as readonly string[]).includes(value);
}

export type QuantityError = "QUANTITY_INVALID" | "QUANTITY_TOO_PRECISE" | "QUANTITY_TOO_LARGE";
export type QuantityResult = { ok: true; value: number } | { ok: false; error: QuantityError };

// Arabic-Indic (٠-٩) and Eastern Arabic-Indic (۰-۹) digits to ASCII; Arabic decimal sign to ".".
function normalizeDigits(input: string): string {
  return input
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(/٫/g, ".");
}

// "1,5" kg -> 1_500_000; "0.001" g -> 1; "2" pc -> 2_000. Positive by default; zero only if
// allowZero (stocktake counts, thresholds). Rejects signs, exponents, thousands separators and
// more decimals than the display unit can store.
export function parseQuantity(input: string, unit: DisplayUnit, options: { allowZero?: boolean } = {}): QuantityResult {
  const m = /^(\d{1,10})(?:[.,](\d{1,12}))?$/.exec(normalizeDigits(String(input ?? "").trim()));
  if (!m) return { ok: false, error: "QUANTITY_INVALID" };
  const fraction = (m[2] ?? "").replace(/0+$/, ""); // "1.500" kg is the same as "1.5"
  if (fraction.length > DECIMALS[unit]) return { ok: false, error: "QUANTITY_TOO_PRECISE" };
  const whole = Number(m[1]);
  if (whole > MAX_QUANTITY) return { ok: false, error: "QUANTITY_TOO_LARGE" }; // keeps the product exact
  const value = whole * SCALE[unit] + Number(fraction.padEnd(DECIMALS[unit], "0") || "0");
  if (value > MAX_QUANTITY) return { ok: false, error: "QUANTITY_TOO_LARGE" };
  if (value === 0 && !options.allowZero) return { ok: false, error: "QUANTITY_INVALID" };
  return { ok: true, value };
}

// Exact decimal string in the display unit, without grouping: 1_500_000 thousandths in KG -> "1.5".
export function quantityToDecimal(thousandths: number, unit: DisplayUnit): string {
  if (!Number.isSafeInteger(thousandths)) throw new Error("quantity must be a safe integer");
  const sign = thousandths < 0 ? "-" : "";
  const abs = Math.abs(thousandths);
  const whole = Math.floor(abs / SCALE[unit]);
  const fraction = String(abs % SCALE[unit]).padStart(DECIMALS[unit], "0").replace(/0+$/, "");
  return `${sign}${whole}${fraction ? `.${fraction}` : ""}`;
}

// For an input field's default value (always "." so it parses back exactly).
export const quantityToInput = quantityToDecimal;

// Localized display, exact: Intl.NumberFormat formats the decimal STRING (no float rounding).
export function formatQuantity(thousandths: number, unit: DisplayUnit, locale: string, signed = false): string {
  const decimal = quantityToDecimal(thousandths, unit);
  return new Intl.NumberFormat(intlLocale(locale), {
    maximumFractionDigits: DECIMALS[unit],
    signDisplay: signed ? "exceptZero" : "auto",
  }).format(decimal as unknown as number); // a string is valid input (Intl.NumberFormat v3)
}

export type CostResult = { ok: true; value: number | null } | { ok: false; error: "COST_INVALID" };

// Optional total cost of a restock, in centimes: "" -> null; "120", "120,5", "120.50" -> 12050; "0" -> COST_INVALID.
// Integer math only; at most 9,999,999.99 (fits a Postgres integer).
export function parseCost(input: string): CostResult {
  const s = normalizeDigits(String(input ?? "").trim());
  if (s === "") return { ok: true, value: null };
  const m = /^(\d{1,7})(?:[.,](\d{1,2}))?$/.exec(s);
  if (!m) return { ok: false, error: "COST_INVALID" };
  const value = Number(m[1]) * 100 + Number((m[2] ?? "").padEnd(2, "0"));
  // 0 is refused: a free restock is entered with the cost left blank (average unchanged).
  if (value === 0) return { ok: false, error: "COST_INVALID" };
  return { ok: true, value };
}
