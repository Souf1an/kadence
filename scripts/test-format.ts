// Unit checks for formatTime / formatDate (lib/format.ts) with offsets from the database
// (getLocalOffsets, lib/local-time.ts). Read-only. Exits non-zero on any failure.
//   npx tsx --env-file=.env scripts/test-format.ts
// The cases around 2026-09-20 would come out one hour wrong with Node's own tz data before
// IANA 2026c, so passing here shows the display no longer depends on the runtime's tz data.
import { formatDate, formatPrice, formatTime } from "../lib/format";
import { getLocalOffsets } from "../lib/local-time";
import { prisma } from "../lib/prisma";

let failures = 0;
let checks = 0;
function check(label: string, ok: boolean, detail = "") {
  checks++;
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${!ok && detail ? `  (got ${detail})` : ""}`);
}

type Case = { at: string; offset: number; time: string; dateEn: string; dateFr: string; note: string };
// French dates use plain "fr" wording ("1 mars 2026"); fr-MA would write "1 mar. 2026".
// French prices and times stay fr-MA (checked below).
const CASES: Case[] = [
  { at: "2026-09-19T21:00:00Z", offset: 60, time: "22:00", dateEn: "Sep 19, 2026", dateFr: "19 sept. 2026", note: "2026-09-19, still UTC+1" },
  { at: "2026-09-19T23:30:00Z", offset: 60, time: "00:30", dateEn: "Sep 20, 2026", dateFr: "20 sept. 2026", note: "UTC+1 evening crosses local midnight" },
  { at: "2026-09-20T23:30:00Z", offset: 0, time: "23:30", dateEn: "Sep 20, 2026", dateFr: "20 sept. 2026", note: "first evening on UTC+0 (old tz data: 00:30 on Sep 21)" },
  { at: "2026-09-21T12:00:00Z", offset: 0, time: "12:00", dateEn: "Sep 21, 2026", dateFr: "21 sept. 2026", note: "2026-09-21, UTC+0 (old tz data: 13:00)" },
  { at: "2026-03-01T12:00:00Z", offset: 0, time: "12:00", dateEn: "Mar 1, 2026", dateFr: "1 mars 2026", note: "Ramadan 2026, UTC+0" },
  { at: "2026-03-22T01:30:00Z", offset: 0, time: "01:30", dateEn: "Mar 22, 2026", dateFr: "22 mars 2026", note: "last minutes of Ramadan time" },
  { at: "2026-03-22T02:30:00Z", offset: 60, time: "03:30", dateEn: "Mar 22, 2026", dateFr: "22 mars 2026", note: "back to UTC+1 after Ramadan" },
];

async function main() {
  const offsetOf = await getLocalOffsets(CASES.map((c) => new Date(c.at)));
  for (const c of CASES) {
    const d = new Date(c.at);
    const off = offsetOf(d);
    check(`${c.at} offset from database = ${c.offset} min (${c.note})`, off === c.offset, String(off));
    check(`  formatTime en/fr/ar = ${c.time}`, ["en", "fr", "ar"].every((l) => formatTime(d, l, off) === c.time),
      ["en", "fr", "ar"].map((l) => formatTime(d, l, off)).join(" | "));
    check(`  formatDate en = ${c.dateEn}`, formatDate(d, "en", off) === c.dateEn, formatDate(d, "en", off));
    check(`  formatDate fr = ${c.dateFr}`, formatDate(d, "fr", off) === c.dateFr, formatDate(d, "fr", off));
    const ar = formatDate(d, "ar", off);
    const day = String(Number(c.dateFr.split(" ")[0]));
    check(`  formatDate ar uses Latin digits and day ${day}`, !/[٠-٩]/.test(ar) && ar.includes(day) && ar.includes("2026"), ar);
  }

  console.log("\n== Prices keep their locale (fr-MA for French; only dates use plain fr)");
  const NBSP = " ";
  const RLM = "‏";
  const PRICES: [number, string, string][] = [
    [123450, "fr", `1.234,50${NBSP}MAD`],
    [123450, "en", `MAD${NBSP}1,234.50`],
    [123450, "ar", `${RLM}1.234,50${NBSP}د.م.${RLM}`],
  ];
  for (const [centimes, l, want] of PRICES) {
    const got = formatPrice(centimes, "MAD", l);
    check(`formatPrice ${centimes} MAD in ${l}`, got === want, JSON.stringify(got));
  }

  console.log("\n== Guards");
  let threw = false;
  try { formatTime(new Date(), "en", 59.5); } catch { threw = true; }
  check("formatTime rejects a non-integer offset", threw);
  const empty = await getLocalOffsets([]);
  threw = false;
  try { empty(new Date("2026-01-01T00:00:00Z")); } catch { threw = true; }
  check("lookup throws for an instant that was not loaded (no silent fallback)", threw);
  const same = await getLocalOffsets([new Date("2026-09-21T12:00:00Z"), new Date("2026-09-21T12:00:00Z")]);
  check("duplicate instants are fine", same(new Date("2026-09-21T12:00:00Z")) === 0);

  console.log(`\n(For comparison, this Node's own Intl, tz data ${process.versions.tz}, says 2026-09-21T12:00Z is ` +
    `${new Intl.DateTimeFormat("en", { timeStyle: "short", hourCycle: "h23", timeZone: "Africa/Casablanca" }).format(new Date("2026-09-21T12:00:00Z"))} in Casablanca.)`);
  await prisma.$disconnect();
  console.log(failures === 0 ? `\nAll ${checks} format checks passed.` : `\n${failures} of ${checks} check(s) failed.`);
  process.exitCode = failures === 0 ? 0 : 1;
}

main();
