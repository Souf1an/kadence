// Sales motion step 3 (Dec 19): the Roll's pure parts, no browser, no database. Run: npx tsx scripts/test-stats-roll.ts
//   - lib/stats-format.ts prints EXACTLY what the page printed before Roll existed (kpiMoney / formatNumber / "NN%"),
//     in fr, ar and en, for whole, fractional, zero and huge amounts;
//   - every frame of a roll is a finite, well-formed text (never NaN), with stable decimals while rolling;
//   - the Roll component and the page keep the contract: aria-hidden digits + an sr-only FINAL value, 400 ms cubic
//     ease-out from the number on screen, reduced motion and a hidden tab finish at once, only four numbers roll.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { formatNumber, formatPrice, intlLocale } from "../lib/format";
import { finalText, frameText, frameValue, isWholeAmount, moneyParts } from "../lib/stats-format";

let passed = 0;
let failed = 0;
function check(label: string, ok: boolean, detail = "") {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${detail && !ok ? `  (${detail})` : ""}`);
}
const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");

// The page's old kpiMoney, copied verbatim (before Roll): the reference the new code must reproduce.
function oldKpiMoneyText(centimes: number, currency: string, locale: string) {
  const parts = new Intl.NumberFormat(intlLocale(locale), { style: "currency", currency, ...(centimes % 100 === 0 ? { minimumFractionDigits: 0, maximumFractionDigits: 0 } : {}) }).formatToParts(centimes / 100);
  return parts.filter((p) => !(p.type === "literal" && p.value.trim() === "")).map((p) => p.value).join("");
}

const locales = ["en", "fr", "ar"];
const amounts = [0, 1, 99, 100, 12345, 754600, 1572137, 99999999, 2999999700];
for (const l of locales) {
  const same = amounts.every((a) => frameText({ kind: "money", locale: l, currency: "MAD" }, a, isWholeAmount(a)) === oldKpiMoneyText(a, "MAD", l));
  check(`${l}: the final money text equals the old kpiMoney output for ${amounts.length} amounts`, same, amounts.map((a) => `${a}: ${frameText({ kind: "money", locale: l, currency: "MAD" }, a, isWholeAmount(a))} vs ${oldKpiMoneyText(a, "MAD", l)}`).join(" | "));
  check(`${l}: a whole amount shows no decimals, a fractional one shows two`, !moneyParts(754600, "MAD", l).some((p) => p.type === "decimal" || p.type === "fraction") && moneyParts(1572137, "MAD", l).filter((p) => p.type === "fraction").every((p) => p.value.length === 2));
  check(`${l}: integers use formatNumber (${formatNumber(1234567, l)})`, frameText({ kind: "int", locale: l }, 1234567, false) === formatNumber(1234567, l));
  check(`${l}: the sr-only final text is the full price (${finalText({ kind: "money", locale: l, currency: "MAD" }, 754600)})`, finalText({ kind: "money", locale: l, currency: "MAD" }, 754600) === formatPrice(754600, "MAD", l));
}
check("percent prints NN% exactly as the page did", frameText({ kind: "percent", locale: "en" }, 90, false) === "90%" && finalText({ kind: "percent", locale: "fr" }, 100) === "100%");
check("no value prints a dash (final text and frame text)", finalText({ kind: "money", locale: "en" }, null) === "—" && frameText({ kind: "int", locale: "ar" }, null, false) === "—");

// every frame of a roll: finite, well formed, stable decimals
const tween = (a: number, b: number, n = 60) => Array.from({ length: n + 1 }, (_, i) => a + (b - a) * (1 - Math.pow(1 - i / n, 3)));
for (const l of locales) {
  for (const [a, b] of [[754600, 1200000], [1200000, 754600], [754637, 1572137], [0, 99999999], [1572137, 0], [4300, 900]] as const) {
    const whole = isWholeAmount(a) && isWholeAmount(b);
    const texts = tween(a, b).map((v) => frameText({ kind: "money", locale: l, currency: "MAD" }, frameValue("money", v, whole), whole));
    const ok = texts.every((t) => t.length > 0 && !/NaN|Infinity|undefined/.test(t));
    const decimals = new Set(texts.map((t) => /[.,٫]\d{2}(?!\d)/.test(t.replace(/\D*$/, "")) ));
    check(`${l}: ${a} -> ${b} centimes: ${texts.length} frames are all finite and well formed`, ok, texts.find((t) => /NaN|Infinity|undefined/.test(t)) ?? "");
    check(`${l}: ${a} -> ${b}: decimals stay the same on every frame (${whole ? "whole amounts" : "centimes"})`, decimals.size === 1, JSON.stringify([...decimals]));
  }
  const ints = tween(48, 388).map((v) => frameText({ kind: "int", locale: l }, frameValue("int", v, false), false));
  check(`${l}: integer frames 48 -> 388 are well formed`, ints.every((t) => /\d/.test(t) && !/NaN/.test(t)) && ints[ints.length - 1] === formatNumber(388, l));
}
const pcts = tween(90, 100).map((v) => frameText({ kind: "percent", locale: "en" }, frameValue("percent", v, false), false));
check("percent frames 90 -> 100 end exactly on 100%", pcts[0] === "90%" && pcts[pcts.length - 1] === "100%" && pcts.every((t) => /^\d+%$/.test(t)));

// the component and the page
const roll = read("components/stats/roll.tsx");
const page = read("app/[locale]/kitchen/[slug]/stats/page.tsx");
const css = read("app/globals.css");
check("Roll: 400 ms with a cubic ease-out, from the number on screen (onScreen ref)", /DURATION_MS = 400/.test(roll) && /1 - Math\.pow\(1 - p, 3\)/.test(roll) && /const from = onScreen\.current/.test(roll));
check("Roll: progress is clamped to 0..1 (the first frame timestamp can precede the start: no dip below the start number)", /Math\.max\(0, Math\.min\(1, \(now - t0\) \/ DURATION_MS\)\)/.test(roll));
check("Roll: the first render is the value itself (no roll on first load or arrival)", /useState<View>\(\{ v: value,/.test(roll) && /if \(target\.current === value\) return;/.test(roll));
check("Roll: to or from no value, reduced motion and a hidden tab switch directly", /from === null \|\| value === null/.test(roll) && /prefers-reduced-motion: reduce/.test(roll) && /document\.hidden/.test(roll));
check("Roll: a tab hidden mid-roll finishes at once (visibilitychange)", /visibilitychange/.test(roll) && /finish\.current\?\.\(\)/.test(roll));
check("Roll: digits aria-hidden, the FINAL value in an sr-only span, no aria-live", (roll.match(/aria-hidden="true"/g) ?? []).length >= 2 && /className="sr-only">\{finalText/.test(roll) && !/aria-live/.test(roll));
check("Roll: no layout shift: invisible copies of the start and end share the grid cell", /ghosts/.test(roll) && /\.roll-ghost/.test(css) && /\.roll > \*[^}]*grid-area: 1 \/ 1/.test(css.replace(/\n/g, " ")) && /\.roll \{\s*display: inline-grid/.test(css));
check("Roll: no dependency (imports only react and lib/)", [...roll.matchAll(/^import .* from "([^"]+)";/gm)].every((m) => m[1] === "react" || m[1].startsWith("@/lib/")));
const rolls = [...page.matchAll(/<Roll /g)].length;
check(`the page rolls exactly four numbers (sales, orders, average order, on tempo): ${rolls} <Roll>`, rolls === 4 && /kind="percent" value=\{onPct\}/.test(page) && /kind="money" value=\{current\.sales\}/.test(page) && /kind="int" value=\{current\.orders\}/.test(page) && /current\.averageOrder : null/.test(page));
check("active orders and the comparison badges do not roll", /label: t\("kpiActive"\), value: num\(inProgress\.orders\)/.test(page) && !/<Roll[^>]*(badge|change|inProgress)/.test(page));

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
