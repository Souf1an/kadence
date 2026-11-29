// Table management, database layer. NOT "use server": these functions trust the
// restaurantId they are given, so only call them after an authorization check
// (see lib/tables.ts). Every query is scoped by restaurantId.
import { Prisma } from "@/app/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { generateTableCode } from "@/lib/table-code";
import { boundIdleInTransaction } from "@/lib/tx-idle";
import { STAFF_TX_OPTIONS } from "@/lib/tx-options";
import { gateRestaurant, knownDemo, type CoreOpts } from "@/lib/restaurant-lock";
import { CapReached, capsFor, NORMAL_CAPS } from "@/lib/size-caps";

export const MIN_NUMBER = 1;
export const MAX_NUMBER = 999;
export const MAX_TABLES = NORMAL_CAPS.tables; // 200; demo restaurants: lib/size-caps.ts DEMO_CAPS
export const MAX_BULK = 50;
const CODE_ATTEMPTS = 5; // code collisions are astronomically unlikely; retry a few times

export type TableError =
  | "NUMBER_INVALID"
  | "NUMBER_TAKEN"
  | "TABLE_LIMIT"
  | "COUNT_INVALID"
  | "TABLE_HAS_ORDERS"
  | "DEMO_RESTRICTED"
  | "DEMO_RESETTING"
  | "NOT_FOUND"
  | "SERVER_ERROR";

export type TableResult = { ok: true } | { ok: false; error: TableError };

const fail = (error: TableError): TableResult => ({ ok: false, error });
type MakeCode = () => string;

// Which unique constraint a P2002 error violated. Verified for Prisma 7 + @prisma/adapter-pg:
// the index name is at meta.driverAdapterError.cause.constraint.index (meta.target is absent).
// Returns null if the error is not a unique violation.
function violatedUnique(e: unknown): "number" | "code" | "other" | null {
  if (!(e instanceof Prisma.PrismaClientKnownRequestError) || e.code !== "P2002") return null;
  const meta = e.meta as
    | { driverAdapterError?: { cause?: { constraint?: { index?: string } } }; target?: unknown }
    | undefined;
  const hint = [meta?.driverAdapterError?.cause?.constraint?.index, meta?.target, e.message]
    .map((x) => (Array.isArray(x) ? x.join(",") : String(x ?? "")))
    .join(" ");
  if (hint.includes("DiningTable_code_key") || /\bcode\b/.test(String(meta?.target ?? ""))) return "code";
  if (hint.includes("DiningTable_restaurantId_number_key") || hint.includes("number")) return "number";
  return "other";
}

const isValidNumber = (n: unknown): n is number =>
  Number.isInteger(n) && (n as number) >= MIN_NUMBER && (n as number) <= MAX_NUMBER;

export async function addTable(
  restaurantId: string,
  number: unknown,
  makeCode: MakeCode = generateTableCode,
  opts?: CoreOpts,
): Promise<TableResult> {
  if (!isValidNumber(number)) return fail("NUMBER_INVALID");
  const demo = await knownDemo(restaurantId, opts?.demo); // no extra read when the caller knows

  for (let attempt = 0; attempt < CODE_ATTEMPTS; attempt++) {
    try {
      // HARD cap: a capped create, gate mode "cap" (FOR NO KEY UPDATE, the FIRST row lock, in every
      // restaurant; lock_timeout only in a demo; lib/restaurant-lock.ts), isDemo re-read from the locked
      // row. The unique (restaurantId, number) constraint rejects duplicates, even under races.
      await prisma.$transaction(async (tx) => {
        await boundIdleInTransaction(tx); // lib/tx-idle.ts
        const locked = await gateRestaurant(tx, restaurantId, "cap", demo);
        if (!locked) throw new Error("restaurant not found");
        if ((await tx.diningTable.count({ where: { restaurantId } })) >= capsFor(locked.isDemo).tables) throw new CapReached("TABLE_LIMIT");
        await tx.diningTable.create({ data: { restaurantId, number, code: makeCode() } });
      }, STAFF_TX_OPTIONS);
      return { ok: true };
    } catch (e) {
      if (e instanceof CapReached) return fail("TABLE_LIMIT");
      const which = violatedUnique(e);
      if (which === "number") return fail("NUMBER_TAKEN");
      if (which === "code") continue; // pick another code
      throw e;
    }
  }
  return fail("SERVER_ERROR");
}

