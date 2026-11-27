// Deletes Better Auth sessions that expired more than SESSION_RETENTION_DAYS ago (pre-launch review F6).
// Better Auth never deletes an expired session row unless that session is used again, so rows with the
// client IP and user-agent would otherwise stay forever. Called best-effort by the daily keep-alive cron.
// Uses the DATABASE clock (now()), like lib/throttle.ts. Returns the number of rows deleted.
import { prisma } from "@/lib/prisma";

export const SESSION_RETENTION_DAYS = 30;

export async function deleteLongExpiredSessions(): Promise<number> {
  return prisma.$executeRaw`
    DELETE FROM "session"
    WHERE "expiresAt" < now() - make_interval(days => ${SESSION_RETENTION_DAYS}::int)`;
}
