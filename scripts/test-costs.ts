// Automated test for ingredient costs, cost of goods and gross margin (step 16). Runs in
// THROWAWAY restaurants with throwaway accounts and deletes everything in `finally` (with proof of
// zero leftover rows). Exits non-zero on any failure.
//
//   npx tsx --env-file=.env scripts/test-costs.ts
//   npx tsx scripts/with-server.ts scripts/test-costs.ts   -> also the HTTP part (needs a build)
import { randomBytes } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { auth } from "../lib/auth";
import { prisma } from "../lib/prisma";
import { describeError, reportFailure, startStep } from "./test-report";
import { runInWaves } from "./test-waves";
import { placeOrder } from "../lib/place-order";
import { generateTableCode } from "../lib/table-code";
import { advanceOrderAs } from "../lib/advance-order-core";
import { consumeForOrder } from "../lib/stock-consumption";
import { addIngredient, recordWaste, restock, stocktake } from "../lib/inventory-core";
import { addChoice, addGroup, deleteChoice } from "../lib/menu-options-core";
import { addChoiceRecipeLine, addDishRecipeLine } from "../lib/recipes-core";
import { getCostStats, getLocalToday, statsSql } from "../lib/stats-core";
import { purgeTestData } from "./test-cleanup";
import { resolveRange } from "../lib/stats-range";
import { parseCost } from "../lib/inventory-units";
import { avgCentimesPer, CostOutOfRange, divRoundHalfUp, replay, restockAverage, snapshotValue } from "../lib/cost-math";

