// Inventory (ingredient stock ledger), database layer. NOT "use server": these functions trust
// the restaurantId and userId they are given, so only call them after the OWNER check
// (lib/inventory.ts -> runAsOwner). Every query is scoped by restaurantId. Errors are codes.
//
// Ledger rules:
// - Every change of stock is a StockMovement (RESTOCK, WASTE, STOCKTAKE; later CONSUMPTION and
//   REVERSAL). Ingredient.onHand is a cached balance and must always equal SUM(delta)
//   (scripts/check-inventory.ts verifies it). Stock may go negative.
// - Each movement and its onHand change happen in ONE transaction.
// - Idempotency: the movement is inserted first with INSERT ... ON CONFLICT DO NOTHING on the
//   UNIQUE (restaurantId, idempotencyKey) index. Nothing inserted = this submission was already
//   applied: return ok and change nothing. No read-then-write check.
// - Every movement (restock, waste, stocktake, and consumption in lib/stock-consumption.ts) first
//   locks the Ingredient row (SELECT ... FOR UPDATE) and gets its createdAt INSIDE that lock
//   (lib/stock-lock.ts), so movements replay in exactly the order they were applied.
// - Costs (step 16, lib/cost-math.ts): a costed restock updates the weighted average
//   (avgCostMicro); waste stores a snapshot (valueCentimes + unitCostMicro) at the average in force,
//   or NULL when unknown. Stocktake never touches costs.
// - Quantities are BigInt in the database (thousandths can exceed int4); every value leaving
//   this module is converted with toSafeNumber, so no BigInt reaches React or JSON.
import { Prisma } from "@/app/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { toSafeNumber } from "@/lib/stats-core";
import { avgCentimesPer, CostOutOfRange, restockAverage, snapshotValue } from "@/lib/cost-math";
import { lockIngredient, nextMovementTime } from "@/lib/stock-lock";
import { boundIdleInTransaction } from "@/lib/tx-idle";
import { gateRestaurant, knownDemo, type CoreOpts } from "@/lib/restaurant-lock";
import { capsFor, countManualMovements, NORMAL_CAPS } from "@/lib/size-caps";
import {
  isDisplayUnit,
  MAX_QUANTITY,
  ON_HAND_LIMIT,
  parseCost,
  parseQuantity,
  UNIT_KIND_OF,
  type DisplayUnit,
  type QuantityError,
  type UnitKind,
} from "@/lib/inventory-units";

export const MAX_ACTIVE_INGREDIENTS = NORMAL_CAPS.activeIngredients; // 500 (lib/size-caps.ts)
export const MAX_NAME = 80;
export const MAX_NOTE = 200;
export const HISTORY_LIMIT = 20;
// Base units (g, ml, piece) in one display unit, for showing an average per kg or per litre.
export const BASE_UNITS_PER_DISPLAY: Record<DisplayUnit, number> = { G: 1, KG: 1000, ML: 1, L: 1000, PC: 1 };

export type InventoryError =
  | QuantityError
  | "NAME_EMPTY"
  | "NAME_TOO_LONG"
  | "NAME_TAKEN"
  | "UNIT_INVALID"
  | "UNIT_KIND_LOCKED"
  | "COST_INVALID"
  | "NOTE_TOO_LONG"
  | "KEY_INVALID"
  | "INGREDIENT_LIMIT"
  | "INGREDIENT_ARCHIVED"
  | "STOCK_OUT_OF_RANGE"
  | "INGREDIENT_IN_RECIPES"
  | "MOVEMENT_LIMIT"
  | "NOT_FOUND";

export type InventoryResult = { ok: true; id?: string } | { ok: false; error: InventoryError };

const fail = (error: InventoryError): InventoryResult => ({ ok: false, error });
const NAME_INDEX = "Ingredient_restaurantId_lower_name_key";

// A violation of the hand-written lower(name) index. Prisma 7 + pg adapter put the index name
// at meta.driverAdapterError.cause.constraint.index (same as in lib/tables-core.ts).
function isNameConflict(e: unknown): boolean {
  if (!(e instanceof Prisma.PrismaClientKnownRequestError) || e.code !== "P2002") return false;
  const meta = e.meta as { driverAdapterError?: { cause?: { constraint?: { index?: string } } } } | undefined;
  return `${meta?.driverAdapterError?.cause?.constraint?.index ?? ""} ${e.message}`.includes(NAME_INDEX);
}

