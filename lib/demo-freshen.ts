// Demo board freshness (owner, Dec 6, 2026): the demo is reset once a day, so without this every demo ticket
// is off tempo for most of the day. On a one-click demo sign-in, the demo's active orders are re-stamped into
// a designed spread: in each column the oldest order gets the "designed" state (New: off tempo, Preparing:
// drifting, Ready: on tempo), the others are on tempo. Proposal: kadence-handoff/proposals/2026-12-06-board-review.md.
//
// Rules:
// - TIMES ONLY, never status: a Preparing order already has its CONSUMPTION stock movements, so a status
//   change would break the stock ledger. No status is written, so the statusChangedAt rule does not apply.
// - Orders less than 10 minutes into their step are never touched (a visitor's own new order keeps its times).
// - At most once per 10 minutes per restaurant: a slot in ThrottleBucket ("demo-freshen:<restaurant id>"),
//   claimed atomically; two sign-ins at once: one re-stamps, the other sees the fresh slot and stops.
// - One transaction whose FIRST row lock is the restaurant gate (lib/restaurant-lock.ts). A running demo
//   reset holds the restaurant FOR UPDATE: the gate gives up after 3 to 3.5 s (RestaurantBusy) and the whole
//   transaction rolls back, slot included. Nothing is written; the sign-in goes on.
// - Never throws: the demo sign-in must not fail because of it (name and code only in the log).
// - Deterministic: the same orders and the same `now` give the same times.
// - Session time zone independent: the stamps are `timestamp` columns computed from a JS Date parameter (sent
//   as UTC wall-clock text, read as a plain timestamp), and the slot's timestamptz uses now().
import { prisma } from "./prisma";
import { boundIdleInTransaction } from "./tx-idle";
import { gateRestaurant, RestaurantBusy } from "./restaurant-lock";

export const FRESHEN_EVERY_MIN = 10;
export const freshenKey = (restaurantId: string) => `demo-freshen:${restaurantId}`;
export type FreshenResult = { result: "freshened"; orders: number } | { result: "recent" | "busy" | "not-demo" | "error"; orders: 0 };

const TX = { maxWait: 10_000, timeout: 10_000 } as const;

/** Re-stamps the active orders of demo restaurant `restaurantId` (see above). `now` is for the tests. */
export async function freshenDemoBoard(restaurantId: string, now: Date = new Date()): Promise<FreshenResult> {
  try {
    return await prisma.$transaction(async (tx) => {
      await boundIdleInTransaction(tx);
      const gate = await gateRestaurant(tx, restaurantId, "share", true); // FIRST row lock; RestaurantBusy on a reset
      if (!gate?.isDemo) return { result: "not-demo", orders: 0 } as const; // never re-stamp a real restaurant
      // The 10-minute slot. A conflicting row that is still fresh returns nothing: stop.
      const slot = await tx.$queryRaw<{ ok: number }[]>`
        INSERT INTO "ThrottleBucket" ("key", "count", "windowStart") VALUES (${freshenKey(restaurantId)}, 1, now())
        ON CONFLICT ("key") DO UPDATE SET "windowStart" = now(), "count" = "ThrottleBucket"."count" + 1
          WHERE "ThrottleBucket"."windowStart" < now() - make_interval(mins => ${FRESHEN_EVERY_MIN})
        RETURNING 1 AS ok`;
      if (slot.length === 0) return { result: "recent", orders: 0 } as const;
      // Minutes into the step, by column and position (oldest first): New 9 = off tempo (> 5); Preparing 16 =
      // drifting (12..20); the rest on tempo. createdAt keeps a plausible gap before the step started.
      const orders = await tx.$executeRaw`
        WITH a AS (
          SELECT "id", "status"::text AS st,
                 row_number() OVER (PARTITION BY "status" ORDER BY "createdAt", "id") AS n
          FROM "Order"
          WHERE "restaurantId" = ${restaurantId} AND "status" IN ('PENDING', 'PREPARING', 'READY')
            AND COALESCE("statusChangedAt", "createdAt") < ${now}::timestamp - make_interval(mins => ${FRESHEN_EVERY_MIN})
        ), m AS (
          SELECT "id", st, CASE st
            WHEN 'PENDING'   THEN (ARRAY[9.0, 1.0, 2.0, 0.5])[LEAST(n, 4)]
            WHEN 'PREPARING' THEN (ARRAY[16.0, 6.0, 9.0, 4.0])[LEAST(n, 4)]
            ELSE                  (ARRAY[1.0, 0.5, 1.5, 1.0])[LEAST(n, 4)]
          END AS mins FROM a
        )
        UPDATE "Order" o SET
          "statusChangedAt" = CASE WHEN m.st = 'PENDING' THEN NULL
                                   ELSE ${now}::timestamp - make_interval(secs => (m.mins * 60)::double precision) END,
          "createdAt" = ${now}::timestamp - make_interval(secs => ((m.mins + CASE m.st WHEN 'PENDING' THEN 0 WHEN 'PREPARING' THEN 3 ELSE 18 END) * 60)::double precision)
        FROM m WHERE o."id" = m."id"`;
      return { result: "freshened", orders } as const;
    }, TX);
  } catch (error) {
    if (error instanceof RestaurantBusy) return { result: "busy", orders: 0 }; // a reset is running: rolled back
    const e = error as { name?: string; code?: string };
    console.error("demo freshen failed", { name: e?.name, code: e?.code });
    return { result: "error", orders: 0 };
  }
}

/** The demo sign-in's call: finds the demo restaurant by slug, then freshens it. Never throws. */
export async function freshenDemoBySlug(slug: string): Promise<FreshenResult> {
  try {
    const r = await prisma.restaurant.findUnique({ where: { slug }, select: { id: true, isDemo: true } });
    if (!r?.isDemo) return { result: "not-demo", orders: 0 };
    return await freshenDemoBoard(r.id);
  } catch (error) {
    const e = error as { name?: string; code?: string };
    console.error("demo freshen failed", { name: e?.name, code: e?.code });
    return { result: "error", orders: 0 };
  }
}
