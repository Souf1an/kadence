// Fresh, deterministic Sales data for the browser tests (Dec 19). The Sales motion tests used the dev DEMO restaurant,
// whose age decides what the ranges show (a reseed fills "yesterday" and "today", a stale demo empties "7d"). This makes
// them independent of the demo: a throwaway non-demo restaurant, a throwaway OWNER signed in over HTTP, and SERVED
// orders on days chosen here:
//   - today and yesterday: NO orders (the empty ranges),
//   - 2 to 75 days ago: 1 to 3 orders a day, at 12h, 13h or 20h (so 7d, 30d and last month always have data),
//   - amounts, quantities and tempo (placed -> served 12 or 45 minutes) vary by day, so every range shows different numbers.
// Everything is removed by cleanup(), which returns the leftover counts (all must be 0). Rows are named like
// scripts/test-stats.ts (slug "stats-test-", users "stats-...@example.invalid") so find-test-leftovers sees them.
import { randomBytes } from "node:crypto";
import { auth } from "../lib/auth";
import { prisma } from "../lib/prisma";
import { RESTAURANT_TIME_ZONE as TZ } from "../lib/time-zone";

export type SalesFixture = {
  slug: string;
  /** The signed-in OWNER's cookies, ready for Network.setCookie. */
  cookies: { name: string; value: string }[];
  cleanup: () => Promise<{ restaurants: number; orders: number; users: number; sessions: number; rateLimitRows: number }>;
};

const HOURS = [12, 13, 20];

