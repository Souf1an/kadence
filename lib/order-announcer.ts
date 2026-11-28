import { BOARD_REFRESH_INTERVAL_MS } from "@/lib/refresh-throttle";

// Decides WHEN the kitchen board announces new orders to screen readers (polite live region in
// components/new-orders-announcer.tsx). Pure: timers are injected, so scripts/test-order-announcer.ts
// drives it with a fake clock.
//
// Rules:
// - The first update (page load) only records the orders already there: nothing is announced.
// - Every order id ever seen is remembered, so an order is never announced twice (a refresh, an order
//   moving to another column and back, or the same list arriving again announce nothing).
// - New orders arriving close together are announced ONCE, as a count, `debounceMs` after the first
//   of them (one message per burst, never one per order).

export type OrderAnnouncerDeps = {
  debounceMs: number;
  announce: (count: number) => void;
  setTimer: (fn: () => void, ms: number) => unknown;
  clearTimer: (handle: unknown) => void;
};

export type OrderAnnouncer = {
  /** Call with the ids of the NEW (PENDING) orders currently on the board, after every render. */
  update: (pendingIds: readonly string[]) => void;
  dispose: () => void;
};

// Longer than the board's refresh throttle (lib/refresh-throttle.ts, 3 s): orders that reach the board
// in the leading AND the trailing refresh of one burst of pings are announced together, as one count.
export const ANNOUNCE_DEBOUNCE_MS = BOARD_REFRESH_INTERVAL_MS + 1_000;

export function createOrderAnnouncer(deps: OrderAnnouncerDeps): OrderAnnouncer {
  const seen = new Set<string>();
  let initialized = false;
  let pending = 0;
  let timer: unknown = null;
  let disposed = false;

  return {
    update(pendingIds) {
      if (disposed) return;
      if (!initialized) {
        for (const id of pendingIds) seen.add(id);
        initialized = true;
        return;
      }
      let added = 0;
      for (const id of pendingIds) {
        if (!seen.has(id)) { seen.add(id); added++; }
      }
      if (added === 0) return;
      pending += added;
      if (timer === null) {
        timer = deps.setTimer(() => {
          timer = null;
          const count = pending;
          pending = 0;
          if (!disposed && count > 0) deps.announce(count);
        }, deps.debounceMs);
      }
    },
    dispose() {
      disposed = true;
      if (timer !== null) deps.clearTimer(timer);
      timer = null;
    },
  };
}
