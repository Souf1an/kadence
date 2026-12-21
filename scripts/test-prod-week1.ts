// Tests lib/prod-week1.ts (npm run check:prod-week1): that it cannot write or delete, and that it sees
// what it should. Dev database only; throwaway rows (prodweek1-test-*) with cleanup in `finally` and a
// zero-leftover proof. No Blob operation at all (a fake lister is injected).
//   npx tsx --env-file=.env scripts/test-prod-week1.ts
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { prisma } from "../lib/prisma";
import {
  inReadOnlyTransaction, judgeCleanup, judgeDemo, judgePhotos, renderTable, runWeek1, storeIdFromToken,
  type BlobLister, type ListedBlob,
} from "../lib/prod-week1";
import { reportFailure, startStep } from "./test-report";

let checks = 0;
let failures = 0;
function check(label: string, ok: boolean, detail = "") {
  checks++;
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${!ok && detail ? `  (${detail})` : ""}`);
}
const DAY = 86_400_000;
const tag = `prodweek1-test-${randomBytes(4).toString("hex")}`;
const userIds: string[] = [];

async function counts() {
  const q = async (t: string) => Number((await prisma.$queryRawUnsafe<{ n: bigint }[]>(`SELECT count(*) AS n FROM "${t}"`))[0].n);
  return [await q("session"), await q("rateLimit"), await q("ThrottleBucket"), await q("Order"), await q("MenuItem"), await q("StockMovement"), await q("Ingredient"), await q("user")];
}
const refused = async (sql: string) => {
  try {
    await inReadOnlyTransaction(prisma, async (tx) => { await tx.$executeRawUnsafe(sql); });
    return "NOT REFUSED";
  } catch (e) {
    return /read-only|read only|25006/i.test(String((e as Error).message) + JSON.stringify((e as { meta?: unknown }).meta ?? "")) ? "refused" : `other error: ${(e as Error).name}`;
  }
};

async function main() {
  let cleanupFailed = false;
  try {
    startStep("source scan");
    const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
    const lib = strip(readFileSync("lib/prod-week1.ts", "utf8"));
    const script = strip(readFileSync("scripts/check-prod-week1.ts", "utf8"));
    for (const [name, src] of [["lib/prod-week1.ts", lib], ["scripts/check-prod-week1.ts", script]] as const) {
      check(`${name}: imports from @vercel/blob only list`, [...src.matchAll(/import\s*\{([^}]*)\}\s*from\s*"@vercel\/blob"/g)].every((m) => m[1].trim() === "list"));
      check(`${name}: no put/del/copy/head/rename call`, !/\b(put|del|copy|head|rename|upload)\s*\(/.test(src));
      check(`${name}: no Prisma write method`, !/\.(create|createMany|update|updateMany|upsert|delete|deleteMany)\s*\(/.test(src));
      check(`${name}: no write SQL`, !/\b(INSERT|UPDATE|DELETE|TRUNCATE|ALTER|DROP|CREATE|GRANT|REVOKE|COPY|VACUUM)\b/.test(src));
    }
    const execs = [...lib.matchAll(/\$executeRaw\w*`([^`]*)`/g)].map((m) => m[1].trim());
    check("the only $executeRaw is SET TRANSACTION READ ONLY, and it is the only one in the lib", execs.length === 1 && execs[0] === "SET TRANSACTION READ ONLY", execs.join("|"));
    check("the script has no $executeRaw or $queryRawUnsafe", !/\$executeRaw|\$queryRawUnsafe|\$executeRawUnsafe/.test(script));

    startStep("writes are refused");
    const before = await counts();
    check("insert refused", (await refused(`INSERT INTO "ThrottleBucket" ("key","count","windowStart") VALUES ('${tag}', 1, now())`)) === "refused");
    check("update refused", (await refused(`UPDATE "ThrottleBucket" SET "count" = 2 WHERE "key" = '${tag}'`)) === "refused");
    check("delete refused (even with no matching row)", (await refused(`DELETE FROM "ThrottleBucket" WHERE "key" = '${tag}'`)) === "refused");
    check("truncate refused", (await refused(`TRUNCATE "ThrottleBucket"`)) === "refused");
    check("create table refused", (await refused(`CREATE TABLE "${tag.replace(/-/g, "_")}" (id int)`)) === "refused");
    // Escape attempts: switching back to read-write must not let a later write through.
    for (const sql of ["SET TRANSACTION READ WRITE", "SET LOCAL transaction_read_only = off"]) {
      let wrote = true;
      try {
        await inReadOnlyTransaction(prisma, async (tx) => {
          try { await tx.$executeRawUnsafe(sql); } catch { /* the switch itself may be refused */ }
        });
      } catch { /* an aborted transaction is fine */ }
      try {
        await inReadOnlyTransaction(prisma, async (tx) => {
          try { await tx.$executeRawUnsafe(sql); } catch { return; }
          await tx.$executeRawUnsafe(`INSERT INTO "ThrottleBucket" ("key","count","windowStart") VALUES ('${tag}-esc', 1, now())`);
        });
      } catch { wrote = false; }
      const [{ n }] = await prisma.$queryRaw<{ n: bigint }[]>`SELECT count(*) AS n FROM "ThrottleBucket" WHERE "key" = ${tag + "-esc"}`;
      check(`after "${sql}" a write still does not land`, Number(n) === 0, `row count ${n}, wrote=${wrote}`);
      if (Number(n) !== 0) await prisma.$executeRaw`DELETE FROM "ThrottleBucket" WHERE "key" = ${tag + "-esc"}`;
    }
    check("nothing changed in any table", JSON.stringify(await counts()) === JSON.stringify(before));

    startStep("pure judgements");
    const now = new Date("2026-12-21T09:00:00Z");
    const mk = (n: number) => new Date(now.getTime() - n * DAY).toISOString().slice(0, 10);
    const full = new Map([[mk(6), 40], [mk(5), 30], [mk(4), 45], [mk(3), 28], [mk(2), 33], [mk(1), 41], [mk(0), 12]]);
    check("demo: data every day -> PASS", judgeDemo(full, now).status === "PASS");
    const gap = new Map(full); gap.set(mk(3), 0);
    check("demo: a missing day -> FAIL and names it", judgeDemo(gap, now).status === "FAIL" && judgeDemo(gap, now).detail.includes(mk(3)));
    check("demo: no demo orders -> FAIL", judgeDemo(new Map(), now).status === "FAIL");
    const early = new Date("2026-12-21T05:30:00Z");
    const partial = new Map(full); partial.set(mk(1), 3); partial.delete(mk(0));
    check("demo: before the reset window, partial yesterday/today is accepted", judgeDemo(partial, early).status === "PASS");
    const ok = { staleSessions: 0, oldestSessionExpiry: null, staleRateLimit: 0, oldestRateLimit: null, staleThrottle: 0, oldestThrottle: null };
    check("cleanup: 0/0/0 -> PASS", judgeCleanup(ok).status === "PASS");
    check("cleanup: one stale session -> FAIL", judgeCleanup({ ...ok, staleSessions: 1 }).status === "FAIL");
    check("cleanup: one stale rate limit -> FAIL", judgeCleanup({ ...ok, staleRateLimit: 1 }).status === "FAIL");
    check("cleanup: one stale bucket -> FAIL", judgeCleanup({ ...ok, staleThrottle: 1 }).status === "FAIL");
    const host = "abc123store.public.blob.vercel-storage.com";
    const url = (p: string) => `https://${host}/${p}`;
    const file = (p: string, ageMs: number, size = 1000): ListedBlob => ({ pathname: p, uploadedAt: new Date(now.getTime() - ageMs), size });
    const refs = [url("dishes/r/i/full-x.webp"), url("dishes/r/i/thumb-x.webp")];
    const good = [file("dishes/r/i/full-x.webp", DAY, 3000), file("dishes/r/i/thumb-x.webp", DAY, 500)];
    const p1 = judgePhotos(good, refs, now, "abc123store");
    check("photos: all referenced -> PASS with count and size", p1.status === "PASS" && p1.detail.startsWith("2 files") && p1.detail.includes("orphans 0"), p1.detail);
    const p2 = judgePhotos([...good, file("dishes/r/i/old-orphan.webp", 5 * DAY)], refs, now, "abc123store");
    check("photos: an old unreferenced file -> FAIL, orphans 1", p2.status === "FAIL" && p2.detail.includes("orphans 1"), p2.detail);
    const p3 = judgePhotos([...good, file("dishes/r/i/new.webp", 60_000)], refs, now, "abc123store");
    check("photos: an unreferenced file under 1 h old is not an orphan", p3.status === "PASS" && p3.detail.includes("1 under 1 h"), p3.detail);
    const p4 = judgePhotos(good.slice(0, 1), refs, now, "abc123store");
    check("photos: a referenced file missing from the store -> FAIL", p4.status === "FAIL" && p4.detail.includes("missing 1"), p4.detail);
    check("photos: a token of another store -> FAIL, no comparison", judgePhotos(good, refs, now, "otherstore").status === "FAIL");
    check("photos: no listing -> SKIP", judgePhotos(null, refs, now, null).status === "SKIP");
    check("storeIdFromToken reads the store id", storeIdFromToken("vercel_blob_rw_ABC123store_secretpart") === "abc123store" && storeIdFromToken("junk") === null);

    startStep("full run on the dev database");
    const calls: string[] = [];
    const fake: BlobLister = async (prefix) => { calls.push(prefix); return []; };
    const snapshot = await counts();
    const res = await runWeek1(prisma, fake, null);
    check("the fake store was only asked to list dishes/", calls.length === 1 && calls[0] === "dishes/", calls.join(","));
    check("five rows: cleanup, demo, photos, size, ledger", res.rows.map((r) => r.name).join("|") === "Cleanup cron|Demo reset|Photo sweep|Database size|Stock ledger", res.rows.map((r) => r.name).join("|"));
    const text = renderTable(res.rows);
    const secrets = [process.env.DATABASE_URL, process.env.DIRECT_URL, process.env.BLOB_READ_WRITE_TOKEN].filter(Boolean) as string[];
    check("the table contains no secret and no URL", !secrets.some((s) => text.includes(s)) && !/https?:\/\//.test(text));
    check("a run changes nothing", JSON.stringify(await counts()) === JSON.stringify(snapshot));
    const noStore = await runWeek1(prisma, null, null);
    check("without a token the photo line is SKIP", noStore.rows[2].status === "SKIP");

    startStep("stale rows are seen");
    const base = await runWeek1(prisma, null, null);
    const stale = (r: typeof base) => Number(/sessions >31d: (\d+)/.exec(r.rows[0].detail)![1]) + Number(/rate limits >2d: (\d+)/.exec(r.rows[0].detail)![1]) + Number(/buckets >2d: (\d+)/.exec(r.rows[0].detail)![1]);
    const uid = randomUUID();
    const t0 = new Date();
    await prisma.user.create({ data: { id: uid, name: "Week1 test", email: `${tag}@example.invalid`, emailVerified: false, createdAt: t0, updatedAt: t0 } });
    userIds.push(uid);
    await prisma.session.create({ data: { id: randomUUID(), token: `${tag}-${randomBytes(8).toString("hex")}`, userId: uid, expiresAt: new Date(Date.now() - 40 * DAY), createdAt: t0, updatedAt: t0 } });
    await prisma.$executeRaw`INSERT INTO "rateLimit" ("id","key","count","lastRequest") VALUES (${tag}, ${tag + "|/x"}, 1, ${BigInt(Date.now() - 3 * DAY)})`;
    await prisma.$executeRaw`INSERT INTO "ThrottleBucket" ("key","count","windowStart") VALUES (${tag}, 1, now() - interval '3 days')`;
    const seen = await runWeek1(prisma, null, null);
    check("three planted stale rows are counted (+3) and the row FAILs", stale(seen) === stale(base) + 3 && seen.rows[0].status === "FAIL", `${stale(base)} -> ${stale(seen)}`);
  } catch (error) {
    failures++;
    reportFailure("unexpected error", error);
  } finally {
    try {
      await prisma.$executeRaw`DELETE FROM "rateLimit" WHERE "id" = ${tag}`;
      await prisma.$executeRaw`DELETE FROM "ThrottleBucket" WHERE "key" IN (${tag}, ${tag + "-esc"})`;
      await prisma.session.deleteMany({ where: { userId: { in: userIds } } });
      await prisma.user.deleteMany({ where: { id: { in: userIds } } });
      const [{ n }] = await prisma.$queryRaw<{ n: bigint }[]>`
        SELECT ((SELECT count(*) FROM "rateLimit" WHERE "id" = ${tag}) + (SELECT count(*) FROM "ThrottleBucket" WHERE "key" LIKE ${tag + "%"})
              + (SELECT count(*) FROM "user" WHERE "email" LIKE ${tag + "%"}))::bigint AS n`;
      console.log(`\nCleanup: leftover rows ${n}`);
      if (Number(n) !== 0) cleanupFailed = true;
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
