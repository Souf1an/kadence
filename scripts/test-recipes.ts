// Automated test for recipes, automatic stock deduction and stock-based availability
// (inventory step 3). Runs in THROWAWAY restaurants with throwaway accounts and deletes
// everything in `finally` (with proof of zero leftover rows). Exits non-zero on any failure.
//
//   npx tsx --env-file=.env scripts/test-recipes.ts
//   npx tsx scripts/with-server.ts scripts/test-recipes.ts   -> also the HTTP part (needs a build)
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { auth } from "../lib/auth";
import { prisma } from "../lib/prisma";
import { reportFailure, startStep } from "./test-report";
import { interleave, runInWaves } from "./test-waves";
import { ownerFrom } from "../lib/owner";
import { runAsOwner } from "../lib/inventory-run";
import { placeOrder } from "../lib/place-order";
import { generateTableCode } from "../lib/table-code";
import { advanceOrderAs, type AdvanceResult } from "../lib/advance-order-core";
import { consumeForOrder, consumptionKey } from "../lib/stock-consumption";
import { computeStock, loadStockFlags, orderIsShort, orderRequirement, toFlags, type DishRecipe } from "../lib/stock-availability";
import { addIngredient, archiveIngredient, restock, stocktake, unarchiveIngredient } from "../lib/inventory-core";
import { addChoice, addGroup, deleteChoice } from "../lib/menu-options-core";
import { getKpis, getLocalToday } from "../lib/stats-core";
import { resolveRange } from "../lib/stats-range";
import {
  addChoiceRecipeLine,
  addDishRecipeLine,
  MAX_CHOICE_LINES,
  MAX_DISH_LINES,
  removeChoiceRecipeLine,
  removeDishRecipeLine,
  setAutoHideOutOfStock,
  updateChoiceRecipeLine,
  updateDishRecipeLine,
} from "../lib/recipes-core";

