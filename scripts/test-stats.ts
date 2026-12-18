// Automated test for the Stats page (sales analytics). Runs in THROWAWAY restaurants (random
// slugs), creates its own categories, dishes, tables and orders with exact createdAt values,
// asserts exact numbers, and deletes everything in `finally` (with proof of zero leftovers).
// Exits non-zero on any failed assertion.
//
//   npx tsx --env-file=.env scripts/test-stats.ts
//   BASE_URL=http://localhost:3100 -> also tests the real page over HTTP (needs `next start`)
//
// All local times are converted to instants BY THE DATABASE (AT TIME ZONE), the same rules
// the stats queries use; Node's own tz data may be out of date for Morocco.
// Note: every inserted Order fires the realtime trigger (empty ping on the throwaway
// restaurant's channel); the performance seed inserts about 5,000 orders.
import { randomBytes, randomUUID } from "node:crypto";
import { Prisma } from "../app/generated/prisma/client";
import { auth } from "../lib/auth";
import { changeRatio, formatChange } from "../lib/format";
import { prisma } from "../lib/prisma";
import { statsAccess } from "../lib/stats-access";
import { dishKeys } from "../lib/stats-keys";
import {
  getKpis,
  getLocalToday,
  getOrdersByHour,
  getSalesByCategory,
  getSalesByDay,
  getSalesByTable,
  getStatsDashboard,
  getOnTempo,
  getRecentOrders,
  getTopDishes,
  statsSql,
  toSafeNumber,
} from "../lib/stats-core";
import { addDays, isLocalDate, parseRange, resolveRange, type LocalDate, type RangeKey } from "../lib/stats-range";
import { RESTAURANT_TIME_ZONE as TZ } from "../lib/time-zone";
import { TEMPO, TEMPO_BUDGET_MIN } from "../lib/tempo";

type Status = "PENDING" | "PREPARING" | "READY" | "SERVED" | "CANCELLED";
type Line = { menuItemId: string | null; name: string; unitPrice: number; quantity: number };

