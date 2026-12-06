import { Pool } from "pg";
import { attachDatabasePool } from "@vercel/functions/db-connections";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../app/generated/prisma/client";
import { requireInProduction } from "./env";
import { guardAdapter, guardClient } from "./prisma-guard";
import { PG_SESSION_OPTIONS } from "./db-session";

const globalForPrisma = globalThis as unknown as { prisma?: PrismaClient };

function createClient() {
  // Without a URL, pg silently connects to localhost:5432. In production, throw instead.
  // Pool options are pg's defaults, exactly as when PrismaPg created the pool itself: max 10 connections,
  // idleTimeoutMillis 10 000, no connection timeout (the timing analysis in HANDOFF depends on max 10).
  const pool = new Pool({ connectionString: requireInProduction("DATABASE_URL"), options: PG_SESSION_OPTIONS });
  // Vercel Fluid compute: keeps the instance alive just long enough to close idle clients before it
  // suspends (Vercel and Prisma docs). Outside Vercel (VERCEL_URL/VERCEL_REGION unset) it only wraps
  // pool.connect and listens to "release"; nothing is scheduled. Subpath import: no OIDC code loaded.
  attachDatabasePool(pool);
  // disposeExternalPool: $disconnect() ends this pool, as it did when PrismaPg owned it (scripts exit
  // promptly instead of waiting for idle clients). Option from @prisma/adapter-pg's own source (7.10.1).
  // lib/prisma-guard.ts: no statement may run after its transaction has ended (a Prisma 7.10.1 leak).
  return guardClient(new PrismaClient({ adapter: guardAdapter(new PrismaPg(pool, { disposeExternalPool: true })) }));
}

export const prisma = globalForPrisma.prisma ?? createClient();

if (process.env.NODE_ENV !== "production") globalForPrisma.prisma = prisma;
