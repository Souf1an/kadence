// Automated test for the ingredient stock ledger (inventory step 1). Runs in THROWAWAY
// restaurants (random slugs) with throwaway accounts, asserts exact numbers, and deletes
// everything in `finally` (with proof of zero leftover rows). Exits non-zero on any failure.
//
//   npx tsx --env-file=.env scripts/test-inventory.ts
//   BASE_URL=http://localhost:3100 -> also tests the page over HTTP (needs `next start`)
import { randomBytes } from "node:crypto";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { auth } from "../lib/auth";
import { prisma } from "../lib/prisma";
import { reportFailure, startStep, stepInfo } from "./test-report";
import { runInWaves } from "./test-waves";
import { ownerFrom } from "../lib/owner";
import { runAsOwner } from "../lib/inventory-run";
import {
  addIngredient,
  archiveIngredient,
  countLowStock,
  listInventory,
  MAX_ACTIVE_INGREDIENTS,
  recordWaste,
  restock,
  stocktake,
  unarchiveIngredient,
  updateIngredient,
} from "../lib/inventory-core";
import {
  formatQuantity,
  MAX_QUANTITY,
  ON_HAND_LIMIT,
  parseCost,
  parseQuantity,
  quantityToDecimal,
  type DisplayUnit,
} from "../lib/inventory-units";

