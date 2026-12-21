// First-week production check (npm run check:prod-week1), READ-ONLY by construction. Not "use server".
//
// Proves the two daily crons worked from their EFFECTS (Vercel Hobby keeps no usable logs), and adds
// the database size, the stock ledger and the dish photos:
//   - cleanup cron (/api/keep-alive): sessions expired for more than 31 days, rate-limit rows and
//     throttle buckets idle for more than 2 days must not exist (the cron deletes at 1 day and 30 days;
//     the extra day is the gap between two runs);
//   - demo reset (/api/demo-reset): served demo orders for each of the last 7 days;
//   - photo sweep: files in the Blob store against the rows that reference them (orphans, missing, size);
//   - database size, stock ledger (lib/inventory-integrity.ts).
//
// Why it cannot write:
//   1. every database statement runs inside ONE transaction that starts with SET TRANSACTION READ ONLY:
//      Postgres itself refuses any write (scripts/test-prod-week1.ts tries an insert, an update, a delete
//      and a switch back to read-write, and proves nothing changed);
//   2. the only Blob function imported is list(); put/del/copy are never imported and no object here
//      has such a method (the test scans this file and the script);
//   3. no secret is printed: the project is shown as a masked ref, errors as name and code only.
// A static Blob token can always write (Vercel offers no read-only token), so step 2 is what protects
// the store: this code has no write call.
import { list } from "@vercel/blob";
import type { Prisma, PrismaClient } from "@/app/generated/prisma/client";
import { PHOTO_PREFIX, storedPathname } from "@/lib/dish-photo-rules";
import { verifyInventory } from "@/lib/inventory-integrity";

export type Status = "PASS" | "WARN" | "FAIL" | "SKIP";
export type Row = { name: string; status: Status; detail: string };
export type ListedBlob = { pathname: string; uploadedAt: Date; size: number };
/** Lists the files under a prefix. The only Blob capability this check has. */
export type BlobLister = (prefix: string) => Promise<ListedBlob[]>;

const DAY = 86_400_000;
export const SESSION_GRACE_DAYS = 31; // the cron deletes sessions expired for more than 30 days
export const IDLE_GRACE_DAYS = 2; // the cron deletes rate-limit rows and buckets idle for more than 1 day
export const DEMO_MIN_ORDERS_PER_DAY = 15; // the seed makes 25 to 60 a day
export const SWEEP_MIN_AGE_MS = 60 * 60 * 1000; // a younger unreferenced file may be an upload in flight

// ---- helpers ---------------------------------------------------------------------------------------

export function projectRef(url: string | undefined): string | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    const user = decodeURIComponent(u.username);
    if (user.startsWith("postgres.")) return user.slice("postgres.".length);
    return u.hostname.split(".")[0] || null;
  } catch {
    return null;
  }
}
export const maskRef = (ref: string) => `${ref.slice(0, 4)}… (${ref.length} chars)`;
const mb = (bytes: number | bigint) => Number(bytes) / (1024 * 1024);
const day = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : "none");

/** All the database work of the check, in one read-only transaction. */
export async function inReadOnlyTransaction<T>(db: PrismaClient, fn: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
  return db.$transaction(
    async (tx) => {
      await tx.$executeRaw`SET TRANSACTION READ ONLY`;
      const [state] = await tx.$queryRaw<{ ro: string }[]>`SELECT current_setting('transaction_read_only') AS ro`;
      if (state.ro !== "on") throw Object.assign(new Error("the transaction is not read-only"), { name: "NotReadOnly" });
      return fn(tx);
    },
    { maxWait: 10_000, timeout: 90_000 },
  );
}

/** The store id inside a static Blob token ("vercel_blob_rw_<storeId>_<secret>"), lowercased, or null. */
export function storeIdFromToken(token: string): string | null {
  const parts = token.split("_");
  return parts.length >= 5 && parts[0] === "vercel" && parts[1] === "blob" && parts[3] ? parts[3].toLowerCase() : null;
}

/** The only Blob call: list(). Reads BLOB_READ_WRITE_TOKEN from the environment (the SDK's own rule). */
export function makeBlobLister(token: string): BlobLister {
  return async (prefix) => {
    const out: ListedBlob[] = [];
    let cursor: string | undefined;
    do {
      const page = await list({ prefix, cursor, limit: 1000, token });
      for (const b of page.blobs) out.push({ pathname: b.pathname, uploadedAt: new Date(b.uploadedAt), size: b.size });
      cursor = page.hasMore ? page.cursor : undefined;
    } while (cursor);
    return out;
  };
}

