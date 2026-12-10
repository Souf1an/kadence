// Tests the size caps (lib/size-caps.ts, step 18) in THROWAWAY restaurants (normal ones and isDemo
// ones), deleted in `finally` with proof of zero leftovers.
//   npx tsx --env-file=.env scripts/test-growth-caps.ts                 core: ingredients, tables, movements
//   SQL_COUNTER_OUT=<new file> npx tsx scripts/with-server.ts --server-env "NODE_OPTIONS=--require ./scripts/sql-counter-preload.cjs" scripts/test-growth-caps.ts
//                                                                        + HTTP: categories, dishes, roles,
//                                                                        + the concurrency proof (needs DEMO_PASSWORD)
// DEMO creator bursts (owner's rule, Nov 29, 2026): capped creates in a demo serialize on the restaurant
// gate (mode "cap") AND each waits at most the gate's 3 s lock_timeout, so a burst of N simultaneous demo
// creators would turn queueing into DEMO_RESETTING. The test measures the capped-create transaction time
// first and runs demo bursts in waves of floor(2000 ms / that time), between 2 and 10. Outcomes: ok, the
// cap's code, or DEMO_RESETTING ONLY with an observed gate wait >= 2.9 s (queueing behind other creators,
// not a reset: none runs during the bursts). Real restaurants take no lock_timeout and never return
// DEMO_RESETTING.
// pool-trace MUST stay the first import (it patches pg before lib/prisma.ts creates the pool).
import { als, newTrace, recordStatements, type Trace } from "./pool-trace";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { prisma } from "../lib/prisma";
import { auth } from "../lib/auth";
import { DEMO_CAPS, NORMAL_CAPS } from "../lib/size-caps";
import { RestaurantBusy } from "../lib/restaurant-lock";
import { addIngredient, recordWaste, restock, stocktake, unarchiveIngredient } from "../lib/inventory-core";
import { addTable, addTables } from "../lib/tables-core";
import { addDishRecipeLine, setAutoHideOutOfStock } from "../lib/recipes-core";
import { advanceOrderAs } from "../lib/advance-order-core";
import { placeOrder } from "../lib/place-order";
import { generateTableCode } from "../lib/table-code";
import { verifyInventory } from "../lib/inventory-integrity";
import { resetDemo } from "../lib/demo-seed";
import { demoPassword, withOverrides } from "../lib/demo-config";
import { purgeTestData } from "./test-cleanup";
import { callAction, getPage, renderedActions, signIn } from "./action-form";
import { noteServerLog, describeError, noteEnvironment, reportFailure, reportSuiteError, startStep, suiteExitCode } from "./test-report";
import { interleave, runInWaves } from "./test-waves";

