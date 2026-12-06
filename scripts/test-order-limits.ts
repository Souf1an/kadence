// Tests the abuse limits in placeOrder against the real database, inside throwaway
// restaurants created (and deleted) by this script. Real data is never read or touched.
// Run: npx tsx --env-file=.env scripts/test-order-limits.ts
import { randomBytes } from "node:crypto";
import { Client } from "pg";
import { prisma } from "../lib/prisma";
import { isRemovedItemError } from "../lib/order-fk";
import { placeOrder } from "../lib/place-order";
import { HOUR_MS, MAX_PENDING_PER_RESTAURANT, PENDING_WINDOW_MS } from "../lib/order-limits";
import { generateTableCode } from "../lib/table-code";
import { PG_SESSION_OPTIONS } from "../lib/db-session";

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

// A real race: the row is deleted in a second session that has not committed yet, so placeOrder still
// reads it; its insert then waits on the foreign-key check (seen through pg_blocking_pids), the delete
// commits, and the insert fails. Returns the public response and whether the insert was seen waiting.
async function orderDuringDelete(deleteSql: string, id: string, place: () => ReturnType<typeof placeOrder>) {
  const deleter = new Client({ connectionString: process.env.DIRECT_URL, options: PG_SESSION_OPTIONS });
  const watcher = new Client({ connectionString: process.env.DIRECT_URL, options: PG_SESSION_OPTIONS });
  await Promise.all([deleter.connect(), watcher.connect()]);
  try {
    const pid = (await deleter.query<{ pid: number }>("SELECT pg_backend_pid() AS pid")).rows[0].pid;
    await deleter.query("BEGIN");
    const deleted = (await deleter.query(deleteSql, [id])).rowCount;
    let answered = false;
    const pending = place().finally(() => { answered = true; });
    let blocked = "";
    for (const end = Date.now() + 8_000; !blocked && !answered && Date.now() < end; ) {
      const r = await watcher.query<{ q: string }>("SELECT left(query, 60) AS q FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid))", [pid]);
      blocked = r.rows[0]?.q ?? "";
      if (!blocked) await new Promise((x) => setTimeout(x, 100));
    }
    await deleter.query("COMMIT");
    return { deleted, blocked: /^INSERT INTO "public"\."(Order|OrderItem|OrderItemChoice)"/.test(blocked), response: JSON.stringify(await pending) };
  } finally {
    await deleter.query("ROLLBACK").catch(() => {});
    await Promise.all([deleter.end(), watcher.end()]);
  }
}
const UNAVAILABLE = JSON.stringify({ ok: false, error: "ITEMS_UNAVAILABLE" });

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
    await prisma.order.update({ where: { id: first.id }, data: { status: "PREPARING", statusChangedAt: new Date() } });
    check("after one moves to PREPARING, next succeeds", await order(slug, 3, one), "ok");

    // ---- 4. Hourly per table -----------------------------------------------
    console.log("\n4. Hourly per table");
    await prisma.order.createMany({
      data: Array.from({ length: 10 }, () => ({
        restaurantId: r.id,
        tableId: tableId(4),
        status: "SERVED" as const,
        createdAt: ago(5 * MINUTE),
        statusChangedAt: ago(5 * MINUTE),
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

    // ---- 7. Removed while the order was being placed -----------------------
    console.log("\n7. Removed between the read and the insert");
    const demo = await prisma.restaurant.create({ data: { name: "RL Test Demo", slug: `rl-test-demo-${suffix}`, isDemo: true } });
    ids.push(demo.id);
    const demoTable = await prisma.diningTable.create({ data: { restaurantId: demo.id, number: 1, code: generateTableCode() } });
    const demoCat = await prisma.category.create({ data: { name: "Test", restaurantId: demo.id } });
    const dishIn = (restaurantId: string, categoryId: string, name: string) =>
      prisma.menuItem.create({ data: { name, price: 1000, restaurantId, categoryId } });
    for (const [kind, target, targetSlug, code] of [
      ["real", { r: r.id, c: cat.id }, slug, codes.get(7)!],
      ["demo", { r: demo.id, c: demoCat.id }, demo.slug, demoTable.code],
    ] as const) {
      const dish = await dishIn(target.r, target.c, "Removed dish");
      const gone = await orderDuringDelete('DELETE FROM "MenuItem" WHERE "id" = $1', dish.id,
        () => placeOrder({ slug: targetSlug, tableCode: code, items: [{ id: dish.id, quantity: 1 }] }));
      check(`${kind}: dish deleted during the order: the insert waited on the delete (${gone.deleted} row)`, gone.blocked && gone.deleted === 1, true);
      check(`${kind}: ...the whole response is exactly the code`, gone.response, UNAVAILABLE);

      const kept = await dishIn(target.r, target.c, "Kept dish");
      const group = await prisma.optionGroup.create({ data: { menuItemId: kept.id, name: "Sauce", required: false, sortOrder: 0 } });
      const choice = await prisma.optionChoice.create({ data: { groupId: group.id, name: "Pesto", priceDelta: 0, sortOrder: 0 } });
      const noChoice = await orderDuringDelete('DELETE FROM "OptionChoice" WHERE "id" = $1', choice.id,
        () => placeOrder({ slug: targetSlug, tableCode: code, items: [{ id: kept.id, quantity: 1, choiceIds: [choice.id] }] }));
      check(`${kind}: choice deleted during the order: the insert waited on the delete (${noChoice.deleted} row)`, noChoice.blocked && noChoice.deleted === 1, true);
      check(`${kind}: ...the whole response is exactly the code`, noChoice.response, UNAVAILABLE);
      check(`${kind}: nothing was written by either order`, await prisma.order.count({ where: { restaurantId: target.r, items: { some: { menuItem: { id: { in: [dish.id, kept.id] } } } } } })
        + await prisma.orderItem.count({ where: { name: { in: ["Removed dish", "Kept dish"] }, order: { restaurantId: target.r } } }), 0);
    }
    // Another foreign key stays a generic error: here the order's table.
    const tableGone = await orderDuringDelete('DELETE FROM "DiningTable" WHERE "id" = $1', tableId(8),
      () => placeOrder({ slug, tableCode: codes.get(8)!, items: one }));
    check("table deleted during the order: the insert waited on the delete", tableGone.blocked, true);
    check("...and the answer stays the generic error", tableGone.response, JSON.stringify({ ok: false, error: "SERVER_ERROR" }));
    const fk = (index: string, code = "P2003") => isRemovedItemError({ code, meta: { driverAdapterError: { cause: { constraint: { index } } } } });
    check("mapped by constraint name: dish and choice only; order, table and other codes are not",
      [fk("OrderItem_menuItemId_fkey"), fk("OrderItemChoice_optionChoiceId_fkey"), fk("OrderItem_orderId_fkey"), fk("Order_tableId_fkey"),
        fk("OrderItem_menuItemId_fkey", "P2002"), isRemovedItemError({ code: "P2003" }), isRemovedItemError(null)].join(),
      "true,true,false,false,false,false,false");

    // ---- 5. Pending per restaurant -----------------------------------------
    console.log("\n5. Pending per restaurant");
    // Move every earlier order out of all windows so only the orders below count.
    await prisma.order.updateMany({
      where: { restaurantId: r.id },
      data: { status: "SERVED", createdAt: ago(3 * HOUR_MS), statusChangedAt: ago(3 * HOUR_MS) },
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