let failures = 0;
let checks = 0;
function check(label: string, ok: boolean, detail = "") {
  checks++;
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${!ok && detail ? `  (${detail})` : ""}`);
}
const eq = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const suffix = randomBytes(4).toString("hex");
const key = () => randomBytes(16).toString("hex");
const restaurantIds: string[] = [];
const userEmails: string[] = [];
const TEST_IP_PREFIX = "203.0.113.";
const PROBE = `ingrprobe${suffix}`; // in every ingredient name: must never reach customers
const err = (r: { ok: true } | { ok: false; error: string }) => (r.ok ? "ok" : r.error);
const idOf = (r: { ok: boolean; id?: string }) => {
  if (!r.ok || !r.id) throw new Error(`expected ok with id, got ${JSON.stringify(r)}`);
  return r.id;
};
const res = (r: AdvanceResult) => (r.ok ? "ok" : r.error);

// ---- Helpers -------------------------------------------------------------------------------

type R = { id: string; slug: string; name: string; categoryId: string };
async function makeRestaurant(label: string): Promise<R> {
  const r = await prisma.restaurant.create({
    data: { name: `Recipes Test ${label} ${suffix}`, slug: `rec-test-${label}-${suffix}` },
    select: { id: true, slug: true, name: true },
  });
  restaurantIds.push(r.id);
  const category = await prisma.category.create({ data: { name: `Mains ${suffix}`, restaurantId: r.id } });
  return { ...r, categoryId: category.id };
}

async function makeUser(role: string) {
  const email = `rec-${role.toLowerCase()}-${suffix}@example.invalid`;
  const password = randomBytes(18).toString("base64url");
  userEmails.push(email);
  const u = await auth.api.signUpEmail({ body: { name: `Cook ${role} ${suffix}`, email, password } });
  return { id: u.user.id, email, password, name: `Cook ${role} ${suffix}` };
}

const dish = (r: R, name: string, price = 5000) =>
  prisma.menuItem.create({ data: { name: `${name} ${suffix}`, price, restaurantId: r.id, categoryId: r.categoryId }, select: { id: true, name: true } });

async function ingredient(r: R, name: string, unit: "G" | "KG" | "ML" | "L" | "PC") {
  return idOf(await addIngredient(r.id, { name: `${name} ${PROBE}`, displayUnit: unit, lowStockThreshold: "" }));
}

let tableNumber = 0;
async function order(r: R, items: { id: string; quantity: number; choiceIds?: string[] }[]) {
  const t = await prisma.diningTable.create({ data: { restaurantId: r.id, number: ++tableNumber, code: generateTableCode() }, select: { code: true } });
  const out = await placeOrder({ slug: r.slug, tableCode: t.code, items });
  if (!out.ok) throw new Error(`placeOrder failed: ${out.error}`);
  return out.orderId;
}

type Staff = Parameters<typeof advanceOrderAs>[0];
const staffOf = (r: R, role: string, user: { id: string }): Staff => ({ status: "ok", role, restaurant: { id: r.id }, user: { id: user.id } });

async function onHand(id: string) {
  return Number((await prisma.ingredient.findUniqueOrThrow({ where: { id }, select: { onHand: true } })).onHand);
}
async function consumption(orderId: string) {
  const rows = await prisma.stockMovement.findMany({
    where: { orderId, type: "CONSUMPTION" },
    select: { ingredientId: true, delta: true, createdById: true, idempotencyKey: true },
  });
  return Object.fromEntries(rows.map((m) => [m.ingredientId, Number(m.delta)]));
}
async function invariantHolds() {
  const bad = await prisma.$queryRaw<{ n: bigint }[]>`
    SELECT count(*)::bigint AS n FROM "Ingredient" i
    WHERE i."restaurantId" = ANY(${restaurantIds}::text[])
      AND i."onHand" <> COALESCE((SELECT SUM(m."delta") FROM "StockMovement" m WHERE m."ingredientId" = i."id"), 0)`;
  return Number(bad[0].n) === 0;
}
async function captureLogs<T>(fn: () => Promise<T>): Promise<{ result: T; logs: string }> {
  const out: string[] = [];
  const saved = { error: console.error, warn: console.warn, log: console.log };
  const grab = (...args: unknown[]) => out.push(args.map((a) => (typeof a === "string" ? a : JSON.stringify(a, Object.getOwnPropertyNames(a ?? {})))).join(" "));
  Object.assign(console, { error: grab, warn: grab, log: grab });
  try {
    return { result: await fn(), logs: out.join("\n") };
  } finally {
    Object.assign(console, saved);
  }
}

// ---- 1. Pure availability (table-driven) -------------------------------------------------------

function testPureAvailability() {
  console.log("\n== stock-availability (pure, table-driven)");
  const dishes: DishRecipe[] = [
    { id: "pasta", base: [{ ingredientId: "flour", quantity: 100 }], choices: [
      { id: "spaghetti", extra: [{ ingredientId: "spaghetti", quantity: 80 }] },
      { id: "linguine", extra: [{ ingredientId: "linguine", quantity: 80 }] },
      { id: "extraFlour", extra: [{ ingredientId: "flour", quantity: 50 }] }, // same ingredient as base: summed
      { id: "plain", extra: [] },
    ] },
    { id: "salad", base: [], choices: [] }, // no recipe
    { id: "eggs", base: [{ ingredientId: "egg", quantity: 2000 }], choices: [] },
    { id: "ghost", base: [{ ingredientId: "archived", quantity: 1 }], choices: [] },
  ];
  const cases: [string, Record<string, number>, Record<string, boolean>, Record<string, boolean>][] = [
    ["exactly enough for one portion", { flour: 100, spaghetti: 80, linguine: 80, egg: 2000 },
      { pasta: true, eggs: true }, { spaghetti: true, linguine: true, extraFlour: false, plain: true }],
    ["one unit (0.001) short of the base", { flour: 99, spaghetti: 999, linguine: 999, egg: 2000 },
      { pasta: false }, { spaghetti: false, linguine: false, plain: false }],
    ["shared ingredient: base 100 + choice 50 needs 150", { flour: 150, spaghetti: 80, linguine: 80, egg: 0 },
      { pasta: true, eggs: false }, { extraFlour: true }],
    ["choice-specific shortage (linguine only)", { flour: 500, spaghetti: 80, linguine: 79, egg: 5000 },
      { pasta: true }, { spaghetti: true, linguine: false, plain: true }],
    ["ingredient with no stock (0) and negative stock", { flour: -5, spaghetti: 0, linguine: 80, egg: -1 },
      { pasta: false, eggs: false }, { spaghetti: false }],
  ];
  for (const [label, stock, dishWant, choiceWant] of cases) {
    const flags = toFlags(computeStock(dishes, new Map(Object.entries(stock))));
    const got = [...Object.keys(dishWant).map((k) => flags.dishInStock[k] === dishWant[k]), ...Object.keys(choiceWant).map((k) => flags.choiceInStock[k] === choiceWant[k])];
    check(`availability: ${label}`, got.every(Boolean), JSON.stringify(flags));
  }
  const empty = toFlags(computeStock(dishes, new Map([["unrelated", -1_000_000]])));
  check("dish without a recipe is always in stock; unrelated ingredients never limit", empty.dishInStock.salad === true);
  check("an ingredient missing from the stock map (archived ones cannot be in recipes) counts as none", empty.dishInStock.ghost === false);
  const need = orderRequirement([
    { quantity: 3, base: dishes[0].base, extras: [dishes[0].choices[2].extra] },
    { quantity: 2, base: dishes[0].base, extras: [] },
  ]);
  check("order requirement: 3 x (100 + 50) + 2 x 100 = 650 flour", need.get("flour") === 650, JSON.stringify([...need]));
}

// ---- 2. Recipe CRUD, limits, cross-tenant, archive rule ------------------------------------------------

async function testRecipeCrud(a: R, b: R, owner: { id: string }) {
  console.log("\n== Recipe CRUD, limits, tenancy, archive rule");
  const flour = await ingredient(a, "Flour", "KG");
  const salt = await ingredient(a, "Salt", "G");
  const eggs = await ingredient(a, "Eggs", "PC");
  const bread = await dish(a, "Bread");
  const pasta = await dish(a, "Pasta");
  const group = idOf(await addGroup(a.id, pasta.id, { name: "Shape", required: true, firstChoice: { name: "Penne", priceDelta: "" } }));
  const penne = (await prisma.optionChoice.findFirstOrThrow({ where: { groupId: group }, select: { id: true } })).id;

  const line = idOf(await addDishRecipeLine(a.id, bread.id, { ingredientId: flour, quantity: "0,25" }));
  check("add dish line: '0,25' kg stored as 250,000 thousandths (250 g)", Number((await prisma.recipeLine.findUniqueOrThrow({ where: { id: line } })).quantity) === 250_000);
  check("same ingredient twice in a dish recipe -> RECIPE_DUPLICATE", err(await addDishRecipeLine(a.id, bread.id, { ingredientId: flour, quantity: "1" })) === "RECIPE_DUPLICATE");
  check("quantity 0 -> QUANTITY_INVALID", err(await addDishRecipeLine(a.id, bread.id, { ingredientId: salt, quantity: "0" })) === "QUANTITY_INVALID");
  check("quantity '-1' -> QUANTITY_INVALID", err(await addDishRecipeLine(a.id, bread.id, { ingredientId: salt, quantity: "-1" })) === "QUANTITY_INVALID");
  check("4 decimals in grams -> QUANTITY_TOO_PRECISE", err(await addDishRecipeLine(a.id, bread.id, { ingredientId: salt, quantity: "1,2345" })) === "QUANTITY_TOO_PRECISE");
  check("half a piece is fine (0.5 pc), 0.0005 pc -> QUANTITY_TOO_PRECISE",
    err(await addDishRecipeLine(a.id, bread.id, { ingredientId: eggs, quantity: "0.5" })) === "ok" &&
    err(await addDishRecipeLine(a.id, pasta.id, { ingredientId: eggs, quantity: "0.0005" })) === "QUANTITY_TOO_PRECISE");
  check("more than 1,000,000 g per portion -> QUANTITY_TOO_LARGE", err(await addDishRecipeLine(a.id, bread.id, { ingredientId: salt, quantity: "1000000.001" })) === "QUANTITY_TOO_LARGE");
  check("exactly 1,000,000 g per portion -> accepted (CHECK boundary)", err(await addDishRecipeLine(a.id, bread.id, { ingredientId: salt, quantity: "1000000" })) === "ok");
  check("unknown ingredient id -> NOT_FOUND", err(await addDishRecipeLine(a.id, bread.id, { ingredientId: "nope", quantity: "1" })) === "NOT_FOUND");
  check("updateDishRecipeLine: '0,3' kg -> 300,000", err(await updateDishRecipeLine(a.id, line, { quantity: "0,3" })) === "ok" &&
    Number((await prisma.recipeLine.findUniqueOrThrow({ where: { id: line } })).quantity) === 300_000);
  check("updateDishRecipeLine with too many decimals -> QUANTITY_TOO_PRECISE", err(await updateDishRecipeLine(a.id, line, { quantity: "0.0000001" })) === "QUANTITY_TOO_PRECISE");

  const cl = idOf(await addChoiceRecipeLine(a.id, penne, { ingredientId: salt, quantity: "1" }));
  check("add choice line -> ok", (await prisma.choiceRecipeLine.count({ where: { id: cl } })) === 1);
  check("same ingredient twice in a choice recipe -> RECIPE_DUPLICATE", err(await addChoiceRecipeLine(a.id, penne, { ingredientId: salt, quantity: "2" })) === "RECIPE_DUPLICATE");
  check("updateChoiceRecipeLine -> ok", err(await updateChoiceRecipeLine(a.id, cl, { quantity: "1,5" })) === "ok" &&
    Number((await prisma.choiceRecipeLine.findUniqueOrThrow({ where: { id: cl } })).quantity) === 1_500);

  // Archived ingredient refused; used ingredient cannot be archived.
  const old = await ingredient(a, "Old", "G");
  check("archiving an unused ingredient -> ok", err(await archiveIngredient(a.id, old)) === "ok");
  check("an ARCHIVED ingredient in a recipe -> INGREDIENT_ARCHIVED", err(await addDishRecipeLine(a.id, pasta.id, { ingredientId: old, quantity: "1" })) === "INGREDIENT_ARCHIVED");
  check("archiving an ingredient used in a dish recipe -> INGREDIENT_IN_RECIPES", err(await archiveIngredient(a.id, flour)) === "INGREDIENT_IN_RECIPES");
  const choiceOnly = await ingredient(a, "ChoiceOnly", "G");
  await addChoiceRecipeLine(a.id, penne, { ingredientId: choiceOnly, quantity: "1" });
  check("archiving an ingredient used only in a choice recipe -> INGREDIENT_IN_RECIPES", err(await archiveIngredient(a.id, choiceOnly)) === "INGREDIENT_IN_RECIPES");
  check("...and it is still active", (await prisma.ingredient.findUniqueOrThrow({ where: { id: choiceOnly } })).archivedAt === null);
  const racer = await ingredient(a, "Racer", "G");
  const [arch, add] = await Promise.all([archiveIngredient(a.id, racer), addDishRecipeLine(a.id, pasta.id, { ingredientId: racer, quantity: "1" })]);
  const archived = (await prisma.ingredient.findUniqueOrThrow({ where: { id: racer } })).archivedAt !== null;
  const lines = await prisma.recipeLine.count({ where: { ingredientId: racer } });
  check("archive and add-to-recipe at the same time: never both (archived AND used)",
    (archived && lines === 0 && err(add) === "INGREDIENT_ARCHIVED" && err(arch) === "ok") ||
    (!archived && lines === 1 && err(add) === "ok" && err(arch) === "INGREDIENT_IN_RECIPES"), `${err(arch)} / ${err(add)}`);
  check("remove choice line -> ok, then archive works and unarchive restores",
    err(await removeChoiceRecipeLine(a.id, (await prisma.choiceRecipeLine.findFirstOrThrow({ where: { ingredientId: choiceOnly } })).id)) === "ok" &&
    err(await archiveIngredient(a.id, choiceOnly)) === "ok" && err(await unarchiveIngredient(a.id, choiceOnly)) === "ok");

  // Limits.
  const big = await dish(a, "Big");
  const many: string[] = [];
  for (let i = 0; i < MAX_DISH_LINES + 1; i++) many.push(await ingredient(a, `L${i}`, "G"));
  for (let i = 0; i < MAX_DISH_LINES; i++) await addDishRecipeLine(a.id, big.id, { ingredientId: many[i], quantity: "1" });
  check(`dish recipe: line ${MAX_DISH_LINES + 1} -> RECIPE_LINE_LIMIT`, err(await addDishRecipeLine(a.id, big.id, { ingredientId: many[MAX_DISH_LINES], quantity: "1" })) === "RECIPE_LINE_LIMIT" &&
    (await prisma.recipeLine.count({ where: { menuItemId: big.id } })) === MAX_DISH_LINES);
  const g2 = idOf(await addGroup(a.id, big.id, { name: "Size", required: false, firstChoice: { name: "XL", priceDelta: "" } }));
  const xl = (await prisma.optionChoice.findFirstOrThrow({ where: { groupId: g2 }, select: { id: true } })).id;
  for (let i = 0; i < MAX_CHOICE_LINES; i++) await addChoiceRecipeLine(a.id, xl, { ingredientId: many[i], quantity: "1" });
  check(`choice recipe: line ${MAX_CHOICE_LINES + 1} -> RECIPE_LINE_LIMIT`, err(await addChoiceRecipeLine(a.id, xl, { ingredientId: many[MAX_CHOICE_LINES], quantity: "1" })) === "RECIPE_LINE_LIMIT");
  const burst = await Promise.all([20, 21, 22].map((i) => addChoiceRecipeLine(a.id, xl, { ingredientId: many[i], quantity: "1" })));
  check("limit holds under 3 simultaneous adds at the limit (all RECIPE_LINE_LIMIT)", burst.every((r) => err(r) === "RECIPE_LINE_LIMIT") && (await prisma.choiceRecipeLine.count({ where: { optionChoiceId: xl } })) === MAX_CHOICE_LINES);

  // Cross-tenant: B's dish, choice, ingredient and lines are untouchable from A, and the reverse mix.
  const bIng = await ingredient(b, "BFlour", "G");
  const bDish = await dish(b, "BDish");
  const bGroup = idOf(await addGroup(b.id, bDish.id, { name: "BG", required: true, firstChoice: { name: "BC", priceDelta: "" } }));
  const bChoice = (await prisma.optionChoice.findFirstOrThrow({ where: { groupId: bGroup }, select: { id: true } })).id;
  const bLine = idOf(await addDishRecipeLine(b.id, bDish.id, { ingredientId: bIng, quantity: "5" }));
  const bChoiceLine = idOf(await addChoiceRecipeLine(b.id, bChoice, { ingredientId: bIng, quantity: "5" }));
  const snap = async () => ({
    lines: await prisma.recipeLine.findMany({ where: { menuItemId: bDish.id }, select: { ingredientId: true, quantity: true } }),
    choiceLines: await prisma.choiceRecipeLine.findMany({ where: { optionChoiceId: bChoice }, select: { ingredientId: true, quantity: true } }),
    archived: (await prisma.ingredient.findUniqueOrThrow({ where: { id: bIng } })).archivedAt,
  });
  const before = JSON.stringify(await snap(), (_k, v) => (typeof v === "bigint" ? v.toString() : v));
  const ops: [string, () => Promise<unknown>][] = [
    ["A adds to B's DISH (with A's ingredient)", () => addDishRecipeLine(a.id, bDish.id, { ingredientId: salt, quantity: "1" })],
    ["A adds B's INGREDIENT to A's dish", () => addDishRecipeLine(a.id, bread.id, { ingredientId: bIng, quantity: "1" })],
    ["A adds to B's CHOICE", () => addChoiceRecipeLine(a.id, bChoice, { ingredientId: salt, quantity: "1" })],
    ["A adds B's INGREDIENT to A's choice", () => addChoiceRecipeLine(a.id, penne, { ingredientId: bIng, quantity: "1" })],
    ["B adds A's ingredient to B's dish", () => addDishRecipeLine(b.id, bDish.id, { ingredientId: salt, quantity: "1" })],
    ["A updates B's dish line", () => updateDishRecipeLine(a.id, bLine, { quantity: "9" })],
    ["A removes B's dish line", () => removeDishRecipeLine(a.id, bLine)],
    ["A updates B's choice line", () => updateChoiceRecipeLine(a.id, bChoiceLine, { quantity: "9" })],
    ["A removes B's choice line", () => removeChoiceRecipeLine(a.id, bChoiceLine)],
    ["A archives B's ingredient", () => archiveIngredient(a.id, bIng)],
  ];
  for (const [label, op] of ops) check(`${label} -> NOT_FOUND`, err((await op()) as { ok: true } | { ok: false; error: string }) === "NOT_FOUND");
  check("...and B's recipes and ingredient are unchanged", before === JSON.stringify(await snap(), (_k, v) => (typeof v === "bigint" ? v.toString() : v)));

  // Authorization (owner wrappers): KITCHEN, WAITER, anonymous refused, core never called.
  const ctx = (status: string, role?: string) => ({ status, role, restaurant: { id: a.id }, user: { id: owner.id } });
  for (const [label, staff] of [["anonymous", { status: "anonymous" }], ["not a member", { status: "forbidden" }], ["KITCHEN", ctx("ok", "KITCHEN")], ["WAITER", ctx("ok", "WAITER")]] as const) {
    let called = false;
    const r = await runAsOwner(ownerFrom(staff as { status: string }) as never, async ({ restaurantId }) => {
      called = true;
      return setAutoHideOutOfStock(restaurantId, true);
    });
    check(`${label}: NOT_ALLOWED for recipe/setting actions, core never called`, eq(r, { ok: false, error: "NOT_ALLOWED" }) && !called);
  }
  check("setting still OFF after the refused calls", (await prisma.restaurant.findUniqueOrThrow({ where: { id: a.id } })).autoHideOutOfStock === false);
  const src = readFileSync("lib/recipes.ts", "utf8");
  const actions = [...src.matchAll(/export async function (\w+)\([^)]*\)\s*\{([\s\S]*?)\n\}/g)];
  check(`lib/recipes.ts is "use server" and all ${actions.length} actions go through runAsOwner(await getOwnerContextForWrite(slug), ...)`,
    src.startsWith('"use server";') && actions.length === 7 && actions.every((m) => m[2].includes("runAsOwner(await getOwnerContextForWrite(slug)")), actions.map((m) => m[1]).join(","));
  const adv = readFileSync("lib/advance-order.ts", "utf8");
  check("lib/advance-order.ts passes the write hook's context (getStaffContextForWrite) to advanceOrderAs and revalidates route patterns",
    adv.includes("const staff = await getStaffContextForWrite(slug);") && adv.includes("advanceOrderAs(staff, orderId, from)") && adv.includes('revalidatePath("/[locale]/kitchen/[slug]", "page")') &&
    adv.includes('revalidatePath("/[locale]/kitchen/[slug]/inventory", "page")') && !/revalidatePath\(`/.test(adv));
}