let failures = 0;
let checks = 0;
function check(label: string, ok: boolean, detail = "") {
  checks++;
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${!ok && detail ? `  (${detail})` : ""}${ok ? "" : `  [${stepInfo()}]`}`);
}
const eq = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const suffix = randomBytes(4).toString("hex");
const key = () => randomBytes(16).toString("hex");
const restaurantIds: string[] = [];
const userEmails: string[] = [];
const TEST_IP_PREFIX = "203.0.113."; // documentation range, never a real client

// ---- Helpers ---------------------------------------------------------------------------

// Like Promise.all, but waits for EVERY call to finish before reporting a failure, so no
// operation is still writing when the test moves on (or cleans up).
async function settled<T>(calls: Promise<T>[]): Promise<T[]> {
  const results = await Promise.allSettled(calls);
  const failed = results.find((r): r is PromiseRejectedResult => r.status === "rejected");
  if (failed) throw failed.reason;
  return results.map((r) => (r as PromiseFulfilledResult<T>).value);
}

// Bursts larger than the pool run in WAVES of at most WAVE simultaneous operations. Every operation here
// locks the SAME ingredient row, so they run one at a time while each holds one of the pg pool's 10
// connections; from a home connection (about 87 ms per round trip, about 0.4-0.6 s per operation) the
// last of 20 simultaneous operations waited about 7 s for a connection, close to Prisma's 10 s maxWait
// (P2028). Production (Vercel next to the database, about 1-2 ms per round trip) is far from that.
// Each wave still races on the row lock; all waves finish before the first failure is rethrown.
const WAVE = 10;
// Shared helper (scripts/test-waves.ts); as before, all waves settle before the first failure is rethrown.
async function settledWaves<T>(tasks: (() => Promise<T>)[]): Promise<T[]> {
  const run = await runInWaves(tasks, WAVE);
  console.log(`      (${tasks.length} operations; waves: ${run.waveMs.join(" ms, ")} ms; total ${run.totalMs} ms)`);
  if (run.errors.length) throw run.errors[0].error;
  return run.values;
}

async function makeRestaurant(label: string) {
  const r = await prisma.restaurant.create({
    data: { name: `Inventory Test ${label} ${suffix}`, slug: `inv-test-${label}-${suffix}` },
    select: { id: true, slug: true, name: true },
  });
  restaurantIds.push(r.id);
  return r;
}

async function makeUser(role: string) {
  const email = `inv-${role.toLowerCase()}-${suffix}@example.invalid`;
  const password = randomBytes(18).toString("base64url");
  userEmails.push(email);
  const res = await auth.api.signUpEmail({ body: { name: `Inv ${role}`, email, password } });
  return { id: res.user.id, email, password };
}

async function state(restaurantId: string, ingredientId: string) {
  const i = await prisma.ingredient.findFirst({
    where: { id: ingredientId, restaurantId },
    select: { onHand: true, name: true, archivedAt: true, displayUnit: true, unitKind: true, _count: { select: { stockMovements: true } } },
  });
  const sum = await prisma.stockMovement.aggregate({ where: { ingredientId }, _sum: { delta: true } });
  return {
    onHand: Number(i?.onHand ?? NaN),
    sum: Number(sum._sum.delta ?? 0),
    movements: i?._count.stockMovements ?? -1,
    name: i?.name,
    archived: !!i?.archivedAt,
    unit: i?.displayUnit,
    kind: i?.unitKind,
  };
}

async function ingredientId(restaurantId: string, name: string) {
  const r = await addIngredient(restaurantId, { name, displayUnit: "KG", lowStockThreshold: "" });
  if (!r.ok || !r.id) throw new Error(`setup: could not add ${name}: ${JSON.stringify(r)}`);
  return r.id;
}

// ---- 1. Units (pure) ----------------------------------------------------------------------

function testUnits() {
  console.log("\n== Exact unit conversions");
  const cases: [string, DisplayUnit, number | string, { allowZero?: boolean }?][] = [
    ["1,5", "KG", 1_500_000],
    ["1.5", "KG", 1_500_000],
    ["1.500", "KG", 1_500_000], // trailing zeros are not extra precision
    ["٢٫٥", "KG", 2_500_000], // Arabic-Indic digits and the Arabic decimal sign
    ["۳", "G", 3_000], // Eastern Arabic-Indic digit
    ["0.001", "G", 1],
    ["0.0001", "G", "QUANTITY_TOO_PRECISE"],
    ["0.000001", "KG", 1],
    ["0.0000001", "KG", "QUANTITY_TOO_PRECISE"],
    ["250", "ML", 250_000],
    ["1.25", "L", 1_250_000],
    ["0,000001", "L", 1],
    ["2", "PC", 2_000],
    ["0.5", "PC", 500],
    ["0.0005", "PC", "QUANTITY_TOO_PRECISE"],
    ["", "G", "QUANTITY_INVALID"],
    ["-1", "G", "QUANTITY_INVALID"],
    ["1e3", "G", "QUANTITY_INVALID"],
    ["1 000", "G", "QUANTITY_INVALID"],
    ["1.000,5", "G", "QUANTITY_INVALID"],
    ["0", "G", "QUANTITY_INVALID"],
    ["0", "G", 0, { allowZero: true }],
    ["1000000", "G", MAX_QUANTITY],
    ["1000000.001", "G", "QUANTITY_TOO_LARGE"],
    ["1000", "KG", MAX_QUANTITY],
    ["1000.000001", "KG", "QUANTITY_TOO_LARGE"],
    ["99999999999", "G", "QUANTITY_INVALID"],
  ];
  for (const [input, unit, want, opts] of cases) {
    const r = parseQuantity(input, unit, opts);
    const got = r.ok ? r.value : r.error;
    check(`parseQuantity(${JSON.stringify(input)}, ${unit}${opts?.allowZero ? ", allowZero" : ""}) = ${want}`, got === want, String(got));
  }
  const round = [1, 999, 1_000, 1_500_000, 123_456_789, MAX_QUANTITY];
  for (const unit of ["G", "KG", "ML", "L", "PC"] as DisplayUnit[]) {
    const ok = round.every((v) => {
      const p = parseQuantity(quantityToDecimal(v, unit), unit);
      return p.ok && p.value === v;
    });
    check(`round trip value -> text -> value is exact in ${unit}`, ok);
  }
  check('display: 1,500,000 thousandths in KG -> en "1.5", fr "1,5"',
    formatQuantity(1_500_000, "KG", "en") === "1.5" && formatQuantity(1_500_000, "KG", "fr") === "1,5",
    `${formatQuantity(1_500_000, "KG", "en")} | ${formatQuantity(1_500_000, "KG", "fr")}`);
  check('display: -2,500 thousandths in G, signed -> en "-2.5"', formatQuantity(-2_500, "G", "en", true) === "-2.5", formatQuantity(-2_500, "G", "en", true));
  check('display: +2,500 signed -> en "+2.5"', formatQuantity(2_500, "G", "en", true) === "+2.5", formatQuantity(2_500, "G", "en", true));
  check('display: 1 thousandth in G -> "0.001"; in KG -> "0.000001"', formatQuantity(1, "G", "en") === "0.001" && formatQuantity(1, "KG", "en") === "0.000001");
  check("display: the on-hand bound 10^12 thousandths in G is exact", formatQuantity(ON_HAND_LIMIT, "G", "en") === "1,000,000,000", formatQuantity(ON_HAND_LIMIT, "G", "en"));
  check("display in Arabic uses Latin digits", /^[0-9.,\s‏؜]+$/.test(formatQuantity(1_500_000, "KG", "ar")), formatQuantity(1_500_000, "KG", "ar"));
  const costs: [string, number | null | string][] = [["120", 12_000], ["120,5", 12_050], ["120.50", 12_050], ["", null], ["١٢٠", 12_000], ["1.234", "COST_INVALID"], ["9999999.99", 999_999_999], ["10000000", "COST_INVALID"], ["-5", "COST_INVALID"]];
  for (const [input, want] of costs) {
    const r = parseCost(input);
    const got = r.ok ? r.value : r.error;
    check(`parseCost(${JSON.stringify(input)}) = ${want}`, got === want, String(got));
  }
}

// ---- 2. Ledger math, idempotency, kinds, archive, names ------------------------------------------

async function testLedger(a: { id: string }, userId: string) {
  console.log("\n== Restock, waste, stocktake (exact math; negative allowed)");
  const add = await addIngredient(a.id, { name: "Flour", displayUnit: "KG", lowStockThreshold: "2" });
  check("add ingredient Flour (kg, alert at 2 kg)", add.ok && !!add.id);
  const flour = add.ok ? add.id! : "";
  const k1 = key();
  check("restock 10 kg, cost 150", (await restock(a.id, flour, { quantity: "10", cost: "150", note: "Market", idempotencyKey: k1, userId })).ok);
  let s = await state(a.id, flour);
  check("onHand = 10 kg (10,000,000 thousandths)", s.onHand === 10_000_000, String(s.onHand));
  check("same key again: ok and applied once", (await restock(a.id, flour, { quantity: "10", cost: "150", note: "", idempotencyKey: k1, userId })).ok
    && (await state(a.id, flour)).onHand === 10_000_000 && (await state(a.id, flour)).movements === 1);
  check("new key: applies again (+2,5 kg)", (await restock(a.id, flour, { quantity: "2,5", cost: "", note: "", idempotencyKey: key(), userId })).ok
    && (await state(a.id, flour)).onHand === 12_500_000);
  check("waste 13 kg: stock goes negative (-0.5 kg)", (await recordWaste(a.id, flour, { quantity: "13", note: "Mice", idempotencyKey: key(), userId })).ok
    && (await state(a.id, flour)).onHand === -500_000);
  check("stocktake counted 4 kg: onHand 4 kg", (await stocktake(a.id, flour, { counted: "4", note: "", idempotencyKey: key(), userId })).ok
    && (await state(a.id, flour)).onHand === 4_000_000);
  const lastTake = await prisma.stockMovement.findFirst({ where: { ingredientId: flour, type: "STOCKTAKE" }, orderBy: { createdAt: "desc" }, select: { delta: true } });
  check("...the stocktake movement records the difference (+4.5 kg)", Number(lastTake?.delta) === 4_500_000, String(lastTake?.delta));
  check("stocktake counted 0 is allowed", (await stocktake(a.id, flour, { counted: "0", note: "", idempotencyKey: key(), userId })).ok
    && (await state(a.id, flour)).onHand === 0);
  const restockRow = await prisma.stockMovement.findFirst({ where: { ingredientId: flour, idempotencyKey: k1 }, select: { costCentimes: true, note: true, type: true } });
  check("restock stored cost 15,000 centimes and the note", eq(restockRow, { costCentimes: 15_000, note: "Market", type: "RESTOCK" }), JSON.stringify(restockRow));
  check("waste and stocktake never store a cost", (await prisma.stockMovement.count({ where: { ingredientId: flour, type: { not: "RESTOCK" }, costCentimes: { not: null } } })) === 0);
  s = await state(a.id, flour);
  check("invariant after the mixed sequence: onHand = SUM(delta)", s.onHand === s.sum, `${s.onHand} vs ${s.sum}`);
  check("low-stock count includes Flour (0 kg <= 2 kg)", (await countLowStock(a.id)) >= 1);

  console.log("\n== Validation codes");
  check("restock quantity 0 -> QUANTITY_INVALID", eq(await restock(a.id, flour, { quantity: "0", cost: "", note: "", idempotencyKey: key(), userId }), { ok: false, error: "QUANTITY_INVALID" }));
  check("restock 1.0000001 kg -> QUANTITY_TOO_PRECISE", eq(await restock(a.id, flour, { quantity: "1.0000001", cost: "", note: "", idempotencyKey: key(), userId }), { ok: false, error: "QUANTITY_TOO_PRECISE" }));
  check("note of 201 characters -> NOTE_TOO_LONG", eq(await restock(a.id, flour, { quantity: "1", cost: "", note: "x".repeat(201), idempotencyKey: key(), userId }), { ok: false, error: "NOTE_TOO_LONG" }));
  check("bad idempotency key -> KEY_INVALID", eq(await restock(a.id, flour, { quantity: "1", cost: "", note: "", idempotencyKey: "short", userId }), { ok: false, error: "KEY_INVALID" }));
  check("bad cost -> COST_INVALID", eq(await restock(a.id, flour, { quantity: "1", cost: "abc", note: "", idempotencyKey: key(), userId }), { ok: false, error: "COST_INVALID" }));
  check("...and none of the rejected calls changed anything", (await state(a.id, flour)).onHand === 0 && (await state(a.id, flour)).movements === s.movements);
  check("bad unit -> UNIT_INVALID", eq(await addIngredient(a.id, { name: "X", displayUnit: "LB", lowStockThreshold: "" }), { ok: false, error: "UNIT_INVALID" }));
  check("empty name -> NAME_EMPTY; 81 characters -> NAME_TOO_LONG",
    eq(await addIngredient(a.id, { name: "  ", displayUnit: "G", lowStockThreshold: "" }), { ok: false, error: "NAME_EMPTY" })
    && eq(await addIngredient(a.id, { name: "n".repeat(81), displayUnit: "G", lowStockThreshold: "" }), { ok: false, error: "NAME_TOO_LONG" }));

  console.log("\n== Concurrency");
  const before = (await state(a.id, flour)).onHand;
  startStep("burst: 20 restocks on one ingredient, in waves of 10 simultaneous");
  const twenty = await settledWaves(Array.from({ length: 20 }, () => () => restock(a.id, flour, { quantity: "1", cost: "", note: "", idempotencyKey: key(), userId })));
  s = await state(a.id, flour);
  check("20 restocks in waves of 10 simultaneous (distinct keys) all apply: +20 kg", twenty.every((r) => r.ok) && s.onHand === before + 20_000_000, String(s.onHand - before));
  const shared = key();
  startStep("burst: 10 simultaneous submits with the same key");
  const same = await settled(Array.from({ length: 10 }, () => restock(a.id, flour, { quantity: "1", cost: "", note: "", idempotencyKey: shared, userId })));
  const s2 = await state(a.id, flour);
  check("10 simultaneous submits with the SAME key apply exactly once (+1 kg)", same.every((r) => r.ok) && s2.onHand === s.onHand + 1_000_000
    && (await prisma.stockMovement.count({ where: { restaurantId: a.id, idempotencyKey: shared } })) === 1, String(s2.onHand - s.onHand));
  startStep("burst: 2 simultaneous stocktakes");
  const takes = await settled([
    stocktake(a.id, flour, { counted: "3", note: "", idempotencyKey: key(), userId }),
    stocktake(a.id, flour, { counted: "7", note: "", idempotencyKey: key(), userId }),
  ]);
  s = await state(a.id, flour);
  check("2 simultaneous stocktakes: both ok, final stock is one of the counts, invariant intact",
    takes.every((r) => r.ok) && (s.onHand === 3_000_000 || s.onHand === 7_000_000) && s.onHand === s.sum, `${s.onHand} vs ${s.sum}`);
  startStep("burst: 5 restocks + 1 stocktake + 5 wastes, in waves of 10 simultaneous");
  // Same mix as before; restocks and wastes interleaved with the stocktake in the middle, so the first
  // wave (10 of the 11 operations) races every operation kind on the row lock.
  const restockOp = () => restock(a.id, flour, { quantity: "1", cost: "", note: "", idempotencyKey: key(), userId });
  const wasteOp = () => recordWaste(a.id, flour, { quantity: "0.5", note: "", idempotencyKey: key(), userId });
  const stocktakeOp = () => stocktake(a.id, flour, { counted: "50", note: "", idempotencyKey: key(), userId });
  const mixed = await settledWaves([restockOp, wasteOp, restockOp, wasteOp, restockOp, stocktakeOp, wasteOp, restockOp, wasteOp, restockOp, wasteOp]);
  s = await state(a.id, flour);
  check("restocks, wastes and a stocktake in waves of 10 simultaneous: invariant intact", mixed.every((r) => r.ok) && s.onHand === s.sum, `${s.onHand} vs ${s.sum}`);

  console.log("\n== Unit kind, archive, names");
  startStep("testLedger: unit kind, archive, names");
  check("unit kind locked once movements exist: kg -> l refused", eq(await updateIngredient(a.id, flour, { name: "Flour", displayUnit: "L", lowStockThreshold: "" }), { ok: false, error: "UNIT_KIND_LOCKED" }));
  const g = await updateIngredient(a.id, flour, { name: "Flour", displayUnit: "G", lowStockThreshold: "500" });
  s = await state(a.id, flour);
  check("same kind is allowed: kg -> g (stock unchanged in thousandths)", g.ok && s.unit === "G" && s.kind === "MASS" && s.onHand === s.sum);
  const fresh = await ingredientId(a.id, "Milk");
  const toL = await updateIngredient(a.id, fresh, { name: "Milk", displayUnit: "L", lowStockThreshold: "" });
  check("without movements the kind may still change: kg -> l (VOLUME)", toL.ok && (await state(a.id, fresh)).kind === "VOLUME");

  const movementsBefore = (await state(a.id, flour)).movements;
  check("archive Flour", (await archiveIngredient(a.id, flour)).ok && (await state(a.id, flour)).archived);
  check("archive again is harmless", (await archiveIngredient(a.id, flour)).ok);
  check("restock on an archived ingredient -> INGREDIENT_ARCHIVED", eq(await restock(a.id, flour, { quantity: "1", cost: "", note: "", idempotencyKey: key(), userId }), { ok: false, error: "INGREDIENT_ARCHIVED" }));
  check("stocktake on an archived ingredient -> INGREDIENT_ARCHIVED", eq(await stocktake(a.id, flour, { counted: "1", note: "", idempotencyKey: key(), userId }), { ok: false, error: "INGREDIENT_ARCHIVED" }));
  check("archive keeps the full history", (await state(a.id, flour)).movements === movementsBefore);
  check("restore, then restock works again", (await unarchiveIngredient(a.id, flour)).ok
    && (await restock(a.id, flour, { quantity: "1", cost: "", note: "", idempotencyKey: key(), userId })).ok);

  check("names are unique case-insensitively: FLOUR -> NAME_TAKEN", eq(await addIngredient(a.id, { name: "FLOUR", displayUnit: "G", lowStockThreshold: "" }), { ok: false, error: "NAME_TAKEN" }));
  check("rename Milk to ' flour ' -> NAME_TAKEN", eq(await updateIngredient(a.id, fresh, { name: " flour ", displayUnit: "L", lowStockThreshold: "" }), { ok: false, error: "NAME_TAKEN" }));
  startStep("burst: 3 simultaneous adds of the same name");
  const race = await settled([1, 2, 3].map(() => addIngredient(a.id, { name: `Cumin ${suffix}`, displayUnit: "G", lowStockThreshold: "" })));
  check("3 simultaneous adds of the same name: exactly one succeeds, the others NAME_TAKEN",
    race.filter((r) => r.ok).length === 1 && race.filter((r) => !r.ok && r.error === "NAME_TAKEN").length === 2, JSON.stringify(race.map((r) => (r.ok ? "ok" : r.error))));

  console.log("\n== Bounds");
  const big = await ingredientId(a.id, "Bulk");
  check("one movement at the bound: restock 1,000 kg", (await restock(a.id, big, { quantity: "1000", cost: "", note: "", idempotencyKey: key(), userId })).ok
    && (await state(a.id, big)).onHand === MAX_QUANTITY);
  check("one movement above the bound: 1,000.000001 kg -> QUANTITY_TOO_LARGE", eq(await restock(a.id, big, { quantity: "1000.000001", cost: "", note: "", idempotencyKey: key(), userId }), { ok: false, error: "QUANTITY_TOO_LARGE" }));
  // Fixture: bring the balance to 10^12 - 0.5e9 with one recorded movement (invariant kept).
  const nearTop = ON_HAND_LIMIT - 500_000_000;
  await prisma.$transaction([
    prisma.stockMovement.create({ data: { restaurantId: a.id, ingredientId: big, type: "STOCKTAKE", delta: BigInt(nearTop - MAX_QUANTITY), createdById: userId, idempotencyKey: key() } }),
    prisma.ingredient.update({ where: { id: big }, data: { onHand: BigInt(nearTop) } }),
  ]);
  const over = await restock(a.id, big, { quantity: "1000", cost: "", note: "", idempotencyKey: key(), userId });
  s = await state(a.id, big);
  check("restock beyond +10^12 thousandths -> STOCK_OUT_OF_RANGE, nothing applied", eq(over, { ok: false, error: "STOCK_OUT_OF_RANGE" }) && s.onHand === nearTop && s.onHand === s.sum, JSON.stringify(over));
  check("restock up to exactly the bound still works (+500 kg)", (await restock(a.id, big, { quantity: "500", cost: "", note: "", idempotencyKey: key(), userId })).ok
    && (await state(a.id, big)).onHand === ON_HAND_LIMIT);
  const list = await listInventory(a.id);
  let json = "";
  try { json = JSON.stringify(list); } catch { /* BigInt would throw */ }
  check("listInventory returns plain numbers (JSON-safe, no BigInt), largest = 10^12", json.length > 0 && list.find((i) => i.id === big)?.onHand === ON_HAND_LIMIT);
  check("history is capped at 20 movements per ingredient (newest first)", list.every((i) => i.movements.length <= 20)
    && list.find((i) => i.id === flour)!.movements.length === 20 && list.find((i) => i.id === flour)!.movementCount > 20);

  return { flour };
}

// ---- 3. Limit, cross-tenant -------------------------------------------------------------------

async function testLimitAndTenants(a: { id: string }, flour: string, userId: string) {
  console.log("\n== Per-restaurant limit (500 active ingredients)");
  const l = await makeRestaurant("limit");
  await prisma.ingredient.createMany({
    data: Array.from({ length: MAX_ACTIVE_INGREDIENTS }, (_, i) => ({ restaurantId: l.id, name: `Item ${i}`, unitKind: "COUNT" as const, displayUnit: "PC" as const })),
  });
  check("501st active ingredient -> INGREDIENT_LIMIT", eq(await addIngredient(l.id, { name: "One more", displayUnit: "PC", lowStockThreshold: "" }), { ok: false, error: "INGREDIENT_LIMIT" }));
  const first = await prisma.ingredient.findFirstOrThrow({ where: { restaurantId: l.id, name: "Item 0" }, select: { id: true } });
  await archiveIngredient(l.id, first.id);
  check("after archiving one, adding works again", (await addIngredient(l.id, { name: "One more", displayUnit: "PC", lowStockThreshold: "" })).ok);
  check("restoring the archived one now exceeds the limit -> INGREDIENT_LIMIT", eq(await unarchiveIngredient(l.id, first.id), { ok: false, error: "INGREDIENT_LIMIT" }));

  console.log("\n== Cross-tenant isolation (restaurant B's ids used with restaurant A)");
  const b = await makeRestaurant("b");
  const bAdd = await addIngredient(b.id, { name: "Flour", displayUnit: "KG", lowStockThreshold: "" }); // same name in another restaurant is fine
  check("another restaurant may use the same name", bAdd.ok);
  const bId = bAdd.ok ? bAdd.id! : "";
  await restock(b.id, bId, { quantity: "5", cost: "", note: "", idempotencyKey: key(), userId });
  const before = await state(b.id, bId);
  const NF = { ok: false, error: "NOT_FOUND" };
  const ops: [string, () => Promise<unknown>][] = [
    ["updateIngredient", () => updateIngredient(a.id, bId, { name: "Hijacked", displayUnit: "KG", lowStockThreshold: "1" })],
    ["archiveIngredient", () => archiveIngredient(a.id, bId)],
    ["unarchiveIngredient", () => unarchiveIngredient(a.id, bId)],
    ["restock", () => restock(a.id, bId, { quantity: "1", cost: "1", note: "", idempotencyKey: key(), userId })],
    ["recordWaste", () => recordWaste(a.id, bId, { quantity: "1", note: "", idempotencyKey: key(), userId })],
    ["stocktake", () => stocktake(a.id, bId, { counted: "99", note: "", idempotencyKey: key(), userId })],
  ];
  for (const [name, op] of ops) check(`${name} with B's id from A -> NOT_FOUND`, eq(await op(), NF));
  const after = await state(b.id, bId);
  check("...and B's ingredient is unchanged (name, stock, archive, movements)", eq(before, after), `${JSON.stringify(before)} vs ${JSON.stringify(after)}`);
  check("A's list never contains B's ingredient; B's never contains A's",
    !(await listInventory(a.id)).some((i) => i.id === bId) && !(await listInventory(b.id)).some((i) => i.id === flour));
  return b;
}