// Interactive transactions: wait up to 10 s for a pooled connection and allow 10 s to run.
// Prisma's default maxWait (2 s) failed with P2028 under a burst of 20 parallel restocks while
// a server shared the same pool (seen in test-inventory, Nov 25, 2026).
const TX = { maxWait: 10_000, timeout: 10_000 } as const;

// Thrown inside a transaction to roll it back with a result code.
class Abort extends Error {
  constructor(readonly code: InventoryError) {
    super(code);
  }
}

// ---- Validation --------------------------------------------------------------------------

function cleanName(raw: unknown): { ok: true; name: string } | { ok: false; error: InventoryError } {
  const name = String(raw ?? "").trim().replace(/\s+/g, " ");
  if (!name) return { ok: false, error: "NAME_EMPTY" };
  if (name.length > MAX_NAME) return { ok: false, error: "NAME_TOO_LONG" };
  return { ok: true, name };
}

function cleanNote(raw: unknown): { ok: true; note: string | null } | { ok: false; error: InventoryError } {
  const note = String(raw ?? "").trim();
  if (note.length > MAX_NOTE) return { ok: false, error: "NOTE_TOO_LONG" };
  return { ok: true, note: note || null };
}

// Random per form submission (16 to 64 characters: letters, digits, "-" and "_").
export function isIdempotencyKey(key: unknown): key is string {
  return typeof key === "string" && /^[A-Za-z0-9_-]{16,64}$/.test(key);
}

// Threshold: "" means 0 ("no alert").
function parseThreshold(raw: unknown, unit: DisplayUnit) {
  const s = String(raw ?? "").trim();
  return s === "" ? ({ ok: true, value: 0 } as const) : parseQuantity(s, unit, { allowZero: true });
}

async function nameTaken(restaurantId: string, name: string, exceptId?: string) {
  const hit = await prisma.ingredient.findFirst({
    where: { restaurantId, name: { equals: name, mode: "insensitive" }, ...(exceptId ? { id: { not: exceptId } } : {}) },
    select: { id: true },
  });
  return hit !== null;
}

// ---- Ingredients ----------------------------------------------------------------------------

export type IngredientInput = { name: unknown; displayUnit: unknown; lowStockThreshold: unknown };

export async function addIngredient(restaurantId: string, input: IngredientInput, opts?: CoreOpts): Promise<InventoryResult> {
  const name = cleanName(input.name);
  if (!name.ok) return fail(name.error);
  if (!isDisplayUnit(input.displayUnit)) return fail("UNIT_INVALID");
  const unit = input.displayUnit;
  const threshold = parseThreshold(input.lowStockThreshold, unit);
  if (!threshold.ok) return fail(threshold.error);

  if (await nameTaken(restaurantId, name.name)) return fail("NAME_TAKEN");
  const demo = await knownDemo(restaurantId, opts?.demo); // no extra read when the caller knows

  try {
    // HARD caps: a capped create, gate mode "cap" (FOR NO KEY UPDATE, the FIRST row lock, in every
    // restaurant; lock_timeout only in a demo; lib/restaurant-lock.ts), isDemo re-read from the locked
    // row. Every ingredient row counts (archived ones too: archiving frees nothing), and the older
    // active-ingredient limit.
    const created = await prisma.$transaction(async (tx) => {
      await boundIdleInTransaction(tx); // lib/tx-idle.ts
      const locked = await gateRestaurant(tx, restaurantId, "cap", demo);
      if (!locked) throw new Abort("NOT_FOUND");
      const caps = capsFor(locked.isDemo);
      const total = await tx.ingredient.count({ where: { restaurantId } });
      const active = await tx.ingredient.count({ where: { restaurantId, archivedAt: null } });
      if (total >= caps.ingredients || active >= caps.activeIngredients) throw new Abort("INGREDIENT_LIMIT");
      return tx.ingredient.create({
        data: {
          restaurantId,
          name: name.name,
          unitKind: UNIT_KIND_OF[unit],
          displayUnit: unit,
          lowStockThreshold: BigInt(threshold.value),
        },
        select: { id: true },
      });
    }, TX);
    return { ok: true, id: created.id };
  } catch (e) {
    if (e instanceof Abort) return fail(e.code);
    if (isNameConflict(e)) return fail("NAME_TAKEN"); // lost a race with the same name
    throw e;
  }
}

