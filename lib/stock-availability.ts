// Stock-based availability (inventory step 3). The first part is PURE (unit-tested): given the
// recipes and an onHand map, decide what is in stock. The loaders at the end read the database.
//
// Rule (no safety margin): a dish or choice is out of stock when ANY ingredient it needs has
// onHand below the quantity needed for ONE portion. A choice needs the dish's base recipe PLUS
// its own extras (the same ingredient in both is summed). Ingredients that appear in no recipe
// never limit anything. Quantities are thousandths of the base unit, as plain numbers.
//
// PRIVACY: customers only ever get BOOLEANS from here. Ingredient names, quantities and stock
// levels must never reach a public page or the order flow's responses.
import { prisma } from "@/lib/prisma";
import { toSafeNumber } from "@/lib/stats-core";

export type RecipeQty = { ingredientId: string; quantity: number };
export type DishRecipe = { id: string; base: RecipeQty[]; choices: { id: string; extra: RecipeQty[] }[] };
export type OnHand = ReadonlyMap<string, number>;

function safe(n: number, label: string) {
  if (!Number.isSafeInteger(n)) throw new Error(`${label} is not a safe integer`);
  return n;
}

// need[ingredient] += quantity x times
export function addNeed(need: Map<string, number>, lines: readonly RecipeQty[], times = 1) {
  for (const l of lines) {
    need.set(l.ingredientId, safe((need.get(l.ingredientId) ?? 0) + l.quantity * times, "requirement"));
  }
  return need;
}

// Ingredient ids whose stock is below what is needed. An ingredient missing from onHand (it
// cannot be: archived ingredients are refused in recipes) counts as having nothing.
export function shortIngredients(need: ReadonlyMap<string, number>, onHand: OnHand): string[] {
  return [...need].filter(([id, qty]) => (onHand.get(id) ?? Number.NEGATIVE_INFINITY) < qty).map(([id]) => id).sort();
}

export type StockDetails = {
  dishShort: Record<string, string[]>; // dish id -> short ingredient ids for ONE portion of the base
  choiceShort: Record<string, string[]>; // choice id -> short ingredient ids for base + this choice
};

export function computeStock(dishes: readonly DishRecipe[], onHand: OnHand): StockDetails {
  const dishShort: Record<string, string[]> = {};
  const choiceShort: Record<string, string[]> = {};
  for (const d of dishes) {
    dishShort[d.id] = shortIngredients(addNeed(new Map(), d.base), onHand);
    for (const c of d.choices) {
      choiceShort[c.id] = shortIngredients(addNeed(addNeed(new Map(), d.base), c.extra), onHand);
    }
  }
  return { dishShort, choiceShort };
}

export type StockFlags = { dishInStock: Record<string, boolean>; choiceInStock: Record<string, boolean> };

// Booleans only (what customers may learn). Anything not listed is in stock.
export function toFlags(details: StockDetails): StockFlags {
  const flags = (r: Record<string, string[]>) => Object.fromEntries(Object.entries(r).map(([id, short]) => [id, short.length === 0]));
  return { dishInStock: flags(details.dishShort), choiceInStock: flags(details.choiceShort) };
}

// A whole order: sum over lines of quantity x (base + chosen choices), per ingredient.
export type OrderNeedLine = { quantity: number; base: readonly RecipeQty[]; extras: readonly (readonly RecipeQty[])[] };

export function orderRequirement(lines: readonly OrderNeedLine[]): Map<string, number> {
  const need = new Map<string, number>();
  for (const l of lines) {
    addNeed(need, l.base, l.quantity);
    for (const e of l.extras) addNeed(need, e, l.quantity);
  }
  return need;
}

// ---- Database loaders -------------------------------------------------------------------------
// Allowlist selects: only ids, quantities and balances (never names) are read here.

async function onHandOf(restaurantId: string, ids: string[]): Promise<Map<string, number>> {
  if (ids.length === 0) return new Map();
  const rows = await prisma.ingredient.findMany({
    where: { id: { in: ids }, restaurantId },
    select: { id: true, onHand: true },
  });
  return new Map(rows.map((r) => [r.id, toSafeNumber(r.onHand, "onHand")]));
}