// ---- pure judgements (tested without a database) ------------------------------------------------------

export type CleanupFacts = {
  staleSessions: number; oldestSessionExpiry: Date | null;
  staleRateLimit: number; oldestRateLimit: Date | null;
  staleThrottle: number; oldestThrottle: Date | null;
};
export function judgeCleanup(f: CleanupFacts): Row {
  const detail = `expired sessions >${SESSION_GRACE_DAYS}d: ${f.staleSessions} (oldest expiry ${day(f.oldestSessionExpiry)}); ` +
    `idle rate limits >${IDLE_GRACE_DAYS}d: ${f.staleRateLimit} (oldest ${day(f.oldestRateLimit)}); ` +
    `idle buckets >${IDLE_GRACE_DAYS}d: ${f.staleThrottle} (oldest ${day(f.oldestThrottle)})`;
  const bad = f.staleSessions + f.staleRateLimit + f.staleThrottle > 0;
  return { name: "Cleanup cron", status: bad ? "FAIL" : "PASS", detail };
}

/** `days`: served demo orders per UTC day (only days that have some). `todayUtc`: "YYYY-MM-DD" of now. */
export function judgeDemo(days: Map<string, number>, now: Date): Row {
  const list7: string[] = [];
  for (let i = 6; i >= 0; i--) list7.push(new Date(now.getTime() - i * DAY).toISOString().slice(0, 10));
  const beforeReset = now.getUTCHours() < 7; // the reset fires between 06:00 and 06:59 UTC
  const required = list7.slice(0, -1).filter((_, i, a) => !(beforeReset && i === a.length - 1)); // not today; not yesterday before the reset
  const counts = list7.map((d) => days.get(d) ?? 0);
  const short = required.filter((d) => (days.get(d) ?? 0) < DEMO_MIN_ORDERS_PER_DAY);
  const detail = `served orders per day, oldest to today: ${counts.join(" ")}` + (beforeReset ? " (before 07:00 UTC: yesterday and today may be partial)" : "");
  if (days.size === 0) return { name: "Demo reset", status: "FAIL", detail: "no served demo orders at all" };
  return { name: "Demo reset", status: short.length ? "FAIL" : "PASS", detail: short.length ? `${detail}; too few on ${short.join(", ")}` : detail };
}

export function judgePhotos(files: ListedBlob[] | null, referencedUrls: string[], now: Date, storeId: string | null): Row {
  const referenced = new Set<string>();
  const hosts = new Set<string>();
  for (const u of referencedUrls) {
    const p = storedPathname(u);
    if (p) referenced.add(p);
    try { hosts.add(new URL(u).hostname.toLowerCase()); } catch { /* ignored: not a URL */ }
  }
  if (files === null) return { name: "Photo sweep", status: "SKIP", detail: `no BLOB_READ_WRITE_TOKEN: orphans not checked (${referenced.size} files referenced by dishes)` };
  if (storeId && [...hosts].some((h) => !h.startsWith(`${storeId}.`))) {
    return { name: "Photo sweep", status: "FAIL", detail: "the token belongs to a different store than the photos in this database: stop (dev token against production?)" };
  }
  const present = new Set(files.map((f) => f.pathname));
  const orphans = files.filter((f) => !referenced.has(f.pathname) && now.getTime() - f.uploadedAt.getTime() > SWEEP_MIN_AGE_MS);
  const fresh = files.filter((f) => !referenced.has(f.pathname)).length - orphans.length;
  const missing = [...referenced].filter((p) => p.startsWith(PHOTO_PREFIX) && !present.has(p)).length;
  const total = files.reduce((s, f) => s + f.size, 0);
  const bad = orphans.length > 0 || missing > 0;
  return {
    name: "Photo sweep",
    status: bad ? "FAIL" : "PASS",
    detail: `${files.length} files, ${mb(total).toFixed(2)} MB; orphans ${orphans.length}${fresh ? ` (+${fresh} under 1 h old, an upload in flight)` : ""}; missing ${missing}`,
  };
}

// ---- the whole check ---------------------------------------------------------------------------------------

export type Week1Result = { rows: Row[]; problems: string[]; readOnly: true };

