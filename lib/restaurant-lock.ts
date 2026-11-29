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
// The gate's wait is bounded, in DEMO restaurants only, by two timeouts scoped to the gate statement:
// lock_timeout 3000 ms and statement_timeout 3500 ms. lock_timeout alone is not enough: PostgreSQL applies
// it "separately to each lock acquisition attempt", and a row lock with queued waiters can take two
// attempts (the tuple lock, then the holder's transaction), so one gate could wait about 2 x 3 s;
// statement_timeout caps the whole statement at 3.5 s. Three statements, all transaction-local
// (set_config(..., true)): (1) read the CURRENT values of both settings and set the gate's values, in ONE
// statement (a MATERIALIZED CTE reads them before anything is set; never a hardcoded default, since
// Supabase can set role-level timeouts); (2) the lock; (3) restore both previous values. Every later
// statement and lock wait in the transaction keeps its normal limits. A gate that times out raises
// SQLSTATE 55P03 (lock_timeout) or 57014 (statement_timeout): ONLY when the lock statement itself raises
// it, the gate throws RestaurantBusy (the caller returns DEMO_RESETTING and writes nothing: the whole
// transaction rolls back). A 57014 from any other statement stays a generic error. A real restaurant's
// gate never sets a timeout, so it never times out.
import type { Prisma } from "@/app/generated/prisma/client";
import { prisma } from "@/lib/prisma";

export type GateMode = "share" | "cap";
/** Optional last argument of the gated cores: the caller's isDemo (from the staff context), so a real restaurant pays nothing. */
export type CoreOpts = { demo?: boolean };
export const GATE_LOCK_TIMEOUT_MS = 3_000;
export const GATE_STATEMENT_TIMEOUT_MS = 3_500;

/** The gate could not get the Restaurant row in time (SQLSTATE 55P03 or 57014 from the gate statement). */
export class RestaurantBusy extends Error {
  constructor() {
    super("restaurant row busy");
    this.name = "RestaurantBusy";
  }
}

/** The SQLSTATE of a database error (Prisma's driver-adapter error or a raw pg error), if any. */
function sqlState(e: unknown): string | undefined {
  const err = e as { code?: string; meta?: { driverAdapterError?: { cause?: { originalCode?: string; code?: string } } } } | null;
  const cause = err?.meta?.driverAdapterError?.cause;
  return cause?.originalCode ?? cause?.code ?? err?.code;
}

/**
 * True when an error raised BY THE GATE'S LOCK STATEMENT is one of its two timeouts: 55P03 (lock_timeout)
 * or 57014 (statement_timeout, query_canceled). Only gateRestaurant calls it, around that one statement:
 * a 57014 anywhere else never reaches it and stays a generic error. Exported for the unit tests.
 */
export function isGateTimeout(e: unknown): boolean {
  const code = sqlState(e);
  return code === "55P03" || code === "57014" || /lock timeout|canceling statement due to statement timeout/i.test(String((e as { message?: string } | null)?.message ?? ""));
}

/**
 * The gate. `isDemo` is what the caller already knows WITHOUT a lock (the staff context, or a column
 * joined to a read it does anyway). Only demo restaurants can meet a reset, so:
 *   - mode "share", not a demo: NOTHING happens (no statement, no lock); returns { isDemo: false };
 *   - mode "share", a demo: FOR KEY SHARE with the scoped timeouts (3 s lock, 3.5 s statement; 3 statements);
 *   - mode "cap", not a demo: FOR NO KEY UPDATE, no timeout statements (1 statement);
 *   - mode "cap", a demo: FOR NO KEY UPDATE with the scoped timeouts (3 statements).
 * When it locks, it returns { isDemo } RE-READ from the locked row (null if the restaurant does not
 * exist). It MUST be the first row lock of the transaction (rule above). Throws RestaurantBusy when the
 * lock statement times out (at most GATE_STATEMENT_TIMEOUT_MS).
 */
export async function gateRestaurant(tx: Prisma.TransactionClient, restaurantId: string, mode: GateMode, isDemo: boolean): Promise<{ isDemo: boolean } | null> {
  if (!isDemo && mode === "share") return { isDemo: false };
  const lock = () => (mode === "cap"
    ? tx.$queryRaw<{ isDemo: boolean }[]>`SELECT "isDemo" FROM "Restaurant" WHERE "id" = ${restaurantId} FOR NO KEY UPDATE`
    : tx.$queryRaw<{ isDemo: boolean }[]>`SELECT "isDemo" FROM "Restaurant" WHERE "id" = ${restaurantId} FOR KEY SHARE`);
  if (!isDemo) return (await lock())[0] ?? null;
  // (1) previous values, read BEFORE anything is set (MATERIALIZED), and the gate's two timeouts.
  const [prev] = await tx.$queryRaw<{ lt: string; st: string }[]>`
    WITH prev AS MATERIALIZED (SELECT current_setting('lock_timeout') AS lt, current_setting('statement_timeout') AS st)
    SELECT prev.lt, prev.st,
           set_config('lock_timeout', ${`${GATE_LOCK_TIMEOUT_MS}ms`}, true) AS l,
           set_config('statement_timeout', ${`${GATE_STATEMENT_TIMEOUT_MS}ms`}, true) AS s
    FROM prev`;
  // (2) the lock: its timeouts, and only its, become RestaurantBusy.
  let rows: { isDemo: boolean }[];
  try {
    rows = await lock();
  } catch (e) {
    if (isGateTimeout(e)) throw new RestaurantBusy();
    throw e;
  }
  // (3) restore both previous values.
  await tx.$queryRaw`SELECT set_config('lock_timeout', ${prev.lt}, true), set_config('statement_timeout', ${prev.st}, true)`;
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
