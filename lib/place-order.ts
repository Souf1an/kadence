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
import { isValidTableCode } from "@/lib/table-code";
import { normalizeNote } from "@/lib/order-note";
import { orderIsShort } from "@/lib/stock-availability";

type OrderError =
  | "INVALID_ORDER"
  | "ITEMS_UNAVAILABLE"
  | "ORDER_TOO_LARGE"
  | "TOO_MANY_ORDERS"
  | "OPTION_REQUIRED"
  | "CHOICE_UNAVAILABLE"
  | "NOTE_TOO_LONG"
  | "SERVER_ERROR";
type Result = { ok: true; orderId: string } | { ok: false; error: OrderError };

// choiceIds and note are optional, so older callers ({ id, quantity }) keep working.
type InputLine = { id: string; quantity: number; choiceIds?: string[]; note?: string };
type Input = {
  slug: string;
  tableCode: string;
  items: InputLine[];
};

const MAX_LINES = 30;
const MAX_QUANTITY = 20;
// A dish has at most 3 option groups (lib/menu-options-core.ts), one choice each.
const MAX_CHOICES_PER_LINE = 3;
const MAX_ID_LENGTH = 64;
const INVALID: Result = { ok: false, error: "INVALID_ORDER" };

type Line = { id: string; choiceIds: string[]; note: string | null; quantity: number };