// ---- 3. Consumption math, roles, exactly-once, atomicity, concurrency ---------------------------------

async function testConsumption(a: R, users: Record<"owner" | "kitchen" | "waiter", { id: string }>) {
  console.log("\n== Consumption when preparation starts");
  const kitchen = staffOf(a, "KITCHEN", users.kitchen);
  const waiter = staffOf(a, "WAITER", users.waiter);
  const start = (orderId: string, who: Staff = kitchen) => advanceOrderAs(who, orderId, "PENDING");
  const status = async (orderId: string) => (await prisma.order.findUniqueOrThrow({ where: { id: orderId } })).status;
  const stock = async (...ids: string[]) => Promise.all(ids.map(onHand));
  const fill = async (id: string, qty: string) => restock(a.id, id, { quantity: qty, cost: "", note: "", idempotencyKey: key(), userId: users.owner.id });

  const flour = await ingredient(a, "CFlour", "G");
  const salt = await ingredient(a, "CSalt", "G");
  const spaghettiI = await ingredient(a, "CSpaghetti", "G");
  const linguineI = await ingredient(a, "CLinguine", "G");
  for (const id of [flour, salt, spaghettiI, linguineI]) await fill(id, "100000");

  const toast = await dish(a, "Toast");
  const bolo = await dish(a, "Bolognese");
  const salad = await dish(a, "Salad");
  await addDishRecipeLine(a.id, toast.id, { ingredientId: flour, quantity: "50" });
  await addDishRecipeLine(a.id, bolo.id, { ingredientId: flour, quantity: "100" });
  await addDishRecipeLine(a.id, bolo.id, { ingredientId: salt, quantity: "2" });
  const pastaGroup = idOf(await addGroup(a.id, bolo.id, { name: "Pasta", required: true, firstChoice: { name: "Spaghetti", priceDelta: "" } }));
  const spaghetti = (await prisma.optionChoice.findFirstOrThrow({ where: { groupId: pastaGroup }, select: { id: true } })).id;
  const linguine = idOf(await addChoice(a.id, pastaGroup, { name: "Linguine", priceDelta: "5" }));
  await addChoice(a.id, pastaGroup, { name: "Penne", priceDelta: "" });
  await addChoiceRecipeLine(a.id, spaghetti, { ingredientId: spaghettiI, quantity: "120" });
  await addChoiceRecipeLine(a.id, spaghetti, { ingredientId: salt, quantity: "1" }); // same as base: summed
  await addChoiceRecipeLine(a.id, linguine, { ingredientId: linguineI, quantity: "130" });

  // Roles: WAITER cannot start (no consumption), KITCHEN can.
  const o0 = await order(a, [{ id: toast.id, quantity: 1 }]);
  const before0 = await stock(flour);
  check("WAITER cannot start preparation (PENDING -> PREPARING) -> NOT_ALLOWED", res(await start(o0, waiter)) === "NOT_ALLOWED");
  check("...status still PENDING, no movement, stock unchanged", (await status(o0)) === "PENDING" && eq(await consumption(o0), {}) && eq(await stock(flour), before0));
  check("anonymous / not a member -> NOT_ALLOWED", res(await advanceOrderAs({ status: "anonymous" }, o0, "PENDING")) === "NOT_ALLOWED" && res(await advanceOrderAs({ status: "forbidden" }, o0, "PENDING")) === "NOT_ALLOWED");
  check("KITCHEN starts it -> ok", res(await start(o0)) === "ok" && (await status(o0)) === "PREPARING");
  check("dish base only: Toast x1 deducts 50 g flour", eq(await consumption(o0), { [flour]: -50_000 }) && (await onHand(flour)) === before0[0] - 50_000);
  const mv = await prisma.stockMovement.findFirstOrThrow({ where: { orderId: o0 } });
  check("movement: type CONSUMPTION, negative delta, orderId, createdBy = the cook, key consume:<order>:<ingredient>",
    mv.type === "CONSUMPTION" && Number(mv.delta) < 0 && mv.createdById === users.kitchen.id && mv.idempotencyKey === consumptionKey(o0, flour));
  check("starting it again -> ALREADY_MOVED, nothing deducted twice", res(await start(o0)) === "ALREADY_MOVED" && (await onHand(flour)) === before0[0] - 50_000);
  check("PREPARING -> READY by KITCHEN: ok, no consumption", res(await advanceOrderAs(kitchen, o0, "PREPARING")) === "ok" && eq(await consumption(o0), { [flour]: -50_000 }));
  check("WAITER: READY -> SERVED ok (allowed for waiters), no consumption", res(await advanceOrderAs(waiter, o0, "READY")) === "ok" && Object.keys(await consumption(o0)).length === 1);
  check("WAITER: READY again -> ALREADY_MOVED", res(await advanceOrderAs(waiter, o0, "READY")) === "ALREADY_MOVED");

  // Base + choice, quantity 3, same ingredient summed.
  const o1 = await order(a, [{ id: bolo.id, quantity: 3, choiceIds: [spaghetti] }]);
  await start(o1);
  check("base + one choice, quantity 3: flour 300 g, salt (2+1) x 3 = 9 g, spaghetti 360 g",
    eq(await consumption(o1), { [flour]: -300_000, [salt]: -9_000, [spaghettiI]: -360_000 }), JSON.stringify(await consumption(o1)));

  // Two lines of the same dish with different choices.
  const o2 = await order(a, [{ id: bolo.id, quantity: 1, choiceIds: [spaghetti] }, { id: bolo.id, quantity: 2, choiceIds: [linguine] }]);
  await start(o2);
  check("two lines, different choices: flour 300, salt 2x3+1 = 7, spaghetti 120, linguine 260",
    eq(await consumption(o2), { [flour]: -300_000, [salt]: -7_000, [spaghettiI]: -120_000, [linguineI]: -260_000 }), JSON.stringify(await consumption(o2)));

  // Current recipe at start time.
  const o3 = await order(a, [{ id: toast.id, quantity: 2 }]);
  const toastLine = await prisma.recipeLine.findFirstOrThrow({ where: { menuItemId: toast.id } });
  await updateDishRecipeLine(a.id, toastLine.id, { quantity: "60" });
  await start(o3);
  check("recipe changed after ordering, before starting: the CURRENT recipe is used (2 x 60 g)", eq(await consumption(o3), { [flour]: -120_000 }));

  // Deleted choice and deleted dish deduct nothing for those parts.
  const o4 = await order(a, [{ id: bolo.id, quantity: 1, choiceIds: [linguine] }]);
  await deleteChoice(a.id, linguine);
  const linBefore = await onHand(linguineI);
  await start(o4);
  check("deleted choice (null link): its extras deduct nothing, the base still does", eq(await consumption(o4), { [flour]: -100_000, [salt]: -2_000 }) && (await onHand(linguineI)) === linBefore);
  const doomed = await dish(a, "Doomed");
  await addDishRecipeLine(a.id, doomed.id, { ingredientId: flour, quantity: "10" });
  const o5 = await order(a, [{ id: doomed.id, quantity: 1 }, { id: salad.id, quantity: 1 }]);
  await prisma.menuItem.delete({ where: { id: doomed.id } });
  const fl5 = await onHand(flour);
  check("deleted dish (null link) + dish without recipe: start ok, nothing deducted", res(await start(o5)) === "ok" && eq(await consumption(o5), {}) && (await onHand(flour)) === fl5);

  // Orders started before any recipe existed are never deducted later.
  const late = await dish(a, "Late");
  const o6 = await order(a, [{ id: late.id, quantity: 1 }]);
  await start(o6);
  await addDishRecipeLine(a.id, late.id, { ingredientId: flour, quantity: "10" });
  await advanceOrderAs(kitchen, o6, "PREPARING");
  await advanceOrderAs(waiter, o6, "READY");
  check("started before its recipe existed: later steps deduct nothing", eq(await consumption(o6), {}));
  const pre = await order(a, [{ id: toast.id, quantity: 1 }]);
  await prisma.order.update({ where: { id: pre }, data: { status: "PREPARING", statusChangedAt: new Date() } }); // as if started before this shipped
  await advanceOrderAs(kitchen, pre, "PREPARING");
  check("an order already PREPARING when this shipped is never deducted (no backfill)", eq(await consumption(pre), {}));

  // consumeForOrder itself is idempotent (keys): a repeat inside a new transaction changes nothing.
  const fl = await onHand(flour);
  await prisma.$transaction((tx) => consumeForOrder(tx, a.id, o3, users.kitchen.id));
  check("calling consumeForOrder again for an already-consumed order: no new movement, no change", (await onHand(flour)) === fl &&
    (await prisma.stockMovement.count({ where: { orderId: o3 } })) === 1);

  // 10 simultaneous starts of one order: one deduction.
  const o7 = await order(a, [{ id: bolo.id, quantity: 2, choiceIds: [spaghetti] }]);
  const s7 = await stock(flour, salt, spaghettiI);
  const taps = await Promise.all(Array.from({ length: 10 }, () => start(o7)));
  check("10 simultaneous starts: exactly 1 ok, 9 ALREADY_MOVED", taps.filter((r) => r.ok).length === 1 && taps.filter((r) => res(r) === "ALREADY_MOVED").length === 9, taps.map(res).join(","));
  check("...ONE deduction (flour -200 g, salt -6 g, spaghetti -240 g)",
    eq(await stock(flour, salt, spaghettiI), [s7[0] - 200_000, s7[1] - 6_000, s7[2] - 240_000]) && (await prisma.stockMovement.count({ where: { orderId: o7 } })) === 3);
  check("invariant onHand = SUM(delta) holds", await invariantHolds());

  // Negative stock never blocks the kitchen.
  const empty = await ingredient(a, "Empty", "G");
  const nothing = await dish(a, "Nothing");
  await addDishRecipeLine(a.id, nothing.id, { ingredientId: empty, quantity: "5" });
  const o8 = await order(a, [{ id: nothing.id, quantity: 2 }]);
  check("stock 0: starting an order is NOT blocked; stock goes to -10 g", res(await start(o8)) === "ok" && (await onHand(empty)) === -10_000);

  // Atomicity: a deduction beyond the bounds rolls back the WHOLE start (status and stock).
  const edge = await ingredient(a, "Edge", "G");
  await prisma.$transaction([
    prisma.stockMovement.create({ data: { restaurantId: a.id, ingredientId: edge, type: "STOCKTAKE", delta: BigInt(-999_999_500_000), createdById: users.owner.id, idempotencyKey: key() } }),
    prisma.ingredient.update({ where: { id: edge }, data: { onHand: BigInt(-999_999_500_000) } }), // 500 g inside the -1e12 bound
  ]);
  const edgeDish = await dish(a, "EdgeDish");
  await addDishRecipeLine(a.id, edgeDish.id, { ingredientId: flour, quantity: "1" });
  await addDishRecipeLine(a.id, edgeDish.id, { ingredientId: edge, quantity: "1000" }); // -1e6 thousandths: beyond -1e12
  // Ingredients are processed in id order: flour (older id) is deducted BEFORE edge fails, so
  // "no flour movement afterwards" really proves the rollback of work already done.
  check("precondition: flour is processed before the failing ingredient (id order)", flour < edge, `${flour} vs ${edge}`);
  const o9 = await order(a, [{ id: edgeDish.id, quantity: 1 }]);
  const f9 = await onHand(flour);
  const { result, logs } = await captureLogs(() => start(o9));
  check("deduction beyond the stock bounds -> SERVER_ERROR", res(result) === "SERVER_ERROR");
  check("...status NOT changed (still PENDING), NO movement written (not even flour's), flour unchanged",
    (await status(o9)) === "PENDING" && (await prisma.stockMovement.count({ where: { orderId: o9 } })) === 0 && (await onHand(flour)) === f9);
  check("...the log line has the error name only (no ids, no stock values)", logs.includes("advanceOrder failed") && logs.includes("ConsumptionOutOfRange") && !logs.includes(edge) && !logs.includes(o9), logs);
  await restock(a.id, edge, { quantity: "1000000", cost: "", note: "", idempotencyKey: key(), userId: users.owner.id });
  check("after fixing the stock, the same tap succeeds (safe to repeat)", res(await start(o9)) === "ok" && (await prisma.stockMovement.count({ where: { orderId: o9 } })) === 2);

  // Concurrency: 20 orders sharing two ingredients in different line orders + a stocktake.
  const toastSalt = await dish(a, "ToastSalt");
  await addDishRecipeLine(a.id, toastSalt.id, { ingredientId: salt, quantity: "3" });
  await addDishRecipeLine(a.id, toastSalt.id, { ingredientId: flour, quantity: "7" });
  const twenty: string[] = [];
  for (let i = 0; i < 20; i++) {
    twenty.push(await order(a, i % 2 === 0
      ? [{ id: toast.id, quantity: 1 }, { id: toastSalt.id, quantity: 1 }]
      : [{ id: toastSalt.id, quantity: 2 }, { id: toast.id, quantity: 1 }]));
  }
  // Waves of 10 (scripts/test-waves.ts: every start locks the shared flour and salt rows, and from a home
  // connection 20 at once queued past Prisma's 10 s limit, P2028). The two line orders and the stocktake
  // are interleaved, so the FIRST wave already races both lock orders and the stocktake (deadlock check).
  type Outcome = AdvanceResult | { ok: false; error: "REJECTED" };
  const stocktakeOp = () => stocktake(a.id, flour, { counted: "50000", note: "", idempotencyKey: key(), userId: users.owner.id })
    .then((r) => (r.ok ? { ok: true as const } : { ok: false as const, error: "SERVER_ERROR" as const }));
  type Op = { kind: "lines-A" | "lines-B" | "stocktake"; run: () => Promise<Outcome> };
  const ops = interleave<Op>(
    twenty.filter((_, i) => i % 2 === 0).map((id) => ({ kind: "lines-A", run: () => start(id) })),
    twenty.filter((_, i) => i % 2 === 1).map((id) => ({ kind: "lines-B", run: () => start(id) })),
    [{ kind: "stocktake", run: stocktakeOp }],
  );
  const firstKinds = new Set(ops.slice(0, 10).map((o) => o.kind));
  check("precondition: 21 operations, and the first wave of 10 holds both line orders and the stocktake",
    ops.length === 21 && firstKinds.size === 3, `${ops.length} ops, first wave: ${[...firstKinds].join(",")}`);
  const run = await runInWaves(ops.map((o) => o.run), 10);
  console.log(`      (waves: ${run.waveMs.join(" ms, ")} ms; total ${run.totalMs} ms)`);
  const all: Outcome[] = run.settled.map((s) => (s.status === "fulfilled" ? s.value : { ok: false, error: "REJECTED" }));
  check("20 starts + a stocktake in waves of 10 simultaneous: all succeed (no deadlock, no rejection)", run.errors.length === 0 && all.every((r) => r.ok), all.map((r) => (r.ok ? "ok" : r.error)).join(","));
  const perOrder = await prisma.stockMovement.groupBy({ by: ["orderId", "ingredientId"], where: { orderId: { in: twenty } }, _count: { _all: true } });
  check("...exactly one deduction per order and ingredient (20 orders x flour + salt = 40 movements, none doubled)",
    perOrder.length === 40 && perOrder.every((g) => g._count._all === 1) && (await prisma.order.count({ where: { id: { in: twenty }, status: "PREPARING" } })) === 20,
    `${perOrder.length} groups, max ${Math.max(...perOrder.map((g) => g._count._all))}`);
  const consumed = await prisma.stockMovement.aggregate({ where: { orderId: { in: twenty }, ingredientId: flour }, _sum: { delta: true } });
  check("...flour consumed by the 20 orders = 10 x (60+7) + 10 x (60+14) = 1,410 g", Number(consumed._sum.delta) === -1_410_000, String(consumed._sum.delta));
  check("...and the final balance equals SUM(delta) for every ingredient (invariant)", await invariantHolds());

  return { flour, salt, spaghettiI, linguineI, toast, bolo, spaghetti, pastaGroup, ordersServed: [o0] };
}

