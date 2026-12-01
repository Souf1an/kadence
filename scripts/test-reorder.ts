// Tests lib/menu-reorder.ts (constant-cost reordering) in THROWAWAY restaurants, deleted in `finally`
// with proof of zero leftovers.
//   npx tsx --env-file=.env scripts/test-reorder.ts                 core checks
//   npx tsx scripts/with-server.ts scripts/test-reorder.ts           + HTTP: roles, concurrent saveCategory
// Statement counts come from a THROWAWAY counter in this script (pg Client.prototype.query is wrapped
// here; lib/prisma.ts's pool uses the same pg module). Production code is not instrumented.
import { randomBytes } from "node:crypto";
import { Client } from "pg";
import { prisma } from "../lib/prisma";
import { NORMAL_CAPS } from "../lib/size-caps";
import { auth } from "../lib/auth";
import { moveCategoryIn, moveItemIn } from "../lib/menu-reorder";
import { purgeTestData } from "./test-cleanup";
import { callAction, getPage, renderedActions, signIn } from "./action-form";
import { reportFailure, startStep } from "./test-report";
import { runInWaves } from "./test-waves";

let checks = 0;
let failures = 0;
function check(label: string, ok: boolean, detail = "") {
  checks++;
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${!ok && detail ? `  (${detail})` : ""}`);
}
const suffix = randomBytes(4).toString("hex");
const restaurantIds: string[] = [];
// The menu wrappers pass the owner's isDemo (lib/menu-categories.ts, lib/menu-items.ts): real restaurants here.
const NOT_DEMO = { demo: false };
const userIds: string[] = [];

// Throwaway statement counter (this process only).
let counting = false;
let statements: string[] = [];
const origQuery = Client.prototype.query;
Client.prototype.query = function (this: Client, ...args: unknown[]) {
  if (counting) {
    const c = args[0] as string | { text?: string };
    statements.push(String(typeof c === "string" ? c : c?.text ?? "").replace(/\s+/g, " ").trim().slice(0, 40));
  }
  return (origQuery as (...a: unknown[]) => unknown).apply(this, args);
} as typeof Client.prototype.query;
async function measured<T>(fn: () => Promise<T>) {
  statements = [];
  counting = true;
  const t0 = Date.now();
  try { return { result: await fn(), ms: Date.now() - t0, statements: [...statements] }; } finally { counting = false; }
}

// Timing (owner's rule, Dec 1, 2026). A single move is judged on its STATEMENTS (the constant-cost
// property: BEGIN, idle bound, scope lock, one UPDATE, COMMIT), not on one latency sample; HANG_MS only
// cuts off a move that does not return (the call is not cancelled: main() cleans up and exits). Speed is
// the median of 5 moves, against a limit scaled from a round trip measured at the start.
const MOVE_STATEMENTS = 5;
const HANG_MS = 15_000;
const medianOf5 = (ms: number[]) => [...ms].sort((x, y) => x - y)[2];
async function roundTrip(): Promise<number> {
  const t: number[] = [];
  for (let i = 0; i < 5; i++) { const t0 = Date.now(); await prisma.$queryRaw`SELECT 1`; t.push(Date.now() - t0); }
  return medianOf5(t);
}
async function notHanging<T>(what: string, work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([work, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`HANG: ${what} did not return within ${HANG_MS} ms`)), HANG_MS); })]);
  } finally {
    clearTimeout(timer);
  }
}

async function makeRestaurant(label: string) {
  const r = await prisma.restaurant.create({ data: { name: `Reorder ${label} ${suffix}`, slug: `menu-test-${label}-${suffix}` }, select: { id: true, slug: true } });
  restaurantIds.push(r.id);
  return r;
}
const catOrder = async (rid: string) =>
  (await prisma.category.findMany({ where: { restaurantId: rid }, orderBy: [{ sortOrder: "asc" }, { name: "asc" }], select: { id: true, sortOrder: true } }));
const dishOrder = async (rid: string, categoryId: string) =>
  (await prisma.menuItem.findMany({ where: { restaurantId: rid, categoryId }, orderBy: [{ sortOrder: "asc" }, { name: "asc" }], select: { id: true, sortOrder: true } }));
const ids = (rows: { id: string }[]) => rows.map((r) => r.id);
const swapped = (list: string[], i: number, j: number) => { const c = [...list]; [c[i], c[j]] = [c[j], c[i]]; return c; };
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

async function core() {
  console.log("== Core: 60 categories, 150 dishes in one category");
  startStep("baseline round trip");
  const baseline = await roundTrip();
  const medianLimit = Math.max(1_000, 10 * baseline);
  console.log(`      baseline ${baseline} ms (median of 5 SELECT 1); limits: single moves exactly ${MOVE_STATEMENTS} statements, hang limit ${HANG_MS} ms; median of 5 dish moves < ${medianLimit} ms (max(1000, 10 x baseline))`);
  startStep("setup");
  const a = await makeRestaurant("a");
  const b = await makeRestaurant("b");
  await prisma.category.createMany({ data: Array.from({ length: 60 }, (_, i) => ({ restaurantId: a.id, name: `C${String(i).padStart(3, "0")}`, sortOrder: i })) });
  await prisma.category.createMany({ data: Array.from({ length: 5 }, (_, i) => ({ restaurantId: b.id, name: `B${i}`, sortOrder: i })) });
  const big = (await prisma.category.findFirstOrThrow({ where: { restaurantId: a.id, name: "C000" }, select: { id: true } })).id;
  await prisma.menuItem.createMany({ data: Array.from({ length: 150 }, (_, i) => ({ restaurantId: a.id, categoryId: big, name: `D${String(i).padStart(3, "0")}`, price: 1000, sortOrder: i })) });
  const small = await prisma.category.create({ data: { restaurantId: a.id, name: "Zsmall", sortOrder: 1000 }, select: { id: true } });
  await prisma.menuItem.createMany({ data: Array.from({ length: 3 }, (_, i) => ({ restaurantId: a.id, categoryId: small.id, name: `S${i}`, price: 1000, sortOrder: i })) });
  const bBefore = await catOrder(b.id);

  startStep("statement count and time");
  const before = ids(await catOrder(a.id));
  const m1 = await notHanging("the category move", measured(() => moveCategoryIn(a.id, before[30], "up", NOT_DEMO)));
  check(`move category #31 of 61 up: ${m1.statements.length} statements (exactly ${MOVE_STATEMENTS}), ${m1.ms} ms (hang limit ${HANG_MS})`, m1.result === true && m1.statements.length === MOVE_STATEMENTS, m1.statements.join(" ; "));
  check("...display order = before with ONLY that pair swapped", same(ids(await catOrder(a.id)), swapped(before, 30, 29)));
  const dBefore = ids(await dishOrder(a.id, big));
  const m2 = await notHanging("the dish move", measured(() => moveItemIn(a.id, dBefore[100], "down", NOT_DEMO)));
  check(`move dish #101 of 150 down: ${m2.statements.length} statements (exactly ${MOVE_STATEMENTS}), ${m2.ms} ms (hang limit ${HANG_MS})`, m2.result === true && m2.statements.length === MOVE_STATEMENTS, m2.statements.join(" ; "));
  check("...display order = before with ONLY that pair swapped", same(ids(await dishOrder(a.id, big)), swapped(dBefore, 100, 101)));
  const sBefore = ids(await dishOrder(a.id, small.id));
  const m3 = await measured(() => moveItemIn(a.id, sBefore[1], "up", NOT_DEMO));
  check(`same statement count for a 3-dish category (${m3.statements.length}) as for 150 dishes (${m2.statements.length}) and 61 categories (${m1.statements.length})`,
    m3.statements.length === m2.statements.length && m2.statements.length === m1.statements.length, `${m1.statements.length}/${m2.statements.length}/${m3.statements.length}`);
  const inside = m1.statements.filter((s) => !/^(BEGIN|COMMIT|ROLLBACK)/i.test(s)).length;
  check(`...inside the transaction: ${inside} statements (idle bound, scope lock, one UPDATE; a REAL restaurant takes no gate)`, inside === 3, m1.statements.join(" ; "));
  const times: number[] = [];
  for (let i = 0; i < 5; i++) times.push((await measured(() => moveItemIn(a.id, dBefore[60], i % 2 ? "up" : "down", NOT_DEMO))).ms);
  const median = medianOf5(times);
  check(`5 more dish moves in a 150-dish category: ${times.join(", ")} ms (median ${median} ms < ${medianLimit}, margin ${medianLimit - median}; baseline ${baseline}; ${MOVE_STATEMENTS} round trips each)`, median < medianLimit);

  startStep("no-ops");
  const edge = await catOrder(a.id);
  const sortsBefore = edge.map((r) => r.sortOrder);
  const n1 = await measured(() => moveCategoryIn(a.id, edge[0].id, "up", NOT_DEMO));
  const n2 = await measured(() => moveCategoryIn(a.id, edge[edge.length - 1].id, "down", NOT_DEMO));
  const edgeAfter = await catOrder(a.id);
  check("first category up and last category down: no-ops (false), nothing written", n1.result === false && n2.result === false && same(edgeAfter.map((r) => r.sortOrder), sortsBefore) && same(ids(edgeAfter), ids(edge)));
  const dEdge = await dishOrder(a.id, big);
  check("first dish up and last dish down: no-ops", (await moveItemIn(a.id, dEdge[0].id, "up", NOT_DEMO)) === false && (await moveItemIn(a.id, dEdge[149].id, "down", NOT_DEMO)) === false && same(await dishOrder(a.id, big), dEdge));
  check("unknown id and a bad direction: no-ops", (await moveCategoryIn(a.id, "no-such-id", "up", NOT_DEMO)) === false && (await moveCategoryIn(a.id, edge[5].id, "sideways" as never, NOT_DEMO)) === false && same(await catOrder(a.id), edgeAfter));

  startStep("ties and gaps");
  // Duplicate and non-contiguous values: every category gets sortOrder = 10 * floor(i / 3), so names break ties.
  const all = await prisma.category.findMany({ where: { restaurantId: a.id }, select: { id: true, name: true }, orderBy: { name: "asc" } });
  for (const [i, c] of all.entries()) await prisma.category.update({ where: { id: c.id }, data: { sortOrder: 10 * Math.floor(i / 3) } });
  const tied = ids(await catOrder(a.id));
  check("setup: display order with ties is by name", same(tied, ids(all)));
  await moveCategoryIn(a.id, tied[4], "up", NOT_DEMO); // inside a tie group (positions 3,4,5 share a value)
  check("move inside a tie group: only that pair swaps, everything else keeps its display position", same(ids(await catOrder(a.id)), swapped(tied, 4, 3)));
  const afterTie = await catOrder(a.id);
  check("...and the values are now contiguous and distinct (0..n-1)", same(afterTie.map((r) => r.sortOrder), afterTie.map((_, i) => i)));
  const t2 = ids(afterTie);
  const m4 = await measured(() => moveCategoryIn(a.id, t2[10], "down", NOT_DEMO));
  const changedRows = (await catOrder(a.id)).filter((r, i) => afterTie[i].id !== r.id).length;
  check(`a move after normalization changes exactly 2 rows (${changedRows}) with the same statement count (${m4.statements.length})`, changedRows === 2 && m4.statements.length === m1.statements.length);
  // Gaps only (no ties): 0, 7, 19, ... keeps its order; the move swaps one pair.
  for (const [i, c] of (await catOrder(a.id)).entries()) await prisma.category.update({ where: { id: c.id }, data: { sortOrder: i * 7 + (i % 3) } });
  const gaps = ids(await catOrder(a.id));
  await moveCategoryIn(a.id, gaps[20], "down", NOT_DEMO);
  check("non-contiguous values: only the pair swaps", same(ids(await catOrder(a.id)), swapped(gaps, 20, 21)));

  startStep("10 simultaneous moves");
  const cur = ids(await catOrder(a.id));
  const ops = Array.from({ length: 10 }, (_, i) => () => moveCategoryIn(a.id, cur[5 + i * 3], i % 2 ? "up" : "down", NOT_DEMO));
  const run = await runInWaves(ops, 10);
  const fin = await catOrder(a.id);
  check(`10 simultaneous category moves: none failed (${run.errors.map((e) => e.description).join("; ") || "no errors"}), ${run.totalMs} ms`, run.errors.length === 0);
  check("...final order is a permutation of the same rows", same([...ids(fin)].sort(), [...cur].sort()));
  check("...no duplicate sortOrder introduced", new Set(fin.map((r) => r.sortOrder)).size === fin.length);
  const dcur = ids(await dishOrder(a.id, big));
  const drun = await runInWaves(Array.from({ length: 10 }, (_, i) => () => moveItemIn(a.id, dcur[20 + i * 7], i % 2 ? "up" : "down", NOT_DEMO)), 10);
  const dfin = await dishOrder(a.id, big);
  check("10 simultaneous dish moves: none failed, same rows, distinct values", drun.errors.length === 0 && same([...ids(dfin)].sort(), [...dcur].sort()) && new Set(dfin.map((r) => r.sortOrder)).size === dfin.length);

  startStep("concurrent create while moving");
  const nextOrder = ((await prisma.category.aggregate({ where: { restaurantId: a.id }, _max: { sortOrder: true } }))._max.sortOrder ?? 0) + 1;
  const [mv, created] = await Promise.all([
    moveCategoryIn(a.id, cur[2], "down", NOT_DEMO),
    prisma.category.create({ data: { restaurantId: a.id, name: `Concurrent ${suffix}`, sortOrder: nextOrder }, select: { id: true } }), // what saveCategory does
  ]);
  const withNew = await catOrder(a.id);
  check("a category created (saveCategory's way) while a move runs: both succeed, the new one is listed", mv === true && withNew.some((r) => r.id === created.id) && withNew.length === cur.length + 1);

  startStep("isolation");
  check("restaurant B untouched by every move in A", same(await catOrder(b.id), bBefore));
  check("A's core with B's category id: no-op, B unchanged", (await moveCategoryIn(a.id, bBefore[2].id, "up", NOT_DEMO)) === false && same(await catOrder(b.id), bBefore));
  check("A's core with A's dish id but B's restaurant: no-op", (await moveItemIn(b.id, dcur[5], "up", NOT_DEMO)) === false && same(ids(await dishOrder(a.id, big)), ids(dfin)));
  return { a, b, big };
}

