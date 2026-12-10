// Automated test for demo mode (step 17a). Uses a THROWAWAY demo config (random slug, emails and
// table-1 code) plus a throwaway normal restaurant, and deletes them in `finally` (with proof of
// zero leftover rows). Exits non-zero on any failure. Never prints DEMO_PASSWORD or CRON_SECRET.
//
//   npx tsx --env-file=.env scripts/test-demo.ts                       (needs DEMO_PASSWORD)
//   CRON_SECRET=<random> npx tsx scripts/with-server.ts scripts/test-demo.ts
//     -> also the HTTP part; the cron call resets the DEFAULT demo restaurant (slug "demo") on
//        the dev database, which is the demo restaurant itself, never a real one.
import { createHash, randomBytes } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { auth } from "../lib/auth";
import { prisma } from "../lib/prisma";
import { noteServerLog, reportFailure, reportSuiteError, startStep, suiteExitCode } from "./test-report";
import { placeOrder } from "../lib/place-order";
import { generateTableCode } from "../lib/table-code";
import { deleteTable, regenerateCode } from "../lib/tables-core";
import { createInvitation } from "../lib/invitations-core";
import { acceptInvite } from "../lib/accept-invite";
import { invitationRefusal } from "../lib/demo-guard";
import { DemoGuardError, resetDemo, type ResetResult } from "../lib/demo-seed";
import { checkDemo, demoSizeReport } from "../lib/demo-check";
import { verifyInventory } from "../lib/inventory-integrity";
import { DEMO_CONFIG, demoPassword, generatorCanProduce, isDemoEmail, withOverrides } from "../lib/demo-config";
import { getCostStats } from "../lib/stats-core";
import { resolveRange } from "../lib/stats-range";
import { isValidTableCode } from "../lib/table-code";
import { purgeTestData } from "./test-cleanup";

let failures = 0;
let checks = 0;
function check(label: string, ok: boolean, detail = "") {
  checks++;
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${!ok && detail ? `  (${detail})` : ""}`);
  noteServerLog(label);
}
const sfx = randomBytes(4).toString("hex");
const ROOT = process.cwd();
const cfg = withOverrides({
  slug: `demo-t-${sfx}`,
  name: `Demo Test ${sfx}`,
  table1Code: `t1${sfx}`, // "1" is not in the generator's alphabet: never generated
  emails: { owner: `o-${sfx}@demo.invalid`, kitchen: `k-${sfx}@demo.invalid`, waiter: `w-${sfx}@demo.invalid` },
});
const GUARD_SLUG = `demo-g-${sfx}`;
const NORMAL_SLUG = `demo-n-${sfx}`;
const normalEmails = [`demo-n-owner-${sfx}@example.invalid`, `demo-n-new-${sfx}@example.invalid`];
const ownSlugs = [cfg.slug, GUARD_SLUG, NORMAL_SLUG];
const TEST_IP_PREFIX = "203.0.113.";

const done = (r: ResetResult) => {
  if (r.status !== "done") throw new Error(`expected a reset, got ${r.status}`);
  return r;
};
const topicCount = async (rid: string) =>
  (await prisma.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM realtime.messages WHERE topic = ${`kitchen:${rid}:orders`}`)[0].n;
const triggerEnabled = async () =>
  (await prisma.$queryRaw<{ e: string }[]>`SELECT tgenabled::text AS e FROM pg_trigger WHERE tgname = 'orders_changed_trigger'`)[0]?.e === "O";

// A deterministic fingerprint of the demo data (ignores random ids, table codes, user ids, hashes).
async function fingerprint(rid: string) {
  const orders = await prisma.order.findMany({
    where: { restaurantId: rid },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: {
      status: true, createdAt: true, costComplete: true, table: { select: { number: true } },
      items: { orderBy: { id: "asc" }, select: { name: true, unitPrice: true, quantity: true, note: true, choices: { orderBy: { sortOrder: "asc" }, select: { groupName: true, choiceName: true, priceDelta: true } } } },
    },
  });
  const movements = await prisma.stockMovement.findMany({
    where: { restaurantId: rid },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: { type: true, delta: true, costCentimes: true, valueCentimes: true, unitCostMicro: true, createdAt: true, note: true, ingredient: { select: { name: true } } },
  });
  const ingredients = await prisma.ingredient.findMany({ where: { restaurantId: rid }, orderBy: { name: "asc" }, select: { name: true, onHand: true, avgCostMicro: true, lowStockThreshold: true } });
  const text = JSON.stringify({ orders, movements, ingredients }, (_k, v) => (typeof v === "bigint" ? `${v}` : v));
  return createHash("sha256").update(text).digest("hex");
}

// Row counts outside the test restaurants and outside every demo restaurant (must not change).
async function foreignCounts() {
  const excluded = (await prisma.restaurant.findMany({ where: { OR: [{ slug: { in: ownSlugs } }, { isDemo: true }] }, select: { id: true } })).map((r) => r.id);
  const notOurs = { restaurantId: { notIn: excluded } };
  return {
    restaurants: await prisma.restaurant.count({ where: { id: { notIn: excluded } } }),
    orders: await prisma.order.count({ where: notOurs }),
    orderItems: await prisma.orderItem.count({ where: { order: notOurs } }),
    movements: await prisma.stockMovement.count({ where: notOurs }),
    dishes: await prisma.menuItem.count({ where: notOurs }),
    ingredients: await prisma.ingredient.count({ where: notOurs }),
    tables: await prisma.diningTable.count({ where: notOurs }),
    memberships: await prisma.membership.count({ where: notOurs }),
    invitations: await prisma.invitation.count({ where: notOurs }),
    users: await prisma.user.count({ where: { AND: [{ email: { not: { endsWith: "@demo.invalid" } } }, { email: { notIn: normalEmails } }] } }),
  };
}