// ---- 4. Authorization ---------------------------------------------------------------------------

async function testAuthorization(a: { id: string }, flour: string, owner: { id: string }) {
  console.log("\n== Authorization (permission wrapper)");
  const ctx = (status: string, role?: string) => ({ status, role, restaurant: { id: a.id }, user: { id: owner.id } });
  for (const [label, staff] of [["anonymous", { status: "anonymous" }], ["not a member", { status: "forbidden" }], ["KITCHEN", ctx("ok", "KITCHEN")], ["WAITER", ctx("ok", "WAITER")]] as const) {
    const before = await state(a.id, flour);
    let called = false;
    const r = await runAsOwner(ownerFrom(staff as { status: string }) as never, async ({ restaurantId, userId }) => {
      called = true;
      return restock(restaurantId, flour, { quantity: "1", cost: "", note: "", idempotencyKey: key(), userId });
    });
    const after = await state(a.id, flour);
    check(`${label}: NOT_ALLOWED, the core is never called, nothing changes`, eq(r, { ok: false, error: "NOT_ALLOWED" }) && !called && eq(before, after));
  }
  // ownerFrom itself, on the exact shapes getStaffContext returns.
  check("ownerFrom: anonymous, not a member, KITCHEN and WAITER -> null; OWNER -> the context",
    ownerFrom({ status: "anonymous" }) === null && ownerFrom({ status: "forbidden" }) === null &&
    ownerFrom(ctx("ok", "KITCHEN")) === null && ownerFrom(ctx("ok", "WAITER")) === null &&
    ownerFrom(ctx("ok", "OWNER"))?.role === "OWNER");
  // getOwnerContext (needs a request, so checked by source) must be exactly ownerFrom(getStaffContext).
  const staffSrc = readFileSync("lib/staff.ts", "utf8");
  check("getOwnerContext returns ownerFrom(await getStaffContext(slug))",
    /export async function getOwnerContext\(slug: string\) \{\s*return ownerFrom\(await getStaffContext\(slug\)\);\s*\}/.test(staffSrc));
  const ok = await runAsOwner(ownerFrom(ctx("ok", "OWNER")), ({ restaurantId, userId }) =>
    restock(restaurantId, flour, { quantity: "1", cost: "", note: "", idempotencyKey: key(), userId }));
  check("OWNER: allowed", eq(ok, { ok: true }));
  // Every exported server action must start with the owner check.
  const src = readFileSync("lib/inventory.ts", "utf8");
  const actions = [...src.matchAll(/export async function (\w+)\([^)]*\)\s*\{([\s\S]*?)\n\}/g)];
  check(`lib/inventory.ts is "use server" and all ${actions.length} actions go through runAsOwner(await getOwnerContextForWrite(slug), ...)`,
    src.startsWith('"use server";') && actions.length === 7 && actions.every((m) => m[2].includes("runAsOwner(await getOwnerContextForWrite(slug)")),
    actions.map((m) => m[1]).join(","));
}

