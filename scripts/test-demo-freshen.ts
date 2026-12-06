// Demo board freshness (lib/demo-freshen.ts). Exits non-zero on any failure.
//
//   npx tsx scripts/with-localdb.ts -- npx tsx scripts/test-demo-freshen.ts                (database parts)
//   npx tsx scripts/with-localdb.ts -- npx tsx scripts/with-server.ts scripts/test-demo-freshen.ts   (+ HTTP)
//
// Database parts, on THROWAWAY restaurants (deleted in `finally`, with proof of zero leftover rows):
//   A. the designed spread: exact times per column and position, statuses unchanged, orders under 10 minutes
//      into their step and served orders untouched, tempo states as designed;
//   B. a second call within 10 minutes: "recent", nothing written;
//   C. deterministic: the same orders and the same `now` give the same times;
//   D. two calls at once: exactly one re-stamps;
//   E. a reset running (the restaurant row held FOR UPDATE): "busy" after the gate's 3 to 3.5 s, nothing
//      written, the slot not taken;
//   F. a real (non-demo) restaurant: never re-stamped.
// HTTP part (only with BASE_URL, i.e. under with-server): G. the real one-click demo sign-in while a reset
//   holds the demo restaurant: 303 to the board with a session cookie, after the gate's wait, demo orders
//   unchanged; then a sign-in without the lock re-stamps. Cleans its sessions, throttle rows and slot.
import { randomBytes } from "node:crypto";
import { Client } from "pg";
import { prisma } from "../lib/prisma";
import { PG_SESSION_OPTIONS } from "../lib/db-session";
import { freshenDemoBoard, freshenKey } from "../lib/demo-freshen";
import { DEMO_CONFIG } from "../lib/demo-config";
import { hashClientIp } from "../lib/throttle";
import { stepStart, tempoOf, type TempoStep } from "../lib/tempo";
import { purgeTestData } from "./test-cleanup";