// ---- 4. Availability: setting OFF/ON, placeOrder, manual switch independence -------------------------

async function testAvailability(a: R, owner: { id: string }) {
  console.log("\n== Stock availability (setting OFF by default, then ON)");
  const fill = (id: string, qty: string) => restock(a.id, id, { quantity: qty, cost: "", note: "", idempotencyKey: key(), userId: owner.id });
  const cheese = await ingredient(a, "Cheese", "G");
  const tagl = await ingredient(a, "Tagliatelle", "G");
  await fill(cheese, "30");
  const omelette = await dish(a, "Omelette");
  await addDishRecipeLine(a.id, omelette.id, { ingredientId: cheese, quantity: "20" });
  const pasta2 = await dish(a, "Pasta2");
  const g = idOf(await addGroup(a.id, pasta2.id, { name: "Kind", required: true, firstChoice: { name: "Tagliatelle", priceDelta: "" } }));
  const taglChoice = (await prisma.optionChoice.findFirstOrThrow({ where: { groupId: g }, select: { id: true } })).id;
  const fusilli = idOf(await addChoice(a.id, g, { name: "Fusilli", priceDelta: "" }));
  await addChoiceRecipeLine(a.id, taglChoice, { ingredientId: tagl, quantity: "100" }); // tagliatelle stock 0

  const place = async (items: { id: string; quantity: number; choiceIds?: string[] }[]) => {
    const t = await prisma.diningTable.create({ data: { restaurantId: a.id, number: ++tableNumber, code: generateTableCode() }, select: { code: true } });
    const r = await placeOrder({ slug: a.slug, tableCode: t.code, items });
    return { code: r.ok ? "ok" : r.error, json: JSON.stringify(r) };
  };
  check("setting starts OFF", (await prisma.restaurant.findUniqueOrThrow({ where: { id: a.id } })).autoHideOutOfStock === false);
  check("OFF: an order needing more cheese than on hand is still accepted (2 x 20 g > 30 g)", (await place([{ id: omelette.id, quantity: 2 }])).code === "ok");
  check("OFF: a choice with no stock is still accepted", (await place([{ id: pasta2.id, quantity: 1, choiceIds: [taglChoice] }])).code === "ok");

  check("setAutoHideOutOfStock(true) -> ok", err(await setAutoHideOutOfStock(a.id, true)) === "ok");
  const short = await place([{ id: omelette.id, quantity: 2 }]);
  check("ON: short order (2 x 20 g, 30 g on hand) -> ITEMS_UNAVAILABLE", short.code === "ITEMS_UNAVAILABLE");
  check("...the response is EXACTLY { ok: false, error: 'ITEMS_UNAVAILABLE' }: no ingredient, quantity or stock level",
    eq(JSON.parse(short.json), { ok: false, error: "ITEMS_UNAVAILABLE" }) && !short.json.includes(PROBE) && !/\d/.test(short.json), short.json);

  // The two functions public code may call return booleans only.
  const flags = await loadStockFlags(a.id);
  const ingIds = new Set((await prisma.ingredient.findMany({ where: { restaurantId: a.id }, select: { id: true } })).map((i) => i.id));
  const flagKeys = [...Object.keys(flags.dishInStock), ...Object.keys(flags.choiceInStock)];
  const flagValues = [...Object.values(flags.dishInStock), ...Object.values(flags.choiceInStock)];
  check("loadStockFlags: only { dishInStock, choiceInStock } of booleans, keyed by dish/choice ids (no ingredient id, name or number)",
    eq(Object.keys(flags).sort(), ["choiceInStock", "dishInStock"]) && flagValues.length > 0 && flagValues.every((v) => typeof v === "boolean") &&
    flagKeys.every((k) => !ingIds.has(k)) && !JSON.stringify(flags).includes(PROBE) && flags.dishInStock[omelette.id] === true);
  const shortAnswer = await orderIsShort(a.id, [{ menuItemId: omelette.id, choiceIds: [], quantity: 2 }]);
  const fineAnswer = await orderIsShort(a.id, [{ menuItemId: omelette.id, choiceIds: [], quantity: 1 }]);
  check("orderIsShort: a plain boolean (true when short, false when enough)", shortAnswer === true && fineAnswer === false);
  check("ON: one portion (20 g of 30 g) -> accepted", (await place([{ id: omelette.id, quantity: 1 }])).code === "ok");
  const pasta3 = await dish(a, "Pasta3");
  await addDishRecipeLine(a.id, pasta3.id, { ingredientId: cheese, quantity: "20" });
  const combined = await place([{ id: omelette.id, quantity: 1 }, { id: pasta3.id, quantity: 1 }]);
  check("ON: Omelette x1 + Pasta3 x1 (20 + 20 g, 30 g on hand) -> ITEMS_UNAVAILABLE", combined.code === "ITEMS_UNAVAILABLE");
  const choiceShort = await place([{ id: pasta2.id, quantity: 1, choiceIds: [taglChoice] }]);
  check("ON: choice-specific shortage: Tagliatelle (0 g) -> ITEMS_UNAVAILABLE, Fusilli -> ok",
    choiceShort.code === "ITEMS_UNAVAILABLE" && (await place([{ id: pasta2.id, quantity: 1, choiceIds: [fusilli] }])).code === "ok");
  check("...both rejections are the same bare code (no ingredient, quantity or which line)",
    [combined, choiceShort].every((r) => eq(JSON.parse(r.json), { ok: false, error: "ITEMS_UNAVAILABLE" })));
  await fill(cheese, "100");
  check("ON: after a restock the same short order is accepted", (await place([{ id: omelette.id, quantity: 2 }])).code === "ok");

  // Manual switch and stock are independent.
  await prisma.menuItem.update({ where: { id: omelette.id }, data: { isAvailable: false } });
  check("manual sold-out with plenty of stock -> still ITEMS_UNAVAILABLE", (await place([{ id: omelette.id, quantity: 1 }])).code === "ITEMS_UNAVAILABLE");
  await fill(cheese, "1000");
  check("...a restock does not switch it back on (manual switch untouched)", (await prisma.menuItem.findUniqueOrThrow({ where: { id: omelette.id } })).isAvailable === false);
  await prisma.menuItem.update({ where: { id: omelette.id }, data: { isAvailable: true } });
  await prisma.optionChoice.update({ where: { id: fusilli }, data: { isAvailable: false } });
  check("choice: manual switch OFF (Fusilli) + Tagliatelle out of stock -> dish not orderable at all",
    (await place([{ id: pasta2.id, quantity: 1, choiceIds: [fusilli] }])).code === "CHOICE_UNAVAILABLE" &&
    (await place([{ id: pasta2.id, quantity: 1, choiceIds: [taglChoice] }])).code === "ITEMS_UNAVAILABLE");
  check("...stock never changes the manual switches", (await prisma.optionChoice.findUniqueOrThrow({ where: { id: taglChoice } })).isAvailable === true);
  return { omelette, pasta2, taglChoice, fusilli, cheese, pasta3 };
}

