// The customer's confirmation screen follows its own order (app/api/order-status). PUBLIC and read-only:
// the caller must know the order id (a random UUID) AND the code of the table it was placed at, in that
// restaurant. Only the status and the time it changed are returned: no lines, prices, notes or ids.
// Anything that does not match gives the same "not found". NOT a "use server" file: only the route calls it.
import { prisma } from "@/lib/prisma";
import { isValidTableCode } from "@/lib/table-code";
import { clientIpFrom, hashClientIp, takeToken } from "@/lib/throttle";
import type { OrderStatus } from "@/app/generated/prisma/client";

// Every diner of a restaurant can share one address (its Wi-Fi): 120 a minute is 30 phones asking every 15 s.
export const ORDER_STATUS_LIMITS = {
  client: { limit: 120, windowSeconds: 60 }, // per client (hashed IP), or all clients without one together
  global: { limit: 3000, windowSeconds: 60 },
} as const;

// Same pattern as the demo sign-in: the client bucket first, so a throttled client never uses the global one.
export async function orderStatusAllowed(headers: Headers): Promise<boolean> {
  const ip = clientIpFrom(headers);
  const { client, global } = ORDER_STATUS_LIMITS;
  const key = ip ? `order-status:ip:${hashClientIp(ip)}` : "order-status:unknown";
  if (!(await takeToken(key, client.limit, client.windowSeconds))) return false;
  return takeToken("order-status:global", global.limit, global.windowSeconds);
}

export type OrderStatusInput = { slug: string; tableCode: string; orderId: string };
export type OrderStatusBody = { status: OrderStatus; statusChangedAt: string | null };

export function parseOrderStatusInput(value: unknown): OrderStatusInput | null {
  const v = value as Partial<Record<keyof OrderStatusInput, unknown>> | null;
  const text = (s: unknown): s is string => typeof s === "string" && s.length > 0 && s.length <= 100;
  if (!v || !text(v.slug) || !text(v.orderId) || !text(v.tableCode) || !isValidTableCode(v.tableCode)) return null;
  return { slug: v.slug, tableCode: v.tableCode, orderId: v.orderId };
}

export async function readOrderStatus(input: OrderStatusInput): Promise<OrderStatusBody | null> {
  const order = await prisma.order.findFirst({
    where: { id: input.orderId, restaurant: { slug: input.slug }, table: { code: input.tableCode } },
    select: { status: true, statusChangedAt: true },
  });
  return order ? { status: order.status, statusChangedAt: order.statusChangedAt?.toISOString() ?? null } : null;
}
