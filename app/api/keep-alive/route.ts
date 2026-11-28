import { connection } from "next/server";
import { prisma } from "@/lib/prisma";
import { isCronAuthorized } from "@/lib/cron-auth";
import { cleanupThrottleBuckets } from "@/lib/throttle";
import { deleteLongExpiredSessions } from "@/lib/session-cleanup";
import { deleteStaleRateLimitRows } from "@/lib/rate-limit-cleanup";

// Daily Vercel cron (vercel.json) that keeps the Supabase Free project from pausing for
// inactivity. Vercel sends `Authorization: Bearer <CRON_SECRET>` when CRON_SECRET is set
// in the project. Fails closed: if CRON_SECRET is missing, every request gets 401.
// Responds with { ok: true } only: no data, no counts, no error details.

const json = (body: object, status: number) =>
  Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

export async function GET(request: Request) {
  // Always run at request time, never prerendered at build (Cache Components).
  await connection();

  if (!isCronAuthorized(request.headers.get("authorization"))) {
    return json({ ok: false }, 401);
  }

  try {
    // One trivial read through the normal Prisma runtime path (pooler, pg adapter).
    await prisma.restaurant.count();
    // Best-effort housekeeping: throttle buckets older than a day (lib/throttle.ts). Never changes
    // the response; errors are ignored on purpose (nothing logged, no data in any output).
    await cleanupThrottleBuckets().catch(() => undefined);
    // Same rule: Better Auth sessions that expired more than 30 days ago (lib/session-cleanup.ts).
    await deleteLongExpiredSessions().catch(() => undefined);
    // Same rule: Better Auth rate-limit rows (raw IP in the key) idle for more than a day.
    await deleteStaleRateLimitRows().catch(() => undefined);
    return json({ ok: true }, 200);
  } catch (error) {
    // Name and code only: Prisma/pg messages can include host names or query details.
    const e = error as { name?: string; code?: string };
    console.error("keep-alive failed", { name: e?.name, code: e?.code });
    return json({ ok: false }, 500);
  }
}