// ---- 5. Database: CHECKs, RLS, grants; stats unaffected ----------------------------------------------

async function testDatabase(a: R) {
  console.log("\n== Database: CHECK constraints, RLS, grants; stats");
  const d = await dish(a, "RawDish");
  const ing = await ingredient(a, "RawIng", "G");
  const rejects = async (q: number) => {
    try {
      await prisma.$executeRaw`INSERT INTO "RecipeLine" ("id","menuItemId","ingredientId","quantity") VALUES (${`rec-test-${suffix}-${q}`}, ${d.id}, ${ing}, ${q})`;
      return "accepted";
    } catch (e) {
      return /23514|check constraint/i.test(`${(e as Error).message} ${JSON.stringify((e as { meta?: unknown }).meta ?? {})}`) ? "check" : `other: ${(e as Error).message.slice(0, 60)}`;
    }
  };
  check("direct SQL RecipeLine quantity 0 -> rejected by the CHECK constraint", (await rejects(0)) === "check");
  check("direct SQL RecipeLine quantity 1,000,000,001 -> rejected by the CHECK constraint", (await rejects(1_000_000_001)) === "check");
  check("direct SQL RecipeLine quantity 1,000,000,000 -> accepted (boundary)", (await rejects(1_000_000_000)) === "accepted");
  await prisma.$executeRaw`DELETE FROM "RecipeLine" WHERE "id" LIKE ${`rec-test-${suffix}-%`}`;
  const g = idOf(await addGroup(a.id, d.id, { name: "G", required: false, firstChoice: { name: "C", priceDelta: "" } }));
  const c = (await prisma.optionChoice.findFirstOrThrow({ where: { groupId: g }, select: { id: true } })).id;
  let choiceCheck = "accepted";
  try {
    await prisma.$executeRaw`INSERT INTO "ChoiceRecipeLine" ("id","optionChoiceId","ingredientId","quantity") VALUES (${`rec-test-${suffix}-c`}, ${c}, ${ing}, ${-5})`;
  } catch (e) {
    choiceCheck = /23514|check constraint/i.test(`${(e as Error).message} ${JSON.stringify((e as { meta?: unknown }).meta ?? {})}`) ? "check" : "other";
  }
  check("direct SQL ChoiceRecipeLine quantity -5 -> rejected by the CHECK constraint", choiceCheck === "check");
  const T = ["RecipeLine", "ChoiceRecipeLine"];
  const rls = await prisma.$queryRaw<{ relrowsecurity: boolean }[]>`SELECT relrowsecurity FROM pg_class WHERE relname = ANY(${T}) AND relkind = 'r'`;
  check("RLS enabled on both recipe tables", rls.length === 2 && rls.every((r) => r.relrowsecurity));
  const grants = await prisma.$queryRaw<{ n: number }[]>`
    SELECT count(*)::int AS n FROM information_schema.role_table_grants WHERE table_schema = 'public' AND table_name = ANY(${T}) AND grantee IN ('anon', 'authenticated')`;
  check("no grants to anon or authenticated on the recipe tables", grants[0].n === 0);
  const cons = await prisma.$queryRaw<{ conname: string }[]>`SELECT conname FROM pg_constraint WHERE conname IN ('RecipeLine_quantity_range', 'ChoiceRecipeLine_quantity_range')`;
  check("both CHECK constraints exist", cons.length === 2);

  // Stats: consumption never changes sales.
  await prisma.order.updateMany({ where: { restaurantId: a.id }, data: { status: "SERVED", statusChangedAt: new Date() } });
  const items = await prisma.orderItem.findMany({ where: { order: { restaurantId: a.id } }, select: { unitPrice: true, quantity: true } });
  const k = await getKpis(a.id, resolveRange("today", await getLocalToday()));
  check("stats sales = SUM(unitPrice x quantity), unaffected by stock movements", k.current.sales === items.reduce((s, i) => s + i.unitPrice * i.quantity, 0));
}

