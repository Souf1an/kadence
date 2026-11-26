// Stock ledger integrity verification, shared by scripts/check-inventory.ts (every restaurant,
// read-only, production-safe) and the demo seed (lib/demo-seed.ts, one restaurant, inside its
// transaction). Not "use server". SELECT only; returns problems as text lines (slug, ingredient
// name and numbers only), never throws on a mismatch.
//
// Rules: onHand = SUM(delta) for every ingredient; every movement belongs to its ingredient's
// restaurant; every CONSUMPTION movement's order belongs to that restaurant; replaying each
// ingredient's movements in (createdAt, id) order with lib/cost-math.ts reproduces the stored
// average cost and every snapshot; no negative valueCentimes.
// Queries are built with Prisma.sql and passed as one object (as in lib/stats-core.ts): nesting
// fragments directly in a $queryRaw tag can fail when the Prisma runtime is loaded twice (tsx).
import { Prisma } from "@/app/generated/prisma/client";
import { replay, type ReplayMovement } from "@/lib/cost-math";
import { toSafeNumber } from "@/lib/stats-core";

type Db = Pick<Prisma.TransactionClient, "$queryRaw" | "ingredient" | "stockMovement">;

export type IntegrityReport = { ingredients: number; movements: number; problems: string[] };

export async function verifyInventory(db: Db, scope: { restaurantId?: string } = {}): Promise<IntegrityReport> {
  const rid = scope.restaurantId;
  const onlyI = rid ? Prisma.sql`WHERE i."restaurantId" = ${rid}` : Prisma.empty;
  const andM = rid ? Prisma.sql`AND m."restaurantId" = ${rid}` : Prisma.empty;

  const [{ ingredients, movements }] = await db.$queryRaw<{ ingredients: bigint; movements: bigint }[]>(Prisma.sql`
    SELECT (SELECT count(*) FROM "Ingredient" i ${onlyI})::bigint AS ingredients,
           (SELECT count(*) FROM "StockMovement" m WHERE TRUE ${andM})::bigint AS movements`);

  const mismatches = await db.$queryRaw<{ slug: string; name: string; on_hand: bigint; total: bigint; n: bigint }[]>(Prisma.sql`
    SELECT r."slug" AS slug, i."name" AS name, i."onHand" AS on_hand,
           COALESCE(SUM(m."delta"), 0)::bigint AS total, COUNT(m."id")::bigint AS n
    FROM "Ingredient" i
    JOIN "Restaurant" r ON r."id" = i."restaurantId"
    LEFT JOIN "StockMovement" m ON m."ingredientId" = i."id"
    ${onlyI}
    GROUP BY r."slug", i."id", i."name", i."onHand"
    HAVING i."onHand" <> COALESCE(SUM(m."delta"), 0)
    ORDER BY r."slug", i."name"`);

  const crossTenant = await db.$queryRaw<{ n: bigint }[]>(Prisma.sql`
    SELECT count(*)::bigint AS n FROM "StockMovement" m
    JOIN "Ingredient" i ON i."id" = m."ingredientId"
    WHERE m."restaurantId" <> i."restaurantId" ${rid ? Prisma.sql`AND (m."restaurantId" = ${rid} OR i."restaurantId" = ${rid})` : Prisma.empty}`);

  // CONSUMPTION movements reference the order that consumed them (orderId; NULL only if the order
  // was deleted later). Its restaurant must be the movement's.
  const crossOrder = await db.$queryRaw<{ n: bigint }[]>(Prisma.sql`
    SELECT count(*)::bigint AS n FROM "StockMovement" m
    JOIN "Order" o ON o."id" = m."orderId"
    WHERE m."type" = 'CONSUMPTION' AND m."restaurantId" <> o."restaurantId"
    ${rid ? Prisma.sql`AND (m."restaurantId" = ${rid} OR o."restaurantId" = ${rid})` : Prisma.empty}`);

  // Cost replay. Movements in (createdAt, id) order, per ingredient.
  const ingredientsForCost = await db.ingredient.findMany({
    where: rid ? { restaurantId: rid } : {},
    select: { id: true, name: true, avgCostMicro: true, restaurant: { select: { slug: true } } },
  });
  const movementsForCost = await db.stockMovement.findMany({
    where: rid ? { ingredient: { restaurantId: rid } } : {},
    orderBy: [{ ingredientId: "asc" }, { createdAt: "asc" }, { id: "asc" }],
    select: { id: true, ingredientId: true, type: true, delta: true, costCentimes: true, valueCentimes: true, unitCostMicro: true },
  });
  const byIngredient = new Map<string, ReplayMovement[]>();
  for (const m of movementsForCost) {
    const list = byIngredient.get(m.ingredientId) ?? [];
    list.push(m);
    byIngredient.set(m.ingredientId, list);
  }
  const problems: string[] = [];
  for (const m of mismatches) {
    problems.push(`${m.slug} / ${m.name}: onHand ${toSafeNumber(m.on_hand)} but SUM(delta) ${toSafeNumber(m.total)} over ${toSafeNumber(m.n)} movement(s) (thousandths)`);
  }
  const foreign = toSafeNumber(crossTenant[0].n);
  if (foreign > 0) problems.push(`${foreign} movement(s) belong to a different restaurant than their ingredient`);
  const foreignOrders = toSafeNumber(crossOrder[0].n);
  if (foreignOrders > 0) problems.push(`${foreignOrders} consumption movement(s) belong to a different restaurant than their order`);
  for (const i of ingredientsForCost) {
    const r = replay(byIngredient.get(i.id) ?? []);
    if (r.avg !== i.avgCostMicro) problems.push(`${i.restaurant.slug} / ${i.name}: stored average differs from the replayed one`);
    if (r.badSnapshots.length > 0) problems.push(`${i.restaurant.slug} / ${i.name}: ${r.badSnapshots.length} snapshot(s) do not match the average in force`);
  }
  const negativeValues = movementsForCost.filter((m) => m.valueCentimes !== null && m.valueCentimes < BigInt(0)).length;
  if (negativeValues > 0) problems.push(`${negativeValues} movement(s) with a negative value`);

  return { ingredients: toSafeNumber(ingredients), movements: toSafeNumber(movements), problems };
}