// ---- 5. Public code never touches inventory ----------------------------------------------------------

function testPublicCode() {
  console.log("\n== Public code paths never select ingredient data");
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const f of readdirSync(dir)) {
      const p = join(dir, f);
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.(ts|tsx)$/.test(f)) files.push(p);
    }
  };
  walk("app/[locale]/r");
  files.push("lib/place-order.ts", "app/[locale]/page.tsx");
  // Since inventory step 3 the public menu and placeOrder may use exactly two BOOLEAN-only calls
  // from lib/stock-availability.ts (loadStockFlags, orderIsShort). Anything else that touches
  // ingredients or movements in their CODE (comments stripped) fails.
  const code = (f: string) => readFileSync(f, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
  const hits = files.filter((f) => /ingredient|stockMovement|inventory|recipe(Line|s-core)|stock-consumption/i.test(code(f)));
  check(`public menu, ordering and home code (${files.length} files) never touch ingredients, recipes or movements`, hits.length === 0, hits.join(", "));
  // EVERY mention of the module must be a plain named import of the allowed names: namespace or
  // default imports, `export ... from`, relative paths, require() or import() all fail.
  const ALLOWED = ["loadStockFlags", "orderIsShort", "StockFlags"];
  const bad: string[] = [];
  let imports = 0;
  for (const f of files) {
    const src = code(f);
    const mentions = (src.match(/stock-availability/g) ?? []).length;
    const named = [...src.matchAll(/^import\s+(type\s+)?\{([^}]*)\}\s+from\s+"@\/lib\/stock-availability";?$/gm)];
    imports += named.length;
    if (named.length !== mentions) bad.push(`${f}: ${mentions - named.length} non-allowlisted reference(s)`);
    for (const m of named) {
      const names = m[2].split(",").map((s) => s.trim().replace(/^type\s+/, "")).filter(Boolean);
      const extra = names.filter((n) => !ALLOWED.includes(n));
      if (extra.length > 0) bad.push(`${f}: imports ${extra.join(", ")}`);
    }
  }
  check(`...and import only loadStockFlags / orderIsShort (booleans) from lib/stock-availability (${imports} import(s))`, bad.length === 0, bad.join("; "));
  const stockSrc = code("lib/stock-availability.ts");
  check("lib/stock-availability.ts never selects ingredient names (allowlist: id, onHand, quantities)", !/name:\s*true/.test(stockSrc));
}

