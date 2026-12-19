// Sales motion step 5 (Dec 19): Top dishes gliding to their new rank, in a real browser (headless Edge over DevTools) on a
// throwaway restaurant whose orders are chosen here (scripts/sales-fixture.ts for the restaurant and owner). Every frame is
// recorded: where each row and fill is, what is animating, the card's height.
//   npx tsx scripts/with-server.ts scripts/test-stats-flip-browser.ts
//   FLIP_BREAK=<restart|always> ...  sets window.__flipBreak, which a TEMPORARY test build of FlipList honours, to prove
//                          that the checks FAIL when a rule is deliberately broken (never in a normal build).
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { prisma } from "../lib/prisma";
import { RESTAURANT_TIME_ZONE as TZ } from "../lib/time-zone";
import { createSalesFixture, type SalesFixture } from "./sales-fixture";

const EDGE = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const BASE = process.env.BASE_URL ?? "http://localhost:3100";
const BREAK = process.env.FLIP_BREAK ?? "";
const PORT = 9435;
const IP = "203.0.113.236";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let passed = 0;
let failed = 0;
const failures: string[] = [];
function check(label: string, ok: boolean, detail = "") {
  if (ok) passed++;
  else {
    failed++;
    failures.push(label);
  }
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${detail && !ok ? `  (${detail.slice(0, 400)})` : ""}`);
}

type Row = { id: number; name: string; n: string; top: number; h: number; x: number; want: number; opacity: number; moving: number; filling: number };
type Frame = { t: number; rows: Row[]; card: number; page: number; wide: boolean };
// every animation frame: each Top dishes row, its fill, what animates on them, the card and the page size
const RECORDER = `(() => { const R = (window.__rec = { frames: [], reset() { R.frames = []; } }); const ids = new WeakMap(); let next = 1;
  const r1 = (n) => Math.round(n * 10) / 10;
  const snap = () => { const list = document.querySelector('main .top-dishes'); const rows = list && list.getClientRects().length ? [...list.children] : [];
    const origin = rows.length ? list.getBoundingClientRect().top : 0; const rtl = document.documentElement.dir === 'rtl';
    return { t: performance.now(), rows: rows.map((li) => { if (!ids.has(li)) ids.set(li, next++); const fill = li.querySelector('.top-dish-bar i'); const share = Number(fill.style.getPropertyValue('--r'));
        return { id: ids.get(li), name: li.querySelector('.top-dish-name').textContent, n: li.querySelector('.top-dish-n .num').textContent, top: r1(li.getBoundingClientRect().top - origin), h: r1(li.offsetHeight),
          x: r1(new DOMMatrixReadOnly(getComputedStyle(fill).transform).m41), want: r1((rtl ? 1 - share : share - 1) * fill.offsetWidth), opacity: Number(getComputedStyle(li).opacity),
          moving: li.getAnimations().length, filling: fill.getAnimations().length }; }),
      card: list ? r1(list.closest('.sales-card').getBoundingClientRect().height) : 0, page: document.documentElement.scrollHeight, wide: document.documentElement.scrollWidth > innerWidth }; };
  const tick = () => { if (R.frames.length < 2000) R.frames.push(snap()); requestAnimationFrame(tick); };
  addEventListener('DOMContentLoaded', () => requestAnimationFrame(tick)); })()`;

const sig = (rows: Row[]) => rows.map((r) => `${r.name}:${r.n}`).join(",");
const still = (fr: Frame[]) => fr.every((f) => f.rows.every((r) => r.moving === 0 && r.filling === 0 && r.opacity === 1));
const noGlide = (fr: Frame[]) => fr.every((f) => f.rows.every((r) => r.moving === 0 && r.opacity === 1));
// the resting state of a list: rows one under the other, nothing overlapping, no gap bigger than the list's own, fills at their share
const tidy = (rows: Row[]) => rows.every((r, i) => r.moving === 0 && r.filling === 0 && r.opacity === 1 && Math.abs(r.x - r.want) < 1 && (i === 0 ? Math.abs(r.top) < 1 : Math.abs(r.top - (rows[i - 1].top + rows[i - 1].h) - 16) < 1));

async function main() {
  const profile = mkdtempSync(join(tmpdir(), "kadence-flip-"));
  const edge = spawn(EDGE, ["--headless=new", "--disable-gpu", "--no-first-run", "--disable-extensions", "--hide-scrollbars", `--user-data-dir=${profile}`, `--remote-debugging-port=${PORT}`, "about:blank"], { stdio: "ignore" });
  let target: { webSocketDebuggerUrl: string } | undefined;
  for (let i = 0; i < 40 && !target; i++) {
    await sleep(250);
    try { target = ((await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()) as { type: string; webSocketDebuggerUrl: string }[]).find((t) => t.type === "page"); } catch { /* */ }
  }
  if (!target) throw new Error("no DevTools endpoint");
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r) => ws.addEventListener("open", r));
  let id = 0;
  const pending = new Map<number, (m: { result?: unknown; error?: { message: string } }) => void>();
  const events: ((m: { method: string }) => void)[] = [];
  ws.addEventListener("message", (e) => { const m = JSON.parse(String(e.data)); if (m.id) pending.get(m.id)?.(m); else events.forEach((f) => f(m)); });
  const send = <T>(method: string, params: object = {}) => new Promise<T>((res, rej) => { const i = ++id; pending.set(i, (m) => (m.error ? rej(new Error(`${method}: ${m.error.message}`)) : res(m.result as T))); ws.send(JSON.stringify({ id: i, method, params })); });
  const ev = async <T = unknown>(expression: string) => {
    const r = await send<{ result: { value: T }; exceptionDetails?: { exception?: { description?: string }; text: string } }>("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(`page script: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`);
    return r.result?.value as T;
  };
  let loads = 0;
  events.push((m) => { if (m.method === "Page.loadEventFired") loads++; });
  const go = async (path: string) => {
    const n = loads;
    await send("Page.navigate", { url: BASE + path });
    for (let i = 0; i < 800 && loads === n; i++) await sleep(50);
    await ev("document.fonts.ready.then(() => true)"); await sleep(1500);
  };
  const frames = () => ev<Frame[]>("window.__rec.frames");
  const reset = () => ev("window.__rec.reset(), true");
  const waitSearch = async (frag: string) => { for (let i = 0; i < 400; i++) { if ((await ev<string>("location.search")).includes(frag)) return true; await sleep(50); } return false; };
  const click = (r: string) => ev(`document.querySelector('main a.sales-range[href*="range=${r}"]').click(), true`);
  // one range change from a fresh load; the frames from the click on, and what the server itself renders for the new range
  const change = async (l: string, from: string, to: string, during?: () => Promise<void>, arm?: string) => {
    await go(url(l, from));
    const before = (await frames()).at(-1)!;
    await reset();
    if (arm) await ev(arm);
    await click(to);
    await waitSearch(`range=${to}`);
    if (during) await during();
    await sleep(1200);
    const fr = await frames();
    return { before, fr, end: fr.at(-1)! };
  };
  let url: (l: string, r: string) => string = () => ""; // set once the fixture exists
  const fresh = (l: string, r: string) => ev<string>(`fetch(${JSON.stringify(url(l, r))}, { credentials: 'include' }).then((x) => x.text()).then((h) => [...new DOMParser().parseFromString(h, 'text/html').querySelectorAll('.top-dishes > li')].map((li) => li.querySelector('.top-dish-name').textContent + ':' + li.querySelector('.top-dish-n .num').textContent).join(','))`);

  await send("Page.enable"); await send("Runtime.enable"); await send("Network.enable");
  await send("Page.addScriptToEvaluateOnNewDocument", { source: `${BREAK ? `window.__flipBreak = ${JSON.stringify(BREAK)};` : ""}${RECORDER}` });
  await send("Network.setExtraHTTPHeaders", { headers: { "x-forwarded-for": IP } });
  let fx: SalesFixture | undefined;
  try {
    fx = await createSalesFixture(BASE, IP);
    for (const c of fx.cookies) await send("Network.setCookie", { name: c.name, value: c.value, url: BASE, path: "/" });
    const SLUG = fx.slug;
    url = (l, r) => `/${l}/kitchen/${SLUG}/stats?range=${r}`;
    const size = (width: number) => send("Emulation.setDeviceMetricsOverride", { width, height: 900, deviceScaleFactor: 1, mobile: width < 768 });
    const motion = (value: "reduce" | "no-preference") => send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value }] });
    await motion("no-preference");
    await size(1280);
    if (BREAK) console.log(`NOTE  FLIP_BREAK=${BREAK}: a deliberately broken build is expected to FAIL checks`);

    // ---- the data: this throwaway restaurant's orders are replaced by chosen ones ----
    const restaurant = await prisma.restaurant.findUniqueOrThrow({ where: { slug: SLUG }, select: { id: true } });
    const rid = restaurant.id;
    const category = await prisma.category.findFirstOrThrow({ where: { restaurantId: rid }, select: { id: true } });
    const table = await prisma.diningTable.findFirstOrThrow({ where: { restaurantId: rid }, select: { id: true } });
    await prisma.orderItem.deleteMany({ where: { order: { restaurantId: rid } } });
    await prisma.order.deleteMany({ where: { restaurantId: rid } });
    const dish: Record<string, { id: string | null; name: string }> = {};
    for (const [key, name] of [["a", "Alpha"], ["b", "Bravo"], ["c", "Charlie"], ["d", "Delta"], ["e", "Echo"], ["t1", "Twin"]] as const) {
      dish[key] = await prisma.menuItem.create({ data: { name, price: 3000, restaurantId: rid, categoryId: category.id }, select: { id: true, name: true } });
    }
    // names are unique among a restaurant's dishes: the same name twice is a live dish and a REMOVED one (no menu item)
    dish.t2 = { id: null, name: "Twin" };
    const order = async (daysAgo: number, lines: Record<string, number>) => {
      const [{ at }] = await prisma.$queryRaw<{ at: Date }[]>`SELECT ((((now() AT TIME ZONE ${TZ})::date - ${daysAgo}::int) + make_interval(hours => 12)) AT TIME ZONE ${TZ}) AS at`;
      return prisma.order.create({ data: { restaurantId: rid, tableId: table.id, status: "SERVED", createdAt: at, statusChangedAt: new Date(at.getTime() + 600_000),
        items: { create: Object.entries(lines).map(([k, quantity]) => ({ menuItemId: dish[k].id, name: dish[k].name, unitPrice: 3000, quantity })) } }, select: { id: true } });
    };
    // yesterday: 3 dishes; 7 days: Alpha, Delta, Bravo, Echo, Charlie; 30 days (first set): the same order, other shares
    await order(1, { b: 5, c: 3, t1: 2 });
    await order(4, { a: 10, d: 6, e: 4, t2: 3 });
    const older = await order(20, { a: 10, d: 8, b: 6, e: 5, c: 4 });

    // ---- rule 4: nothing moves on first load, arrival, an unchanged order, scrolling or resizing ----
    {
      await go(url("en", "7d"));
      await reset(); await sleep(300);
      await go(url("en", "7d"));
      const fr = await frames();
      check(`first load: the rows were recorded (${fr.at(-1)!.rows.length}) and nothing moved on any frame`, fr.length > 20 && fr.at(-1)!.rows.length === 5 && still(fr) && tidy(fr.at(-1)!.rows), JSON.stringify(fr.at(-1)));
      await go(`/en/kitchen/${SLUG}/menu`);
      await reset();
      await ev(`document.querySelector('a[href$="/stats"]:not(main a)').click(), true`);
      for (let i = 0; i < 200 && !(await ev<boolean>("!!document.querySelector('main .top-dishes > li')")); i++) await sleep(50);
      await sleep(1200);
      const arrived = (await frames()).filter((f) => f.rows.length > 0);
      check(`arriving from another page: the rows are there (${arrived.length} frames) and nothing moves`, arrived.length > 10 && still(arrived));
    }
    {
      const r = await change("en", "7d", "30d");
      const fills = r.end.rows.filter((row, i) => Math.abs(r.before.rows[i].x - row.x) > 2);
      const smooth = fills.every((row) => new Set(r.fr.map((f) => f.rows.find((x) => x.id === row.id)?.x)).size > 5);
      check("same order, other numbers: no row glides", sig(r.end.rows) !== sig(r.before.rows) && r.end.rows.map((x) => x.id).join() === r.before.rows.map((x) => x.id).join() && noGlide(r.fr), JSON.stringify([sig(r.before.rows), sig(r.end.rows)]));
      check(`same order, other numbers: ${fills.length} fills move smoothly to their new share`, fills.length >= 3 && smooth && tidy(r.end.rows), JSON.stringify(r.end.rows.map((x) => [x.x, x.want])));
      await reset();
      await ev("window.scrollTo(0, 400), true"); await sleep(300); await ev("window.scrollTo(0, 0), true");
      for (const w of [390, 900, 1280]) { await size(w); await sleep(400); }
      const fr = await frames();
      check("scrolling and resizing move nothing", fr.length > 30 && noGlide(fr) && fr.every((f) => f.rows.every((x) => x.filling === 0)), "");
    }

    // ---- the second set for 30 days: Charlie, Twin, Twin, Alpha, Delta (a real re-ranking with dishes in and out) ----
    await prisma.orderItem.deleteMany({ where: { orderId: older.id } });
    await prisma.order.delete({ where: { id: older.id } });
    await order(20, { c: 20, t2: 15, t1: 12 });

    // ---- rules 2, 5, 6: glide, fills, entering and leaving, final order, card height; English wide and Arabic phone ----
    for (const [l, w] of [["en", 1280], ["ar", 390]] as const) {
      await size(w);
      const r = await change(l, "7d", "30d");
      const server = await fresh(l, "30d");
      const tag = `${l} ${w}px`;
      const changedAt = r.fr.findIndex((f) => sig(f.rows) !== sig(r.before.rows));
      const after = r.fr.slice(changedAt);
      const stayed = r.end.rows.filter((row) => r.before.rows.some((b) => b.id === row.id));
      const entered = r.end.rows.filter((row) => !r.before.rows.some((b) => b.id === row.id));
      check(`${tag}: three dishes stay (Alpha, Delta, Charlie), two come in (both called Twin, one of them removed: two separate rows)`, changedAt >= 0 && stayed.length === 3 && entered.length === 2 && entered.every((x) => x.name.startsWith("Twin")) && entered[0].id !== entered[1].id, JSON.stringify([sig(r.before.rows), sig(r.end.rows)]));
      const glides = stayed.map((row) => {
        const from = r.before.rows.find((b) => b.id === row.id)!.top;
        const tops = after.map((f) => f.rows.find((x) => x.id === row.id)!.top);
        const between = tops.filter((t) => Math.abs(t - from) > 2 && Math.abs(t - row.top) > 2).length;
        const moving = after.filter((f) => f.rows.find((x) => x.id === row.id)!.moving > 0);
        return { name: row.name, from, to: row.top, between, start: tops[0], ms: moving.length ? moving.at(-1)!.t - moving[0].t : 0 };
      });
      check(`${tag}: each dish that stays glides from its old place to its new one, in about 400 ms`, glides.every((g) => g.from !== g.to && g.between >= 4 && Math.abs(g.start - g.from) < Math.abs(g.to - g.from) * 0.35 && g.ms >= 300 && g.ms <= 600), JSON.stringify(glides));
      check(`${tag}: a dish that comes in fades in`, entered.every((e) => after.some((f) => (f.rows.find((x) => x.id === e.id)?.opacity ?? 1) < 0.9)));
      const moved = stayed.filter((row) => Math.abs(r.before.rows.find((b) => b.id === row.id)!.x - row.x) > 2);
      check(`${tag}: the fills of dishes that change rank move smoothly to their new share (${moved.length})`, moved.length >= 2 && moved.every((row) => new Set(after.map((f) => f.rows.find((x) => x.id === row.id)!.x)).size > 5), JSON.stringify(moved));
      check(`${tag}: the DOM order is the final rank on every frame from the change on`, after.length > 20 && after.every((f) => sig(f.rows) === server), JSON.stringify([server, sig(after[0].rows)]));
      check(`${tag}: at rest there is no gap, no overlap, and every fill shows its share`, tidy(r.end.rows), JSON.stringify(r.end.rows));
      check(`${tag}: the card keeps its height, the page its size and width while things move`, after.every((f) => f.card === r.end.card && f.page === r.end.page && !f.wide), JSON.stringify([...new Set(after.map((f) => `${f.card}/${f.page}/${f.wide}`))]));
    }
    await size(1280);

    // ---- rule 6: fewer than five dishes, and empty <-> data ----
    {
      const r = await change("en", "7d", "yesterday");
      const after = r.fr.slice(r.fr.findIndex((f) => sig(f.rows) !== sig(r.before.rows)));
      check("five dishes to three: they end tidy, in the server's order, the card at its final height throughout", r.end.rows.length === 3 && sig(r.end.rows) === (await fresh("en", "yesterday")) && tidy(r.end.rows) && after.every((f) => f.card === r.end.card), JSON.stringify(r.end));
      await reset();
      await click("today"); await waitSearch("range=today"); await sleep(900);
      const empty = (await frames()).at(-1)!;
      await reset();
      await click("7d"); await waitSearch("range=7d"); await sleep(1200);
      const fr = (await frames()).filter((f) => f.rows.length > 0);
      check("empty and back: no list when empty; the list that appears again does not move", empty.rows.length === 0 && fr.length > 10 && noGlide(fr) && tidy(fr.at(-1)!.rows), JSON.stringify([empty.rows.length, fr.at(-1)]));
    }

    // ---- rule 3: another range mid-glide continues from where the rows are; the last range wins ----
    {
      // an answer takes longer than the glide on this remote database: Back (router cache, instant) is what can land mid-glide
      // Back is fired from inside the page, 50 ms after the rows are re-ordered: early enough that much of the trip is left.
      const arm = "new MutationObserver((m, o) => { if (m.some((x) => x.target.classList && x.target.classList.contains('top-dishes'))) { o.disconnect(); setTimeout(() => history.back(), 50); } }).observe(document.querySelector('main'), { childList: true, subtree: true }), true";
      const back = async () => { await waitSearch("range=30d").catch(() => false); await sleep(100); await waitSearch("range=7d"); };
      const rowAt = (f: Frame, id: number) => f.rows.find((x) => x.id === id)!;
      // what the second change interrupted: the frame where the old order is back, and how much of the longest trip was left
      const cut = (fr: Frame[]) => {
        const first = fr.findIndex((f) => sig(f.rows) !== sig(fr[0].rows));
        const k = fr.findIndex((f, i) => i > first && first >= 0 && sig(f.rows) === sig(fr[0].rows));
        if (k < 1) return null;
        const ids = fr[k - 1].rows.map((x) => x.id).filter((i) => fr[0].rows.some((y) => y.id === i));
        const long = ids.map((i) => { const slot = fr[first].rows.findIndex((x) => x.id === i) * (fr[first].rows[0].h + 16); return { trip: Math.abs(slot - rowAt(fr[0], i).top), left: Math.abs(slot - rowAt(fr[k - 1], i).top) }; }).sort((x, y) => y.trip - x.trip)[0];
        return { k, gap: fr[k].t - fr[k - 1].t, left: long && long.trip ? long.left / long.trip : 0, moving: fr[k - 1].rows.some((x) => x.moving > 0) };
      };
      // a usable cut: rows still gliding, and a restart from the final place would exceed the allowance for that frame gap by
      // at least a tenth of the trip (a long gap widens the allowance until a jump could hide in it)
      const good = (c: ReturnType<typeof cut>) => !!c && c.moving && c.left - (3 * Math.max(17, c.gap) / 400) * 1.25 >= 0.1;
      let r = await change("en", "7d", "30d", back, arm);
      for (let n = 1; n < 5 && !good(cut(r.fr)); n++) { console.log(`NOTE  Back did not cut the glide early enough, run again (${n}/4) ${JSON.stringify(cut(r.fr) && { gap: cut(r.fr)!.gap, left: cut(r.fr)!.left })}`); r = await change("en", "7d", "30d", back, arm); }
      const c = cut(r.fr);
      check(`mid-glide: the second change cut the glide with much of it left (${c ? Math.round(c.left * 100) : "?"} % of the longest trip)`, good(c), JSON.stringify(c));
      // no row or fill may jump: a step is at most what a 400 ms cubic ease-out allows over that row's FULL trip (its old place
      // to its place in the new ranking; speed depends on the trip, not on how far the row got before it was interrupted)
      const jumps: string[] = [];
      const changedFrame = r.fr.find((f) => sig(f.rows) !== sig(r.fr[0].rows))!;
      const trip = (id: number) => {
        const from = r.fr[0].rows.find((x) => x.id === id), to = changedFrame.rows.find((x) => x.id === id);
        if (!from || !to) return { top: 16, x: 0 }; // a dish that comes in starts 16 px up; its fill does not move
        return { top: Math.abs(changedFrame.rows.indexOf(to) - r.fr[0].rows.indexOf(from)) * (to.h + 16), x: Math.abs(to.want - from.want) };
      };
      for (let i = 1; i < r.fr.length; i++) {
        for (const row of r.fr[i].rows) {
          const was = r.fr[i - 1].rows.find((x) => x.id === row.id);
          if (!was) continue;
          const part = (3 * Math.max(17, r.fr[i].t - r.fr[i - 1].t) / 400) * 1.25;
          if (Math.abs(row.top - was.top) > trip(row.id).top * part + 2) jumps.push(`${row.name} row ${was.top} -> ${row.top} in ${Math.round(r.fr[i].t - r.fr[i - 1].t)} ms`);
          if (Math.abs(row.x - was.x) > trip(row.id).x * part + 2) jumps.push(`${row.name} fill ${was.x} -> ${row.x}`);
        }
      }
      check("mid-glide: no row and no fill jumps; they continue from where they are on screen", good(c) && jumps.length === 0, jumps.slice(0, 3).join("; "));
      check("mid-glide: the last range wins, tidy, nothing still moving", sig(r.end.rows) === (await fresh("en", "7d")) && tidy(r.end.rows), JSON.stringify(r.end.rows));
    }

    // ---- rule 5: reduced motion ----
    {
      await motion("reduce");
      const r = await change("en", "7d", "30d");
      check("reduced motion: the new ranking is there at once, nothing animates", sig(r.end.rows) === (await fresh("en", "30d")) && still(r.fr) && r.fr.filter((f) => sig(f.rows) === sig(r.end.rows)).every((f) => tidy(f.rows)), JSON.stringify(r.end.rows));
      await motion("no-preference");
    }
  } finally {
    try { await send("Browser.close"); } catch { /* */ }
    ws.close(); spawnSync("taskkill", ["/PID", String(edge.pid), "/T", "/F"], { stdio: "ignore" }); await sleep(800);
    try { rmSync(profile, { recursive: true, force: true }); } catch { /* */ }
    const left = fx ? await fx.cleanup() : { restaurants: 0, orders: 0, users: 0, sessions: 0, rateLimitRows: 0 };
    check(`cleanup: zero rows left ${JSON.stringify(left)}`, Object.values(left).every((n) => n === 0));
    await prisma.$disconnect();
  }
  console.log(`\n${passed} passed, ${failed} failed`);
  if (BREAK) console.log(`FAILED CHECKS under FLIP_BREAK=${BREAK}:\n${failures.map((f) => `  - ${f}`).join("\n")}`);
  process.exit(failed ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
