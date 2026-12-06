// Moving an order to its next status. Plain module (testable without a request): the server
// action in lib/advance-order.ts passes it getStaffContext(slug). Not "use server".
//
// Double-tap guard (unchanged): the status update includes the CURRENT status in its WHERE, so
// exactly one of two simultaneous taps matches (count 1); the other waits for the first one's
// row lock, re-checks the WHERE, matches 0 rows and gets ALREADY_MOVED.
// PENDING -> PREPARING also deducts stock (lib/stock-consumption.ts) in the SAME transaction,
// and only when this tap's update matched, so status and stock always change together.
import { prisma } from "@/lib/prisma";
import { NEXT, canAdvance, CAN_ADVANCE } from "@/lib/order-rules";
import { consumeForOrder } from "@/lib/stock-consumption";
import { boundIdleInTransaction } from "@/lib/tx-idle";
import { demoResettingCode, gateRestaurant, knownDemo } from "@/lib/restaurant-lock";
import { transactionLimitDetail } from "@/lib/tx-options";

export type AdvanceError = "NOT_ALLOWED" | "ALREADY_MOVED" | "DEMO_RESETTING" | "RATE_LIMITED" | "SERVER_ERROR";
export type AdvanceResult = { ok: true } | { ok: false; error: AdvanceError };

type From = keyof typeof NEXT;
type Staff =
  | { status: "anonymous" | "forbidden" }
  | { status: "ok"; role: string; restaurant: { id: string; isDemo?: boolean }; user: { id: string } };

// Same generous limits as inventory (a burst of starts shares the pool with the board).
const TX = { maxWait: 10_000, timeout: 10_000 } as const;

export async function advanceOrderAs(staff: Staff, orderId: unknown, from: unknown): Promise<AdvanceResult> {
  if (typeof orderId !== "string" || typeof from !== "string" || !Object.hasOwn(NEXT, from)) {
    return { ok: false, error: "NOT_ALLOWED" };
  }
  if (staff.status !== "ok" || !Object.hasOwn(CAN_ADVANCE, staff.role)) return { ok: false, error: "NOT_ALLOWED" };
  if (!canAdvance(staff.role as keyof typeof CAN_ADVANCE, from)) return { ok: false, error: "NOT_ALLOWED" };
  const restaurantId = staff.restaurant.id;
  const where = { id: orderId, restaurantId, status: from as From };
  // statusChangedAt travels in the SAME update as the status (kitchen board tempo): one statement, so the
  // double-tap guard above covers both, and a tap that matches 0 rows writes neither. App-server clock:
  // Prisma cannot write the database's now() here; hosted clocks are NTP-synced (createdAt uses now()).
  const data = { status: NEXT[from as From], statusChangedAt: new Date() };

  try {
    let moved: boolean;
    if (from === "PENDING") {
      const demo = await knownDemo(restaurantId, staff.restaurant.isDemo); // the real context carries it
      moved = await prisma.$transaction(async (tx) => {
        await boundIdleInTransaction(tx); // lib/tx-idle.ts
        await gateRestaurant(tx, restaurantId, "share", demo); // FIRST row lock (lib/restaurant-lock.ts); nothing unless a demo
        const r = await tx.order.updateMany({ where, data });
        if (r.count !== 1) return false; // someone else moved it: deduct nothing
        await consumeForOrder(tx, restaurantId, orderId, staff.user.id);
        return true;
      }, TX);
    } else {
      moved = (await prisma.order.updateMany({ where, data })).count === 1;
    }
    return moved ? { ok: true } : { ok: false, error: "ALREADY_MOVED" };
  } catch (error) {
    // A demo reset holds the restaurant: nothing was written; the tap is safe to repeat in a minute.
    const resetting = await demoResettingCode(error, restaurantId);
    if (resetting) return { ok: false, error: resetting };
    // Name and code only. The whole transaction rolled back: the tap is safe to repeat.
    const e = error as { name?: string; code?: string };
    console.error("advanceOrder failed", { name: e?.name, code: e?.code, ...transactionLimitDetail(e) });
    return { ok: false, error: "SERVER_ERROR" };
  }
}