// Rename, threshold, display unit. The unit KIND (mass/volume/count) can change only while the
// ingredient has no movements; afterwards only units of the same kind are allowed.
export async function updateIngredient(restaurantId: string, ingredientId: string, input: IngredientInput): Promise<InventoryResult> {
  const name = cleanName(input.name);
  if (!name.ok) return fail(name.error);
  if (!isDisplayUnit(input.displayUnit)) return fail("UNIT_INVALID");
  const unit = input.displayUnit;
  const threshold = parseThreshold(input.lowStockThreshold, unit);
  if (!threshold.ok) return fail(threshold.error);

  const current = await prisma.ingredient.findFirst({
    where: { id: ingredientId, restaurantId },
    select: { unitKind: true, _count: { select: { stockMovements: true } } },
  });
  if (!current) return fail("NOT_FOUND");
  const kind: UnitKind = UNIT_KIND_OF[unit];
  if (kind !== current.unitKind && current._count.stockMovements > 0) return fail("UNIT_KIND_LOCKED");
  if (await nameTaken(restaurantId, name.name, ingredientId)) return fail("NAME_TAKEN");

  try {
    const updated = await prisma.ingredient.updateMany({
      where: {
        id: ingredientId,
        restaurantId,
        // Re-check in the same statement: a movement recorded in the meantime locks the kind.
        ...(kind !== current.unitKind ? { stockMovements: { none: {} } } : {}),
      },
      data: { name: name.name, displayUnit: unit, unitKind: kind, lowStockThreshold: BigInt(threshold.value) },
    });
    if (updated.count === 0) return fail(kind !== current.unitKind ? "UNIT_KIND_LOCKED" : "NOT_FOUND");
    return { ok: true };
  } catch (e) {
    if (isNameConflict(e)) return fail("NAME_TAKEN");
    throw e;
  }
}

// Archive instead of delete: the movement history must survive. Repeating it is harmless.
// An ingredient used in any recipe (dish or choice) cannot be archived: INGREDIENT_IN_RECIPES.
// The row is locked (FOR UPDATE), and adding a recipe line locks it too (lib/recipes-core.ts),
// so an archive and a new recipe line cannot both succeed at the same time.
export async function archiveIngredient(restaurantId: string, ingredientId: string, opts?: CoreOpts): Promise<InventoryResult> {
  const demo = await knownDemo(restaurantId, opts?.demo); // no extra read when the caller knows
  return prisma.$transaction(async (tx) => {
    await boundIdleInTransaction(tx); // lib/tx-idle.ts
    await gateRestaurant(tx, restaurantId, "share", demo); // FIRST row lock (lib/restaurant-lock.ts); nothing unless a demo
    const rows = await tx.$queryRaw<{ archivedAt: Date | null }[]>`
      SELECT "archivedAt" FROM "Ingredient"
      WHERE "id" = ${ingredientId} AND "restaurantId" = ${restaurantId}
      FOR UPDATE`;
    if (rows.length === 0) return fail("NOT_FOUND");
    if (rows[0].archivedAt) return { ok: true as const };
    const [dishes, choices] = await Promise.all([
      tx.recipeLine.count({ where: { ingredientId } }),
      tx.choiceRecipeLine.count({ where: { ingredientId } }),
    ]);
    if (dishes + choices > 0) return fail("INGREDIENT_IN_RECIPES");
    await tx.ingredient.updateMany({ where: { id: ingredientId, restaurantId }, data: { archivedAt: new Date() } });
    return { ok: true as const };
  }, TX);
}