let checks = 0;
let failures = 0;
function check(label: string, ok: boolean, detail = "") {
  checks++;
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${!ok && detail ? `  (${detail})` : ""}`);
  noteServerLog(label);
}
const hex = () => randomBytes(4).toString("hex");
const sfx = hex();
const key = () => randomBytes(16).toString("hex");
const restaurantIds: string[] = [];
const userIds: string[] = [];
const userEmails: string[] = [];
const err = (r: { ok: boolean; error?: string }) => (r.ok ? "ok" : r.error);
recordStatements();

// ---- traced calls, gate waits, demo burst sizing ----------------------------------------------------
type Res = { ok: boolean; error?: string };
/** Runs a core call inside a trace; a gate timeout (RestaurantBusy) becomes the code DEMO_RESETTING. */
async function traced(f: () => Promise<Res>): Promise<{ r: Res; tr: Trace }> {
  const tr = newTrace("caps");
  try { const r = await als.run(tr, f); tr.done = true; return { r, tr }; } catch (e) {
    tr.done = true;
    if (e instanceof RestaurantBusy) return { r: { ok: false, error: "DEMO_RESETTING" }, tr };
    throw e;
  }
}
const GATE = /FROM "Restaurant" WHERE "id" = \$1 FOR (KEY SHARE|NO KEY UPDATE)/;
const gateWait = (tr: Trace) => { const g = tr.stmts.filter((x) => GATE.test(x.sql)); return g.length ? g[g.length - 1].ms : 0; };
const txMs = (tr: Trace) => {
  const b = tr.stmts.find((x) => /^BEGIN/i.test(x.sql));
  const c = [...tr.stmts].reverse().find((x) => /^(COMMIT|ROLLBACK)/i.test(x.sql));
  return b && c ? c.at + c.ms - b.at : NaN;
};
let WAVE = 10;
let CREATE_MS = 0;
/** The capped-create transaction time from this machine (median of 5 demo addIngredient) and the burst wave size. */
async function measureWave(rid: string) {
  const ms: number[] = [];
  for (let i = 0; i < 5; i++) ms.push(txMs((await traced(() => addIngredient(rid, { name: `Measure ${i}`, displayUnit: "G", lowStockThreshold: "" }))).tr));
  await prisma.ingredient.deleteMany({ where: { restaurantId: rid, name: { startsWith: "Measure " } } });
  ms.sort((a, b) => a - b);
  CREATE_MS = Math.round(ms[2]);
  WAVE = Math.min(10, Math.max(2, Math.floor(2_000 / CREATE_MS)));
  console.log(`      capped-create transaction time (median of 5 demo addIngredient, BEGIN..COMMIT): ${CREATE_MS} ms (${ms.map((x) => Math.round(x)).join("/")}) -> demo bursts in waves of ${WAVE} = floor(2000 / ${CREATE_MS}), clamped to 2..10`);
}
/** A demo creator burst: ok, the cap's code, or DEMO_RESETTING with an observed gate wait >= 2.9 s (queueing). */
function burstVerdict(runs: { r: Res; tr?: Trace }[], limit: string) {
  const queued = runs.filter((x) => err(x.r) === "DEMO_RESETTING");
  const bad = [
    ...queued.filter((x) => x.tr && gateWait(x.tr) < 2_900).map((x) => `DEMO_RESETTING after a gate wait of only ${Math.round(gateWait(x.tr!))} ms`),
    ...runs.filter((x) => !["ok", limit, "DEMO_RESETTING"].includes(err(x.r) ?? "")).map((x) => `unexpected ${err(x.r)}`),
  ];
  return { ok: runs.filter((x) => x.r.ok).length, limit: runs.filter((x) => err(x.r) === limit).length, queued: queued.length, gates: queued.map((x) => (x.tr ? Math.round(gateWait(x.tr)) : -1)), bad };
}
/** HTTP bursts: each DEMO_RESETTING must be matched by a FAILED server gate statement that waited >= 2.9 s (preload log). */
function serverQueuedGates(t0: number, t1: number): number[] | null {
  const out = process.env.SQL_COUNTER_OUT;
  if (!out) return null;
  return readFileSync(out, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as { w: number; d?: number; e?: boolean; sql: string })
    .filter((x) => x.w >= t0 - 50 && x.w <= t1 + 50 && x.e && (x.d ?? 0) >= 2_900 && /FROM "Restaurant" WHERE "id" = \$\? FOR NO KEY UPDATE/.test(x.sql)).map((x) => x.d ?? 0);
}
const noLockTimeout = (trs: Trace[]) => trs.every((tr) => !tr.stmts.some((x) => /lock_timeout/.test(x.sql)));

async function makeRestaurant(slug: string, isDemo: boolean) {
  const r = await prisma.restaurant.create({ data: { name: `Caps ${slug}`, slug, isDemo }, select: { id: true, slug: true } });
  restaurantIds.push(r.id);
  return r;
}
async function makeUser(email: string, password: string) {
  const u = await auth.api.signUpEmail({ body: { name: "Caps", email, password } });
  userIds.push(u.user.id);
  return u.user.id;
}

// ---- 0. Every capped path takes the restaurant gate FIRST, in mode "cap" (call-site inspection) -----
// The gate (lib/restaurant-lock.ts) is the first query after boundIdleInTransaction; a capped path asks
// for mode "cap" (FOR NO KEY UPDATE: capped creates serialize, so the caps are hard). Paths that are
// capped only sometimes choose the mode in the call (a category edit, a dish edit that keeps its
// category, a stock movement in a real restaurant: "share", which issues nothing in a real restaurant).
function lockOrderInspection() {
  console.log("== 0. Lock order: gateRestaurant (mode cap) before any other query in every capped path");
  const body = (file: string, fn: string) => {
    const src = readFileSync(file, "utf8");
    const at = src.indexOf(`function ${fn}(`);
    const next = src.indexOf("\nexport ", at + 1);
    return at < 0 ? "" : src.slice(at, next < 0 ? undefined : next);
  };
  const firstAfterIdle = (b: string) => {
    const tx = b.indexOf("boundIdleInTransaction(tx");
    if (tx < 0) return "NO TRANSACTION";
    const rest = b.slice(tx).split("\n").slice(1).join("\n");
    const m = /(gateRestaurant\(tx, restaurantId, [^,]+,|lockIngredient\(tx|tx\.[a-zA-Z$]+)/.exec(rest);
    return m ? m[1] : "none";
  };
  const paths: [string, string, string][] = [
    ["lib/menu-categories.ts", "saveCategory", 'gateRestaurant(tx, restaurantId, categoryId ? "share" : "cap",'],
    ["lib/menu-items.ts", "saveDish", 'gateRestaurant(tx, restaurantId, needsNewOrder ? "cap" : "share",'],
    ["lib/inventory-core.ts", "addIngredient", 'gateRestaurant(tx, restaurantId, "cap",'],
    ["lib/inventory-core.ts", "unarchiveIngredient", 'gateRestaurant(tx, restaurantId, "cap",'],
    ["lib/inventory-core.ts", "applyDelta", 'gateRestaurant(tx, restaurantId, demo ? "cap" : "share",'],
    ["lib/inventory-core.ts", "stocktake", 'gateRestaurant(tx, restaurantId, p.isDemo ? "cap" : "share",'],
    ["lib/tables-core.ts", "addTable", 'gateRestaurant(tx, restaurantId, "cap",'],
    ["lib/tables-core.ts", "addTables", 'gateRestaurant(tx, restaurantId, "cap",'],
  ];
  for (const [file, fn, want] of paths) {
    const got = firstAfterIdle(body(file, fn));
    check(`${file} ${fn}: first query in the transaction is ${want.replace(/,$/, ")")}`, got === want, got);
  }
  for (const fn of ["applyDelta", "stocktake"]) {
    const b = body("lib/inventory-core.ts", fn);
    const g = b.indexOf("gateRestaurant(tx"), c = b.indexOf("enforceDemoMovementCap(tx"), l = b.indexOf("lockIngredient(tx");
    check(`lib/inventory-core.ts ${fn}: gate, then the demo movement cap, then the ingredient lock`, g > 0 && g < c && c < l, `${g} ${c} ${l}`);
  }
  const gate = readFileSync("lib/restaurant-lock.ts", "utf8");
  check('gateRestaurant mode "cap" is FOR NO KEY UPDATE (never FOR UPDATE: FK KEY SHARE locks would conflict)', /mode === "cap"[^]*?FOR NO KEY UPDATE/.test(gate) && !/"Restaurant"[^`]*FOR UPDATE`/.test(gate));
}

// ---- 1. Core caps -----------------------------------------------------------------------------------
async function coreCaps() {
  console.log("\n== 1. Core caps: ingredients, tables, manual movements");
  startStep("setup");
  const pw = randomBytes(18).toString("base64url");
  const ownerId = await makeUser(`inv-owner-${sfx}@example.invalid`, pw);
  const n = await makeRestaurant(`inv-test-capsn-${sfx}`, false);
  const b = await makeRestaurant(`inv-test-capsb-${sfx}`, false);
  const d = await makeRestaurant(`demo-t-${sfx}`, true);
  const ing = (restaurantId: string, name: string, archived = false) =>
    ({ restaurantId, name, unitKind: "MASS" as const, displayUnit: "G" as const, archivedAt: archived ? new Date() : null });
  const add = (rid: string, name: string) => addIngredient(rid, { name, displayUnit: "G", lowStockThreshold: "" });
  const count = (rid: string) => prisma.ingredient.count({ where: { restaurantId: rid } });

  startStep("ingredients: normal");
  await prisma.ingredient.createMany({ data: Array.from({ length: NORMAL_CAPS.activeIngredients - 1 }, (_, i) => ing(n.id, `A${i}`)) });
  check("normal: the 500th active ingredient is accepted", err(await add(n.id, "Last active")) === "ok");
  const c500 = await count(n.id);
  check("normal: the 501st active ingredient -> INGREDIENT_LIMIT, nothing written", err(await add(n.id, "Too many")) === "INGREDIENT_LIMIT" && (await count(n.id)) === c500);
  await prisma.ingredient.create({ data: ing(n.id, "Archived one", true) });
  const arch = await prisma.ingredient.findFirstOrThrow({ where: { restaurantId: n.id, name: "Archived one" }, select: { id: true } });
  check("normal: unarchiving at 500 active -> INGREDIENT_LIMIT, still archived (unarchive lives in lib/inventory-core.ts)",
    err(await unarchiveIngredient(n.id, arch.id)) === "INGREDIENT_LIMIT" && (await prisma.ingredient.findUniqueOrThrow({ where: { id: arch.id } })).archivedAt !== null);
  // Total cap: archived rows count. Archive 10 actives (490 active), fill to 999 rows with archived ones.
  const ten = await prisma.ingredient.findMany({ where: { restaurantId: n.id, archivedAt: null }, take: 10, select: { id: true } });
  await prisma.ingredient.updateMany({ where: { id: { in: ten.map((t) => t.id) } }, data: { archivedAt: new Date() } });
  const have = await count(n.id);
  await prisma.ingredient.createMany({ data: Array.from({ length: NORMAL_CAPS.ingredients - 1 - have }, (_, i) => ing(n.id, `Z${i}`, true)) });
  check("normal: row 1,000 (archived ones included) is accepted", err(await add(n.id, "Row 1000")) === "ok" && (await count(n.id)) === NORMAL_CAPS.ingredients);
  const active = await prisma.ingredient.count({ where: { restaurantId: n.id, archivedAt: null } });
  check(`normal: row 1,001 -> INGREDIENT_LIMIT although only ${active} are active (archived ingredients count)`, active < 500 && err(await add(n.id, "Row 1001")) === "INGREDIENT_LIMIT" && (await count(n.id)) === 1000);
  check("isolation: another normal restaurant can still add (unaffected by N's cap)", err(await add(b.id, "B first")) === "ok");

  startStep("ingredients: demo, 20 at cap - 1 in measured waves");
  await measureWave(d.id);
  await prisma.ingredient.createMany({ data: Array.from({ length: DEMO_CAPS.ingredients - 1 }, (_, i) => ing(d.id, `D${i}`, i % 3 === 0)) });
  const burst = await runInWaves(Array.from({ length: 20 }, (_, i) => () => traced(() => add(d.id, `Burst ${i}`))), WAVE);
  const bv = burstVerdict(burst.values, "INGREDIENT_LIMIT");
  check(`demo: 20 adds at 59 of 60 (a third archived), waves of ${WAVE} -> ${bv.ok} accepted, ${bv.limit} INGREDIENT_LIMIT, ${bv.queued} DEMO_RESETTING from queueing (gate waits ${bv.gates.join("/") || "-"} ms), total ${await count(d.id)} (HARD cap)`,
    burst.errors.length === 0 && bv.ok === 1 && bv.limit + bv.queued === 19 && bv.bad.length === 0 && (await count(d.id)) === DEMO_CAPS.ingredients,
    [...burst.errors.map((e) => e.description), ...bv.bad].join("; "));
  check("demo cap applies only to isDemo: the normal restaurant already holds 1,000 (> 60)", (await count(n.id)) > DEMO_CAPS.ingredients);

  startStep("tables");
  await prisma.diningTable.createMany({ data: Array.from({ length: NORMAL_CAPS.tables - 1 }, (_, i) => ({ restaurantId: n.id, number: i + 1, code: generateTableCode() })) });
  const tb = await runInWaves(Array.from({ length: 20 }, (_, i) => () => traced(() => addTable(n.id, 500 + i))), 20);
  check(`normal: 20 simultaneous addTable at 199 of 200 -> exactly 1 ok, the rest TABLE_LIMIT, total ${await prisma.diningTable.count({ where: { restaurantId: n.id } })}; never DEMO_RESETTING, no lock_timeout statement`,
    tb.errors.length === 0 && tb.values.filter((x) => x.r.ok).length === 1 && tb.values.filter((x) => err(x.r) === "TABLE_LIMIT").length === 19 && (await prisma.diningTable.count({ where: { restaurantId: n.id } })) === 200
      && tb.values.every((x) => err(x.r) !== "DEMO_RESETTING") && noLockTimeout(tb.values.map((x) => x.tr)));
  check("normal: bulk add at 200 -> TABLE_LIMIT, nothing written", err(await addTables(n.id, 1)) === "TABLE_LIMIT" && (await prisma.diningTable.count({ where: { restaurantId: n.id } })) === 200);
  await prisma.diningTable.createMany({ data: Array.from({ length: 10 }, (_, i) => ({ restaurantId: d.id, number: i + 1, code: generateTableCode() })) });
  check("demo: bulk add of 2 at 10 -> ok (12)", err(await addTables(d.id, 2)) === "ok" && (await prisma.diningTable.count({ where: { restaurantId: d.id } })) === DEMO_CAPS.tables);
  check("demo: one more table at 12 -> TABLE_LIMIT (single and bulk), nothing written",
    err(await addTable(d.id, 99)) === "TABLE_LIMIT" && err(await addTables(d.id, 1)) === "TABLE_LIMIT" && (await prisma.diningTable.count({ where: { restaurantId: d.id } })) === 12);

  startStep("manual movements: demo cap 3,000");
  const flour = (await prisma.ingredient.findFirstOrThrow({ where: { restaurantId: d.id, archivedAt: null }, select: { id: true } })).id;
  const t0 = Date.now() - 3_600_000;
  // 2,999 zero-delta stocktakes (the ledger stays consistent: onHand 0 = SUM 0), strictly increasing createdAt.
  await prisma.stockMovement.createMany({ data: Array.from({ length: DEMO_CAPS.manualMovements! - 1 }, (_, i) => ({
    restaurantId: d.id, ingredientId: flour, type: "STOCKTAKE" as const, delta: BigInt(0), createdById: ownerId, idempotencyKey: `seed-${i}-${sfx}`, createdAt: new Date(t0 + i),
  })) });
  const keys = Array.from({ length: 20 }, () => key());
  const mv = await runInWaves(keys.map((k) => () => traced(() => restock(d.id, flour, { quantity: "1", cost: "", note: "", idempotencyKey: k, userId: ownerId }))), WAVE);
  const manual = () => prisma.stockMovement.count({ where: { restaurantId: d.id, type: { in: ["RESTOCK", "WASTE", "STOCKTAKE"] } } });
  const mvv = burstVerdict(mv.values, "MOVEMENT_LIMIT");
  check(`demo: 20 restocks at 2,999 of 3,000, waves of ${WAVE} -> ${mvv.ok} ok, ${mvv.limit} MOVEMENT_LIMIT, ${mvv.queued} DEMO_RESETTING from queueing (gate waits ${mvv.gates.join("/") || "-"} ms), manual movements ${await manual()}`,
    mv.errors.length === 0 && mvv.ok === 1 && mvv.limit + mvv.queued === 19 && mvv.bad.length === 0 && (await manual()) === 3_000,
    [...mv.errors.map((e) => e.description), ...mvv.bad].join("; "));
  const applied = keys[mv.values.findIndex((x) => x.r.ok)];
  check("demo at the cap: waste and stocktake -> MOVEMENT_LIMIT, nothing written",
    err(await recordWaste(d.id, flour, { quantity: "1", note: "", idempotencyKey: key(), userId: ownerId })) === "MOVEMENT_LIMIT" &&
    err(await stocktake(d.id, flour, { counted: "5", note: "", idempotencyKey: key(), userId: ownerId })) === "MOVEMENT_LIMIT" && (await manual()) === 3_000);
  check("demo at the cap: a REPEAT of the already-applied submission stays ok (no-op), nothing written",
    err(await restock(d.id, flour, { quantity: "1", cost: "", note: "", idempotencyKey: applied, userId: ownerId })) === "ok" && (await manual()) === 3_000);
  // Consumption is never counted or blocked: an order start at the manual cap still deducts.
  const cat = await prisma.category.create({ data: { restaurantId: d.id, name: "Mains", sortOrder: 0 }, select: { id: true } });
  const dish = await prisma.menuItem.create({ data: { restaurantId: d.id, categoryId: cat.id, name: "Bread", price: 1000 }, select: { id: true } });
  check("setup: a recipe line on the demo dish", err(await addDishRecipeLine(d.id, dish.id, { ingredientId: flour, quantity: "10" })) === "ok");
  const table = await prisma.diningTable.findFirstOrThrow({ where: { restaurantId: d.id }, select: { code: true } });
  const placed = await placeOrder({ slug: d.slug, tableCode: table.code, items: [{ id: dish.id, quantity: 2 }] });
  const orderId = placed.ok ? (await prisma.order.findFirstOrThrow({ where: { restaurantId: d.id }, orderBy: { createdAt: "desc" }, select: { id: true } })).id : "";
  const kitchen = { status: "ok" as const, role: "KITCHEN", restaurant: { id: d.id }, user: { id: ownerId } };
  const started = await advanceOrderAs(kitchen, orderId, "PENDING");
  check("demo at the manual cap: starting an order still deducts (CONSUMPTION never blocked, never counted)",
    placed.ok && started.ok && (await prisma.stockMovement.count({ where: { orderId, type: "CONSUMPTION" } })) === 1 && (await manual()) === 3_000, JSON.stringify(started));
  // A normal restaurant has no manual-movement cap.
  const nFlour = (await prisma.ingredient.findFirstOrThrow({ where: { restaurantId: b.id }, select: { id: true } })).id;
  await prisma.stockMovement.createMany({ data: Array.from({ length: 3_000 }, (_, i) => ({
    restaurantId: b.id, ingredientId: nFlour, type: "STOCKTAKE" as const, delta: BigInt(0), createdById: ownerId, idempotencyKey: `nseed-${i}-${sfx}`, createdAt: new Date(t0 + i),
  })) });
  check("normal restaurant with 3,000 manual movements: a restock is still accepted (no cap)", err(await restock(b.id, nFlour, { quantity: "1", cost: "", note: "", idempotencyKey: key(), userId: ownerId })) === "ok");
  for (const [label, rid] of [["demo", d.id], ["normal B", b.id]] as const) {
    const rep = await verifyInventory(prisma, { restaurantId: rid });
    check(`ledger verification (check:inventory rules), ${label}: no problem`, rep.problems.length === 0, rep.problems.slice(0, 3).join(" | "));
  }
  return { pw };
}

// ---- 2. HTTP: categories and dishes (caps inside saveCategory and saveDish) ----------------------
async function httpCaps(base: string, pw: string) {
  console.log("\n== 2. HTTP: category and dish caps through the real server actions");
  const ORIGIN = (process.env.BETTER_AUTH_URL ?? base).replace(/\/+$/, "");
  const n = await makeRestaurant(`inv-test-capsh-${sfx}`, false);
  const d = await makeRestaurant(`demo-n-${sfx}`, true);
  const nOwner = await makeUser(`inv-owner-${hex()}@example.invalid`, pw);
  const dOwner = await makeUser(`inv-owner-${hex()}@example.invalid`, pw);
  const kitchenEmail = `inv-kitchen-${sfx}@example.invalid`;
  const kitchenId = await makeUser(kitchenEmail, pw);
  const outsiderEmail = `inv-waiter-${sfx}@example.invalid`;
  await makeUser(outsiderEmail, pw);
  await prisma.membership.createMany({ data: [
    { userId: nOwner, restaurantId: n.id, role: "OWNER" }, { userId: dOwner, restaurantId: d.id, role: "OWNER" }, { userId: kitchenId, restaurantId: n.id, role: "KITCHEN" },
  ] });
  const emailOf = async (id: string) => (await prisma.user.findUniqueOrThrow({ where: { id }, select: { email: true } })).email;
  let ip = 120;
  const cookie = async (email: string) => signIn(base, ORIGIN, email, pw, `203.0.113.${ip++}`);
  const c = { n: await cookie(await emailOf(nOwner)), d: await cookie(await emailOf(dOwner)), kitchen: await cookie(kitchenEmail), outsider: await cookie(outsiderEmail) };
  const forms = async (slug: string, ck: string) => renderedActions((await getPage(base, `/en/kitchen/${slug}/menu`, ck)).html);
  const catForm = (acts: Awaited<ReturnType<typeof forms>>) => acts.find((x) => x.fields.includes("tr_en") && !x.fields.includes("price") && x.bound[1] === null)!;
  const reply = (t: string) => /"ok":true/.test(t) ? "ok" : /"error":"([A-Z_]+)"/.exec(t)?.[1] ?? "?";
  // `ip`: a burst presents one test address per request (scripts/test-ips.ts): the bursts test the CAPS,
  // not the per-client demo write throttle (scripts/test-demo-throttle.ts does).
  const saveCat = (slug: string, ck: string | undefined, id: string, name: string, ip?: string) =>
    callAction({ base, path: `/en/kitchen/${slug}/menu`, cookie: ck, id, bound: [slug, null, null], fields: { name, tr_en: "", tr_fr: "", tr_ar: "" }, ip });

  startStep("categories");
  await prisma.category.createMany({ data: Array.from({ length: NORMAL_CAPS.categories - 1 }, (_, i) => ({ restaurantId: n.id, name: `C${i}`, sortOrder: i })) });
  const nCat = catForm(await forms(n.slug, c.n));
  check("normal: category 60 -> ok", reply((await saveCat(n.slug, c.n, nCat.id, "Sixty")).text) === "ok");
  const r61 = await saveCat(n.slug, c.n, nCat.id, "Sixty-one");
  check("normal: category 61 -> CATEGORY_LIMIT, nothing written", reply(r61.text) === "CATEGORY_LIMIT" && (await prisma.category.count({ where: { restaurantId: n.id } })) === 60, reply(r61.text));
  check("wrong role (KITCHEN of N) and a non-member -> NOT_ALLOWED, nothing written",
    reply((await saveCat(n.slug, c.kitchen, nCat.id, "By kitchen")).text) === "NOT_ALLOWED" && reply((await saveCat(n.slug, c.outsider, nCat.id, "By outsider")).text) === "NOT_ALLOWED" &&
    (await prisma.category.count({ where: { restaurantId: n.id } })) === 60);
  await prisma.category.createMany({ data: Array.from({ length: DEMO_CAPS.categories - 1 }, (_, i) => ({ restaurantId: d.id, name: `DC${i}`, sortOrder: i })) });
  const dCat = catForm(await forms(d.slug, c.d));
  const cbt0 = Date.now();
  const cb = await runInWaves(Array.from({ length: 20 }, (_, i) => () => saveCat(d.slug, c.d, dCat.id, `Burst ${i}`, `203.0.113.${100 + i}`)), WAVE);
  const cr = cb.values.map((r) => reply(r.text));
  const cq = cr.filter((x) => x === "DEMO_RESETTING").length;
  const cg = cq ? serverQueuedGates(cbt0, Date.now()) : [];
  check(`demo: 20 category creates at 11 of 12, waves of ${WAVE} -> ${cr.filter((x) => x === "ok").length} ok, ${cr.filter((x) => x === "CATEGORY_LIMIT").length} CATEGORY_LIMIT, ${cq} DEMO_RESETTING from queueing (server gate waits ${cg?.join("/") || "-"} ms), total ${await prisma.category.count({ where: { restaurantId: d.id } })} (HARD)`,
    cb.errors.length === 0 && cr.filter((x) => x === "ok").length === 1 && cr.filter((x) => x === "CATEGORY_LIMIT").length + cq === 19 && (cq === 0 || (cg !== null && cg.length >= cq)) && (await prisma.category.count({ where: { restaurantId: d.id } })) === 12, cr.join(","));
  check("demo cap only for isDemo: the normal restaurant holds 60 categories (> 12)", (await prisma.category.count({ where: { restaurantId: n.id } })) === 60);

  startStep("dishes");
  const dishForm = (acts: Awaited<ReturnType<typeof forms>>) => acts.find((x) => x.fields.includes("price") && x.bound[1] === null)!;
  const dishFields = (name: string, categoryId: string) => ({ name, price: "10", description: "", categoryId, isAvailable: "on", recipeNotes: "",
    tr_name_en: "", tr_name_fr: "", tr_name_ar: "", tr_desc_en: "", tr_desc_fr: "", tr_desc_ar: "" });
  const dCats = await prisma.category.findMany({ where: { restaurantId: d.id }, orderBy: { name: "asc" }, select: { id: true } });
  const [full, other] = [dCats[0].id, dCats[1].id];
  await prisma.menuItem.createMany({ data: Array.from({ length: DEMO_CAPS.dishesPerCategory - 1 }, (_, i) => ({ restaurantId: d.id, categoryId: full, name: `F${i}`, price: 1000, sortOrder: i })) });
  const df = dishForm(await forms(d.slug, c.d));
  const dbt0 = Date.now();
  const db = await runInWaves(Array.from({ length: 20 }, (_, i) => () => callAction({ base, path: `/en/kitchen/${d.slug}/menu`, cookie: c.d, id: df.id, bound: [d.slug, null, null], fields: dishFields(`DB ${i}`, full), ip: `203.0.113.${130 + i}` })), WAVE);
  const dr = db.values.map((r) => reply(r.text));
  const dq = dr.filter((x) => x === "DEMO_RESETTING").length;
  const dg = dq ? serverQueuedGates(dbt0, Date.now()) : [];
  check(`demo: 20 dish creates into a category at 29 of 30, waves of ${WAVE} -> ${dr.filter((x) => x === "ok").length} ok, ${dr.filter((x) => x === "DISH_LIMIT").length} DISH_LIMIT, ${dq} DEMO_RESETTING from queueing (server gate waits ${dg?.join("/") || "-"} ms), ${await prisma.menuItem.count({ where: { categoryId: full } })} in it`,
    db.errors.length === 0 && dr.filter((x) => x === "ok").length === 1 && dr.filter((x) => x === "DISH_LIMIT").length + dq === 19 && (dq === 0 || (dg !== null && dg.length >= dq)) && (await prisma.menuItem.count({ where: { categoryId: full } })) === 30, dr.join(","));
  const mover = await prisma.menuItem.create({ data: { restaurantId: d.id, categoryId: other, name: "Mover", price: 1000 }, select: { id: true } });
  const moved = await callAction({ base, path: `/en/kitchen/${d.slug}/menu`, cookie: c.d, id: df.id, bound: [d.slug, mover.id, null], fields: dishFields("Mover", full) });
  check("demo: an EDIT moving a dish into the full category -> DISH_LIMIT, the dish stays where it was",
    reply(moved.text) === "DISH_LIMIT" && (await prisma.menuItem.findUniqueOrThrow({ where: { id: mover.id } })).categoryId === other, reply(moved.text));
  const totalNow = await prisma.menuItem.count({ where: { restaurantId: d.id } });
  await prisma.menuItem.createMany({ data: Array.from({ length: DEMO_CAPS.dishes - 1 - totalNow }, (_, i) => ({ restaurantId: d.id, categoryId: dCats[2 + (i % 9)].id, name: `T${i}`, price: 1000, sortOrder: i })) });
  check("demo: dish 60 in a category with room -> ok", reply((await callAction({ base, path: `/en/kitchen/${d.slug}/menu`, cookie: c.d, id: df.id, bound: [d.slug, null, null], fields: dishFields("Dish 60", other) })).text) === "ok");
  const d61 = await callAction({ base, path: `/en/kitchen/${d.slug}/menu`, cookie: c.d, id: df.id, bound: [d.slug, null, null], fields: dishFields("Dish 61", other) });
  check("demo: dish 61 -> DISH_LIMIT (total cap), nothing written", reply(d61.text) === "DISH_LIMIT" && (await prisma.menuItem.count({ where: { restaurantId: d.id } })) === 60, reply(d61.text));
  // Normal restaurant: 150 per category, 800 in total.
  const nCats = await prisma.category.findMany({ where: { restaurantId: n.id }, orderBy: { name: "asc" }, select: { id: true } });
  await prisma.menuItem.createMany({ data: Array.from({ length: NORMAL_CAPS.dishesPerCategory - 1 }, (_, i) => ({ restaurantId: n.id, categoryId: nCats[0].id, name: `N${i}`, price: 1000, sortOrder: i })) });
  const nf = dishForm(await forms(n.slug, c.n));
  const nPath = `/en/kitchen/${n.slug}/menu`;
  check("normal: dish 150 in one category -> ok; 151 -> DISH_LIMIT",
    reply((await callAction({ base, path: nPath, cookie: c.n, id: nf.id, bound: [n.slug, null, null], fields: dishFields("N150", nCats[0].id) })).text) === "ok" &&
    reply((await callAction({ base, path: nPath, cookie: c.n, id: nf.id, bound: [n.slug, null, null], fields: dishFields("N151", nCats[0].id) })).text) === "DISH_LIMIT");
  const nTotal = await prisma.menuItem.count({ where: { restaurantId: n.id } });
  await prisma.menuItem.createMany({ data: Array.from({ length: NORMAL_CAPS.dishes - 1 - nTotal }, (_, i) => ({ restaurantId: n.id, categoryId: nCats[1 + (i % 50)].id, name: `M${i}`, price: 1000, sortOrder: i })) });
  check("normal: dish 800 -> ok; 801 -> DISH_LIMIT (total), nothing written",
    reply((await callAction({ base, path: nPath, cookie: c.n, id: nf.id, bound: [n.slug, null, null], fields: dishFields("N800", nCats[55].id) })).text) === "ok" &&
    reply((await callAction({ base, path: nPath, cookie: c.n, id: nf.id, bound: [n.slug, null, null], fields: dishFields("N801", nCats[56].id) })).text) === "DISH_LIMIT" &&
    (await prisma.menuItem.count({ where: { restaurantId: n.id } })) === 800);
}

// A reset HELD open after its delete phase (as test-reset-concurrency's whileHeld): it keeps the advisory
// lock and the Restaurant row FOR UPDATE until release(), so a write that arrives "during the reset" meets it
// on any machine, however fast the reset itself would be (Dec 10: a local reset of ~2.6 s ended inside the
// gate's 2.9-3.5 s wait). It releases itself after HOLD_LIMIT_MS, which the caller reports as a failure.
const HOLD_LIMIT_MS = 45_000;
function heldReset(cfg: NonNullable<Parameters<typeof resetDemo>[0]>["config"]) {
  let release!: () => void;
  const released = new Promise<void>((x) => { release = x; });
  let holding!: () => void;
  const isHolding = new Promise<void>((x) => { holding = x; });
  let selfReleased = false;
  let holdMs = 0;
  const r0 = Date.now();
  const finished = resetDemo({ config: cfg, onPhase: async (phase) => {
    if (phase !== "deleted") return;
    const h0 = Date.now();
    holding();
    const limit = setTimeout(() => { selfReleased = true; release(); }, HOLD_LIMIT_MS);
    await released;
    clearTimeout(limit);
    holdMs = Date.now() - h0;
  } }).then((r) => ({ r: r as unknown, ms: Date.now() - r0 }), (e) => { noteEnvironment(e); return { r: e as unknown, ms: Date.now() - r0 }; });
  const ready = Promise.race([isHolding, finished.then((x) => { throw new Error(`the reset ended before its held phase: ${describeError(x.r)}`); })]);
  return { ready, release, finished, selfReleased: () => selfReleased, holdMs: () => holdMs };
}
const resetStatus = (r: unknown) => (r as { status?: string })?.status ?? describeError(r);

// ---- 3. Concurrency proof: mixed operations on a throwaway DEMO restaurant + a reset mid-run --------
// 3 rounds (5 after an anomaly); each: 44 mixed operations in waves of 10 (restock, waste, order start, category and dish
// creates, auto-hide toggles), a reset started in the middle. Required: 0 deadlocks (40P01 / P2034) in
// every round, the reset completes, the ledger verifies. Outcomes: ok, a cap code, ALREADY_MOVED, or
// DEMO_RESETTING (the reset is running, or queueing on the gate).
async function concurrency(base: string) {
  console.log("\n== 3. Concurrency: 40+ mixed operations in waves of 10 on a throwaway demo, a reset mid-run, 3 rounds (5 after an anomaly)");
  const ORIGIN = (process.env.BETTER_AUTH_URL ?? base).replace(/\/+$/, "");
  const csfx = hex();
  const cfg = withOverrides({
    slug: `demo-b-${csfx}`, name: `Caps Demo ${csfx}`, table1Code: `t1${csfx}`,
    emails: { owner: `o-${csfx}@demo.invalid`, kitchen: `k-${csfx}@demo.invalid`, waiter: `w-${csfx}@demo.invalid` },
  });
  userEmails.push(...Object.values(cfg.emails));
  startStep("seed the throwaway demo");
  const seeded = await resetDemo({ config: cfg });
  if (seeded.status !== "done") throw new Error("seed failed");
  const rid = seeded.restaurantId;
  restaurantIds.push(rid);
  const cause = (e: unknown) => describeError(e);
  let totalDeadlocks = 0;
  let totalP2028 = 0;
  // 3 rounds; extended to 5 only if a round shows an anomaly (owner's rule). A P2028 (a transaction past
  // its 10 s limit) is accepted ONLY if the round's median statement latency exceeded 5 x the idle round
  // trip and the failed write committed nothing; it is counted and reported with its time split.
  let rounds = 3;
  for (let round = 1; round <= rounds; round++) {
    const idle: number[] = [];
    for (let i = 0; i < 5; i++) { const s0 = performance.now(); await prisma.$queryRaw`SELECT 1`; idle.push(performance.now() - s0); }
    const rttMs = Math.round(idle.sort((a, b) => a - b)[2]);
    startStep(`round ${round}: build the operations`);
    // The previous round's reset recreated every row (and the accounts): rebuild everything.
    const cookie = await signIn(base, ORIGIN, cfg.emails.owner, demoPassword(), `203.0.113.${170 + round}`);
    const path = `/en/kitchen/${cfg.slug}/menu`;
    const acts = renderedActions((await getPage(base, path, cookie)).html);
    const catAct = acts.find((x) => x.fields.includes("tr_en") && !x.fields.includes("price") && x.bound[1] === null)!;
    const dishAct = acts.find((x) => x.fields.includes("price") && x.bound[1] === null)!;
    const owner = await prisma.user.findUniqueOrThrow({ where: { email: cfg.emails.owner }, select: { id: true } });
    const kitchen = { status: "ok" as const, role: "KITCHEN", restaurant: { id: rid, isDemo: true }, user: { id: owner.id } };
    // The owner id as a real request has it (from its session), read when the operation starts. The reset
    // keeps the demo users' ids (lib/demo-seed.ts), so it is the same before and after it.
    const ownerNow = async () => (await prisma.user.findUnique({ where: { email: cfg.emails.owner }, select: { id: true } }))?.id ?? owner.id;
    const ingredients = (await prisma.ingredient.findMany({ where: { restaurantId: rid, archivedAt: null }, select: { id: true }, take: 6 })).map((i) => i.id);
    const firstCat = (await prisma.category.findFirstOrThrow({ where: { restaurantId: rid }, select: { id: true } })).id;
    const tables = await prisma.diningTable.findMany({ where: { restaurantId: rid }, select: { code: true } });
    const dishes = await prisma.menuItem.findMany({ where: { restaurantId: rid, recipeLines: { some: {} }, optionGroups: { none: {} } }, select: { id: true }, take: 4 });
    for (const [i, t] of tables.slice(1).entries()) {
      await placeOrder({ slug: cfg.slug, tableCode: t.code, items: [{ id: dishes[i % dishes.length].id, quantity: 1 }] });
    }
    const pending = (await prisma.order.findMany({ where: { restaurantId: rid, status: "PENDING" }, select: { id: true } })).map((o) => o.id);
    const outcomes: string[] = [];
    const keep = (label: string) => (r: unknown) => { outcomes.push(`${label}:${typeof r === "object" && r && "ok" in r ? ((r as { ok: boolean; error?: string }).ok ? "ok" : (r as { error?: string }).error) : String(r)}`); return r; };
    const http = (r: { text: string; status: number }) => (/"ok":true/.test(r.text) ? { ok: true } : { ok: false, error: /"error":"([A-Z_]+)"/.exec(r.text)?.[1] ?? `http ${r.status}` });
    // Core operations run in a trace (scripts/pool-trace.ts): a P2028 gets its time split. advanceOrderAs
    // catches its own errors (SERVER_ERROR): one whose transaction ran past 10 s without a COMMIT counts
    // as a P2028 too.
    const traces: Trace[] = [];
    const p2028: { label: string; total: number; conn: number; gate: number; rest: number; committed: boolean }[] = [];
    const core = (label: string, f: () => Promise<Res>) => async () => {
      const tr = newTrace(`w:${label}`);
      traces.push(tr);
      const t = performance.now();
      const split = () => ({ label, total: Math.round(performance.now() - t), conn: Math.round(tr.checkoutMs), gate: Math.round(gateWait(tr)),
        rest: Math.round(tr.stmts.filter((x) => !GATE.test(x.sql)).reduce((a, x) => a + x.ms, 0)), committed: tr.stmts.some((x) => /^COMMIT/i.test(x.sql) && !x.err) });
      try {
        const r = await als.run(tr, f);
        tr.done = true;
        if (err(r) === "SERVER_ERROR" && txMs(tr) >= 9_900 && !tr.stmts.some((x) => /^COMMIT/i.test(x.sql))) { p2028.push(split()); return keep(label)({ ok: false, error: "P2028" }); }
        return keep(label)(r);
      } catch (e) {
        tr.done = true;
        if (e instanceof RestaurantBusy) return keep(label)({ ok: false, error: "DEMO_RESETTING" });
        if ((e as { code?: string })?.code === "P2028") { p2028.push(split()); return keep(label)({ ok: false, error: "P2028" }); }
        throw e;
      }
    };
    // Auto-hide is a single-statement write with no gate: during the held reset it queues on the Restaurant
    // row until the release (its documented behaviour), so a wave does not wait for it (below).
    const autohide = Array.from({ length: 6 }, (_, i) => () => setAutoHideOutOfStock(rid, i % 2 === 0).then(keep("autohide")));
    const queues = new Set<() => Promise<unknown>>(autohide);
    const kinds = [
      Array.from({ length: 10 }, (_, i) => core("restock", async () => restock(rid, ingredients[i % ingredients.length], { quantity: "1", cost: "2", note: "", idempotencyKey: key(), userId: await ownerNow() }))),
      Array.from({ length: 8 }, (_, i) => core("waste", async () => recordWaste(rid, ingredients[(i + 2) % ingredients.length], { quantity: "0.5", note: "", idempotencyKey: key(), userId: await ownerNow() }))),
      pending.slice(0, 8).map((id) => core("start", () => advanceOrderAs(kitchen, id, "PENDING"))),
      Array.from({ length: 6 }, (_, i) => () => callAction({ base, path, cookie, id: catAct.id, bound: [cfg.slug, null, null], fields: { name: `Conc cat ${round}.${i} ${csfx}`, tr_en: "", tr_fr: "", tr_ar: "" } }).then((r) => keep("category")(http(r)))),
      Array.from({ length: 6 }, (_, i) => () => callAction({ base, path, cookie, id: dishAct.id, bound: [cfg.slug, null, null], fields: { name: `Conc dish ${round}.${i} ${csfx}`, price: "12", description: "", categoryId: firstCat, isAvailable: "on", recipeNotes: "", tr_name_en: "", tr_name_fr: "", tr_name_ar: "", tr_desc_en: "", tr_desc_fr: "", tr_desc_ar: "" } }).then((r) => keep("dish")(http(r)))),
      autohide,
    ];
    const ops = interleave<() => Promise<unknown>>(...kinds);
    startStep(`round ${round}: mixed waves with a reset`);
    // Waves 1-2 run before the reset; the reset then starts and is HELD after its delete phase while waves
    // 3-5 run, so each of their writes meets it (gate -> DEMO_RESETTING); it is released after the last wave.
    let held: ReturnType<typeof heldReset> | null = null;
    const queued: Promise<{ errors: { description: string }[] }>[] = [];
    const all: { errors: { description: string }[] }[] = [];
    const t0 = Date.now();
    let resetResult: unknown = null;
    let resetMs = 0;
    try {
      for (let w = 0; w < ops.length; w += 10) {
        const wave = ops.slice(w, w + 10);
        if (w === 20) { held = heldReset(cfg); await held.ready; }
        if (!held) { all.push(await runInWaves(wave, 10)); continue; }
        queued.push(runInWaves(wave.filter((op) => queues.has(op)), 10));
        all.push(await runInWaves(wave.filter((op) => !queues.has(op)), 10));
      }
    } finally {
      held?.release();
    }
    if (held) ({ r: resetResult, ms: resetMs } = await held.finished);
    all.push(...(await Promise.all(queued)));
    const errors = all.flatMap((r) => r.errors.map((e) => e.description));
    const deadlocks = errors.filter((e) => /40P01|P2034|deadlock/i.test(e));
    totalDeadlocks += deadlocks.length;
    // NOT_FOUND / ALREADY_MOVED: an operation that runs after the reset targets a row the reset replaced.
    const allowed = /:(ok|CATEGORY_LIMIT|DISH_LIMIT|MOVEMENT_LIMIT|ALREADY_MOVED|NOT_FOUND|DEMO_RESETTING)$/;
    const lat = traces.flatMap((tr) => tr.stmts.filter((x) => !GATE.test(x.sql) && x.ms < 2_900).map((x) => x.ms)).sort((a, b) => a - b);
    const medLat = lat.length ? Math.round(lat[Math.floor(lat.length / 2)]) : 0;
    const p2028Ok = p2028.every((x) => medLat > 5 * rttMs && !x.committed);
    totalP2028 += p2028.length;
    for (const x of p2028) console.log(`      P2028 ${x.label}: total ${x.total} ms = connection wait ${x.conn} + gate ${x.gate} + other statements ${x.rest}; committed ${x.committed ? "YES" : "nothing"}; round median statement ${medLat} ms vs 5 x idle RTT ${5 * rttMs} ms -> ${medLat > 5 * rttMs && !x.committed ? "accepted" : "NOT accepted"}`);
    const odd = outcomes.filter((o) => !allowed.test(o) && !(o.endsWith(":P2028") && p2028Ok));
    if ((p2028.length > 0 || odd.length > 0) && rounds < 5) { rounds = 5; console.log("      anomaly in this round: extending the proof to 5 rounds"); }
    console.log(`      round ${round}: ${ops.length} operations in ${Math.ceil(ops.length / 10)} waves, ${Date.now() - t0} ms; reset ${resetStatus(resetResult)} in ${resetMs} ms (held ${held?.holdMs() ?? 0} ms); idle RTT ${rttMs} ms, median statement ${medLat} ms; outcomes: ${summarize(outcomes)}; thrown: ${errors.length}; P2028 ${p2028.length}`);
    for (const e of [...new Set(errors)].slice(0, 6)) console.log(`      thrown: ${e.slice(0, 160)}`);
    const rep = await verifyInventory(prisma, { restaurantId: rid });
    check(`round ${round}: ${ops.length} mixed operations (restock, waste, order start, category, dish, auto-hide) + a reset: deadlocks ${deadlocks.length}, P2028 ${p2028.length}${p2028.length ? (p2028Ok ? " (accepted: saturation)" : " (NOT accepted)") : ""}, nothing thrown, outcomes only ok / cap codes / ALREADY_MOVED / NOT_FOUND / DEMO_RESETTING, reset ${resetStatus(resetResult)}${held?.selfReleased() ? " (hold hit its limit)" : ""}, ledger ${rep.problems.length === 0 ? "ok" : "BAD"}`,
      ops.length >= 40 && deadlocks.length === 0 && errors.length === 0 && odd.length === 0 && (resetResult as { status?: string })?.status === "done" && !held?.selfReleased() && rep.problems.length === 0,
      [...deadlocks, ...odd, ...errors.slice(0, 3), (resetResult as { status?: string })?.status === "done" ? "" : cause(resetResult), ...rep.problems.slice(0, 2)].filter(Boolean).join(" | "));
  }
  check(`${rounds} rounds: ${totalDeadlocks} deadlocks in total; ${totalP2028} P2028 in total`, totalDeadlocks === 0);

  startStep("a create while a reset holds the restaurant lock");
  // The reset is HELD after its delete phase until the create has returned (heldReset), so the create meets
  // it on any machine; the pg_locks read confirms the reset holds the restaurant row (its FOR UPDATE).
  const reset2 = heldReset(cfg);
  let holding = false;
  let during!: Awaited<ReturnType<typeof traced>>;
  let createMs = 0;
  const name = `During reset ${csfx}`;
  try {
    await reset2.ready;
    holding = (await prisma.$queryRaw<{ n: number }[]>`
      SELECT count(*)::int AS n FROM pg_locks l JOIN pg_class c ON c.oid = l.relation
      WHERE c.relname = 'Restaurant' AND l.mode = 'RowShareLock' AND l.granted`)[0].n > 0;
    const c0 = Date.now();
    during = await traced(() => addIngredient(rid, { name, displayUnit: "G", lowStockThreshold: "" }));
    createMs = Date.now() - c0;
  } finally {
    reset2.release();
  }
  const createOutcome = err(during.r) ?? "";
  const { r: rr, ms: reset2Ms } = await reset2.finished;
  console.log(`      (reset holding the lock: ${holding}; the create returned "${createOutcome}" after ${createMs} ms (gate wait ${Math.round(gateWait(during.tr))} ms); the reset took ${reset2Ms} ms)`);
  // With the gate: a demo create that meets a running reset waits at most the gate's lock_timeout and
  // returns DEMO_RESETTING, writing nothing (it no longer waits for the whole reset).
  check("a create that starts during a reset returns DEMO_RESETTING after the gate's wait (>= 2.9 s), within 6 s, and writes nothing",
    holding && createOutcome === "DEMO_RESETTING" && gateWait(during.tr) >= 2_900 && createMs <= 6_000 && (await prisma.ingredient.count({ where: { name } })) === 0, `${createOutcome} ${createMs} ms`);
  const freshRid = (rr as { restaurantId?: string }).restaurantId ?? rid;
  check("...the reset completed", (rr as { status?: string }).status === "done" && !reset2.selfReleased(), resetStatus(rr));
  const stuck = await prisma.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND state = 'idle in transaction' AND state_change < now() - interval '5 seconds'`;
  check("...and nothing is left stuck (no backend idle in transaction for more than 5 s)", stuck[0].n === 0, String(stuck[0].n));
  const rep2 = await verifyInventory(prisma, { restaurantId: freshRid });
  check("ledger invariants after the second reset: no problem", rep2.problems.length === 0, rep2.problems.slice(0, 3).join(" | "));
}

