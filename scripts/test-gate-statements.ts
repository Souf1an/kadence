// The restaurant gate costs a REAL restaurant nothing: no FOR KEY SHARE, no lock_timeout statement, and
// the same statement count as before the gate existed. A demo-flagged control proves the counter would
// see the gate. Throwaway restaurants, cleaned up with proof.
//   npx tsx --env-file=.env scripts/test-gate-statements.ts                         core calls
//   SQL_COUNTER_OUT=<new file> npx tsx scripts/with-server.ts --server-env "NODE_OPTIONS=--require ./scripts/sql-counter-preload.cjs" scripts/test-gate-statements.ts
//                                                                                   + saveDish over HTTP
// Statements are counted by a THROWAWAY wrapper in this process (pg Client.prototype.query) and, for the
// server, by scripts/sql-counter-preload.cjs (test tooling). Baselines measured Nov 28, 2026 on commit
// 7ae113f (the commit before the gate) with the same calls: advanceOrderAs start 12, restock 8,
// addDishRecipeLine 8; saveDish's transaction (BEGIN..COMMIT) 7 (step 2a measurement).
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { Client } from "pg";
import { prisma } from "../lib/prisma";
import { auth } from "../lib/auth";
import { placeOrder } from "../lib/place-order";
import { advanceOrderAs } from "../lib/advance-order-core";
import { restock } from "../lib/inventory-core";
import { addDishRecipeLine } from "../lib/recipes-core";
import { generateTableCode } from "../lib/table-code";
import { purgeTestData } from "./test-cleanup";
import { callAction, getPage, renderedActions, signIn } from "./action-form";
import { reportFailure } from "./test-report";

// placeOrder: 13 for a real restaurant, measured Nov 29, 2026 on commit c970f2b (before the reset pre-check).
const BASELINE = { advanceOrderAs: 12, restock: 8, addDishRecipeLine: 8, placeOrder: 13, saveDishTransaction: 7 };
const GATE_SQL = /FOR KEY SHARE|FOR NO KEY UPDATE|lock_timeout/;

