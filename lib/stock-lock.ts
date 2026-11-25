// Shared by every stock movement writer (restock, waste, stocktake, consumption). Not "use server".
//
// Ordering rule (step 16): every movement is written while its Ingredient row is locked
// (SELECT ... FOR UPDATE), and its createdAt is assigned INSIDE that lock as
//   GREATEST(clock_timestamp(), last movement of this ingredient + 1 ms)
// so each ingredient's movements are strictly increasing in createdAt, in exactly the order the
// lock serialized them. Replaying movements by (createdAt, id) therefore reproduces the stored
// onHand and average cost, even under concurrency (scripts/check-inventory.ts verifies it).
// createdAt is timestamp(3) WITHOUT time zone holding UTC, like every other timestamp here.
import type { Prisma } from "@/app/generated/prisma/client";

type Tx = Prisma.TransactionClient;

export type LockedIngredient = { onHand: bigint; archivedAt: Date | null; avgCostMicro: bigint | null };

export async function lockIngredient(tx: Tx, restaurantId: string, ingredientId: string): Promise<LockedIngredient | null> {
  const rows = await tx.$queryRaw<LockedIngredient[]>`
    SELECT "onHand", "archivedAt", "avgCostMicro" FROM "Ingredient"
    WHERE "id" = ${ingredientId} AND "restaurantId" = ${restaurantId}
    FOR UPDATE`;
  return rows[0] ?? null;
}

// Call only while holding the ingredient's row lock.
export async function nextMovementTime(tx: Tx, ingredientId: string): Promise<Date> {
  const rows = await tx.$queryRaw<{ at: Date }[]>`
    SELECT GREATEST(
      (clock_timestamp() AT TIME ZONE 'UTC')::timestamp(3),
      COALESCE((SELECT max("createdAt") FROM "StockMovement" WHERE "ingredientId" = ${ingredientId}) + interval '1 millisecond',
               '-infinity'::timestamp)
    ) AS at`;
  return rows[0].at;
}
