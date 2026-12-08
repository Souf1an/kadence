// The customer's confirmation screen follows its own order (app/api/order-status). PUBLIC and read-only:
// the caller must know the order id (a random UUID) AND the code of the table it was placed at, in that
// restaurant. Only the status and the time it changed are returned: no lines, prices, notes or ids.
// Anything that does not match gives the same "not found". NOT a "use server" file: only the route calls it.
import { prisma } from "@/lib/prisma";
import { isValidTableCode } from "@/lib/table-code";
import { clientIpFrom, hashClientIp, takeToken } from "@/lib/throttle";
import type { OrderStatus } from "@/app/generated/prisma/client";

// Every diner of a restaurant can share one address (its Wi-Fi), so the tight limit is per address AND
// order (a phone asks 4 times a minute); the address cap alone is generous (300 phones).
export const ORDER_STATUS_LIMITS = {
  order: { limit: 12, windowSeconds: 60 }, // one client (hashed IP) following one order
  client: { limit: 1200, windowSeconds: 60 }, // per client (hashed IP), or all clients without one together
  global: { limit: 3000, windowSeconds: 60 },
} as const;

// Neither the address nor the order id is stored: the keys hold keyed hashes (lib/throttle.ts).
export function orderStatusKeys(headers: Headers, orderId: string) {
  const ip = clientIpFrom(headers);
  return {
    client: ip ? `order-status:ip:${hashClientIp(ip)}` : "order-status:unknown",
    order: `order-status:order:${hashClientIp(`${ip ?? "unknown"} ${orderId}`)}`,
    global: "order-status:global",
  };
}

// The address cap comes first, so one address cannot create rows without bound by inventing order ids.
// A refused request never uses up the global budget.
export async function orderStatusAllowed(headers: Headers, orderId: string): Promise<boolean> {
  const keys = orderStatusKeys(headers, orderId);
  for (const bucket of ["client", "order", "global"] as const) {
    const { limit, windowSeconds } = ORDER_STATUS_LIMITS[bucket];
    if (!(await takeToken(keys[bucket], limit, windowSeconds))) return false;
  }
  return true;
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