// The lowest `count` numbers not in `taken`, starting at 1 (null if not enough below MAX_NUMBER).
function lowestFree(taken: Set<number>, count: number): number[] | null {
  const free: number[] = [];
  for (let n = MIN_NUMBER; n <= MAX_NUMBER && free.length < count; n++) {
    if (!taken.has(n)) free.push(n);
  }
  return free.length === count ? free : null;
}

export async function addTables(
  restaurantId: string,
  count: unknown,
  makeCode: MakeCode = generateTableCode,
  opts?: CoreOpts,
): Promise<TableResult> {
  if (!Number.isInteger(count) || (count as number) < 1 || (count as number) > MAX_BULK) {
    return fail("COUNT_INVALID");
  }
  const n = count as number;

  for (let attempt = 0; attempt < CODE_ATTEMPTS; attempt++) {
    try {
      const demo = await knownDemo(restaurantId, opts?.demo); // no extra read when the caller knows
      const result = await prisma.$transaction(async (tx) => {
        await boundIdleInTransaction(tx); // lib/tx-idle.ts
        // FIRST row lock (lib/restaurant-lock.ts): a capped create, mode "cap" in every restaurant (hard
        // cap; lock_timeout only in a demo); isDemo re-read from the locked row.
        const locked = await gateRestaurant(tx, restaurantId, "cap", demo);
        if (!locked) throw new Error("restaurant not found");
        const existing = await tx.diningTable.findMany({
          where: { restaurantId },
          select: { number: true },
        });
        if (existing.length + n > capsFor(locked.isDemo).tables) return fail("TABLE_LIMIT");
        const numbers = lowestFree(new Set(existing.map((t) => t.number)), n);
        if (!numbers) return fail("TABLE_LIMIT");

        // All or nothing: one statement inside the transaction.
        await tx.diningTable.createMany({
          data: numbers.map((number) => ({ restaurantId, number, code: makeCode() })),
        });
        return { ok: true } as const;
      }, STAFF_TX_OPTIONS);
      return result;
    } catch (e) {
      // A code collision, or another request took one of these numbers meanwhile:
      // the transaction rolled back, so recompute and try again.
      const which = violatedUnique(e);
      if (which === "code" || which === "number") continue;
      throw e;
    }
  }
  return fail("SERVER_ERROR");
}

// Demo restaurant (step 17a): its credentials are public, so actions that would break the shared
// demo for every visitor (killing table 1's printed/landing-page QR, deleting tables) are refused.
// Read from the restaurant row itself, so the core is safe whatever the caller checked.
async function isDemoRestaurant(restaurantId: string) {
  const r = await prisma.restaurant.findUnique({ where: { id: restaurantId }, select: { isDemo: true } });
  return r?.isDemo === true;
}

export async function regenerateCode(
  restaurantId: string,
  tableId: string,
  makeCode: MakeCode = generateTableCode,
): Promise<TableResult> {
  if (typeof tableId !== "string") return fail("NOT_FOUND");
  if (await isDemoRestaurant(restaurantId)) return fail("DEMO_RESTRICTED");
  for (let attempt = 0; attempt < CODE_ATTEMPTS; attempt++) {
    try {
      // updateMany so the restaurantId filter applies: another restaurant's table matches nothing.
      const { count } = await prisma.diningTable.updateMany({
        where: { id: tableId, restaurantId },
        data: { code: makeCode() },
      });
      return count === 1 ? { ok: true } : fail("NOT_FOUND");
    } catch (e) {
      if (violatedUnique(e) === "code") continue;
      throw e;
    }
  }
  return fail("SERVER_ERROR");
}

export async function deleteTable(restaurantId: string, tableId: string): Promise<TableResult> {
  if (typeof tableId !== "string") return fail("NOT_FOUND");
  if (await isDemoRestaurant(restaurantId)) return fail("DEMO_RESTRICTED");

  const orders = await prisma.order.count({ where: { tableId, restaurantId } });
  if (orders > 0) return fail("TABLE_HAS_ORDERS");

  try {
    const { count } = await prisma.diningTable.deleteMany({ where: { id: tableId, restaurantId } });
    return count === 1 ? { ok: true } : fail("NOT_FOUND");
  } catch (e) {
    // An order arrived between the check and the delete: the foreign key refuses it.
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2003") {
      return fail("TABLE_HAS_ORDERS");
    }
    throw e;
  }
}
