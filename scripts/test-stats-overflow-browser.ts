// Sales charts must never get a vertical scrollbar (Dec 18: a634fd1 made the translated, full-height bars overflow below
// the baseline inside the overflow-x:auto chart scroller). Headless Edge with scrollbars VISIBLE, over DevTools; signs in
// through the real demo-owner button (throwaway session removed in `finally`).
//   npx tsx scripts/with-server.ts scripts/test-stats-overflow-browser.ts      (SHOT_DIR=... saves the check screenshots)
//   - at 1920, 1280 and 390 px, LTR (en) and RTL (ar), dark: scrollHeight <= clientHeight on both chart scrollers, at
//     rest and on EVERY frame of a range change (7d -> 30d and back: the bar count changes);
//   - peak labels and axis labels stay inside the scroller (not cut);
//   - on a phone the chart still scrolls sideways (scrollWidth > clientWidth, scrollLeft can move).
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { prisma } from "../lib/prisma";
import { hashClientIp } from "../lib/throttle";

const EDGE = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const BASE = process.env.BASE_URL ?? "http://localhost:3100";
const SHOTS = process.env.SHOT_DIR;
const PORT = 9411;
const IP = "203.0.113.246";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let passed = 0;
let failed = 0;
function check(label: string, ok: boolean, detail = "") {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${detail && !ok ? `  (${detail})` : ""}`);
}

type Metrics = { sh: number; ch: number; sw: number; cw: number; bar: number }[];
const METRICS = `[...document.querySelectorAll('main .chart-scroll')].map((s) => ({ sh: s.scrollHeight, ch: s.clientHeight, sw: s.scrollWidth, cw: s.clientWidth, bar: s.offsetWidth - s.clientWidth }))`; // bar = thickness of a vertical scrollbar (0 when none)
// every frame: the worst vertical overflow seen on each scroller
const SAMPLER = `(() => { if (window.__ov) return; const o = (window.__ov = { frames: 0, worst: [], reset() { o.frames = 0; o.worst = []; } });
  const tick = () => { o.frames++; [...document.querySelectorAll('main .chart-scroll')].forEach((s, i) => { o.worst[i] = Math.max(o.worst[i] ?? -1e9, s.scrollHeight - s.clientHeight); }); requestAnimationFrame(tick); }; requestAnimationFrame(tick); })()`;

async function main() {
  const profile = mkdtempSync(join(tmpdir(), "kadence-overflow-"));
  if (SHOTS) mkdirSync(SHOTS, { recursive: true });
  const edge = spawn(EDGE, ["--headless=new", "--disable-gpu", "--no-first-run", "--disable-extensions", "--disable-overlay-scrollbar", "--disable-features=OverlayScrollbar,FluentOverlayScrollbar,FluentScrollbar", `--user-data-dir=${profile}`, `--remote-debugging-port=${PORT}`, "about:blank"], { stdio: "ignore" });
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
    await ev("document.fonts.ready.then(() => true)"); await sleep(1200);
  };
  const waitSearch = async (frag: string) => { for (let i = 0; i < 400; i++) { if ((await ev<string>("location.search")).includes(frag)) return true; await sleep(50); } return false; };
  await send("Page.enable"); await send("Runtime.enable"); await send("Network.enable");
  await send("Network.setExtraHTTPHeaders", { headers: { "x-forwarded-for": IP } });
  const tokens: string[] = [];
  const fmt = (m: Metrics) => m.map((x) => `${x.sh}/${x.ch}`).join(" ");
  try {
    await send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
    await go("/en");
    await ev(`(() => { const f = [...document.querySelectorAll('form[action="/api/demo-login"]')].find((x) => x.innerHTML.includes('value="owner"')); f.querySelector('button').click(); })()`);
    await sleep(9000);
    const cookies = (await send<{ cookies: { name: string; value: string }[] }>("Network.getCookies", { urls: [BASE] })).cookies;
    const tok = cookies.find((c) => c.name.endsWith("session_token"))?.value;
    if (tok) tokens.push(decodeURIComponent(tok).split(".")[0]);
    await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "dark" }, { name: "prefers-reduced-motion", value: "no-preference" }] });

    for (const w of [1920, 1280, 390]) for (const l of ["en", "ar"]) {
      const tag = `${w}px ${l === "ar" ? "RTL" : "LTR"}`;
      await send("Emulation.setDeviceMetricsOverride", { width: w, height: 3200, deviceScaleFactor: 1, mobile: w < 768 });
      await go(`/${l}/kitchen/demo/stats?range=7d`);
      const rest = await ev<Metrics>(METRICS);
      check(`${tag}: two chart scrollers on the page`, rest.length === 2, String(rest.length));
      check(`${tag}: at rest no vertical overflow (scrollHeight/clientHeight ${fmt(rest)})`, rest.every((x) => x.sh <= x.ch), fmt(rest));
      check(`${tag}: at rest no vertical scrollbar is drawn (thickness ${rest.map((x) => x.bar).join(" / ")} px)`, rest.every((x) => x.bar === 0), rest.map((x) => x.bar).join("/"));
      // labels inside the scroller
      const labels = await ev<{ cut: number; n: number }>(`(() => { let cut = 0, n = 0; for (const s of document.querySelectorAll('main .chart-scroll')) { const sr = s.getBoundingClientRect(); for (const el of s.querySelectorAll('[data-chart-label]')) { const r = el.getBoundingClientRect(); n++; if (r.top < sr.top - 0.5 || r.bottom > sr.bottom + 0.5) cut++; } } return { cut, n }; })()`);
      check(`${tag}: peak and axis labels are not cut (${labels.n} labels)`, labels.n > 0 && labels.cut === 0, JSON.stringify(labels));
      if (w === 390) {
        // LTR scrolls to positive scrollLeft, RTL to negative from the right edge: try both extremes
        const side = await ev<{ canScroll: boolean; moved: number }[]>(`[...document.querySelectorAll('main .chart-scroll')].map((s) => { s.scrollLeft = 1000; const a = Math.abs(s.scrollLeft); s.scrollLeft = -1000; const b = Math.abs(s.scrollLeft); s.scrollLeft = 0; return { canScroll: s.scrollWidth > s.clientWidth, moved: Math.max(a, b) }; })`);
        check(`${tag}: the charts still scroll sideways on a phone`, side.length === 2 && side.every((x) => x.canScroll && x.moved > 0), JSON.stringify(side));
      }
      if (SHOTS) {
        const clip = await ev<{ x: number; y: number; width: number; height: number }>(`(() => { const r = document.querySelector('main .chart-scroll').closest('section, div.sales-card, .sales-card').getBoundingClientRect(); return { x: r.left, y: r.top + scrollY, width: r.width, height: r.height }; })()`);
        const shot = await send<{ data: string }>("Page.captureScreenshot", { format: "png", clip: { ...clip, scale: 1 } });
        writeFileSync(join(SHOTS, `${w}-${l}-rest.png`), Buffer.from(shot.data, "base64"));
      }
      // a range change that changes the bar count, both ways, every frame sampled
      for (const [from, to] of [["7d", "30d"], ["30d", "7d"]] as const) {
        await go(`/${l}/kitchen/demo/stats?range=${from}`);
        await ev(`(${SAMPLER}), window.__ov.reset(), true`);
        await ev(`document.querySelector('main a.sales-range[href*="range=${to}"]').click(), true`);
        const arrived = await waitSearch(`range=${to}`);
        if (SHOTS && from === "7d") await sleep(120);
        await sleep(SHOTS && from === "7d" ? 250 : 900);
        if (SHOTS && from === "7d") {
          const clip = await ev<{ x: number; y: number; width: number; height: number }>(`(() => { const r = document.querySelector('main .chart-scroll').closest('section, div.sales-card, .sales-card').getBoundingClientRect(); return { x: r.left, y: r.top + scrollY, width: r.width, height: r.height }; })()`);
          const shot = await send<{ data: string }>("Page.captureScreenshot", { format: "png", clip: { ...clip, scale: 1 } });
          writeFileSync(join(SHOTS, `${w}-${l}-during-${from}-${to}.png`), Buffer.from(shot.data, "base64"));
          await sleep(700);
        }
        const o = await ev<{ frames: number; worst: number[] }>("({ frames: window.__ov.frames, worst: window.__ov.worst })");
        check(`${tag}: ${from} -> ${to}: no vertical overflow on any frame (${o.frames} frames, worst scrollHeight-clientHeight ${o.worst.join(" / ")})`, arrived && o.frames > 20 && o.worst.length === 2 && o.worst.every((x) => x <= 0), JSON.stringify(o));
      }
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