let failures = 0;
let checks = 0;
function check(label: string, ok: boolean, detail = "") {
  checks++;
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${!ok && detail ? `  (${detail})` : ""}`);
}
const eq = (a: unknown, b: unknown) => JSON.stringify(a, (_k, v) => (typeof v === "bigint" ? `${v}n` : v)) === JSON.stringify(b, (_k, v) => (typeof v === "bigint" ? `${v}n` : v));
const B = (n: number | string) => BigInt(n);
const suffix = randomBytes(4).toString("hex");
const key = () => randomBytes(16).toString("hex");
const restaurantIds: string[] = [];
const userEmails: string[] = [];
const TEST_IP_PREFIX = "203.0.113.";
const PROBE = `costprobe${suffix}`;
const ROOT = process.cwd();

// ---- Helpers -------------------------------------------------------------------------------

type R = { id: string; slug: string; name: string; categoryId: string };
async function makeRestaurant(label: string): Promise<R> {
  const r = await prisma.restaurant.create({ data: { name: `Costs Test ${label} ${suffix}`, slug: `cost-test-${label}-${suffix}` }, select: { id: true, slug: true, name: true } });
  restaurantIds.push(r.id);
  const c = await prisma.category.create({ data: { name: `Mains ${suffix}`, restaurantId: r.id } });
  return { ...r, categoryId: c.id };
}
async function makeUser(role: string) {
  const email = `cost-${role.toLowerCase()}-${suffix}@example.invalid`;
  const password = randomBytes(18).toString("base64url");
  userEmails.push(email);
  const u = await auth.api.signUpEmail({ body: { name: `Cost ${role} ${suffix}`, email, password } });
  return { id: u.user.id, email, password };
}
const dish = (r: R, name: string, price: number) =>
  prisma.menuItem.create({ data: { name: `${name} ${suffix}`, price, restaurantId: r.id, categoryId: r.categoryId }, select: { id: true, name: true } });
async function ingredient(r: R, name: string, unit: "G" | "KG" | "ML" | "L" | "PC") {
  const res = await addIngredient(r.id, { name: `${name} ${PROBE}`, displayUnit: unit, lowStockThreshold: "" });
  if (!res.ok || !res.id) throw new Error(`addIngredient: ${JSON.stringify(res)}`);
  return res.id;
}
let tableNumber = 0;
async function order(r: R, items: { id: string; quantity: number; choiceIds?: string[] }[]) {
  const t = await prisma.diningTable.create({ data: { restaurantId: r.id, number: ++tableNumber, code: generateTableCode() }, select: { code: true } });
  const out = await placeOrder({ slug: r.slug, tableCode: t.code, items });
  if (!out.ok) throw new Error(`placeOrder failed: ${out.error}`);
  return out.orderId;
}
async function state(id: string) {
  const i = await prisma.ingredient.findUniqueOrThrow({ where: { id }, select: { onHand: true, avgCostMicro: true } });
  return { onHand: i.onHand, avg: i.avgCostMicro };
}
async function movementsOf(id: string) {
  return prisma.stockMovement.findMany({
    where: { ingredientId: id },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: { id: true, type: true, delta: true, costCentimes: true, valueCentimes: true, unitCostMicro: true, createdAt: true },
  });
}
async function replayMatches(id: string) {
  const ms = await movementsOf(id);
  const r = replay(ms);
  const s = await state(id);
  const strictly = ms.every((m, i) => i === 0 || m.createdAt.getTime() > ms[i - 1].createdAt.getTime());
  return { ok: r.avg === s.avg && r.onHand === s.onHand && r.badSnapshots.length === 0, strictly, count: ms.length, detail: `${r.avg}/${s.avg} ${r.onHand}/${s.onHand} bad=${r.badSnapshots.length}` };
}

// ---- 1. Pure cost math (table-driven) ---------------------------------------------------------

function testPure() {
  console.log("\n== cost-math (pure, table-driven)");
  const halfUp: [number, number, number][] = [[5, 2, 3], [3, 2, 2], [1, 2, 1], [1, 3, 0], [2, 3, 1], [7, 4, 2], [0, 5, 0], [999, 1000, 1], [499, 1000, 0], [500, 1000, 1]];
  check("divRoundHalfUp: ties go up (0.5 -> 1, 1.5 -> 2, 2.5 -> 3), below .5 goes down",
    halfUp.every(([n, d, e]) => divRoundHalfUp(B(n), B(d)) === B(e)), halfUp.map(([n, d]) => `${n}/${d}=${divRoundHalfUp(B(n), B(d))}`).join(" "));
  let threw = false;
  try { divRoundHalfUp(B(-1), B(2)); } catch { threw = true; }
  check("divRoundHalfUp refuses negative input", threw);

  type Case = [string, bigint, bigint | null, bigint, bigint | null, bigint | null];
  const cases: Case[] = [
    ["salt 1 MAD/kg: 1 kg for 100 c -> 100,000 micro/g (0.1 c/g)", B(0), null, B(1_000_000), B(100), B(100_000)],
    ["saffron 30 MAD/g: 1 g for 3,000 c -> 3e9 micro/g", B(0), null, B(1_000), B(3_000), B(3_000_000_000)],
    ["weighted: 1 kg at 0.1 c/g + 1 kg for 300 c -> 0.2 c/g", B(1_000_000), B(100_000), B(1_000_000), B(300), B(200_000)],
    ["restock into NEGATIVE stock: held = 0, average = the restock price", B(-500_000), B(100_000), B(1_000_000), B(200), B(200_000)],
    ["restock into ZERO stock: the restock price", B(0), B(999_999), B(1_000_000), B(200), B(200_000)],
    ["no cost: average unchanged", B(1_000_000), B(123), B(5_000), null, B(123)],
    ["historical cost 0: average unchanged", B(1_000_000), B(123), B(5_000), B(0), B(123)],
    ["no cost and no average: stays unknown", B(0), null, B(5_000), null, null],
    ["half-up tie in the average: 1,000,003,000 / 2,000 = 500,001.5 -> 500,002", B(1_000), B(3), B(1_000), B(1), B(500_002)],
    ["largest price: 999,999,999 c for 0.001 unit -> 9.99999999e17", B(0), null, B(1), B(999_999_999), B("999999999000000000")],
    ["smallest price: 1 c for 1,000,000 units -> 1 micro", B(0), null, B(1_000_000_000), B(1), B(1)],
  ];
  for (const [label, held, old, qty, cost, want] of cases) {
    const got = restockAverage(held, old, qty, cost);
    check(`average: ${label}`, got === want, `${got}`);
  }
  // Property: the new average lies between the old average and the new price (both rounded).
  let between = true;
  const combos = [[1_000, 5, 1_000, 7], [123_456, 999, 1, 1], [1_000_000_000, 3, 1, 999_999_999], [7, 1_000_000, 1_000_000_000, 1], [50_000, 42, 50_000, 42]];
  for (const [held, old, qty, cost] of combos) {
    const avg = restockAverage(B(held), B(old), B(qty), B(cost))!;
    const price = divRoundHalfUp(B(cost) * B(1_000_000_000), B(qty));
    const lo = B(old) < price ? B(old) : price;
    const hi = B(old) < price ? price : B(old);
    if (avg < lo || avg > hi) between = false;
  }
  check("average always between the old average and the new price (5 combinations)", between);

  check("snapshot: 0.001 g saffron (3e9 micro/g) = 3 c", snapshotValue(B(1), B(3_000_000_000))?.valueCentimes === B(3));
  check("snapshot: 0.001 g salt (1e5 micro/g) rounds to 0 c", snapshotValue(B(1), B(100_000))?.valueCentimes === B(0));
  check("snapshot: 5 g salt = 0.5 c, a tie -> 1 c (half up); 4 g = 0.4 c -> 0 c",
    snapshotValue(B(5_000), B(100_000))?.valueCentimes === B(1) && snapshotValue(B(4_000), B(100_000))?.valueCentimes === B(0));
  check("snapshot with unknown average -> null (never invented)", snapshotValue(B(1_000), null) === null);
  let overflow = false;
  try { snapshotValue(B(10_000_000_000), B("1000000000000000000")); } catch (e) { overflow = e instanceof CostOutOfRange; }
  check("snapshot beyond 2^53 - 1 centimes -> CostOutOfRange (refused, never stored)", overflow);
  check("average per display unit: 100,000 micro/g = 100 c per kg; 3e9 micro/g = 3,000 c per g",
    avgCentimesPer(B(100_000), B(1_000)) === B(100) && avgCentimesPer(B(3_000_000_000), B(1)) === B(3_000));
  check("parseCost: '0' and '0,00' -> COST_INVALID; '0,01' and blank accepted",
    eq(parseCost("0"), { ok: false, error: "COST_INVALID" }) && eq(parseCost("0,00"), { ok: false, error: "COST_INVALID" }) &&
    eq(parseCost("0,01"), { ok: true, value: 1 }) && eq(parseCost(""), { ok: true, value: null }));
}

// ---- 2. Weighted average through the real write paths ------------------------------------------

async function testAverageSequence(a: R, owner: { id: string }) {
  console.log("\n== Weighted average: restock, no-cost restock, waste, stocktake, negative and zero stock");
  const flour = await ingredient(a, "Flour", "G");
  const steps: [string, () => Promise<{ ok: boolean }>, bigint, bigint | null][] = [
    ["restock 1000 g for 10.00 -> 1 c/g", () => restock(a.id, flour, { quantity: "1000", cost: "10", note: "", idempotencyKey: key(), userId: owner.id }), B(1_000_000), B(1_000_000)],
    ["restock 500 g without cost -> average unchanged", () => restock(a.id, flour, { quantity: "500", cost: "", note: "", idempotencyKey: key(), userId: owner.id }), B(1_500_000), B(1_000_000)],
    ["waste 200 g -> average unchanged", () => recordWaste(a.id, flour, { quantity: "200", note: "", idempotencyKey: key(), userId: owner.id }), B(1_300_000), B(1_000_000)],
    ["stocktake to 1000 g -> average unchanged", () => stocktake(a.id, flour, { counted: "1000", note: "", idempotencyKey: key(), userId: owner.id }), B(1_000_000), B(1_000_000)],
    ["restock 1000 g for 30.00 onto 1000 g at 1 c/g -> 2 c/g", () => restock(a.id, flour, { quantity: "1000", cost: "30", note: "", idempotencyKey: key(), userId: owner.id }), B(2_000_000), B(2_000_000)],
    ["waste 2500 g (stock goes to -500 g)", () => recordWaste(a.id, flour, { quantity: "2500", note: "", idempotencyKey: key(), userId: owner.id }), B(-500_000), B(2_000_000)],
    ["restock 1000 g for 5.00 while NEGATIVE -> 0.5 c/g (held counts as 0)", () => restock(a.id, flour, { quantity: "1000", cost: "5", note: "", idempotencyKey: key(), userId: owner.id }), B(500_000), B(500_000)],
    ["stocktake to 0", () => stocktake(a.id, flour, { counted: "0", note: "", idempotencyKey: key(), userId: owner.id }), B(0), B(500_000)],
    ["restock 100 g for 7.77 while ZERO -> 7.77 c/g", () => restock(a.id, flour, { quantity: "100", cost: "7,77", note: "", idempotencyKey: key(), userId: owner.id }), B(100_000), B(7_770_000)],
  ];
  for (const [label, op, onHand, avg] of steps) {
    const r = await op();
    const s = await state(flour);
    check(`${label}: onHand ${onHand}, average ${avg}`, r.ok && s.onHand === onHand && s.avg === avg, `${JSON.stringify(r)} ${s.onHand} ${s.avg}`);
  }
  const wastes = (await movementsOf(flour)).filter((m) => m.type === "WASTE").map((m) => [m.valueCentimes, m.unitCostMicro]);
  check("waste snapshots: 200 g at 1 c/g = 200 c; 2500 g at 2 c/g = 5,000 c", eq(wastes, [[B(200), B(1_000_000)], [B(5_000), B(2_000_000)]]), JSON.stringify(wastes, (_k, v) => (typeof v === "bigint" ? `${v}` : v)));
  check("restock with cost 0 -> COST_INVALID, nothing written",
    eq(await restock(a.id, flour, { quantity: "100", cost: "0", note: "", idempotencyKey: key(), userId: owner.id }), { ok: false, error: "COST_INVALID" }) &&
    (await state(flour)).onHand === B(100_000));
  const k = key();
  await restock(a.id, flour, { quantity: "100", cost: "100", note: "", idempotencyKey: k, userId: owner.id });
  const once = await state(flour);
  await restock(a.id, flour, { quantity: "100", cost: "100", note: "", idempotencyKey: k, userId: owner.id });
  check("repeated costed restock (same key): stock AND average change once", eq(await state(flour), once));
  const rm = await replayMatches(flour);
  check(`replay by (createdAt, id) reproduces onHand and average (${rm.count} movements), createdAt strictly increasing`, rm.ok && rm.strictly, rm.detail);

  // Rounding with real writes: salt (kg) and saffron (g).
  const salt = await ingredient(a, "Salt", "KG");
  await restock(a.id, salt, { quantity: "1", cost: "1", note: "", idempotencyKey: key(), userId: owner.id }); // 1 MAD/kg
  await recordWaste(a.id, salt, { quantity: "0,005", note: "", idempotencyKey: key(), userId: owner.id }); // 5 g -> 0.5 c -> 1
  await recordWaste(a.id, salt, { quantity: "0,004", note: "", idempotencyKey: key(), userId: owner.id }); // 4 g -> 0
  await recordWaste(a.id, salt, { quantity: "0,000001", note: "", idempotencyKey: key(), userId: owner.id }); // 0.001 g -> 0
  const saffron = await ingredient(a, "Saffron", "G");
  await restock(a.id, saffron, { quantity: "1", cost: "30", note: "", idempotencyKey: key(), userId: owner.id });
  await recordWaste(a.id, saffron, { quantity: "0,001", note: "", idempotencyKey: key(), userId: owner.id }); // 3 c
  const saltValues = (await movementsOf(salt)).filter((m) => m.type === "WASTE").map((m) => m.valueCentimes);
  const saffronValues = (await movementsOf(saffron)).filter((m) => m.type === "WASTE").map((m) => m.valueCentimes);
  check("salt at 1 MAD/kg: averages 100,000 micro/g; waste 5 g = 1 c (tie up), 4 g = 0 c, 0.001 g = 0 c",
    (await state(salt)).avg === B(100_000) && eq(saltValues, [B(1), B(0), B(0)]), JSON.stringify(saltValues, (_k, v) => `${v}`));
  check("saffron at 30 MAD/g: averages 3e9 micro/g; waste 0.001 g = 3 c", (await state(saffron)).avg === B(3_000_000_000) && eq(saffronValues, [B(3)]));
  return { flour };
}

// ---- 3. Consumption snapshots, immutability, costComplete ------------------------------------------

async function testConsumption(a: R, users: { owner: { id: string }; kitchen: { id: string } }) {
  console.log("\n== Consumption snapshots and costComplete");
  const kitchen = { status: "ok" as const, role: "KITCHEN", restaurant: { id: a.id }, user: { id: users.kitchen.id } };
  const fill = (id: string, qty: string, cost: string) => restock(a.id, id, { quantity: qty, cost, note: "", idempotencyKey: key(), userId: users.owner.id });
  const wheat = await ingredient(a, "Wheat", "G");
  const spag = await ingredient(a, "Spaghetti", "G");
  const mystery = await ingredient(a, "Mystery", "G"); // never costed
  await fill(wheat, "10000", "200"); // 2 c/g... 200 MAD / 10,000 g = 2 c/g
  await fill(spag, "10000", "500"); // 5 c/g
  await fill(mystery, "10000", "");

  const bread = await dish(a, "Bread", 3000);
  await addDishRecipeLine(a.id, bread.id, { ingredientId: wheat, quantity: "100" });
  const o1 = await order(a, [{ id: bread.id, quantity: 2 }]);
  check("start Bread x2 -> ok", (await advanceOrderAs(kitchen, o1, "PENDING")).ok);
  const m1 = await prisma.stockMovement.findFirstOrThrow({ where: { orderId: o1 } });
  check("consumption snapshot: 200 g at 2 c/g = 400 c, unit cost 2e6 micro/g", m1.valueCentimes === B(400) && m1.unitCostMicro === B(2_000_000));
  check("order costComplete = TRUE (live dish, base recipe, all costs known)", (await prisma.order.findUniqueOrThrow({ where: { id: o1 } })).costComplete === true);
  await fill(wheat, "10000", "1000"); // average changes a lot
  check("a later restock changes the average...", (await state(wheat)).avg !== B(2_000_000));
  const again = await prisma.stockMovement.findUniqueOrThrow({ where: { id: m1.id } });
  check("...but NOT the past snapshot (immutable)", again.valueCentimes === B(400) && again.unitCostMicro === B(2_000_000));

  const soup = await dish(a, "Soup", 2500);
  await addDishRecipeLine(a.id, soup.id, { ingredientId: mystery, quantity: "50" });
  const o2 = await order(a, [{ id: soup.id, quantity: 1 }]);
  await advanceOrderAs(kitchen, o2, "PENDING");
  const m2 = await prisma.stockMovement.findFirstOrThrow({ where: { orderId: o2 } });
  check("ingredient without a cost: snapshot NULL (unknown), order costComplete = FALSE",
    m2.valueCentimes === null && m2.unitCostMicro === null && (await prisma.order.findUniqueOrThrow({ where: { id: o2 } })).costComplete === false);

  const water = await dish(a, "Water", 500); // no recipe
  const o3 = await order(a, [{ id: bread.id, quantity: 1 }, { id: water.id, quantity: 1 }]);
  await advanceOrderAs(kitchen, o3, "PENDING");
  check("one line without a base recipe -> costComplete = FALSE (even though Bread is costed)", (await prisma.order.findUniqueOrThrow({ where: { id: o3 } })).costComplete === false);

  const pasta = await dish(a, "Pasta", 5000);
  await addDishRecipeLine(a.id, pasta.id, { ingredientId: wheat, quantity: "100" });
  const g = await addGroup(a.id, pasta.id, { name: "Shape", required: true, firstChoice: { name: "Spaghetti", priceDelta: "" } });
  if (!g.ok || !g.id) throw new Error("addGroup");
  const spaghetti = (await prisma.optionChoice.findFirstOrThrow({ where: { groupId: g.id }, select: { id: true } })).id;
  const lin = await addChoice(a.id, g.id, { name: "Linguine", priceDelta: "" });
  if (!lin.ok || !lin.id) throw new Error("addChoice");
  await addChoiceRecipeLine(a.id, spaghetti, { ingredientId: spag, quantity: "120" });
  const o4 = await order(a, [{ id: pasta.id, quantity: 1, choiceIds: [lin.id] }]);
  await deleteChoice(a.id, lin.id);
  await advanceOrderAs(kitchen, o4, "PENDING");
  check("a chosen choice deleted before the start -> costComplete = FALSE", (await prisma.order.findUniqueOrThrow({ where: { id: o4 } })).costComplete === false);
  const o5 = await order(a, [{ id: pasta.id, quantity: 1, choiceIds: [spaghetti] }]);
  await prisma.$executeRaw`UPDATE "Order" SET "status" = 'SERVED', "statusChangedAt" = now() WHERE "id" = ${o5}`; // never started
  check("an order never started keeps costComplete = NULL", (await prisma.order.findUniqueOrThrow({ where: { id: o5 } })).costComplete === null);

  // Each costComplete condition on its own (one line per order), the positive case with an option
  // that has extra ingredients, a mixed order, and orders started before cost tracking.
  const flag = async (id: string) => (await prisma.order.findUniqueOrThrow({ where: { id } })).costComplete;
  const temp = await dish(a, "Temp", 1000);
  await addDishRecipeLine(a.id, temp.id, { ingredientId: wheat, quantity: "10" });
  const oA = await order(a, [{ id: temp.id, quantity: 1 }]);
  await prisma.menuItem.delete({ where: { id: temp.id } }); // dish deleted after ordering: null link
  await advanceOrderAs(kitchen, oA, "PENDING");
  check("(a) only line's dish deleted (null link) -> costComplete = FALSE, nothing consumed",
    (await flag(oA)) === false && (await prisma.stockMovement.count({ where: { orderId: oA } })) === 0);
  const oB = await order(a, [{ id: water.id, quantity: 2 }]);
  await advanceOrderAs(kitchen, oB, "PENDING");
  check("(b) only line's dish has no base recipe line -> costComplete = FALSE", (await flag(oB)) === false);
  check("(c) only line's chosen option deleted (null link) -> costComplete = FALSE (order o4 above, base costed)", (await flag(o4)) === false);
  check("(d) only line needs an ingredient with no known average -> costComplete = FALSE (order o2 above)", (await flag(o2)) === false);
  const oT = await order(a, [{ id: pasta.id, quantity: 2, choiceIds: [spaghetti] }, { id: bread.id, quantity: 1 }]);
  await advanceOrderAs(kitchen, oT, "PENDING");
  const tMoves = await prisma.stockMovement.findMany({ where: { orderId: oT }, select: { ingredientId: true, valueCentimes: true } });
  check("positive: every line complete (Pasta base + Spaghetti with extra ingredients, and Bread) -> costComplete = TRUE, all snapshots known",
    (await flag(oT)) === true && tMoves.length === 2 && tMoves.some((m) => m.ingredientId === spag) && tMoves.every((m) => m.valueCentimes !== null));
  const temp2 = await dish(a, "Temp2", 1000);
  await addDishRecipeLine(a.id, temp2.id, { ingredientId: wheat, quantity: "10" });
  const oM = await order(a, [{ id: bread.id, quantity: 1 }, { id: temp2.id, quantity: 1 }]);
  await prisma.menuItem.delete({ where: { id: temp2.id } });
  await advanceOrderAs(kitchen, oM, "PENDING");
  check("mixed: one complete line (Bread) + one incomplete line (deleted dish) -> costComplete = FALSE", (await flag(oM)) === false);
  check("mixed: one complete line (Bread) + one line without a recipe (Water) -> costComplete = FALSE (order o3 above)", (await flag(o3)) === false);
  // Started before cost tracking: consumption already ran (PREPARING) with costComplete NULL.
  const oP = await order(a, [{ id: bread.id, quantity: 1 }]);
  await prisma.$executeRaw`UPDATE "Order" SET "status" = 'PREPARING', "statusChangedAt" = now() WHERE "id" = ${oP}`;
  const ownerStaff = { status: "ok" as const, role: "OWNER", restaurant: { id: a.id }, user: kitchen.user };
  await advanceOrderAs(ownerStaff, oP, "PREPARING");
  await advanceOrderAs(ownerStaff, oP, "READY");
  check("started before cost tracking (already PREPARING, NULL): later steps keep costComplete = NULL and consume nothing",
    (await flag(oP)) === null && (await prisma.order.findUniqueOrThrow({ where: { id: oP } })).status === "SERVED" &&
    (await prisma.stockMovement.count({ where: { orderId: oP } })) === 0);
  await prisma.$transaction((tx) => consumeForOrder(tx, a.id, oT, kitchen.user.id));
  check("costComplete is set once: a repeated consumeForOrder never changes it (or the stock)", (await flag(oT)) === true &&
    (await prisma.stockMovement.count({ where: { orderId: oT } })) === 2);
  return { kitchen, wheat, spag, mystery, bread, soup, water, pasta, spaghetti };
}

// ---- 4. Period stats: COGS, margin, coverage, counts, previous period, clock-change day ------------

async function testPeriodStats(a: R, c: Awaited<ReturnType<typeof testConsumption>>) {
  console.log("\n== Period stats (cost of goods, margin, coverage) on the 2026-09-20 clock-change day");
  // Fresh, deterministic orders; moved to fixed instants around Morocco's change to UTC+0 (2026-09-20).
  const at = async (orderId: string, iso: string) => prisma.$executeRaw`UPDATE "Order" SET "status" = 'SERVED', "createdAt" = ${new Date(iso)}, "statusChangedAt" = ${new Date(iso)} WHERE "id" = ${orderId}`;
  const start = (id: string) => advanceOrderAs(c.kitchen, id, "PENDING");
  const complete = await order(a, [{ id: c.bread.id, quantity: 3 }]); // 3 x 30.00 = 90.00
  await start(complete);
  const incomplete = await order(a, [{ id: c.soup.id, quantity: 2 }]); // 2 x 25.00 = 50.00, FALSE
  await start(incomplete);
  const untracked = await order(a, [{ id: c.water.id, quantity: 4 }]); // 4 x 5.00 = 20.00, never started: NULL
  const previous = await order(a, [{ id: c.bread.id, quantity: 1 }]); // 30.00, previous day
  await start(previous);
  // 2026-09-19T23:30Z is 00:30 on Sept 20 local (UTC+1 until the change); 22:30Z is Sept 19.
  await at(complete, "2026-09-19T23:30:00Z");
  await at(incomplete, "2026-09-20T12:00:00Z");
  await at(untracked, "2026-09-20T18:00:00Z");
  await at(previous, "2026-09-19T22:30:00Z");
  const cogsComplete = Number((await prisma.stockMovement.aggregate({ where: { orderId: complete }, _sum: { valueCentimes: true } }))._sum.valueCentimes);
  const cogsPrevious = Number((await prisma.stockMovement.aggregate({ where: { orderId: previous }, _sum: { valueCentimes: true } }))._sum.valueCentimes);
  const stats = await getCostStats(a.id, resolveRange("today", "2026-09-20"));
  const cur = stats.current;
  check("current day: sales 160.00 (90 + 50 + 20), 3 orders", cur.sales === 16_000 && cur.orders === 3, JSON.stringify(cur));
  check(`cost of goods counts ONLY the cost-complete order (${cogsComplete} c)`, cur.completeOrders === 1 && cur.completeSales === 9_000 && cur.costOfGoods === cogsComplete);
  check("gross margin = 90.00 - cost of goods; margin share = margin / 90.00", cur.margin === 9_000 - cogsComplete && cur.marginShare === (9_000 - cogsComplete) / 9_000);
  check("coverage = 90 / 160 = 56.25 %", cur.coverage === 9_000 / 16_000);
  check("not complete counted separately: 1 FALSE, 1 NULL", cur.incompleteOrders === 1 && cur.untrackedOrders === 1);
  check("previous day (Sept 19, the 22:30Z order): sales 30.00, complete, its own cost of goods",
    stats.previous.sales === 3_000 && stats.previous.completeOrders === 1 && stats.previous.costOfGoods === cogsPrevious && stats.previous.coverage === 1);
  const empty = await getCostStats(a.id, resolveRange("today", "2026-01-05"));
  check("no sales: coverage and margin share are null (shown as a dash)", empty.current.coverage === null && empty.current.marginShare === null && empty.current.costOfGoods === 0);
}

// ---- 5. Waste totals and top list; dish estimate ------------------------------------------------------

async function testWasteAndDishes(a: R, owner: { id: string }, c: Awaited<ReturnType<typeof testConsumption>>) {
  console.log("\n== Waste totals and top list; dish profitability estimate");
  const w = await makeRestaurant("w"); // isolated restaurant: exact totals
  const fill = (id: string, qty: string, cost: string) => restock(w.id, id, { quantity: qty, cost, note: "", idempotencyKey: key(), userId: owner.id });
  const waste = (id: string, qty: string) => recordWaste(w.id, id, { quantity: qty, note: "", idempotencyKey: key(), userId: owner.id });
  const beef = await ingredient(w, "Beef", "KG");
  const milk = await ingredient(w, "Milk", "L");
  const herb = await ingredient(w, "Herb", "G");
  await fill(beef, "10", "800"); // 80 MAD/kg = 8 c/g
  await fill(milk, "10", "100"); // 10 MAD/l = 1 c/ml
  await fill(herb, "100", ""); // no cost
  await waste(beef, "0,5"); // 500 g x 8 = 4,000 c
  await waste(beef, "0,25"); // 2,000 c
  await waste(milk, "2"); // 2,000 ml x 1 = 2,000 c
  await waste(herb, "10"); // unknown
  const ws = await getCostStats(w.id, resolveRange("today", await getLocalToday()));
  check("waste total (known values only): 4,000 + 2,000 + 2,000 = 8,000 c; 1 waste without a cost; 4 movements",
    ws.waste.value === 8_000 && ws.waste.unknown === 1 && ws.waste.movements === 4, JSON.stringify(ws.waste));
  check("top wasted: Beef 750 g = 6,000 c, then Milk 2,000 ml = 2,000 c, then Herb (unknown)",
    ws.wasteTop.length === 3 && ws.wasteTop[0].name.startsWith("Beef") && ws.wasteTop[0].quantity === 750_000 && ws.wasteTop[0].value === 6_000 &&
    ws.wasteTop[1].name.startsWith("Milk") && ws.wasteTop[1].value === 2_000 && ws.wasteTop[2].unknown === 1 && ws.wasteTop[2].value === 0, JSON.stringify(ws.wasteTop));

  // Dish estimate in a fresh isolated restaurant (today): hand-computed numbers.
  const d = await makeRestaurant("d");
  const kitchenD = { status: "ok" as const, role: "KITCHEN", restaurant: { id: d.id }, user: c.kitchen.user };
  const flour = await ingredient(d, "DFlour", "G");
  const spag = await ingredient(d, "DSpag", "G");
  const nocost = await ingredient(d, "DNoCost", "G");
  await restock(d.id, flour, { quantity: "1000", cost: "20", note: "", idempotencyKey: key(), userId: owner.id }); // 2 c/g
  await restock(d.id, spag, { quantity: "1000", cost: "50", note: "", idempotencyKey: key(), userId: owner.id }); // 5 c/g
  await restock(d.id, nocost, { quantity: "1000", cost: "", note: "", idempotencyKey: key(), userId: owner.id });
  const pasta = await dish(d, "DPasta", 5000);
  await addDishRecipeLine(d.id, pasta.id, { ingredientId: flour, quantity: "100" }); // 200 c
  const g = await addGroup(d.id, pasta.id, { name: "Shape", required: true, firstChoice: { name: "Spaghetti", priceDelta: "" } });
  if (!g.ok || !g.id) throw new Error("addGroup");
  const sp = (await prisma.optionChoice.findFirstOrThrow({ where: { groupId: g.id }, select: { id: true } })).id;
  const li = await addChoice(d.id, g.id, { name: "Linguine", priceDelta: "" });
  if (!li.ok || !li.id) throw new Error("addChoice");
  await addChoiceRecipeLine(d.id, sp, { ingredientId: spag, quantity: "120" }); // +600 c
  const soup = await dish(d, "DSoup", 2000);
  await addDishRecipeLine(d.id, soup.id, { ingredientId: nocost, quantity: "10" });
  const gone = await dish(d, "DGone", 1000);
  await addDishRecipeLine(d.id, gone.id, { ingredientId: flour, quantity: "10" });
  const ids = [
    await order(d, [{ id: pasta.id, quantity: 3, choiceIds: [sp] }, { id: pasta.id, quantity: 2, choiceIds: [li.id] }]),
    await order(d, [{ id: soup.id, quantity: 1 }]),
    await order(d, [{ id: gone.id, quantity: 2 }]),
  ];
  for (const id of ids) await advanceOrderAs(kitchenD, id, "PENDING");
  await prisma.order.updateMany({ where: { id: { in: ids } }, data: { status: "SERVED", statusChangedAt: new Date() } });
  await prisma.menuItem.delete({ where: { id: gone.id } });
  const ds = await getCostStats(d.id, resolveRange("today", await getLocalToday()));
  const row = (prefix: string) => ds.dishes.find((x) => x.name.startsWith(prefix));
  check("estimate: Pasta 5 sold, sales 250.00, cost 3 x (200 + 600) + 2 x 200 = 2,800 c, margin 22,200 c",
    eq(row("DPasta"), { name: pasta.name, removed: false, quantity: 5, sales: 25_000, estimatedCost: 2_800, estimatedMargin: 22_200 }), JSON.stringify(row("DPasta")));
  check("estimate: Soup has an ingredient without cost -> cost unknown (not skipped)", row("DSoup")?.estimatedCost === null && row("DSoup")?.estimatedMargin === null);
  check("estimate: a deleted dish stays listed by its sale-time name, cost unknown", row("DGone")?.removed === true && row("DGone")?.estimatedCost === null);
  return { w, d };
}

// ---- 6. Concurrency: replay after 20 costed restocks and 30 mixed operations -------------------------
//
// WHY WAVES (P2028 investigation, Nov 27 2026): every operation here locks the SAME ingredient row, so
// they run one at a time; each holds its pooled connection (pg default: 10) while queued on the lock.
// From a home connection (about 87 ms per round trip) one operation takes about 0.4 s, so the N-th of
// N simultaneous operations waits about (N - 10) x 0.4 s for a connection: 30 at once reached the
// 10 s maxWait and failed intermittently with P2028. Production (Vercel dub1 next to the database,
// about 1-2 ms per round trip) needs hundreds of queued writes on one row for that. So the test runs
// waves of at most WAVE (= the pool size) simultaneous operations: each wave still contends on the
// row lock with every kind mixed in. Promise.allSettled: a failed operation is reported with its code
// and never leaves transactions running while the next step (or the cleanup) starts.
const WAVE = 10;
// Shared helper (scripts/test-waves.ts); rejections keep this file's { ok: false, rejected } shape.
async function inWaves<T extends { ok: boolean }>(tasks: (() => Promise<T>)[]): Promise<(T | { ok: false; rejected: string })[]> {
  const run = await runInWaves(tasks, WAVE);
  console.log(`      (${tasks.length} operations; waves: ${run.waveMs.join(" ms, ")} ms; total ${run.totalMs} ms)`);
  return run.settled.map((s) => (s.status === "fulfilled" ? s.value : { ok: false as const, rejected: describeError(s.reason) }));
}

async function testConcurrency(a: R, users: { owner: { id: string }; kitchen: { id: string } }) {
  console.log("\n== Concurrency: replay reproduces the stored average and stock");
  const oil = await ingredient(a, "Oil", "ML");
  const results = await inWaves(Array.from({ length: 20 }, (_, i) => () =>
    restock(a.id, oil, { quantity: String(100 + i * 7), cost: String(3 + i), note: "", idempotencyKey: key(), userId: users.owner.id })));
  const r20 = await replayMatches(oil);
  check(`20 costed restocks in waves of ${WAVE} simultaneous: all ok`, results.every((r) => r.ok), results.filter((r) => !r.ok).map((r) => JSON.stringify(r)).join(","));
  check(`...replay by (createdAt, id) equals the stored average and onHand; createdAt strictly increasing (${r20.count})`, r20.ok && r20.strictly, r20.detail);

  const kitchen = { status: "ok" as const, role: "KITCHEN", restaurant: { id: a.id }, user: { id: users.kitchen.id } };
  const butter = await ingredient(a, "Butter", "G");
  await restock(a.id, butter, { quantity: "5000", cost: "100", note: "", idempotencyKey: key(), userId: users.owner.id });
  const toast = await dish(a, "ButterToast", 1500);
  await addDishRecipeLine(a.id, toast.id, { ingredientId: butter, quantity: "15" });
  const orders: string[] = [];
  for (let i = 0; i < 6; i++) orders.push(await order(a, [{ id: toast.id, quantity: 1 + (i % 3) }]));
  // Five kinds, interleaved round-robin so EVERY wave mixes restocks, wastes, stocktakes and starts.
  const kinds: (() => Promise<{ ok: boolean }>)[][] = [
    Array.from({ length: 8 }, (_, i) => () => restock(a.id, butter, { quantity: String(200 + i), cost: String(5 + i), note: "", idempotencyKey: key(), userId: users.owner.id })),
    Array.from({ length: 6 }, (_, i) => () => restock(a.id, butter, { quantity: String(50 + i), cost: "", note: "", idempotencyKey: key(), userId: users.owner.id })),
    Array.from({ length: 6 }, (_, i) => () => recordWaste(a.id, butter, { quantity: String(10 + i), note: "", idempotencyKey: key(), userId: users.owner.id })),
    Array.from({ length: 4 }, (_, i) => () => stocktake(a.id, butter, { counted: String(4000 + i * 100), note: "", idempotencyKey: key(), userId: users.owner.id })),
    orders.map((id) => () => advanceOrderAs(kitchen, id, "PENDING")),
  ];
  const ops: (() => Promise<{ ok: boolean }>)[] = [];
  for (let i = 0; ops.length < 30; i++) for (const k of kinds) if (k[i]) ops.push(k[i]);
  if (process.env.TEST_FORCE_FAILURE === "inflight") {
    // Cleanup proof: fail while a wave of transactions is still running (the situation that left rows
    // behind on Nov 27). The cleanup must wait for them and still leave zero rows.
    for (const op of ops.slice(0, WAVE)) void op().catch(() => undefined);
    throw new Error("forced failure with transactions in flight (TEST_FORCE_FAILURE=inflight)");
  }
  const mixed = await inWaves(ops);
  const rm = await replayMatches(butter);
  check(`30 MIXED operations on one ingredient in waves of ${WAVE} simultaneous (8 costed restocks, 6 without cost, 6 wastes, 4 stocktakes, 6 starts): all ok, no deadlock`,
    ops.length === 30 && mixed.every((r) => r.ok), mixed.map((r) => (r.ok ? "ok" : JSON.stringify(r))).join(","));
  check(`...createdAt strictly increasing and replay reproduces the average, onHand and every snapshot (${rm.count} movements)`, rm.ok && rm.strictly, rm.detail);
  return { oil, butter };
}

// ---- 7. Integrity script negative control, backfill ------------------------------------------------

function runScript(script: string, args: string[] = []): { code: number; out: string } {
  try {
    const out = execFileSync(process.execPath, [join(ROOT, "node_modules", "tsx", "dist", "cli.mjs"), "--env-file=.env", script, ...args], { cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    return { code: 0, out };
  } catch (e) {
    const err = e as { status?: number; stdout?: string; stderr?: string };
    return { code: err.status ?? 1, out: `${err.stdout ?? ""}${err.stderr ?? ""}` };
  }
}

async function testIntegrityAndBackfill(a: R, ids: { flour: string; butter: string }) {
  console.log("\n== Integrity check (negative control) and backfill");
  const mine = (out: string) => out.split("\n").filter((l) => l.includes(a.slug));
  const clean = runScript("scripts/check-inventory.ts");
  check("check:inventory: no problem reported for the test restaurant", mine(clean.out).length === 0, mine(clean.out).join(" | "));
  const real = await prisma.ingredient.findUniqueOrThrow({ where: { id: ids.butter }, select: { avgCostMicro: true, name: true } });
  await prisma.ingredient.update({ where: { id: ids.butter }, data: { avgCostMicro: (real.avgCostMicro ?? BigInt(1)) + BigInt(1) } });
  const planted = runScript("scripts/check-inventory.ts");
  check("negative control: a corrupted average makes check:inventory exit non-zero and name the ingredient",
    planted.code !== 0 && mine(planted.out).some((l) => l.includes(real.name) && l.includes("average")), mine(planted.out).join(" | "));
  await prisma.ingredient.update({ where: { id: ids.butter }, data: { avgCostMicro: real.avgCostMicro } });
  check("...restored: no problem for the test restaurant again", mine(runScript("scripts/check-inventory.ts").out).length === 0);

  // Backfill: wipe the averages of this restaurant (as before step 16), then backfill twice.
  const before = await prisma.ingredient.findMany({ where: { restaurantId: a.id }, select: { id: true, avgCostMicro: true }, orderBy: { id: "asc" } });
  const snapshots = await prisma.stockMovement.findMany({ where: { restaurantId: a.id }, select: { id: true, valueCentimes: true, unitCostMicro: true }, orderBy: { id: "asc" } });
  const flags = await prisma.order.findMany({ where: { restaurantId: a.id }, select: { id: true, costComplete: true }, orderBy: { id: "asc" } });
  await prisma.ingredient.updateMany({ where: { restaurantId: a.id }, data: { avgCostMicro: null } });
  const first = runScript("scripts/backfill-costs.ts", ["--restaurant", a.slug]);
  const after = await prisma.ingredient.findMany({ where: { restaurantId: a.id }, select: { id: true, avgCostMicro: true }, orderBy: { id: "asc" } });
  const costed = before.filter((i) => i.avgCostMicro !== null).length;
  check(`backfill computes the expected averages (${costed} costed ingredients restored exactly)`, first.code === 0 && eq(after, before) && first.out.includes(`changed: ${costed}`), first.out.split("\n").slice(0, 3).join(" | "));
  const second = runScript("scripts/backfill-costs.ts", ["--restaurant", a.slug]);
  check("backfill is idempotent: second run changes 0", second.code === 0 && second.out.includes("changed: 0"), second.out.split("\n").slice(0, 3).join(" | "));
  check("backfill never touches snapshots or Order.costComplete",
    eq(await prisma.stockMovement.findMany({ where: { restaurantId: a.id }, select: { id: true, valueCentimes: true, unitCostMicro: true }, orderBy: { id: "asc" } }), snapshots) &&
    eq(await prisma.order.findMany({ where: { restaurantId: a.id }, select: { id: true, costComplete: true }, orderBy: { id: "asc" } }), flags));
  check("backfill output names ingredients and counts only (no URL, no secret)", !/postgres(ql)?:\/\/|password/i.test(first.out));
  const refused = (() => {
    try {
      execFileSync(process.execPath, [join(ROOT, "node_modules", "tsx", "dist", "cli.mjs"), "--env-file=.env", "scripts/backfill-costs.ts", "--dry-run"], { cwd: ROOT, encoding: "utf8", env: { ...process.env, DIRECT_URL: "" }, stdio: ["ignore", "pipe", "pipe"] });
      return false;
    } catch (e) {
      return /pre-flight failed/.test(`${(e as { stdout?: string }).stdout ?? ""}${(e as { stderr?: string }).stderr ?? ""}`);
    }
  })();
  check("backfill refuses to run when the pre-flight fails (DIRECT_URL missing)", refused);
}

// ---- 8. Cross-tenant, owner-only (code), HTTP ----------------------------------------------------------

async function testTenancyAndAccess(w: R, d: R, owner: { id: string }) {
  console.log("\n== Cross-tenant isolation and owner-only access");
  const range = resolveRange("today", await getLocalToday());
  const before = await getCostStats(w.id, range);
  const ing = await ingredient(d, "DExtra", "G");
  await restock(d.id, ing, { quantity: "100", cost: "99", note: "", idempotencyKey: key(), userId: owner.id });
  await recordWaste(d.id, ing, { quantity: "50", note: "", idempotencyKey: key(), userId: owner.id });
  check("activity in restaurant D does not change restaurant W's cost stats", eq(await getCostStats(w.id, range), before));
  check("restaurant W's waste list never contains D's ingredients", (await getCostStats(w.id, range)).wasteTop.every((x) => !x.name.startsWith("DExtra")));
  check("restock with W's restaurant id on D's ingredient -> NOT_FOUND",
    eq(await restock(w.id, ing, { quantity: "1", cost: "1", note: "", idempotencyKey: key(), userId: owner.id }), { ok: false, error: "NOT_FOUND" }));
  const queries = [statsSql.costs(w.id, range.current), statsSql.waste(w.id, range.current), statsSql.wasteTop(w.id, range.current), statsSql.dishLines(w.id, range.current)];
  check("every new cost query is parameterized with the restaurant id (never inlined in the SQL text)",
    queries.every((q) => q.values.includes(w.id) && !q.sql.includes(w.id)));
  const strip = (f: string) => readFileSync(f, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
  const nonOwner = ["app/[locale]/kitchen/[slug]/page.tsx", "app/[locale]/r/[slug]/t/[code]/page.tsx", "lib/place-order.ts", "components/menu-with-cart.tsx"];
  const hits = nonOwner.filter((f) => /avgCost|valueCentimes|unitCostMicro|getCostStats|costComplete|cost-math/.test(strip(f)));
  check("non-owner code (board, public menu, ordering) never reads costs or margins", hits.length === 0, hits.join(", "));
  const stats = readFileSync("app/[locale]/kitchen/[slug]/stats/page.tsx", "utf8");
  check("the stats page (costs included) uses the OWNER-only statsAccess rule before loading data",
    stats.indexOf("statsAccess(staff)") > 0 && stats.indexOf("statsAccess(staff)") < stats.indexOf("getStatsDashboard("));
}

async function testHttp(d: R, users: Record<"owner" | "kitchen" | "waiter", { email: string; password: string }>) {
  const base = process.env.BASE_URL?.replace(/\/+$/, "");
  if (!base) {
    console.log("\nSKIP  pages over HTTP (run through scripts/with-server.ts)");
    return;
  }
  console.log(`\n== Pages over HTTP (${base})`);
  const origin = (process.env.BETTER_AUTH_URL ?? base).replace(/\/+$/, "");
  await prisma.membership.createMany({ data: [
    { userId: (await prisma.user.findFirstOrThrow({ where: { email: users.owner.email } })).id, restaurantId: d.id, role: "OWNER" },
    { userId: (await prisma.user.findFirstOrThrow({ where: { email: users.kitchen.email } })).id, restaurantId: d.id, role: "KITCHEN" },
    { userId: (await prisma.user.findFirstOrThrow({ where: { email: users.waiter.email } })).id, restaurantId: d.id, role: "WAITER" },
  ], skipDuplicates: true });
  const cookies: Record<string, string> = {};
  for (const [i, role] of (["owner", "kitchen", "waiter"] as const).entries()) {
    const r = await fetch(`${base}/api/auth/sign-in/email`, {
      method: "POST",
      headers: { "content-type": "application/json", origin, "x-forwarded-for": `${TEST_IP_PREFIX}${90 + i}` },
      body: JSON.stringify({ email: users[role].email, password: users[role].password }),
    });
    cookies[role] = (r.headers.get("set-cookie") ?? "").split(/,(?=\s*[^;,=\s]+=)/).map((c) => c.split(";")[0].trim()).join("; ");
    check(`${role} signs in`, r.status === 200 && cookies[role].length > 0);
  }
  const get = async (path: string, cookie?: string) => {
    const r = await fetch(`${base}${path}`, { redirect: "manual", headers: cookie ? { cookie } : {} });
    return { status: r.status, body: await r.text() };
  };
  const notFound = (b: string) => /NEXT_HTTP_ERROR_FALLBACK;404/.test(b);
  // Data markers: probe ingredient names and the formatted money values only the owner may see.
  const owned = await get(`/en/kitchen/${d.slug}/stats?range=today`, cookies.owner);
  const markers = [PROBE, "28.00", "222.00"]; // waste names carry PROBE; Pasta estimate 2,800 c and margin 22,200 c
  check("OWNER stats: costs section with the dish estimate (data markers present)",
    owned.status === 200 && owned.body.includes(">Dish profitability (estimate)<") && markers.slice(1).every((m) => owned.body.includes(m)));
  // Rendered text carries invisible bidi isolate marks around interpolated values (lib/bidi.ts): strip them before matching text.
  const noIso = (b: string) => b.replace(/[\u2068\u2069]/g, "");
  const inv = await get(`/en/kitchen/${d.slug}/inventory`, cookies.owner);
  // Rendered text only (the message templates with {placeholders} are in every page's payload).
  check("OWNER inventory: average cost and movement values shown", inv.status === 200 && />Average cost: about [^<{]*\d/.test(noIso(inv.body)) && /value MAD\s[\d.,]+/.test(noIso(inv.body)));
  const editor = await get(`/en/kitchen/${d.slug}/menu`, cookies.owner);
  check("OWNER menu editor: cost per portion and margin shown", editor.status === 200 && /Cost per portion: MAD\s[\d.,]+/.test(noIso(editor.body)) && /margin at MAD\s[\d.,]+: MAD\s[\d.,]+/.test(noIso(editor.body)));
  const table = await prisma.diningTable.findFirstOrThrow({ where: { restaurantId: d.id }, select: { code: true } });
  for (const role of ["kitchen", "waiter", "anonymous"] as const) {
    const cookie = role === "anonymous" ? undefined : cookies[role];
    const pages = [
      await get(`/en/kitchen/${d.slug}/stats?range=today`, cookie),
      await get(`/en/kitchen/${d.slug}/inventory`, cookie),
      await get(`/en/kitchen/${d.slug}/menu`, cookie),
      await get(`/en/kitchen/${d.slug}`, cookie),
      await get(`/en/r/${d.slug}/t/${table.code}`, cookie),
    ];
    const leaks = pages.filter((p) => markers.some((m) => p.body.includes(m)));
    check(`${role}: no cost, margin or average data on stats, inventory, menu editor, board or public menu`, leaks.length === 0, `${leaks.length} page(s)`);
    if (role !== "anonymous") check(`${role}: stats page is a streamed 404`, notFound(pages[0].body));
  }
}

// ---- 9. Performance (EXPLAIN) on about 5,000 orders ------------------------------------------------------

async function testPerformance(owner: { id: string }) {
  console.log("\n== Performance: EXPLAIN on a throwaway restaurant with 5,000 served orders");
  const p = await makeRestaurant("perf");
  const ing = await prisma.ingredient.create({ data: { restaurantId: p.id, name: `PerfIng ${PROBE}`, unitKind: "MASS", displayUnit: "G", avgCostMicro: BigInt(2_000_000) }, select: { id: true } });
  const menu = await prisma.menuItem.create({ data: { name: `PerfDish ${suffix}`, price: 4000, restaurantId: p.id, categoryId: p.categoryId }, select: { id: true } });
  await prisma.recipeLine.create({ data: { menuItemId: menu.id, ingredientId: ing.id, quantity: BigInt(100_000) } });
  const t = await prisma.diningTable.create({ data: { restaurantId: p.id, number: 1, code: generateTableCode() }, select: { id: true } });
  // Anchored to a FIXED local day in the past (never "now minus N hours"), so the data and the range
  // are identical at every time of day: 30 local days ending on PERF_DAY, every order between 10:00
  // and 19:59 local. Local midnights come from the DATABASE's time-zone rules (Africa/Casablanca).
  const PERF_DAY = "2026-11-10";
  const midnights = await prisma.$queryRaw<{ at: Date }[]>`
    SELECT ((${PERF_DAY}::date - g) AT TIME ZONE 'Africa/Casablanca') AS at FROM generate_series(0, 29) AS g ORDER BY g`;
  const at = (dayBack: number, minutes: number) => new Date(midnights[dayBack].at.getTime() + (10 * 60 + minutes) * 60_000);
  const orders = Array.from({ length: 5_000 }, (_, i) => ({ id: `perf-${suffix}-${i}`, restaurantId: p.id, tableId: t.id, status: "SERVED" as const, costComplete: i % 10 !== 0, createdAt: at(i % 30, i % 600), statusChangedAt: at(i % 30, i % 600) }));
  for (let i = 0; i < orders.length; i += 1000) await prisma.order.createMany({ data: orders.slice(i, i + 1000) });
  const items = orders.flatMap((o) => [0, 1].map((j) => ({ orderId: o.id, menuItemId: menu.id, name: "PerfDish", unitPrice: 4000, quantity: 1 + j })));
  for (let i = 0; i < items.length; i += 2000) await prisma.orderItem.createMany({ data: items.slice(i, i + 2000) });
  const moves = orders.map((o, i) => ({ restaurantId: p.id, ingredientId: ing.id, type: "CONSUMPTION" as const, delta: BigInt(-300_000), orderId: o.id, createdById: owner.id, idempotencyKey: `perf-${i}`, createdAt: o.createdAt, valueCentimes: BigInt(600), unitCostMicro: BigInt(2_000_000) }));
  const wastes = Array.from({ length: 300 }, (_, i) => ({ restaurantId: p.id, ingredientId: ing.id, type: "WASTE" as const, delta: BigInt(-1_000), createdById: owner.id, idempotencyKey: `perfw-${i}`, createdAt: at(i % 30, 0), valueCentimes: BigInt(2), unitCostMicro: BigInt(2_000_000) }));
  for (let i = 0; i < moves.length; i += 2000) await prisma.stockMovement.createMany({ data: moves.slice(i, i + 2000) });
  await prisma.stockMovement.createMany({ data: wastes });
  const total = await prisma.stockMovement.aggregate({ where: { ingredientId: ing.id }, _sum: { delta: true } });
  await prisma.ingredient.update({ where: { id: ing.id }, data: { onHand: total._sum.delta ?? BigInt(0) } }); // keep onHand = SUM(delta)
  await prisma.$executeRaw`ANALYZE "StockMovement"`;
  await prisma.$executeRaw`ANALYZE "Order"`;
  await prisma.$executeRaw`ANALYZE "OrderItem"`;
  const range = resolveRange("30d", PERF_DAY);
  for (const [name, q] of [
    ["costs", statsSql.costs(p.id, range.current)],
    ["waste", statsSql.waste(p.id, range.current)],
    ["wasteTop", statsSql.wasteTop(p.id, range.current)],
    ["dishLines", statsSql.dishLines(p.id, range.current)],
  ] as const) {
    const plan = await prisma.$queryRaw<{ "QUERY PLAN": string }[]>`EXPLAIN (ANALYZE, BUFFERS) ${q}`;
    const lines = plan.map((r) => r["QUERY PLAN"]);
    const exec = lines.find((l) => l.startsWith("Execution Time")) ?? "?";
    const indexes = [...new Set(lines.flatMap((l) => [...l.matchAll(/using (\S+)/gi)].map((m) => m[1])))];
    const seq = [...new Set(lines.flatMap((l) => [...l.matchAll(/Seq Scan on "?(\w+)"?/g)].map((m) => m[1])))];
    console.log(`PLAN  ${name}: ${exec}; indexes: ${indexes.join(", ") || "none"}; seq scans: ${seq.join(", ") || "none"}`);
    const ms = Number(/([\d.]+) ms/.exec(exec)?.[1] ?? "NaN");
    check(`${name} runs in under 500 ms on 5,000 orders`, ms < 500, exec);
  }
  const t0 = Date.now();
  const all = await getCostStats(p.id, range);
  console.log(`PLAN  getCostStats round trip: ${Date.now() - t0} ms`);
  check("getCostStats on 5,000 orders: 90 % cost-complete, coverage 0.9, cost of goods 4,500 x 600 c",
    all.current.completeOrders === 4_500 && all.current.coverage === 0.9 && all.current.costOfGoods === 4_500 * 600, JSON.stringify(all.current));
}

// ---- Cleanup with proof -------------------------------------------------------------------------------

async function cleanup() {
  // Shared robust cleanup (scripts/test-cleanup.ts): dependency order, retries while a failed step's
  // transactions finish, throws loudly with the counts if anything is left.
  const left = await purgeTestData(prisma, { restaurantIds, userEmails });
  await prisma.rateLimit.deleteMany({ where: { key: { startsWith: TEST_IP_PREFIX } } });
  const extra = {
    costTestRestaurants: await prisma.restaurant.count({ where: { slug: { startsWith: "cost-test-", endsWith: suffix } } }),
    perfOrders: await prisma.order.count({ where: { id: { startsWith: `perf-${suffix}` } } }),
    rateLimitRows: await prisma.rateLimit.count({ where: { key: { startsWith: TEST_IP_PREFIX } } }),
  };
  console.log("\nRows left by the test:", { ...left, ...extra });
  if (Object.values(extra).some((n) => n !== 0)) {
    failures++;
    console.log('FAIL  cleanup left rows behind');
  }
}

async function main() {
  try {
    startStep("testPure");
    testPure();
    const a = await makeRestaurant("a");
    const owner = await makeUser("OWNER");
    const kitchen = await makeUser("KITCHEN");
    const waiter = await makeUser("WAITER");
    await prisma.membership.createMany({ data: [
      { userId: owner.id, restaurantId: a.id, role: "OWNER" },
      { userId: kitchen.id, restaurantId: a.id, role: "KITCHEN" },
      { userId: waiter.id, restaurantId: a.id, role: "WAITER" },
    ] });
    startStep("testAverageSequence");
    const { flour } = await testAverageSequence(a, owner);
    startStep("testConsumption");
    const c = await testConsumption(a, { owner, kitchen });
    startStep("testPeriodStats");
    await testPeriodStats(a, c);
    startStep("testWasteAndDishes");
    const { w, d } = await testWasteAndDishes(a, owner, c);
    startStep("testConcurrency");
    const { butter } = await testConcurrency(a, { owner, kitchen });
    startStep("testIntegrityAndBackfill");
    await testIntegrityAndBackfill(a, { flour, butter });
    startStep("testTenancyAndAccess");
    await testTenancyAndAccess(w, d, owner);
    startStep("testHttp");
    await testHttp(d, { owner, kitchen, waiter });
    startStep("testPerformance");
    await testPerformance(owner);
  } catch (error) {
    failures++;
    reportFailure("unexpected error", error);
  } finally {
    try {
      await cleanup();
    } catch (error) {
      failures++;
      reportFailure("cleanup error", error);
    }
    await prisma.$disconnect();
  }
  console.log(failures === 0 ? `\nAll ${checks} cost checks passed.` : `\n${failures} of ${checks} check(s) failed.`);
  process.exitCode = failures === 0 ? 0 : 1;
}

main();