function runScript(script: string, env: Record<string, string>): { code: number; out: string } {
  try {
    const out = execFileSync(process.execPath, [join(ROOT, "node_modules", "tsx", "dist", "cli.mjs"), "--env-file=.env", script], {
      cwd: ROOT, encoding: "utf8", env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"],
    });
    return { code: 0, out };
  } catch (e) {
    const err = e as { status?: number; stdout?: string; stderr?: string };
    return { code: err.status ?? 1, out: `${err.stdout ?? ""}${err.stderr ?? ""}` };
  }
}

// ---- 1. Config ---------------------------------------------------------------------------------

function testConfig() {
  console.log("\n== Demo config");
  check("default table-1 code 'demotable1' passes isValidTableCode", isValidTableCode(DEMO_CONFIG.table1Code));
  check("...and the generator can never produce it (o, l and 1 are not in its alphabet)", !generatorCanProduce(DEMO_CONFIG.table1Code));
  check("1,000 generated codes are all producible and none is the demo code",
    Array.from({ length: 1000 }, generateTableCode).every((c) => generatorCanProduce(c) && c !== DEMO_CONFIG.table1Code));
  check("defaults: slug demo, Café Atlas, MAD, 8 tables, @demo.invalid emails",
    DEMO_CONFIG.slug === "demo" && DEMO_CONFIG.name === "Café Atlas" && DEMO_CONFIG.currency === "MAD" && DEMO_CONFIG.tableCount === 8 &&
    Object.values(DEMO_CONFIG.emails).every(isDemoEmail));
  let refused = false;
  try { withOverrides({ emails: { owner: "someone@example.com", kitchen: cfg.emails.kitchen, waiter: cfg.emails.waiter } }); } catch { refused = true; }
  check("a config with a non-demo email is refused", refused);
  const saved = process.env.DEMO_PASSWORD;
  let named = "";
  process.env.DEMO_PASSWORD = "Zq7xP"; // 5 characters, a value that cannot appear in the message
  try { demoPassword(); } catch (e) { named = (e as Error).message; }
  process.env.DEMO_PASSWORD = saved;
  check("a short DEMO_PASSWORD is refused with an error naming the variable (value never printed)", named.includes("DEMO_PASSWORD") && !named.includes("Zq7xP"));
}

// Time invariants of a seeded demo restaurant (asOf given):
//   - every order created more than 60 minutes before asOf is SERVED;
//   - every active order (PENDING, PREPARING, READY) is within the 60 minutes before asOf (and not after it);
//   - the history covers 30 distinct local days and the last one is asOf's local day.
async function checkTimeInvariants(rid: string, asOf: Date, label: string): Promise<string> {
  const cutoff = new Date(asOf.getTime() - 3_600_000);
  const [r] = await prisma.$queryRaw<{ days: number; lastDay: string | null; asOfDay: string; oldActive: number; activeOutside: number }[]>`
    WITH a AS (SELECT ((${asOf.toISOString()}::timestamptz) AT TIME ZONE 'Africa/Casablanca')::date AS d),
         o AS (SELECT status, "createdAt", ((("createdAt" AT TIME ZONE 'UTC') AT TIME ZONE 'Africa/Casablanca')::date) AS day
               FROM "Order" WHERE "restaurantId" = ${rid})
    SELECT (SELECT count(DISTINCT day) FROM o)::int AS days,
           (SELECT to_char(max(day), 'YYYY-MM-DD') FROM o) AS "lastDay",
           (SELECT to_char(d, 'YYYY-MM-DD') FROM a) AS "asOfDay",
           (SELECT count(*) FROM o WHERE status <> 'SERVED' AND "createdAt" < ${cutoff})::int AS "oldActive",
           (SELECT count(*) FROM o WHERE status IN ('PENDING', 'PREPARING', 'READY')
              AND ("createdAt" < ${cutoff} OR "createdAt" > ${asOf}))::int AS "activeOutside"`;
  check(`[${label}] every order older than 60 minutes before asOf is SERVED`, r.oldActive === 0, `${r.oldActive} not served`);
  check(`[${label}] every active order is within the 60 minutes before asOf`, r.activeOutside === 0, `${r.activeOutside} outside`);
  check(`[${label}] history covers 30 distinct local days ending on asOf's local day`, r.days === 30 && r.lastDay === r.asOfDay, `${r.days} days, last ${r.lastDay}, asOf day ${r.asOfDay}`);
  return r.asOfDay;
}

// The first hour of the local day: the seed keeps active orders on asOf's day (lib/demo-seed.ts).
// Fixed past local day (2026-10-14, Africa/Casablanca = UTC+0 since 2026-09-20), converted by the DB.
async function testMidnight(rid: string) {
  // 00:03: with the OLD seed every active order fell on the previous day (29 days, none today;
  // reproduced on Nov 27, 2026). 00:15 / 00:59 / 01:00: the times asked for in the review.
  for (const time of ["00:03", "00:15", "00:59", "01:00"]) {
    const [{ at }] = await prisma.$queryRaw<{ at: Date }[]>`
      SELECT (${`2026-10-14 ${time}`}::timestamp AT TIME ZONE 'Africa/Casablanca') AS at`;
    const r = await resetDemo({ config: cfg, asOf: at });
    check(`reset with asOf ${time} local: done`, r.status === "done");
    await checkTimeInvariants(rid, at, `asOf ${time} local`);
    const t1 = await prisma.order.count({ where: { restaurantId: rid, table: { number: 1 }, OR: [{ status: "PENDING" }, { createdAt: { gt: new Date(at.getTime() - 3_600_000) } }] } });
    check(`[asOf ${time} local] table 1 has no PENDING and no recent order`, t1 === 0);
    const integrity = await verifyInventory(prisma, { restaurantId: rid });
    check(`[asOf ${time} local] ledger integrity holds`, integrity.problems.length === 0, integrity.problems.slice(0, 2).join(" | "));
  }
  // Back to "now" for the following sections (they expect history ending today).
  const back = await resetDemo({ config: cfg });
  check("reset back to asOf = now: done", back.status === "done");
}

