import { createHash, timingSafeEqual } from "node:crypto";
import { connection } from "next/server";
import { prisma } from "@/lib/prisma";

// Daily Vercel cron (vercel.json) that keeps the Supabase Free project from pausing for
// inactivity. Vercel sends `Authorization: Bearer <CRON_SECRET>` when CRON_SECRET is set
// in the project. Fails closed: if CRON_SECRET is missing, every request gets 401.
// Responds with { ok: true } only: no data, no counts, no error details.

const json = (body: object, status: number) =>
  Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

const digest = (value: string) => createHash("sha256").update(value).digest();

function isAuthorized(header: string | null): boolean {
  const secret = process.env.CRON_SECRET?.trim();
  if (!secret || !header) return false;
  // Compare fixed-length digests in constant time (no early exit on the first wrong character).
  return timingSafeEqual(digest(header), digest(`Bearer ${secret}`));
}

export async function GET(request: Request) {
  // Always run at request time, never prerendered at build (Cache Components).
  await connection();

  if (!isAuthorized(request.headers.get("authorization"))) {
    return json({ ok: false }, 401);
  }

  try {
    // One trivial read through the normal Prisma runtime path (pooler, pg adapter).
    await prisma.restaurant.count();
    return json({ ok: true }, 200);
  } catch (error) {
    // Name and code only: Prisma/pg messages can include host names or query details.
    const e = error as { name?: string; code?: string };
    console.error("keep-alive failed", { name: e?.name, code: e?.code });
    return json({ ok: false }, 500);
  }
}
