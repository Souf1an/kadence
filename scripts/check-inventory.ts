// Read-only integrity check of the stock ledger (safe to run against production: SELECT only).
// For every ingredient: onHand must equal SUM(delta) of its movements. Also: every movement must
// belong to the same restaurant as its ingredient, and every CONSUMPTION movement's order must
// belong to that restaurant too (inventory step 3). Prints restaurant slug, ingredient name and
// numbers only; exits non-zero on any mismatch.
//
//   npm run check:inventory                (dev database from .env)
//   production: same $env: pattern as the other production commands (DEPLOY.md)
import "dotenv/config";
import { prisma } from "../lib/prisma";
import { toSafeNumber } from "../lib/stats-core";

async function main() {
  const [{ ingredients, movements }] = await prisma.$queryRaw<{ ingredients: bigint; movements: bigint }[]>`
    SELECT (SELECT count(*) FROM "Ingredient")::bigint AS ingredients, (SELECT count(*) FROM "StockMovement")::bigint AS movements`;
  console.log(`Checked ${toSafeNumber(ingredients)} ingredient(s), ${toSafeNumber(movements)} movement(s).`);

  const mismatches = await prisma.$queryRaw<{ slug: string; name: string; on_hand: bigint; total: bigint; n: bigint }[]>`
    SELECT r."slug" AS slug, i."name" AS name, i."onHand" AS on_hand,
           COALESCE(SUM(m."delta"), 0)::bigint AS total, COUNT(m."id")::bigint AS n
    FROM "Ingredient" i
    JOIN "Restaurant" r ON r."id" = i."restaurantId"
    LEFT JOIN "StockMovement" m ON m."ingredientId" = i."id"
    GROUP BY r."slug", i."id", i."name", i."onHand"
    HAVING i."onHand" <> COALESCE(SUM(m."delta"), 0)
    ORDER BY r."slug", i."name"`;

  const crossTenant = await prisma.$queryRaw<{ n: bigint }[]>`
    SELECT count(*)::bigint AS n FROM "StockMovement" m
    JOIN "Ingredient" i ON i."id" = m."ingredientId"
    WHERE m."restaurantId" <> i."restaurantId"`;

  // CONSUMPTION movements reference the order that consumed them (orderId; NULL only if the order
  // was deleted later). Its restaurant must be the movement's.
  const crossOrder = await prisma.$queryRaw<{ n: bigint }[]>`
    SELECT count(*)::bigint AS n FROM "StockMovement" m
    JOIN "Order" o ON o."id" = m."orderId"
    WHERE m."type" = 'CONSUMPTION' AND m."restaurantId" <> o."restaurantId"`;

  for (const m of mismatches) {
    console.log(`MISMATCH  ${m.slug} / ${m.name}: onHand ${toSafeNumber(m.on_hand)} but SUM(delta) ${toSafeNumber(m.total)} over ${toSafeNumber(m.n)} movement(s) (thousandths)`);
  }
  const foreign = toSafeNumber(crossTenant[0].n);
  if (foreign > 0) console.log(`MISMATCH  ${foreign} movement(s) belong to a different restaurant than their ingredient`);

  const foreignOrders = toSafeNumber(crossOrder[0].n);
  if (foreignOrders > 0) console.log(`MISMATCH  ${foreignOrders} consumption movement(s) belong to a different restaurant than their order`);

  const bad = mismatches.length + (foreign > 0 ? 1 : 0) + (foreignOrders > 0 ? 1 : 0);
  console.log(bad === 0 ? "PASS  every onHand equals the sum of its movements." : `FAIL  ${bad} problem(s) found.`);
  await prisma.$disconnect();
  process.exitCode = bad === 0 ? 0 : 1;
}

main().catch(async (e) => {
  console.error("check-inventory failed:", e instanceof Error ? e.message : e);
  await prisma.$disconnect();
  process.exitCode = 1;
});
