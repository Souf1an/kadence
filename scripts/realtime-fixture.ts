// Throwaway data shared by the realtime suites (test-realtime-route, -private, -browser): two restaurants,
// restaurant A with an owner, a kitchen, a waiter and a second kitchen account to remove, B with an owner.
// Shapes known to scripts/find-test-leftovers.ts. Not a suite.
import { randomBytes } from "node:crypto";
import { prisma } from "../lib/prisma";
import { auth } from "../lib/auth";
import { generateTableCode } from "../lib/table-code";
import { countLeft, purgeTestData } from "./test-cleanup";

export type TestUser = { id: string; email: string; password: string; membershipId: string };

// An order inserted directly: the database trigger sends the same ping, and placeOrder's per-table limits
// (lib/order-limits.ts) would stop these suites after a few orders.
export const insertOrder = (r: { id: string; tableId: string }) =>
  prisma.order.create({ data: { restaurantId: r.id, tableId: r.tableId, items: { create: [{ name: "Test dish", unitPrice: 100, quantity: 1 }] } }, select: { id: true } });

export async function makeWorld() {
  const suffix = randomBytes(4).toString("hex");
  const restaurantIds: string[] = [];
  const userIds: string[] = [];
  const restaurant = async (label: "a" | "b") => {
    const r = await prisma.restaurant.create({ data: { name: `Rt ${label} ${suffix}`, slug: `rt-test-${label}-${suffix}` } });
    restaurantIds.push(r.id);
    const table = await prisma.diningTable.create({ data: { restaurantId: r.id, number: 1, code: generateTableCode() } });
    const category = await prisma.category.create({ data: { restaurantId: r.id, name: "Test" } });
    const dish = await prisma.menuItem.create({ data: { restaurantId: r.id, categoryId: category.id, name: "Test dish", price: 100 } });
    return { id: r.id, slug: r.slug, tableId: table.id, tableCode: table.code, dishId: dish.id };
  };
  const user = async (who: "owner" | "kitchen" | "waiter" | "ownerb" | "gone", restaurantId: string, role: "OWNER" | "KITCHEN" | "WAITER"): Promise<TestUser> => {
    const email = `rt-${who}-${suffix}@example.invalid`;
    const password = randomBytes(18).toString("base64url");
    const r = await auth.api.signUpEmail({ body: { name: `Rt ${who}`, email, password } });
    userIds.push(r.user.id);
    const m = await prisma.membership.create({ data: { userId: r.user.id, restaurantId, role }, select: { id: true } });
    return { id: r.user.id, email, password, membershipId: m.id };
  };
  const cleanup = async () => {
    await prisma.throttleBucket.deleteMany({ where: { key: { in: userIds.map((id) => `realtime-token:user:${id}`) } } });
    await purgeTestData(prisma, { restaurantIds, userIds });
    const left = await countLeft(prisma, restaurantIds, userIds);
    return Object.values(left).reduce((s, n) => s + n, 0);
  };
  try {
    const a = await restaurant("a");
    const b = await restaurant("b");
    const users = {
      owner: await user("owner", a.id, "OWNER"),
      kitchen: await user("kitchen", a.id, "KITCHEN"),
      waiter: await user("waiter", a.id, "WAITER"),
      gone: await user("gone", a.id, "KITCHEN"),
      ownerb: await user("ownerb", b.id, "OWNER"),
    };
    return { a, b, users, cleanup };
  } catch (error) {
    await cleanup();
    throw error;
  }
}