// ---- 6. Page over HTTP (only with BASE_URL) ------------------------------------------------------------

async function testHttp(a: { id: string; slug: string; name: string }, owner: { email: string; password: string }) {
  const base = process.env.BASE_URL?.replace(/\/+$/, "");
  if (!base) {
    console.log("\nSKIP  page over HTTP (set BASE_URL to a running server, for example a local `next start`)");
    return;
  }
  console.log(`\n== The page over HTTP (${base})`);
  const origin = (process.env.BETTER_AUTH_URL ?? base).replace(/\/+$/, "");
  const kitchen = await makeUser("KITCHEN");
  const waiter = await makeUser("WAITER");
  await prisma.membership.createMany({ data: [{ userId: kitchen.id, restaurantId: a.id, role: "KITCHEN" }, { userId: waiter.id, restaurantId: a.id, role: "WAITER" }] });
  const cookies: Record<string, string> = {};
  for (const [i, [role, u]] of ([["OWNER", owner], ["KITCHEN", kitchen], ["WAITER", waiter]] as const).entries()) {
    const res = await fetch(`${base}/api/auth/sign-in/email`, {
      method: "POST",
      headers: { "content-type": "application/json", origin, "x-forwarded-for": `${TEST_IP_PREFIX}${60 + i}` },
      body: JSON.stringify({ email: u.email, password: u.password }),
    });
    cookies[role] = (res.headers.get("set-cookie") ?? "").split(/,(?=\s*[^;,=\s]+=)/).map((c) => c.split(";")[0].trim()).join("; ");
    check(`${role} signs in`, res.status === 200 && cookies[role].length > 0, `status ${res.status}`);
  }
  const get = async (path: string, cookie?: string) => {
    const res = await fetch(`${base}${path}`, { redirect: "manual", headers: cookie ? { cookie } : {} });
    return { status: res.status, body: await res.text(), location: res.headers.get("location") ?? "" };
  };
  const notFound = (b: string) => /NEXT_HTTP_ERROR_FALLBACK;404/.test(b);
  const path = `/en/kitchen/${a.slug}/inventory`;
  const title = ">Stock</h1>"; // the page heading (warm slice 6)
  const owned = await get(path, cookies.OWNER);
  // Rendered text carries invisible bidi isolate marks around interpolated values (lib/bidi.ts): strip them before matching text.
  const noIso = (b: string) => b.replace(/[\u2068\u2069]/g, "");
  check("OWNER: 200 with the Inventory page and Flour listed", owned.status === 200 && noIso(owned.body).includes(title) && owned.body.includes("Flour") && !notFound(owned.body));
  for (const role of ["KITCHEN", "WAITER"] as const) {
    const r = await get(path, cookies[role]);
    check(`${role}: not found, no inventory data`, notFound(r.body) && !noIso(r.body).includes(title) && !r.body.includes("Bulk"));
    const board = await get(`/en/kitchen/${a.slug}`, cookies[role]);
    check(`${role}: kitchen board has no Inventory link`, board.status === 200 && !board.body.includes(`/kitchen/${a.slug}/inventory`));
  }
  // One ingredient below its alert level, so the owner's badge must show.
  await addIngredient(a.id, { name: `Saffron ${suffix}`, displayUnit: "G", lowStockThreshold: "10" });
  const lowNow = await countLowStock(a.id);
  const board = await get(`/en/kitchen/${a.slug}`, cookies.OWNER);
  check(`OWNER: kitchen board links to Inventory with the low-stock badge (${lowNow})`,
    lowNow > 0 && board.body.includes(`/kitchen/${a.slug}/inventory`) && /low on stock/.test(board.body));
  const anon = await get(path);
  const redirected = (anon.status >= 300 && anon.status < 400 && anon.location.includes("/sign-in")) || /__next-page-redirect[^>]*\/sign-in|NEXT_REDIRECT;[^"]*\/sign-in/.test(anon.body);
  check("anonymous: redirected to sign-in, no inventory data", redirected && !noIso(anon.body).includes(title) && !anon.body.includes("Flour"));
}

// ---- Cleanup with proof ---------------------------------------------------------------

async function cleanup() {
  const users = await prisma.user.findMany({ where: { email: { in: userEmails } }, select: { id: true } });
  const userIds = users.map((u) => u.id);
  await prisma.stockMovement.deleteMany({
    where: { OR: [{ restaurantId: { in: restaurantIds } }, { ingredient: { restaurantId: { in: restaurantIds } } }, { createdById: { in: userIds } }] },
  });
  await prisma.ingredient.deleteMany({ where: { restaurantId: { in: restaurantIds } } });
  await prisma.membership.deleteMany({ where: { restaurantId: { in: restaurantIds } } });
  await prisma.restaurant.deleteMany({ where: { id: { in: restaurantIds } } });
  await prisma.user.deleteMany({ where: { email: { in: userEmails } } });
  await prisma.rateLimit.deleteMany({ where: { key: { startsWith: TEST_IP_PREFIX } } });
  const left = {
    restaurants: await prisma.restaurant.count({ where: { slug: { startsWith: "inv-test-" } } }),
    ingredients: await prisma.ingredient.count({ where: { restaurantId: { in: restaurantIds } } }),
    movements: await prisma.stockMovement.count({ where: { OR: [{ restaurantId: { in: restaurantIds } }, { createdById: { in: userIds } }] } }),
    memberships: await prisma.membership.count({ where: { restaurantId: { in: restaurantIds } } }),
    users: await prisma.user.count({ where: { email: { startsWith: "inv-", endsWith: "@example.invalid" } } }),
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
  try {
    startStep("testUnits");
    testUnits();
    const a = await makeRestaurant("a");
    const owner = await makeUser("OWNER");
    await prisma.membership.create({ data: { userId: owner.id, restaurantId: a.id, role: "OWNER" } });
    startStep("testLedger");
    const { flour } = await testLedger(a, owner.id);
    startStep("testLimitAndTenants");
    await testLimitAndTenants(a, flour, owner.id);
    startStep("testAuthorization");
    await testAuthorization(a, flour, owner);
    startStep("testPublicCode");
    testPublicCode();
    startStep("testHttp");
    await testHttp(a, owner);
    const integrity = await prisma.$queryRaw<{ n: bigint }[]>`
      SELECT count(*)::bigint AS n FROM "Ingredient" i
      WHERE i."restaurantId" = ANY(${restaurantIds}::text[])
        AND i."onHand" <> COALESCE((SELECT SUM(m."delta") FROM "StockMovement" m WHERE m."ingredientId" = i."id"), 0)`;
    check("final invariant over every test ingredient: onHand = SUM(delta)", Number(integrity[0].n) === 0, String(integrity[0].n));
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
  console.log(failures === 0 ? `\nAll ${checks} inventory checks passed.` : `\n${failures} of ${checks} check(s) failed.`);
  process.exitCode = failures === 0 ? 0 : 1;
}

main();
