// Compares the Africa/Casablanca UTC offset from three sources at fixed instants:
//   expected  - Morocco's legal time (UTC+1 with Ramadan switches until 2026-09-20 02:00 local,
//               then permanent UTC+0 by Decree 2.26.530; IANA tzdata 2026c)
//   database  - Postgres AT TIME ZONE (what the app uses to display times)
//   Intl      - this Node runtime's bundled ICU tz data (process.versions.tz)
// Prints a table; exits non-zero if the DATABASE is wrong (the app would show wrong times) or if
// this Node runtime's Intl is wrong (a stale runtime: upgrade Node; see DEPLOY.md).
//
//   npm run check:tz                       (dev database from .env)
//   production database: see DEPLOY.md (same $env: pattern as the other production commands)
import "dotenv/config";
import { prisma } from "../lib/prisma";
import { RESTAURANT_TIME_ZONE as TZ } from "../lib/time-zone";

type Probe = { label: string; at: string; expected: number };

// Offsets in minutes. Ramadan 2026: Morocco switched to UTC+0 from 2026-02-15 to 2026-03-22.
const PROBES: Probe[] = [
  { label: "January 2026", at: "2026-01-15T12:00:00Z", expected: 60 },
  { label: "Ramadan 2026", at: "2026-03-01T12:00:00Z", expected: 0 },
  { label: "summer 2026", at: "2026-07-01T12:00:00Z", expected: 60 },
  { label: "last evening on UTC+1", at: "2026-09-19T23:30:00Z", expected: 60 },
  { label: "first hour on UTC+0", at: "2026-09-20T01:30:00Z", expected: 0 },
  { label: "day after the switch", at: "2026-09-21T12:00:00Z", expected: 0 },
  { label: "late 2026", at: "2026-11-24T12:00:00Z", expected: 0 },
  { label: "Ramadan 2027 (no change)", at: "2027-02-20T12:00:00Z", expected: 0 },
  { label: "summer 2027", at: "2027-07-01T12:00:00Z", expected: 0 },
];

function intlOffset(date: Date): number {
  // Local wall-clock fields per Intl, read back as if they were UTC: difference = offset.
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: TZ, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit",
  }).formatToParts(date);
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value);
  const asUtc = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"), get("second"));
  return Math.round((asUtc - date.getTime()) / 60_000);
}

const fmt = (min: number) => `UTC${min >= 0 ? "+" : "-"}${String(Math.floor(Math.abs(min) / 60)).padStart(2, "0")}:${String(Math.abs(min) % 60).padStart(2, "0")}`;

async function main() {
  console.log(`Node ${process.version} | ICU ${process.versions.icu} | tz data ${process.versions.tz} | zone ${TZ}`);
  const rows = await prisma.$queryRaw<{ at: string; off: number }[]>`
    SELECT p.at,
           (EXTRACT(EPOCH FROM ((p.at::timestamptz AT TIME ZONE ${TZ}) - (p.at::timestamptz AT TIME ZONE 'UTC'))) / 60)::int AS off
    FROM unnest(${PROBES.map((p) => p.at)}::text[]) AS p(at)`;
  const [{ v }] = await prisma.$queryRaw<{ v: string }[]>`SELECT split_part(version(), ',', 1) AS v`;
  console.log(`Database: ${v}\n`);
  const dbOff = new Map(rows.map((r) => [r.at, r.off]));

  let dbBad = 0;
  let intlBad = 0;
  console.log(`${"instant (UTC)".padEnd(22)} ${"case".padEnd(26)} ${"expected".padEnd(10)} ${"database".padEnd(10)} ${"Intl".padEnd(10)} result`);
  for (const p of PROBES) {
    const db = dbOff.get(p.at);
    const intl = intlOffset(new Date(p.at));
    const dbOk = db === p.expected;
    const intlOk = intl === p.expected;
    if (!dbOk) dbBad++;
    if (!intlOk) intlBad++;
    const result = dbOk && intlOk ? "ok" : [!dbOk && "DATABASE WRONG", !intlOk && "Intl wrong"].filter(Boolean).join(", ");
    console.log(`${p.at.slice(0, 16).padEnd(22)} ${p.label.padEnd(26)} ${fmt(p.expected).padEnd(10)} ${(db === undefined ? "?" : fmt(db)).padEnd(10)} ${fmt(intl).padEnd(10)} ${result}`);
  }
  console.log();
  if (dbBad) console.log(`FAIL  database offsets wrong in ${dbBad} case(s): displayed times would be wrong.`);
  else console.log("PASS  database offsets match Morocco's legal time (the app formats times from these).");
  if (intlBad) console.log(`FAIL  this Node's Intl is wrong in ${intlBad} case(s): tz data ${process.versions.tz} predates 2026c. Use Node 24.22.1 or later (see DEPLOY.md).`);
  else console.log(`PASS  this Node's Intl (tz ${process.versions.tz}) matches too.`);
  await prisma.$disconnect();
  process.exitCode = dbBad || intlBad ? 1 : 0;
}

main().catch(async (e) => {
  console.error("check-tz failed:", e instanceof Error ? e.message : e);
  await prisma.$disconnect();
  process.exitCode = 1;
});