// ---- 6. Pages over HTTP (only with BASE_URL, via scripts/with-server.ts) ----------------------------

async function testHttp(a: R, users: Record<"owner" | "kitchen" | "waiter", { email: string; password: string; name: string }>, av: Awaited<ReturnType<typeof testAvailability>>) {
  const base = process.env.BASE_URL?.replace(/\/+$/, "");
  if (!base) {
    console.log("\nSKIP  pages over HTTP (run through scripts/with-server.ts)");
    return;
  }
  console.log(`\n== Pages over HTTP (${base})`);
  const origin = (process.env.BETTER_AUTH_URL ?? base).replace(/\/+$/, "");
  const cookies: Record<string, string> = {};
  for (const [i, role] of (["owner", "kitchen", "waiter"] as const).entries()) {
    const u = users[role];
    const r = await fetch(`${base}/api/auth/sign-in/email`, {
      method: "POST",
      headers: { "content-type": "application/json", origin, "x-forwarded-for": `${TEST_IP_PREFIX}${80 + i}` },
      body: JSON.stringify({ email: u.email, password: u.password }),
    });
    cookies[role] = (r.headers.get("set-cookie") ?? "").split(/,(?=\s*[^;,=\s]+=)/).map((c) => c.split(";")[0].trim()).join("; ");
    check(`${role} signs in`, r.status === 200 && cookies[role].length > 0, `status ${r.status}`);
  }
  const get = async (path: string, cookie?: string) => {
    const r = await fetch(`${base}${path}`, { redirect: "manual", headers: cookie ? { cookie } : {} });
    return { status: r.status, body: await r.text() };
  };
  const notFound = (b: string) => /NEXT_HTTP_ERROR_FALLBACK;404/.test(b);

  await prisma.optionChoice.update({ where: { id: av.fusilli }, data: { isAvailable: true } });
  const shortDish = await dish(a, "ShortDish");
  const none = await ingredient(a, "NoneLeft", "G");
  await addDishRecipeLine(a.id, shortDish.id, { ingredientId: none, quantity: "7,321" }); // 7321 thousandths: a data marker
  const t = await prisma.diningTable.create({ data: { restaurantId: a.id, number: ++tableNumber, code: generateTableCode() }, select: { code: true } });
  const menuPath = `/en/r/${a.slug}/t/${t.code}`;

  await setAutoHideOutOfStock(a.id, false);
  const off = await get(menuPath);
  check("OFF: public menu shows the short dish", off.status === 200 && off.body.includes(shortDish.name));
  await setAutoHideOutOfStock(a.id, true);
  const on = await get(menuPath);
  check("ON: public menu hides the short dish (like sold out), keeps the others", on.status === 200 && !on.body.includes(shortDish.name) && on.body.includes(av.pasta2.name));
  const choiceFlag = new RegExp(`${av.taglChoice}\\\\?"[^}]*?isAvailable\\\\?":false`);
  const fusilliFlag = new RegExp(`${av.fusilli}\\\\?"[^}]*?isAvailable\\\\?":true`);
  check("ON: the out-of-stock choice (Tagliatelle) is sent as unavailable, Fusilli as available", choiceFlag.test(on.body) && fusilliFlag.test(on.body));
  // Data markers only (the layout ships every message namespace, so labels are everywhere):
  // ingredient names carry PROBE; the recipe quantity 7321 and every test stock level are numbers
  // that must not appear; "ingredientId"/"recipeLines" are data field names, not message keys.
  const levels = (await prisma.ingredient.findMany({ where: { restaurantId: a.id }, select: { onHand: true } }))
    .map((i) => String(i.onHand)).filter((v) => v.replace("-", "").length >= 6);
  const hasNumber = (body: string, n: string) => new RegExp(`(^|[^0-9])${n}([^0-9]|$)`).test(body);
  for (const [label, page] of [["OFF", off], ["ON", on]] as const) {
    check(`${label}: public menu has no ingredient name, recipe quantity or stock level (${levels.length} levels probed)`,
      !page.body.includes(PROBE) && !/ingredientId|recipeLines/.test(page.body) && !hasNumber(page.body, "7321") && levels.every((v) => !hasNumber(page.body, v)));
  }

  // Owner editor badge (names are fine there), inventory history and access.
  const editor = await get(`/en/kitchen/${a.slug}/menu`, cookies.owner);
  check("owner menu editor: out-of-stock badge names the short ingredient", editor.status === 200 && editor.body.includes(`Out of stock: NoneLeft ${PROBE}`));
  const inv = await get(`/en/kitchen/${a.slug}/inventory`, cookies.owner);
  check("owner inventory: consumption shown as 'Used in an order' by the cook, usage counts and the setting",
    inv.status === 200 && inv.body.includes(">Used in an order<") && inv.body.includes(users.kitchen.name) && inv.body.includes(">Hidden from customers right now<") && /Dishes: \d+ · Choices: \d+/.test(inv.body));
  for (const role of ["kitchen", "waiter"] as const) {
    const page = await get(`/en/kitchen/${a.slug}/inventory`, cookies[role]);
    check(`${role}: inventory page is a 404 with no movement history (no cook name, no ingredient)`,
      notFound(page.body) && !page.body.includes(users.kitchen.name) && !page.body.includes(PROBE));
    const board = await get(`/en/kitchen/${a.slug}`, cookies[role]);
    check(`${role}: kitchen board has no ingredient data and no movement creator`, board.status === 200 && !board.body.includes(PROBE) && !board.body.includes(users.kitchen.name));
  }
  await setAutoHideOutOfStock(a.id, false);
}

