// The restaurant gate: the FIRST row lock of every mutating transaction that can run in a demo
// restaurant. Plain module (not "use server").
//
// GLOBAL RULE (do not break): the Restaurant row lock is always the first row lock taken; no path may
// request it while holding another row lock.
//
// Why (measured Nov 28, 2026): the demo reset (lib/demo-seed.ts) locks the demo Restaurant row FOR
// UPDATE and then deletes the demo's rows. An order start held its Order and Ingredient rows and only
// THEN needed FOR KEY SHARE on the Restaurant row (the foreign key check of its CONSUMPTION movement
// insert), so the two waited for each other: 3 of 3 trials deadlocked (SQLSTATE 40P01). Taking the
// Restaurant lock FIRST means a transaction that meets a running reset waits before it holds anything,
// so no cycle can form.
//
// Modes:
//   "share" = FOR KEY SHARE: conflicts only with FOR UPDATE (the reset), so ordinary writes never block
//             each other on it;
//   "cap"   = FOR NO KEY UPDATE: also conflicts with itself, so capped creates of one restaurant
//             serialize (hard caps, lib/size-caps.ts). Taking "cap" after "share" on the same row is a
//             lock upgrade: two upgraders cannot deadlock, because NO KEY UPDATE does not conflict with
//             the other transaction's KEY SHARE (the second upgrader just waits for the first to finish).
//
// lock_timeout is scoped to the gate statement only: three statements (set 3000 ms; lock; restore the
// session's own value from pg_settings.reset_val), all transaction-local (set_config(..., true)). Every
// later lock wait in the transaction keeps the normal behavior. A gate that waits more than 3 s raises
// SQLSTATE 55P03: in a demo restaurant that means a reset is running (the caller returns DEMO_RESETTING
// and writes nothing: the whole transaction rolls back); elsewhere a gate wait should never happen and is
// treated as a generic error.
import type { Prisma } from "@/app/generated/prisma/client";
import { prisma } from "@/lib/prisma";

export type GateMode = "share" | "cap";
/** Optional last argument of the gated cores: the caller's isDemo (from the staff context), so a real restaurant pays nothing. */
export type CoreOpts = { demo?: boolean };
export const GATE_LOCK_TIMEOUT_MS = 3_000;

/** The gate could not get the Restaurant row within GATE_LOCK_TIMEOUT_MS (SQLSTATE 55P03). */
export class RestaurantBusy extends Error {
  constructor() {
    super("restaurant row busy");
    this.name = "RestaurantBusy";
  }
}

function isLockTimeout(e: unknown): boolean {
  const err = e as { code?: string; message?: string; meta?: { driverAdapterError?: { cause?: { originalCode?: string; code?: string } } } } | null;
  const cause = err?.meta?.driverAdapterError?.cause;
  return cause?.originalCode === "55P03" || cause?.code === "55P03" || err?.code === "55P03" || /lock timeout/i.test(String(err?.message ?? ""));
}

/**
 * The gate. `isDemo` is what the caller already knows WITHOUT a lock (the staff context, or a column
 * joined to a read it does anyway). Only demo restaurants can meet a reset, so:
 *   - mode "share", not a demo: NOTHING happens (no statement, no lock); returns { isDemo: false };
 *   - mode "share", a demo: FOR KEY SHARE with the scoped 3 s lock_timeout (3 statements);
 *   - mode "cap", not a demo: FOR NO KEY UPDATE, no lock_timeout statements (1 statement);
 *   - mode "cap", a demo: FOR NO KEY UPDATE with the scoped lock_timeout (3 statements).
 * When it locks, it returns { isDemo } RE-READ from the locked row (null if the restaurant does not
 * exist). It MUST be the first row lock of the transaction (rule above). Throws RestaurantBusy when the
 * lock is not granted within GATE_LOCK_TIMEOUT_MS.
 */
export async function gateRestaurant(tx: Prisma.TransactionClient, restaurantId: string, mode: GateMode, isDemo: boolean): Promise<{ isDemo: boolean } | null> {
  if (!isDemo && mode === "share") return { isDemo: false };
  const lock = () => (mode === "cap"
    ? tx.$queryRaw<{ isDemo: boolean }[]>`SELECT "isDemo" FROM "Restaurant" WHERE "id" = ${restaurantId} FOR NO KEY UPDATE`
    : tx.$queryRaw<{ isDemo: boolean }[]>`SELECT "isDemo" FROM "Restaurant" WHERE "id" = ${restaurantId} FOR KEY SHARE`);
  if (!isDemo) return (await lock())[0] ?? null;
  await tx.$queryRaw`SELECT set_config('lock_timeout', ${`${GATE_LOCK_TIMEOUT_MS}ms`}, true)`;
  let rows: { isDemo: boolean }[];
  try {
    rows = await lock();
  } catch (e) {
    if (isLockTimeout(e)) throw new RestaurantBusy();
    throw e;
  }
  await tx.$queryRaw`SELECT set_config('lock_timeout', (SELECT reset_val FROM pg_settings WHERE name = 'lock_timeout'), true)`;
  return rows[0] ?? null;
}

/** The caller's isDemo when it has one, else ONE plain read (direct core calls, mostly tests). */
export async function knownDemo(restaurantId: string, demo: boolean | undefined): Promise<boolean> {
  return demo ?? readIsDemo(restaurantId);
}

/** isDemo WITHOUT a lock (for choosing a mode, or for mapping a RestaurantBusy). */
export async function readIsDemo(restaurantId: string): Promise<boolean> {
  const r = await prisma.restaurant.findUnique({ where: { id: restaurantId }, select: { isDemo: true } });
  return r?.isDemo === true;
}

/**
 * "DEMO_RESETTING" when `error` is a gate timeout; null otherwise (a generic error). A gate timeout can
 * only happen in a demo restaurant: the lock_timeout statements run only when isDemo (see gateRestaurant),
 * so a real restaurant's gate never times out. No extra read is needed. (`_restaurantId` is kept so the
 * call sites read the same; it is not used.)
 */
export async function demoResettingCode(error: unknown, _restaurantId?: string): Promise<"DEMO_RESETTING" | null> {
  void _restaurantId;
  return error instanceof RestaurantBusy ? "DEMO_RESETTING" : null;
}