// Unarchiving creates no row, so the total cap (archived included) cannot be bypassed here; the
// active-ingredient limit is checked under the restaurant row lock, like a create.
export async function unarchiveIngredient(restaurantId: string, ingredientId: string, opts?: CoreOpts): Promise<InventoryResult> {
  const demo = await knownDemo(restaurantId, opts?.demo); // no extra read when the caller knows
  try {
    return await prisma.$transaction(async (tx) => {
      await boundIdleInTransaction(tx); // lib/tx-idle.ts
      const locked = await gateRestaurant(tx, restaurantId, "cap", demo); // FIRST row lock (lib/restaurant-lock.ts)
      if (!locked) throw new Abort("NOT_FOUND");
      const exists = await tx.ingredient.findFirst({ where: { id: ingredientId, restaurantId }, select: { archivedAt: true } });
      if (!exists) throw new Abort("NOT_FOUND");
      if (!exists.archivedAt) return { ok: true as const };
      const active = await tx.ingredient.count({ where: { restaurantId, archivedAt: null } });
      if (active >= capsFor(locked.isDemo).activeIngredients) throw new Abort("INGREDIENT_LIMIT");
      await tx.ingredient.updateMany({ where: { id: ingredientId, restaurantId }, data: { archivedAt: null } });
      return { ok: true as const };
    }, TX);
  } catch (e) {
    if (e instanceof Abort) return fail(e.code);
    throw e;
  }
}

// ---- Movements --------------------------------------------------------------------------------

type MovementMeta = { userId: string; idempotencyKey: unknown; note: unknown };

// The ingredient's unit AND the restaurant's isDemo in ONE statement (the gate needs isDemo, and this read
// happens anyway): a real restaurant pays no extra statement.
async function unitOf(restaurantId: string, ingredientId: string): Promise<{ unit: DisplayUnit; isDemo: boolean } | null> {
  const rows = await prisma.$queryRaw<{ unit: DisplayUnit; isDemo: boolean }[]>`
    SELECT i."displayUnit"::text AS unit, r."isDemo" AS "isDemo"
    FROM "Ingredient" i JOIN "Restaurant" r ON r."id" = i."restaurantId"
    WHERE i."id" = ${ingredientId} AND i."restaurantId" = ${restaurantId}`;
  return rows[0] ?? null;
}

// Restock (+) and waste (-), one transaction: lock the row, take the time inside the lock,
// insert the movement first (idempotent), then change onHand (and the average for a costed restock).
// DEMO restaurants only: at most capsFor(true).manualMovements RESTOCK + WASTE + STOCKTAKE movements
// (CONSUMPTION is never counted or blocked). Called right after the gate took the restaurant row in mode
// "cap" (before the ingredient lock) and re-read isDemo under it; a REPEAT of an already-applied
// submission stays a no-op even at the cap. Normal restaurants never call it (no restaurant lock).
async function enforceDemoMovementCap(tx: Prisma.TransactionClient, restaurantId: string, idempotencyKey: string) {
  const seen = await tx.stockMovement.findFirst({ where: { restaurantId, idempotencyKey }, select: { id: true } });
  if (seen) return;
  if ((await countManualMovements(tx, restaurantId)) >= (capsFor(true).manualMovements ?? Infinity)) throw new Abort("MOVEMENT_LIMIT");
}

async function applyDelta(
  restaurantId: string,
  ingredientId: string,
  type: "RESTOCK" | "WASTE",
  delta: number,
  costCentimes: number | null,
  note: string | null,
  meta: MovementMeta & { idempotencyKey: string },
  demo: boolean,
): Promise<InventoryResult> {
  const d = BigInt(delta);
  const limit = BigInt(ON_HAND_LIMIT);
  try {
    await prisma.$transaction(async (tx) => {
      await boundIdleInTransaction(tx); // lib/tx-idle.ts
      // FIRST row lock (lib/restaurant-lock.ts): nothing in a real restaurant; in a DEMO, mode "cap" (the
      // manual-movement cap is hard), BEFORE the ingredient lock, then the cap counted under it.
      const gate = await gateRestaurant(tx, restaurantId, demo ? "cap" : "share", demo);
      if (demo && gate?.isDemo) await enforceDemoMovementCap(tx, restaurantId, meta.idempotencyKey);
      const row = await lockIngredient(tx, restaurantId, ingredientId);
      if (!row) throw new Abort("NOT_FOUND");
      if (row.archivedAt) throw new Abort("INGREDIENT_ARCHIVED");
      const after = row.onHand + d;
      if (after < -limit || after > limit) throw new Abort("STOCK_OUT_OF_RANGE");
      let snapshot: ReturnType<typeof snapshotValue> = null;
      let avg = row.avgCostMicro;
      try {
        if (type === "WASTE") snapshot = snapshotValue(-d, row.avgCostMicro);
        else avg = restockAverage(row.onHand, row.avgCostMicro, d, costCentimes === null ? null : BigInt(costCentimes));
      } catch (e) {
        if (e instanceof CostOutOfRange) throw new Abort("STOCK_OUT_OF_RANGE");
        throw e;
      }
      const inserted = await tx.stockMovement.createMany({
        data: [{
          restaurantId, ingredientId, type, delta: d, costCentimes, note, createdById: meta.userId, idempotencyKey: meta.idempotencyKey,
          createdAt: await nextMovementTime(tx, ingredientId),
          valueCentimes: snapshot?.valueCentimes ?? null,
          unitCostMicro: snapshot?.unitCostMicro ?? null,
        }],
        skipDuplicates: true, // ON CONFLICT DO NOTHING (unique restaurantId + idempotencyKey)
      });
      if (inserted.count === 0) return; // already applied: no-op
      await tx.ingredient.updateMany({
        where: { id: ingredientId, restaurantId },
        data: { onHand: { increment: d }, ...(type === "RESTOCK" ? { avgCostMicro: avg } : {}) },
      });
    }, TX);
    return { ok: true };
  } catch (e) {
    if (e instanceof Abort) return fail(e.code);
    throw e;
  }
}

