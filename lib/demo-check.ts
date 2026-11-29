// Read-only checks of the demo restaurant (step 17a), used by scripts/check-demo.ts (production-
// safe: SELECT only) and the tests. Returns problems as text lines; never prints secrets.
import { prisma } from "@/lib/prisma";
import { RESTAURANT_TIME_ZONE } from "@/lib/time-zone";
import { verifyInventory } from "@/lib/inventory-integrity";
import { withOverrides, type DemoConfig } from "@/lib/demo-config";
import { DEMO_CAPS } from "@/lib/size-caps";

const ROLE_OF = { owner: "OWNER", kitchen: "KITCHEN", waiter: "WAITER" } as const;

export async function checkDemo(override?: Partial<DemoConfig>): Promise<string[]> {
  const config = withOverrides(override);
  const problems: string[] = [];
  const restaurant = await prisma.restaurant.findUnique({ where: { slug: config.slug }, select: { id: true, isDemo: true } });
  if (!restaurant) return [`no restaurant with slug "${config.slug}"`];
  if (!restaurant.isDemo) return [`restaurant "${config.slug}" exists but is NOT marked isDemo`];

  // The three demo users: each exists and is a member of the demo restaurant ONLY, with its role.
  for (const [key, email] of Object.entries(config.emails) as [keyof typeof ROLE_OF, string][]) {
    const user = await prisma.user.findUnique({ where: { email }, select: { id: true, memberships: { select: { restaurantId: true, role: true } } } });
    if (!user) {
      problems.push(`demo user ${key} is missing`);
      continue;
    }
    if (user.memberships.length !== 1 || user.memberships[0].restaurantId !== restaurant.id || user.memberships[0].role !== ROLE_OF[key]) {
      problems.push(`demo user ${key} must be a member of the demo restaurant only, as ${ROLE_OF[key]} (has ${user.memberships.length} membership(s))`);
    }
  }
  // No other account is a member of the demo restaurant.
  const others = await prisma.membership.count({ where: { restaurantId: restaurant.id, user: { email: { notIn: Object.values(config.emails) } } } });
  if (others > 0) problems.push(`${others} non-demo account(s) are members of the demo restaurant`);

  const table1 = await prisma.diningTable.findFirst({ where: { restaurantId: restaurant.id, number: 1 }, select: { code: true } });
  if (table1?.code !== config.table1Code) problems.push("table 1 does not have the fixed demo code");

  const report = await verifyInventory(prisma, { restaurantId: restaurant.id });
  for (const p of report.problems) problems.push(`inventory: ${p}`);

  const trigger = await prisma.$queryRaw<{ enabled: string }[]>`
    SELECT tgenabled::text AS enabled FROM pg_trigger WHERE tgname = 'orders_changed_trigger'`;
  if (trigger[0]?.enabled !== "O") problems.push("the orders_changed_trigger is missing or not enabled");

  // History: 30 distinct local days (Africa/Casablanca, by the database) ending today.
  const [days] = await prisma.$queryRaw<{ n: number; first: string | null; last: string | null; today: string }[]>`
    WITH d AS (
      SELECT DISTINCT ((o."createdAt" AT TIME ZONE 'UTC') AT TIME ZONE ${RESTAURANT_TIME_ZONE})::date AS day
      FROM "Order" o WHERE o."restaurantId" = ${restaurant.id}
    ), t AS (SELECT (now() AT TIME ZONE ${RESTAURANT_TIME_ZONE})::date AS today)
    SELECT (SELECT count(*) FROM d, t WHERE d.day BETWEEN t.today - 29 AND t.today)::int AS n,
           to_char((SELECT min(day) FROM d), 'YYYY-MM-DD') AS first,
           to_char((SELECT max(day) FROM d), 'YYYY-MM-DD') AS last,
           to_char((SELECT today FROM t), 'YYYY-MM-DD') AS today`;
  if (days.n !== 30 || days.last !== days.today) {
    problems.push(`history must cover 30 distinct local days ending today (${days.today}); found ${days.n}, last ${days.last ?? "none"}`);
  }

  // Size caps (step 18): the seeded content must leave at least 25 % headroom under every demo cap
  // (the reset and the seed write directly and bypass the caps; visitors are capped).
  for (const row of await demoSizeReport(restaurant.id)) {
    if (!row.withinHeadroom) problems.push(`size: ${row.label} is ${row.count} of the demo cap ${row.cap} (needs at most ${row.allowed}, 25 % headroom)`);
  }
  return problems;
}

export type DemoSizeRow = { label: string; count: number; cap: number; allowed: number; withinHeadroom: boolean };

/** Current sizes of a demo restaurant against DEMO_CAPS (read-only). */
export async function demoSizeReport(restaurantId: string): Promise<DemoSizeRow[]> {
  const perCategory = await prisma.menuItem.groupBy({ by: ["categoryId"], where: { restaurantId }, _count: { _all: true } });
  const counts: [string, number, number][] = [
    ["categories", await prisma.category.count({ where: { restaurantId } }), DEMO_CAPS.categories],
    ["dishes", await prisma.menuItem.count({ where: { restaurantId } }), DEMO_CAPS.dishes],
    ["dishes in the largest category", Math.max(0, ...perCategory.map((p) => p._count._all)), DEMO_CAPS.dishesPerCategory],
    ["ingredients (archived included)", await prisma.ingredient.count({ where: { restaurantId } }), DEMO_CAPS.ingredients],
    ["tables", await prisma.diningTable.count({ where: { restaurantId } }), DEMO_CAPS.tables],
    ["manual stock movements", await prisma.stockMovement.count({ where: { restaurantId, type: { in: ["RESTOCK", "WASTE", "STOCKTAKE"] } } }), DEMO_CAPS.manualMovements ?? 0],
  ];
  return counts.map(([label, count, cap]) => {
    const allowed = Math.floor(cap * 0.75);
    return { label, count, cap, allowed, withinHeadroom: count <= allowed };
  });
}
