// The demo gate's bounded wait (lib/restaurant-lock.ts): lock_timeout 3000 ms AND statement_timeout
// 3500 ms, scoped to the gate statement, restored to their PREVIOUS values. A throwaway demo-flagged
// restaurant, deleted in `finally` with proof.
//   npx tsx --env-file=.env scripts/test-gate-timeout.ts
// (a) mapping, with fake errors: 55P03 and 57014 from the LOCK statement -> RestaurantBusy (DEMO_RESETTING);
//     57014 from the gate's other statements, or anywhere else -> a generic error;
// (b) real: with the restaurant row locked FOR UPDATE by another connection, a demo gate returns
//     DEMO_RESETTING after 2.9 s .. 3.5 s + 3 RTT; with queued waiters (started 500 ms apart, both modes)
//     none waits more than 3.5 s + 3 RTT (lock_timeout alone allowed about 2 x 3 s per waiter);
// (c) after the gate both settings equal their previous values (also non-default ones set before it),
//     and a later pg_sleep(4) in the same transaction is NOT cancelled.
// pool-trace MUST stay the first import (it patches pg before lib/prisma.ts creates the pool).
import { als, newTrace, recordStatements, type Trace } from "./pool-trace";
import { randomBytes } from "node:crypto";
import { Client } from "pg";
import { prisma } from "../lib/prisma";
import { demoResettingCode, gateRestaurant, GATE_STATEMENT_TIMEOUT_MS, isGateTimeout, RestaurantBusy } from "../lib/restaurant-lock";
import { purgeTestData } from "./test-cleanup";
import { reportFailure } from "./test-report";
import { PG_SESSION_OPTIONS } from "../lib/db-session";