// ---- 2. Reset: structure, determinism, realtime, locks, a concurrent order ----------------------

async function testReset(normal: { id: string; slug: string; code: string; dish: string }) {
  console.log("\n== Reset (throwaway demo config)");
  const asOf = new Date(Math.floor((Date.now() - 2 * 86_400_000) / 60_000) * 60_000);
  // Each ping-check order gets a fresh table, so the per-table order caps never interfere.
  let extraTable = 100;
  const nOrder = async () => {
    const t = await prisma.diningTable.create({ data: { restaurantId: normal.id, number: ++extraTable, code: generateTableCode() }, select: { code: true } });
    return placeOrder({ slug: normal.slug, tableCode: t.code, items: [{ id: normal.dish, quantity: 1 }] });
  };
  const before0 = await topicCount(normal.id);
  check("baseline: a normal order sends a realtime ping (realtime.messages +1)", (await nOrder()).ok && (await topicCount(normal.id)) === before0 + 1);

  const r1 = done(await resetDemo({ config: cfg, asOf }));
  const rid = r1.restaurantId;
  console.log(`TIMING  first reset: ${JSON.stringify(r1.timings)}`);
  console.log(`COUNTS  ${JSON.stringify(r1.counts)}`);
  const demoTopicAfter1 = await topicCount(rid);
  check(`(b) the bulk-inserted orders (${r1.counts.orders}) produced NO realtime message`, demoTopicAfter1 === 0, String(demoTopicAfter1));
  const n1 = await topicCount(normal.id);
  check("(a) after a committed reset, a normal order still sends a ping", (await nOrder()).ok && (await topicCount(normal.id)) === n1 + 1);
  check("trigger enabled after a successful reset", await triggerEnabled());
  const leaks = await Promise.all(Array.from({ length: 20 }, () => prisma.$queryRaw<{ v: string | null }[]>`SELECT current_setting('kadence.skip_order_ping', true) AS v`));
  check("(c) the skip flag never leaks: 20 later queries on the pool all see it unset", leaks.every((r) => r[0].v !== "on"), JSON.stringify(leaks.map((r) => r[0].v)));

  // Structure.
  const r = await prisma.restaurant.findUniqueOrThrow({ where: { id: rid }, select: { isDemo: true, name: true, currency: true, autoHideOutOfStock: true } });
  check("restaurant: isDemo, name, MAD, auto-hide OFF", r.isDemo && r.name === cfg.name && r.currency === "MAD" && !r.autoHideOutOfStock);
  check("6 categories, 24 dishes, 36 ingredients, 8 tables", r1.counts.categories === 6 && r1.counts.dishes === 24 && r1.counts.ingredients === 36 && r1.counts.tables === 8);
  const t1 = await prisma.diningTable.findFirst({ where: { restaurantId: rid, number: 1 }, select: { code: true } });
  check("table 1 has the fixed code", t1?.code === cfg.table1Code);
  const bolo = await prisma.menuItem.findFirst({
    where: { restaurantId: rid, name: "Bolognese" },
    select: { optionGroups: { select: { required: true, translations: { select: { locale: true, name: true } }, choices: { select: { name: true, priceDelta: true, recipeLines: { select: { id: true } } } } } } },
  });
  const pasta = bolo?.optionGroups[0];
  check("Bolognese: one required group 'Pasta type' with Bucatini (+5 MAD), Spaghetti, Linguine, each with its own recipe",
    !!pasta && pasta.required && pasta.translations.some((t) => t.locale === "en" && t.name === "Pasta type") &&
    pasta.choices.map((c) => c.name).sort().join() === "Bucatini,Linguine,Spaghetti" &&
    pasta.choices.find((c) => c.name === "Bucatini")?.priceDelta === 500 && pasta.choices.every((c) => c.recipeLines.length === 1));
  const tr = await prisma.menuItemTranslation.groupBy({ by: ["locale"], where: { menuItem: { restaurantId: rid } }, _count: true });
  check("every dish has en, fr and ar translations", tr.length === 3 && tr.every((g) => g._count === 24));
  check("some dishes carry private recipe notes", (await prisma.menuItem.count({ where: { restaurantId: rid, recipeNotes: { not: null } } })) >= 3);
  const users = await prisma.user.findMany({ where: { email: { in: Object.values(cfg.emails) } }, select: { name: true, emailVerified: true, memberships: { select: { restaurantId: true, role: true } }, accounts: { select: { providerId: true, accountId: true, userId: true, password: true } } } });
  check("3 demo users (Demo Owner/Kitchen/Waiter), emailVerified false, one credential account each (accountId = user id, hashed password)",
    users.length === 3 && users.map((u) => u.name).sort().join() === "Demo Kitchen,Demo Owner,Demo Waiter" && users.every((u) => !u.emailVerified) &&
    users.every((u) => u.accounts.length === 1 && u.accounts[0].providerId === "credential" && u.accounts[0].accountId === u.accounts[0].userId && !!u.accounts[0].password && u.accounts[0].password !== process.env.DEMO_PASSWORD));
  check("demo users are members of the demo restaurant ONLY, with OWNER, KITCHEN, WAITER",
    users.every((u) => u.memberships.length === 1 && u.memberships[0].restaurantId === rid) &&
    users.flatMap((u) => u.memberships.map((m) => m.role)).sort().join() === "KITCHEN,OWNER,WAITER");
  const integrity = await verifyInventory(prisma, { restaurantId: rid });
  check(`integrity verification passes (${integrity.ingredients} ingredients, ${integrity.movements} movements)`, integrity.problems.length === 0, integrity.problems.slice(0, 3).join(" | "));

  // Time rules.
  const latest = await prisma.order.aggregate({ where: { restaurantId: rid }, _max: { createdAt: true } });
  const latestMove = await prisma.stockMovement.aggregate({ where: { restaurantId: rid }, _max: { createdAt: true } });
  check("no timestamp is after asOf (orders and movements)", latest._max.createdAt! <= asOf && latestMove._max.createdAt! <= asOf);
  const active = await prisma.order.findMany({ where: { restaurantId: rid, status: { not: "SERVED" } }, select: { status: true, createdAt: true, table: { select: { number: true } } } });
  const pending = active.filter((o) => o.status === "PENDING");
  check(`active orders (${active.length}): all within the 60 minutes before asOf, on tables 2..8, one per table`,
    active.every((o) => o.createdAt.getTime() >= asOf.getTime() - 3_600_000 && o.table.number >= 2) && new Set(active.map((o) => o.table.number)).size === active.length);
  check(`at most 5 PENDING orders (${pending.length}), PREPARING and READY present`, pending.length >= 1 && pending.length <= 5 && active.some((o) => o.status === "PREPARING") && active.some((o) => o.status === "READY"));
  const recentT1 = await prisma.order.count({ where: { restaurantId: rid, table: { number: 1 }, createdAt: { gt: new Date(asOf.getTime() - 3_600_000) } } });
  const pendingT1 = await prisma.order.count({ where: { restaurantId: rid, table: { number: 1 }, status: "PENDING" } });
  check("table 1: no order in the 60 minutes before asOf and no PENDING order", recentT1 === 0 && pendingT1 === 0);
  const asOfDay = await checkTimeInvariants(rid, asOf, "asOf two days ago");
  const hours = await prisma.$queryRaw<{ h: number; n: number }[]>`
    SELECT EXTRACT(HOUR FROM ((o."createdAt" AT TIME ZONE 'UTC') AT TIME ZONE 'Africa/Casablanca'))::int AS h, count(*)::int AS n
    FROM "Order" o WHERE o."restaurantId" = ${rid} AND o.status = 'SERVED' GROUP BY 1`;
  const byHour = new Map(hours.map((h) => [h.h, h.n]));
  check("served orders only between 10:00 and 23:00 local, with lunch (12-14) and dinner (19-22) peaks",
    hours.every((h) => h.h >= 10 && h.h <= 22) && (byHour.get(13) ?? 0) > (byHour.get(16) ?? 0) && (byHour.get(20) ?? 0) > (byHour.get(17) ?? 0));
  const perDay = await prisma.$queryRaw<{ n: number }[]>`
    SELECT count(*)::int AS n FROM "Order" o WHERE o."restaurantId" = ${rid}
      AND ((o."createdAt" AT TIME ZONE 'UTC') AT TIME ZONE 'Africa/Casablanca')::date < ${asOfDay}::date
    GROUP BY ((o."createdAt" AT TIME ZONE 'UTC') AT TIME ZONE 'Africa/Casablanca')::date`;
  check(`25 to 60 orders on every full day (${Math.min(...perDay.map((d) => d.n))}..${Math.max(...perDay.map((d) => d.n))})`, perDay.every((d) => d.n >= 25 && d.n <= 60));
  const lines = await prisma.orderItem.count({ where: { order: { restaurantId: rid } } });
  const noted = await prisma.orderItem.count({ where: { order: { restaurantId: rid }, note: { not: null } } });
  check(`notes on about 8 % of lines (${((noted / lines) * 100).toFixed(1)} %)`, noted / lines > 0.04 && noted / lines < 0.12);
  const stats = await getCostStats(rid, resolveRange("7d", asOfDay));
  check(`cost coverage (7 days to asOf) between 85 % and 97 % (${((stats.current.coverage ?? 0) * 100).toFixed(1)} %)`,
    stats.current.coverage !== null && stats.current.coverage >= 0.85 && stats.current.coverage <= 0.97 && stats.current.sales > 0);
  const fp1 = await fingerprint(rid);

  // Second reset, same asOf: identical data; old users and sessions gone. During it: a visitor's
  // order on demo table 1 (old data), a lock probe, and an order in another restaurant.
  const oldOwner = await prisma.user.findUniqueOrThrow({ where: { email: cfg.emails.owner }, select: { id: true } });
  await prisma.session.create({ data: { id: `s-${sfx}`, token: `tok-${sfx}`, userId: oldOwner.id, expiresAt: new Date(Date.now() + 86_400_000), createdAt: new Date(), updatedAt: new Date() } });
  let visitor: Promise<{ ok: boolean; error?: string }> | null = null;
  let otherMs = -1;
  let otherOk = false;
  let modes: string[] = [];
  const r2 = done(await resetDemo({
    config: cfg,
    asOf,
    onPhase: async (phase) => {
      if (phase === "deleted") {
        visitor = placeOrder({ slug: cfg.slug, tableCode: cfg.table1Code, items: [{ id: (await prisma.menuItem.findFirstOrThrow({ where: { restaurantId: rid, name: "Harira" }, select: { id: true } })).id, quantity: 1 }] }) as Promise<{ ok: boolean; error?: string }>;
      } else {
        const rows = await prisma.$queryRaw<{ mode: string }[]>`SELECT DISTINCT mode FROM pg_locks WHERE relation = '"Order"'::regclass`;
        modes = rows.map((x) => x.mode).sort();
        const t = Date.now();
        otherOk = (await nOrder()).ok;
        otherMs = Date.now() - t;
      }
    },
  }));
  console.log(`TIMING  second reset: ${JSON.stringify(r2.timings)}`);
  console.log(`LOCKS   modes held on "Order" during the reset: ${modes.join(", ") || "none"}`);
  check("no table-level lock on \"Order\" during the reset (no SHARE ROW EXCLUSIVE / EXCLUSIVE / ACCESS EXCLUSIVE)",
    !modes.some((m) => ["ShareRowExclusiveLock", "ExclusiveLock", "AccessExclusiveLock", "ShareLock"].includes(m)), modes.join(","));
  check(`an order in ANOTHER restaurant during the reset is not blocked (${otherMs} ms)`, otherOk && otherMs >= 0 && otherMs < 5_000);
  const visitorResult = await (visitor as unknown as Promise<{ ok: boolean; error?: string }>);
  const afterVisitor = await prisma.order.count({ where: { restaurantId: rid } });
  check(`a visitor's order on demo table 1 during the reset: ${visitorResult.ok ? "survived" : `cleanly refused (${visitorResult.error})`}, data consistent`,
    (visitorResult.ok ? afterVisitor === r2.counts.orders + 1 : afterVisitor === r2.counts.orders) && (await verifyInventory(prisma, { restaurantId: rid })).problems.length === 0);
  if (visitorResult.ok) await prisma.order.deleteMany({ where: { restaurantId: rid, createdAt: { gt: asOf } } });
  check("second reset, same asOf: identical data (fingerprint) and identical counts",
    (await fingerprint(rid)) === fp1 && JSON.stringify({ ...r2.counts, deleted: null }) === JSON.stringify({ ...r1.counts, deleted: null }));
  check(`second reset deleted the previous run's rows (${r2.counts.deleted.orders} orders, ${r2.counts.deleted.movements} movements, ${r2.counts.deleted.users} users)`,
    r2.counts.deleted.orders === r1.counts.orders && r2.counts.deleted.users === 3);
  const newOwner = await prisma.user.findUniqueOrThrow({ where: { email: cfg.emails.owner }, select: { id: true } });
  check("users kept (same ids, still exactly 3); the old session is gone",
    newOwner.id === oldOwner.id && (await prisma.user.count({ where: { email: { in: Object.values(cfg.emails) } } })) === 3 &&
    (await prisma.session.count({ where: { id: `s-${sfx}` } })) === 0 &&
    (await prisma.account.count({ where: { userId: oldOwner.id } })) === 1 && (await prisma.membership.count({ where: { userId: oldOwner.id } })) === 1);
  const [lockFree] = await prisma.$queryRaw<{ ok: boolean }[]>`SELECT pg_try_advisory_lock(hashtext(${`kadence:demo-reset:${cfg.slug}`})) AS ok`;
  if (lockFree.ok) await prisma.$queryRaw`SELECT pg_advisory_unlock(hashtext(${`kadence:demo-reset:${cfg.slug}`}))`;
  check("no stuck lock: the reset's advisory lock is free again", lockFree.ok);

  // Forced failure: everything rolls back; trigger enabled; flag not leaked; pings still work.
  let failed = false;
  try { await resetDemo({ config: cfg, asOf: new Date(asOf.getTime() + 3_600_000), failBeforeCommit: true }); } catch (e) { failed = (e as Error).message.includes("forced failure"); }
  check("forced failure -> the reset throws", failed);
  check("...and rolls back completely (fingerprint unchanged)", (await fingerprint(rid)) === fp1);
  check("trigger enabled after a forced failure (rollback)", await triggerEnabled());
  const n2 = await topicCount(normal.id);
  check("(a) after a rollback, a normal order still sends a ping", (await nOrder()).ok && (await topicCount(normal.id)) === n2 + 1);

  // Concurrent resets (asOf = now): one runs, the other reports "already running".
  const first = resetDemo({ config: cfg });
  await new Promise((resolve) => setTimeout(resolve, 2_500));
  const second = await resetDemo({ config: cfg });
  const firstResult = await first;
  check("concurrent resets: one runs, the other reports \"already-running\"", firstResult.status === "done" && second.status === "already-running", `${firstResult.status}/${second.status}`);
  return rid;
}

