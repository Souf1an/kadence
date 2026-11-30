// Robust cleanup of THROWAWAY test data (used by the test scripts' `finally`, and by
// scripts/find-test-leftovers.ts). Deletes in foreign-key dependency order, retries (a failed test can
// leave transactions still running for a few seconds), verifies zero rows and THROWS loudly with the
// remaining counts if anything is left. Never touches a restaurant or user it was not given.
//
// Order (prisma/schema.prisma):
//   StockMovement (restaurant / ingredient / createdBy are not cascading)
//   -> Order (OrderItem and OrderItemChoice cascade)
//   -> MenuItem (translations, option groups/choices, RecipeLine, ChoiceRecipeLine cascade)
//   -> Ingredient (RecipeLine/ChoiceRecipeLine are Restrict, already gone with the dishes)
//   -> Category (translations cascade) -> DiningTable -> Invitation, Membership -> Restaurant
//   -> User (Session, Account, Membership, Invitation cascade)
import type { PrismaClient } from "../app/generated/prisma/client";
import { hashClientIp } from "../lib/throttle";
import { usedTestIps } from "./test-ips";

// The demo write throttle rows of the test clients of THIS process (scripts/test-ips.ts): hashed keys only.
const testThrottleKeys = () => [...usedTestIps].map((ip) => `demo-write:ip:${hashClientIp(ip)}`);

export type Purge = { restaurantIds: string[]; userIds?: string[]; userEmails?: string[] };
export type Left = Record<string, number>;

async function resolveUsers(prisma: PrismaClient, p: Purge): Promise<string[]> {
  const byEmail = p.userEmails?.length
    ? (await prisma.user.findMany({ where: { email: { in: p.userEmails } }, select: { id: true } })).map((u) => u.id)
    : [];
  return [...new Set([...(p.userIds ?? []), ...byEmail])];
}

async function onePass(prisma: PrismaClient, ids: string[], users: string[]) {
  const ingredientIds = (await prisma.ingredient.findMany({ where: { restaurantId: { in: ids } }, select: { id: true } })).map((i) => i.id);
  await prisma.stockMovement.deleteMany({
    where: { OR: [{ restaurantId: { in: ids } }, { ingredientId: { in: ingredientIds } }, { createdById: { in: users } }] },
  });
  await prisma.order.deleteMany({ where: { restaurantId: { in: ids } } });
  await prisma.menuItem.deleteMany({ where: { restaurantId: { in: ids } } });
  await prisma.ingredient.deleteMany({ where: { restaurantId: { in: ids } } });
  await prisma.category.deleteMany({ where: { restaurantId: { in: ids } } });
  await prisma.diningTable.deleteMany({ where: { restaurantId: { in: ids } } });
  await prisma.invitation.deleteMany({ where: { OR: [{ restaurantId: { in: ids } }, { invitedById: { in: users } }] } });
  await prisma.membership.deleteMany({ where: { OR: [{ restaurantId: { in: ids } }, { userId: { in: users } }] } });
  await prisma.restaurant.deleteMany({ where: { id: { in: ids } } });
  await prisma.user.deleteMany({ where: { id: { in: users } } });
  if (usedTestIps.size) await prisma.throttleBucket.deleteMany({ where: { key: { in: testThrottleKeys() } } });
}

export async function countLeft(prisma: PrismaClient, ids: string[], users: string[]): Promise<Left> {
  return {
    restaurants: await prisma.restaurant.count({ where: { id: { in: ids } } }),
    orders: await prisma.order.count({ where: { restaurantId: { in: ids } } }),
    movements: await prisma.stockMovement.count({ where: { OR: [{ restaurantId: { in: ids } }, { createdById: { in: users } }] } }),
    dishes: await prisma.menuItem.count({ where: { restaurantId: { in: ids } } }),
    ingredients: await prisma.ingredient.count({ where: { restaurantId: { in: ids } } }),
    tables: await prisma.diningTable.count({ where: { restaurantId: { in: ids } } }),
    users: await prisma.user.count({ where: { id: { in: users } } }),
    sessions: await prisma.session.count({ where: { userId: { in: users } } }),
    throttleRows: usedTestIps.size ? await prisma.throttleBucket.count({ where: { key: { in: testThrottleKeys() } } }) : 0,
  };
}

// Returns the (all-zero) counts; throws an Error naming every non-zero count after the last attempt.
export async function purgeTestData(prisma: PrismaClient, p: Purge, attempts = 4): Promise<Left> {
  const users = await resolveUsers(prisma, p);
  let lastError = "";
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      await onePass(prisma, p.restaurantIds, users);
    } catch (e) {
      const err = e as { name?: string; code?: string };
      lastError = `${err?.name ?? "Error"} ${err?.code ?? ""}`.trim();
    }
    const left = await countLeft(prisma, p.restaurantIds, users);
    if (Object.values(left).every((n) => n === 0)) return left;
    // Something is still being written (for example a transaction of a failed step): wait and retry.
    await new Promise((r) => setTimeout(r, 1500 * attempt));
  }
  const left = await countLeft(prisma, p.restaurantIds, users);
  throw new Error(`cleanup left rows after ${attempts} attempts: ${JSON.stringify(left)}${lastError ? ` (last error ${lastError})` : ""}`);
}