async function http(base: string, a: { id: string; slug: string }, b: { id: string; slug: string }) {
  console.log("\n== HTTP: roles and a concurrent saveCategory");
  const ORIGIN = (process.env.BETTER_AUTH_URL ?? base).replace(/\/+$/, "");
  const pw = randomBytes(18).toString("base64url");
  const users: Record<string, string> = {};
  for (const who of ["owner", "ownerb", "kitchen"]) {
    const email = `menu-${who}-${suffix}@example.invalid`;
    const u = await auth.api.signUpEmail({ body: { name: who, email, password: pw } });
    userIds.push(u.user.id);
    users[who] = email;
  }
  // A WAITER: an extra account with a pattern the leftover finder knows.
  const waiterEmail = `menu-kitchen-${randomBytes(4).toString("hex")}@example.invalid`;
  const wu = await auth.api.signUpEmail({ body: { name: "waiter", email: waiterEmail, password: pw } });
  userIds.push(wu.user.id);
  const nonMember = `menu-owner-${randomBytes(4).toString("hex")}@example.invalid`;
  const nm = await auth.api.signUpEmail({ body: { name: "non-member", email: nonMember, password: pw } });
  userIds.push(nm.user.id);
  const uid = async (email: string) => (await prisma.user.findUniqueOrThrow({ where: { email }, select: { id: true } })).id;
  await prisma.membership.createMany({ data: [
    { userId: await uid(users.owner), restaurantId: a.id, role: "OWNER" },
    { userId: await uid(users.ownerb), restaurantId: b.id, role: "OWNER" },
    { userId: await uid(users.kitchen), restaurantId: a.id, role: "KITCHEN" },
    { userId: wu.user.id, restaurantId: a.id, role: "WAITER" },
  ] });
  let ip = 60;
  const cookie = async (email: string) => signIn(base, ORIGIN, email, pw, `203.0.113.${ip++}`);
  const c = { owner: await cookie(users.owner), ownerb: await cookie(users.ownerb), kitchen: await cookie(users.kitchen), waiter: await cookie(waiterEmail), nonMember: await cookie(nonMember) };
  // Since step 18 a restaurant holds at most 60 categories (lib/size-caps.ts): bring A back to 59 (empty
  // categories only) so that the concurrent saveCategory create below fits under the cap.
  const excess = (await prisma.category.count({ where: { restaurantId: a.id } })) - (NORMAL_CAPS.categories - 1);
  if (excess > 0) {
    const spare = await prisma.category.findMany({ where: { restaurantId: a.id, items: { none: {} } }, orderBy: [{ sortOrder: "desc" }, { name: "desc" }], take: excess, select: { id: true } });
    await prisma.category.deleteMany({ where: { id: { in: spare.map((x) => x.id) } } });
  }
  const path = `/en/kitchen/${a.slug}/menu`;
  const acts = renderedActions((await getPage(base, path, c.owner)).html);
  const order = ids(await catOrder(a.id));
  const down = acts.find((x) => x.bound.length === 4 && x.bound[1] === order[3] && x.bound[2] === "down" && x.bound[3] === null);
  check("the menu page renders the move-down form of category #4 (bound [slug, id, 'down', previous state])", Boolean(down), JSON.stringify(acts.slice(0, 3).map((x) => x.bound)));
  if (!down) return;
  for (const [label, ck, bound] of [
    ["WAITER of A", c.waiter, down.bound], ["KITCHEN of A", c.kitchen, down.bound], ["non-member", c.nonMember, down.bound],
    ["owner of B (A's slug)", c.ownerb, down.bound], ["owner of B with B's slug and A's category", c.ownerb, [b.slug, order[3], "down", null]], ["anonymous", undefined, down.bound],
  ] as [string, string | undefined, unknown[]][]) {
    await callAction({ base, path, cookie: ck, id: down.id, bound });
    check(`moveCategory by ${label}: refused, A's order unchanged`, same(ids(await catOrder(a.id)), order));
  }
  const create = acts.find((x) => x.fields.includes("tr_en") && !x.fields.includes("price") && x.bound[1] === null);
  const [mv, cr] = await Promise.all([
    callAction({ base, path, cookie: c.owner, id: down.id, bound: down.bound }),
    create ? callAction({ base, path, cookie: c.owner, id: create.id, bound: create.bound, fields: { name: `Http new ${suffix}`, tr_en: "", tr_fr: "", tr_ar: "" } }) : Promise.resolve({ status: 0, text: "" }),
  ]);
  const after = ids(await catOrder(a.id));
  const newOne = await prisma.category.findFirst({ where: { restaurantId: a.id, name: `Http new ${suffix}` }, select: { id: true } });
  check("owner: a move and a saveCategory create at the same time both succeed; the pair swapped, the new category is last",
    mv.status === 200 && cr.status === 200 && !!newOne && same(after.filter((x) => x !== newOne.id), swapped(order, 3, 4)) && after[after.length - 1] === newOne.id, `${mv.status}/${cr.status}`);
}

async function main() {
  try {
    const { a, b } = await core();
    if (process.env.BASE_URL) await http(process.env.BASE_URL, a, b);
    else console.log("\n(BASE_URL not set: HTTP part skipped; run through scripts/with-server.ts for it)");
  } catch (error) {
    failures++;
    reportFailure("unexpected error", error);
  } finally {
    try {
      await purgeTestData(prisma, { restaurantIds, userIds });
      const left = { restaurants: await prisma.restaurant.count({ where: { id: { in: restaurantIds } } }), users: await prisma.user.count({ where: { id: { in: userIds } } }) };
      check(`cleanup: zero rows left ${JSON.stringify(left)}`, left.restaurants === 0 && left.users === 0);
    } catch (error) {
      failures++;
      reportFailure("cleanup error", error);
    }
    await prisma.$disconnect();
  }
  console.log(`\n${checks - failures} of ${checks} checks passed.`);
  if (failures > 0) process.exit(1);
}

main();