// ---- 3. Guard, check-demo, restrictions, scripts -----------------------------------------------------

async function testGuardAndChecks(rid: string) {
  console.log("\n== Guard and check-demo");
  const g = await prisma.restaurant.create({ data: { slug: GUARD_SLUG, name: "Not a demo", isDemo: false }, select: { id: true } });
  const cat = await prisma.category.create({ data: { restaurantId: g.id, name: "Real" }, select: { id: true } });
  await prisma.menuItem.create({ data: { restaurantId: g.id, categoryId: cat.id, name: "Real dish", price: 1000 } });
  let refused = false;
  try {
    await resetDemo({ config: { ...cfg, slug: GUARD_SLUG, emails: { owner: `og-${sfx}@demo.invalid`, kitchen: `kg-${sfx}@demo.invalid`, waiter: `wg-${sfx}@demo.invalid` } } });
  } catch (e) { refused = e instanceof DemoGuardError; }
  check("guard: a NON-demo restaurant with the demo slug is refused (DemoGuardError)", refused);
  check("...and nothing changed there (still not demo, its dish intact, no demo users created)",
    !(await prisma.restaurant.findUniqueOrThrow({ where: { id: g.id } })).isDemo && (await prisma.menuItem.count({ where: { restaurantId: g.id } })) === 1 &&
    (await prisma.user.count({ where: { email: `og-${sfx}@demo.invalid` } })) === 0);

  check("checkDemo on the fresh demo restaurant: no problem", (await checkDemo(cfg)).length === 0, (await checkDemo(cfg)).join(" | "));
  // Size caps (step 18): the seed keeps at least 25 % headroom under every demo cap.
  const sizes = await demoSizeReport(rid);
  check(`seed sizes vs demo caps, each at most 75 %: ${sizes.map((s) => `${s.label} ${s.count}/${s.cap}`).join(", ")}`,
    sizes.length === 6 && sizes.every((s) => s.withinHeadroom), JSON.stringify(sizes.filter((s) => !s.withinHeadroom)));
  const outsider = await prisma.user.create({ data: { id: `u-${sfx}`, name: "Outsider", email: normalEmails[1], emailVerified: false, createdAt: new Date(), updatedAt: new Date() } });
  await prisma.membership.create({ data: { userId: outsider.id, restaurantId: rid, role: "WAITER" } });
  const planted = await checkDemo(cfg);
  check("negative control: a non-demo member of the demo restaurant is reported", planted.some((p) => p.includes("non-demo account")), planted.join(" | "));
  await prisma.user.delete({ where: { id: outsider.id } });
  check("...removed: checkDemo is clean again", (await checkDemo(cfg)).length === 0);
}

