// The transaction guard (lib/prisma-guard.ts, prisma/orm#29762): no statement may run after its
// transaction has ended, and the caller still gets Prisma's own P2028. One THROWAWAY restaurant, deleted in
// `finally` with proof. Timeouts are forced by a row lock held from a second connection.
//   npx tsx --env-file=.env scripts/test-prisma-guard.ts
// (viii) is a CANARY on an unguarded client: it says whether the installed Prisma still leaks. It never
// fails the suite.
import { randomBytes } from "node:crypto";
import { Client, Pool } from "pg";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../app/generated/prisma/client";
import { prisma } from "../lib/prisma";
import { guardAdapter, guardClient } from "../lib/prisma-guard";
import { addTables } from "../lib/tables-core";
import { transactionLimitDetail } from "../lib/tx-options";
import { purgeTestData } from "./test-cleanup";
import { PG_SESSION_OPTIONS } from "../lib/db-session";

let checks = 0;
let failures = 0;
function check(label: string, ok: boolean, detail = "") {
  checks++;
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${!ok && detail ? `  (${detail})` : ""}`);
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const hex = randomBytes(4).toString("hex");

// Statement log: every statement any pg client SENDS, with a connection number. No parameters.
type Sent = { conn: number; sql: string };
let sent: Sent[] = [];
const conns = new Map<object, number>();
const originalQuery = Client.prototype.query as unknown as (...a: unknown[]) => unknown;
(Client.prototype as unknown as { query: (...a: unknown[]) => unknown }).query = function (this: object, ...args: unknown[]) {
  const q = args[0] as string | { text?: string };
  const sql = String(typeof q === "string" ? q : q?.text ?? "").replace(/\s+/g, " ").trim();
  if (!conns.has(this)) conns.set(this, conns.size + 1);
  sent.push({ conn: conns.get(this)!, sql });
  return originalQuery.apply(this, args);
};
const WRITE = /^(INSERT|UPDATE|DELETE)\b/i;
const verbs = (list: Sent[]) => list.map((s) => s.sql.split(" ")[0]).join(" > ");

type DbError = { code?: string; message?: string; name?: string };
const expired = (operation: string, timeout: number) =>
  new RegExp(`Transaction API error: A ${operation} cannot be executed on an expired transaction\\. The timeout for this transaction was ${timeout} ms, however \\d+ ms passed`);
const shown = (e: DbError | undefined) => (e ? `${e.name} ${e.code}: ${String(e.message).split("\n").map((l) => l.trim()).filter(Boolean).pop()?.slice(0, 200)}` : "no error");

const url = process.env.DATABASE_URL;
const pools = () => new Pool({ connectionString: url, options: PG_SESSION_OPTIONS, max: 1 });
// The app's own guard on a pool of ONE connection (cross-request), and a client WITHOUT the guard (canary).
const single = guardClient(new PrismaClient({ adapter: guardAdapter(new PrismaPg(pools(), { disposeExternalPool: true })) }));
const unguarded = new PrismaClient({ adapter: new PrismaPg(pools(), { disposeExternalPool: true }) });

async function main() {
  let restaurantId = "";
  const side = new Client({ connectionString: url, options: PG_SESSION_OPTIONS });
  side.on("error", () => {});
  try {
    await side.connect();
    restaurantId = (await prisma.restaurant.create({ data: { slug: `guard-test-${hex}`, name: `Guard ${hex}`, currency: "MAD" }, select: { id: true } })).id;
    const table = await prisma.diningTable.create({ data: { restaurantId, number: 1, code: `gd${hex}` }, select: { id: true, code: true } });
    const category = await prisma.category.create({ data: { restaurantId, name: `Cat ${hex}` }, select: { id: true } });
    const dish = await prisma.menuItem.create({ data: { restaurantId, categoryId: category.id, name: `Dish ${hex}`, price: 100 }, select: { id: true } });
    const group = await prisma.optionGroup.create({ data: { menuItemId: dish.id, name: "G0", required: false, choices: { create: { name: "C0", priceDelta: 0, sortOrder: 0 } } }, select: { id: true, choices: { select: { id: true } } } });
    const kids: { id: string }[] = [];
    for (const locale of ["z1", "z2", "z3"]) kids.push(await prisma.categoryTranslation.create({ data: { categoryId: category.id, locale, name: "orig" }, select: { id: true } }));

    const state = async () => JSON.stringify([
      await prisma.category.findUnique({ where: { id: category.id }, select: { sortOrder: true, translations: { select: { locale: true, name: true }, orderBy: { locale: "asc" } } } }),
      await prisma.order.count({ where: { restaurantId } }),
      await prisma.orderItem.count({ where: { order: { restaurantId } } }),
      await prisma.optionGroup.count({ where: { menuItemId: dish.id } }),
      await prisma.optionChoice.count({ where: { group: { menuItemId: dish.id } } }),
    ]);

    // Runs `work` while another connection holds a row lock, releases it after the transaction has timed
    // out, and returns the error, everything sent, and what was sent on that connection after its ROLLBACK.
    async function blocked(lockTable: "Category" | "DiningTable" | "MenuItem" | "OptionGroup", id: string, holdMs: number, work: () => Promise<unknown>) {
      await side.query("BEGIN");
      await side.query(`SELECT "id" FROM "${lockTable}" WHERE "id" = $1 FOR UPDATE`, [id]);
      sent = [];
      let error: DbError | undefined;
      const done = work().catch((e: DbError) => { error = e; });
      await sleep(holdMs);
      await side.query("COMMIT");
      await done;
      await sleep(1500); // anything the engine still wanted to send has been sent by now
      const rollback = sent.findIndex((s) => /^ROLLBACK$/i.test(s.sql));
      const after = rollback < 0 ? [] : sent.slice(rollback + 1).filter((s) => s.conn === sent[rollback].conn);
      return { error, after, rolledBack: rollback >= 0, all: sent.slice() };
    }
    const TWO = { timeout: 2000, maxWait: 10_000 } as const;
    const nestedUpdate = () => ({ where: { id: category.id }, data: { sortOrder: 7, translations: { update: kids.map((k) => ({ where: { id: k.id }, data: { name: "stray" } })), create: { locale: "z9", name: "stray" } } } });
    const fresh = async () => {
      await prisma.categoryTranslation.deleteMany({ where: { categoryId: category.id, locale: { in: ["z8", "z9"] } } });
      await prisma.categoryTranslation.updateMany({ where: { categoryId: category.id }, data: { name: "orig" } });
    };
    const line = { name: "L", unitPrice: 1, quantity: 1, menuItemId: dish.id };
    const withChoice = { ...line, choices: { create: [{ groupName: "G0", choiceName: "C0", priceDelta: 0, optionChoiceId: group.choices[0].id }] } };

    // (i) (ii) (iii): every nested-write shape of the app, plus the dangerous one (existing child rows).
    const shapes: [string, "Category" | "DiningTable" | "MenuItem" | "OptionGroup", string, () => Promise<unknown>][] = [
      ["(i) nested update of EXISTING child rows", "Category", category.id, () => prisma.$transaction(async (tx) => { await tx.category.update(nestedUpdate()); }, TWO)],
      ["(ii) nested create: order + lines", "DiningTable", table.id, () => prisma.$transaction(async (tx) => { await tx.order.create({ data: { restaurantId, tableId: table.id, items: { create: [line, line] } }, select: { id: true } }); }, TWO)],
      ["(ii) nested create: order + lines + choices", "DiningTable", table.id, () => prisma.$transaction(async (tx) => { await tx.order.create({ data: { restaurantId, tableId: table.id, items: { create: [withChoice] } }, select: { id: true } }); }, TWO)],
      ["(ii) nested create: option group + choice + translations", "MenuItem", dish.id, () => prisma.$transaction(async (tx) => { await tx.optionGroup.create({ data: { menuItemId: dish.id, name: "G1", required: false, translations: { create: [{ locale: "fr", name: "x" }] }, choices: { create: { name: "C", priceDelta: 0, sortOrder: 0, translations: { create: [{ locale: "fr", name: "x" }] } } } }, select: { id: true } }); }, TWO)],
      ["(ii) nested create: option choice + translations", "OptionGroup", group.id, () => prisma.$transaction(async (tx) => { await tx.optionChoice.create({ data: { groupId: group.id, name: "C1", priceDelta: 0, sortOrder: 1, translations: { create: [{ locale: "fr", name: "x" }] } }, select: { id: true } }); }, TWO)],
    ];
    for (const [label, lockTable, id, work] of shapes) {
      await fresh();
      const before = await state();
      const r = await blocked(lockTable, id, 3500, work);
      check(`${label}: the transaction was rolled back and NOTHING was sent on its connection afterwards`, r.rolledBack && r.after.length === 0, verbs(r.all));
      check(`${label}: nothing changed in the database`, (await state()) === before);
      check(`${label}: (iii) the caller gets Prisma's own P2028 (commit on an expired transaction)`, r.error?.code === "P2028" && expired("commit", 2000).test(String(r.error?.message)), shown(r.error));
      check(`${label}: (iii) the P2028 log detail still works`, expired("commit", 2000).test(transactionLimitDetail(r.error).detail ?? ""));
    }
    {
      const r = await blocked("Category", category.id, 3500, () => prisma.$transaction(async (tx) => {
        await tx.category.update({ where: { id: category.id }, data: { sortOrder: 8 } });
        await tx.categoryTranslation.create({ data: { categoryId: category.id, locale: "z8", name: "x" } });
      }, TWO));
      check("(iii) separate calls after a timeout: unchanged, P2028 (query on an expired transaction), nothing sent after ROLLBACK", r.error?.code === "P2028" && expired("query", 2000).test(String(r.error?.message)) && r.after.length === 0, shown(r.error));
    }
    {
      await fresh();
      const before = await state();
      const r = await blocked("Category", category.id, 3500, () => prisma.$transaction([prisma.category.update(nestedUpdate()), prisma.category.count({ where: { restaurantId } })], { timeout: 2000 } as never));
      check("(ix) a BATCH transaction timing out in a nested write: P2028, nothing sent after ROLLBACK, nothing changed", r.error?.code === "P2028" && r.after.length === 0 && (await state()) === before, `${shown(r.error)}; ${verbs(r.all)}`);
    }

    // (iv) (v) normal writes still work and commit.
    sent = [];
    const interactive = await prisma.$transaction(async (tx) => {
      await tx.category.update({ where: { id: category.id }, data: { sortOrder: 1 } });
      const rows = await tx.$queryRaw<{ n: number }[]>`SELECT "sortOrder" AS n FROM "Category" WHERE "id" = ${category.id}`;
      const changed = await tx.$executeRaw`UPDATE "Category" SET "sortOrder" = "sortOrder" + 1 WHERE "id" = ${category.id}`;
      return { inside: rows[0].n, changed };
    });
    check("(iv)(v) interactive transaction with raw statements commits and returns its value", interactive.inside === 1 && interactive.changed === 1 && (await prisma.category.findUniqueOrThrow({ where: { id: category.id } })).sortOrder === 2 && sent.some((s) => s.sql === "COMMIT"), JSON.stringify(interactive));
    await prisma.$transaction(async (tx) => { await tx.category.update({ where: { id: category.id }, data: { translations: { update: { where: { id: kids[0].id }, data: { name: "tx-nested" } } } } }); });
    await prisma.category.update({ where: { id: category.id }, data: { translations: { update: { where: { id: kids[1].id }, data: { name: "implicit" } } } } });
    const batch = await prisma.$transaction([prisma.category.update({ where: { id: category.id }, data: { sortOrder: 3 } }), prisma.categoryTranslation.update({ where: { id: kids[2].id }, data: { name: "batch" } })]);
    const raw = await prisma.$executeRaw`UPDATE "Category" SET "sortOrder" = 4 WHERE "id" = ${category.id}`;
    const names = (await prisma.categoryTranslation.findMany({ where: { id: { in: kids.map((k) => k.id) } }, orderBy: { locale: "asc" } })).map((t) => t.name).join(",");
    check("(iv)(v) nested (interactive and implicit), batch and raw writes commit", names === "tx-nested,implicit,batch" && batch.length === 2 && raw === 1 && (await prisma.category.findUniqueOrThrow({ where: { id: category.id } })).sortOrder === 4, names);
    const placed = await prisma.$transaction((tx) => tx.order.create({ data: { restaurantId, tableId: table.id, items: { create: [withChoice, line] } }, select: { id: true } }));
    check("(iv)(v) a nested order create (lines and a choice) in a transaction commits", (await prisma.orderItem.count({ where: { orderId: placed.id } })) === 2 && (await prisma.orderItemChoice.count({ where: { orderItem: { orderId: placed.id } } })) === 1);
    const boom = new Error("callback failed");
    let thrown: unknown;
    await prisma.$transaction(async (tx) => { await tx.category.update({ where: { id: category.id }, data: { sortOrder: 99 } }); throw boom; }).catch((e) => { thrown = e; });
    check("(iv) a callback error rolls back and reaches the caller unchanged (same object)", thrown === boom && (await prisma.category.findUniqueOrThrow({ where: { id: category.id } })).sortOrder === 4);
    let unique: DbError | undefined;
    await prisma.$transaction(async (tx) => { await tx.diningTable.create({ data: { restaurantId, number: 1, code: `dup${hex}` } }); }).catch((e: DbError) => { unique = e; });
    check("(iv) a database error inside a transaction keeps its code (P2002)", unique?.code === "P2002", shown(unique));

    // (vi) the retry loop of addTables: the first attempt collides on the code, the next one succeeds.
    let calls = 0;
    const added = await addTables(restaurantId, 1, () => (++calls === 1 ? table.code : `rt${hex}`));
    check("(vi) addTables retries after a failed attempt and succeeds", added.ok && calls === 2 && (await prisma.diningTable.count({ where: { restaurantId } })) === 2, `${JSON.stringify(added)} after ${calls} code(s)`);

    // (vii) the cross-request scenario: ONE connection, a second transaction waiting for it.
    let strayInside = 0, ok = 0;
    for (let run = 1; run <= 5; run++) {
      await fresh();
      const before = await state();
      let second = "not run";
      let first: DbError | undefined;
      await side.query("BEGIN");
      await side.query(`SELECT "id" FROM "Category" WHERE "id" = $1 FOR UPDATE`, [category.id]);
      sent = [];
      const t1 = single.$transaction(async (tx) => { await tx.category.update(nestedUpdate()); }, TWO).catch((e: DbError) => { first = e; });
      await sleep(2800); // T1 has timed out; T2 now queues for the only connection
      const t2 = single.$transaction(async (tx) => { await tx.$queryRaw`SELECT 1 AS a FROM pg_sleep(1)`; }, { timeout: 20_000, maxWait: 20_000 }).then(() => { second = "committed"; }, (e: DbError) => { second = shown(e); });
      await sleep(500);
      await side.query("COMMIT"); // release: T1's ROLLBACK goes through and T2 gets the connection
      await Promise.all([t1, t2]);
      await sleep(1500);
      const all = sent.slice();
      const begins = all.map((s, i) => (s.sql.startsWith("BEGIN") ? i : -1)).filter((i) => i >= 0);
      const conn = all[begins[0]]?.conn;
      const afterSecond = all.slice(begins[1] ?? all.length).filter((s) => s.conn === conn && WRITE.test(s.sql)).length;
      strayInside += afterSecond;
      if (first?.code === "P2028" && second === "committed" && (await state()) === before && afterSecond === 0 && begins.length >= 2) ok++;
      else console.log(`      run ${run}: first ${shown(first)}; second ${second}; writes inside the second: ${afterSecond}; ${verbs(all)}`);
    }
    check(`(vii) cross-request, 5 runs: no statement of the timed-out transaction reached the next one (${strayInside} seen), it committed, the first got P2028, nothing changed`, ok === 5 && strayInside === 0, `${ok} of 5`);

    // (viii) CANARY, unguarded client. Never fails the suite.
    try {
      await fresh();
      const r = await blocked("Category", category.id, 3500, () => unguarded.$transaction(async (tx) => { await tx.category.update(nestedUpdate()); }, TWO));
      const leaked = await prisma.categoryTranslation.count({ where: { categoryId: category.id, name: "stray" } });
      const present = r.after.some((s) => WRITE.test(s.sql));
      console.log(`CANARY (unguarded client): upstream leak: ${present ? "present" : "absent"} (writes sent after ROLLBACK: ${r.after.filter((s) => WRITE.test(s.sql)).length}, rows changed outside the transaction: ${leaked}, error ${r.error?.code ?? "none"})`);
      if (!present) console.log("CANARY: the guard (lib/prisma-guard.ts) can be removed AFTER reading the release notes of the installed Prisma version for prisma/orm#30995.");
    } catch (e) {
      console.log(`CANARY could not run: ${(e as Error).name}`);
    }
  } catch (e) {
    failures++;
    console.log(`FAIL  unexpected error: ${shown(e as DbError)}`);
  } finally {
    await side.query("ROLLBACK").catch(() => {});
    await side.end().catch(() => {});
    if (restaurantId) {
      try {
        const left = await purgeTestData(prisma, { restaurantIds: [restaurantId] });
        check(`cleanup: zero rows left ${JSON.stringify(left)}`, Object.values(left).every((n) => n === 0));
      } catch (e) {
        check("cleanup", false, (e as Error).message);
      }
    }
    await Promise.all([single.$disconnect(), unguarded.$disconnect(), prisma.$disconnect()]);
  }
  console.log(`\n${checks - failures} of ${checks} checks passed.`);
  if (failures > 0) process.exit(1);
}
main();
