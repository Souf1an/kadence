// Bearer check shared by the Vercel cron routes (app/api/keep-alive, app/api/demo-reset). Vercel
// sends `Authorization: Bearer <CRON_SECRET>` when CRON_SECRET is set in the project. Fails
// closed: if CRON_SECRET is missing, nothing is authorized. Never logs or returns the secret.
import { createHash, timingSafeEqual } from "node:crypto";

const digest = (value: string) => createHash("sha256").update(value).digest();

export function isCronAuthorized(header: string | null): boolean {
  const secret = process.env.CRON_SECRET?.trim();
  if (!secret || !header) return false;
  // Compare fixed-length digests in constant time (no early exit on the first wrong character).
  return timingSafeEqual(digest(header), digest(`Bearer ${secret}`));
}
