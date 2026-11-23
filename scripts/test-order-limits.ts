// Tests the abuse limits in placeOrder against the real database, inside throwaway
// restaurants created (and deleted) by this script. Real data is never read or touched.
// Run: npx tsx --env-file=.env scripts/test-order-limits.ts
import { randomBytes } from "node:crypto";
import { prisma } from "../lib/prisma";
import { placeOrder } from "../lib/place-order";
import { HOUR_MS, MAX_PENDING_PER_RESTAURANT, PENDING_WINDOW_MS } from "../lib/order-limits";
import { generateTableCode } from "../lib/table-code";

let failures = 0;
function check(label: string, actual: unknown, expected: unknown) {
  const ok = actual === expected;
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${ok ? "" : `  (expected ${expected}, got ${actual})`}`);
}

// Table number -> code for the test restaurant (filled during setup).
const codes = new Map<number, string>();
// A well-formed code that belongs to no table.
const UNKNOWN_CODE = "zzzzzzzzzz";

// "ok" for success, otherwise the error code. Tests name tables by number for
// readability; placeOrder receives that table's code, as a real customer would.
type Line = { id: string; quantity: number };
async function order(slug: string, tableNumber: number, items: Line[]) {
  const tableCode = codes.get(tableNumber) ?? UNKNOWN_CODE;
  const r = await placeOrder({ slug, tableCode, items });
  return r.ok ? "ok" : r.error;
}

const ago = (ms: number) => new Date(Date.now() - ms);
const MINUTE = 60 * 1000;

async function main() {
  const suffix = randomBytes(4).toString("hex");
  const slug = `rl-test-${suffix}`;
  const ids: string[] = [];

  try {
    // ---- Setup -------------------------------------------------------------
    const r = await prisma.restaurant.create({ data: { name: "RL Test", slug } });
    ids.push(r.id);
    const other = await prisma.restaurant.create({
      data: { name: "RL Test Other", slug: `rl-test-other-${suffix}` },
    });
    ids.push(other.id);

    // Tables 1-60 in the test restaurant.
    await prisma.diningTable.createMany({
      data: Array.from({ length: 60 }, (_, i) => ({
        restaurantId: r.id,
        number: i + 1,
        code: generateTableCode(),
      })),
    });
    const tables = await prisma.diningTable.findMany({ where: { restaurantId: r.id } });
    for (const t of tables) codes.set(t.number, t.code);
    const tableId = (n: number) => tables.find((t) => t.number === n)!.id;

    const cat = await prisma.category.create({ data: { name: "Test", restaurantId: r.id } });
    // Four available dishes (a 61-total order needs 4 lines, since each line is capped at 20).
    const dishes = await Promise.all(
      [1, 2, 3, 4].map((n) =>
        prisma.menuItem.create({
          data: { name: `Dish ${n}`, price: 1000, restaurantId: r.id, categoryId: cat.id },
        }),
      ),
    );
    const [a, b, c, d] = dishes.map((x) => x.id);
    const soldOut = await prisma.menuItem.create({
      data: { name: "Sold out", price: 1000, isAvailable: false, restaurantId: r.id, categoryId: cat.id },
    });

    const otherCat = await prisma.category.create({ data: { name: "Other", restaurantId: other.id } });
    const foreign = await prisma.menuItem.create({
      data: { name: "Foreign", price: 1000, restaurantId: other.id, categoryId: otherCat.id },
    });

    const one = [{ id: a, quantity: 1 }];

    // ---- 1. Normal order ---------------------------------------------------
    console.log("\n1. Normal order");
    check("normal order succeeds", await order(slug, 1, one), "ok");

    // ---- 2. Total quantity -------------------------------------------------
    console.log("\n2. Total quantity");
    const sixty = [a, b, c].map((id) => ({ id, quantity: 20 }));
    check("total 61 -> ORDER_TOO_LARGE", await order(slug, 2, [...sixty, { id: d, quantity: 1 }]), "ORDER_TOO_LARGE");
    check("total 60 -> accepted", await order(slug, 2, sixty), "ok");

    // ---- 3. Pending per table ----------------------------------------------
    console.log("\n3. Pending per table");
    for (let i = 1; i <= 3; i++) check(`pending order ${i} succeeds`, await order(slug, 3, one), "ok");
    check("4th pending order -> TOO_MANY_ORDERS", await order(slug, 3, one), "TOO_MANY_ORDERS");
    const first = await prisma.order.findFirstOrThrow({
      where: { restaurantId: r.id, tableId: tableId(3), status: "PENDING" },
    });
    await prisma.order.update({ where: { id: first.id }, data: { status: "PREPARING" } });
    check("after one moves to PREPARING, next succeeds", await order(slug, 3, one), "ok");

    // ---- 4. Hourly per table -----------------------------------------------
    console.log("\n4. Hourly per table");
    await prisma.order.createMany({
      data: Array.from({ length: 10 }, () => ({
        restaurantId: r.id,
        tableId: tableId(4),
        status: "SERVED" as const,
        createdAt: ago(5 * MINUTE),
      })),
    });
    check("10 orders in the last hour -> TOO_MANY_ORDERS", await order(slug, 4, one), "TOO_MANY_ORDERS");
    await prisma.order.updateMany({
      where: { restaurantId: r.id, tableId: tableId(4) },
      data: { createdAt: ago(90 * MINUTE) },
    });
    check("same 10 aged 90 min -> succeeds (self-healing)", await order(slug, 4, one), "ok");

    // ---- 6. Regression (before 5, which fills the restaurant-wide cap) -----
    console.log("\n6. Regression");
    check("empty items -> INVALID_ORDER", await order(slug, 6, []), "INVALID_ORDER");
    check("quantity 0 -> INVALID_ORDER", await order(slug, 6, [{ id: a, quantity: 0 }]), "INVALID_ORDER");
    check("unknown table -> INVALID_ORDER", await order(slug, 999, one), "INVALID_ORDER");
    check(
      "item from another restaurant -> ITEMS_UNAVAILABLE",
      await order(slug, 6, [{ id: foreign.id, quantity: 1 }]),
      "ITEMS_UNAVAILABLE",
    );
    check(
      "unavailable dish -> ITEMS_UNAVAILABLE",
      await order(slug, 6, [{ id: soldOut.id, quantity: 1 }]),
      "ITEMS_UNAVAILABLE",
    );

    // ---- 5. Pending per restaurant -----------------------------------------
    console.log("\n5. Pending per restaurant");
    // Move every earlier order out of all windows so only the orders below count.
    await prisma.order.updateMany({
      where: { restaurantId: r.id },
      data: { status: "SERVED", createdAt: ago(3 * HOUR_MS) },
    });
    // 39 recent PENDING orders, at most 2 per table (tables 20-39), so no table cap trips.
    const seeded = MAX_PENDING_PER_RESTAURANT - 1;
    await prisma.order.createMany({
      data: Array.from({ length: seeded }, (_, i) => ({
        restaurantId: r.id,
        tableId: tableId(20 + Math.floor(i / 2)),
        createdAt: ago(10 * MINUTE),
      })),
    });
    check(`with ${seeded} pending, a fresh table succeeds (now ${seeded + 1})`, await order(slug, 50, one), "ok");
    check(`with ${seeded + 1} pending, another fresh table -> TOO_MANY_ORDERS`, await order(slug, 51, one), "TOO_MANY_ORDERS");
    await prisma.order.updateMany({
      where: { restaurantId: r.id, status: "PENDING" },
      data: { createdAt: ago(PENDING_WINDOW_MS + MINUTE) },
    });
    check("pending older than the 2-hour window don't count -> succeeds", await order(slug, 51, one), "ok");
  } catch (error) {
    failures++;
    console.error("FAIL  unexpected error:", error);
  } finally {
    // ---- Cleanup, in foreign-key order --------------------------------------
    const where = { restaurantId: { in: ids } };
    await prisma.orderItem.deleteMany({ where: { order: where } });
    await prisma.order.deleteMany({ where });
    await prisma.menuItem.deleteMany({ where });
    await prisma.category.deleteMany({ where });
    await prisma.diningTable.deleteMany({ where });
    await prisma.restaurant.deleteMany({ where: { id: { in: ids } } });

    const remaining = {
      restaurants: await prisma.restaurant.count({ where: { slug: { startsWith: "rl-test-" } } }),
      tables: await prisma.diningTable.count({ where }),
      categories: await prisma.category.count({ where }),
      menuItems: await prisma.menuItem.count({ where }),
      orders: await prisma.order.count({ where }),
      orderItems: await prisma.orderItem.count({ where: { order: where } }),
    };
    console.log("\nRows remaining for test restaurants:", remaining);
    if (Object.values(remaining).some((n) => n !== 0)) {
      failures++;
      console.log("FAIL  cleanup left rows behind");
    }
    await prisma.$disconnect();
  }

  console.log(failures === 0 ? "\nAll checks passed." : `\n${failures} check(s) failed.`);
  process.exitCode = failures === 0 ? 0 : 1;
}

main();