export async function placeOrder(input: Input): Promise<Result> {
  if (
    typeof input?.slug !== "string" ||
    !isValidTableCode(input.tableCode) ||
    !Array.isArray(input.items) ||
    input.items.length === 0 ||
    input.items.length > MAX_LINES
  ) {
    return INVALID;
  }

  // Validate every line, then merge lines that are the same dish with the same SET of
  // choices and the same normalized note. Different choices or notes stay separate lines.
  const lines = new Map<string, Line>();
  for (const line of input.items) {
    if (
      typeof line?.id !== "string" ||
      !Number.isInteger(line.quantity) ||
      line.quantity < 1 ||
      line.quantity > MAX_QUANTITY
    ) {
      return INVALID;
    }
    const raw = line.choiceIds ?? [];
    if (
      !Array.isArray(raw) ||
      raw.length > MAX_CHOICES_PER_LINE ||
      raw.some((c) => typeof c !== "string" || c.length === 0 || c.length > MAX_ID_LENGTH) ||
      new Set(raw).size !== raw.length
    ) {
      return INVALID;
    }
    if (line.note !== undefined && typeof line.note !== "string") return INVALID;
    const note = normalizeNote(line.note);
    if (!note.ok) return { ok: false, error: note.error };

    const choiceIds = [...raw].sort();
    const key = JSON.stringify([line.id, choiceIds, note.note]);
    const existing = lines.get(key);
    if (existing) existing.quantity += line.quantity;
    else lines.set(key, { id: line.id, choiceIds, note: note.note, quantity: line.quantity });
  }
  let totalQuantity = 0;
  for (const line of lines.values()) {
    if (line.quantity > MAX_QUANTITY) return INVALID;
    totalQuantity += line.quantity;
  }
  // Cheap check before touching the database.
  if (totalQuantity > MAX_TOTAL_QUANTITY) {
    return { ok: false, error: "ORDER_TOO_LARGE" };
  }

  try {
    const restaurant = await prisma.restaurant.findUnique({
      where: { slug: input.slug },
      select: { id: true, autoHideOutOfStock: true },
    });
    if (!restaurant) return INVALID;

    // The code must belong to THIS restaurant: another restaurant's code is invalid here.
    const table = await prisma.diningTable.findFirst({
      where: { code: input.tableCode, restaurantId: restaurant.id },
      select: { id: true, number: true },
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
        `placeOrder limit hit: restaurant=${input.slug} table=${table.number} limit=${tripped.join(",")}`,
      );
      // One generic code for every cap, so callers can't tell which limit tripped.
      return { ok: false, error: "TOO_MANY_ORDERS" };
    }

    // Dishes of THIS restaurant only, with their option groups and ALL their choices (the
    // availability is checked below). Allowlist select: never recipeNotes.
    const dishIds = [...new Set([...lines.values()].map((l) => l.id))];
    const menuItems = await prisma.menuItem.findMany({
      where: { id: { in: dishIds }, restaurantId: restaurant.id, isAvailable: true },
      select: {
        id: true,
        name: true,
        price: true,
        optionGroups: {
          orderBy: [{ sortOrder: "asc" }, { id: "asc" }],
          select: {
            id: true,
            name: true,
            required: true,
            choices: { select: { id: true, name: true, priceDelta: true, isAvailable: true } },
          },
        },
      },
    });
    if (menuItems.length !== dishIds.length) {
      return { ok: false, error: "ITEMS_UNAVAILABLE" };
    }
    const dishes = new Map(menuItems.map((m) => [m.id, m]));

    // A required group with no available choice makes the dish not orderable.
    for (const dish of menuItems) {
      if (dish.optionGroups.some((g) => g.required && !g.choices.some((c) => c.isAvailable))) {
        return { ok: false, error: "ITEMS_UNAVAILABLE" };
      }
    }

    const rows = [];
    for (const line of lines.values()) {
      const dish = dishes.get(line.id)!;
      // Only THIS dish's choices are known here. An id from another dish or another
      // restaurant is simply unknown: the same INVALID_ORDER, so nothing is revealed.
      const byId = new Map(
        dish.optionGroups.flatMap((g, position) =>
          g.choices.map((c) => [c.id, { group: g, position, choice: c }] as const)),
      );
      const picked = line.choiceIds.map((id) => byId.get(id));
      if (picked.some((p) => p === undefined)) return INVALID;
      const chosen = picked as NonNullable<(typeof picked)[number]>[];
      if (new Set(chosen.map((p) => p.group.id)).size !== chosen.length) return INVALID; // two in one group
      if (chosen.some((p) => !p.choice.isAvailable)) return { ok: false, error: "CHOICE_UNAVAILABLE" };
      const covered = new Set(chosen.map((p) => p.group.id));
      if (dish.optionGroups.some((g) => g.required && !covered.has(g.id))) {
        return { ok: false, error: "OPTION_REQUIRED" };
      }

      chosen.sort((a, b) => a.position - b.position);
      rows.push({
        // Price computed ONLY here: the dish price plus the chosen extras (all from the database).
        name: dish.name,
        unitPrice: dish.price + chosen.reduce((sum, p) => sum + p.choice.priceDelta, 0),
        quantity: line.quantity,
        menuItemId: dish.id,
        note: line.note,
        // Snapshot with default-language names, like the dish name (receipts survive edits).
        choices: {
          create: chosen.map((p) => ({
            groupName: p.group.name,
            choiceName: p.choice.name,
            priceDelta: p.choice.priceDelta,
            optionChoiceId: p.choice.id,
            sortOrder: p.position,
          })),
        },
      });
    }

    // Stock (only when the owner turned auto-hide on): the WHOLE order's need per ingredient,
    // quantity x (base + chosen choices), must be on hand. Soft check: simultaneous orders may
    // slightly overshoot (accepted). Customers only learn ITEMS_UNAVAILABLE, never which or why.
    if (
      restaurant.autoHideOutOfStock &&
      (await orderIsShort(restaurant.id, [...lines.values()].map((l) => ({ menuItemId: l.id, choiceIds: l.choiceIds, quantity: l.quantity }))))
    ) {
      return { ok: false, error: "ITEMS_UNAVAILABLE" };
    }

    // One nested write: the order, its lines and their choice snapshots together.
    const order = await prisma.order.create({
      data: { restaurantId: restaurant.id, tableId: table.id, items: { create: rows } },
      select: { id: true },
    });

    return { ok: true, orderId: order.id };
  } catch (error) {
    // Name and code only: an error object can carry the submitted data (notes included).
    const e = error as { name?: string; code?: string };
    console.error("placeOrder failed", { name: e?.name, code: e?.code });
    return { ok: false, error: "SERVER_ERROR" };
  }
}
