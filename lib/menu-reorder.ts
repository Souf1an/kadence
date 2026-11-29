// Constant-cost reordering of categories (all of a restaurant) and dishes (all of one category).
// Plain module (not "use server"): the owner check lives in the server actions
// (lib/menu-categories.ts, lib/menu-items.ts), which pass the owner's own restaurantId.
//
// One interactive transaction (STAFF_TX_OPTIONS), a constant number of statements whatever the list length:
//   1. boundIdleInTransaction (lib/tx-idle.ts; no row lock), then the restaurant gate (lib/restaurant-lock.ts,
//      three statements: the FIRST row lock, FOR KEY SHARE);
//   2. lock every row of the SCOPE with SELECT ... ORDER BY id FOR UPDATE: two concurrent moves in
//      the same scope lock in the same order, so they serialize instead of deadlocking;
//   3. one UPDATE: positions are computed by row_number() over the DISPLAY order (sortOrder, name)
//      (the menu editor and the customer menu sort by sortOrder then name; names are unique per
//      restaurant for both categories and dishes, so this is a total order). The moved row and its
//      neighbour swap positions; every row is written with its position 0..n-1, but ONLY where the
//      stored value differs (normally just the two swapped rows; duplicate or non-contiguous values
//      are normalized the first time, without changing the display order of anything else).
// Moving the first row up or the last row down, an unknown id, or an id of another restaurant: no-op.
import { prisma } from "@/lib/prisma";
import { boundIdleInTransaction } from "@/lib/tx-idle";
import { gateRestaurant, knownDemo, type CoreOpts } from "@/lib/restaurant-lock";
import { STAFF_TX_OPTIONS } from "@/lib/tx-options";

export type MoveDirection = "up" | "down";
export const isMoveDirection = (v: unknown): v is MoveDirection => v === "up" || v === "down";

/** Returns true when the order changed (false: no-op). */
export async function moveCategoryIn(restaurantId: string, categoryId: string, direction: MoveDirection, opts?: CoreOpts): Promise<boolean> {
  if (!isMoveDirection(direction) || typeof categoryId !== "string") return false;
  const demo = await knownDemo(restaurantId, opts?.demo); // no extra read when the caller knows
  return prisma.$transaction(async (tx) => {
    await boundIdleInTransaction(tx); // lib/tx-idle.ts
    await gateRestaurant(tx, restaurantId, "share", demo); // FIRST row lock (lib/restaurant-lock.ts); nothing unless a demo
    await tx.$queryRaw`
      SELECT "id" FROM "Category" WHERE "restaurantId" = ${restaurantId} ORDER BY "id" FOR UPDATE`;
    const changed = await tx.$executeRaw`
      WITH ordered AS (
        SELECT "id", (row_number() OVER (ORDER BY "sortOrder", "name") - 1)::int AS pos
        FROM "Category" WHERE "restaurantId" = ${restaurantId}
      ), me AS (
        SELECT pos FROM ordered WHERE "id" = ${categoryId}
      ), tgt AS (
        SELECT CASE WHEN ${direction}::text = 'up' THEN me.pos - 1 ELSE me.pos + 1 END AS pos FROM me
      ), cnt AS (
        SELECT count(*)::int AS n FROM ordered
      ), newpos AS (
        SELECT o."id", CASE WHEN o.pos = me.pos THEN tgt.pos WHEN o.pos = tgt.pos THEN me.pos ELSE o.pos END AS pos
        FROM ordered o CROSS JOIN me CROSS JOIN tgt CROSS JOIN cnt
        WHERE tgt.pos >= 0 AND tgt.pos < cnt.n
      )
      UPDATE "Category" c SET "sortOrder" = newpos.pos
      FROM newpos
      WHERE c."id" = newpos."id" AND c."restaurantId" = ${restaurantId} AND c."sortOrder" <> newpos.pos`;
    return changed > 0;
  }, STAFF_TX_OPTIONS);
}

/** Moves a dish within ITS category. Returns true when the order changed (false: no-op). */
export async function moveItemIn(restaurantId: string, itemId: string, direction: MoveDirection, opts?: CoreOpts): Promise<boolean> {
  if (!isMoveDirection(direction) || typeof itemId !== "string") return false;
  const demo = await knownDemo(restaurantId, opts?.demo); // no extra read when the caller knows
  return prisma.$transaction(async (tx) => {
    await boundIdleInTransaction(tx); // lib/tx-idle.ts
    await gateRestaurant(tx, restaurantId, "share", demo); // FIRST row lock (lib/restaurant-lock.ts); nothing unless a demo
    // The scope is the dish's category, read in the same statement (restaurant-scoped).
    await tx.$queryRaw`
      SELECT "id" FROM "MenuItem"
      WHERE "restaurantId" = ${restaurantId}
        AND "categoryId" = (SELECT "categoryId" FROM "MenuItem" WHERE "id" = ${itemId} AND "restaurantId" = ${restaurantId})
      ORDER BY "id" FOR UPDATE`;
    const changed = await tx.$executeRaw`
      WITH scope AS (
        SELECT "categoryId" FROM "MenuItem" WHERE "id" = ${itemId} AND "restaurantId" = ${restaurantId}
      ), ordered AS (
        SELECT m."id", (row_number() OVER (ORDER BY m."sortOrder", m."name") - 1)::int AS pos
        FROM "MenuItem" m JOIN scope s ON m."categoryId" = s."categoryId"
        WHERE m."restaurantId" = ${restaurantId}
      ), me AS (
        SELECT pos FROM ordered WHERE "id" = ${itemId}
      ), tgt AS (
        SELECT CASE WHEN ${direction}::text = 'up' THEN me.pos - 1 ELSE me.pos + 1 END AS pos FROM me
      ), cnt AS (
        SELECT count(*)::int AS n FROM ordered
      ), newpos AS (
        SELECT o."id", CASE WHEN o.pos = me.pos THEN tgt.pos WHEN o.pos = tgt.pos THEN me.pos ELSE o.pos END AS pos
        FROM ordered o CROSS JOIN me CROSS JOIN tgt CROSS JOIN cnt
        WHERE tgt.pos >= 0 AND tgt.pos < cnt.n
      )
      UPDATE "MenuItem" m SET "sortOrder" = newpos.pos
      FROM newpos
      WHERE m."id" = newpos."id" AND m."restaurantId" = ${restaurantId} AND m."sortOrder" <> newpos.pos`;
    return changed > 0;
  }, STAFF_TX_OPTIONS);
}
