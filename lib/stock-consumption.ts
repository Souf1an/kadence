// Automatic stock deduction (inventory step 3). Called ONLY from lib/advance-order-core.ts, inside
// the same transaction as the guarded PENDING -> PREPARING status change, and only when that
// update matched the order (count 1). Not "use server".
//
// What is deducted, per ingredient: SUM over the order's lines of
//   line.quantity x (dish base recipe + recipe of each chosen choice)
// using the CURRENT recipes when preparation starts. Lines whose dish was deleted
// (menuItemId NULL) or whose chosen choice was deleted (OrderItemChoice.optionChoiceId NULL)
// deduct nothing for that part. The customer's note and the dish's recipeNotes text never affect
// stock.
//
// Exactly once: each movement has idempotencyKey "consume:<orderId>:<ingredientId>" (unique per
// restaurant) and is inserted FIRST with ON CONFLICT DO NOTHING; the balance changes only if the
// insert happened. Deadlocks: the needed Ingredient rows are locked with SELECT ... FOR UPDATE in
// ingredient-id order before any change (restock, waste and stocktake each lock a single row).
// Stock may go negative (the kitchen is never blocked); leaving the +/-1e12 bounds (or a cost
// snapshot beyond 2^53 - 1 centimes) throws, which rolls back the WHOLE transaction, status
// change included.
// Costs (step 16): each CONSUMPTION movement stores valueCentimes = round half up of quantity x the
// ingredient's average at this moment (and that average as unitCostMicro), or NULL if unknown, and
// the order's costComplete flag is set in the same transaction (see the end of this function).
import type { Prisma } from "@/app/generated/prisma/client";
import { ON_HAND_LIMIT } from "@/lib/inventory-units";
import { toSafeNumber } from "@/lib/stats-core";
import { addNeed, type RecipeQty } from "@/lib/stock-availability";
import { CostOutOfRange, snapshotValue } from "@/lib/cost-math";

export class ConsumptionOutOfRange extends Error {
  constructor() {
    super("consumption would leave the stock bounds");
    this.name = "ConsumptionOutOfRange";
  }
}

export const consumptionKey = (orderId: string, ingredientId: string) => `consume:${orderId}:${ingredientId}`;