let failures = 0;
let checks = 0;
function check(label: string, ok: boolean, detail = "") {
  checks++;
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${!ok && detail ? `  (${detail})` : ""}`);
}
const eq = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const suffix = randomBytes(4).toString("hex");
const restaurantIds: string[] = [];
const userEmails: string[] = [];
const TEST_IP_PREFIX = "203.0.113."; // documentation range (RFC 5737), never a real client

// ---- Helpers ---------------------------------------------------------------------------

async function localToUtc(local: string): Promise<Date> {
  const [r] = await prisma.$queryRaw<{ utc: string }[]>`
    SELECT to_char(((${local}::timestamp AT TIME ZONE ${TZ}) AT TIME ZONE 'UTC'), 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS utc`;
  return new Date(r.utc);
}

async function makeRestaurant(label: string) {
  const restaurant = await prisma.restaurant.create({
    data: { name: `Stats Test ${label} ${suffix}`, slug: `stats-test-${label}-${suffix}` },
    select: { id: true, slug: true, name: true },
  });
  restaurantIds.push(restaurant.id);
  const [mains, drinks] = await Promise.all([
    prisma.category.create({ data: { name: "Mains", restaurantId: restaurant.id }, select: { id: true } }),
    prisma.category.create({ data: { name: "Drinks", restaurantId: restaurant.id }, select: { id: true } }),
  ]);
  const dish = (name: string, price: number, categoryId: string) =>
    prisma.menuItem.create({ data: { name, price, restaurantId: restaurant.id, categoryId }, select: { id: true } });
  const tables = await Promise.all(
    [1, 2, 3].map((number) =>
      prisma.diningTable.create({
        data: { number, code: randomBytes(6).toString("hex"), restaurantId: restaurant.id },
        select: { id: true },
      }),
    ),
  );
  return { ...restaurant, mains: mains.id, drinks: drinks.id, dish, tables: tables.map((t) => t.id) };
}

async function order(restaurantId: string, tableId: string, status: Status, createdAt: Date, lines: Line[]) {
  await prisma.order.create({
    data: { restaurantId, tableId, status, createdAt, statusChangedAt: status === "PENDING" ? null : createdAt, items: { create: lines } },
    select: { id: true },
  });
}

// ---- 1. Pure modules: range parsing, change formatting, access ---------------------------

function testPure() {
  console.log("\n== Range parsing and presets");
  check("unknown range falls back to 7d", parseRange("bogus") === "7d");
  check("missing range falls back to 7d", parseRange(undefined) === "7d");
  check("repeated ?range=a&range=b falls back to 7d", parseRange(["today", "30d"]) === "7d");
  check("valid range is kept", parseRange("lastmonth") === "lastmonth");
  check("isLocalDate rejects 2026-02-30", !isLocalDate("2026-02-30") && isLocalDate("2026-02-28"));

  const p = (key: RangeKey, today: LocalDate) => {
    const r = resolveRange(key, today);
    return [r.current.start, r.current.end, r.current.days, r.previous.start, r.previous.end, r.previous.days];
  };
  const cases: [RangeKey, LocalDate, unknown[]][] = [
    ["today", "2026-03-31", ["2026-03-31", "2026-04-01", 1, "2026-03-30", "2026-03-31", 1]],
    ["yesterday", "2026-03-31", ["2026-03-30", "2026-03-31", 1, "2026-03-29", "2026-03-30", 1]],
    ["7d", "2026-03-31", ["2026-03-25", "2026-04-01", 7, "2026-03-18", "2026-03-25", 7]],
    ["30d", "2026-03-31", ["2026-03-02", "2026-04-01", 30, "2026-01-31", "2026-03-02", 30]],
    ["month", "2026-03-31", ["2026-03-01", "2026-04-01", 31, "2026-02-01", "2026-03-01", 28]], // capped at February's length
    ["month", "2026-11-24", ["2026-11-01", "2026-11-25", 24, "2026-10-01", "2026-10-25", 24]],
    ["lastmonth", "2026-03-31", ["2026-02-01", "2026-03-01", 28, "2026-01-01", "2026-02-01", 31]],
    ["lastmonth", "2026-01-15", ["2025-12-01", "2026-01-01", 31, "2025-11-01", "2025-12-01", 30]],
  ];
  for (const [key, today, want] of cases) {
    const got = p(key, today);
    check(`preset ${key} on ${today}`, eq(got, want), `got ${JSON.stringify(got)}`);
  }

  console.log("\n== Change versus previous period");
  check("previous 0 -> ratio null (not Infinity)", changeRatio(5, 0) === null && changeRatio(0, 0) === null);
  for (const l of ["en", "fr", "ar"]) {
    const s = [formatChange(5, 0, l), formatChange(0, 0, l)];
    check(`previous 0 -> "—" in ${l}`, s.every((x) => x === "—"), JSON.stringify(s));
    const up = formatChange(10, 5, l);
    check(`10 vs 5 -> +100 % in ${l} (no NaN/Infinity)`, /100/.test(up) && /\+/.test(up) && !/NaN|∞|Infinity/.test(up), up);
  }
  check("en: 27000 vs 3000 -> +800%", formatChange(27000, 3000, "en") === "+800%", formatChange(27000, 3000, "en"));
  check("en: 5 vs 10 -> -50%", formatChange(5, 10, "en") === "-50%", formatChange(5, 10, "en"));

  console.log("\n== Access rules (the page uses statsAccess)");
  check("anonymous -> sign-in", statsAccess({ status: "anonymous" }) === "sign-in");
  check("not a member -> not-found", statsAccess({ status: "forbidden" }) === "not-found");
  check("KITCHEN -> not-found", statsAccess({ status: "ok", role: "KITCHEN" }) === "not-found");
  check("WAITER -> not-found", statsAccess({ status: "ok", role: "WAITER" }) === "not-found");
  check("OWNER -> ok", statsAccess({ status: "ok", role: "OWNER" }) === "ok");

  console.log("\n== BigInt conversion");
  check("toSafeNumber(BigInt(5_999_999_400)) is a number", toSafeNumber(BigInt(5_999_999_400)) === 5_999_999_400);
  let threw = false;
  try { toSafeNumber(BigInt(Number.MAX_SAFE_INTEGER) + BigInt(1)); } catch { threw = true; }
  check("toSafeNumber refuses values beyond MAX_SAFE_INTEGER", threw);
}

// ---- 2. Definitions, day boundary, hours, previous period, cross-tenant ---------------------

async function testCore() {
  const a = await makeRestaurant("a");
  const b = await makeRestaurant("b"); // another tenant
  const d1 = await a.dish("Tagine", 5000, a.mains);
  const d2 = await a.dish("Mint tea", 3000, a.drinks);
  const bDish = await b.dish("Other tenant dish", 9999, b.mains);
  const [t1, t2] = a.tables;
  const L = (id: string, name: string, unitPrice: number, quantity: number): Line => ({ menuItemId: id, name, unitPrice, quantity });

  console.log("\n== Definitions (range 7d ending 2026-06-10: 06-04..06-10; previous 05-28..06-03)");
  const at2359 = await localToUtc("2026-06-08 23:59");
  const at0001 = await localToUtc("2026-06-09 00:01");
  await order(a.id, t1, "SERVED", await localToUtc("2026-06-08 12:00"), [L(d1.id, "Tagine", 5000, 2), L(d2.id, "Mint tea", 3000, 1)]);
  await order(a.id, t1, "SERVED", at2359, [L(d1.id, "Tagine", 5000, 1)]);
  await order(a.id, t2, "SERVED", at0001, [L(d2.id, "Mint tea", 3000, 3)]);
  await order(a.id, t1, "PENDING", await localToUtc("2026-06-09 10:00"), [L(d1.id, "Tagine", 5000, 1)]);
  await order(a.id, t1, "PREPARING", await localToUtc("2026-06-09 11:00"), [L(d2.id, "Mint tea", 3000, 2)]);
  await order(a.id, t2, "READY", await localToUtc("2026-06-09 12:00"), [L(d1.id, "Tagine", 5000, 1)]);
  await order(a.id, t2, "CANCELLED", await localToUtc("2026-06-09 13:00"), [L(d1.id, "Tagine", 5000, 10)]);
  await order(a.id, t1, "SERVED", await localToUtc("2026-06-01 09:30"), [L(d2.id, "Mint tea", 3000, 1)]); // previous period
  await order(b.id, b.tables[0], "SERVED", await localToUtc("2026-06-08 12:00"), [L(bDish.id, "Other tenant dish", 9999, 100)]);

  const range = resolveRange("7d", "2026-06-10");
  const k = await getKpis(a.id, range);
  check("sales = SERVED only (27000; PENDING/PREPARING/READY/CANCELLED excluded)", k.current.sales === 27000, `${k.current.sales}`);
  check("orders = 3 served", k.current.orders === 3, `${k.current.orders}`);
  check("items sold = 7", k.current.items === 7, `${k.current.items}`);
  check("average order = 9000", k.current.averageOrder === 9000, `${k.current.averageOrder}`);
  check("previous period: sales 3000, 1 order, 1 item", eq(k.previous, { sales: 3000, orders: 1, items: 1, averageOrder: 3000 }), JSON.stringify(k.previous));
  check("in progress = PENDING+PREPARING+READY: 3 orders, 16000", eq(k.inProgress, { orders: 3, value: 16000 }), JSON.stringify(k.inProgress));
  check("cross-tenant: restaurant B's order never counted in A", k.current.sales === 27000);
  const kb = await getKpis(b.id, range);
  check("...and B sees only its own order (999900)", kb.current.sales === 999900 && kb.inProgress.orders === 0, JSON.stringify(kb.current));

  console.log("\n== Day boundary (Africa/Casablanca) and zero-filled days");
  check("00:01 local on 06-09 is still 06-08 in UTC (so a UTC bucketing would be wrong)", at0001.toISOString().startsWith("2026-06-08"), at0001.toISOString());
  const days = await getSalesByDay(a.id, range);
  check("7 points, 06-04..06-10", days.length === 7 && days[0].day === "2026-06-04" && days[6].day === "2026-06-10", days.map((d) => d.day).join(","));
  const byDay = Object.fromEntries(days.map((d) => [d.day, [d.sales, d.orders]]));
  check("06-08: 23:59 order lands here (18000, 2 orders)", eq(byDay["2026-06-08"], [18000, 2]), JSON.stringify(byDay["2026-06-08"]));
  check("06-09: 00:01 order lands here (9000, 1 order)", eq(byDay["2026-06-09"], [9000, 1]), JSON.stringify(byDay["2026-06-09"]));
  check("empty days are zero-filled", ["2026-06-04", "2026-06-05", "2026-06-06", "2026-06-07", "2026-06-10"].every((d) => eq(byDay[d], [0, 0])));

  const hours = await getOrdersByHour(a.id, range);
  const nonZero = hours.filter((h) => h.orders > 0).map((h) => [h.hour, h.orders]);
  check("24 hour buckets 0..23", hours.length === 24 && hours.every((h, i) => h.hour === i));
  check("hour buckets: 00h 1, 12h 1, 23h 1 (local hours)", eq(nonZero, [[0, 1], [12, 1], [23, 1]]), JSON.stringify(nonZero));

  const tables = await getSalesByTable(a.id, range);
  check("sales by table: table 1 18000 (2 orders), table 2 9000 (1)", eq(tables, [{ number: 1, orders: 2, sales: 18000 }, { number: 2, orders: 1, sales: 9000 }]), JSON.stringify(tables));

  console.log("\n== Renamed and deleted dishes (range today = 2026-07-15)");
  const d3 = await a.dish("Old name", 1000, a.mains);
  const d4 = await a.dish("Gone dish", 500, a.drinks);
  const july = resolveRange("today", "2026-07-15");
  await order(a.id, t1, "SERVED", await localToUtc("2026-07-15 10:00"), [L(d3.id, "Old name", 1000, 2), L(d4.id, "Gone dish", 500, 4)]);
  await prisma.menuItem.update({ where: { id: d3.id }, data: { name: "New name" } });
  await order(a.id, t2, "SERVED", await localToUtc("2026-07-15 11:00"), [L(d3.id, "New name", 1000, 1)]);
  await prisma.menuItem.delete({ where: { id: d4.id } }); // OrderItem.menuItemId -> NULL
  const top = await getTopDishes(a.id, july);
  check("renamed dish merges under its CURRENT name (New name x3, 3000; no 'Old name' row)",
    top.some((d) => eq(d, { id: d3.id, name: "New name", removed: false, thumb: null, quantity: 3, sales: 3000 })) && !top.some((d) => d.name === "Old name"),
    JSON.stringify(top));
  check("top dishes ordered by quantity (Gone dish 4 before New name 3)", eq(top.map((d) => d.name), ["Gone dish", "New name"]), JSON.stringify(top));
  check("deleted dish still listed under its copied name (Gone dish x4, removed)",
    top.some((d) => eq(d, { id: null, name: "Gone dish", removed: true, thumb: null, quantity: 4, sales: 2000 })), JSON.stringify(top));
  const cats = await getSalesByCategory(a.id, july);
  check("categories: Mains 3000 (60 %), unknown bucket 2000 (40 %)",
    eq(cats.map((c) => [c.name, c.unknown, c.sales, Math.round(c.share * 100)]), [["Mains", false, 3000, 60], [null, true, 2000, 40]]),
    JSON.stringify(cats));
  const kj = await getKpis(a.id, july);
  check("previous day had no sales -> change shown as —, never NaN",
    kj.previous.sales === 0 && formatChange(kj.current.sales, kj.previous.sales, "en") === "—");

  console.log("\n== A live dish and a removed dish with the same name keep their own React keys (range today = 2026-07-16; Sales motion step 2)");
  // Live names are unique per restaurant (database constraint) and removed dishes with one copied name merge into one row,
  // so the real collision is: a live dish and a removed dish that were both called "Twin".
  const tw1 = await a.dish("Twin", 700, a.mains);
  const tw2 = await a.dish("Twin (old)", 700, a.mains);
  const d16 = resolveRange("today", "2026-07-16");
  await order(a.id, t1, "SERVED", await localToUtc("2026-07-16 10:00"), [L(tw1.id, "Twin", 700, 3), L(tw2.id, "Twin", 700, 2)]);
  await prisma.menuItem.delete({ where: { id: tw2.id } });
  const twins = await getTopDishes(a.id, d16);
  check("two rows named Twin: the live one carries its menu item id, the removed one has none",
    twins.length === 2 && twins.every((d) => d.name === "Twin") && eq(twins.map((d) => d.id), [tw1.id, null]), JSON.stringify(twins.map((d) => [d.name, d.id, d.removed])));
  const twinKeys = dishKeys(twins);
  check("their keys are unique", new Set(twinKeys).size === 2, twinKeys.join(","));
  check("re-sorted (the removed one first), each keeps its key", eq(dishKeys([...twins].reverse()), [twinKeys[1], twinKeys[0]]) || dishKeys([...twins].reverse()).join() === [twinKeys[1], twinKeys[0]].join());

  console.log("\n== On tempo: served within TEMPO_BUDGET_MIN of ordering (range today = 2026-09-10)");
  check(`the budget is derived from the tempo limits (New ${TEMPO.PENDING.off} + Preparing ${TEMPO.PREPARING.off} + Ready ${TEMPO.READY.off} = ${TEMPO_BUDGET_MIN} min)`,
    TEMPO_BUDGET_MIN === TEMPO.PENDING.off + TEMPO.PREPARING.off + TEMPO.READY.off && TEMPO_BUDGET_MIN === 29);
  const sept = resolveRange("today", "2026-09-10");
  const timedOrder = async (rid: string, tableId: string, status: Status, placedLocal: string, servedAfterMs: number | null, qty = 1) => {
    const placed = await localToUtc(placedLocal);
    return prisma.order.create({
      data: { restaurantId: rid, tableId, status, createdAt: placed, statusChangedAt: servedAfterMs === null ? null : new Date(placed.getTime() + servedAfterMs), items: { create: [L(d1.id, "Tagine", 5000, qty)] } },
      select: { id: true },
    });
  };
  const MIN = 60_000;
  await timedOrder(a.id, t1, "SERVED", "2026-09-10 12:00", 10 * MIN);
  await timedOrder(a.id, t1, "SERVED", "2026-09-10 12:10", TEMPO_BUDGET_MIN * MIN); // exactly the budget: on tempo
  await timedOrder(a.id, t2, "SERVED", "2026-09-10 12:20", TEMPO_BUDGET_MIN * MIN + 1_000); // one second over: off
  await timedOrder(a.id, t2, "SERVED", "2026-09-10 12:30", null); // served before statusChangedAt existed: not timed
  await timedOrder(a.id, t1, "READY", "2026-09-10 12:40", 5 * MIN, 2); // not served: not counted
  await timedOrder(a.id, t1, "CANCELLED", "2026-09-10 12:50", 5 * MIN, 3); // cancelled: not counted
  await prisma.order.create({ data: { restaurantId: b.id, tableId: b.tables[0], status: "SERVED", createdAt: await localToUtc("2026-09-10 12:00"), statusChangedAt: await localToUtc("2026-09-10 12:05"), items: { create: [L(bDish.id, "Other tenant dish", 9999, 1)] } } });
  await timedOrder(a.id, t1, "SERVED", "2026-09-09 20:00", 40 * MIN); // previous day, off tempo
  const onNow = await getOnTempo(a.id, sept.current);
  const onPrev = await getOnTempo(a.id, sept.previous);
  check("today: 3 timed served orders, 2 on tempo (10 min, exactly 29 min), the 29 min 1 s one off; NULL, READY, CANCELLED and the other tenant excluded",
    eq(onNow, { timed: 3, onTempo: 2, share: 2 / 3 }), JSON.stringify(onNow));
  check("previous day: 1 timed, 0 on tempo (share 0)", eq(onPrev, { timed: 1, onTempo: 0, share: 0 }), JSON.stringify(onPrev));
  const onEmpty = await getOnTempo(a.id, resolveRange("today", "2026-09-20").current);
  check("a day with no served orders: share null (shown as a dash), never NaN", eq(onEmpty, { timed: 0, onTempo: 0, share: null }), JSON.stringify(onEmpty));
  const recent = await getRecentOrders(a.id, sept.current);
  check("recent orders: every status of the period, newest first, this tenant only (6 orders, 12:50 CANCELLED first)",
    recent.length === 6 && recent[0].status === "CANCELLED" && recent.every((o, i) => i === 0 || o.createdAt <= recent[i - 1].createdAt) && recent.every((o) => [1, 2].includes(o.table)),
    JSON.stringify(recent.map((o) => [o.status, o.table])));
  check("recent orders: item count and total per order (CANCELLED: 3 items, 15000)", recent[0].items === 3 && recent[0].total === 15000, JSON.stringify(recent[0]));
  check("recent orders: only table, time, items, total, status (and the row key); no order reference",
    Object.keys(recent[0]).sort().join(",") === "createdAt,id,items,status,table,total");

  console.log("\n== Large totals (beyond 2^31 and 2^32)");
  const big = resolveRange("today", "2026-08-05");
  await order(a.id, t1, "SERVED", await localToUtc("2026-08-05 13:00"), [L(d1.id, "Tagine", 9_999_999, 300), L(d2.id, "Mint tea", 9_999_999, 300)]);
  const kbig = await getKpis(a.id, big);
  check("sum 5,999,999,400 centimes exact", kbig.current.sales === 5_999_999_400, `${kbig.current.sales}`);
  const dash = await getStatsDashboard(a.id, big);
  let json = "";
  try { json = JSON.stringify(dash); } catch { /* BigInt would throw */ }
  check("whole dashboard is plain JSON (no BigInt anywhere)", json.length > 0 && typeof kbig.current.sales === "number");
  check("top dish line total also exact (2,999,999,700)", dash.topDishes.every((d) => d.sales === 2_999_999_700), JSON.stringify(dash.topDishes));

  return a;
}

// ---- 3. Real Morocco clock changes, found by probing the database ---------------------------

async function testClockChanges(restaurant: Awaited<ReturnType<typeof makeRestaurant>>) {
  console.log("\n== Morocco clock changes (probed from the database, 2026-2027)");
  const transitions = await prisma.$queryRaw<{ at: string; before: number; after: number; local_day: string }[]>`
    WITH h AS (
      SELECT t, EXTRACT(EPOCH FROM ((t AT TIME ZONE ${TZ}) - (t AT TIME ZONE 'UTC'))) / 60 AS off
      FROM generate_series('2026-01-01 00:00+00'::timestamptz, '2028-01-01 00:00+00'::timestamptz, interval '30 minutes') AS t
    ), d AS (SELECT t, off, lag(off) OVER (ORDER BY t) AS prev FROM h)
    SELECT to_char(t AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS at, prev::int AS before, off::int AS after,
           to_char((t AT TIME ZONE ${TZ})::date, 'YYYY-MM-DD') AS local_day
    FROM d WHERE prev IS NOT NULL AND off <> prev ORDER BY t`;
  console.log(`      found ${transitions.length}: ${transitions.map((t) => `${t.at} (${t.before}->${t.after} min)`).join(", ")}`);
  check("database knows at least one real transition in 2026-2027", transitions.length > 0);

  for (const tr of transitions) {
    const D = tr.local_day;
    // Length of local day D, measured by the database (23, 24 or 25 hours).
    const [len] = await prisma.$queryRaw<{ hours: number }[]>`
      SELECT (EXTRACT(EPOCH FROM (((${addDays(D, 1)}::date)::timestamp AT TIME ZONE ${TZ}) - ((${D}::date)::timestamp AT TIME ZONE ${TZ}))) / 3600)::int AS hours`;
    const expected = 24 + (tr.before - tr.after) / 60;
    check(`${D}: local day lasts ${expected} h`, len.hours === expected, `${len.hours}`);

    // Orders just inside both ends of the day, and late the day before.
    const t = restaurant.tables[2];
    const line: Line = { menuItemId: null, name: `Clock ${D}`, unitPrice: 100, quantity: 1 };
    await order(restaurant.id, t, "SERVED", await localToUtc(`${D} 00:30`), [line]);
    await order(restaurant.id, t, "SERVED", await localToUtc(`${D} 23:30`), [line]);
    await order(restaurant.id, t, "SERVED", await localToUtc(`${addDays(D, -1)} 23:30`), [line]);
    const week = resolveRange("7d", addDays(D, 3));
    const days = await getSalesByDay(restaurant.id, week);
    const map = Object.fromEntries(days.map((d) => [d.day, d.orders]));
    check(`${D}: 7-day range around it has exactly 7 days`, days.length === 7 && days[0].day === addDays(D, -3), days.map((d) => d.day).join(","));
    check(`${D}: 00:30 and 23:30 both land on ${D}; 23:30 the day before stays there`, map[D] === 2 && map[addDays(D, -1)] === 1, JSON.stringify(map));

    // Clocks going BACK repeat an hour: instants 30 min before and after belong to the same local hour.
    if (tr.after < tr.before) {
      const at = new Date(tr.at);
      const [h] = await prisma.$queryRaw<{ a: number; b: number }[]>`
        SELECT EXTRACT(HOUR FROM ((${new Date(at.getTime() - 1_800_000)}::timestamptz) AT TIME ZONE ${TZ}))::int AS a,
               EXTRACT(HOUR FROM ((${new Date(at.getTime() + 1_800_000)}::timestamptz) AT TIME ZONE ${TZ}))::int AS b`;
      await order(restaurant.id, t, "SERVED", new Date(at.getTime() - 1_800_000), [line]);
      await order(restaurant.id, t, "SERVED", new Date(at.getTime() + 1_800_000), [line]);
      const hours = await getOrdersByHour(restaurant.id, resolveRange("today", D));
      check(`${D}: the repeated hour ${h.a}:00 collects both orders (one before, one after the change)`,
        h.a === h.b && hours[h.a].orders === 2, `hours ${h.a}/${h.b}, bucket ${hours[h.a]?.orders}`);
    }
  }
}

// ---- 4. The real page over HTTP (only with BASE_URL) ---------------------------------------

async function testHttp(restaurant: Awaited<ReturnType<typeof makeRestaurant>>) {
  const base = process.env.BASE_URL?.replace(/\/+$/, "");
  if (!base) {
    console.log("\nSKIP  page over HTTP (set BASE_URL to a running server, for example a local `next start`)");
    return;
  }
  console.log(`\n== The page over HTTP (${base})`);
  const origin = (process.env.BETTER_AUTH_URL ?? base).replace(/\/+$/, "");
  const roles = ["OWNER", "KITCHEN", "WAITER"] as const;
  const cookies: Record<string, string> = {};
  for (const [i, role] of roles.entries()) {
    const email = `stats-${role.toLowerCase()}-${suffix}@example.invalid`;
    const password = randomBytes(18).toString("base64url");
    userEmails.push(email);
    const res = await auth.api.signUpEmail({ body: { name: `Stats ${role}`, email, password } });
    await prisma.membership.create({ data: { userId: res.user.id, restaurantId: restaurant.id, role } });
    const signIn = await fetch(`${base}/api/auth/sign-in/email`, {
      method: "POST",
      headers: { "content-type": "application/json", origin, "x-forwarded-for": `${TEST_IP_PREFIX}${40 + i}` },
      body: JSON.stringify({ email, password }),
    });
    cookies[role] = (signIn.headers.get("set-cookie") ?? "").split(/,(?=\s*[^;,=\s]+=)/).map((c) => c.split(";")[0].trim()).join("; ");
    check(`${role} signs in`, signIn.status === 200 && cookies[role].length > 0, `status ${signIn.status}`);
  }
  const get = async (path: string, cookie?: string) => {
    const res = await fetch(`${base}${path}`, { redirect: "manual", headers: cookie ? { cookie } : {} });
    return { status: res.status, body: await res.text(), location: res.headers.get("location") ?? "" };
  };
  // Only the digest marks a real (streamed) 404. The text "This page could not be found" is in
  // EVERY page's payload (the layout's not-found boundary template), so it proves nothing.
  const notFound = (b: string) => /NEXT_HTTP_ERROR_FALLBACK;404/.test(b);
  const path = `/en/kitchen/${restaurant.slug}/stats`;
  const title = ">Sales</h1>";

  const owner = await get(path, cookies.OWNER);
  // Rendered text carries invisible bidi isolate marks around interpolated values (lib/bidi.ts): strip them before matching text.
  const noIso = (b: string) => b.replace(/[\u2068\u2069]/g, "");
  check("OWNER: 200 with the Stats page", owner.status === 200 && noIso(owner.body).includes(title) && !notFound(owner.body), `status ${owner.status}`);
  check("OWNER: default range 7d is aria-current", /aria-current="page"[^>]*>Last 7 days</.test(owner.body) || /href="[^"]*range=7d"[^>]*aria-current="page"/.test(owner.body));
  const bogus = await get(`${path}?range=bogus`, cookies.OWNER);
  check("OWNER: ?range=bogus falls back (page still renders)", bogus.status === 200 && noIso(bogus.body).includes(title));
  const last = await get(`${path}?range=lastmonth`, cookies.OWNER);
  check("OWNER: ?range=lastmonth marks Last month as current", /aria-current="page"[^>]*>Last month</.test(last.body) || /range=lastmonth"[^>]*aria-current="page"/.test(last.body));
  const codes = await prisma.diningTable.findMany({ where: { restaurantId: restaurant.id }, select: { code: true } });
  check("OWNER: no table code appears in the page", codes.every((c) => !owner.body.includes(c.code)));

  for (const role of ["KITCHEN", "WAITER"] as const) {
    const r = await get(path, cookies[role]);
    check(`${role}: not found (no stats data)`, notFound(r.body) && !noIso(r.body).includes(title), `status ${r.status}`);
    const board = await get(`/en/kitchen/${restaurant.slug}`, cookies[role]);
    check(`${role}: kitchen board has no Stats link`, board.status === 200 && !board.body.includes(`/kitchen/${restaurant.slug}/stats`));
  }
  // An open order at 2026-11-24 14:47 UTC (Morocco: UTC+0 since 2026-09-20). The board must show
  // 14:47; Node runtimes with tz data before 2026c would say 15:47 (see lib/local-time.ts).
  await order(restaurant.id, restaurant.tables[0], "READY", new Date("2026-11-24T14:47:00Z"),
    [{ menuItemId: null, name: "Clock check", unitPrice: 100, quantity: 1 }]);
  const ownerBoard = await get(`/en/kitchen/${restaurant.slug}`, cookies.OWNER);
  check("OWNER: kitchen board links to Stats", ownerBoard.body.includes(`/kitchen/${restaurant.slug}/stats`));
  check("OWNER: board shows the 2026-11-24T14:47Z order at 14:47, not 15:47 (database offset, not Node's tz data)",
    // The board shows "Placed 14:47" (Board.placedAt), so match the time anywhere in that text node.
    />[^<]*\b14:47</.test(ownerBoard.body) && !ownerBoard.body.includes("15:47"));
  const anon = await get(path);
  const redirected = (anon.status >= 300 && anon.status < 400 && anon.location.includes("/sign-in")) ||
    /__next-page-redirect[^>]*\/sign-in|NEXT_REDIRECT;[^"]*\/sign-in/.test(anon.body);
  check("anonymous: redirected to sign-in, no stats data", redirected && !noIso(anon.body).includes(title), `status ${anon.status}`);
}

// ---- 5. Performance sanity: ~5,000 orders --------------------------------------------------

async function testPerformance() {
  console.log("\n== Performance (about 5,000 orders in a throwaway restaurant)");
  const p = await makeRestaurant("perf");
  const dishes = await Promise.all(["A", "B", "C", "D", "E", "F"].map((n, i) => p.dish(`Dish ${n}`, 1000 + i * 500, i % 2 ? p.drinks : p.mains)));
  const tableIds = [...p.tables];
  for (let n = 4; n <= 12; n++) {
    const t = await prisma.diningTable.create({ data: { number: n, code: randomBytes(6).toString("hex"), restaurantId: p.id }, select: { id: true } });
    tableIds.push(t.id);
  }
  const today: LocalDate = "2026-05-20";
  const startMs = (await localToUtc("2026-04-21 08:00")).getTime(); // 30 days back
  const spanMs = 30 * 86_400_000;
  let seed = 42;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
  const orders: Prisma.OrderCreateManyInput[] = [];
  const items: Prisma.OrderItemCreateManyInput[] = [];
  for (let i = 0; i < 5000; i++) {
    const id = randomUUID();
    const r = rnd();
    const status: Status = r < 0.88 ? "SERVED" : r < 0.94 ? "CANCELLED" : r < 0.96 ? "PENDING" : r < 0.98 ? "PREPARING" : "READY";
    const createdAt = new Date(startMs + Math.floor(rnd() * spanMs));
    orders.push({ id, restaurantId: p.id, tableId: tableIds[i % tableIds.length], status, createdAt, statusChangedAt: status === "PENDING" ? null : createdAt });
    for (let j = 0; j < 1 + Math.floor(rnd() * 3); j++) {
      const d = Math.floor(rnd() * dishes.length);
      items.push({ orderId: id, menuItemId: dishes[d].id, name: `Dish ${d}`, unitPrice: 1000 + d * 500, quantity: 1 + Math.floor(rnd() * 3) });
    }
  }
  const t0 = performance.now();
  for (let i = 0; i < orders.length; i += 1000) await prisma.order.createMany({ data: orders.slice(i, i + 1000) });
  for (let i = 0; i < items.length; i += 2000) await prisma.orderItem.createMany({ data: items.slice(i, i + 2000) });
  console.log(`      seeded ${orders.length} orders, ${items.length} items in ${Math.round(performance.now() - t0)} ms`);
  await prisma.$executeRaw`ANALYZE "Order"`;
  await prisma.$executeRaw`ANALYZE "OrderItem"`;

  const range = resolveRange("30d", today);
  await getStatsDashboard(p.id, range); // warm-up (connections, plans)
  const queries: [string, Prisma.Sql][] = [
    ["totals (current)", statsSql.totals(p.id, range.current)],
    ["totals (previous)", statsSql.totals(p.id, range.previous)],
    ["inProgress", statsSql.inProgress(p.id)],
    ["salesByDay", statsSql.salesByDay(p.id, range.current)],
    ["ordersByHour", statsSql.ordersByHour(p.id, range.current)],
    ["topDishes", statsSql.topDishes(p.id, range.current)],
    ["salesByCategory", statsSql.salesByCategory(p.id, range.current)],
    ["salesByTable", statsSql.salesByTable(p.id, range.current)],
  ];
  // Scan types per table in a JSON plan, e.g. "Order: Bitmap Index Scan (Order_tableId_createdAt_idx)".
  type PlanNode = { "Node Type": string; "Relation Name"?: string; "Index Name"?: string; Plans?: PlanNode[] };
  const scans = (node: PlanNode, out: string[] = []): string[] => {
    if (node["Index Name"]) out.push(`${node["Node Type"]} ${node["Index Name"]}`);
    else if (node["Relation Name"]) out.push(`${node["Node Type"]} ${node["Relation Name"]}`);
    for (const child of node.Plans ?? []) scans(child, out);
    return out;
  };
  const timings: [string, number, number, string][] = [];
  for (const [name, sql] of queries) {
    const rounds: number[] = [];
    for (let i = 0; i < 3; i++) {
      const s = performance.now();
      await prisma.$queryRaw(sql);
      rounds.push(performance.now() - s);
    }
    const [plan] = await prisma.$queryRaw<{ "QUERY PLAN": { "Execution Time": number; Plan: PlanNode }[] }[]>(Prisma.sql`EXPLAIN (ANALYZE, FORMAT JSON) ${sql}`);
    const p0 = plan["QUERY PLAN"][0];
    timings.push([name, Math.min(...rounds), p0["Execution Time"], [...new Set(scans(p0.Plan))].join("; ")]);
  }
  for (const [name, wall, db, used] of timings) {
    console.log(`      ${name.padEnd(18)} round trip ${wall.toFixed(0).padStart(4)} ms | database execution ${db.toFixed(1).padStart(6)} ms`);
    console.log(`        scans: ${used}`);
  }
  const s = performance.now();
  const dash = await getStatsDashboard(p.id, range);
  const whole = performance.now() - s;
  console.log(`      whole dashboard (8 queries in parallel): ${whole.toFixed(0)} ms; ${dash.kpis.current.orders} served orders in range`);
  const slowest = [...timings].sort((x, y) => y[2] - x[2])[0];
  console.log(`\n      EXPLAIN (ANALYZE, BUFFERS) of the slowest in the database: ${slowest[0]}`);
  const sql = queries.find(([n]) => n === slowest[0])![1];
  const plan = await prisma.$queryRaw<{ "QUERY PLAN": string }[]>(Prisma.sql`EXPLAIN (ANALYZE, BUFFERS) ${sql}`);
  for (const row of plan) console.log(`        ${row["QUERY PLAN"]}`);
  check("slowest query executes in the database under 300 ms", slowest[2] < 300, `${slowest[2].toFixed(1)} ms`);
}

// ---- Cleanup with proof ---------------------------------------------------------------

async function cleanup() {
  const users = await prisma.user.findMany({ where: { email: { in: userEmails } }, select: { id: true } });
  await prisma.orderItem.deleteMany({ where: { order: { restaurantId: { in: restaurantIds } } } });
  await prisma.order.deleteMany({ where: { restaurantId: { in: restaurantIds } } });
  await prisma.menuItem.deleteMany({ where: { restaurantId: { in: restaurantIds } } });
  await prisma.category.deleteMany({ where: { restaurantId: { in: restaurantIds } } });
  await prisma.diningTable.deleteMany({ where: { restaurantId: { in: restaurantIds } } });
  await prisma.membership.deleteMany({ where: { restaurantId: { in: restaurantIds } } });
  await prisma.restaurant.deleteMany({ where: { id: { in: restaurantIds } } });
  await prisma.user.deleteMany({ where: { email: { in: userEmails } } }); // sessions, accounts cascade
  await prisma.rateLimit.deleteMany({ where: { key: { startsWith: TEST_IP_PREFIX } } });
  const userIds = users.map((u) => u.id);
  const left = {
    restaurants: await prisma.restaurant.count({ where: { slug: { startsWith: "stats-test-" } } }),
    orders: await prisma.order.count({ where: { restaurantId: { in: restaurantIds } } }),
    orderItems: await prisma.orderItem.count({ where: { name: { startsWith: "Clock " } } }) +
      await prisma.orderItem.count({ where: { order: { restaurantId: { in: restaurantIds } } } }),
    dishes: await prisma.menuItem.count({ where: { restaurantId: { in: restaurantIds } } }),
    categories: await prisma.category.count({ where: { restaurantId: { in: restaurantIds } } }),
    tables: await prisma.diningTable.count({ where: { restaurantId: { in: restaurantIds } } }),
    memberships: await prisma.membership.count({ where: { restaurantId: { in: restaurantIds } } }),
    users: await prisma.user.count({ where: { email: { startsWith: "stats-", endsWith: "@example.invalid" } } }),
    sessions: await prisma.session.count({ where: { userId: { in: userIds } } }),
    accounts: await prisma.account.count({ where: { userId: { in: userIds } } }),
    rateLimitRows: await prisma.rateLimit.count({ where: { key: { startsWith: TEST_IP_PREFIX } } }),
  };
  console.log("\nRows left by the test:", left);
  if (Object.values(left).some((n) => n !== 0)) {
    failures++;
    console.log("FAIL  cleanup left rows behind");
  }
}

async function main() {
  console.log(`Stats test (database "today": ${await getLocalToday()})`);
  try {
    testPure();
    const a = await testCore();
    await testClockChanges(a);
    await testHttp(a);
    await testPerformance();
  } catch (error) {
    failures++;
    console.error("FAIL  unexpected error:", error);
  } finally {
    try {
      await cleanup();
    } catch (error) {
      failures++;
      console.error("FAIL  cleanup error:", error);
    }
    await prisma.$disconnect();
  }
  console.log(failures === 0 ? `\nAll ${checks} stats checks passed.` : `\n${failures} of ${checks} check(s) failed.`);
  process.exitCode = failures === 0 ? 0 : 1;
}

main();
