const ARABIC_DIGITS = "٠١٢٣٤٥٦٧٨٩";

function normalizeDigits(input: string) {
  return input
    .replace(/[٠-٩]/g, (d) => String(ARABIC_DIGITS.indexOf(d)))
    .replace("٫", ".");
}

// "70" -> 7000, "70.5" -> 7050, "70,50" -> 7050. Integer math only.
export function parsePrice(input: string): number | null {
  const m = /^(\d{1,5})(?:[.,](\d{1,2}))?$/.exec(normalizeDigits(input.trim()));
  if (!m) return null;
  const centimes = Number(m[1]) * 100 + Number((m[2] ?? "").padEnd(2, "0"));
  return centimes > 0 ? centimes : null;
}

export function priceToInput(centimes: number): string {
  return `${Math.floor(centimes / 100)}.${String(centimes % 100).padStart(2, "0")}`;
}