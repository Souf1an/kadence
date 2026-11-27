// Tests the deletion of long-expired Better Auth sessions (lib/session-cleanup.ts) and its call from
// /api/keep-alive. Throwaway users (sess-test-<hex>@example.invalid) with sessions expired 31 days ago,
// 29 days ago, and still valid; cleanup in `finally` with proof of zero leftover rows.
//   npx tsx --env-file=.env scripts/test-session-cleanup.ts                         (function only)
//   CRON_SECRET=<random> npx tsx scripts/with-server.ts scripts/test-session-cleanup.ts   (+ the route)
// The deletion is global by design: rows of OTHER users expired more than 30 days ago are deleted too
// (counted before the run and reported; on dev there should be none).
import { randomBytes, randomUUID } from "node:crypto";
import { prisma } from "../lib/prisma";
import { deleteLongExpiredSessions, SESSION_RETENTION_DAYS } from "../lib/session-cleanup";
import { reportFailure, startStep } from "./test-report";

const BASE = process.env.BASE_URL;
const suffix = randomBytes(4).toString("hex");
const userIds: string[] = [];
let checks = 0;
let failures = 0;
function check(label: string, ok: boolean, detail = "") {
  checks++;
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${!ok && detail ? `  (${detail})` : ""}`);
}
const DAY = 86_400_000;

async function makeUserWithSessions(label: string) {
  const id = randomUUID();
  const now = new Date();
  await prisma.user.create({ data: { id, name: `Sess ${label}`, email: `sess-test-${label}-${suffix}@example.invalid`, emailVerified: false, createdAt: now, updatedAt: now } });
  userIds.push(id);
  // Expiry relative to the DATABASE clock, so the test does not depend on this machine's clock.
  const [{ db }] = await prisma.$queryRaw<{ db: Date }[]>`SELECT now() AS db`;
  const mk = async (tag: string, expiresAt: Date) => {
    const sid = randomUUID();
    await prisma.session.create({ data: { id: sid, token: `${tag}-${randomBytes(16).toString("hex")}`, userId: id, expiresAt, createdAt: now, updatedAt: now } });
    return sid;
  };
  return {
    id,
    old: await mk("old", new Date(db.getTime() - 31 * DAY)),
    recent: await mk("recent", new Date(db.getTime() - 29 * DAY)),
    valid: await mk("valid", new Date(db.getTime() + 7 * DAY)),
  };
}
const exists = async (id: string) => (await prisma.session.count({ where: { id } })) === 1;

async function main() {
  let cleanupFailed = false;
  try {
    check("retention is 30 days", SESSION_RETENTION_DAYS === 30);
    startStep("other users' old sessions (counted, not touched by the setup)");
    const othersOld = await prisma.$queryRaw<{ n: bigint }[]>`SELECT count(*) AS n FROM "session" WHERE "expiresAt" < now() - interval '30 days'`;
    console.log(`INFO  sessions of other users expired more than 30 days ago before the run: ${othersOld[0].n}`);

    startStep("function");
    const a = await makeUserWithSessions("a");
    const deleted = await deleteLongExpiredSessions();
    check("the function reports at least the one old session", deleted >= 1, String(deleted));
    check("expired 31 days ago -> deleted", !(await exists(a.old)));
    check("expired 29 days ago -> kept", await exists(a.recent));
    check("still valid -> kept", await exists(a.valid));
    check("running it again deletes nothing of ours", (await deleteLongExpiredSessions()) >= 0 && (await exists(a.recent)) && (await exists(a.valid)));

    if (BASE) {
      startStep("route");
      const secret = process.env.CRON_SECRET;
      check("CRON_SECRET is set for the route check", Boolean(secret));
      const b = await makeUserWithSessions("b");
      const denied = await fetch(`${BASE}/api/keep-alive`);
      check("keep-alive without the secret -> 401 and deletes nothing", denied.status === 401 && (await exists(b.old)), String(denied.status));
      const r = await fetch(`${BASE}/api/keep-alive`, { headers: { authorization: `Bearer ${secret}` } });
      const body = await r.text();
      check("keep-alive with the secret -> 200 with exactly {\"ok\":true} (response unchanged)", r.status === 200 && body === '{"ok":true}', `${r.status} ${body}`);
      check("...and the 31-day-old session is gone, the others kept",
        !(await exists(b.old)) && (await exists(b.recent)) && (await exists(b.valid)));
    } else {
      console.log("INFO  BASE_URL not set: route check skipped (run through scripts/with-server.ts with CRON_SECRET)");
    }
  } catch (error) {
    failures++;
    reportFailure("unexpected error", error);
  } finally {
    try {
      await prisma.session.deleteMany({ where: { userId: { in: userIds } } });
      await prisma.user.deleteMany({ where: { id: { in: userIds } } });
      const left = (await prisma.user.count({ where: { id: { in: userIds } } })) + (await prisma.session.count({ where: { userId: { in: userIds } } }));
      console.log(`\nCleanup: ${userIds.length} users; leftover rows ${left}`);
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
