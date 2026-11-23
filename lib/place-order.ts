"use server";

import { prisma } from "@/lib/prisma";
import {
  HOUR_MS,
  MAX_ORDERS_PER_TABLE_PER_HOUR,
  MAX_PENDING_PER_RESTAURANT,
  MAX_PENDING_PER_TABLE,
  MAX_TOTAL_QUANTITY,
  PENDING_WINDOW_MS,
} from "@/lib/order-limits";

type OrderError =
  | "INVALID_ORDER"
  | "ITEMS_UNAVAILABLE"
  | "ORDER_TOO_LARGE"
  | "TOO_MANY_ORDERS"
  | "SERVER_ERROR";
type Result = { ok: true; orderId: string } | { ok: false; error: OrderError };

type Input = {
  slug: string;
  tableNumber: number;
  items: { id: string; quantity: number }[];
};

const MAX_LINES = 30;
const MAX_QUANTITY = 20;
const INVALID: Result = { ok: false, error: "INVALID_ORDER" };

export async function placeOrder(input: Input): Promise<Result> {
  if (
    typeof input?.slug !== "string" ||
    !Number.isInteger(input.tableNumber) ||
    !Array.isArray(input.items) ||
    input.items.length === 0 ||
    input.items.length > MAX_LINES
  ) {
    return INVALID;
  }

  // Merge duplicate ids and validate every line.
  const wanted = new Map<string, number>();
  for (const line of input.items) {
    if (
      typeof line?.id !== "string" ||
      !Number.isInteger(line.quantity) ||
      line.quantity < 1 ||
      line.quantity > MAX_QUANTITY
    ) {
      return INVALID;
    }
    wanted.set(line.id, (wanted.get(line.id) ?? 0) + line.quantity);
  }
  let totalQuantity = 0;
  for (const quantity of wanted.values()) {
    if (quantity > MAX_QUANTITY) return INVALID;
    totalQuantity += quantity;
  }
  // Cheap check before touching the database.
  if (totalQuantity > MAX_TOTAL_QUANTITY) {
    return { ok: false, error: "ORDER_TOO_LARGE" };
  }

  try {
    const restaurant = await prisma.restaurant.findUnique({
      where: { slug: input.slug },
      select: { id: true },
    });
    if (!restaurant) return INVALID;

    const table = await prisma.diningTable.findUnique({
      where: {
        restaurantId_number: {
          restaurantId: restaurant.id,
          number: input.tableNumber,
        },
      },
    });
    if (!table) return INVALID;

    // Abuse limits: counted in the database, time-bounded, soft (see lib/order-limits.ts).
    // The table was looked up inside this restaurant, so table.id is safe to count by.
    const now = Date.now();
    const pendingSince = new Date(now - PENDING_WINDOW_MS);
    const hourSince = new Date(now - HOUR_MS);
    const [pendingAtTable, ordersAtTableThisHour, pendingAtRestaurant] = await Promise.all([
      prisma.order.count({
        where: {
          restaurantId: restaurant.id,
          tableId: table.id,
          status: "PENDING",
          createdAt: { gte: pendingSince },
        },
      }),
      prisma.order.count({
        where: { restaurantId: restaurant.id, tableId: table.id, createdAt: { gte: hourSince } },
      }),
      prisma.order.count({
        where: { restaurantId: restaurant.id, status: "PENDING", createdAt: { gte: pendingSince } },
      }),
    ]);

    const tripped = [
      pendingAtTable >= MAX_PENDING_PER_TABLE && "pending-per-table",
      ordersAtTableThisHour >= MAX_ORDERS_PER_TABLE_PER_HOUR && "orders-per-table-per-hour",
      pendingAtRestaurant >= MAX_PENDING_PER_RESTAURANT && "pending-per-restaurant",
    ].filter(Boolean);
    if (tripped.length > 0) {
      console.warn(
        `placeOrder limit hit: restaurant=${input.slug} table=${input.tableNumber} limit=${tripped.join(",")}`,
      );
      // One generic code for every cap, so callers can't tell which limit tripped.
      return { ok: false, error: "TOO_MANY_ORDERS" };
    }

    const menuItems = await prisma.menuItem.findMany({
      where: {
        id: { in: [...wanted.keys()] },
        restaurantId: restaurant.id,
        isAvailable: true,
      },
    });
    if (menuItems.length !== wanted.size) {
      return {
        ok: false,
        error: "ITEMS_UNAVAILABLE",
      };
    }

    const order = await prisma.order.create({
      data: {
        restaurantId: restaurant.id,
        tableId: table.id,
        items: {
          create: menuItems.map((m) => ({
            name: m.name,
            unitPrice: m.price,
            quantity: wanted.get(m.id)!,
            menuItemId: m.id,
          })),
        },
      },
    });

    return { ok: true, orderId: order.id };
  } catch (error) {
    console.error("placeOrder failed", error);
    return { ok: false, error: "SERVER_ERROR" };
  }
}