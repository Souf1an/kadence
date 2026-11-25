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
// Stock may go negative (the kitchen is never blocked); leaving the +/-1e12 bounds throws, which
// rolls back the WHOLE transaction, status change included.
import type { Prisma } from "@/app/generated/prisma/client";
import { ON_HAND_LIMIT } from "@/lib/inventory-units";
import { toSafeNumber } from "@/lib/stats-core";
import { addNeed, type RecipeQty } from "@/lib/stock-availability";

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
): Promise<{ ingredients: number }> {
  const lines = await tx.orderItem.findMany({
    where: { orderId, order: { restaurantId } },
    select: { quantity: true, menuItemId: true, choices: { select: { optionChoiceId: true } } },
  });
  const dishIds = [...new Set(lines.map((l) => l.menuItemId).filter((id): id is string => id !== null))];
  const choiceIds = [...new Set(lines.flatMap((l) => l.choices.map((c) => c.optionChoiceId)).filter((id): id is string => id !== null))];
  if (dishIds.length === 0) return { ingredients: 0 };

  // Current recipes, scoped through the dish/choice AND the ingredient to this restaurant.
  const [base, extra] = await Promise.all([
    tx.recipeLine.findMany({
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
  if (ids.length === 0) return { ingredients: 0 };

  // Lock every needed row in a fixed order (by id) before changing any of them.
  await tx.$queryRaw`
    SELECT "id" FROM "Ingredient"
    WHERE "id" = ANY(${ids}::text[]) AND "restaurantId" = ${restaurantId}
    ORDER BY "id"
    FOR UPDATE`;

  const limit = BigInt(ON_HAND_LIMIT);
  for (const ingredientId of ids) {
    const d = -BigInt(need.get(ingredientId)!);
    const inserted = await tx.stockMovement.createMany({
      data: [{
        restaurantId,
        ingredientId,
        type: "CONSUMPTION",
        delta: d,
        orderId,
        createdById: actorUserId,
        idempotencyKey: consumptionKey(orderId, ingredientId),
      }],
      skipDuplicates: true, // ON CONFLICT DO NOTHING: a repeat never deducts twice
    });
    if (inserted.count === 0) continue;
    const updated = await tx.ingredient.updateMany({
      where: { id: ingredientId, restaurantId, onHand: { gte: -limit - d, lte: limit - d } },
      data: { onHand: { increment: d } },
    });
    if (updated.count === 0) throw new ConsumptionOutOfRange();
  }
  return { ingredients: ids.length };
}