async function prepare(restaurantId: string, ingredientId: string, meta: MovementMeta) {
  if (!isIdempotencyKey(meta.idempotencyKey)) return { ok: false as const, error: "KEY_INVALID" as const };
  const note = cleanNote(meta.note);
  if (!note.ok) return { ok: false as const, error: note.error };
  const found = await unitOf(restaurantId, ingredientId);
  if (!found) return { ok: false as const, error: "NOT_FOUND" as const };
  return { ok: true as const, unit: found.unit, isDemo: found.isDemo, note: note.note, key: meta.idempotencyKey };
}

export async function restock(
  restaurantId: string,
  ingredientId: string,
  input: { quantity: unknown; cost: unknown } & MovementMeta,
): Promise<InventoryResult> {
  const p = await prepare(restaurantId, ingredientId, input);
  if (!p.ok) return fail(p.error);
  const qty = parseQuantity(String(input.quantity ?? ""), p.unit);
  if (!qty.ok) return fail(qty.error);
  const cost = parseCost(String(input.cost ?? ""));
  if (!cost.ok) return fail(cost.error);
  return applyDelta(restaurantId, ingredientId, "RESTOCK", qty.value, cost.value, p.note, { ...input, idempotencyKey: p.key }, p.isDemo);
}

export async function recordWaste(
  restaurantId: string,
  ingredientId: string,
  input: { quantity: unknown } & MovementMeta,
): Promise<InventoryResult> {
  const p = await prepare(restaurantId, ingredientId, input);
  if (!p.ok) return fail(p.error);
  const qty = parseQuantity(String(input.quantity ?? ""), p.unit);
  if (!qty.ok) return fail(qty.error);
  return applyDelta(restaurantId, ingredientId, "WASTE", -qty.value, null, p.note, { ...input, idempotencyKey: p.key }, p.isDemo);
}

// Stocktake: the counted quantity becomes the new balance; the movement records the difference.
export async function stocktake(
  restaurantId: string,
  ingredientId: string,
  input: { counted: unknown } & MovementMeta,
): Promise<InventoryResult> {
  const p = await prepare(restaurantId, ingredientId, input);
  if (!p.ok) return fail(p.error);
  const counted = parseQuantity(String(input.counted ?? ""), p.unit, { allowZero: true });
  if (!counted.ok) return fail(counted.error);
  try {
    await prisma.$transaction(async (tx) => {
      await boundIdleInTransaction(tx); // lib/tx-idle.ts
      // FIRST row lock (lib/restaurant-lock.ts): nothing in a real restaurant; in a DEMO, mode "cap" (the
      // manual-movement cap is hard), BEFORE the ingredient lock, then the cap counted under it.
      const gate = await gateRestaurant(tx, restaurantId, p.isDemo ? "cap" : "share", p.isDemo);
      if (p.isDemo && gate?.isDemo) await enforceDemoMovementCap(tx, restaurantId, p.key);
      const row = await lockIngredient(tx, restaurantId, ingredientId);
      if (!row) throw new Abort("NOT_FOUND");
      if (row.archivedAt) throw new Abort("INGREDIENT_ARCHIVED");
      const target = BigInt(counted.value);
      const inserted = await tx.stockMovement.createMany({
        data: [{
          restaurantId, ingredientId, type: "STOCKTAKE", delta: target - row.onHand, note: p.note,
          createdById: input.userId, idempotencyKey: p.key, createdAt: await nextMovementTime(tx, ingredientId),
        }],
        skipDuplicates: true,
      });
      if (inserted.count === 0) return; // already applied
      await tx.ingredient.updateMany({ where: { id: ingredientId, restaurantId }, data: { onHand: target } });
    }, TX);
    return { ok: true };
  } catch (e) {
    if (e instanceof Abort) return fail(e.code);
    throw e;
  }
}

