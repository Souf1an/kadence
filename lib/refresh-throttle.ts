// Coalesces realtime "orders changed" pings into at most ONE board refresh per interval (pre-launch
// review F1: the channel is public, so anyone who knows a restaurant id can send pings; without this,
// every ping was one server render per open board). Pure: clock, timers and visibility are injected,
// so scripts/test-refresh-throttle.ts drives it with a fake clock. Not "use client"; no React.
//
// Rules:
// - Leading + trailing: a ping when no refresh happened in the last `intervalMs` refreshes at once;
//   pings inside the interval schedule ONE trailing refresh at (last refresh + intervalMs).
// - Hidden tab: pings are ignored (nothing is scheduled; a scheduled trailing refresh is dropped when
//   it would fire while hidden). When the tab becomes visible again, ONE refresh happens (through the
//   same throttle), whether or not pings arrived meanwhile: the board may be stale after being hidden.
// - The 30-second polling fallback is separate (components/kitchen-live.tsx) and not throttled here.

export type RefreshThrottleDeps = {
  intervalMs: number;
  refresh: () => void;
  now: () => number;
  isHidden: () => boolean;
  setTimer: (fn: () => void, ms: number) => unknown;
  clearTimer: (handle: unknown) => void;
};

export type RefreshThrottle = {
  /** A realtime ping arrived. */
  ping: () => void;
  /** Call on every visibilitychange event. */
  visibilityChanged: () => void;
  /** Cancel any scheduled refresh (component unmount). */
  dispose: () => void;
};

export const BOARD_REFRESH_INTERVAL_MS = 3_000;

export function createRefreshThrottle(deps: RefreshThrottleDeps): RefreshThrottle {
  let last = Number.NEGATIVE_INFINITY; // time of the last refresh
  let timer: unknown = null;
  let wasHidden = deps.isHidden();
  let disposed = false;

  const fire = () => {
    last = deps.now();
    deps.refresh();
  };

  const schedule = () => {
    if (timer !== null || disposed) return;
    timer = deps.setTimer(() => {
      timer = null;
      if (disposed || deps.isHidden()) return; // the visible-again refresh covers it
      fire();
    }, Math.max(0, last + deps.intervalMs - deps.now()));
  };

  const request = () => {
    if (disposed) return;
    if (timer !== null) return; // a trailing refresh is already coming
    if (deps.now() - last >= deps.intervalMs) fire();
    else schedule();
  };

  return {
    ping() {
      if (disposed || deps.isHidden()) return;
      request();
    },
    visibilityChanged() {
      const hidden = deps.isHidden();
      if (wasHidden && !hidden) request();
      wasHidden = hidden;
    },
    dispose() {
      disposed = true;
      if (timer !== null) deps.clearTimer(timer);
      timer = null;
    },
  };
}
