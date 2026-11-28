// Tests the deletion of stale Better Auth rate-limit rows (lib/rate-limit-cleanup.ts) and its call from
// /api/keep-alive. Throwaway rows only: keys "203.0.113.<n>|/rl-cleanup-test-<hex>/<label>" (documentation
// IPs, RFC 5737), one stale (last request 2 days ago) and one recent (1 hour ago) per phase. Cleanup in
// `finally` with proof of zero leftover rows.
//   npx tsx --env-file=.env scripts/test-rate-limit-cleanup.ts                          (function only)
//   CRON_SECRET=<random> npx tsx scripts/with-server.ts scripts/test-rate-limit-cleanup.ts   (+ the route)
// The deletion is global by design, so to NEVER touch other rows the test refuses to run it when any
// non-test row is already stale; it proves other rows are untouched by counting them before and after.
import { randomBytes, randomUUID } from "node:crypto";
import { prisma } from "../lib/prisma";
import { deleteStaleRateLimitRows, RATE_LIMIT_RETENTION_MS } from "../lib/rate-limit-cleanup";
import { reportFailure, startStep } from "./test-report";

const BASE = process.env.BASE_URL;
const marker = `rl-cleanup-test-${randomBytes(4).toString("hex")}`;
let checks = 0;
let failures = 0;
function check(label: string, ok: boolean, detail = "") {
  checks++;
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${!ok && detail ? `  (${detail})` : ""}`);
}

const ours = { key: { contains: marker } };
const others = { NOT: { key: { contains: marker } } };
async function dbNowMs(): Promise<bigint> {
  const [{ ms }] = await prisma.$queryRaw<{ ms: bigint }[]>`SELECT (extract(epoch FROM now()) * 1000)::bigint AS ms`;
  return BigInt(ms);
}
async function staleOthers(): Promise<number> {
  const [{ n }] = await prisma.$queryRaw<{ n: bigint }[]>`
    SELECT count(*) AS n FROM "rateLimit"
    WHERE "lastRequest" < (extract(epoch FROM now()) * 1000)::bigint - ${RATE_LIMIT_RETENTION_MS}::bigint
      AND position(${marker} IN "key") = 0`;
  return Number(n);
}
async function makeRows(phase: string, ip: number) {
  const now = await dbNowMs();
  const mk = async (label: string, lastRequest: bigint) => {
    const key = `203.0.113.${ip}|/${marker}/${phase}-${label}`;
    await prisma.rateLimit.create({ data: { id: randomUUID(), key, count: 1, lastRequest } });
    return key;
  };
  return { stale: await mk("stale", now - BigInt(2 * 86_400_000)), recent: await mk("recent", now - BigInt(3_600_000)) };
}
const exists = async (key: string) => (await prisma.rateLimit.count({ where: { key } })) === 1;

async function main() {
  let cleanupFailed = false;
  try {
    check("retention is one day", RATE_LIMIT_RETENTION_MS === 86_400_000);
    startStep("guard");
    const staleBefore = await staleOthers();
    console.log(`INFO  non-test rows already older than a day: ${staleBefore}`);
    if (staleBefore > 0) {
      check("no non-test row is stale (the global delete would remove it, so the test stops here)", false, String(staleBefore));
      return;
    }
    const othersBefore = await prisma.rateLimit.count({ where: others });

    startStep("function");
    const a = await makeRows("fn", 201);
    const deleted = await deleteStaleRateLimitRows();
    check("the function deletes exactly one row (our stale one)", deleted === 1, String(deleted));
    check("last request 2 days ago -> deleted", !(await exists(a.stale)));
    check("last request 1 hour ago -> kept", await exists(a.recent));

    if (BASE) {
      startStep("route");
      const secret = process.env.CRON_SECRET;
      check("CRON_SECRET is set for the route check", Boolean(secret));
      const b = await makeRows("route", 202);
      const denied = await fetch(`${BASE}/api/keep-alive`);
      check("keep-alive without the secret -> 401 and deletes nothing", denied.status === 401 && (await exists(b.stale)), String(denied.status));
      const r = await fetch(`${BASE}/api/keep-alive`, { headers: { authorization: `Bearer ${secret}` } });
      const body = await r.text();
      check("keep-alive with the secret -> 200 with exactly {\"ok\":true} (response unchanged)", r.status === 200 && body === '{"ok":true}', `${r.status} ${body}`);
      check("...and our stale row is gone, the recent one kept", !(await exists(b.stale)) && (await exists(b.recent)));
    } else {
      console.log("INFO  BASE_URL not set: route check skipped (run through scripts/with-server.ts with CRON_SECRET)");
    }

    startStep("other rows untouched");
    // Other rows may be ADDED meanwhile (sign-ins); none older than a day existed, so none can be removed.
    const othersAfter = await prisma.rateLimit.count({ where: others });
    check(`other rows: ${othersBefore} before, ${othersAfter} after (none removed)`, othersAfter >= othersBefore, `${othersBefore} -> ${othersAfter}`);
  } catch (error) {
    failures++;
    reportFailure("unexpected error", error);
  } finally {
    try {
      await prisma.rateLimit.deleteMany({ where: ours });
      const left = await prisma.rateLimit.count({ where: ours });
      console.log(`\nCleanup: throwaway rate-limit rows left ${left}`);
      if (left !== 0) cleanupFailed = true;
    } catch (error) {
      cleanupFailed = true;
      reportFailure("cleanup error", error);
    }
    await prisma.$disconnect();
  }
  console.log(`\n${checks - failures} of ${checks} checks passed${cleanupFailed ? "; CLEANUP FAILED" : ""}.`);
  if (failures > 0 || cleanupFailed) process.exit(1);
}

main();
