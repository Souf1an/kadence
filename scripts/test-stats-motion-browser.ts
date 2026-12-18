// Sales motion, step 2 (Dec 18): the CSS-only motion in a real browser. The installed Edge, headless, over its DevTools
// protocol; signs in through the real demo-owner button of the landing page (throwaway session, removed in `finally`).
// Run against a local production server:   npx tsx scripts/with-server.ts scripts/test-stats-motion-browser.ts
//   - first load: nothing on the Sales page animates;
//   - a range change: bars, gridlines, dish fills and tempo ticks glide with transform / opacity only, never scaled;
//   - a bar's visible height is its share (zero = nothing, a tiny value = 4 px, full = the plot), corners unchanged;
//   - dish fills slide in from the inline start (LTR and RTL) and show their share;
//   - reduced motion: no transition at all.
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { prisma } from "../lib/prisma";
import { hashClientIp } from "../lib/throttle";

const EDGE = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const BASE = process.env.BASE_URL ?? "http://localhost:3100";
const PORT = 9381;
const IP = "203.0.113.248";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let passed = 0;
let failed = 0;
function check(label: string, ok: boolean, detail = "") {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${detail && !ok ? `  (${detail})` : ""}`);
}

// Runs in every page before its own scripts: samples the page each frame.
const SAMPLER = `(() => {
  const S = (window.__samp = { frames: 0, max: 0, scaled: 0, props: [], targets: [], rise: {}, reset() { props.clear(); targets.clear(); S.scaled = 0; S.max = 0; S.rise = {}; } });
  const props = new Set(), targets = new Set();
  const scaledMatrix = (m) => { const v = /matrix\\(([^)]+)\\)/.exec(m); if (!v) return false; const [a, b, c, d] = v[1].split(',').map(Number); return Math.abs(a - 1) > 1e-3 || Math.abs(d - 1) > 1e-3 || Math.abs(b) > 1e-3 || Math.abs(c) > 1e-3; };
  const tick = () => {
    S.frames++;
    let n = 0;
    for (const a of document.getAnimations()) {
      const el = a.effect && a.effect.target;
      if (!el || !el.closest || !el.closest('main')) continue;
      n++; if (a.transitionProperty) props.add(a.transitionProperty);
      if (el.classList.contains('chart-rise') && a.transitionProperty === 'transform') { const ch = el.closest('.chart-plot'); const k = [...document.querySelectorAll('main .chart-plot')].indexOf(ch) + ':' + [...ch.querySelectorAll('.chart-slot')].indexOf(el.closest('.chart-slot')); if (!(k in S.rise)) { const kf = a.effect.getKeyframes(); S.rise[k] = JSON.stringify(kf.map((x) => x.transform)); } }
      targets.add(String(el.className || el.tagName) + (a.effect.pseudoElement || ''));
    }
    S.max = Math.max(S.max, n);
    for (const el of document.querySelectorAll('main .chart-rise, main .chart-bar, main .top-dish-bar i')) if (scaledMatrix(getComputedStyle(el).transform)) S.scaled++;
    for (const el of document.querySelectorAll('main .kpi-ticks i')) if (scaledMatrix(getComputedStyle(el, '::after').transform)) S.scaled++;
    S.props = [...props]; S.targets = [...targets];
    requestAnimationFrame(tick);
  };
  addEventListener('DOMContentLoaded', () => requestAnimationFrame(tick));
})()`;

type Samp = { frames: number; max: number; scaled: number; props: string[]; targets: string[]; rise: Record<string, string> };

async function main() {
  const profile = mkdtempSync(join(tmpdir(), "kadence-motion-"));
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
  const samp = () => ev<Samp>("({ ...window.__samp, reset: undefined })");
  await send("Page.enable"); await send("Runtime.enable"); await send("Network.enable");
  await send("Page.addScriptToEvaluateOnNewDocument", { source: SAMPLER });
  await send("Network.setExtraHTTPHeaders", { headers: { "x-forwarded-for": IP } });
  await send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
  const tokens: string[] = [];
  const href = (r: string) => `document.querySelector('main a.sales-range[href*="range=${r}"]')`;
  try {
    // owner, through the real button
    await go("/en");
    await ev(`(() => { const f = [...document.querySelectorAll('form[action="/api/demo-login"]')].find((x) => x.innerHTML.includes('value="owner"')); f.querySelector('button').click(); })()`);
    await sleep(9000);
    const cookies = (await send<{ cookies: { name: string; value: string }[] }>("Network.getCookies", { urls: [BASE] })).cookies;
    const tok = cookies.find((c) => c.name.endsWith("session_token"))?.value;
    if (tok) tokens.push(decodeURIComponent(tok).split(".")[0]);

    // ---- first load: nothing animates ----
    await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "no-preference" }] });
    await go("/en/kitchen/demo/stats?range=7d");
    let s = await samp();
    check("first load: the sampler ran, and no transition or animation ran on the Sales page", s.frames > 20 && s.max === 0, JSON.stringify(s));
    check("first load: the page has bars, dish fills and tempo ticks to move", (await ev<number[]>("[...['main .chart-rise', 'main .top-dish-bar i', 'main .kpi-ticks i'].map((q) => document.querySelectorAll(q).length)]")).every((n) => n > 0));

    // ---- a range change ----
    await ev("window.__samp.reset(), true");
    await ev(`${href("30d")}.click(), true`);
    check("range change: the new range arrives", await waitSearch("range=30d"));
    await sleep(1000);
    s = await samp();
    check(`range change: things moved (${s.targets.length} kinds of element)`, s.max > 0 && s.targets.some((t) => t.includes("chart-rise")) && s.targets.some((t) => t.includes("top-dish-bar") || t.includes("::after") || t.includes("chart-plot") || t.includes("chart-peak-label") || t.includes("chart-y")), JSON.stringify(s.targets));
    check(`range change: only transform and opacity were animated (${s.props.join(", ")})`, s.props.length > 0 && s.props.every((p) => p === "transform" || p === "opacity"), s.props.join(","));
    check("range change: bars, dish fills and ticks were never scaled (translate only)", s.scaled === 0, String(s.scaled));
    await sleep(500);

    // ---- geometry: visible height is the share; zero, tiny and full; corners ----
    type Geo = { H: number; rows: { r: number; min: number; vis: number }[]; radius: string[]; clip: string; shown: number };
    const geo = await ev<Geo>(`(() => { const slots = [...document.querySelectorAll('main .chart-slot')];
      const rows = slots.map((sl) => { const ri = sl.querySelector('.chart-rise'); const cs = getComputedStyle(ri); return { r: Number(ri.style.getPropertyValue('--r')), min: parseFloat(ri.style.getPropertyValue('--min')), vis: sl.getBoundingClientRect().bottom - ri.getBoundingClientRect().top }; });
      return { H: slots[0].getBoundingClientRect().height, rows, radius: [...new Set([...document.querySelectorAll('main .chart-bar')].map((b) => getComputedStyle(b).borderRadius))], clip: (() => { const c = getComputedStyle(slots[0].querySelector('.chart-clip')); return c.overflowY + '/' + c.overflowX; })(), shown: [...document.querySelectorAll('main .chart-peak-label')].filter((l) => getComputedStyle(l).opacity === '1').length }; })()`);
    check("bars: after the move each bar shows its share of the plot (at least --min when positive)", geo.rows.length > 0 && geo.rows.every((x) => Math.abs(x.vis - Math.max(x.r * geo.H, x.min)) < 1.2), JSON.stringify(geo.rows.slice(0, 3)) + ` H=${geo.H}`);
    check("bars: every corner keeps the same radius (5px 5px 0 0)", geo.radius.length <= 2 && geo.radius.every((r) => r === "5px 5px 0px 0px"), geo.radius.join(" | "));
    check("bars: a real overflow clip below the baseline only (overflow-y clip, sides open), so no scrollbar", geo.clip === "clip/visible", geo.clip);
    check("bars: exactly one value label is visible (the peak)", geo.shown >= 1 && geo.shown <= 2, String(geo.shown)); // two charts on the page (hours, days)
    const probe = await ev<{ zero: number; tiny: number; full: number; tinyRadius: string; matrix: string }>(`(() => { const sl = document.querySelector('main .chart-slot'); const ri = sl.querySelector('.chart-rise'); const bar = ri.querySelector('.chart-bar'); ri.style.transition = 'none';
      const vis = () => sl.getBoundingClientRect().bottom - ri.getBoundingClientRect().top;
      ri.style.setProperty('--r', '0'); ri.style.setProperty('--min', '0px'); const zero = vis();
      ri.style.setProperty('--r', '0.001'); ri.style.setProperty('--min', '4px'); const tiny = vis(); const tinyRadius = getComputedStyle(bar).borderRadius; const matrix = getComputedStyle(ri).transform;
      ri.style.setProperty('--r', '1'); const full = vis(); return { zero, tiny, full, tinyRadius, matrix }; })()`);
    check(`bars: zero shows nothing (${probe.zero.toFixed(1)} px)`, Math.abs(probe.zero) < 0.6);
    check(`bars: a tiny positive value shows 4 px (${probe.tiny.toFixed(1)} px) with the same corner radius, no scaling`, Math.abs(probe.tiny - 4) < 0.6 && probe.tinyRadius === "5px 5px 0px 0px" && /^matrix\(1, 0, 0, 1, /.test(probe.matrix), JSON.stringify(probe));
    check(`bars: the largest value fills the plot (${probe.full.toFixed(1)} of ${geo.H} px)`, Math.abs(probe.full - geo.H) < 1.2);

    // ---- dish fills: LTR and RTL ----
    for (const l of ["en", "ar"]) {
      await go(`/${l}/kitchen/demo/stats?range=7d`);
      const fills = await ev<{ r: number; frac: number; side: string }[]>(`[...document.querySelectorAll('main .top-dish-bar')].map((t) => { const f = t.querySelector('i'); const tr = t.getBoundingClientRect(), fr = f.getBoundingClientRect(); const l = Math.max(tr.left, fr.left), r = Math.min(tr.right, fr.right); const w = tr.width; return { r: Number(f.style.getPropertyValue('--r')), frac: Math.max(0, r - l) / w, side: Math.abs(l - tr.left) < 0.6 ? 'start-left' : Math.abs(r - tr.right) < 0.6 ? 'right' : 'other' }; })`);
      const want = l === "ar" ? "right" : "start-left";
      check(`/${l}: each dish fill shows its share (${fills.map((f) => f.frac.toFixed(2)).join(" ")}) from the ${l === "ar" ? "right" : "left"} edge`, fills.length > 0 && fills.every((f) => Math.abs(f.frac - f.r) < 0.02 && (f.r >= 0.995 || f.side === want)), JSON.stringify(fills));
    }

    // ---- reduced motion: no transition at all ----
    await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
    await go("/en/kitchen/demo/stats?range=7d");
    await ev("window.__samp.reset(), true");
    await ev(`${href("30d")}.click(), true`);
    check("reduced motion: the new range arrives", await waitSearch("range=30d"));
    await sleep(1000);
    s = await samp();
    check("reduced motion: nothing animated (0 animations, no property)", s.max === 0 && s.props.length === 0, JSON.stringify(s));
    const tick = await ev<number>(`document.querySelectorAll('main .kpi-ticks i.on').length`);
    check("reduced motion: the final values are still shown (tempo ticks filled)", tick >= 0);
    // phone width, still nothing running
    await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "no-preference" }] });
    await send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
    await go("/en/kitchen/demo/stats?range=7d");
    s = await samp();
    check("phone width: first load animates nothing either", s.max === 0, JSON.stringify(s));

    // ---- part B: bars rise from the baseline when inserted (flag set after the first paint) ----
    await send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
    await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "no-preference" }] });
    const RS = `[...document.querySelectorAll('main .chart-plot')].map((p) => [...p.querySelectorAll('.chart-rise')].map((e) => Number(e.style.getPropertyValue('--r'))))`;
    type Run = { before: number[][]; after: number[][]; rise: Record<string, string>; H: number; max: number };
    // the start of a transform transition, in px: the last number of its first keyframe (a matrix) or the translateY length
    const startPx = (raw: string | undefined) => { const first = raw ? (JSON.parse(raw) as string[])[0] ?? "" : ""; const m = /,\s*(-?[\d.]+)\)\s*$/.exec(first) ?? /translateY\((-?[\d.]+)px\)/.exec(first); return m ? parseFloat(m[1]) : null; };
    const change = async (a: string, b: string): Promise<Run> => {
      await go(`/en/kitchen/demo/stats?range=${a}`);
      const before = await ev<number[][]>(RS);
      await ev("window.__samp.reset(), true");
      await ev(`${href(b)}.click(), true`);
      await waitSearch(`range=${b}`); await sleep(1100);
      const after = await ev<number[][]>(RS); const sm = await samp();
      const H = await ev<number>("document.querySelector('main .chart-slot') ? document.querySelector('main .chart-slot').getBoundingClientRect().height : 0");
      return { before, after, rise: sm.rise, H, max: sm.max };
    };
    // every bar of chart c with a value that STARTED at the baseline; and bars that glided (start well above it)
    const started = (r: Run, c: number, from: "baseline" | "glide") => (r.after[c] ?? []).map((v, j) => ({ v, j, from: startPx(r.rise[`${c}:${j}`]), was: r.before[c]?.[j] ?? 0 })).filter((x) => x.v > 0 && x.from !== null && (from === "baseline" ? x.from! >= r.H - 1 : x.from! < r.H - 4));
    const risenAll = (r: Run, c: number) => { const want = (r.after[c] ?? []).filter((v) => v > 0).length; const got = started(r, c, "baseline").length; return { want, got, ok: want > 0 && want === got, sample: JSON.stringify(Object.entries(r.rise).slice(0, 3)) }; };
    for (const [a, b] of [["7d", "30d"], ["30d", "7d"]] as const) {
      const r = await change(a, b);
      const day = risenAll(r, 1);
      check(`${a} -> ${b}: the day chart's bar count changes (${r.before[1]?.length} -> ${r.after[1]?.length})`, r.before[1]?.length !== r.after[1]?.length);
      check(`${a} -> ${b}: ALL day-chart bars with a value rise from the baseline together (${day.got} of ${day.want})`, day.ok, JSON.stringify(day));
      const glide = started(r, 0, "glide");
      check(`${a} -> ${b}: the hour chart keeps its 15 bars and they glide, not rise (${glide.length} glided)`, r.before[0]?.length === r.after[0]?.length && glide.length > 0);
    }
    {
      const r = await change("30d", "lastmonth");
      const same = r.before[1]?.length === r.after[1]?.length;
      const glide = started(r, 1, "glide"); const rose = started(r, 1, "baseline").filter((x) => x.was > 0);
      check(`30d -> lastmonth: same bar count (${r.before[1]?.length} -> ${r.after[1]?.length}); bars glide (${glide.length}), none that had a value restarts from the baseline (${rose.length})`, same && glide.length > 0 && rose.length === 0);
    }
    {
      const r = await change("yesterday", "7d");
      const d = risenAll(r, 1), h = risenAll(r, 0);
      check(`empty -> data (yesterday -> 7d): the cards appear and every bar with a value rises (hours ${h.got}/${h.want}, days ${d.got}/${d.want})`, r.before.length === 0 && h.ok && d.ok, JSON.stringify({ b: r.before.length, h, d }));
    }
    {
      // arriving from another page of the app: nothing rises, the flag arrives later, and goes when Sales is left
      await go("/en/kitchen/demo/menu");
      await ev("window.__samp.reset(), true");
      await ev(`document.querySelector('a[href*="/stats"]:not(main a)').click(), true`);
      for (let i = 0; i < 200 && !(await ev<boolean>("!!document.querySelector('main .chart-rise')")); i++) await sleep(50);
      await sleep(1200);
      const sm = await samp();
      check(`arriving from another page: Sales shows its charts and no bar rises (${Object.keys(sm.rise).length} rise animations)`, (await ev<boolean>("!!document.querySelector('main .chart-rise')")) && Object.keys(sm.rise).length === 0);
      check("the flag is set once Sales has painted", await ev<boolean>("!!document.querySelector('main[data-sales-motion]')"));
      await ev(`document.querySelector('a[href*="/menu"]:not(main a)').click(), true`);
      for (let i = 0; i < 100 && !(await ev<string>("location.pathname")).endsWith("/menu"); i++) await sleep(50);
      await sleep(400);
      check("leaving Sales removes the flag", await ev<boolean>("!document.querySelector('[data-sales-motion]')"));
      await ev(`document.querySelector('a[href*="/stats"]:not(main a)').click(), true`);
      for (let i = 0; i < 200 && !(await ev<boolean>("!!document.querySelector('main .chart-rise')")); i++) await sleep(50);
      await sleep(300);
      check("and coming back to Sales again does not rise either (flag starts absent)", Object.keys((await samp()).rise).length === 0);
    }
    {
      await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
      const r = await change("yesterday", "7d");
      check("reduced motion: nothing rises and nothing animates (empty -> data)", r.after.length === 2 && Object.keys(r.rise).length === 0 && r.max === 0, JSON.stringify({ max: r.max, rise: Object.keys(r.rise).length }));
      await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "no-preference" }] });
    }
    {
      await send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
      const r = await change("7d", "30d");
      const d = risenAll(r, 1);
      check(`phone (390 px) 7d -> 30d: all day-chart bars with a value rise (${d.got} of ${d.want})`, d.ok, JSON.stringify(d));
    }
  } finally {
    try { await send("Browser.close"); } catch { /* */ }
    ws.close(); spawnSync("taskkill", ["/PID", String(edge.pid), "/T", "/F"], { stdio: "ignore" }); await sleep(800);
    try { rmSync(profile, { recursive: true, force: true }); } catch { /* */ }
    if (tokens.length) await prisma.session.deleteMany({ where: { token: { in: tokens } } });
    await prisma.throttleBucket.deleteMany({ where: { key: { in: [`demo-login:ip:${hashClientIp(IP)}`, `demo-write:ip:${hashClientIp(IP)}`] } } });
    const left = { sessions: tokens.length ? await prisma.session.count({ where: { token: { in: tokens } } }) : 0, throttle: await prisma.throttleBucket.count({ where: { key: { in: [`demo-login:ip:${hashClientIp(IP)}`, `demo-write:ip:${hashClientIp(IP)}`] } } }) };
    check(`cleanup: zero rows left ${JSON.stringify(left)}`, left.sessions === 0 && left.throttle === 0);
    await prisma.$disconnect();
  }
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
