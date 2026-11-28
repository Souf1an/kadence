// Unit test for lib/order-announcer.ts (fake clock) and the new board announcement strings in en/fr/ar
// (rendered with use-intl's formatter, as the app does). No database, no browser.
//   npx tsx scripts/test-order-announcer.ts
import { readFileSync } from "node:fs";
import { createTranslator } from "use-intl";
import { ANNOUNCE_DEBOUNCE_MS, createOrderAnnouncer } from "../lib/order-announcer";
import { BOARD_REFRESH_INTERVAL_MS } from "../lib/refresh-throttle";

let checks = 0;
let failures = 0;
function check(label: string, ok: boolean, detail = "") {
  checks++;
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${!ok && detail ? `  (${detail})` : ""}`);
}

function world() {
  let now = 0;
  let nextId = 1;
  const timers = new Map<number, { at: number; fn: () => void }>();
  const said: { at: number; count: number }[] = [];
  const a = createOrderAnnouncer({
    debounceMs: ANNOUNCE_DEBOUNCE_MS,
    announce: (count) => said.push({ at: now, count }),
    setTimer: (fn, ms) => { const id = nextId++; timers.set(id, { at: now + ms, fn }); return id; },
    clearTimer: (id) => { timers.delete(id as number); },
  });
  const advance = (ms: number) => {
    const end = now + ms;
    for (;;) {
      const due = [...timers.entries()].filter(([, x]) => x.at <= end).sort((p, q) => p[1].at - q[1].at)[0];
      if (!due) break;
      timers.delete(due[0]);
      now = due[1].at;
      due[1].fn();
    }
    now = end;
  };
  return { a, said, advance, pending: () => timers.size };
}

check("debounce is 4 s, longer than the 3 s refresh throttle", ANNOUNCE_DEBOUNCE_MS === 4000 && ANNOUNCE_DEBOUNCE_MS > BOARD_REFRESH_INTERVAL_MS);
{
  const w = world();
  w.a.update(["o1", "o2", "o3"]);
  w.advance(10_000);
  check("first load with 3 orders already there -> nothing announced", w.said.length === 0 && w.pending() === 0);
  w.a.update(["o1", "o2", "o3"]);
  w.advance(10_000);
  check("a refresh with the same orders -> nothing", w.said.length === 0);
  w.a.update(["o1", "o2", "o3", "o4"]);
  check("one new order -> not yet (debounced)", w.said.length === 0);
  w.advance(4_000);
  check("...then announced once, as 1, after 4 s", w.said.length === 1 && w.said[0].count === 1 && w.said[0].at === 4000 + 20_000, JSON.stringify(w.said));
}
{
  const w = world();
  w.a.update([]);
  w.a.update(["n1"]);
  w.advance(500);
  w.a.update(["n1", "n2"]);
  w.advance(500);
  w.a.update(["n1", "n2", "n3", "n4"]);
  w.advance(5_000);
  check("4 orders arriving within 1 s -> ONE announcement of 4", w.said.length === 1 && w.said[0].count === 4, JSON.stringify(w.said));
}
{
  const w = world();
  w.a.update([]);
  w.a.update(["b1"]); // the leading refresh of a burst brings one order
  w.advance(BOARD_REFRESH_INTERVAL_MS);
  w.a.update(["b1", "b2"]); // the trailing refresh, 3 s later, brings the other
  w.advance(10_000);
  check("leading and trailing refresh of one burst (0 s and 3 s) -> ONE announcement of 2", w.said.length === 1 && w.said[0].count === 2, JSON.stringify(w.said));
}
{
  const w = world();
  w.a.update(["x1"]);
  w.a.update([]); // x1 started preparing: it left the PENDING list
  w.a.update(["x1"]); // and came back (or the same list arrived again)
  w.advance(5_000);
  check("an order that leaves the list and comes back is never re-announced", w.said.length === 0);
  w.a.update(["x2"]);
  w.advance(5_000);
  w.a.update(["x2", "x3"]);
  w.advance(5_000);
  check("two separate arrivals -> two announcements of 1 each", w.said.length === 2 && w.said.every((s) => s.count === 1), JSON.stringify(w.said));
}
{
  const w = world();
  w.a.update([]);
  w.a.update(["d1"]);
  w.a.dispose();
  w.advance(5_000);
  w.a.update(["d1", "d2"]);
  check("dispose cancels a pending announcement and ignores later updates", w.said.length === 0 && w.pending() === 0);
}

// Strings: the translated count, every plural form that the board can produce.
const cases: [string, number, string][] = [
  ["en", 1, "1 new order"], ["en", 2, "2 new orders"], ["en", 11, "11 new orders"],
  ["fr", 1, "1 nouvelle commande"], ["fr", 2, "2 nouvelles commandes"], ["fr", 11, "11 nouvelles commandes"],
  ["ar", 1, "طلب جديد واحد"], ["ar", 2, "طلبان جديدان"], ["ar", 3, "3 طلبات جديدة"], ["ar", 10, "10 طلبات جديدة"],
  ["ar", 11, "11 طلبًا جديدًا"], ["ar", 99, "99 طلبًا جديدًا"], ["ar", 100, "100 طلب جديد"],
];
for (const [locale, count, want] of cases) {
  const messages = JSON.parse(readFileSync(`messages/${locale}.json`, "utf8"));
  const t = createTranslator({ locale, messages, namespace: "Kitchen" });
  const got = t("newOrdersAnnounce", { count });
  check(`${locale}, ${count}: "${want}"`, got === want, got);
}

console.log(`\n${checks - failures} of ${checks} checks passed.`);
if (failures > 0) process.exit(1);