let checks = 0;
let failures = 0;
function check(label: string, ok: boolean, detail = "") {
  checks++;
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${!ok && detail ? `  (${detail})` : ""}`);
}
recordStatements();
const restaurantIds: string[] = [];
const LOCK = /FROM "Restaurant" WHERE "id" = \$1 FOR (KEY SHARE|NO KEY UPDATE)/;

// ---- (a) the mapping -----------------------------------------------------------------------------
const pgError = (code: string, message: string) => Object.assign(new Error(message), { code });
const adapterError = (code: string) => Object.assign(new Error("driver adapter error"), { code: "P2010", meta: { driverAdapterError: { cause: { originalCode: code } } } });
/** A fake transaction client: answers the gate's three statements in order, throwing where asked. */
function fakeTx(throwAt: number | null, err: unknown) {
  let n = 0;
  const raw = async () => {
    n++;
    if (n === throwAt) throw err;
    return n === 1 ? [{ lt: "0", st: "0" }] : n === 2 ? [{ isDemo: true }] : [{}];
  };
  return { $queryRaw: raw } as unknown as Parameters<typeof gateRestaurant>[0];
}
async function outcome(throwAt: number | null, err: unknown): Promise<string> {
  try { await gateRestaurant(fakeTx(throwAt, err), "r", "share", true); return "ok"; } catch (e) {
    return e instanceof RestaurantBusy ? `RestaurantBusy -> ${await demoResettingCode(e)}` : `rethrown -> ${(await demoResettingCode(e)) ?? "generic error"}`;
  }
}
async function mapping() {
  console.log("== (a) Mapping (fake errors)");
  check("isGateTimeout: 55P03 (lock_timeout), 57014 (statement_timeout), also through Prisma's driver adapter; not 40P01 or 23505",
    isGateTimeout(pgError("55P03", "canceling statement due to lock timeout")) && isGateTimeout(pgError("57014", "canceling statement due to statement timeout")) &&
    isGateTimeout(adapterError("57014")) && isGateTimeout(adapterError("55P03")) && !isGateTimeout(pgError("40P01", "deadlock detected")) && !isGateTimeout(pgError("23505", "duplicate key")));
  for (const [label, at, err, want] of [
    ["55P03 from the gate's LOCK statement", 2, adapterError("55P03"), "RestaurantBusy -> DEMO_RESETTING"],
    ["57014 from the gate's LOCK statement", 2, adapterError("57014"), "RestaurantBusy -> DEMO_RESETTING"],
    ["57014 from the gate's SET statement (not the lock)", 1, adapterError("57014"), "rethrown -> generic error"],
    ["57014 from the gate's RESTORE statement (not the lock)", 3, adapterError("57014"), "rethrown -> generic error"],
    ["40P01 from the gate's lock statement", 2, adapterError("40P01"), "rethrown -> generic error"],
  ] as [string, number, unknown, string][]) {
    const got = await outcome(at, err);
    check(`${label}: ${got}`, got === want, `expected ${want}`);
  }
  const elsewhere = await demoResettingCode(adapterError("57014"));
  check(`a 57014 from any other statement (a raw error reaching the caller) -> ${elsewhere ?? "generic error"}, never DEMO_RESETTING`, elsewhere === null);
}

// ---- helpers for the real checks ---------------------------------------------------------------------
async function rtt() {
  const t: number[] = [];
  for (let i = 0; i < 5; i++) { const s0 = performance.now(); await prisma.$queryRaw`SELECT 1`; t.push(performance.now() - s0); }
  return Math.round(t.sort((a, b) => a - b)[2]);
}
/** One demo gate in its own transaction; returns the outcome and the lock statement's duration. */
async function gateOnce(rid: string, mode: "share" | "cap") {
  const tr: Trace = newTrace("gate");
  const t0 = performance.now();
  let code = "ok";
  try {
    await als.run(tr, () => prisma.$transaction(async (tx) => { await gateRestaurant(tx, rid, mode, true); }, { maxWait: 10_000, timeout: 20_000 }));
  } catch (e) { code = (await demoResettingCode(e)) ?? `threw ${(e as Error).name}`; }
  tr.done = true;
  const lock = tr.stmts.find((s) => LOCK.test(s.sql));
  return { code, lockMs: Math.round(lock?.ms ?? -1), lockErr: lock?.err ?? false, totalMs: Math.round(performance.now() - t0) };
}

async function real() {
  console.log("\n== (b) Real: the restaurant row held FOR UPDATE by another connection");
  const sfx = randomBytes(4).toString("hex");
  const r = await prisma.restaurant.create({ data: { name: `Gate timeout ${sfx}`, slug: `demo-t-${sfx}`, isDemo: true }, select: { id: true } });
  restaurantIds.push(r.id);
  const holder = new Client({ connectionString: process.env.DATABASE_URL, options: PG_SESSION_OPTIONS });
  await holder.connect();
  try {
    await holder.query("BEGIN");
    await holder.query('SELECT 1 FROM "Restaurant" WHERE "id" = $1 FOR UPDATE', [r.id]);
    const rt = await rtt();
    const max = GATE_STATEMENT_TIMEOUT_MS + 3 * rt;
    const one = await gateOnce(r.id, "share");
    check(`one waiter: ${one.code}; the gate statement waited ${one.lockMs} ms (2900 .. ${max}: 3500 + 3 RTT, RTT ${rt} ms); total ${one.totalMs} ms`,
      one.code === "DEMO_RESETTING" && one.lockErr && one.lockMs >= 2_900 && one.lockMs <= max);
    for (const mode of ["share", "cap"] as const) {
      // Queued waiters, 500 ms apart: the later ones first wait for the tuple lock (behind the first),
      // then for the holder's transaction; lock_timeout counts each wait separately, statement_timeout
      // caps the whole statement.
      const waits = await Promise.all([0, 500, 1_000].map(async (d) => { await new Promise((x) => setTimeout(x, d)); return gateOnce(r.id, mode); }));
      check(`three queued waiters (mode ${mode}, started 0 / 500 / 1000 ms): ${waits.map((w) => `${w.code} after a ${w.lockMs} ms gate`).join("; ")}; none over ${max} ms`,
        waits.every((w) => w.code === "DEMO_RESETTING" && w.lockErr && w.lockMs >= 2_900 && w.lockMs <= max), JSON.stringify(waits));
    }
  } finally {
    await holder.query("ROLLBACK").catch(() => {});
    await holder.end();
  }

  console.log("\n== (c) Settings restored to their PREVIOUS values; later statements keep their own limits");
  const read = (tx: Parameters<Parameters<typeof prisma.$transaction>[0]>[0]) =>
    tx.$queryRaw<{ lt: string; st: string }[]>`SELECT current_setting('lock_timeout') AS lt, current_setting('statement_timeout') AS st`.then((x) => x[0]);
  const res = await prisma.$transaction(async (tx) => {
    const role = await read(tx); // the session's (role-level) values, untouched
    await gateRestaurant(tx, r.id, "share", true);
    const afterRole = await read(tx);
    // Non-default values set BEFORE a gate must come back too (a reset_val restore would lose them).
    await tx.$queryRaw`SELECT set_config('lock_timeout', '1234ms', true), set_config('statement_timeout', '56789ms', true)`;
    const before = await read(tx);
    await gateRestaurant(tx, r.id, "cap", true);
    const after = await read(tx);
    const s0 = performance.now();
    let slept = "ok";
    try { await tx.$queryRaw`SELECT 1 AS done FROM pg_sleep(4)`; } catch (e) { slept = `cancelled: ${(e as Error).message.slice(0, 80)}`; }
    return { role, afterRole, before, after, slept, sleptMs: Math.round(performance.now() - s0) };
  }, { maxWait: 10_000, timeout: 30_000 });
  check(`role-level values before and after a gate are equal (lock_timeout ${res.role.lt} -> ${res.afterRole.lt}, statement_timeout ${res.role.st} -> ${res.afterRole.st})`,
    res.role.lt === res.afterRole.lt && res.role.st === res.afterRole.st);
  check(`values set before a gate come back after it (lock_timeout ${res.before.lt} -> ${res.after.lt}, statement_timeout ${res.before.st} -> ${res.after.st})`,
    res.before.lt === "1234ms" && res.before.st === "56789ms" && res.after.lt === "1234ms" && res.after.st === "56789ms");
  check(`a pg_sleep(4) after the gate in the same transaction is NOT cancelled by the gate's 3.5 s timeout: ${res.slept} (${res.sleptMs} ms)`, res.slept === "ok" && res.sleptMs >= 3_900);
}

async function main() {
  try {
    await mapping();
    await real();
  } catch (error) {
    failures++;
    reportFailure("unexpected error", error);
  } finally {
    try {
      await purgeTestData(prisma, { restaurantIds });
      const left = await prisma.restaurant.count({ where: { id: { in: restaurantIds } } });
      check(`cleanup: zero rows left {"restaurants":${left}}`, left === 0);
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
