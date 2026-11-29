// Recipes (inventory step 3): what one portion of a dish uses (base recipe) and what each option
// choice adds (extra ingredients). Database layer, NOT "use server": lib/recipes.ts wraps every
// function behind getOwnerContext. Each function takes the OWNER's restaurantId; the recipe
// tables have no restaurantId column, so the dish/choice AND the ingredient are both checked to
// belong to that restaurant (anything else is NOT_FOUND, revealing nothing).
//
// Quantities: typed in the ingredient's display unit, parsed by lib/inventory-units.ts (positive,
// unit precision, at most 1,000,000 base units), stored in thousandths of the base unit per
// portion; a CHECK constraint enforces the same range in the database.
//
// Locking: the dish (or choice) row, then the ingredient row (FOR UPDATE), so line limits and
// duplicates are exact, and an archive of the same ingredient (which also locks it) cannot slip
// in between. No other code path locks an ingredient before a dish or choice.
import { Prisma } from "@/app/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { parseQuantity, type DisplayUnit, type QuantityError } from "@/lib/inventory-units";
import { boundIdleInTransaction } from "@/lib/tx-idle";
import { gateRestaurant, knownDemo, type CoreOpts } from "@/lib/restaurant-lock";

export const MAX_DISH_LINES = 30;
export const MAX_CHOICE_LINES = 10;

export type RecipeError = QuantityError | "NOT_FOUND" | "INGREDIENT_ARCHIVED" | "RECIPE_DUPLICATE" | "RECIPE_LINE_LIMIT";
export type RecipeResult = { ok: true; id?: string } | { ok: false; error: RecipeError };
export type LineInput = { ingredientId: unknown; quantity: unknown };

type Tx = Prisma.TransactionClient;
const TX = { maxWait: 10_000, timeout: 10_000 } as const;
const fail = (error: RecipeError): RecipeResult => ({ ok: false, error });

function isUniqueViolation(e: unknown) {
  return e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002";
}

async function lockDish(tx: Tx, restaurantId: string, menuItemId: string) {
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT "id" FROM "MenuItem" WHERE "id" = ${menuItemId} AND "restaurantId" = ${restaurantId} FOR UPDATE`;
  return rows.length === 1;
}

async function lockChoice(tx: Tx, restaurantId: string, choiceId: string) {
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT c."id" FROM "OptionChoice" c
    JOIN "OptionGroup" g ON g."id" = c."groupId"
    JOIN "MenuItem" m ON m."id" = g."menuItemId"
    WHERE c."id" = ${choiceId} AND m."restaurantId" = ${restaurantId}
    FOR UPDATE OF c`;
  return rows.length === 1;
}

async function lockIngredient(tx: Tx, restaurantId: string, ingredientId: string) {
  const rows = await tx.$queryRaw<{ displayUnit: DisplayUnit; archivedAt: Date | null }[]>`
    SELECT "displayUnit", "archivedAt" FROM "Ingredient"
    WHERE "id" = ${ingredientId} AND "restaurantId" = ${restaurantId} FOR UPDATE`;
  return rows[0] ?? null;
}

// Shared by dish and choice recipes: validate the ingredient and the quantity under locks.
async function checkedQuantity(tx: Tx, restaurantId: string, input: LineInput): Promise<{ ok: true; ingredientId: string; quantity: bigint } | { ok: false; error: RecipeError }> {
  if (typeof input.ingredientId !== "string" || input.ingredientId === "") return { ok: false, error: "NOT_FOUND" };
  const ing = await lockIngredient(tx, restaurantId, input.ingredientId);
  if (!ing) return { ok: false, error: "NOT_FOUND" };
  if (ing.archivedAt) return { ok: false, error: "INGREDIENT_ARCHIVED" };
  const q = parseQuantity(String(input.quantity ?? ""), ing.displayUnit);
  if (!q.ok) return q;
  return { ok: true, ingredientId: input.ingredientId, quantity: BigInt(q.value) };
}

// ---- Dish (base) recipe ----------------------------------------------------------------------

export async function addDishRecipeLine(restaurantId: string, menuItemId: string, input: LineInput, opts?: CoreOpts): Promise<RecipeResult> {
  try {
    const demo = await knownDemo(restaurantId, opts?.demo); // no extra read when the caller knows
    return await prisma.$transaction(async (tx) => {
      await boundIdleInTransaction(tx); // lib/tx-idle.ts
      await gateRestaurant(tx, restaurantId, "share", demo); // FIRST row lock (lib/restaurant-lock.ts); nothing unless a demo
      if (!(await lockDish(tx, restaurantId, menuItemId))) return fail("NOT_FOUND");
      const q = await checkedQuantity(tx, restaurantId, input);
      if (!q.ok) return fail(q.error);
      if ((await tx.recipeLine.count({ where: { menuItemId, ingredientId: q.ingredientId } })) > 0) return fail("RECIPE_DUPLICATE");
      if ((await tx.recipeLine.count({ where: { menuItemId } })) >= MAX_DISH_LINES) return fail("RECIPE_LINE_LIMIT");
      const line = await tx.recipeLine.create({ data: { menuItemId, ingredientId: q.ingredientId, quantity: q.quantity }, select: { id: true } });
      return { ok: true as const, id: line.id };
    }, TX);
  } catch (e) {
    if (isUniqueViolation(e)) return fail("RECIPE_DUPLICATE");
    throw e;
  }
}