export async function consumeForOrder(
  tx: Prisma.TransactionClient,
  restaurantId: string,
  orderId: string,
  actorUserId: string,
): Promise<{ ingredients: number; costComplete: boolean }> {
  const lines = await tx.orderItem.findMany({
    where: { orderId, order: { restaurantId } },
    select: { quantity: true, menuItemId: true, choices: { select: { optionChoiceId: true } } },
  });
  const dishIds = [...new Set(lines.map((l) => l.menuItemId).filter((id): id is string => id !== null))];
  const choiceIds = [...new Set(lines.flatMap((l) => l.choices.map((c) => c.optionChoiceId)).filter((id): id is string => id !== null))];

  // Current recipes, scoped through the dish/choice AND the ingredient to this restaurant.
  const [base, extra] = await Promise.all([
    dishIds.length === 0
      ? Promise.resolve([])
      : tx.recipeLine.findMany({
          where: { menuItemId: { in: dishIds }, menuItem: { restaurantId }, ingredient: { restaurantId } },
          select: { menuItemId: true, ingredientId: true, quantity: true },
        }),
    choiceIds.length === 0
      ? Promise.resolve([])
      : tx.choiceRecipeLine.findMany({
          where: { optionChoiceId: { in: choiceIds }, optionChoice: { group: { menuItem: { restaurantId } } }, ingredient: { restaurantId } },
          select: { optionChoiceId: true, ingredientId: true, quantity: true },
        }),
  ]);
  const qty = (r: { ingredientId: string; quantity: bigint }): RecipeQty => ({ ingredientId: r.ingredientId, quantity: toSafeNumber(r.quantity, "quantity") });

  const need = new Map<string, number>();
  for (const line of lines) {
    if (!line.menuItemId) continue; // dish deleted since the order: nothing to deduct
    addNeed(need, base.filter((b) => b.menuItemId === line.menuItemId).map(qty), line.quantity);
    for (const c of line.choices) {
      if (!c.optionChoiceId) continue; // choice deleted: nothing for it
      addNeed(need, extra.filter((e) => e.optionChoiceId === c.optionChoiceId).map(qty), line.quantity);
    }
  }
  const ids = [...need.keys()].filter((id) => need.get(id)! > 0).sort();

  // Lock every needed row in a fixed order (by id) before changing any of them; the averages read
  // here are the ones in force "at that moment" (no costed restock can slip in before we commit).
  const locked = ids.length === 0 ? [] : await tx.$queryRaw<{ id: string; avgCostMicro: bigint | null }[]>`
    SELECT "id", "avgCostMicro" FROM "Ingredient"
    WHERE "id" = ANY(${ids}::text[]) AND "restaurantId" = ${restaurantId}
    ORDER BY "id"
    FOR UPDATE`;
  const avgOf = new Map(locked.map((r) => [r.id, r.avgCostMicro]));

  if (ids.length > 0) {
    // Batched while the locks are held (few round trips keep the lock short under bursts of
    // simultaneous starts): one query for every movement's time, one insert, one bounded update.
    const times = await tx.$queryRaw<{ id: string; at: Date }[]>`
      SELECT v.id, GREATEST(
        (clock_timestamp() AT TIME ZONE 'UTC')::timestamp(3),
        COALESCE((SELECT max(m."createdAt") FROM "StockMovement" m WHERE m."ingredientId" = v.id) + interval '1 millisecond',
                 '-infinity'::timestamp)
      ) AS at
      FROM unnest(${ids}::text[]) AS v(id)`;
    const timeOf = new Map(times.map((t) => [t.id, t.at]));
    const rows = ids.map((ingredientId) => {
      const d = -BigInt(need.get(ingredientId)!);
      let snapshot: ReturnType<typeof snapshotValue>;
      try {
        snapshot = snapshotValue(-d, avgOf.get(ingredientId) ?? null);
      } catch (e) {
        if (e instanceof CostOutOfRange) throw new ConsumptionOutOfRange();
        throw e;
      }
      return {
        restaurantId,
        ingredientId,
        type: "CONSUMPTION" as const,
        delta: d,
        orderId,
        createdById: actorUserId,
        idempotencyKey: consumptionKey(orderId, ingredientId),
        createdAt: timeOf.get(ingredientId)!, // computed inside the row locks
        valueCentimes: snapshot?.valueCentimes ?? null,
        unitCostMicro: snapshot?.unitCostMicro ?? null,
      };
    });
    const inserted = await tx.stockMovement.createMany({ data: rows, skipDuplicates: true }); // ON CONFLICT DO NOTHING
    if (inserted.count === rows.length) {
      const limit = BigInt(ON_HAND_LIMIT);
      const updated = await tx.$executeRaw`
        UPDATE "Ingredient" i SET "onHand" = i."onHand" + v.d
        FROM unnest(${ids}::text[], ${rows.map((r) => r.delta.toString())}::bigint[]) AS v(id, d)
        WHERE i."id" = v.id AND i."restaurantId" = ${restaurantId}
          AND i."onHand" + v.d BETWEEN ${-limit} AND ${limit}`;
      if (updated !== ids.length) throw new ConsumptionOutOfRange();
    } else if (inserted.count !== 0) {
      // Some keys existed and others not: an inconsistent repeat. Roll everything back.
      throw new ConsumptionOutOfRange();
    }
    // inserted.count === 0: this order was already consumed; nothing changes (exactly once).
  }

  // Cost completeness (step 16): TRUE only if EVERY line is complete, where a line is complete iff
  // its dish still exists, the dish has at least one base recipe line, every chosen choice still
  // exists, and every ingredient the line needs has a known average at this moment.
  const known = (id: string) => (avgOf.get(id) ?? null) !== null;
  const costComplete = lines.length > 0 && lines.every((line) => {
    if (!line.menuItemId) return false;
    const lineBase = base.filter((b) => b.menuItemId === line.menuItemId);
    if (lineBase.length === 0) return false;
    if (line.choices.some((c) => c.optionChoiceId === null)) return false;
    const lineExtra = extra.filter((e) => line.choices.some((c) => c.optionChoiceId === e.optionChoiceId));
    return [...lineBase, ...lineExtra].every((r) => known(r.ingredientId));
  });
  // Set once (first start wins); historical orders keep NULL.
  await tx.order.updateMany({ where: { id: orderId, restaurantId, costComplete: null }, data: { costComplete } });
  return { ingredients: ids.length, costComplete };
}