async function testRestrictions(rid: string, normal: { id: string; slug: string }) {
  console.log("\n== DEMO_RESTRICTED (demo) versus normal behaviour");
  const demoTable = await prisma.diningTable.findFirstOrThrow({ where: { restaurantId: rid, number: 3 }, select: { id: true, code: true } });
  check("demo: regenerate a table code -> DEMO_RESTRICTED, code unchanged",
    JSON.stringify(await regenerateCode(rid, demoTable.id)) === JSON.stringify({ ok: false, error: "DEMO_RESTRICTED" }) &&
    (await prisma.diningTable.findUniqueOrThrow({ where: { id: demoTable.id } })).code === demoTable.code);
  check("demo: delete a table -> DEMO_RESTRICTED, table still there",
    JSON.stringify(await deleteTable(rid, demoTable.id)) === JSON.stringify({ ok: false, error: "DEMO_RESTRICTED" }) &&
    (await prisma.diningTable.count({ where: { id: demoTable.id } })) === 1);
  const demoOwner = await prisma.user.findUniqueOrThrow({ where: { email: cfg.emails.owner }, select: { id: true } });
  check("demo: create an invitation -> DEMO_RESTRICTED, none created",
    JSON.stringify(await createInvitation({ id: rid, isDemo: true }, demoOwner.id, "someone@example.invalid", "WAITER")) === JSON.stringify({ ok: false, error: "DEMO_RESTRICTED" }) &&
    (await prisma.invitation.count({ where: { restaurantId: rid } })) === 0);

  const nOwner = await prisma.user.findUniqueOrThrow({ where: { email: normalEmails[0] }, select: { id: true } });
  const spare = await prisma.diningTable.create({ data: { restaurantId: normal.id, number: 99, code: generateTableCode() }, select: { id: true, code: true } });
  check("normal: regenerate -> ok, the code changed",
    (await regenerateCode(normal.id, spare.id)).ok && (await prisma.diningTable.findUniqueOrThrow({ where: { id: spare.id } })).code !== spare.code);
  check("normal: delete a table without orders -> ok", (await deleteTable(normal.id, spare.id)).ok && (await prisma.diningTable.count({ where: { id: spare.id } })) === 0);
  const inv = await createInvitation({ id: normal.id, isDemo: false }, nOwner.id, `invitee-${sfx}@example.invalid`, "KITCHEN");
  check("normal: create an invitation -> ok", inv.ok && (await prisma.invitation.count({ where: { restaurantId: normal.id, email: `invitee-${sfx}@example.invalid` } })) === 1);
  check("normal restaurant: inviting an @demo.invalid address -> DEMO_RESTRICTED (any restaurant)",
    JSON.stringify(await createInvitation({ id: normal.id, isDemo: false }, nOwner.id, `x-${sfx}@DEMO.invalid`, "WAITER")) === JSON.stringify({ ok: false, error: "DEMO_RESTRICTED" }));

  // acceptInvite for an invitation addressed to a demo email (inserted directly, as if legacy).
  const token = randomBytes(32).toString("base64url");
  await prisma.invitation.create({ data: { email: `acc-${sfx}@demo.invalid`, role: "WAITER", tokenHash: createHash("sha256").update(token).digest("hex"), expiresAt: new Date(Date.now() + 86_400_000), restaurantId: normal.id, invitedById: nOwner.id } });
  const form = new FormData();
  form.set("name", "Demo Intruder");
  form.set("password", "a-long-enough-password");
  form.set("confirm", "a-long-enough-password");
  const acc = await acceptInvite(token, form);
  check("acceptInvite of an invitation to a demo email -> DEMO_RESTRICTED, no account, no membership",
    JSON.stringify(acc) === JSON.stringify({ ok: false, error: "DEMO_RESTRICTED" }) && (await prisma.user.count({ where: { email: `acc-${sfx}@demo.invalid` } })) === 0);
  check("joinInvite rule: a signed-in demo account is refused; a normal one is allowed",
    invitationRefusal({ invitationEmail: "a@example.invalid", restaurantIsDemo: false, userEmail: cfg.emails.waiter }) === "DEMO_RESTRICTED" &&
    invitationRefusal({ invitationEmail: "a@example.invalid", restaurantIsDemo: false, userEmail: "a@example.invalid" }) === null &&
    invitationRefusal({ invitationEmail: "a@example.invalid", restaurantIsDemo: true }) === "DEMO_RESTRICTED");
  const join = readFileSync("lib/accept-invite.ts", "utf8");
  const joinBody = join.slice(join.indexOf("export async function joinInvite"));
  check("joinInvite applies the rule (with the session's email) BEFORE claiming the invitation",
    joinBody.indexOf("invitationRefusal(") > 0 && joinBody.indexOf("userEmail: session.user.email") > 0 && joinBody.indexOf("invitationRefusal(") < joinBody.indexOf("invitation.updateMany"));
  const tables = readFileSync("lib/tables.ts", "utf8");
  check("table wrappers refuse demo restaurants too (regenerate and delete pass demoRestricted)",
    tables.includes("await getOwnerContextForWrite(slug, { demoRestricted })") &&
    readFileSync("lib/demo-write-gate.ts", "utf8").includes('if (opts.demoRestricted) return "DEMO_RESTRICTED";') &&
    /regenerateCode\(restaurantId, tableId\), true\)/.test(tables) && /deleteTable\(restaurantId, tableId\), true\)/.test(tables));
  const logFiles = ["lib/tables.ts", "lib/invitations.ts", "lib/accept-invite.ts", "app/api/demo-reset/route.ts"];
  const badLogs = logFiles.filter((f) => /console\.error\([^)]*,\s*(error|e)\s*\)/.test(readFileSync(f, "utf8")));
  check("logging: tables, invitations, accept-invite and the demo-reset route log only { name, code }", badLogs.length === 0, badLogs.join(","));

  // Scripts refuse demo accounts for non-demo restaurants.
  const add = runScript("scripts/add-member.ts", { STAFF_EMAIL: cfg.emails.kitchen, RESTAURANT_SLUG: NORMAL_SLUG, STAFF_ROLE: "WAITER" });
  check("add-member: a demo account into a NORMAL restaurant -> refused, no membership",
    add.code !== 0 && add.out.includes("@demo.invalid") &&
    (await prisma.membership.count({ where: { restaurantId: normal.id, user: { email: cfg.emails.kitchen } } })) === 0);
  const boot = runScript("scripts/bootstrap-restaurant.ts", { RESTAURANT_NAME: "X", RESTAURANT_SLUG: `demo-b-${sfx}`, OWNER_EMAIL: cfg.emails.owner });
  check("bootstrap-restaurant: a demo owner -> refused, nothing created", boot.code !== 0 && boot.out.includes("@demo.invalid") && (await prisma.restaurant.count({ where: { slug: `demo-b-${sfx}` } })) === 0);
  const bootDemo = runScript("scripts/bootstrap-restaurant.ts", { RESTAURANT_NAME: "X", RESTAURANT_SLUG: "demo", OWNER_EMAIL: normalEmails[0] });
  check("bootstrap-restaurant: the slug \"demo\" is reserved", bootDemo.code !== 0 && bootDemo.out.includes("reserved"));
}

