// Deletes Better Auth rate-limit rows ("rateLimit") whose last request is older than one day. Their key is
// "<client IP>|<path>" (better-auth 1.7.25, api/rate-limiter), and Better Auth deletes old rows only when
// a later request opens a new window, so an IP could otherwise stay indefinitely on a quiet site.
// "lastRequest" is Date.now() at the last counted request, in epoch MILLISECONDS (bigint). The cutoff
// uses the DATABASE clock. The longest Better Auth window is far below a day, so no live counter is
// affected. Called best-effort by the daily keep-alive cron. Returns the number of rows deleted.
import { prisma } from "@/lib/prisma";

export const RATE_LIMIT_RETENTION_MS = 86_400_000; // 1 day

export async function deleteStaleRateLimitRows(): Promise<number> {
  return prisma.$executeRaw`
    DELETE FROM "rateLimit"
    WHERE "lastRequest" < (extract(epoch FROM now()) * 1000)::bigint - ${RATE_LIMIT_RETENTION_MS}::bigint`;
}
