// Tests lib/tx-idle.ts through the app's own path (lib/prisma.ts: pg Pool -> PrismaPg -> transaction
// pooler). Uses only THROWAWAY advisory locks (random key); writes no rows.
//   npx tsx --env-file=.env scripts/test-tx-idle.ts
// The transactions here pass their OWN generous Prisma timeout (60 s), so only the Postgres idle limit
// can end them; the app's transaction options are not involved.
import { randomBytes } from "node:crypto";
import { Client } from "pg";
import { prisma } from "../lib/prisma";
import { boundIdleInTransaction, DEMO_RESET_IDLE_SECONDS, TX_IDLE_SECONDS } from "../lib/tx-idle";
import { describeError, reportFailure, startStep } from "./test-report";
import { PG_SESSION_OPTIONS } from "../lib/db-session";

let checks = 0;
let failures = 0;
function check(label: string, ok: boolean, detail = "") {
  checks++;
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${!ok && detail ? `  (${detail})` : ""}`);
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const LONG = { maxWait: 10_000, timeout: 60_000 } as const;

// Instrumentation for (a): every 'error' event emitted by ANY pg Client in this process (lib/prisma.ts's
// pool uses this same pg module), with the number of listeners at that moment. An 'error' event with
// zero listeners is thrown by EventEmitter and would crash the process. Recording only; behavior unchanged.
const clientErrors: { listeners: number; code?: string; message: string }[] = [];
const originalEmit = Client.prototype.emit;
Client.prototype.emit = function (this: Client, event: string | symbol, ...args: unknown[]) {
  if (event === "error") {
    const err = args[0] as { code?: string; message?: string } | undefined;
    clientErrors.push({ listeners: this.listenerCount("error"), code: err?.code, message: String(err?.message ?? "").slice(0, 120) });
  }
  return originalEmit.call(this, event, ...args);
} as typeof Client.prototype.emit;
const processFaults: string[] = [];
process.on("uncaughtException", (e) => { processFaults.push(`uncaughtException ${(e as Error).name}`); });
process.on("unhandledRejection", (e) => { processFaults.push(`unhandledRejection ${(e as Error)?.name}`); });

async function main() {
  // Read-only observer on the session pooler (pg_locks / pg_stat_activity only).
  const observer = new Client({ connectionString: process.env.DIRECT_URL, options: PG_SESSION_OPTIONS });
  await observer.connect();
  const lockHeld = async (key: string) =>
    (await observer.query("SELECT count(*)::int AS n FROM pg_locks WHERE locktype = 'advisory' AND objid::bigint = (hashtext($1)::bigint & 4294967295)", [key])).rows[0].n > 0;
  try {
    startStep("limits");
    check("stock and consumption transactions: 30 s; demo reset: 60 s", TX_IDLE_SECONDS === 30 && DEMO_RESET_IDLE_SECONDS === 60);
    let threw = false;
    try { await prisma.$transaction(async (tx) => boundIdleInTransaction(tx, 0)); } catch { threw = true; }
    check("a limit outside 1..600 s is refused before anything runs", threw);

    startStep("the setting applies inside the transaction");
    const shown = await prisma.$transaction(async (tx) => {
      await boundIdleInTransaction(tx, 7);
      return (await tx.$queryRaw<{ v: string }[]>`SELECT current_setting('idle_in_transaction_session_timeout') AS v`)[0].v;
    });
    check("inside the transaction: idle_in_transaction_session_timeout = 7s", shown === "7s", shown);
    const after = await Promise.all(Array.from({ length: 12 }, () =>
      prisma.$queryRaw<{ v: string }[]>`SELECT current_setting('idle_in_transaction_session_timeout') AS v`));
    check("SET LOCAL never leaks: 12 later queries on the pool all see 0", after.every((r) => r[0].v === "0"), JSON.stringify(after.map((r) => r[0].v)));

    startStep("short pauses are fine");
    const keyOk = `kadence:tx-idle-test:${randomBytes(8).toString("hex")}`;
    const t1 = Date.now();
    const ok = await prisma.$transaction(async (tx) => {
      await boundIdleInTransaction(tx, 3);
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${keyOk}))`;
      for (let i = 0; i < 4; i++) { await sleep(1_500); await tx.$queryRaw`SELECT 1`; } // 6 s in total, 1.5 s idle each
      return "committed";
    }, LONG);
    check(`pauses of 1.5 s with a 3 s limit (${Math.round((Date.now() - t1) / 1000)} s in total) -> the transaction commits`, ok === "committed");
    check("...and its advisory lock is released at commit", !(await lockHeld(keyOk)));

    startStep("a stalled transaction is ended by the server");
    const keyStall = `kadence:tx-idle-test:${randomBytes(8).toString("hex")}`;
    let heldDuring = false;
    let releasedAt: number | null = null;
    const t2 = Date.now();
    const stalled = prisma.$transaction(async (tx) => {
      await boundIdleInTransaction(tx, 3);
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${keyStall}))`;
      await sleep(10_000); // the client "stalls": no statement for 10 s
      await tx.$queryRaw`SELECT 1`;
      return "committed";
    }, LONG).then(
      () => ({ kind: "committed" as const }),
      (error: { name?: string; code?: string; message?: string }) => ({ kind: "error" as const, error }),
    );
    await sleep(1_000);
    heldDuring = await lockHeld(keyStall);
    while (Date.now() - t2 < 9_000) {
      if (!(await lockHeld(keyStall))) { releasedAt = Date.now() - t2; break; }
      await sleep(250);
    }
    const outcome = await stalled;
    await sleep(500); // let any late socket events ("end", a second "error") arrive before judging
    check("the lock is held while the transaction is active", heldDuring);
    check(`a 10 s stall with a 3 s limit: lock released by the server after ${releasedAt === null ? "(not within 9 s)" : `${(releasedAt / 1000).toFixed(1)} s`}`, releasedAt !== null && releasedAt >= 2_500 && releasedAt <= 6_000);
    check(`...and the stalled transaction fails instead of committing (${outcome.kind})`, outcome.kind === "error");

    // (c) The shape the caller sees (observed Nov 28, 2026, pg 8.23.1 / adapter-pg 7.10.1): the server's
    // 25P03 arrives as an 'error' EVENT while the client sits idle; the transaction's NEXT statement is then
    // refused by pg itself (pg/lib/client.js: "!this._queryable") and that plain Error reaches the caller
    // unwrapped: name "Error", no Prisma code, no SQLSTATE, no connection details. App code that maps
    // errors by Prisma code (advanceOrder, inventory) therefore takes its generic SERVER_ERROR branch.
    const e = outcome.kind === "error" ? outcome.error : {};
    const desc = describeError(e);
    const shapeOk = outcome.kind === "error" && e.name === "Error" && e.code === undefined &&
      e.message === "Client has encountered a connection error and is not queryable";
    check(`(c) the caller gets pg's plain "not queryable" Error, no Prisma code (${desc})`, shapeOk, desc);
    check("(c) ...and the reason the server gave was the idle-in-transaction timeout (SQLSTATE 25P03)", clientErrors.some((c) => c.code === "25P03"), JSON.stringify(clientErrors));

    // (a) The process survived: the server-side termination reached the checked-out pg client as an
    // 'error' event, and that event HAD a listener (otherwise EventEmitter throws it: process crash).
    check(`(a) the terminated connection emitted 'error' on its pg client (${clientErrors.length} event(s))`, clientErrors.length >= 1, JSON.stringify(clientErrors));
    check("(a) ...every such 'error' event had at least one listener when emitted", clientErrors.length >= 1 && clientErrors.every((c) => c.listeners >= 1), JSON.stringify(clientErrors));
    check("(a) ...and no uncaught exception or unhandled rejection reached the process", processFaults.length === 0, processFaults.join("; "));

    // (b) The SAME pool (lib/prisma.ts) serves new work: 12 parallel queries (more than its 10 connections,
    // so the dead client must have been replaced) and a new interactive transaction.
    const twelve = await Promise.all(Array.from({ length: 12 }, () => prisma.$queryRaw<{ one: number }[]>`SELECT 1 AS one`));
    check("(b) the pool keeps working afterwards: 12 parallel queries succeed", twelve.every((r) => r[0].one === 1));
    const txAfter = await prisma.$transaction(async (tx) => {
      await boundIdleInTransaction(tx, 3);
      return (await tx.$queryRaw<{ one: number }[]>`SELECT 1 AS one`)[0].one;
    });
    check("(b) ...and a new interactive transaction on it commits", txAfter === 1);
  } catch (error) {
    failures++;
    reportFailure("unexpected error", error);
  } finally {
    await observer.end();
    await prisma.$disconnect();
  }
  console.log(`\n${checks - failures} of ${checks} checks passed (no rows written).`);
  if (failures > 0) process.exit(1);
}

main();