export async function updateDishRecipeLine(restaurantId: string, lineId: string, input: { quantity: unknown }): Promise<RecipeResult> {
  const line = await prisma.recipeLine.findFirst({
    where: { id: lineId, menuItem: { restaurantId }, ingredient: { restaurantId } },
    select: { ingredient: { select: { displayUnit: true } } },
  });
  if (!line) return fail("NOT_FOUND");
  const q = parseQuantity(String(input.quantity ?? ""), line.ingredient.displayUnit);
  if (!q.ok) return fail(q.error);
  const r = await prisma.recipeLine.updateMany({ where: { id: lineId, menuItem: { restaurantId } }, data: { quantity: BigInt(q.value) } });
  return r.count === 1 ? { ok: true } : fail("NOT_FOUND");
}

export async function removeDishRecipeLine(restaurantId: string, lineId: string): Promise<RecipeResult> {
  const r = await prisma.recipeLine.deleteMany({ where: { id: lineId, menuItem: { restaurantId } } });
  return r.count === 1 ? { ok: true } : fail("NOT_FOUND");
}

// ---- Choice (extra) recipe -------------------------------------------------------------------

const choiceScope = (restaurantId: string) => ({ group: { menuItem: { restaurantId } } });

export async function addChoiceRecipeLine(restaurantId: string, optionChoiceId: string, input: LineInput, opts?: CoreOpts): Promise<RecipeResult> {
  try {
    const demo = await knownDemo(restaurantId, opts?.demo); // no extra read when the caller knows
    return await prisma.$transaction(async (tx) => {
      await boundIdleInTransaction(tx); // lib/tx-idle.ts
      await gateRestaurant(tx, restaurantId, "share", demo); // FIRST row lock (lib/restaurant-lock.ts); nothing unless a demo
      if (!(await lockChoice(tx, restaurantId, optionChoiceId))) return fail("NOT_FOUND");
      const q = await checkedQuantity(tx, restaurantId, input);
      if (!q.ok) return fail(q.error);
      if ((await tx.choiceRecipeLine.count({ where: { optionChoiceId, ingredientId: q.ingredientId } })) > 0) return fail("RECIPE_DUPLICATE");
      if ((await tx.choiceRecipeLine.count({ where: { optionChoiceId } })) >= MAX_CHOICE_LINES) return fail("RECIPE_LINE_LIMIT");
      const line = await tx.choiceRecipeLine.create({ data: { optionChoiceId, ingredientId: q.ingredientId, quantity: q.quantity }, select: { id: true } });
      return { ok: true as const, id: line.id };
    }, TX);
  } catch (e) {
    if (isUniqueViolation(e)) return fail("RECIPE_DUPLICATE");
    throw e;
  }
}

export async function updateChoiceRecipeLine(restaurantId: string, lineId: string, input: { quantity: unknown }): Promise<RecipeResult> {
  const line = await prisma.choiceRecipeLine.findFirst({
    where: { id: lineId, optionChoice: choiceScope(restaurantId), ingredient: { restaurantId } },
    select: { ingredient: { select: { displayUnit: true } } },
  });
  if (!line) return fail("NOT_FOUND");
  const q = parseQuantity(String(input.quantity ?? ""), line.ingredient.displayUnit);
  if (!q.ok) return fail(q.error);
  const r = await prisma.choiceRecipeLine.updateMany({ where: { id: lineId, optionChoice: choiceScope(restaurantId) }, data: { quantity: BigInt(q.value) } });
  return r.count === 1 ? { ok: true } : fail("NOT_FOUND");
}

export async function removeChoiceRecipeLine(restaurantId: string, lineId: string): Promise<RecipeResult> {
  const r = await prisma.choiceRecipeLine.deleteMany({ where: { id: lineId, optionChoice: choiceScope(restaurantId) } });
  return r.count === 1 ? { ok: true } : fail("NOT_FOUND");
}

// ---- Setting ------------------------------------------------------------------------------------

// Hide dishes/choices whose ingredients are short (public menu and placeOrder). Starts OFF.
// Deduction happens whatever this says.
export async function setAutoHideOutOfStock(restaurantId: string, enabled: boolean): Promise<RecipeResult> {
  const r = await prisma.restaurant.updateMany({ where: { id: restaurantId }, data: { autoHideOutOfStock: enabled === true } });
  return r.count === 1 ? { ok: true } : fail("NOT_FOUND");
}
