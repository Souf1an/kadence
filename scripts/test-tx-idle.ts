// Tests lib/tx-idle.ts through the app's own path (lib/prisma.ts: pg Pool -> PrismaPg -> transaction
// pooler). Uses only THROWAWAY advisory locks (random key); writes no rows.
//   npx tsx --env-file=.env scripts/test-tx-idle.ts
// The transactions here pass their OWN generous Prisma timeout (60 s), so only the Postgres idle limit
// can end them; the app's transaction options are not involved.
import { randomBytes } from "node:crypto";
import { Client } from "pg";
import { prisma } from "../lib/prisma";
import { boundIdleInTransaction, DEMO_RESET_IDLE_SECONDS, TX_IDLE_SECONDS } from "../lib/tx-idle";
import { reportFailure, startStep } from "./test-report";

let checks = 0;
let failures = 0;
function check(label: string, ok: boolean, detail = "") {
  checks++;
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${!ok && detail ? `  (${detail})` : ""}`);
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const LONG = { maxWait: 10_000, timeout: 60_000 } as const;

async function main() {
  // Read-only observer on the session pooler (pg_locks / pg_stat_activity only).
  const observer = new Client({ connectionString: process.env.DIRECT_URL });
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
    }, LONG).then(() => "committed", (e: { name?: string; code?: string }) => `error ${e?.name ?? ""}${e?.code ? ` ${e.code}` : ""}`);
    await sleep(1_000);
    heldDuring = await lockHeld(keyStall);
    while (Date.now() - t2 < 9_000) {
      if (!(await lockHeld(keyStall))) { releasedAt = Date.now() - t2; break; }
      await sleep(250);
    }
    const outcome = await stalled;
    check("the lock is held while the transaction is active", heldDuring);
    check(`a 10 s stall with a 3 s limit: lock released by the server after ${releasedAt === null ? "(not within 9 s)" : `${(releasedAt / 1000).toFixed(1)} s`}`, releasedAt !== null && releasedAt >= 2_500 && releasedAt <= 6_000);
    check(`...and the stalled transaction fails instead of committing (${outcome})`, outcome.startsWith("error"));
    const healthy = await prisma.$queryRaw<{ one: number }[]>`SELECT 1 AS one`;
    check("the pool keeps working afterwards (a fresh query succeeds)", healthy[0].one === 1);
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