let failures = 0;
let checks = 0;
function check(label: string, ok: boolean, detail = "") {
  checks++;
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${!ok && detail ? `  (${detail})` : ""}`);
}

const MIN = 60_000;
const suffix = randomBytes(4).toString("hex");
const restaurantIds: string[] = [];
type Row = { id: string; status: string; createdAt: Date; statusChangedAt: Date | null };
const snapshot = async (rid: string) =>
  (await prisma.order.findMany({ where: { restaurantId: rid }, orderBy: { id: "asc" }, select: { id: true, status: true, createdAt: true, statusChangedAt: true } }))
    .map((o) => `${o.id} ${o.status} ${o.createdAt.toISOString()} ${o.statusChangedAt?.toISOString() ?? "-"}`).join("\n");
const slotRow = (rid: string) => prisma.throttleBucket.findUnique({ where: { key: freshenKey(rid) } });
const freeSlot = (rid: string) => prisma.throttleBucket.updateMany({ where: { key: freshenKey(rid) }, data: { windowStart: new Date(Date.now() - 11 * MIN) } });

let made = 0;
async function makeRestaurant(isDemo: boolean) {
  const n = ++made;
  const r = await prisma.restaurant.create({ data: { name: `Freshen ${suffix}`, slug: `freshen-test-${n}-${suffix}`, isDemo }, select: { id: true } });
  restaurantIds.push(r.id);
  const table = await prisma.diningTable.create({ data: { restaurantId: r.id, number: 1, code: `fr${n}${suffix}`.slice(0, 12) }, select: { id: true } });
  return { id: r.id, tableId: table.id };
}
/** One order at `T - ageMin` into its step (PENDING: createdAt; others: statusChangedAt, created 5 min before). */
async function order(r: { id: string; tableId: string }, status: TempoStep | "SERVED", T: number, ageMin: number) {
  const at = new Date(T - ageMin * MIN);
  const o = await prisma.order.create({
    data: { restaurantId: r.id, tableId: r.tableId, status, statusChangedAt: status === "PENDING" ? null : at, createdAt: status === "PENDING" ? at : new Date(at.getTime() - 5 * MIN) },
    select: { id: true },
  });
  return o.id;
}

async function database() {
  console.log("-- database --");
  const T = Math.floor(Date.now() / 1000) * 1000; // whole seconds: exact comparisons
  const now = new Date(T);
  const d = await makeRestaurant(true);
  // Oldest first within each column.
  const p1 = await order(d, "PENDING", T, 30), p2 = await order(d, "PENDING", T, 20), p3 = await order(d, "PENDING", T, 2);
  const q1 = await order(d, "PREPARING", T, 40), q2 = await order(d, "PREPARING", T, 11), q3 = await order(d, "PREPARING", T, 5);
  const r1 = await order(d, "READY", T, 25);
  const s1 = await order(d, "SERVED", T, 60);
  const before = new Map((await prisma.order.findMany({ where: { restaurantId: d.id } })).map((o) => [o.id, o as Row]));

  // A. The spread.
  const a = await freshenDemoBoard(d.id, now);
  check("A. first call re-stamps the 5 orders that are 10+ minutes into their step", a.result === "freshened" && a.orders === 5, JSON.stringify(a));
  const after = new Map((await prisma.order.findMany({ where: { restaurantId: d.id } })).map((o) => [o.id, o as Row]));
  const exp: [string, string, number | null, number][] = [
    // id, label, statusChangedAt minutes ago (null = NULL), createdAt minutes ago
    [p1, "New #1 (oldest): 9 min, off tempo", null, 9],
    [p2, "New #2: 1 min, on tempo", null, 1],
    [q1, "Preparing #1 (oldest): 16 min, drifting", 16, 19],
    [q2, "Preparing #2: 6 min, on tempo", 6, 9],
    [r1, "Ready #1: 1 min, on tempo", 1, 19],
  ];
  for (const [id, label, sc, ca] of exp) {
    const o = after.get(id)!;
    const ok = o.status === before.get(id)!.status && (sc === null ? o.statusChangedAt === null : o.statusChangedAt?.getTime() === T - sc * MIN) && o.createdAt.getTime() === T - ca * MIN;
    check(`A. ${label}; status unchanged`, ok, `${o.status} sc=${o.statusChangedAt?.toISOString()} ca=${o.createdAt.toISOString()}`);
  }
  for (const [id, label] of [[p3, "New 2 min in"], [q3, "Preparing 5 min in"], [s1, "Served"]] as const) {
    const x = before.get(id)!, y = after.get(id)!;
    check(`A. untouched: ${label}`, x.status === y.status && x.createdAt.getTime() === y.createdAt.getTime() && x.statusChangedAt?.getTime() === y.statusChangedAt?.getTime());
  }
  const state = (id: string) => { const o = after.get(id)!; return tempoOf(o.status as TempoStep, T - stepStart(o).getTime()).state; };
  check("A. tempo as designed: New #1 off, Preparing #1 drifting, the re-stamped others on", state(p1) === "off" && state(q1) === "drift" && [p2, q2, r1].every((id) => state(id) === "on"),
    [p1, p2, q1, q2, r1].map(state).join(","));

  // B. Within 10 minutes: nothing.
  const snapB = await snapshot(d.id);
  const b = await freshenDemoBoard(d.id, new Date(T + 30 * MIN));
  check("B. second call within 10 minutes: recent, nothing written", b.result === "recent" && (await snapshot(d.id)) === snapB, JSON.stringify(b));

  // C. Deterministic: two demo restaurants with the same order layout, same `now`, same times.
  const T2 = T + 40 * MIN;
  await freeSlot(d.id);
  const c1 = await freshenDemoBoard(d.id, new Date(T2));
  const times1 = (await prisma.order.findMany({ where: { restaurantId: d.id }, orderBy: [{ status: "asc" }, { createdAt: "asc" }] }))
    .map((o) => `${o.status} ${T2 - o.createdAt.getTime()} ${o.statusChangedAt ? T2 - o.statusChangedAt.getTime() : "-"}`).join("|");
  const e = await makeRestaurant(true);
  // Same layout as `d` now has, then the same call.
  for (const o of await prisma.order.findMany({ where: { restaurantId: d.id }, orderBy: { createdAt: "asc" } })) {
    await prisma.order.create({ data: { restaurantId: e.id, tableId: e.tableId, status: o.status, statusChangedAt: o.statusChangedAt, createdAt: o.createdAt } });
  }
  // d and e now hold the same orders: re-stamp both at the same `now` and compare.
  await freeSlot(d.id);
  const T3 = T2 + 40 * MIN;
  const cd = await freshenDemoBoard(d.id, new Date(T3));
  const ce = await freshenDemoBoard(e.id, new Date(T3));
  const rel = async (rid: string) => (await prisma.order.findMany({ where: { restaurantId: rid }, orderBy: [{ status: "asc" }, { createdAt: "asc" }] }))
    .map((o) => `${o.status} ${T3 - o.createdAt.getTime()} ${o.statusChangedAt ? T3 - o.statusChangedAt.getTime() : "-"}`).join("|");
  check("C. deterministic: same orders and same now give the same times", c1.result === "freshened" && cd.result === "freshened" && ce.result === "freshened" && (await rel(d.id)) === (await rel(e.id)) && times1.length > 0,
    JSON.stringify({ c1, cd, ce }));

  // D. Two at once.
  await freeSlot(d.id);
  const [x, y] = await Promise.all([freshenDemoBoard(d.id, new Date(T3 + 40 * MIN)), freshenDemoBoard(d.id, new Date(T3 + 40 * MIN))]);
  check("D. two calls at once: exactly one re-stamps, the other is recent", [x, y].filter((v) => v.result === "freshened").length === 1 && [x, y].filter((v) => v.result === "recent").length === 1,
    JSON.stringify({ x, y }));

  // E. A reset running.
  await freeSlot(d.id);
  const slotBefore = (await slotRow(d.id))?.windowStart.getTime();
  const snapE = await snapshot(d.id);
  const holder = new Client({ connectionString: process.env.DIRECT_URL ?? process.env.DATABASE_URL, options: PG_SESSION_OPTIONS });
  await holder.connect();
  try {
    await holder.query("BEGIN");
    await holder.query(`SELECT 1 FROM "Restaurant" WHERE "id" = $1 FOR UPDATE`, [d.id]); // what the reset holds
    const t0 = Date.now();
    const busy = await freshenDemoBoard(d.id, new Date(T3 + 80 * MIN));
    const waited = Date.now() - t0;
    check("E. reset running: busy after the gate's wait (2.5 to 8 s)", busy.result === "busy" && waited >= 2_500 && waited <= 8_000, `${JSON.stringify(busy)} after ${waited} ms`);
  } finally {
    await holder.query("ROLLBACK").catch(() => {});
    await holder.end();
  }
  check("E. reset running: no order written", (await snapshot(d.id)) === snapE);
  check("E. reset running: the 10-minute slot was not taken", (await slotRow(d.id))?.windowStart.getTime() === slotBefore);

  // F. Not a demo.
  const real = await makeRestaurant(false);
  await order(real, "PENDING", T, 30);
  const snapF = await snapshot(real.id);
  const f = await freshenDemoBoard(real.id, now);
  check("F. a real restaurant is never re-stamped (and takes no slot)", f.result === "not-demo" && (await snapshot(real.id)) === snapF && !(await slotRow(real.id)), JSON.stringify(f));
}

async function http(base: string) {
  console.log("\n-- HTTP: one-click demo sign-in --");
  const demo = await prisma.restaurant.findUnique({ where: { slug: DEMO_CONFIG.slug }, select: { id: true, isDemo: true } });
  if (!demo?.isDemo) { check("G. demo restaurant present (seed it first)", false); return; }
  const started = new Date();
  const IP = "203.0.113.231";
  const login = () => {
    const form = new URLSearchParams({ role: "kitchen", locale: "en" });
    return fetch(`${base}/api/demo-login`, { method: "POST", redirect: "manual", body: form,
      headers: { "content-type": "application/x-www-form-urlencoded", origin: base, "x-forwarded-for": IP } });
  };
  const active = { restaurantId: demo.id, status: { in: ["PENDING", "PREPARING", "READY"] as ("PENDING" | "PREPARING" | "READY")[] } };
  // Make sure there is something to re-stamp: one demo order 30 min into "New" (deleted at the end).
  const table = await prisma.diningTable.findFirstOrThrow({ where: { restaurantId: demo.id }, orderBy: { number: "desc" }, select: { id: true } });
  const extra = await prisma.order.create({ data: { restaurantId: demo.id, tableId: table.id, status: "PENDING", statusChangedAt: null, createdAt: new Date(Date.now() - 30 * MIN) }, select: { id: true } });
  await prisma.throttleBucket.deleteMany({ where: { key: freshenKey(demo.id) } });
  const snap = async () => (await prisma.order.findMany({ where: active, orderBy: { id: "asc" }, select: { id: true, createdAt: true, statusChangedAt: true } }))
    .map((o) => `${o.id} ${o.createdAt.toISOString()} ${o.statusChangedAt?.toISOString()}`).join("\n");
  try {
    const before = await snap();
    const holder = new Client({ connectionString: process.env.DIRECT_URL ?? process.env.DATABASE_URL, options: PG_SESSION_OPTIONS });
    await holder.connect();
    let res: Response, waited: number;
    try {
      await holder.query("BEGIN");
      await holder.query(`SELECT 1 FROM "Restaurant" WHERE "id" = $1 FOR UPDATE`, [demo.id]);
      const t0 = Date.now();
      res = await login();
      waited = Date.now() - t0;
    } finally {
      await holder.query("ROLLBACK").catch(() => {});
      await holder.end();
    }
    const to = res.headers.get("location") ?? "";
    check("G. reset running: the sign-in still succeeds (303 to the board, session cookie)",
      res.status === 303 && to.endsWith(`/en/kitchen/${DEMO_CONFIG.slug}`) && res.headers.getSetCookie().some((c) => c.includes("session")), `${res.status} ${to}`);
    check("G. reset running: it waited for the gate (2.5 s or more), then gave up", waited >= 2_500, `${waited} ms`);
    check("G. reset running: no demo order written", (await snap()) === before);
    const res2 = await login();
    const moved = await prisma.order.findUniqueOrThrow({ where: { id: extra.id }, select: { createdAt: true } });
    const age = Date.now() - moved.createdAt.getTime();
    check("G. no reset: the sign-in re-stamps the demo board (a 30-minute-old New order is now under 10 minutes in)", res2.status === 303 && age < 10 * MIN, `${res2.status}, ${Math.round(age / MIN)} min`);
  } finally {
    await prisma.order.deleteMany({ where: { id: extra.id } });
    const sessionWhere = { createdAt: { gte: started }, user: { memberships: { some: { restaurantId: demo.id } } } };
    await prisma.session.deleteMany({ where: sessionWhere });
    const keys = [`demo-login:ip:${hashClientIp(IP)}`, freshenKey(demo.id)];
    await prisma.throttleBucket.deleteMany({ where: { key: { in: keys } } });
    const left = { order: await prisma.order.count({ where: { id: extra.id } }), sessions: await prisma.session.count({ where: sessionWhere }), throttle: await prisma.throttleBucket.count({ where: { key: { in: keys } } }) };
    check("G. cleanup: zero leftover rows", Object.values(left).every((n) => n === 0), JSON.stringify(left));
  }
}

async function main() {
  try {
    await database();
    const base = process.env.BASE_URL?.replace(/\/+$/, "");
    if (base) await http(base);
    else console.log("\nSKIP  G. HTTP sign-in (set BASE_URL to a running server, for example under with-server)");
  } finally {
    await prisma.throttleBucket.deleteMany({ where: { key: { in: restaurantIds.map(freshenKey) } } });
    const left = await purgeTestData(prisma, { restaurantIds, userEmails: [] });
    const slots = await prisma.throttleBucket.count({ where: { key: { in: restaurantIds.map(freshenKey) } } });
    check("cleanup: zero leftover rows", Object.values(left).every((n) => n === 0) && slots === 0, JSON.stringify({ ...left, slots }));
    await prisma.$disconnect();
  }
  console.log(`\n${checks - failures} passed, ${failures} failed`);
  if (failures) process.exit(1);
}

main().catch(async (e) => {
  console.error("FAIL  unexpected error:", e instanceof Error ? `${e.name}: ${e.message}` : e);
  await prisma.$disconnect();
  process.exit(1);
});