export async function runWeek1(db: PrismaClient, lister: BlobLister | null, token: string | null = null): Promise<Week1Result> {
  const warnMb = Number(process.env.CHECK_DB_SIZE_WARN_MB) > 0 ? Number(process.env.CHECK_DB_SIZE_WARN_MB) : 250;
  const failMb = Number(process.env.CHECK_DB_SIZE_FAIL_MB) > 0 ? Number(process.env.CHECK_DB_SIZE_FAIL_MB) : 400;
  // The listing first, then the rows: a photo saved in between is in the rows, never a false orphan.
  let files: ListedBlob[] | null = null;
  let blobError: string | null = null;
  if (lister) {
    try { files = await lister(PHOTO_PREFIX); } catch (e) { blobError = `name=${(e as Error).name}`; }
  }
  const rows: Row[] = [];
  const problems: string[] = [];

  await inReadOnlyTransaction(db, async (tx) => {
    // 1. cleanup cron
    const [c] = await tx.$queryRaw<{ s: bigint; so: Date | null; r: bigint; ro: bigint | null; t: bigint; tt: Date | null }[]>`
      SELECT (SELECT count(*) FROM "session" WHERE "expiresAt" < now() - make_interval(days => ${SESSION_GRACE_DAYS}::int))::bigint AS s,
             (SELECT min("expiresAt") FROM "session") AS so,
             (SELECT count(*) FROM "rateLimit" WHERE "lastRequest" < (extract(epoch FROM now()) * 1000)::bigint - ${IDLE_GRACE_DAYS * DAY}::bigint)::bigint AS r,
             (SELECT min("lastRequest") FROM "rateLimit") AS ro,
             (SELECT count(*) FROM "ThrottleBucket" WHERE "windowStart" < now() - make_interval(days => ${IDLE_GRACE_DAYS}::int))::bigint AS t,
             (SELECT min("windowStart") FROM "ThrottleBucket") AS tt`;
    rows.push(judgeCleanup({
      staleSessions: Number(c.s), oldestSessionExpiry: c.so,
      staleRateLimit: Number(c.r), oldestRateLimit: c.ro === null ? null : new Date(Number(c.ro)),
      staleThrottle: Number(c.t), oldestThrottle: c.tt,
    }));

    // 2. demo reset
    const [{ now }] = await tx.$queryRaw<{ now: Date }[]>`SELECT (now() AT TIME ZONE 'UTC') AS now`;
    const perDay = await tx.$queryRaw<{ d: Date; n: bigint }[]>`
      SELECT o."createdAt"::date AS d, count(*)::bigint AS n
      FROM "Order" o JOIN "Restaurant" r ON r."id" = o."restaurantId"
      WHERE r."isDemo" AND o."status" = 'SERVED' AND o."createdAt" >= (now() AT TIME ZONE 'UTC') - interval '8 days'
      GROUP BY 1`;
    rows.push(judgeDemo(new Map(perDay.map((p) => [p.d.toISOString().slice(0, 10), Number(p.n)])), now));

    // 3. photos
    const photoRows = await tx.menuItem.findMany({
      where: { OR: [{ imageUrl: { startsWith: "https://" } }, { thumbUrl: { startsWith: "https://" } }] },
      select: { imageUrl: true, thumbUrl: true },
    });
    const urls = photoRows.flatMap((r) => [r.imageUrl, r.thumbUrl]).filter((u): u is string => Boolean(u));
    const photoRow = blobError
      ? { name: "Photo sweep", status: "FAIL" as Status, detail: `the Blob listing failed (${blobError}): wrong or expired token?` }
      : judgePhotos(files, urls, new Date(), token ? storeIdFromToken(token) : null);
    rows.push(photoRow);

    // 4. database size
    const [s] = await tx.$queryRaw<{ bytes: bigint }[]>`SELECT pg_database_size(current_database()) AS bytes`;
    const size = mb(s.bytes);
    rows.push({
      name: "Database size",
      status: size >= failMb ? "FAIL" : size >= warnMb ? "WARN" : "PASS",
      detail: `${size.toFixed(1)} MB (warn from ${warnMb}, fail from ${failMb})`,
    });

    // 5. stock ledger
    const inv = await verifyInventory(tx);
    problems.push(...inv.problems);
    rows.push({
      name: "Stock ledger",
      status: inv.problems.length ? "FAIL" : "PASS",
      detail: inv.problems.length ? `${inv.problems.length} problems (listed below)` : `${inv.ingredients} ingredients, ${inv.movements} movements, every stock equals its movements`,
    });
  });

  return { rows, problems, readOnly: true };
}

export function renderTable(rows: Row[]): string {
  const w = Math.max(...rows.map((r) => r.name.length));
  return rows.map((r) => `${r.status.padEnd(5)} ${r.name.padEnd(w)}  ${r.detail}`).join("\n");
}
