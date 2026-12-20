// Sales motion step 4 (Dec 19): the range picker in a real browser (headless Edge over DevTools) on throwaway data
// (scripts/sales-fixture.ts), on a slowed network: every range answer is held here for a chosen time, so "pending",
// out-of-order answers and Back during a wait are exact, not luck.
//   npx tsx scripts/with-server.ts scripts/test-stats-range-browser.ts
//   RANGE_BREAK=<queue|activeignored|stale> ...  sets window.__rangeBreak, which a TEMPORARY test build of RangePicker
//                          honours, to prove that the checks FAIL when a rule is deliberately broken (never in a normal build).
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { prisma } from "../lib/prisma";
import { createSalesFixture, type SalesFixture } from "./sales-fixture";

const EDGE = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const BASE = process.env.BASE_URL ?? "http://localhost:3100";
const BREAK = process.env.RANGE_BREAK ?? "";
const ONLY = (process.env.RANGE_ONLY ?? "").split(",").filter(Boolean);
const want = (rule: string) => ONLY.length === 0 || ONLY.includes(rule);
const SHOTS = process.env.RANGE_SHOTS; // optional folder for screenshots of the picker (for a person to look at)
const PORT = 9433;
const IP = "203.0.113.235";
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

// In every page: what the picker showed over time (chosen link, dim flag), and how many pill animations ran on any frame.
const RECORDER = `(() => { const R = (window.__rec = { t0: 0, on: [], dim: [], pill: 0, props: [], rolls: 0, reset() { R.t0 = performance.now(); R.on = []; R.dim = []; R.pill = 0; R.props = []; R.rolls = 0; } });
  const chosen = () => { const a = document.querySelector('main a.sales-range[data-on]'); return a ? new URL(a.href).searchParams.get('range') : null; };
  addEventListener('DOMContentLoaded', () => {
    new MutationObserver((list) => { for (const m of list) {
      if (m.attributeName === 'data-on' && m.target.hasAttribute('data-on')) R.on.push(chosen());
      if (m.attributeName === 'data-range-waiting') R.dim.push({ on: m.target.hasAttribute('data-range-waiting'), ms: Math.round(performance.now() - R.t0) });
      if (m.attributeName === 'data-rolling' && m.target.hasAttribute('data-rolling')) R.rolls++;
    } }).observe(document.documentElement, { subtree: true, attributes: true, attributeFilter: ['data-on', 'data-range-waiting', 'data-rolling'] });
    const tick = () => { const list = document.getAnimations().filter((a) => { const t = a.effect && a.effect.target; return t && t.closest && t.closest('.range-pill'); });
      R.pill = Math.max(R.pill, list.length); for (const a of list) if (a.transitionProperty && !R.props.includes(a.transitionProperty)) R.props.push(a.transitionProperty); requestAnimationFrame(tick); };
    requestAnimationFrame(tick);
  });
})()`;

type Rec = { on: string[]; dim: { on: boolean; ms: number }[]; pill: number; props: string[]; rolls: number };
type Box = { x: number; y: number; w: number; h: number };
type State = { url: string | null; on: string | null; current: string | null; dim: boolean; opacity: string; link: Box | null; pill: Box | null; hidden: boolean };
// where the chosen link is, and where the pill's two caps say the pill is
const STATE = `(() => { const q = (s) => document.querySelector(s); const range = (a) => a ? new URL(a.href).searchParams.get('range') : null;
  const box = (l, t, r, b) => ({ x: l, y: t, w: r - l, h: b - t });
  const on = q('main a.sales-range[data-on]'); const L = q('main .range-pill-left'); const R = q('main .range-pill-right');
  const lr = on && on.getBoundingClientRect(); const a = L && L.getBoundingClientRect(); const b = R && R.getBoundingClientRect();
  return { url: new URL(location.href).searchParams.get('range'), on: range(on), current: range(q('main a.sales-range[aria-current="page"]')), dim: !!q('main[data-range-waiting]'),
    opacity: q('main .roll') ? getComputedStyle(q('main .roll')).opacity : '', link: lr ? box(lr.left, lr.top, lr.right, lr.bottom) : null,
    pill: a && a.width ? box(a.left, a.top, b.right, b.bottom) : null, hidden: !a || a.width === 0 }; })()`;
