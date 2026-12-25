// Ordering on bad Wi-Fi, without a browser: one basket key can never make two orders (lib/place-order.ts),
// and what the phone concludes from an answer, a missing one or a changed menu (lib/basket.ts).
// Throwaway restaurants, cleaned up with proof.
//
//   npx tsx --env-file=.env scripts/test-order-retry.ts
import { randomBytes } from "node:crypto";
import { prisma } from "../lib/prisma";
import { placeOrder } from "../lib/place-order";
import { newRequestKey, reconcile, sendOrder, type BasketLine } from "../lib/basket";
import type { MenuDish } from "../components/menu-with-cart";
import { generateTableCode } from "../lib/table-code";
import { purgeTestData } from "./test-cleanup";
import { reportFailure } from "./test-report";

let checks = 0;
let failures = 0;
function check(label: string, ok: boolean, detail = "") {
  checks++;
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${!ok && detail ? `  (${detail})` : ""}`);
}
const restaurantIds: string[] = [];

async function setup(isDemo: boolean) {
  const r = await prisma.restaurant.create({ data: { name: "Retry", slug: `retry-test-${isDemo ? "demo-" : ""}${randomBytes(4).toString("hex")}`, isDemo }, select: { id: true, slug: true } });
  restaurantIds.push(r.id);
  const cat = await prisma.category.create({ data: { restaurantId: r.id, name: "Mains" }, select: { id: true } });
  const dish = await prisma.menuItem.create({ data: { restaurantId: r.id, categoryId: cat.id, name: "Soup", price: 3000 }, select: { id: true } });
  const table = async (number: number) => (await prisma.diningTable.create({ data: { restaurantId: r.id, number, code: generateTableCode() }, select: { code: true } })).code;
  return { ...r, dishId: dish.id, table1: await table(1), table2: await table(2) };
}

async function server(isDemo: boolean) {
  const kind = isDemo ? "demo (gated transaction)" : "real";
  console.log(`\n== placeOrder with a basket key, ${kind} restaurant`);
  const s = await setup(isDemo);
  const count = () => prisma.order.count({ where: { restaurantId: s.id } });
  const send = (requestKey: string, more: { tableCode?: string; expectedTotal?: number; quantity?: number } = {}) =>
    placeOrder({ slug: s.slug, tableCode: more.tableCode ?? s.table1, requestKey, expectedTotal: more.expectedTotal, items: [{ id: s.dishId, quantity: more.quantity ?? 1 }] });
  const id = (r: Awaited<ReturnType<typeof placeOrder>>) => (r.ok ? r.orderId : r.error);

  const key = newRequestKey();
  const first = await send(key);
  const again = await send(key);
  check(`DOUBLE ORDER: the same basket sent again -> the same order, ${await count()} row(s)`, first.ok && again.ok && id(first) === id(again) && (await count()) === 1, `${id(first)} / ${id(again)}`);
  check("the order id is a UUID that is not the key", first.ok && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-a[0-9a-f]{3}-[0-9a-f]{12}$/.test(first.orderId) && first.orderId.replace(/-/g, "") !== key);

  const twin = newRequestKey();
  const parallel = await Promise.all([1, 2, 3, 4, 5].map(() => send(twin)));
  check(`DOUBLE ORDER: 5 sends of one basket at the same moment -> one new order (${await count()} rows)`, parallel.every((r) => r.ok) && new Set(parallel.map(id)).size === 1 && (await count()) === 2, parallel.map(id).join());

  await send(newRequestKey());
  check("another basket key is another order", (await count()) === 3);
  // Three are now pending: the table is at its cap.
  check("at the pending cap: sending a SAVED basket again still says it was sent", id(await send(key)) === id(first) && (await count()) === 3);
  const capped = await send(newRequestKey());
  check("at the pending cap: a new basket is refused", !capped.ok && capped.error === "TOO_MANY_ORDERS" && (await count()) === 3, id(capped));

  const other = await send(key, { tableCode: s.table2 });
  check("the same key at another table is that table's own order", other.ok && id(other) !== id(first) && (await count()) === 4, id(other));

  await prisma.order.updateMany({ where: { restaurantId: s.id }, data: { status: "SERVED", statusChangedAt: new Date() } });
  await prisma.menuItem.update({ where: { id: s.dishId }, data: { isAvailable: false } });
  check("the dish was withdrawn after the save: sending again still says it was sent", id(await send(key)) === id(first) && (await count()) === 4);
  const gone = await send(newRequestKey());
  check("...and a new basket with it is refused", !gone.ok && gone.error === "ITEMS_UNAVAILABLE", id(gone));
  await prisma.menuItem.update({ where: { id: s.dishId }, data: { isAvailable: true, price: 3500 } });
  const moved = await send(newRequestKey(), { expectedTotal: 3000 });
  check("a price that moved is refused, not charged silently", !moved.ok && moved.error === "PRICE_CHANGED" && (await count()) === 4, id(moved));
  const agreed = await send(newRequestKey(), { expectedTotal: 7000, quantity: 2 });
  const line = agreed.ok ? await prisma.orderItem.findFirst({ where: { orderId: agreed.orderId } }) : null;
  check("the total the customer saw, when right, goes through at the server's price", line?.unitPrice === 3500 && line.quantity === 2, id(agreed));
  const bad = await send("not-a-key");
  check("a malformed key is refused", !bad.ok && bad.error === "INVALID_ORDER", id(bad));
}

async function phone() {
  console.log("\n== The phone: what an answer means");
  const real = globalThis.fetch;
  const answer = async (reply: (signal: AbortSignal) => Promise<Response>) => {
    globalThis.fetch = ((_: unknown, init: RequestInit) => reply(init.signal!)) as typeof fetch;
    return (await sendOrder({}, 100)).kind;
  };
  try {
    check("ok -> sent", (await answer(async () => Response.json({ ok: true, orderId: "x" }))) === "sent");
    check("a business refusal -> refused", (await answer(async () => Response.json({ ok: false, error: "TOO_MANY_ORDERS" }))) === "refused");
    check("SERVER_ERROR -> unknown", (await answer(async () => Response.json({ ok: false, error: "SERVER_ERROR" }))) === "unknown");
    check("HTTP 500 -> unknown", (await answer(async () => new Response("no", { status: 500 }))) === "unknown");
    check("a sign-in page of the Wi-Fi (HTML, 200) -> unknown", (await answer(async () => new Response("<html>"))) === "unknown");
    check("no network -> unknown", (await answer(async () => Promise.reject(new TypeError("fetch failed")))) === "unknown");
    check("no answer within the time limit -> unknown", (await answer((signal) => new Promise((_, no) => signal.addEventListener("abort", () => no(new Error("aborted")))))) === "unknown");
  } finally {
    globalThis.fetch = real;
  }

  console.log("\n== The phone: a stored basket against the menu");
  const dish: MenuDish = { id: "d", name: "Soup", description: null, price: 3000, orderable: true, imageUrl: null, thumbUrl: null, groups: [{ id: "g", name: "Size", required: false, choices: [{ id: "c", name: "Big", priceDelta: 500, isAvailable: true }] }] };
  const lines: BasketLine[] = [{ key: "k", dishId: "d", choiceIds: ["c"], note: "no salt", quantity: 2, name: "Soup", unitPrice: 3500 }];
  const run = (d?: MenuDish) => reconcile(lines, new Map(d ? [[d.id, d]] : []));
  check("nothing changed -> the same lines, nothing to say", run(dish).lines === lines && run(dish).changes.length === 0);
  const dearer = run({ ...dish, price: 3200 });
  check("a new price is taken, reported old and new, the note stays", dearer.lines[0].unitPrice === 3700 && dearer.lines[0].note === "no salt" && JSON.stringify(dearer.changes) === JSON.stringify([{ kind: "price", name: "Soup", from: 3500, to: 3700 }]), JSON.stringify(dearer));
  const removed = (d?: MenuDish) => run(d).lines.length === 0 && run(d).changes[0]?.kind === "removed";
  check("a removed dish is taken out and named", removed() && run().changes[0].name === "Soup");
  check("an unorderable dish is taken out", removed({ ...dish, orderable: false }));
  check("a sold-out choice takes the line out", removed({ ...dish, groups: [{ ...dish.groups[0], choices: [{ ...dish.groups[0].choices[0], isAvailable: false }] }] }));
  check("a newly required choice takes the line out", removed({ ...dish, groups: [...dish.groups, { id: "g2", name: "Bread", required: true, choices: [] }] }));
}

async function main() {
  try {
    await server(false);
    await server(true);
    await phone();
  } catch (error) {
    failures++;
    reportFailure("unexpected error", error);
  } finally {
    try {
      await purgeTestData(prisma, { restaurantIds });
      check("cleanup: no test restaurant left", (await prisma.restaurant.count({ where: { id: { in: restaurantIds } } })) === 0);
    } catch (error) {
      failures++;
      reportFailure("cleanup error", error);
    }
    await prisma.$disconnect();
  }
  console.log(`\n${checks - failures} of ${checks} checks passed.`);
  if (failures > 0) process.exit(1);
}

main();
