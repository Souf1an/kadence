import { connection } from "next/server";
import { isCronAuthorized } from "@/lib/cron-auth";
import { resetDemo } from "@/lib/demo-seed";
import { transactionLimitDetail } from "@/lib/tx-options";

// Daily Vercel cron (vercel.json, 06:00 UTC; Hobby fires anywhere in that hour) that resets the
// demo restaurant (lib/demo-seed.ts). Protected exactly like /api/keep-alive (shared
// lib/cron-auth.ts): Bearer CRON_SECRET, constant-time compare, fails closed when unset.
// Responds with { ok: true } or { ok: false } only: no counts, no error details.
// Needs DEMO_PASSWORD (at least 16 characters) in the environment.

// Vercel Hobby with fluid compute: default and maximum function duration are 300 s.
export const maxDuration = 300;

const json = (body: object, status: number) =>
  Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

export async function GET(request: Request) {
  // Always run at request time, never prerendered at build (Cache Components).
  await connection();

  if (!isCronAuthorized(request.headers.get("authorization"))) {
    return json({ ok: false }, 401);
  }

  try {
    // "already-running" (another reset holds the lock) is fine too: the demo is being reset.
    await resetDemo();
    return json({ ok: true }, 200);
  } catch (error) {
    // Name and code only: messages can contain query details.
    const e = error as { name?: string; code?: string };
    console.error("demo-reset failed", { name: e?.name, code: e?.code, ...transactionLimitDetail(e) });
    return json({ ok: false }, 500);
  }
}
