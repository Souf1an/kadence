// The demo-only part of the staff/owner WRITE hook (lib/staff.ts getStaffContextForWrite and
// getOwnerContextForWrite). Plain module (not "use server"), testable without a request.
//
// Order (owner's rule, step 18), AFTER authorization (session, membership, role) and only in DEMO
// restaurants:
//   1. DEMO_RESTRICTED for actions that are disabled in the demo;
//   2. the throttle token (lib/throttle.ts takeToken: database clock, one atomic statement): the client
//      bucket first (a throttled client never uses up the global budget), then the global one;
//   3. the reset check: ONE read-only statement on pg_locks, true when the demo reset's advisory lock
//      (exclusive, granted) is currently held. It never acquires an advisory lock, never runs inside the
//      action's transaction and holds no lock, so it can neither block nor be blocked by the reset's own
//      pg_try_advisory_xact_lock. During a reset the action answers DEMO_RESETTING at once and does
//      nothing, instead of pinning a pool connection for up to the gate's 3.5 s (gated writes) or the
//      whole reset (single-statement writes). The gate and its timeouts stay as the backstop for the
//      short window between this check and the reset taking its lock.
//   4. the action.
// Both the token and the check run BEFORE the action's transaction: a refused request holds a pool
// connection for one statement at a time. Real restaurants never pass through any of it (no statement).
import { prisma } from "@/lib/prisma";
import { clientIpFrom, hashClientIp, takeToken } from "@/lib/throttle";
import { demoResetLockKey } from "@/lib/demo-config";

export type WriteRefusal = "DEMO_RESTRICTED" | "RATE_LIMITED" | "DEMO_RESETTING";
export type WriteOpts = { demoRestricted?: boolean };
type Limit = { limit: number; windowSeconds: number };
export type DemoWriteLimits = { client: Limit; unknown: Limit; global: Limit };

export const DEMO_WRITE_LIMITS: DemoWriteLimits = {
  client: { limit: 60, windowSeconds: 60 }, // per client (HMAC of the single trusted address)
  unknown: { limit: 30, windowSeconds: 60 }, // shared by every client without a trustworthy address
  global: { limit: 600, windowSeconds: 60 }, // all demo writes together
};

/** The throttle keys of a request: an HMAC of the client address, never the raw IP (lib/throttle.ts). */
export function demoWriteKeys(headers: Headers, prefix = "demo-write", limits: DemoWriteLimits = DEMO_WRITE_LIMITS) {
  const ip = clientIpFrom(headers);
  return {
    client: ip ? `${prefix}:ip:${hashClientIp(ip)}` : `${prefix}:unknown`,
    clientLimit: ip ? limits.client : limits.unknown,
    global: `${prefix}:global`,
  };
}

/** True when this demo write may proceed (takes one token from the client bucket, then the global one). */
export async function demoWriteAllowed(headers: Headers, prefix = "demo-write", limits: DemoWriteLimits = DEMO_WRITE_LIMITS): Promise<boolean> {
  const keys = demoWriteKeys(headers, prefix, limits);
  if (!(await takeToken(keys.client, keys.clientLimit.limit, keys.clientLimit.windowSeconds))) return false;
  return takeToken(keys.global, limits.global.limit, limits.global.windowSeconds);
}

/**
 * True while the demo reset of this slug holds its advisory lock. ONE read-only statement on pg_locks
 * (readable by every role); the key is the reset's own (demoResetLockKey). A bigint advisory key appears
 * in pg_locks as classid = its high 32 bits and objid = its low 32 bits, with objsubid = 1.
 */
export async function demoResetRunning(slug: string): Promise<boolean> {
  const [row] = await prisma.$queryRaw<{ running: boolean }[]>`
    SELECT EXISTS (
      SELECT 1 FROM pg_locks
      WHERE locktype = 'advisory' AND granted AND mode = 'ExclusiveLock' AND objsubid = 1
        AND ((classid::bigint << 32) | objid::bigint) = hashtext(${demoResetLockKey(slug)})::bigint
    ) AS running`;
  return row?.running === true;
}

/** Steps 1 to 3 for an authorized request; null = go ahead. Real restaurants: null, no statement. */
export async function demoWriteRefusal(restaurant: { slug: string; isDemo: boolean }, headers: Headers, opts: WriteOpts = {}): Promise<WriteRefusal | null> {
  if (!restaurant.isDemo) return null;
  if (opts.demoRestricted) return "DEMO_RESTRICTED";
  if (!(await demoWriteAllowed(headers))) return "RATE_LIMITED";
  if (await demoResetRunning(restaurant.slug)) return "DEMO_RESETTING";
  return null;
}