// ---- 4. HTTP (via scripts/with-server.ts) ----------------------------------------------------------

async function testHttp(rid: string) {
  const base = process.env.BASE_URL?.replace(/\/+$/, "");
  if (!base) {
    console.log("\nSKIP  pages over HTTP (run through scripts/with-server.ts)");
    return;
  }
  console.log(`\n== Pages and the cron route over HTTP (${base})`);
  const password = process.env.DEMO_PASSWORD ?? "";
  const secret = process.env.CRON_SECRET ?? "";
  const bodies: string[] = [];
  const origin = (process.env.BETTER_AUTH_URL ?? base).replace(/\/+$/, "");
  const cookies: Record<string, string> = {};
  for (const [i, role] of (["owner", "kitchen", "waiter"] as const).entries()) {
    const r = await fetch(`${base}/api/auth/sign-in/email`, {
      method: "POST",
      headers: { "content-type": "application/json", origin, "x-forwarded-for": `${TEST_IP_PREFIX}${100 + i}` },
      body: JSON.stringify({ email: cfg.emails[role], password }),
    });
    bodies.push(await r.text());
    cookies[role] = (r.headers.get("set-cookie") ?? "").split(/,(?=\s*[^;,=\s]+=)/).map((c) => c.split(";")[0].trim()).join("; ");
    check(`${role} signs in with the real sign-in endpoint`, r.status === 200 && cookies[role].length > 0, `status ${r.status}`);
  }
  const get = async (path: string, cookie?: string) => {
    const r = await fetch(`${base}${path}`, { redirect: "manual", headers: cookie ? { cookie } : {} });
    const body = await r.text();
    bodies.push(body);
    return { status: r.status, body };
  };
  const nf = (b: string) => /NEXT_HTTP_ERROR_FALLBACK;404/.test(b);
  const s = cfg.slug;
  const ownerStats = await get(`/en/kitchen/${s}/stats`, cookies.owner);
  const cov = /Cost coverage: ([\d.]+)\s*%/.exec(ownerStats.body.replace(/<!-- -->/g, ""));
  const coverage = cov ? Number(cov[1]) : NaN;
  check(`owner: stats page with non-zero sales and cost coverage between 85 % and 97 % (${coverage} %)`,
    ownerStats.status === 200 && !nf(ownerStats.body) && !ownerStats.body.includes(">No sales in this period") && coverage >= 85 && coverage <= 97);
  for (const p of ["inventory", "menu"]) {
    const page = await get(`/en/kitchen/${s}/${p}`, cookies.owner);
    check(`owner: ${p} page opens, with the demo notice`, page.status === 200 && !nf(page.body) && page.body.includes(">Demo: shared data, reset daily<"));
  }
  for (const role of ["kitchen", "waiter"] as const) {
    const board = await get(`/en/kitchen/${s}`, cookies[role]);
    check(`${role}: kitchen board opens, with the demo notice and active orders`, board.status === 200 && !nf(board.body) && board.body.includes(">Demo: shared data, reset daily<"));
    for (const p of ["stats", "inventory", "menu", "team", "tables"]) {
      check(`${role}: /${p} is a streamed 404`, nf((await get(`/en/kitchen/${s}/${p}`, cookies[role])).body));
    }
  }
  const publicMenu = await get(`/en/r/${s}/t/${cfg.table1Code}`);
  check("public menu of demo table 1 opens", publicMenu.status === 200 && publicMenu.body.includes("Bolognese"));

  // Cron route (resets the DEFAULT demo restaurant "demo": the demo itself, never a real one).
  const none = await fetch(`${base}/api/demo-reset`);
  const wrong = await fetch(`${base}/api/demo-reset`, { headers: { authorization: `Bearer ${secret}x` } });
  bodies.push(await none.text(), await wrong.text());
  check("cron: no Authorization -> 401; wrong secret -> 401", none.status === 401 && wrong.status === 401);
  if (!secret) {
    console.log("SKIP  cron with the secret (start with CRON_SECRET=<random> so the server process has it)");
  } else {
    // The demo users keep their ids across resets (lib/demo-seed.ts); their credential account is recreated.
    const ownerAccount = () => prisma.account.findFirst({ where: { user: { email: DEMO_CONFIG.emails.owner }, providerId: "credential" }, select: { id: true } });
    const before = await ownerAccount();
    const t = Date.now();
    const ok = await fetch(`${base}/api/demo-reset`, { headers: { authorization: `Bearer ${secret}` } });
    const okBody = await ok.text();
    bodies.push(okBody);
    const after = await ownerAccount();
    console.log(`TIMING  cron reset over HTTP: ${Date.now() - t} ms`);
    check("cron: correct secret -> 200 { ok: true } and a reset really happened (demo owner's account recreated)",
      ok.status === 200 && okBody === JSON.stringify({ ok: true }) && !!after && after.id !== before?.id);
  }
  const board = await get(`/en/kitchen/${s}`, cookies.kitchen);
  bodies.push(board.body);
  check("DEMO_PASSWORD and CRON_SECRET never appear in any page or API response",
    password.length >= 16 && bodies.every((b) => !b.includes(password) && (!secret || !b.includes(secret))));
  void rid;
}

