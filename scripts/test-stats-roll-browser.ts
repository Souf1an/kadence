// Sales motion step 3 (Dec 19): the rolling KPI numbers in a real browser (headless Edge over DevTools) on throwaway data
// (scripts/sales-fixture.ts: a throwaway owner and restaurant; today and yesterday are empty). Every frame of every roll is
// recorded and checked.
//   npx tsx scripts/with-server.ts scripts/test-stats-roll-browser.ts
//   ROLL_BREAK=<name> ...   sets window.__rollBreak, which a TEMPORARY test build of Roll honours, to prove that each check
//                           FAILS when its rule is deliberately broken (never present in a normal build).
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { formatNumber, intlLocale } from "../lib/format";
import { prisma } from "../lib/prisma";
import { frameText } from "../lib/stats-format";
import { createSalesFixture, type SalesFixture } from "./sales-fixture";

const EDGE = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const BASE = process.env.BASE_URL ?? "http://localhost:3100";
const BREAK = process.env.ROLL_BREAK ?? "";
const PORT = 9431;
const IP = "203.0.113.234";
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
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${detail && !ok ? `  (${detail.slice(0, 300)})` : ""}`);
}

const NAMES = ["tempo", "sales", "orders", "avg"] as const;
type Frame = { t: number; rolling: boolean[]; vis: string[]; sr: string[]; aria: (string | null)[]; w: number[]; card: number[][]; nb: (number | null)[][]; live: number };
// every animation frame: what each rolling number shows, its sr-only text, and the geometry of its card
const RECORDER = `(() => { const R = (window.__rec = { on: true, frames: [], reset() { R.frames = []; } });
  const r1 = (n) => Math.round(n * 10) / 10;
  const snap = () => { const rolls = [...document.querySelectorAll('main .roll')]; if (rolls.length !== 4) return null; const cards = rolls.map((r) => r.closest('.kpi'));
    const sels = ['.kpi-label,.kpi-tempo-label', '.kpi-note', '.kpi-tempo-split', '.kpi-tempo-pill'];
    return { t: performance.now(), rolling: rolls.map((r) => r.hasAttribute('data-rolling')), vis: rolls.map((r) => r.firstElementChild.textContent), sr: rolls.map((r) => r.querySelector('.sr-only').textContent),
      aria: rolls.map((r) => r.firstElementChild.getAttribute('aria-hidden')), w: rolls.map((r) => r1(r.getBoundingClientRect().width)),
      card: cards.map((c) => { const b = c.getBoundingClientRect(); return [r1(b.width), r1(b.height)]; }),
      nb: cards.map((c) => { const out = []; for (const s of sels) { const e = c.querySelector(s); const b = e && e.getBoundingClientRect(); out.push(b ? r1(b.top) : null, b ? r1(b.left) : null); } const k = c.querySelector('.kpi-ticks'); const kb = k && k.getBoundingClientRect(); out.push(kb ? r1(kb.left) : null, kb ? r1(kb.width) : null); return out; }),
      live: document.querySelectorAll('main .kpi [aria-live]').length }; };
  const tick = () => { if (R.on && R.frames.length < 1500) { const s = snap(); if (s) R.frames.push(s); } requestAnimationFrame(tick); };
  addEventListener('DOMContentLoaded', () => requestAnimationFrame(tick)); })()`;

// ---- number parsing in the page's own locale format ----
const seps = (l: string) => {
  const parts = new Intl.NumberFormat(intlLocale(l), { style: "currency", currency: "MAD" }).formatToParts(12345.5);
  return { group: parts.find((p) => p.type === "group")?.value ?? "", decimal: parts.find((p) => p.type === "decimal")?.value ?? "." };
};
const esc = (c: string) => c.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
function parseMoney(text: string, l: string): { centimes: number; whole: boolean } | null {
  const { group, decimal } = seps(l);
  const m = new RegExp(`\\d[\\d${group ? esc(group) : ""}${esc(decimal)}]*`).exec(text);
  if (!m) return null;
  let s = m[0];
  if (group) s = s.split(group).join("");
  const hasDecimals = s.includes(decimal);
  return { centimes: Math.round(parseFloat(s.replace(decimal, ".")) * 100), whole: !hasDecimals };
}
const asCentimes = (text: string, l: string) => parseMoney(text, l)?.centimes ?? NaN;

async function main() {
  const profile = mkdtempSync(join(tmpdir(), "kadence-roll-"));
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
  const go = async (path: string) => {
    const loaded = new Promise<void>((res) => { const t = setTimeout(res, 40000); events.push((m) => { if (m.method === "Page.loadEventFired") { clearTimeout(t); res(); } }); });
    await send("Page.navigate", { url: BASE + path }); await loaded;
    await ev("document.fonts.ready.then(() => true)"); await sleep(1500);
  };
  const waitSearch = async (frag: string) => { for (let i = 0; i < 400; i++) { if ((await ev<string>("location.search")).includes(frag)) return true; await sleep(50); } return false; };
  const anyRolling = () => ev<boolean>("!!document.querySelector('main .roll[data-rolling]')");
  const waitIdle = async () => { let calm = 0; for (let i = 0; i < 120 && calm < 8; i++) { calm = (await anyRolling()) ? 0 : calm + 1; await sleep(50); } };
  const frames = () => ev<Frame[]>("window.__rec.frames");
  const texts = () => ev<string[]>("[...document.querySelectorAll('main .roll')].map((r) => r.firstElementChild.textContent)");
  const href = (r: string) => `document.querySelector('main a.sales-range[href*="range=${r}"]')`;

  await send("Page.enable"); await send("Runtime.enable"); await send("Network.enable");
  await send("Page.addScriptToEvaluateOnNewDocument", { source: `${BREAK ? `window.__rollBreak = ${JSON.stringify(BREAK)};` : ""}${RECORDER}` });
  await send("Network.setExtraHTTPHeaders", { headers: { "x-forwarded-for": IP } });
  let fx: SalesFixture | undefined;
  try {
    fx = await createSalesFixture(BASE, IP);
    for (const c of fx.cookies) await send("Network.setCookie", { name: c.name, value: c.value, url: BASE, path: "/" });
    const SLUG = fx.slug;
    const url = (l: string, r: string) => `/${l}/kitchen/${SLUG}/stats?range=${r}`;
    await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "no-preference" }] });
    await send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
    if (BREAK) console.log(`NOTE  ROLL_BREAK=${BREAK}: a deliberately broken build is expected to FAIL checks`);

    const rollingFrames = (fr: Frame[], i?: number) => fr.filter((f) => (i === undefined ? f.rolling.some(Boolean) : f.rolling[i]));
    // one range change, every frame recorded; `during` runs once the roll has started
    const change = async (l: string, from: string, to: string, during?: () => Promise<void>, arm?: string) => {
      // A roll needs a usable frame rate to be judged (this PC is shared with other programs): when the frames of a roll came
      // slower than one every 40 ms on average, the very same change is run again (up to 3 times) before it is judged.
      let last: Awaited<ReturnType<typeof once>> | undefined;
      for (let attempt = 1; attempt <= 3; attempt++) {
        last = await once(l, from, to, during, arm);
        const rf = rollingFrames(last.fr);
        const slow = rf.length > 1 && (rf[rf.length - 1].t - rf[0].t) / (rf.length - 1) > 40;
        if (!slow) break;
        console.log(`NOTE  ${l} ${from} -> ${to}: ${rf.length} rolling frames over ${Math.round(rf[rf.length - 1].t - rf[0].t)} ms (slow machine), run again (${attempt}/3)`);
      }
      return last!;
    };
    const once = async (l: string, from: string, to: string, during?: () => Promise<void>, arm?: string) => {
      await go(url(l, from));
      const before = await texts();
      await ev("window.__rec.reset(), true");
      if (arm) await ev(arm);
      await ev(`${href(to)}.click(), true`);
      const arrived = await waitSearch(`range=${to}`);
      if (during) { for (let i = 0; i < 60 && !(await anyRolling()); i++) await sleep(20); await during(); }
      await waitIdle(); await sleep(250);
      const fr = await frames();
      const after = await texts();
      const fresh = await freshTexts(l, to);
      return { before, after, fr, fresh, arrived };
    };
    // the server's own final texts for a URL (a plain fetch parsed in the page: no Roll involved)
    const freshTexts = (l: string, r: string) => ev<string[]>(`fetch(${JSON.stringify(url(l, r))}, { credentials: 'include' }).then((x) => x.text()).then((h) => [...new DOMParser().parseFromString(h, 'text/html').querySelectorAll('.roll')].map((e) => e.firstElementChild.textContent))`);

    // ---- rule 2: server HTML holds the final value; no roll on first load, arrival, or unchanged value ----
    await go(url("en", "7d"));
    {
      const fr = await frames(); const dom = await texts(); const server = await freshTexts("en", "7d");
      check(`first load: the recorder ran (${fr.length} frames) and nothing rolled`, fr.length > 20 && fr.every((f) => !f.rolling.some(Boolean)));
      check(`first load: the server HTML holds the final value of all four numbers (${server.join(" | ")})`, server.length === 4 && JSON.stringify(server) === JSON.stringify(dom) && server.every((s) => s.length > 0 && !/NaN/.test(s)), JSON.stringify([server, dom]));
      check("first load: every number is drawn (the page has the four rolling cards)", dom.every((t) => /\d/.test(t)));
    }
    {
      await go(`/en/kitchen/${SLUG}/menu`);
      await ev("window.__rec.reset(), true");
      await ev(`document.querySelector('a[href$="/stats"]:not(main a)').click(), true`);
      for (let i = 0; i < 200 && !(await ev<boolean>("document.querySelectorAll('main .roll').length === 4")); i++) await sleep(50);
      await sleep(1500);
      const fr = await frames();
      check(`arriving from another page: the numbers are there (${fr.length} frames) and nothing rolls`, fr.length > 10 && fr.every((f) => !f.rolling.some(Boolean)));
    }
    {
      const r = await change("en", "yesterday", "today");
      check("an unchanged value does not roll (yesterday -> today: both empty)", r.arrived && r.fr.length > 10 && r.fr.every((f) => !f.rolling.some(Boolean)) && JSON.stringify(r.before) === JSON.stringify(r.after), JSON.stringify([r.before, r.after]));
    }

    // ---- rule 1: same numbers and duration as the mockup ----
    const base = await change("en", "7d", "30d");
    {
      const rf = rollingFrames(base.fr);
      const span = rf.length ? rf[rf.length - 1].t - rf[0].t : 0;
      check(`7d -> 30d: sales, orders, average order and on-tempo are the numbers that roll (${NAMES.map((n, i) => `${n}:${rollingFrames(base.fr, i).length}`).join(" ")} frames)`, [1, 2, 3].every((i) => rollingFrames(base.fr, i).length > 10), JSON.stringify(base.before) + JSON.stringify(base.after));
      check(`7d -> 30d: the roll lasts about 600 ms (${Math.round(span)} ms from first to last rolling frame)`, span >= 450 && span <= 900, String(span));
      for (const i of [1, 2]) {
        const distinct = new Set(rollingFrames(base.fr, i).map((f) => f.vis[i]));
        check(`7d -> 30d: ${NAMES[i]} shows many intermediate numbers (${distinct.size} distinct)`, distinct.size >= 5);
      }
      check("7d -> 30d: it starts from the number that was on screen and ends on the server's final text", rf.length > 0 && JSON.stringify(rf[0].vis.map((v, i) => (rf[0].rolling[i] ? v : base.before[i]))) === JSON.stringify(base.before.map((b, i) => (rf[0].rolling[i] ? rf[0].vis[i] : b))) && rf[0].vis[1] === base.before[1] && JSON.stringify(base.after) === JSON.stringify(base.fresh), JSON.stringify([base.before, base.after, base.fresh]));
      const badge = await ev<boolean>("[...document.querySelectorAll('main .kpi .badge, main .kpi .kpi-tempo-pill')].every((e) => !e.closest('.roll') && !e.querySelector('.roll'))");
      const active = await ev<boolean>("[...document.querySelectorAll('main .kpi')].filter((c) => !c.querySelector('.roll') && !c.classList.contains('kpi-tempo')).length === 1");
      check("comparison badges and active orders do not roll (no Roll inside them; one card without a Roll)", badge && active);
    }

    // ---- rule 3: a change mid-roll continues from the number on screen; the last range wins ----
    {
      // A range answer takes longer than the 600 ms roll on this remote dev database, so a second CLICK can never land mid-roll.
      // Browser Back is the real action that does: the previous range comes from the router cache, instantly, 100 ms into the roll (42% of the way, so a restart from the wrong number is a big jump).
      const back = async () => { await sleep(100); await ev("history.back(), true"); await waitSearch("range=7d"); };
      let r = await change("en", "7d", "30d", back);
      for (let n = 1; n < 4 && Math.max(...r.fr.map((f) => asCentimes(f.vis[1], "en")).filter((x) => !Number.isNaN(x))) >= asCentimes(base.after[1], "en") * 0.98; n++) {
        console.log(`NOTE  mid-roll: Back did not land mid-roll, run again (${n}/3)`);
        r = await change("en", "7d", "30d", back);
      }
      const series = r.fr.map((f) => asCentimes(f.vis[1], "en")).filter((n) => !Number.isNaN(n));
      const v7 = asCentimes(r.before[1], "en"), v30 = Math.max(...series);
      const span = Math.abs(v30 - v7);
      // Continuity, judged against the time between frames (a loaded machine drops frames): no step may be larger than the fastest
      // moment of a 600 ms cubic ease-out allows (3 x span / 600 per ms) over that frame gap, plus 25 % and one MAD of slack.
      const pts = r.fr.map((f) => ({ t: f.t, n: asCentimes(f.vis[1], "en") })).filter((x) => !Number.isNaN(x.n));
      const bad: string[] = [];
      for (let i = 1; i < pts.length; i++) {
        const allowed = ((Math.abs(asCentimes(base.after[1], "en") - v7) * 3 * Math.max(17, pts[i].t - pts[i - 1].t)) / 600) * 1.25 + 100; // one animation frame is 16.7 ms: the two recorder samples can be closer than the frames they show
        if (Math.abs(pts[i].n - pts[i - 1].n) > allowed) bad.push(`${(pts[i - 1].n / 100).toFixed(2)} -> ${(pts[i].n / 100).toFixed(2)} in ${Math.round(pts[i].t - pts[i - 1].t)} ms`);
      }
      if (bad.length) { const j = pts.findIndex((x, i) => i > 0 && Math.abs(x.n - pts[i - 1].n) > ((Math.abs(asCentimes(base.after[1], "en") - v7) * 3 * Math.max(17, x.t - pts[i - 1].t)) / 600) * 1.25 + 100); console.log(`NOTE  frames around the first big step (v7=${v7}): ${pts.slice(Math.max(0, j - 4), j + 4).map((x) => `${(x.n / 100).toFixed(2)}@${Math.round(x.t)}`).join(" ")} ; rolling flags ${r.fr.slice(Math.max(0, j - 4), j + 4).map((f) => f.rolling[1] ? "R" : "-").join("")}`); }
      check(`mid-roll change (7d -> 30d -> 7d): sales continues from the number on screen, no step beyond what the ease allows for the frame gap (${pts.length} frames)`, span > 0 && bad.length === 0, bad.slice(0, 2).join("; "));
      const rf = rollingFrames(r.fr, 1);
      { const k = series.indexOf(Math.max(...series)); const around = r.fr.filter((f) => !Number.isNaN(asCentimes(f.vis[1], "en"))); console.log(`NOTE  around the peak: ${around.slice(Math.max(0, k - 3), k + 4).map((f) => `${f.vis[1]} t=${Math.round(f.t)} roll=${f.rolling[1]}`).join(" | ")}`); }
      console.log(`NOTE  mid-roll sales series (every 4th frame, MAD): ${series.filter((_, i) => i % 4 === 0).map((n) => (n / 100).toFixed(0)).join(" ")}`);
      check(`mid-roll change: it really changed direction mid-roll (peak ${(Math.max(...series) / 100).toFixed(2)} is below the 30d total)`, series.length > 20 && Math.max(...series) < asCentimes(base.after[1], "en") && rf.length > 20, `max ${Math.max(...series)} vs ${asCentimes(base.after[1], "en")}`);
      check(`mid-roll change: the last range wins and the final text is exactly the server's (${r.after.join(" | ")})`, (await ev<string>("location.search")).includes("range=7d") && JSON.stringify(r.after) === JSON.stringify(await freshTexts("en", "7d")) && r.after[1] === r.before[1], JSON.stringify([r.after, r.before]));
      check("mid-roll change: nothing keeps rolling afterwards", !(await anyRolling()));
    }

    // ---- rule 4: every frame has lib/format.ts's format, in every language; null switches directly ----
    for (const l of ["en", "fr", "ar"]) {
      const r = await change(l, "7d", "30d");
      const bad: string[] = [];
      const salesDecimals = new Set<boolean>();
      for (const f of rollingFrames(r.fr)) {
        for (const i of [1, 3]) {
          const p = parseMoney(f.vis[i], l);
          if (!p || /NaN|undefined/.test(f.vis[i]) || frameText({ kind: "money", locale: l, currency: "MAD" }, p.centimes, p.whole) !== f.vis[i]) bad.push(`${NAMES[i]} ${JSON.stringify(f.vis[i])}`);
          else if (i === 1) salesDecimals.add(p.whole);
        }
        const n = Number(f.vis[2].replace(/\D/g, ""));
        if (!/\d/.test(f.vis[2]) || formatNumber(n, l) !== f.vis[2]) bad.push(`orders ${JSON.stringify(f.vis[2])}`);
        if (!/^\d+%$/.test(f.vis[0])) bad.push(`tempo ${JSON.stringify(f.vis[0])}`);
      }
      check(`${l}: ${rollingFrames(r.fr).length} frames of sales, orders, average and tempo all print exactly lib/format.ts's text (MAD, grouping, decimals)`, rollingFrames(r.fr).length > 10 && bad.length === 0, bad.slice(0, 3).join("; "));
      check(`${l}: the decimals of the sales number stay the same on every rolling frame`, salesDecimals.size <= 1, JSON.stringify([...salesDecimals]));
      check(`${l}: the final text equals the server's (${r.after[1]})`, JSON.stringify(r.after) === JSON.stringify(r.fresh), JSON.stringify([r.after, r.fresh]));
    }
    {
      const into = await change("en", "yesterday", "7d");
      const out = await change("en", "7d", "yesterday");
      for (const [name, r] of [["from empty (yesterday -> 7d)", into], ["to empty (7d -> yesterday)", out]] as const) {
        const nullRolls = [0, 3].map((i) => rollingFrames(r.fr, i).length);
        check(`${name}: the dash and the number switch directly (average and tempo never roll), no NaN anywhere`, nullRolls.every((n) => n === 0) && r.fr.every((f) => f.vis.every((v) => !/NaN|undefined|null/.test(v))) && JSON.stringify(r.after) === JSON.stringify(r.fresh), JSON.stringify([nullRolls, r.after, r.fresh]));
      }
      check("empty range shows dashes for average order and on tempo", out.after[0] === "—" && out.after[3] === "—", JSON.stringify(out.after));
    }

    // ---- rule 5: no layout shift while rolling, at 390 px and in Arabic too ----
    for (const [w, l] of [[1280, "en"], [390, "en"], [1280, "ar"], [390, "ar"]] as const) {
      await send("Emulation.setDeviceMetricsOverride", { width: w, height: 900, deviceScaleFactor: 1, mobile: w < 768 });
      const r = await change(l, "7d", "30d");
      const rf = rollingFrames(r.fr);
      const first = rf[0];
      const diffs: string[] = [];
      for (const f of rf) {
        if (JSON.stringify(f.w) !== JSON.stringify(first.w)) diffs.push(`number widths ${first.w} -> ${f.w}`);
        if (JSON.stringify(f.card) !== JSON.stringify(first.card)) diffs.push(`card boxes ${JSON.stringify(first.card)} -> ${JSON.stringify(f.card)}`);
        if (JSON.stringify(f.nb) !== JSON.stringify(first.nb)) diffs.push("neighbours moved");
      }
      check(`${w}px ${l}: while rolling (${rf.length} frames) the numbers' boxes, the cards and everything beside them stay put`, rf.length > 10 && diffs.length === 0, diffs[0] ?? "");
    }
    await send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });

    // ---- rule 6: screen readers get only the final value; reduced motion; a hidden tab ----
    {
      const rf = rollingFrames(base.fr);
      const sr = new Set(rf.map((f) => JSON.stringify(f.sr)));
      check(`screen readers: the sr-only text never changes while rolling and is the final value (${base.fr[base.fr.length - 1].sr.join(" | ")})`, rf.length > 10 && sr.size === 1 && JSON.stringify(rf[0].sr) === JSON.stringify(base.fr[base.fr.length - 1].sr), JSON.stringify([...sr].slice(0, 2)));
      check("screen readers: the rolling digits are aria-hidden on every frame, and there is no live region on the cards", base.fr.every((f) => f.aria.every((a) => a === "true") && f.live === 0));
      check("screen readers: the sr-only text is not the rolling text", rf.some((f) => f.vis[1] !== f.sr[1]) && rf.every((f) => f.sr.every((s) => s.length > 0)));
    }
    {
      await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
      const r = await change("en", "7d", "30d");
      check("reduced motion: the numbers switch instantly (nothing rolls) to the server's final text", r.arrived && r.fr.every((f) => !f.rolling.some(Boolean)) && JSON.stringify(r.after) === JSON.stringify(r.fresh) && JSON.stringify(r.after) !== JSON.stringify(r.before), JSON.stringify([r.before, r.after]));
      await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "no-preference" }] });
    }
    {
      const hide = "Object.defineProperty(document, 'hidden', { get: () => true, configurable: true }); document.dispatchEvent(new Event('visibilitychange')), true";
      const show = "delete document.hidden, document.dispatchEvent(new Event('visibilitychange')), true";
      const r = await change("en", "7d", "30d", async () => { await sleep(150); await ev(hide); await sleep(250); });
      await ev(show);
      check("hidden tab mid-roll: it finishes at once, nothing keeps rolling, the final text is the server's", !(await anyRolling()) && JSON.stringify(r.after) === JSON.stringify(r.fresh) && rollingFrames(r.fr).length > 0 && rollingFrames(r.fr).length < 30, JSON.stringify([r.after, r.fresh, rollingFrames(r.fr).length]));
      await go(url("en", "30d"));
      await ev(hide);
      await ev("window.__rec.reset(), true");
      await ev(`${href("7d")}.click(), true`);
      await waitSearch("range=7d"); await sleep(1100);
      const fr = await frames(); const after = await texts(); const fresh = await freshTexts("en", "7d");
      await ev(show);
      check("a tab that is hidden when the data arrives shows the final value straight away (no roll)", fr.every((f) => !f.rolling.some(Boolean)) && JSON.stringify(after) === JSON.stringify(fresh), JSON.stringify([after, fresh]));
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
  if (BREAK) console.log(`FAILED CHECKS under ROLL_BREAK=${BREAK}:\n${failures.map((f) => `  - ${f}`).join("\n")}`);
  process.exit(failed ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