export async function createSalesFixture(base: string, ip: string): Promise<SalesFixture> {
  const suffix = randomBytes(4).toString("hex");
  const email = `stats-fx-${suffix}@example.invalid`;
  const password = randomBytes(18).toString("base64url");
  const restaurant = await prisma.restaurant.create({ data: { name: `Stats Test Fixture ${suffix}`, slug: `stats-test-fx-${suffix}` }, select: { id: true, slug: true } });
  const created = { restaurantId: restaurant.id, email };
  try {
    const cat = await prisma.category.create({ data: { name: "Mains", restaurantId: restaurant.id }, select: { id: true } });
    const dishes = await Promise.all(
      ["Tagine", "Mint tea", "Couscous"].map((name, i) => prisma.menuItem.create({ data: { name, price: 3000 + i * 500, restaurantId: restaurant.id, categoryId: cat.id }, select: { id: true, name: true } })),
    );
    const table = await prisma.diningTable.create({ data: { number: 1, code: randomBytes(6).toString("hex"), restaurantId: restaurant.id }, select: { id: true } });

    const rows = await prisma.$queryRaw<{ k: number; h: number; at: Date }[]>`
      SELECT k::int AS k, h::int AS h,
             ((((now() AT TIME ZONE ${TZ})::date - k) + make_interval(hours => h)) AT TIME ZONE ${TZ}) AS at
      FROM generate_series(2, 75) AS k, unnest(${HOURS}::int[]) AS h
      ORDER BY k, h`;
    const wanted = rows.filter((r) => HOURS.indexOf(r.h) <= (r.k + 1) % 3); // 1 to 3 orders a day
    for (let i = 0; i < wanted.length; i += 12) {
      await Promise.all(
        wanted.slice(i, i + 12).map((r) => {
          const dish = dishes[(r.k + r.h) % 3];
          const placed = new Date(r.at);
          const served = new Date(placed.getTime() + (r.k % 3 === 0 ? 45 : 12) * 60_000);
          return prisma.order.create({
            data: {
              restaurantId: restaurant.id,
              tableId: table.id,
              status: "SERVED",
              createdAt: placed,
              statusChangedAt: served,
              items: { create: [{ menuItemId: dish.id, name: dish.name, unitPrice: 3000 + ((r.k * 131 + r.h * 17) % 4000), quantity: 1 + ((r.k + r.h) % 3) }] },
            },
            select: { id: true },
          });
        }),
      );
    }

    const signUp = await auth.api.signUpEmail({ body: { name: "Stats Fixture", email, password } });
    await prisma.membership.create({ data: { userId: signUp.user.id, restaurantId: restaurant.id, role: "OWNER" } });
    const origin = (process.env.BETTER_AUTH_URL ?? base).replace(/\/+$/, "");
    const signIn = await fetch(`${base}/api/auth/sign-in/email`, { method: "POST", headers: { "content-type": "application/json", origin, "x-forwarded-for": ip }, body: JSON.stringify({ email, password }) });
    const cookies = (signIn.headers.get("set-cookie") ?? "")
      .split(/,(?=\s*[^;,=\s]+=)/)
      .map((c) => c.split(";")[0].trim())
      .filter(Boolean)
      .map((c) => ({ name: c.slice(0, c.indexOf("=")), value: c.slice(c.indexOf("=") + 1) }));
    if (signIn.status !== 200 || cookies.length === 0) throw new Error(`Sales fixture: the throwaway owner could not sign in (status ${signIn.status})`);

    // The tests must never run on empty ranges by accident: prove the data is what they expect.
    const [counts] = await prisma.$queryRaw<{ recent: bigint; yesterday_or_today: bigint; lastmonth: bigint }[]>`
      SELECT COUNT(*) FILTER (WHERE ("createdAt" AT TIME ZONE ${TZ})::date BETWEEN (now() AT TIME ZONE ${TZ})::date - 6 AND (now() AT TIME ZONE ${TZ})::date - 2) AS recent,
             COUNT(*) FILTER (WHERE ("createdAt" AT TIME ZONE ${TZ})::date >= (now() AT TIME ZONE ${TZ})::date - 1) AS yesterday_or_today,
             COUNT(*) FILTER (WHERE date_trunc('month', "createdAt" AT TIME ZONE ${TZ}) = date_trunc('month', (now() AT TIME ZONE ${TZ}) - interval '1 month')) AS lastmonth
      FROM "Order" WHERE "restaurantId" = ${restaurant.id}`;
    if (Number(counts.recent) === 0 || Number(counts.lastmonth) === 0 || Number(counts.yesterday_or_today) !== 0) {
      throw new Error(`Sales fixture is wrong (7d ${counts.recent}, last month ${counts.lastmonth}, yesterday/today ${counts.yesterday_or_today}); not running the test on empty or filled ranges by accident`);
    }
    return {
      slug: restaurant.slug,
      cookies,
      cleanup: () => cleanup(created, ip),
    };
  } catch (e) {
    await cleanup(created, ip).catch(() => undefined);
    throw e;
  }
}

async function cleanup({ restaurantId, email }: { restaurantId: string; email: string }, ip: string) {
  const users = await prisma.user.findMany({ where: { email }, select: { id: true } });
  await prisma.orderItem.deleteMany({ where: { order: { restaurantId } } });
  await prisma.order.deleteMany({ where: { restaurantId } });
  await prisma.menuItem.deleteMany({ where: { restaurantId } });
  await prisma.category.deleteMany({ where: { restaurantId } });
  await prisma.diningTable.deleteMany({ where: { restaurantId } });
  await prisma.membership.deleteMany({ where: { restaurantId } });
  await prisma.restaurant.deleteMany({ where: { id: restaurantId } });
  await prisma.user.deleteMany({ where: { email } }); // sessions and accounts cascade
  await prisma.rateLimit.deleteMany({ where: { key: { startsWith: ip } } });
  const userIds = users.map((u) => u.id);
  return {
    restaurants: await prisma.restaurant.count({ where: { id: restaurantId } }),
    orders: await prisma.order.count({ where: { restaurantId } }),
    users: await prisma.user.count({ where: { email } }),
    sessions: await prisma.session.count({ where: { userId: { in: userIds } } }),
    rateLimitRows: await prisma.rateLimit.count({ where: { key: { startsWith: ip } } }),
  };
}
