// Unit test for lib/refresh-throttle.ts with a FAKE clock and fake timers (no database, no browser).
//   npx tsx scripts/test-refresh-throttle.ts
import { BOARD_REFRESH_INTERVAL_MS, createRefreshThrottle } from "../lib/refresh-throttle";

let checks = 0;
let failures = 0;
function check(label: string, ok: boolean, detail = "") {
  checks++;
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${!ok && detail ? `  (${detail})` : ""}`);
}

// Fake clock: timers fire in time order when the clock advances.
function world(intervalMs = BOARD_REFRESH_INTERVAL_MS) {
  let now = 0;
  let hidden = false;
  let nextId = 1;
  const timers = new Map<number, { at: number; fn: () => void }>();
  const refreshes: number[] = [];
  const t = createRefreshThrottle({
    intervalMs,
    refresh: () => refreshes.push(now),
    now: () => now,
    isHidden: () => hidden,
    setTimer: (fn, ms) => { const id = nextId++; timers.set(id, { at: now + ms, fn }); return id; },
    clearTimer: (id) => { timers.delete(id as number); },
  });
  const advance = (ms: number) => {
    const end = now + ms;
    for (;;) {
      const due = [...timers.entries()].filter(([, x]) => x.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      timers.delete(due[0]);
      now = due[1].at;
      due[1].fn();
    }
    now = end;
  };
  const setHidden = (h: boolean) => { hidden = h; t.visibilityChanged(); };
  return { t, refreshes, advance, setHidden, pending: () => timers.size };
}
const minGap = (xs: number[]) => xs.slice(1).reduce((m, x, i) => Math.min(m, x - xs[i]), Infinity);

check("the board interval is 3 seconds", BOARD_REFRESH_INTERVAL_MS === 3000);

{
  const w = world();
  w.t.ping();
  check("one ping -> one refresh immediately (leading)", w.refreshes.length === 1 && w.refreshes[0] === 0, String(w.refreshes));
  w.advance(10_000);
  check("...and nothing more afterwards", w.refreshes.length === 1 && w.pending() === 0);
}

{
  const w = world();
  for (let i = 0; i < 100; i++) { w.t.ping(); w.advance(10); } // 100 pings within 1 second
  check("burst of 100 pings in 1 s -> 1 refresh so far (the leading one)", w.refreshes.length === 1, String(w.refreshes));
  w.advance(5_000);
  check("...then exactly one trailing refresh, at t = 3000 ms", w.refreshes.length === 2 && w.refreshes[1] === 3000, String(w.refreshes));
}

{
  const w = world();
  for (let i = 0; i < 1000; i++) { w.t.ping(); w.advance(10); } // 100 pings/s for 10 seconds
  w.advance(5_000);
  const max = Math.ceil(10_000 / 3000) + 1;
  check(`100 pings/s for 10 s -> at most ${max} refreshes`, w.refreshes.length <= max && w.refreshes.length >= 4, String(w.refreshes));
  check("...never two refreshes less than 3 s apart", minGap(w.refreshes) >= 3000, String(w.refreshes));
  // The last ping arrives at t = 9990 ms: a refresh must come AFTER it (the trailing call).
  check("...and a refresh comes after the last ping (trailing call fires)", w.refreshes[w.refreshes.length - 1] > 9_990, String(w.refreshes));
}

{
  const w = world();
  w.t.ping();
  w.advance(3_500);
  w.t.ping();
  check("a ping 3.5 s after the last refresh refreshes at once", w.refreshes.length === 2 && w.refreshes[1] === 3500, String(w.refreshes));
}

{
  const w = world();
  w.setHidden(true);
  for (let i = 0; i < 50; i++) { w.t.ping(); w.advance(100); }
  check("hidden tab: 50 pings -> no refresh, nothing scheduled", w.refreshes.length === 0 && w.pending() === 0, String(w.refreshes));
  w.setHidden(false);
  check("tab visible again -> exactly one refresh", w.refreshes.length === 1, String(w.refreshes));
  w.advance(10_000);
  check("...and no more", w.refreshes.length === 1);
}

{
  const w = world();
  w.t.ping(); // leading at 0
  w.advance(500);
  w.t.ping(); // trailing scheduled for 3000
  w.advance(500);
  w.setHidden(true); // hidden before the trailing refresh fires
  w.advance(5_000);
  check("a trailing refresh due while hidden is dropped", w.refreshes.length === 1, String(w.refreshes));
  w.setHidden(false);
  check("...and the visible-again refresh happens once", w.refreshes.length === 2 && w.refreshes[1] === 6000, String(w.refreshes));
}

{
  const w = world();
  w.setHidden(true);
  w.setHidden(false);
  check("visible again with no pings while hidden -> still one refresh (the board may be stale)", w.refreshes.length === 1);
  w.setHidden(true);
  w.setHidden(false);
  check("hide/show twice within 3 s -> the second one is throttled (trailing at +3 s)", w.refreshes.length === 1 && w.pending() === 1);
  w.advance(3_000);
  check("...which then fires once", w.refreshes.length === 2 && w.refreshes[1] === 3000, String(w.refreshes));
}

{
  const w = world();
  w.setHidden(false);
  w.setHidden(false);
  check("visibilitychange while staying visible -> no refresh", w.refreshes.length === 0);
}

{
  const w = world();
  w.t.ping();
  w.t.ping(); // trailing scheduled
  w.t.dispose();
  w.advance(10_000);
  w.t.ping();
  check("dispose cancels the scheduled refresh and ignores later pings", w.refreshes.length === 1 && w.pending() === 0, String(w.refreshes));
}

console.log(`\n${checks - failures} of ${checks} checks passed.`);
if (failures > 0) process.exit(1);