const near = (s: State) => !!s.pill && !!s.link && Math.abs(s.pill.x - s.link.x) <= 1 && Math.abs(s.pill.y - s.link.y) <= 1 && Math.abs(s.pill.w - s.link.w) <= 1 && Math.abs(s.pill.h - s.link.h) <= 1;
const settled = (s: State, k: string) => s.url === k && s.on === k && s.current === k && !s.dim && s.opacity === "1" && near(s);

async function main() {
  const profile = mkdtempSync(join(tmpdir(), "kadence-range-"));
  const edge = spawn(EDGE, ["--headless=new", "--disable-gpu", "--no-first-run", "--disable-extensions", "--hide-scrollbars", `--user-data-dir=${profile}`, `--remote-debugging-port=${PORT}`, "about:blank"], { stdio: "ignore" });
  type Target = { id: string; type: string; url: string; webSocketDebuggerUrl: string };
  const targets = async () => (await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()) as Target[];
  let target: Target | undefined;
  for (let i = 0; i < 40 && !target; i++) {
    await sleep(250);
    try { target = (await targets()).find((t) => t.type === "page"); } catch { /* */ }
  }
  if (!target) throw new Error("no DevTools endpoint");
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r) => ws.addEventListener("open", r));
  let id = 0;
  const pending = new Map<number, (m: { result?: unknown; error?: { message: string } }) => void>();
  type Msg = { id?: number; method: string; params: { requestId: string; resourceType: string; request: { url: string; headers: Record<string, string> } } };
  const events: ((m: Msg) => void)[] = [];
  ws.addEventListener("message", (e) => { const m = JSON.parse(String(e.data)); if (m.id) pending.get(m.id)?.(m); else events.forEach((f) => f(m)); });
  const send = <T>(method: string, params: object = {}) => new Promise<T>((res, rej) => { const i = ++id; pending.set(i, (m) => (m.error ? rej(new Error(`${method}: ${m.error.message}`)) : res(m.result as T))); ws.send(JSON.stringify({ id: i, method, params })); });
  const ev = async <T = unknown>(expression: string) => {
    const r = await send<{ result: { value: T }; exceptionDetails?: { exception?: { description?: string }; text: string } }>("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(`page script: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`);
    return r.result?.value as T;
  };

  // ---- the slow network: range answers (RSC, not prefetches) wait `delay[range]` ms; scripts can be held back ----
  let delay: Record<string, number> = {};
  let asked: string[] = []; // the ranges actually requested, in order
  let released: string[] = []; // the ranges whose held answer has been let through
  let holdScripts = false;
  let heldScripts: string[] = [];
  const go_on = (requestId: string) => send("Fetch.continueRequest", { requestId }).catch(() => undefined); // a dropped request is gone: fine
  events.push((m) => {
    if (m.method !== "Fetch.requestPaused") return;
    const { requestId, resourceType, request } = m.params;
    const header = (n: string) => Object.entries(request.headers).find(([k]) => k.toLowerCase() === n)?.[1];
    if (resourceType === "Script") {
      if (holdScripts) heldScripts.push(requestId);
      else void go_on(requestId);
      return;
    }
    const range = new URL(request.url).searchParams.get("range");
    if (!range || !header("rsc") || header("next-router-prefetch")) return void go_on(requestId);
    if (process.env.RANGE_LOG) console.log("REQ", range, requestId, new URL(request.url).pathname);
    if (/\.[1-9]\d*$/.test(requestId)) return void go_on(requestId); // a redirect hop of a request already counted and held
    asked.push(range);
    setTimeout(() => { released.push(range); void go_on(requestId); }, delay[range] ?? 0);
  });

  // every page request for a range as the browser sent it (a redirect hop arrives as one more, with redirectResponse)
  type Sent = { path: string; redirected: boolean; prefetch: boolean };
  let sent: Sent[] = [];
  events.push((m) => {
    if (m.method !== "Network.requestWillBeSent") return;
    const p = m.params as unknown as { type?: string; request: { url: string; headers: Record<string, string> }; redirectResponse?: unknown };
    const u = new URL(p.request.url);
    if (!u.searchParams.has("range") || p.type === "Document") return;
    sent.push({ path: u.pathname, redirected: !!p.redirectResponse, prefetch: Object.keys(p.request.headers).some((k) => /^next-router-(segment-)?prefetch$/i.test(k)) });
  });

  let loadCount = 0;
  events.push((m) => { if (m.method === "Page.loadEventFired") loadCount++; });
  const loaded = async (before: number) => { for (let i = 0; i < 800 && loadCount === before; i++) await sleep(50); };
  const go = async (path: string) => {
    const n = loadCount;
    await send("Page.navigate", { url: BASE + path }); await loaded(n);
    await ev("document.fonts.ready.then(() => true)"); await sleep(1500);
  };
  const state = () => ev<State>(STATE);
  const rec = () => ev<Rec>("({ on: window.__rec.on, dim: window.__rec.dim, pill: window.__rec.pill, props: window.__rec.props, rolls: window.__rec.rolls })");
  const reset = async () => { asked = []; released = []; await ev("window.__rec.reset(), true"); };
  const href = (r: string) => `document.querySelector('main a.sales-range[href*="range=${r}"]')`;
  const click = (r: string) => ev(`${href(r)}.click(), true`);
  const until = async (k: string, ms = 20000) => { const end = Date.now() + ms; let s = await state(); while (!settled(s, k) && Date.now() < end) { await sleep(100); s = await state(); } return s; };
  const texts = () => ev<string[]>("[...document.querySelectorAll('main .roll')].map((r) => r.firstElementChild.textContent)");

  await send("Page.enable"); await send("Runtime.enable"); await send("Network.enable");
  await send("Page.addScriptToEvaluateOnNewDocument", { source: `${BREAK ? `window.__rangeBreak = ${JSON.stringify(BREAK)};` : ""}${RECORDER}` });
  await send("Network.setExtraHTTPHeaders", { headers: { "x-forwarded-for": IP } });
  let fx: SalesFixture | undefined;
  try {
    fx = await createSalesFixture(BASE, IP);
    for (const c of fx.cookies) await send("Network.setCookie", { name: c.name, value: c.value, url: BASE, path: "/" });
    const SLUG = fx.slug;
    const url = (l: string, r: string) => `/${l}/kitchen/${SLUG}/stats?range=${r}`;
    const fresh = (l: string, r: string) => ev<string[]>(`fetch(${JSON.stringify(url(l, r))}, { credentials: 'include' }).then((x) => x.text()).then((h) => [...new DOMParser().parseFromString(h, 'text/html').querySelectorAll('.roll')].map((e) => e.firstElementChild.textContent))`);
    const size = (width: number) => send("Emulation.setDeviceMetricsOverride", { width, height: 900, deviceScaleFactor: 1, mobile: width < 768 });
    const motion = (value: "reduce" | "no-preference") => send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value }] });
    await motion("no-preference");
    await size(1280);
    await send("Fetch.enable", { patterns: [{ urlPattern: "*range=*", requestStage: "Request" }, { urlPattern: "*", resourceType: "Script", requestStage: "Request" }] });
    if (BREAK) console.log(`NOTE  RANGE_BREAK=${BREAK}: a deliberately broken build is expected to FAIL checks`);

    // ---- rule 7: before JavaScript the chosen range is visible and the links work; no jump when it takes over ----
    if (want("7")) {
      {
        holdScripts = true; heldScripts = [];
        await send("Page.navigate", { url: BASE + url("en", "7d") });
        for (let i = 0; i < 400 && !(await ev<boolean>("!!document.querySelector('main a.sales-range[data-on]') && document.readyState !== 'complete'").catch(() => false)); i++) await sleep(50);
        await sleep(800);
        const before = await state();
        const style = await ev<{ bg: string; border: string; pill: string }>(`(() => { const c = getComputedStyle(document.querySelector('main a.sales-range[data-on]')); return { bg: c.backgroundColor, border: c.borderTopColor, pill: getComputedStyle(document.querySelector('main .range-pill')).display }; })()`);
        check("before JavaScript: the chosen range is the URL's, and the link itself draws the pill (fill and border)", before.on === "7d" && before.current === "7d" && style.pill === "none" && !/0\)$/.test(style.bg) && !/0\)$/.test(style.border) && heldScripts.length > 0, JSON.stringify([before, style, heldScripts.length]));
        const clip = await ev<Box>("(() => { const b = document.querySelector('main .sales-ranges').getBoundingClientRect(); return { x: b.left, y: b.top, w: b.width, h: b.height }; })()");
        const shot = async () => (await send<{ data: string }>("Page.captureScreenshot", { format: "png", clip: { x: clip.x, y: clip.y, width: clip.w, height: clip.h, scale: 1 } })).data;
        const plain = await shot();
        holdScripts = false; for (const r of heldScripts.splice(0)) await go_on(r);
        for (let i = 0; i < 400 && !(await ev<boolean>("!!document.querySelector('main .sales-ranges[data-pill]')")); i++) await sleep(50);
        await sleep(600);
        const after = await state();
        const enhanced = await shot();
        if (SHOTS) for (const [name, data] of [["before-js", plain], ["after-js", enhanced]]) writeFileSync(join(SHOTS, `${name}.png`), Buffer.from(data, "base64"));
        check("JavaScript takes over: the pill lies exactly where the link drew it", near(after) && !!before.link && !!after.link && Math.abs(before.link.x - after.link.x) < 0.5 && Math.abs(before.link.w - after.link.w) < 0.5, JSON.stringify([before.link, after.link, after.pill]));
        const differing = await ev<number>(`(async () => { const load = (d) => new Promise((res) => { const i = new Image(); i.onload = () => { const c = document.createElement('canvas'); c.width = i.width; c.height = i.height; const g = c.getContext('2d'); g.drawImage(i, 0, 0); res(g.getImageData(0, 0, c.width, c.height).data); }; i.src = 'data:image/png;base64,' + d; });
          const a = await load(${JSON.stringify(plain)}), b = await load(${JSON.stringify(enhanced)}); let n = 0; for (let i = 0; i < a.length; i += 4) if (Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]) > 96) n++; return n / (a.length / 4); })()`);
        check(`JavaScript takes over: no visible jump (${(differing * 100).toFixed(2)} % of the picker's pixels changed clearly)`, differing < 0.005, String(differing));
        const r = await rec();
        check("first load: the pill does not animate", r.pill === 0, String(r.pill));
      }
      {
        holdScripts = true; heldScripts = [];
        await send("Page.navigate", { url: BASE + url("en", "7d") });
        for (let i = 0; i < 400 && !(await ev<boolean>("!!document.querySelector('main a.sales-range[data-on]')").catch(() => false)); i++) await sleep(50);
        await sleep(500);
        const n = loadCount;
        await click("30d");
        await sleep(500);
        holdScripts = false; for (const r of heldScripts.splice(0)) await go_on(r);
        await loaded(n); await sleep(1500);
        const s = await state();
        check("before JavaScript: a range link is a working link", s.url === "30d" && s.on === "30d" && s.current === "30d", JSON.stringify(s));
      }
    }

    // ---- rule 1: the pill moves at once; old numbers dim after 150 ms of waiting; data clears the dim and rolls ----
    if (want("1")) {
      await go(url("en", "7d"));
      {
        const old = await texts();
        delay = { "30d": 2000 };
        await reset();
        await click("30d");
        const at = await state();
        await sleep(60);
        const early = await state();
        await sleep(600);
        const waiting = await state();
        const r = await rec();
        check("click: the pill is sent to the new range at once, before any answer (URL and aria-current still the old one)", at.on === "30d" && at.current === "7d" && at.url === "7d" && r.pill >= 1, JSON.stringify([at, r.pill]));
        check("waiting: after 0.7 s the pill has arrived on the new range", near(waiting) && waiting.on === "30d" && waiting.current === "7d", JSON.stringify(waiting));
        check("waiting: nothing is dimmed at first", !early.dim && early.opacity === "1", JSON.stringify(early));
        check(`waiting: the old numbers dim to .6 after 150 ms (flag set ${r.dim[0]?.ms} ms after the click)`, waiting.dim && waiting.opacity === "0.6" && !!r.dim[0]?.on && r.dim[0].ms >= 140 && r.dim[0].ms <= 450, JSON.stringify([waiting.opacity, r.dim]));
        check("waiting: the numbers are still the old ones", JSON.stringify(await texts()) === JSON.stringify(old));
        const s = await until("30d");
        await sleep(900);
        const r2 = await rec();
        check("data arrives: the dim clears, aria-current and the URL move, and the numbers roll", settled(s, "30d") && r2.rolls > 0 && r2.dim.length === 2 && !r2.dim[1].on, JSON.stringify([s, r2.rolls, r2.dim]));
        check("data arrives: the final numbers are the server's", JSON.stringify(await texts()) === JSON.stringify(await fresh("en", "30d")));
        check(`the pill animates transform only (${r2.props.join(", ")})`, r2.props.length > 0 && r2.props.every((p) => p === "transform"), r2.props.join());
        const shape = await ev<{ caps: number[][]; h: number }>(`(() => ({ h: document.querySelector('main .range-pill-left').offsetHeight, caps: ['.range-pill-left', '.range-pill-right'].map((q) => { const e = document.querySelector('main ' + q); const m = new DOMMatrix(getComputedStyle(e).transform); return [e.offsetWidth, m.a, m.d]; }) }))()`);
        check("the pill's round ends are never scaled: each cap is half the height wide, at scale 1", shape.caps.every(([w, a, d]) => Math.abs(w - shape.h / 2) <= 0.5 && a === 1 && d === 1), JSON.stringify(shape));
      }
      {
        await reset();
        await click("30d");
        await sleep(700);
        const r = await rec();
        const s = await state();
        check("clicking the active range when idle does nothing: no request, no movement, no dim, no roll", asked.length === 0 && r.on.length === 0 && r.pill === 0 && r.dim.length === 0 && r.rolls === 0 && settled(s, "30d"), JSON.stringify([asked, r, s]));
      }
    }

    // ---- rule 2: last click wins (answers arriving out of order) ----
    if (want("2")) {
      await go(url("en", "7d"));
      {
        delay = { "30d": 3000, month: 1800, lastmonth: 300 };
        await reset();
        await click("30d"); await sleep(250); await click("month"); await sleep(250); await click("lastmonth");
        await sleep(4500); // past every held answer
        const s = await state();
        const r = await rec();
        check("three quick clicks: URL, pill and aria-current end on the last one, nothing dimmed", settled(s, "lastmonth"), JSON.stringify(s));
        check("three quick clicks: the pill went 30d, month, last month and never back", JSON.stringify(r.on) === JSON.stringify(["30d", "month", "lastmonth"]), JSON.stringify(r.on));
        check("three quick clicks: the numbers are the last range's", JSON.stringify(await texts()) === JSON.stringify(await fresh("en", "lastmonth")), JSON.stringify(await texts()));
      }
      {
        await go(url("en", "7d"));
        delay = { "30d": 1500 };
        await reset();
        await click("30d"); await sleep(150); await click("30d");
        await until("30d"); await sleep(500);
        check("a second click on the range already loading asks for nothing more", asked.length === 1, JSON.stringify(asked));
      }
    }

    // ---- rule 3: 30d then quickly back to the range on screen ----
    if (want("3")) {
      for (const [name, wait, d] of [["quickly (before the dim)", 60, { "30d": 1500, "7d": 800 }], ["once dimmed", 600, { "30d": 1500, "7d": 800 }], ["with the 30d answer arriving last", 60, { "30d": 3000, "7d": 200 }]] as const) {
        await go(url("en", "7d"));
        const old = await texts();
        delay = { ...d };
        await reset();
        await click("30d"); await sleep(wait); await click("7d");
        await sleep(30);
        const at = await state();
        const dimsAt = (await rec()).dim.length;
        await sleep(4500);
        const s = await state();
        const r = await rec();
        check(`30d then back to 7d ${name}: the pill returns at once and the dim is gone at once`, at.on === "7d" && !at.dim, JSON.stringify(at));
        check(`30d then back to 7d ${name}: ends on 7d with nothing dimmed, and no later dim`, settled(s, "7d") && r.dim.length === dimsAt && (await rec()).on.at(-1) === "7d", JSON.stringify([s, r.dim, r.on]));
        check(`30d then back to 7d ${name}: the numbers are 7d's`, JSON.stringify(await texts()) === JSON.stringify(old), JSON.stringify([old, await texts()]));
      }
    }

    // ---- rule 4: Back / Forward ----
    if (want("4")) {
      await go(url("en", "7d"));
      {
        delay = {};
        await click("30d"); await until("30d");
        await reset();
        await ev("history.back(), true");
        const back = await until("7d", 8000);
        check("Back: the pill follows the URL, nothing dimmed", settled(back, "7d"), JSON.stringify(back));
        await ev("history.forward(), true");
        const fwd = await until("30d", 8000);
        check("Forward: the pill follows the URL, nothing dimmed", settled(fwd, "30d"), JSON.stringify(fwd));
        delay = { month: 3500 };
        await reset();
        await click("month"); await sleep(600);
        const mid = await state();
        // Wait for the real events, not a fixed time (a slow machine delivers Back late). What the page looks like at the
        // instant the picker shows the previous range is kept; then the pill's slide is let finish; all of it must happen
        // while the slow answer is still held, so nothing here can be that answer's doing.
        await ev(`(() => { const q = (x) => document.querySelector(x); const range = (a) => a ? new URL(a.href).searchParams.get('range') : null;
          window.__back = null;
          const o = new MutationObserver(() => { if (range(q('main a.sales-range[data-on]')) !== '7d') return; o.disconnect();
            window.__back = { url: new URL(location.href).searchParams.get('range'), current: range(q('main a.sales-range[aria-current="page"]')), dim: !!q('main[data-range-waiting]') }; });
          o.observe(document.documentElement, { subtree: true, attributes: true, attributeFilter: ['data-on'] });
          history.back(); })()`);
        const first = await ev<{ url: string; current: string; dim: boolean } | null>(`new Promise((res) => { const end = performance.now() + 10000; const tick = () => {
          const moving = () => document.getAnimations().some((a) => a.effect && a.effect.target && a.effect.target.closest('.range-pill, .roll'));
          if ((window.__back && !moving()) || performance.now() > end) return res(window.__back); requestAnimationFrame(tick); }; tick(); })`);
        const s = await state();
        const stillHeld = !released.includes("month");
        check("Back while a range is loading: pill, URL and aria-current are on the previous range at once, no dim", mid.on === "month" && mid.dim && first?.url === "7d" && first.current === "7d" && !first.dim && stillHeld && settled(s, "7d"), JSON.stringify([mid.on, mid.dim, first, stillHeld, s]));
        await sleep(4500);
        const late = await state();
        check("Back while loading: the dropped answer changes nothing when it arrives", settled(late, "7d") && JSON.stringify(await texts()) === JSON.stringify(await fresh("en", "7d")), JSON.stringify(late));
        delay = { "30d": 800 };
        await click("30d");
        const again = await until("30d");
        check("after that, a click works as before", settled(again, "30d"), JSON.stringify(again));
      }
    }

    // ---- rule 5: modified and middle clicks are the browser's ----
    if (want("5")) {
      {
        delay = {};
        for (const [name, button, modifiers] of [["Ctrl+click", "left", 2], ["Cmd+click", "left", 4], ["Shift+click", "left", 8], ["middle click", "middle", 0]] as const) {
          await go(url("en", "7d"));
          await ev("window.__keep = 1, true");
          await reset();
          // whether the click reached the link and was left to the browser (so a missing tab can be told apart from a missed click)
          await ev(`(() => { window.__click = null; const see = (e) => { const a = e.target.closest && e.target.closest('a.sales-range'); window.__click = { type: e.type, range: a && new URL(a.href).searchParams.get('range'), prevented: e.defaultPrevented }; };
            addEventListener('click', see, { once: true }); addEventListener('auxclick', see, { once: true }); })()`);
          const at = await ev<{ x: number; y: number }>(`(() => { const b = ${href("30d")}.getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; })()`);
          for (const type of ["mousePressed", "mouseReleased"]) await send("Input.dispatchMouseEvent", { type, x: at.x, y: at.y, button, modifiers, clickCount: 1 });
          const others = async () => (await targets()).filter((t) => t.type === "page" && t.id !== target!.id && t.url.startsWith("http"));
          let opened: Target[] = [];
          for (let i = 0; i < 40 && !opened.some((t) => t.url.includes("range=30d")); i++) { await sleep(150); opened = await others(); }
          await sleep(800);
          const kept = await ev<boolean>("window.__keep === 1").catch(() => false);
          const s = await state();
          const r = await rec();
          const clicked = await ev<{ type: string; range: string | null; prevented: boolean } | null>("window.__click || null").catch(() => null);
          const newTab = clicked?.range === "30d" && !clicked.prevented && opened.some((t) => t.url.includes("range=30d")) && kept && r.on.length === 0 && r.dim.length === 0 && r.pill === 0 && settled(s, "7d");
          // Cmd (meta) is not an "open in a new tab" key for Edge on Windows: there the browser follows the link itself, a whole
          // new document. Either way it is the browser's doing, never the picker's.
          const browserFollowed = modifiers === 4 && !kept && s.url === "30d";
          check(`${name}: the link opens the browser's way (${browserFollowed ? "followed by the browser, a new document" : "a new tab; nothing moves here"})`, newTab || browserFollowed, JSON.stringify([clicked, opened.map((t) => t.url.split("?")[1]), kept, r, s]));
          for (const t of opened) await fetch(`http://127.0.0.1:${PORT}/json/close/${t.id}`).catch(() => undefined);
          await send("Page.bringToFront");
          await sleep(300);
        }
      }
    }

    // ---- rule 6: keyboard ----
    if (want("6")) {
      await go(url("en", "7d"));
      {
        delay = { "30d": 1500 };
        await ev(`${href("7d")}.focus(), true`);
        const key = async (k: string, code: string, vk: number, text?: string) => { await send("Input.dispatchKeyEvent", { type: text ? "keyDown" : "rawKeyDown", key: k, code, windowsVirtualKeyCode: vk, text }); await send("Input.dispatchKeyEvent", { type: "keyUp", key: k, code, windowsVirtualKeyCode: vk }); };
        await key("Tab", "Tab", 9);
        const focus = () => ev<{ range: string | null; visible: boolean; outline: string }>("(() => { const a = document.activeElement; const c = getComputedStyle(a); return { range: a.href ? new URL(a.href).searchParams.get('range') : null, visible: a.matches(':focus-visible'), outline: c.outlineStyle + ' ' + c.outlineWidth }; })()");
        const start = await focus();
        await reset();
        await key("Enter", "Enter", 13, "\r");
        await sleep(500);
        const mid = await state(); const midFocus = await focus();
        const s = await until("30d");
        const end = await focus();
        check("keyboard: Tab reaches the next range with a visible focus ring", start.range === "30d" && start.visible && !/^none| 0px/.test(start.outline), JSON.stringify(start));
        check("keyboard: Enter moves the pill; aria-current changes only when the data arrives", mid.on === "30d" && mid.current === "7d" && settled(s, "30d") && asked.length === 1, JSON.stringify([mid, s, asked]));
        check("keyboard: focus stays on the link, visible, while waiting and after", [midFocus, end].every((f) => f.range === "30d" && f.visible && !/^none| 0px/.test(f.outline)), JSON.stringify([midFocus, end]));
      }
    }

    // ---- rule 8: Arabic, resize, 390 px, arrival, reduced motion ----
    if (want("8")) {
      for (const l of ["en", "ar"]) {
        await size(1280);
        await go(url(l, "7d"));
        delay = {};
        await click("lastmonth"); const a = await until("lastmonth"); await sleep(400);
        check(`${l} 1280px: the pill lands on the clicked range`, near(await state()) && a.on === "lastmonth", JSON.stringify(a));
        for (const w of [390, 900, 1280]) {
          await size(w); await sleep(500);
          const s = await state();
          const inView = !!s.link && s.link.x >= 0 && s.link.x + s.link.w <= w;
          check(`${l} resized to ${w}px: the pill is still on the active range, which is inside the screen`, near(s) && s.on === "lastmonth" && inView, JSON.stringify([s.link, s.pill]));
        }
        await size(390);
        await go(url(l, "month"));
        const s = await state();
        const r = await rec();
        check(`${l} first load at 390px: the pill is on the active range, visible, and did not animate`, near(s) && s.on === "month" && !!s.link && s.link.x >= 0 && s.link.x + s.link.w <= 390 && r.pill === 0, JSON.stringify([s, r.pill]));
        if (SHOTS) writeFileSync(join(SHOTS, `390-${l}.png`), Buffer.from((await send<{ data: string }>("Page.captureScreenshot", { format: "png", clip: { x: 0, y: 0, width: 390, height: 520, scale: 1 } })).data, "base64"));
        await reset();
        await click("today"); const t = await until("today"); await sleep(400);
        check(`${l} 390px: the pill moves to another row and lands`, settled(t, "today") && near(await state()) && (await rec()).pill >= 1, JSON.stringify(t));
      }
      await size(1280);
      {
        await go(`/en/kitchen/${SLUG}/menu`);
        await ev("window.__rec.reset(), true");
        await ev(`document.querySelector('a[href$="/stats"]:not(main a)').click(), true`);
        for (let i = 0; i < 200 && !(await ev<boolean>("!!document.querySelector('main .sales-ranges[data-pill]')")); i++) await sleep(50);
        await sleep(800);
        const s = await state();
        check("arriving from another page: the pill is on the active range and did not animate", near(s) && s.on === "7d" && (await rec()).pill === 0, JSON.stringify([s, (await rec()).pill]));
      }
      {
        await motion("reduce");
        await go(url("en", "7d"));
        delay = { "30d": 1500 };
        await reset();
        await click("30d");
        await sleep(50);
        const s = await state();
        const r = await rec();
        check("reduced motion: the pill is on the new range at once, with no animation", near(s) && s.on === "30d" && s.current === "7d" && r.pill === 0, JSON.stringify([s, r.pill]));
        await until("30d");
        await motion("no-preference");
      }
    }
    // ---- rule 9 (Dec 19): the links point at the final URL: no redirect on a click or a prefetch, in every language ----
    if (want("9")) {
      for (const l of ["en", "fr", "ar"]) {
        await size(1280);
        delay = {};
        sent = [];
        await go(url(l, "7d"));
        await sleep(1500);
        const hrefs = await ev<string[]>("[...document.querySelectorAll('main a.sales-range')].map((a) => a.getAttribute('href'))");
        check(`${l}: all six range links carry the language (${hrefs[0]})`, hrefs.length === 6 && hrefs.every((h) => h.startsWith(`/${l}/kitchen/`)), JSON.stringify(hrefs.slice(0, 2)));
        // whatever Next prefetches by itself, plus a hover over every link (which asks for more)
        for (const h of await ev<{ x: number; y: number }[]>("[...document.querySelectorAll('main a.sales-range')].map((a) => { const b = a.getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; })")) { await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: h.x, y: h.y }); await sleep(150); }
        await sleep(1500);
        // with final URLs Next may prefetch nothing (it has this route already), so also ask for each link's URL directly
        const direct = await ev<number[]>("Promise.all([...document.querySelectorAll('main a.sales-range')].map((a) => fetch(a.href, { redirect: 'manual', credentials: 'include' }).then((r) => r.status)))");
        check(`${l}: every range link's URL answers directly (${direct.join(" ")})`, direct.length === 6 && direct.every((x) => x === 200), JSON.stringify(direct));
        const before = sent;
        check(`${l}: prefetches are not redirected (${before.length} requests before any click)`, before.every((r) => !r.redirected && r.path.startsWith(`/${l}/`)), JSON.stringify(before.slice(0, 4)));
        sent = [];
        await click("30d");
        const s = await until("30d");
        await sleep(1000);
        const pages = sent.filter((r) => !r.prefetch);
        check(`${l}: one range click = one page request, no redirect (${pages.length} request, ${sent.filter((r) => r.redirected).length} redirects)`, s.url === "30d" && pages.length === 1 && sent.every((r) => !r.redirected && r.path.startsWith(`/${l}/`)), JSON.stringify(sent.slice(0, 4)));
        check(`${l}: the language is kept`, await ev<boolean>(`location.pathname.startsWith('/${l}/') && document.documentElement.lang === '${l}'`));
      }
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
  if (BREAK) console.log(`FAILED CHECKS under RANGE_BREAK=${BREAK}:\n${failures.map((f) => `  - ${f}`).join("\n")}`);
  process.exit(failed ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