let checks = 0;
let failures = 0;
function check(label: string, ok: boolean, detail = "") {
  checks++;
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${!ok && detail ? `  (${detail})` : ""}`);
}
const stmts: string[] = [];
let on = false;
const orig = Client.prototype.query;
Client.prototype.query = function (this: Client, ...args: unknown[]) {
  if (on) { const c = args[0] as string | { text?: string }; stmts.push(String(typeof c === "string" ? c : c?.text ?? "").replace(/\s+/g, " ").slice(0, 80)); }
  return (orig as (...a: unknown[]) => unknown).apply(this, args);
} as typeof Client.prototype.query;
async function counted(f: () => Promise<unknown>) {
  stmts.length = 0;
  on = true;
  try { return { result: await f(), stmts: [...stmts] }; } finally { on = false; }
}
const restaurantIds: string[] = [];
const userIds: string[] = [];

async function setup(isDemo: boolean) {
  const sfx = randomBytes(4).toString("hex");
  const r = await prisma.restaurant.create({ data: { name: `Gate count ${sfx}`, slug: isDemo ? `demo-t-${sfx}` : `inv-test-count-${sfx}`, isDemo }, select: { id: true, slug: true } });
  restaurantIds.push(r.id);
  const user = await auth.api.signUpEmail({ body: { name: "Count", email: `inv-owner-${sfx}@example.invalid`, password: randomBytes(18).toString("base64url") } });
  userIds.push(user.user.id);
  const ing = await prisma.ingredient.create({ data: { restaurantId: r.id, name: "Flour", unitKind: "MASS", displayUnit: "G" }, select: { id: true } });
  const ing2 = await prisma.ingredient.create({ data: { restaurantId: r.id, name: "Salt", unitKind: "MASS", displayUnit: "G" }, select: { id: true } });
  const cat = await prisma.category.create({ data: { restaurantId: r.id, name: "Mains" }, select: { id: true } });
  const dish = await prisma.menuItem.create({ data: { restaurantId: r.id, categoryId: cat.id, name: "Bread", price: 1000 }, select: { id: true } });
  const table = await prisma.diningTable.create({ data: { restaurantId: r.id, number: 1, code: generateTableCode() }, select: { code: true } });
  await addDishRecipeLine(r.id, dish.id, { ingredientId: ing.id, quantity: "10" }, { demo: isDemo });
  await placeOrder({ slug: r.slug, tableCode: table.code, items: [{ id: dish.id, quantity: 1 }] });
  const order = await prisma.order.findFirstOrThrow({ where: { restaurantId: r.id }, select: { id: true } });
  return { r, userId: user.user.id, ing, ing2, dish, order, isDemo, tableCode: table.code };
}

async function measureCores(s: Awaited<ReturnType<typeof setup>>) {
  await prisma.$queryRaw`SELECT 1`; // a warm pool, as for a live request
  // The staff context of a real request carries the restaurant row, isDemo included.
  const staff = { status: "ok" as const, role: "KITCHEN", restaurant: { id: s.r.id, isDemo: s.isDemo }, user: { id: s.userId } };
  return {
    advanceOrderAs: await counted(() => advanceOrderAs(staff, s.order.id, "PENDING")),
    restock: await counted(() => restock(s.r.id, s.ing.id, { quantity: "5", cost: "", note: "", idempotencyKey: randomBytes(16).toString("hex"), userId: s.userId })),
    addDishRecipeLine: await counted(() => addDishRecipeLine(s.r.id, s.dish.id, { ingredientId: s.ing2.id, quantity: "2" }, { demo: s.isDemo })), // the wrapper passes the owner's isDemo
    placeOrder: await counted(() => placeOrder({ slug: s.r.slug, tableCode: s.tableCode, items: [{ id: s.dish.id, quantity: 1 }] })),
  };
}

async function main() {
  try {
    console.log("== Core calls in a REAL restaurant (counts before the gate: 12 / 8 / 8; placeOrder 13 before the pre-check)");
    const real = await measureCores(await setup(false));
    for (const [name, m] of Object.entries(real) as [keyof typeof real, { result: unknown; stmts: string[] }][]) {
      const gate = m.stmts.filter((x) => GATE_SQL.test(x));
      check(`${name}: ${m.stmts.length} statements (before the gate: ${BASELINE[name]}), ${gate.length} gate statements, result ${JSON.stringify(m.result).slice(0, 40)}`,
        m.stmts.length === BASELINE[name] && gate.length === 0 && (m.result as { ok?: boolean }).ok === true, gate.join(" | "));
    }
    console.log("\n== Control: the same calls in a DEMO-flagged restaurant (the gate is visible)");
    const demo = await measureCores(await setup(true));
    // Since the caps commit a DEMO restock takes the gate in mode "cap" (FOR NO KEY UPDATE: the demo
    // manual-movement cap is hard) and counts the cap under it: + 2 statements (the idempotency lookup and
    // the count). The other two stay "share".
    // placeOrder in a demo: the idle bound of its gated transaction (+1; a real restaurant's nested create
    // already runs in Prisma's own BEGIN/COMMIT, so those are in the 13) and, since the throttle commit,
    // the reset pre-check on pg_locks before it (+1). Measured: 17 before the pre-check, 18 with it.
    const extra: Record<string, { lock: RegExp; cap: number }> = { restock: { lock: /FOR NO KEY UPDATE/, cap: 2 }, placeOrder: { lock: /FOR KEY SHARE/, cap: 2 } };
    for (const [name, m] of Object.entries(demo) as [keyof typeof demo, { result: unknown; stmts: string[] }][]) {
      const e = extra[name] ?? { lock: /FOR KEY SHARE/, cap: 0 };
      const locks = m.stmts.filter((x) => e.lock.test(x)).length;
      const timeouts = m.stmts.filter((x) => /lock_timeout/.test(x)).length;
      check(`${name} (demo): ${m.stmts.length} statements = ${BASELINE[name]} + 3${e.cap ? ` + ${e.cap} extra statements (cap counts; for placeOrder its transaction and the pre-check)` : ""} (one ${e.lock.source}: ${locks}, two lock_timeout set/restore: ${timeouts})`,
        m.stmts.length === BASELINE[name] + 3 + e.cap && locks === 1 && timeouts === 2 && (m.result as { ok?: boolean }).ok === true);
    }

    const out = process.env.SQL_COUNTER_OUT;
    const base = process.env.BASE_URL;
    if (out && base) {
      console.log("\n== saveDish over HTTP (the server's statements, scripts/sql-counter-preload.cjs)");
      for (const isDemo of [false, true]) {
        const s = await setup(isDemo);
        const email = (await prisma.user.findUniqueOrThrow({ where: { id: s.userId }, select: { email: true } })).email;
        const pw = randomBytes(18).toString("base64url");
        const u2 = await auth.api.signUpEmail({ body: { name: "Owner", email: email.replace("inv-owner-", "inv-waiter-"), password: pw } });
        userIds.push(u2.user.id);
        await prisma.membership.create({ data: { userId: u2.user.id, restaurantId: s.r.id, role: "OWNER" } });
        const cookie = await signIn(base, (process.env.BETTER_AUTH_URL ?? base).replace(/\/+$/, ""), email.replace("inv-owner-", "inv-waiter-"), pw, `203.0.113.${isDemo ? 232 : 231}`);
        const path = `/en/kitchen/${s.r.slug}/menu`;
        const act = renderedActions((await getPage(base, path, cookie)).html).find((x) => x.fields.includes("price"))!;
        const cat = await prisma.menuItem.findUniqueOrThrow({ where: { id: s.dish.id }, select: { categoryId: true } });
        const w0 = Date.now();
        const res = await callAction({ base, path, cookie, id: act.id, bound: [s.r.slug, s.dish.id, null], fields: { name: "Bread", price: "12", description: "", categoryId: cat.categoryId, isAvailable: "on", recipeNotes: "", tr_name_en: "Bread", tr_name_fr: "Pain", tr_name_ar: "خبز", tr_desc_en: "", tr_desc_fr: "", tr_desc_ar: "" } });
        await new Promise((x) => setTimeout(x, 300));
        const rows = readFileSync(out, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as { c: number; w: number; sql: string }).filter((q) => q.w >= w0);
        const begin = rows.find((q) => /^BEGIN/i.test(q.sql));
        const tx: string[] = [];
        if (begin) for (const q of rows.filter((x) => x.c === begin.c && x.w >= begin.w)) { tx.push(q.sql); if (/^(COMMIT|ROLLBACK)/i.test(q.sql)) break; }
        // The preload replaces string literals with '?' (the setting names too), so count the three gate
        // statements by shape: the lock (FOR KEY SHARE / NO KEY UPDATE), the set (the MATERIALIZED CTE that
        // reads the previous values and sets lock_timeout + statement_timeout) and the restore (two
        // set_config calls in one statement; the idle bound has one).
        const share = tx.filter((x) => /FOR KEY SHARE|FOR NO KEY UPDATE/.test(x)).length;
        const sets = tx.filter((x) => /WITH prev AS MATERIALIZED/.test(x)).length;
        const restores = tx.filter((x) => /set_config\([^)]*\), set_config\(/.test(x)).length;
        const gate = share + sets + restores;
        const want = BASELINE.saveDishTransaction + (isDemo ? 3 : 0);
        check(`saveDish edit, ${isDemo ? "DEMO" : "real"} restaurant: its transaction has ${tx.length} statements (expected ${want}), ${gate} gate statements (lock ${share}, timeouts set ${sets}, restore ${restores})`,
          /"ok":true/.test(res.text) && tx.length === want && gate === (isDemo ? 3 : 0) && share === (isDemo ? 1 : 0), tx.join(" | "));
      }
    } else {
      console.log("\n(saveDish over HTTP skipped: run through scripts/with-server.ts with SQL_COUNTER_OUT and the preload, see the header)");
    }
  } catch (error) {
    failures++;
    reportFailure("unexpected error", error);
  } finally {
    try {
      await purgeTestData(prisma, { restaurantIds, userIds });
      const left = { restaurants: await prisma.restaurant.count({ where: { id: { in: restaurantIds } } }), users: await prisma.user.count({ where: { id: { in: userIds } } }) };
      check(`cleanup: zero rows left ${JSON.stringify(left)}`, left.restaurants === 0 && left.users === 0);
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