// ---- Cleanup with proof --------------------------------------------------------------------------

async function cleanup() {
  const users = await prisma.user.findMany({ where: { email: { in: userEmails } }, select: { id: true } });
  const userIds = users.map((u) => u.id);
  const dishes = (await prisma.menuItem.findMany({ where: { restaurantId: { in: restaurantIds } }, select: { id: true } })).map((d) => d.id);
  const ingredients = (await prisma.ingredient.findMany({ where: { restaurantId: { in: restaurantIds } }, select: { id: true } })).map((i) => i.id);

  await prisma.stockMovement.deleteMany({ where: { OR: [{ restaurantId: { in: restaurantIds } }, { createdById: { in: userIds } }] } });
  await prisma.orderItem.deleteMany({ where: { order: { restaurantId: { in: restaurantIds } } } });
  await prisma.order.deleteMany({ where: { restaurantId: { in: restaurantIds } } });
  await prisma.diningTable.deleteMany({ where: { restaurantId: { in: restaurantIds } } });
  await prisma.menuItem.deleteMany({ where: { restaurantId: { in: restaurantIds } } }); // recipes and options cascade
  await prisma.ingredient.deleteMany({ where: { restaurantId: { in: restaurantIds } } });
  await prisma.category.deleteMany({ where: { restaurantId: { in: restaurantIds } } });
  await prisma.membership.deleteMany({ where: { restaurantId: { in: restaurantIds } } });
  await prisma.restaurant.deleteMany({ where: { id: { in: restaurantIds } } });
  await prisma.user.deleteMany({ where: { email: { in: userEmails } } });
  await prisma.rateLimit.deleteMany({ where: { key: { startsWith: TEST_IP_PREFIX } } });

  const left = {
    restaurants: await prisma.restaurant.count({ where: { slug: { startsWith: "rec-test-" } } }),
    dishes: await prisma.menuItem.count({ where: { id: { in: dishes } } }),
    recipeLines: await prisma.recipeLine.count({ where: { OR: [{ menuItemId: { in: dishes } }, { ingredientId: { in: ingredients } }, { id: { startsWith: "rec-test-" } }] } }),
    choiceRecipeLines: await prisma.choiceRecipeLine.count({ where: { OR: [{ ingredientId: { in: ingredients } }, { id: { startsWith: "rec-test-" } }] } }),
    ingredients: await prisma.ingredient.count({ where: { id: { in: ingredients } } }),
    movements: await prisma.stockMovement.count({ where: { OR: [{ ingredientId: { in: ingredients } }, { createdById: { in: userIds } }] } }),
    users: await prisma.user.count({ where: { email: { startsWith: "rec-", endsWith: "@example.invalid" } } }),
    sessions: await prisma.session.count({ where: { userId: { in: userIds } } }),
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
    startStep("testPureAvailability");
    testPureAvailability();
    const a = await makeRestaurant("a");
    const b = await makeRestaurant("b");
    const owner = await makeUser("OWNER");
    const kitchen = await makeUser("KITCHEN");
    const waiter = await makeUser("WAITER");
    await prisma.membership.createMany({ data: [
      { userId: owner.id, restaurantId: a.id, role: "OWNER" },
      { userId: kitchen.id, restaurantId: a.id, role: "KITCHEN" },
      { userId: waiter.id, restaurantId: a.id, role: "WAITER" },
    ] });
    startStep("testRecipeCrud");
    await testRecipeCrud(a, b, owner);
    startStep("testConsumption");
    await testConsumption(a, { owner, kitchen, waiter });
    startStep("testAvailability");
    const av = await testAvailability(a, owner);
    startStep("testHttp");
    await testHttp(a, { owner, kitchen, waiter }, av);
    startStep("testDatabase");
    await testDatabase(a);
    check("final invariant over every test ingredient: onHand = SUM(delta)", await invariantHolds());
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
  console.log(failures === 0 ? `\nAll ${checks} recipe checks passed.` : `\n${failures} of ${checks} check(s) failed.`);
  process.exitCode = failures === 0 ? 0 : 1;
}

main();
