// The public order status endpoint (app/api/order-status, lib/order-status.ts). Exits non-zero on failure.
//
//   npx tsx scripts/with-localdb.ts -- npx tsx scripts/with-server.ts scripts/test-order-status.ts
//
// On two THROWAWAY restaurants (deleted in `finally`, with proof of zero leftovers): the right caller gets
// exactly { status, statusChangedAt }; a wrong table code, another table, another restaurant or a wrong id
// get one identical 404; nothing else leaks; every answer is no-store; order ids from placeOrder are random
// UUIDs; the three rate limits (address + order, address, global) answer 429. Local only for the fake client addresses it uses.
import { randomBytes } from "node:crypto";
import { prisma } from "../lib/prisma";
import { placeOrder } from "../lib/place-order";
import { ORDER_STATUS_LIMITS, orderStatusKeys } from "../lib/order-status";
import { purgeTestData } from "./test-cleanup";

const BASE = process.env.BASE_URL;
let failures = 0;
let checks = 0;
function check(label: string, ok: boolean, detail = "") {
  checks++;
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${!ok && detail ? `  (${detail})` : ""}`);
}

const suffix = randomBytes(4).toString("hex");
const restaurantIds: string[] = [];
const ips = ["203.0.113.71", "203.0.113.72", "203.0.113.73"]; // documentation range (RFC 5737)
const keysOf = (ip: string, orderId: string) => orderStatusKeys(new Headers({ "x-forwarded-for": ip }), orderId);
const keys = new Set(["order-status:global", "order-status:unknown", ...ips.map((ip) => keysOf(ip, "-").client)]);
/** Fills a bucket to its limit in the current window, instead of sending that many requests. */
const fill = (key: string, count: number) =>
  prisma.$executeRaw`INSERT INTO "ThrottleBucket" ("key", "count", "windowStart") VALUES (${key}, ${count}, now())
    ON CONFLICT ("key") DO UPDATE SET "count" = ${count}, "windowStart" = now()`;
const NOTE = `private-note-${suffix}`;

async function make(n: number) {
  const r = await prisma.restaurant.create({ data: { name: `Status ${suffix}`, slug: `status-test-${n}-${suffix}` }, select: { id: true, slug: true } });
  restaurantIds.push(r.id);
  const table = (number: number) =>
    prisma.diningTable.create({ data: { restaurantId: r.id, number, code: randomBytes(8).toString("hex").slice(0, 12) }, select: { code: true } });
  const category = await prisma.category.create({ data: { restaurantId: r.id, name: "Mains" } });
  const dish = await prisma.menuItem.create({ data: { restaurantId: r.id, categoryId: category.id, name: `Secret dish ${suffix}`, price: 1234 } });
  return { ...r, t1: (await table(1)).code, t2: (await table(2)).code, dishId: dish.id };
}

async function ask(body: unknown, ip = ips[0]) {
  const res = await fetch(`${BASE}/api/order-status`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-forwarded-for": ip },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, text, noStore: res.headers.get("cache-control") === "no-store" };
}

async function main() {
  if (!BASE) throw new Error("run through scripts/with-server.ts");
  await prisma.throttleBucket.deleteMany({ where: { key: { in: [...keys] } } });
  const a = await make(1);
  const b = await make(2);
  const placed = await placeOrder({ slug: a.slug, tableCode: a.t1, items: [{ id: a.dishId, quantity: 2, note: NOTE }] });
  if (!placed.ok) throw new Error(`placeOrder failed: ${placed.error}`);
  const id = placed.orderId;
  const second = await placeOrder({ slug: a.slug, tableCode: a.t1, items: [{ id: a.dishId, quantity: 1 }] });
  if (!second.ok) throw new Error(`placeOrder failed: ${second.error}`);
  for (const ip of ips) for (const o of [id, second.orderId, "00000000-0000-4000-8000-000000000000"]) keys.add(keysOf(ip, o).order);
  check("order ids are random UUID v4 (122 random bits), not time-based", /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id));

  const good = await ask({ slug: a.slug, tableCode: a.t1, orderId: id });
  check("right slug, table and id -> 200, no-store", good.status === 200 && good.noStore, String(good.status));
  check("a new order: exactly {status: PENDING, statusChangedAt: null}", good.text === '{"status":"PENDING","statusChangedAt":null}', good.text);

  const moved = new Date();
  await prisma.order.update({ where: { id }, data: { status: "PREPARING", statusChangedAt: moved } });
  const after = await ask({ slug: a.slug, tableCode: a.t1, orderId: id });
  check("after the kitchen starts it: only the two fields, with the change time", after.text === JSON.stringify({ status: "PREPARING", statusChangedAt: moved.toISOString() }), after.text);
  check("nothing else leaks (note, dish, price, ids)", ![NOTE, "Secret dish", "1234", id, a.t1, a.id].some((s) => after.text.includes(s)));

  const wrong: [string, object][] = [
    ["wrong table code", { slug: a.slug, tableCode: "zzzzzzzzzzzz", orderId: id }],
    ["another table of the same restaurant", { slug: a.slug, tableCode: a.t2, orderId: id }],
    ["another restaurant's table code", { slug: a.slug, tableCode: b.t1, orderId: id }],
    ["another restaurant (slug and table)", { slug: b.slug, tableCode: b.t1, orderId: id }],
    ["unknown order id", { slug: a.slug, tableCode: a.t1, orderId: "00000000-0000-4000-8000-000000000000" }],
  ];
  for (const [name, body] of wrong) {
    const r = await ask(body);
    check(`${name} -> the same 404, no-store`, r.status === 404 && r.text === '{"error":"not_found"}' && r.noStore, `${r.status}`);
  }
  for (const [name, body] of [["not JSON", "nope"], ["no id", { slug: a.slug, tableCode: a.t1 }], ["oversized", { slug: "x".repeat(2000) }]] as const) {
    const r = await ask(body);
    check(`${name} -> 400, no-store`, r.status === 400 && r.noStore, String(r.status));
  }
  const get = await fetch(`${BASE}/api/order-status`);
  check("GET -> 405", get.status === 405, String(get.status));

  const { order, client, global } = ORDER_STATUS_LIMITS;
  const body = { slug: a.slug, tableCode: a.t1, orderId: id };
  const other = { ...body, orderId: second.orderId };
  const burst: number[] = [];
  for (let i = 0; i < order.limit + 1; i++) burst.push((await ask(body, ips[1])).status);
  check(`one client, one order: ${order.limit} answered, the next is 429`, burst.slice(0, order.limit).every((s) => s === 200) && burst[order.limit] === 429, burst.join());
  const limited = await ask(body, ips[1]);
  check("429 is no-store and says nothing about the order", limited.status === 429 && limited.noStore && limited.text === '{"error":"too_many_requests"}');
  check("the same address following another order is still answered (shared Wi-Fi)", (await ask(other, ips[1])).status === 200);
  check("another client is still answered for the first order", (await ask(body, ips[2])).status === 200);
  const rows = await prisma.throttleBucket.findMany({ where: { key: { startsWith: "order-status:" } }, select: { key: true } });
  check("no bucket key holds an address or an order id", rows.every((r) => !ips.some((ip) => r.key.includes(ip)) && !r.key.includes(id)));

  await fill(keysOf(ips[2], id).client, client.limit);
  check(`an address at ${client.limit} a minute: 429 even for a fresh order`, (await ask(other, ips[2])).status === 429);
  await fill("order-status:global", global.limit);
  check(`${global.limit} a minute in total: 429 for a fresh client`, (await ask(other, ips[0])).status === 429);
}

main()
  .catch((e) => {
    failures++;
    console.log(`FAIL  ${(e as Error).message}`);
  })
  .finally(async () => {
    await purgeTestData(prisma, { restaurantIds });
    await prisma.throttleBucket.deleteMany({ where: { key: { in: [...keys] } } });
    const left = await prisma.restaurant.count({ where: { id: { in: restaurantIds } } });
    check("cleanup: no test restaurant left", left === 0, String(left));
    await prisma.$disconnect();
    console.log(`\n${checks - failures} of ${checks} checks passed.`);
    if (failures) process.exit(1);
  });
