// Size caps (step 18): bound how much one restaurant, and above all the PUBLIC demo, can store.
// Plain module (not "use server"). The capped cores take the restaurant gate in mode "cap"
// (gateRestaurant, lib/restaurant-lock.ts) inside their own transaction and read isDemo from the LOCKED
// row, so the right caps apply whatever the caller checked.
//
// LOCK RULE (global, do not break; lib/restaurant-lock.ts): the Restaurant row lock is always the first
// row lock taken; no path may request it while holding another row lock. Mode "cap" is FOR NO KEY
// UPDATE, not FOR UPDATE: every INSERT into a table with a foreign key to Restaurant takes FOR KEY SHARE
// on the restaurant row, which NO KEY UPDATE does not block (order starts and customer orders never wait
// on a cap), while NO KEY UPDATE conflicts with itself, so capped creates of one restaurant serialize
// and the caps are HARD (exact).

import type { Prisma } from "@/app/generated/prisma/client";

export type Caps = {
  categories: number;
  dishes: number;
  dishesPerCategory: number;
  /** Every ingredient row, ARCHIVED ones included (archiving frees nothing). */
  ingredients: number;
  /** Active (non-archived) ingredients: the older limit, kept. */
  activeIngredients: number;
  tables: number;
  /** RESTOCK + WASTE + STOCKTAKE movements; CONSUMPTION is bounded by the order caps and never counted. null = no cap. */
  manualMovements: number | null;
};

export const NORMAL_CAPS: Caps = {
  categories: 60,
  dishes: 800,
  dishesPerCategory: 150,
  ingredients: 1_000,
  activeIngredients: 500,
  tables: 200,
  manualMovements: null,
};

export const DEMO_CAPS: Caps = {
  categories: 12,
  dishes: 60,
  dishesPerCategory: 30,
  ingredients: 60,
  activeIngredients: 500, // never reached: the total (archived included) stops at 60
  tables: 12,
  manualMovements: 3_000,
};

export const capsFor = (isDemo: boolean): Caps => (isDemo ? DEMO_CAPS : NORMAL_CAPS);

export type CapError = "CATEGORY_LIMIT" | "DISH_LIMIT" | "INGREDIENT_LIMIT" | "TABLE_LIMIT" | "MOVEMENT_LIMIT";

/** Thrown inside a capped transaction to roll it back; the core turns it into its error code. */
export class CapReached extends Error {
  constructor(public readonly code: CapError) {
    super(code);
    this.name = "CapReached";
  }
}

/** Manual movements of a restaurant (the demo cap counts these only). */
export async function countManualMovements(tx: Prisma.TransactionClient, restaurantId: string): Promise<number> {
  return tx.stockMovement.count({ where: { restaurantId, type: { in: ["RESTOCK", "WASTE", "STOCKTAKE"] } } });
}
