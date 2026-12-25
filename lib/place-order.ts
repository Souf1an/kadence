"use server";

// The phone sends through app/api/r/place-order (not as a server action: actions are queued one at a time,
// so a second try would wait behind a request that never answers).
import { createHash } from "node:crypto";
import { prisma } from "@/lib/prisma";
import type { Prisma } from "@/app/generated/prisma/client";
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
import { isRemovedItemError } from "@/lib/order-fk";
import { gateRestaurant, RestaurantBusy } from "@/lib/restaurant-lock";
import { demoResetRunning } from "@/lib/demo-write-gate";
import { boundIdleInTransaction } from "@/lib/tx-idle";
import { STAFF_TX_OPTIONS } from "@/lib/tx-options";

type OrderError =
  | "INVALID_ORDER"
  | "ITEMS_UNAVAILABLE"
  | "ORDER_TOO_LARGE"
  | "TOO_MANY_ORDERS"
  | "OPTION_REQUIRED"
  | "CHOICE_UNAVAILABLE"
  | "NOTE_TOO_LONG"
  | "DEMO_RESETTING"
  | "PRICE_CHANGED"
  | "SERVER_ERROR";
type Result = { ok: true; orderId: string } | { ok: false; error: OrderError };

// choiceIds and note are optional, so older callers ({ id, quantity }) keep working.
type InputLine = { id: string; quantity: number; choiceIds?: string[]; note?: string };
type Input = {
  slug: string;
  tableCode: string;
  items: InputLine[];
  // One basket, one key (lib/basket.ts): sending it again can never make a second order.
  requestKey?: string;
  // The total on the customer's screen. Only compared, never used: the price is always computed here.
  expectedTotal?: number;
};

const MAX_LINES = 30;
const MAX_QUANTITY = 20;
// A dish has at most 3 option groups (lib/menu-options-core.ts), one choice each.
const MAX_CHOICES_PER_LINE = 3;
const MAX_ID_LENGTH = 64;
const INVALID: Result = { ok: false, error: "INVALID_ORDER" };
const REQUEST_KEY = /^[0-9a-f]{32}$/;

// The order's id comes from the table code and the phone's random key, so the primary key itself refuses
// a second copy (no column, no migration). Still unguessable: the key holds 128 random bits.
function orderIdFor(tableCode: string, requestKey: string): string {
  const h = createHash("sha256").update(`order:${tableCode}:${requestKey}`).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

type Line = { id: string; choiceIds: string[]; note: string | null; quantity: number };

export async function placeOrder(input: Input): Promise<Result> {
  if (
    typeof input?.slug !== "string" ||
    !isValidTableCode(input.tableCode) ||
    !Array.isArray(input.items) ||
    input.items.length === 0 ||
    input.items.length > MAX_LINES ||
    (input.requestKey !== undefined && !(typeof input.requestKey === "string" && REQUEST_KEY.test(input.requestKey))) ||
    (input.expectedTotal !== undefined && !Number.isInteger(input.expectedTotal))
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

  const orderId = input.requestKey === undefined ? undefined : orderIdFor(input.tableCode, input.requestKey);
  // A refusal is only true if this basket was not already saved, by an earlier send whose answer was lost
  // or by a parallel one (a double tap). If that cannot be checked, the answer is "we do not know".
  const settle = async (result: Result): Promise<Result> => {
    if (result.ok || orderId === undefined) return result;
    try {
      const saved = await prisma.order.findFirst({
        where: { id: orderId, restaurant: { slug: input.slug }, table: { code: input.tableCode } },
        select: { id: true },
      });
      return saved ? { ok: true, orderId: saved.id } : result;
    } catch {
      return { ok: false, error: "SERVER_ERROR" };
    }
  };

  try {
    const restaurant = await prisma.restaurant.findUnique({
      where: { slug: input.slug },
      select: { id: true, autoHideOutOfStock: true, isDemo: true }, // isDemo: same statement, for the gate below
    });
    if (!restaurant) return INVALID;

    // Everything after the restaurant lookup runs against `db`: the client itself for a real restaurant
    // (exactly the statements as before), or, in a DEMO restaurant, a transaction whose FIRST row lock is
    // the restaurant gate (lib/restaurant-lock.ts). The gate therefore comes right after the lookup, so
    // during a reset the customer gets DEMO_RESETTING within the gate's lock_timeout and nothing is written.
    const placeWith = async (db: Prisma.TransactionClient): Promise<Result> => {
      // The code must belong to THIS restaurant: another restaurant's code is invalid here.
      const table = await db.diningTable.findFirst({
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
        db.order.count({
          where: {
            restaurantId: restaurant.id,
            tableId: table.id,
            status: "PENDING",
            createdAt: { gte: pendingSince },
          },
        }),
        db.order.count({
          where: { restaurantId: restaurant.id, tableId: table.id, createdAt: { gte: hourSince } },
        }),
        db.order.count({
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
      const menuItems = await db.menuItem.findMany({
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

      // A price that moved since the customer saw it is shown to them first, never charged silently.
      if (input.expectedTotal !== undefined && rows.reduce((sum, r) => sum + r.unitPrice * r.quantity, 0) !== input.expectedTotal) {
        return { ok: false, error: "PRICE_CHANGED" };
      }

      // One nested write: the order, its lines and their choice snapshots together.
      const order = await db.order.create({ data: { id: orderId, restaurantId: restaurant.id, tableId: table.id, items: { create: rows } }, select: { id: true } });
      return { ok: true, orderId: order.id };
    };
    if (!restaurant.isDemo) return await settle(await placeWith(prisma));
    // DEMO only: the reset check (lib/demo-write-gate.ts, one read-only statement on pg_locks) before the
    // gate. While a reset runs, the customer gets DEMO_RESETTING at once and no connection waits on the
    // gate; the gate stays as the backstop for a reset that starts right after this check.
    if (await demoResetRunning(input.slug)) return await settle({ ok: false, error: "DEMO_RESETTING" }); // the slug it was found by
    return await settle(await prisma.$transaction(async (tx) => {
      await boundIdleInTransaction(tx); // lib/tx-idle.ts
      await gateRestaurant(tx, restaurant.id, "share", true); // FIRST row lock (lib/restaurant-lock.ts)
      return placeWith(tx);
    }, STAFF_TX_OPTIONS));
  } catch (error) {
    if (error instanceof RestaurantBusy) return settle({ ok: false, error: "DEMO_RESETTING" }); // only demos are gated
    // A dish or choice deleted after it was read: the same answer as one already gone, with no details.
    if (isRemovedItemError(error)) return settle({ ok: false, error: "ITEMS_UNAVAILABLE" });
    // Name and code only: an error object can carry the submitted data (notes included).
    const e = error as { name?: string; code?: string };
    // P2002 with a key: the other copy of this send got there first. Expected, settled below.
    if (!(orderId !== undefined && e?.code === "P2002")) console.error("placeOrder failed", { name: e?.name, code: e?.code });
    return settle({ ok: false, error: "SERVER_ERROR" });
  }
}