// Every recipe of a restaurant's dishes and choices, scoped through the dish AND the ingredient.
export async function loadDishRecipes(restaurantId: string): Promise<DishRecipe[]> {
  const [base, extra] = await Promise.all([
    prisma.recipeLine.findMany({
      where: { menuItem: { restaurantId }, ingredient: { restaurantId } },
      select: { menuItemId: true, ingredientId: true, quantity: true },
    }),
    prisma.choiceRecipeLine.findMany({
      where: { optionChoice: { group: { menuItem: { restaurantId } } }, ingredient: { restaurantId } },
      select: { optionChoiceId: true, ingredientId: true, quantity: true, optionChoice: { select: { group: { select: { menuItemId: true } } } } },
    }),
  ]);
  const dishes = new Map<string, DishRecipe>();
  const dish = (id: string) => {
    if (!dishes.has(id)) dishes.set(id, { id, base: [], choices: [] });
    return dishes.get(id)!;
  };
  for (const b of base) dish(b.menuItemId).base.push({ ingredientId: b.ingredientId, quantity: toSafeNumber(b.quantity, "quantity") });
  for (const e of extra) {
    const d = dish(e.optionChoice.group.menuItemId);
    let c = d.choices.find((x) => x.id === e.optionChoiceId);
    if (!c) d.choices.push((c = { id: e.optionChoiceId, extra: [] }));
    c.extra.push({ ingredientId: e.ingredientId, quantity: toSafeNumber(e.quantity, "quantity") });
  }
  return [...dishes.values()];
}

// Owner pages: which ingredient ids are short, per dish and per choice.
export async function loadStockDetails(restaurantId: string): Promise<StockDetails> {
  const dishes = await loadDishRecipes(restaurantId);
  const ids = [...new Set(dishes.flatMap((d) => [...d.base, ...d.choices.flatMap((c) => c.extra)].map((l) => l.ingredientId)))];
  return computeStock(dishes, await onHandOf(restaurantId, ids));
}

// Public menu: booleans only.
export async function loadStockFlags(restaurantId: string): Promise<StockFlags> {
  return toFlags(await loadStockDetails(restaurantId));
}

// placeOrder (only when autoHideOutOfStock is on): is any ingredient short for the WHOLE order?
// Soft check: simultaneous orders may slightly overshoot (accepted; stock may go negative).
export async function orderIsShort(
  restaurantId: string,
  lines: readonly { menuItemId: string; choiceIds: readonly string[]; quantity: number }[],
): Promise<boolean> {
  const dishIds = [...new Set(lines.map((l) => l.menuItemId))];
  const choiceIds = [...new Set(lines.flatMap((l) => l.choiceIds))];
  const [base, extra] = await Promise.all([
    prisma.recipeLine.findMany({
      where: { menuItemId: { in: dishIds }, menuItem: { restaurantId }, ingredient: { restaurantId } },
      select: { menuItemId: true, ingredientId: true, quantity: true },
    }),
    choiceIds.length === 0
      ? Promise.resolve([])
      : prisma.choiceRecipeLine.findMany({
          where: { optionChoiceId: { in: choiceIds }, optionChoice: { group: { menuItem: { restaurantId } } }, ingredient: { restaurantId } },
          select: { optionChoiceId: true, ingredientId: true, quantity: true },
        }),
  ]);
  const toQty = (r: { ingredientId: string; quantity: bigint }) => ({ ingredientId: r.ingredientId, quantity: toSafeNumber(r.quantity, "quantity") });
  const need = orderRequirement(lines.map((l) => ({
    quantity: l.quantity,
    base: base.filter((b) => b.menuItemId === l.menuItemId).map(toQty),
    extras: l.choiceIds.map((id) => extra.filter((e) => e.optionChoiceId === id).map(toQty)),
  })));
  if (need.size === 0) return false;
  return shortIngredients(need, await onHandOf(restaurantId, [...need.keys()])).length > 0;
}
