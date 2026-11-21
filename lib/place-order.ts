"use server";

import { prisma } from "@/lib/prisma";

type OrderError = "INVALID_ORDER" | "ITEMS_UNAVAILABLE" | "SERVER_ERROR";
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
  for (const quantity of wanted.values()) {
    if (quantity > MAX_QUANTITY) return INVALID;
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