// ---- Cleanup ---------------------------------------------------------------------------------------

async function cleanup() {
  const ids = (await prisma.restaurant.findMany({ where: { slug: { in: [...ownSlugs, `demo-b-${sfx}`] } }, select: { id: true } })).map((r) => r.id);
  const emails = [...Object.values(cfg.emails), `og-${sfx}@demo.invalid`, `kg-${sfx}@demo.invalid`, `wg-${sfx}@demo.invalid`, `acc-${sfx}@demo.invalid`, ...normalEmails];
  // Shared robust cleanup (scripts/test-cleanup.ts): dependency order, retries, throws loudly if rows remain.
  await purgeTestData(prisma, { restaurantIds: ids, userEmails: emails });
  await prisma.rateLimit.deleteMany({ where: { key: { startsWith: TEST_IP_PREFIX } } });
  const left = {
    restaurants: await prisma.restaurant.count({ where: { slug: { in: [...ownSlugs, `demo-b-${sfx}`] } } }),
    orders: await prisma.order.count({ where: { restaurantId: { in: ids } } }),
    movements: await prisma.stockMovement.count({ where: { restaurantId: { in: ids } } }),
    users: await prisma.user.count({ where: { email: { in: emails } } }),
    sessions: await prisma.session.count({ where: { id: `s-${sfx}` } }),
    rateLimitRows: await prisma.rateLimit.count({ where: { key: { startsWith: TEST_IP_PREFIX } } }),
  };
  console.log("\nRows left by the test:", left);
  if (Object.values(left).some((n) => n !== 0)) {
    failures++;
    console.log("FAIL  cleanup left rows behind");
  }
}