function summarize(list: string[]) {
  const m = new Map<string, number>();
  for (const x of list) m.set(x, (m.get(x) ?? 0) + 1);
  return [...m].map(([k, v]) => `${k} x${v}`).join(", ");
}

async function main() {
  try {
    lockOrderInspection();
    const { pw } = await coreCaps();
    if (process.env.BASE_URL) {
      await httpCaps(process.env.BASE_URL, pw);
      await concurrency(process.env.BASE_URL);
    } else console.log("\n(BASE_URL not set: HTTP part and the concurrency proof skipped; run through scripts/with-server.ts)");
  } catch (error) {
    if (reportSuiteError(error)) failures++;
  } finally {
    try {
      await purgeTestData(prisma, { restaurantIds, userIds, userEmails });
      const left = {
        restaurants: await prisma.restaurant.count({ where: { id: { in: restaurantIds } } }),
        users: await prisma.user.count({ where: { OR: [{ id: { in: userIds } }, { email: { in: userEmails } }] } }),
      };
      check(`cleanup: zero rows left ${JSON.stringify(left)}`, left.restaurants === 0 && left.users === 0);
    } catch (error) {
      failures++;
      reportFailure("cleanup error", error);
    }
    await prisma.$disconnect();
  }
  console.log(`\n${checks - failures} of ${checks} checks passed.`);
  const code = suiteExitCode(failures);
  if (code) process.exit(code);
}

main();