// ---- Reads for the owner page and the kitchen board ------------------------------------------

export type MovementRow = {
  id: string;
  type: "RESTOCK" | "WASTE" | "STOCKTAKE" | "CONSUMPTION";
  delta: number;
  costCentimes: number | null;
  valueCentimes: number | null; // CONSUMPTION and WASTE snapshot; null = cost unknown
  note: string | null;
  createdAt: Date;
  createdBy: string;
};
export type IngredientRow = {
  id: string;
  name: string;
  unitKind: UnitKind;
  displayUnit: DisplayUnit;
  onHand: number;
  lowStockThreshold: number;
  archived: boolean;
  low: boolean; // threshold set and onHand at or below it
  movementCount: number;
  usedInDishes: number; // dishes whose base recipe uses it
  usedInChoices: number; // option choices whose extra recipe uses it
  avgCostPerDisplayUnit: number | null; // centimes per display unit (rounded half up); null = no cost yet
  movements: MovementRow[]; // newest first, at most HISTORY_LIMIT
};

export async function listInventory(restaurantId: string): Promise<IngredientRow[]> {
  const rows = await prisma.ingredient.findMany({
    where: { restaurantId },
    orderBy: { name: "asc" },
    select: {
      id: true, name: true, unitKind: true, displayUnit: true, onHand: true, lowStockThreshold: true, archivedAt: true, avgCostMicro: true,
      _count: { select: { stockMovements: true, recipeLines: true, choiceRecipeLines: true } },
      stockMovements: {
        orderBy: { createdAt: "desc" },
        take: HISTORY_LIMIT,
        select: { id: true, type: true, delta: true, costCentimes: true, valueCentimes: true, note: true, createdAt: true, createdBy: { select: { name: true } } },
      },
    },
  });
  return rows.map((r) => {
    const onHand = toSafeNumber(r.onHand, "onHand");
    const threshold = toSafeNumber(r.lowStockThreshold, "lowStockThreshold");
    return {
      id: r.id,
      name: r.name,
      unitKind: r.unitKind,
      displayUnit: r.displayUnit,
      onHand,
      lowStockThreshold: threshold,
      archived: r.archivedAt !== null,
      low: threshold > 0 && onHand <= threshold,
      movementCount: r._count.stockMovements,
      usedInDishes: r._count.recipeLines,
      usedInChoices: r._count.choiceRecipeLines,
      avgCostPerDisplayUnit: r.avgCostMicro === null ? null
        : toSafeNumber(avgCentimesPer(r.avgCostMicro, BigInt(BASE_UNITS_PER_DISPLAY[r.displayUnit])), "average cost"),
      movements: r.stockMovements.map((m) => ({
        id: m.id,
        type: m.type,
        delta: toSafeNumber(m.delta, "delta"),
        costCentimes: m.costCentimes,
        valueCentimes: m.valueCentimes === null ? null : toSafeNumber(m.valueCentimes, "value"),
        note: m.note,
        createdAt: m.createdAt,
        createdBy: m.createdBy.name,
      })),
    };
  });
}

// One cheap query for the kitchen board badge: active ingredients at or below their threshold.
export async function countLowStock(restaurantId: string): Promise<number> {
  return prisma.ingredient.count({
    where: {
      restaurantId,
      archivedAt: null,
      lowStockThreshold: { gt: 0 },
      onHand: { lte: prisma.ingredient.fields.lowStockThreshold },
    },
  });
}

export { MAX_QUANTITY, ON_HAND_LIMIT };