async function main() {
  try {
    startStep("testConfig");
    testConfig();
    const before = await foreignCounts();
    // A throwaway NORMAL restaurant with an owner, a table and a dish (pings, normal behaviour).
    const nOwner = await auth.api.signUpEmail({ body: { name: "Normal Owner", email: normalEmails[0], password: randomBytes(18).toString("base64url") } });
    const n = await prisma.restaurant.create({ data: { slug: NORMAL_SLUG, name: `Normal ${sfx}` }, select: { id: true, slug: true } });
    await prisma.membership.create({ data: { userId: nOwner.user.id, restaurantId: n.id, role: "OWNER" } });
    const nc = await prisma.category.create({ data: { restaurantId: n.id, name: "Mains" }, select: { id: true } });
    const nd = await prisma.menuItem.create({ data: { restaurantId: n.id, categoryId: nc.id, name: `Dish ${sfx}`, price: 1000 }, select: { id: true } });
    const nt = await prisma.diningTable.create({ data: { restaurantId: n.id, number: 1, code: generateTableCode() }, select: { code: true } });
    const normal = { id: n.id, slug: n.slug, code: nt.code, dish: nd.id };

    startStep("testReset");

    const rid = await testReset(normal);
    startStep("testMidnight");
    await testMidnight(rid);
    startStep("testGuardAndChecks");
    await testGuardAndChecks(rid);
    startStep("testRestrictions");
    await testRestrictions(rid, normal);
    startStep("testHttp");
    await testHttp(rid);
    const after = await foreignCounts();
    check("no rows were written to any restaurant or user outside the test and demo ones", JSON.stringify(after) === JSON.stringify(before), `${JSON.stringify(before)} -> ${JSON.stringify(after)}`);
  } catch (error) {
    const e = error as { name?: string; message?: string; stack?: string };
    if (reportSuiteError(error)) failures++;
    console.error(String(e?.stack ?? "").split("\n").filter((l) => l.includes("kadence")).slice(0, 5).join("\n"));
  } finally {
    try {
      await cleanup();
    } catch (error) {
      failures++;
      reportFailure("cleanup error", error);
    }
    await prisma.$disconnect();
  }
  console.log(failures === 0 ? `\nAll ${checks} demo checks passed.` : `\n${failures} of ${checks} check(s) failed.`);
  process.exitCode = suiteExitCode(failures);
}

main();
