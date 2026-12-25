// Landing page in a real browser (landing slice 2, Dec 11): the things the HTTP checks (test-landing.ts) cannot see.
// The installed Edge, headless, driven over its DevTools protocol (temporary profile; only the process this script
// started is stopped). Run against a local production server:
//
//   npx tsx scripts/with-server.ts scripts/test-landing-browser.ts
//
// Checks, in fr, ar and en:
//   - glass: data-glass follows the rule (lib/landing-glass.ts) as the browser reports it; "off" (solid) only under
//     emulated prefers-reduced-transparency (reduced motion alone keeps it);
//   - the hero has ONE heartbeat: the ticket advances on its own; nothing in the hero animates forever (the
//     metronome is still); under reduced motion the ticket starts paused (Play button) and does not change, and
//     Play starts it;
//   - language menu by keyboard: Enter opens it on the current language, Escape closes it and returns focus;
//   - header: data-scrolled flips past the hero; staff link per locale; no horizontal overflow and the Pill bar
//     fits at 360 and 390 px (phone) and 1280 px;
//   - phone dock: shown past the hero, hidden while #demo is on screen;
//   - phone menu (below 768 px): what the bar holds, the list and its order, the jump to each section, the theme
//     switch, every way of closing (X, outside, Esc, Back, a wide screen), no scrolling behind, 320 to 430 px and
//     landscape, screen reader names and state, focus, RTL, reduced motion, and before the script runs.
//     MENU_SHOTS=<folder> also saves screenshots at 390 px.
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const EDGE = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const BASE = process.env.BASE_URL ?? "http://localhost:3100";
const PORT = 9341;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const ORG = "JC PROD"; // lib/brand.ts
type Landing = Record<string, string>;
const MSG = (l: string) => (JSON.parse(readFileSync(join(process.cwd(), "messages", `${l}.json`), "utf8")) as { Landing: Landing }).Landing;

let passed = 0;
let failed = 0;
function check(label: string, ok: boolean, detail = "") {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${detail && !ok ? `  (${detail})` : ""}`);
}

async function browser() {
  const profile = mkdtempSync(join(tmpdir(), "kadence-landing-"));
  const edge = spawn(EDGE, ["--headless=new", "--disable-gpu", "--no-first-run", "--disable-extensions", "--hide-scrollbars", `--user-data-dir=${profile}`, `--remote-debugging-port=${PORT}`, "about:blank"], { stdio: "ignore" });
  let target: { webSocketDebuggerUrl: string } | undefined;
  for (let i = 0; i < 40 && !target; i++) {
    await sleep(250);
    try {
      target = ((await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()) as { type: string; webSocketDebuggerUrl: string }[]).find((t) => t.type === "page");
    } catch {
      /* not up yet */
    }
  }
  if (!target) throw new Error("no DevTools endpoint");
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((res) => ws.addEventListener("open", res));
  let id = 0;
  const pending = new Map<number, (m: { result?: unknown; error?: { message: string } }) => void>();
  const events: ((m: { method: string }) => void)[] = [];
  ws.addEventListener("message", (e) => {
    const m = JSON.parse(String(e.data));
    if (m.id) pending.get(m.id)?.(m);
    else events.forEach((f) => f(m));
  });
  const send = <T>(method: string, params: object = {}) =>
    new Promise<T>((res, rej) => {
      const i = ++id;
      pending.set(i, (m) => (m.error ? rej(new Error(`${method}: ${m.error.message}`)) : res(m.result as T)));
      ws.send(JSON.stringify({ id: i, method, params }));
    });
  await send("Page.enable");
  const evalJs = async <T = unknown>(expression: string) => {
    const r = await send<{ result: { value: T }; exceptionDetails?: { text: string; exception?: { description?: string } } }>("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(`page script: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`);
    return r.result?.value;
  };
  const go = async (path: string) => {
    const loaded = new Promise<void>((res) => {
      const t = setTimeout(res, 30000);
      events.push((m) => {
        if (m.method === "Page.loadEventFired") {
          clearTimeout(t);
          res();
        }
      });
    });
    await send("Page.navigate", { url: BASE + path });
    await loaded;
    await evalJs("document.fonts.ready.then(() => true)");
    await sleep(900);
  };
  const viewport = (width: number, height: number) => send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: width < 768 });
  const media = (reduce: boolean, transparency = false) =>
    send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: reduce ? "reduce" : "no-preference" }, { name: "prefers-reduced-transparency", value: transparency ? "reduce" : "no-preference" }] });
  const key = async (k: "Enter" | "Escape") => {
    const code = k === "Enter" ? 13 : 27;
    await send("Input.dispatchKeyEvent", { type: "keyDown", key: k, code: k, windowsVirtualKeyCode: code, ...(k === "Enter" ? { text: "\r" } : {}) });
    await send("Input.dispatchKeyEvent", { type: "keyUp", key: k, code: k, windowsVirtualKeyCode: code });
    await sleep(250);
  };
  const close = async () => {
    try {
      await send("Browser.close");
    } catch {
      /* already gone */
    }
    ws.close();
    edge.kill();
    await sleep(500);
    try {
      rmSync(profile, { recursive: true, force: true });
    } catch {
      /* */
    }
  };
  // Save-Data: navigator.connection.saveData = true from the next page load on (until saveData(false)).
  let saveDataScript: string | null = null;
  const saveData = async (on: boolean) => {
    if (saveDataScript) await send("Page.removeScriptToEvaluateOnNewDocument", { identifier: saveDataScript });
    saveDataScript = on
      ? (await send<{ identifier: string }>("Page.addScriptToEvaluateOnNewDocument", { source: "Object.defineProperty(navigator, 'connection', { value: { saveData: true }, configurable: true });" })).identifier
      : null;
  };
  // Platform: navigator.platform / userAgentData.platform from the next page load on (until platform(null)).
  let platformScript: string | null = null;
  const platform = async (name: string | null) => {
    if (platformScript) await send("Page.removeScriptToEvaluateOnNewDocument", { identifier: platformScript });
    platformScript = name
      ? (await send<{ identifier: string }>("Page.addScriptToEvaluateOnNewDocument", { source: `Object.defineProperty(navigator, 'platform', { value: '${name}', configurable: true }); Object.defineProperty(navigator, 'userAgentData', { value: { platform: 'macOS' }, configurable: true });` })).identifier
      : null;
  };
  return { send, evalJs, go, viewport, media, key, close, saveData, platform };
}

const TICKET_LABEL = "document.querySelector('#hero .l-ticket')?.getAttribute('aria-label') ?? ''";
const PAUSE_LABEL = "document.querySelector('#hero .l-pause')?.textContent?.trim() ?? ''";
const PAUSE_PRESSED = "document.querySelector('#hero .l-pause')?.getAttribute('aria-pressed') ?? ''";
const GLASS = "document.getElementById('landing').dataset.glass";
// What the rule says for this browser (same inputs as lib/landing-glass.ts glassAllowed: reduced transparency, blur support).
const EXPECTED_GLASS = `(() => { const m = (q) => matchMedia(q).matches;
  const b = CSS.supports("backdrop-filter","blur(1px)") || CSS.supports("-webkit-backdrop-filter","blur(1px)");
  const off = m("(prefers-reduced-transparency: reduce)") || !b;
  return off ? "off" : "on"; })()`;
// The hero's endless motion (owner, Dec 13): the metronome swing and the three floats, transform only, all under
// the one pause/play. Returns the play states and every animated property.
const ENDLESS_IN_HERO = `(() => { const a = document.getAnimations().filter((x) => x.effect?.target && document.getElementById('hero').contains(x.effect.target) && x.effect.getTiming().iterations === Infinity);
  return { n: a.length, names: a.map((x) => x.animationName).sort().join(), states: [...new Set(a.map((x) => x.playState))].join(),
    props: [...new Set(a.flatMap((x) => x.effect.getKeyframes().flatMap((k) => Object.keys(k).filter((p) => !["offset", "easing", "composite", "computedOffset"].includes(p)))))].join() }; })()`;
type Endless = { n: number; names: string; states: string; props: string };

type Browser = Awaited<ReturnType<typeof browser>>;
type Point = { x: number; y: number };
const PHONES = [[320, 640], [360, 740], [390, 844], [430, 932], [667, 375], [568, 320]] as const;

async function phoneMenu(b: Browser, l: "fr" | "ar" | "en") {
  const m = MSG(l);
  const OPEN = "document.getElementById('l-menu').open";
  const centre = (selector: string) => b.evalJs<Point>(`(() => { const r = document.querySelector('${selector}').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  const click = async (at: Point) => {
    for (const type of ["mousePressed", "mouseReleased"]) await b.send("Input.dispatchMouseEvent", { type, x: at.x, y: at.y, button: "left", clickCount: 1 });
    await sleep(350);
  };
  const tap = async (selector: string) => click(await centre(selector));
  const button = () => tap("#l-menu > summary");
  const shown = () => b.evalJs<boolean>("getComputedStyle(document.querySelector('.l-menu-pop')).display !== 'none'");
  const locked = () => b.evalJs<boolean>("getComputedStyle(document.documentElement).overflowY === 'hidden'");
  const marked = () => b.evalJs<boolean>("!!history.state?.landingMenu");
  const focused = () => b.evalJs<string>("(() => { const a = document.activeElement; return a.tagName === 'SUMMARY' ? 'button' : a.getAttribute('href') ?? a.id; })()");
  const visible = (selector: string) => b.evalJs<boolean>(`(() => { const e = document.querySelector('${selector}'); return !!e && e.getBoundingClientRect().width > 1 && getComputedStyle(e).display !== 'none'; })()`);
  const closed = async () => !(await b.evalJs<boolean>(OPEN)) && !(await shown()) && !(await locked()) && !(await marked());

  await b.media(false);
  for (const [w, h] of PHONES) {
    await b.viewport(w, h);
    await b.go(`/${l}`);
    const bar = { brand: await visible(".l-brand"), clock: await visible(".l-h-mid .l-clock"), language: await visible(".l-lang-trigger"), menu: await visible("#l-menu > summary"), staff: await visible(".l-h-right > .l-staff"), theme: await visible(".l-h-right > .theme-switch") };
    const fit = await b.evalJs<boolean>("(() => { const bar = document.querySelector('.l-bar'); return document.documentElement.scrollWidth <= innerWidth && bar.scrollWidth <= bar.clientWidth + 1; })()");
    check(`/${l} ${w}x${h}: the bar is logo, clock, language, menu button (no staff sign-in, no switch), and fits`, bar.brand && bar.clock && bar.language && bar.menu && !bar.staff && !bar.theme && fit, JSON.stringify({ ...bar, fit }));
    await button();
    const pop = await b.evalJs<{ inside: boolean; small: string[]; reach: boolean; bar: number; top: number; dir: string }>(`(() => { const p = document.querySelector('.l-menu-pop'); const r = p.getBoundingClientRect(); const items = [...p.querySelectorAll('a, button')];
      const small = [document.querySelector('#l-menu > summary'), ...items].filter((e) => { const x = e.getBoundingClientRect(); return x.width < 44 || x.height < 44; }).map((e) => e.textContent);
      p.scrollTop = p.scrollHeight; const last = items.at(-1).getBoundingClientRect(); p.scrollTop = 0;
      return { inside: r.left >= 0 && r.right <= innerWidth && r.bottom <= innerHeight, small, reach: last.bottom <= innerHeight, bar: document.querySelector('.l-bar').getBoundingClientRect().bottom, top: r.top, dir: getComputedStyle(p).direction }; })()`);
    check(`/${l} ${w}x${h}: the menu opens just under the bar, on screen, every item reachable and at least 44 px, ${l === "ar" ? "right to left" : "left to right"}`,
      (await shown()) && pop.inside && pop.reach && pop.small.length === 0 && pop.top >= pop.bar && pop.top <= pop.bar + 12 && pop.dir === (l === "ar" ? "rtl" : "ltr"), JSON.stringify(pop));
    await button();
    check(`/${l} ${w}x${h}: the X closes it`, await closed());
  }

  await b.viewport(390, 844);
  await b.go(`/${l}`);
  const axMenu = async () => {
    const { nodes } = await b.send<{ nodes: { role?: { value: string }; name?: { value: string }; properties?: { name: string; value: { value: unknown } }[] }[] }>("Accessibility.getFullAXTree");
    const node = nodes.find((n) => n.name?.value === m.menuLabel && n.properties?.some((p) => p.name === "expanded"));
    return node ? `${node.role?.value}:${node.properties?.find((p) => p.name === "expanded")?.value.value}` : "none";
  };
  const before = await axMenu();
  await button();
  const after = await axMenu();
  check(`/${l}: screen readers get a button named "${m.menuLabel}", collapsed then expanded`, before.endsWith(":false") && after.endsWith(":true"), `${before} -> ${after}`);
  check(`/${l}: opening focuses the first link`, (await focused()) === "#roles", await focused());
  const items = await b.evalJs<string[]>("[...document.querySelector('.l-menu-pop').children].map((e) => e.tagName === 'HR' ? '---' : e.getAttribute('role') === 'switch' ? 'switch:' + e.textContent.trim() : e.textContent.trim())");
  check(`/${l}: the list: Three roles, Live demo, Getting started, Talk to us, separator, Staff sign-in, theme switch`, JSON.stringify(items) === JSON.stringify([m.menuRoles, m.menuDemo, m.menuStart, m.contactTitle, "---", m.staffSignIn, `switch:${m.themeSwitch}`]), items.join(" | "));
  const glass = await b.evalJs<{ list: string; bar: string }>("({ list: getComputedStyle(document.querySelector('.l-menu-pop')).backdropFilter, bar: getComputedStyle(document.querySelector('.l-bar'), '::after').backdropFilter })");
  check(`/${l}: the list is glass like the bar: both blur what is behind them`, glass.list.startsWith("blur(") && glass.bar.startsWith("blur("), JSON.stringify(glass));
  check(`/${l}: the button shows an X while open`, (await b.evalJs<string>("getComputedStyle(document.querySelector('.l-burger > span:nth-child(2)')).opacity")) === "0");
  check(`/${l}: open: the page behind does not scroll`, await locked());
  await b.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: 20, y: 700, deltaX: 0, deltaY: 600 });
  await sleep(400);
  check(`/${l}: open: a scroll gesture outside the menu moves nothing`, (await b.evalJs<number>("scrollY")) === 0);
  await click({ x: 20, y: 800 });
  check(`/${l}: a tap outside closes it (and follows nothing)`, (await closed()) && (await b.evalJs<string>("location.pathname + location.hash")) === `/${l}`);

  await button();
  await b.key("Escape");
  check(`/${l}: Escape closes it and returns focus to the button`, (await closed()) && (await focused()) === "button", await focused());
  await b.key("Enter");
  check(`/${l}: keyboard: Enter on the button opens it`, (await shown()) && (await focused()) === "#roles");
  await b.evalJs("history.back(), true");
  await sleep(500);
  check(`/${l}: Back closes it, and stays on the landing`, (await closed()) && (await b.evalJs<string>("location.pathname")) === `/${l}`);
  await button();
  await tap(".l-lang-trigger");
  check(`/${l}: tapping the language button closes the menu`, await closed());
  await b.go(`/${l}`);
  await button();
  await b.viewport(1280, 860);
  await sleep(500);
  check(`/${l}: the screen becoming wide closes it`, !(await b.evalJs<boolean>(OPEN)) && !(await locked()) && !(await marked()));
  for (const w of [768, 1280]) {
    await b.viewport(w, 860);
    await b.go(`/${l}`);
    check(`/${l} @${w}: computer header: no menu button; staff sign-in and the theme switch in the bar`, !(await visible("#l-menu > summary")) && (await visible(".l-h-right > .l-staff")) && (await visible(".l-h-right > .theme-switch")));
  }

  // Each section: the menu closes, the page scrolls there, the title is below the bar.
  await b.viewport(390, 844);
  for (const [id, heading] of [["roles", "roles-title"], ["demo", "demo-title"], ["start", "start-title"], ["contact", "contact-title"]] as const) {
    await b.go(`/${l}`);
    await button();
    await tap(`.l-menu-pop a[href="#${id}"]`);
    await sleep(2200); // smooth scrolling
    const at = await b.evalJs<{ top: number; bar: number; h: number; hash: string; focus: string }>(`({ top: document.getElementById('${heading}').getBoundingClientRect().top, bar: document.querySelector('.l-bar').getBoundingClientRect().bottom, h: innerHeight, hash: location.hash, focus: document.activeElement.id })`);
    check(`/${l}: "#${id}": the menu closes and its title is on screen below the bar, with the focus on the section`, (await closed()) && at.hash === `#${id}` && at.top >= at.bar && at.top < at.h / 2 && at.focus === id, JSON.stringify(at));
  }

  // The theme switch keeps the menu open; the header's copy follows.
  await b.go(`/${l}`);
  await button();
  const theme = () => b.evalJs<string>("document.documentElement.getAttribute('data-theme') ?? ''");
  const checked = () => b.evalJs<string>("[...document.querySelectorAll('.l-top [role=switch]')].map((e) => e.getAttribute('aria-checked')).join()");
  const startDark = (await checked()) === "true,true";
  await tap(".l-menu-pop [role=switch]");
  const first = { theme: await theme(), switches: await checked(), open: await shown() };
  await tap(".l-menu-pop [role=switch]");
  check(`/${l}: the theme switch changes the theme, the menu stays open, both switches agree`,
    first.open && (await shown()) && first.theme === (startDark ? "light" : "dark") && first.switches === (startDark ? "false,false" : "true,true") && (await theme()) === (startDark ? "dark" : "light") && (await checked()) === (startDark ? "true,true" : "false,false"), JSON.stringify(first));
  await b.evalJs("localStorage.clear(), document.documentElement.removeAttribute('data-theme'), true");

  // Staff sign-in leaves the landing; Back returns to it in one step.
  await b.go(`/${l}`);
  await button();
  await tap(".l-menu-staff");
  await sleep(2500);
  const went = await b.evalJs<string>("location.pathname");
  await b.evalJs("history.back(), true");
  await sleep(2000);
  check(`/${l}: Staff sign-in from the menu opens sign-in; one Back returns to the landing`, went === `/${l}/sign-in` && (await b.evalJs<string>("location.pathname")) === `/${l}` && !(await b.evalJs<boolean>(OPEN)), went);

  // Motion.
  const motion = () => b.evalJs<string>("getComputedStyle(document.querySelector('.l-menu-pop')).animationName + ' ' + getComputedStyle(document.querySelector('.l-burger > span')).transitionDuration");
  await b.go(`/${l}`);
  await button();
  check(`/${l}: a short animation when it opens`, (await motion()).startsWith("l-menu-in 0.18s"), await motion());
  await b.media(true);
  await b.go(`/${l}`);
  await button();
  check(`/${l}: reduced motion: no animation`, (await motion()) === "none 0s" || /^none [0-9.e-]+s/.test(await motion()), await motion());
  await b.media(false);

  // Before the script runs: the same bar in the same place, and the menu still opens.
  const BAR = "JSON.stringify([...document.querySelectorAll('.l-brand, .l-h-mid, .l-lang-trigger, #l-menu > summary, #hero-title')].map((e) => { const r = e.getBoundingClientRect(); return [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)]; }))";
  await b.send("Emulation.setScriptExecutionDisabled", { value: true });
  await b.go(`/${l}`);
  const bare = await b.evalJs<string>(BAR);
  await button();
  check(`/${l}: without JavaScript the menu opens and closes (no scrim, no scroll lock)`, (await shown()) && !(await locked()) && !(await visible(".l-menu-scrim")));
  await button();
  check(`/${l}: without JavaScript: closed again`, !(await shown()));
  await b.send("Emulation.setScriptExecutionDisabled", { value: false });
  await b.go(`/${l}`);
  check(`/${l}: the script changes nothing in place (no jump)`, (await b.evalJs<string>(BAR)) === bare, `${bare} / ${await b.evalJs<string>(BAR)}`);

  const shots = process.env.MENU_SHOTS;
  if (shots) {
    mkdirSync(shots, { recursive: true });
    for (const scheme of ["light", "dark"]) {
      await b.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: scheme }] });
      await b.go(`/${l}`);
      for (const state of ["closed", "open"]) {
        if (state === "open") await button();
        const { data } = await b.send<{ data: string }>("Page.captureScreenshot", { format: "png" });
        writeFileSync(join(shots, `${l}-${scheme}-${state}-390.png`), Buffer.from(data, "base64"));
      }
    }
  }
  await b.media(false);
}

async function main() {
  const b = await browser();
  try {
    for (const l of ["fr", "ar", "en"] as const) {
      // ---- Motion and glass, default preferences ----
      await b.viewport(1280, 860);
      await b.media(false);
      await b.go(`/${l}`);
      check(`/${l}: glass follows the rule for this browser`, (await b.evalJs<string>(GLASS)) === (await b.evalJs<string>(EXPECTED_GLASS)), await b.evalJs<string>(GLASS));
      const t0 = await b.evalJs<string>(TICKET_LABEL);
      await sleep(7000);
      const t1 = await b.evalJs<string>(TICKET_LABEL);
      check(`/${l}: the hero ticket advances on its own`, t0.length > 10 && t1.length > 10 && t0 !== t1, `${t0} -> ${t1}`);
      const on = await b.evalJs<Endless>(ENDLESS_IN_HERO);
      check(`/${l}: the metronome swings and the tablet, phone and ticket float, running, transform only`, on.n === 4 && on.names === "l-float,l-float,l-float,l-swing" && on.states === "running" && on.props === "transform", JSON.stringify(on));
      // Pause stops all of it.
      check(`/${l}: the pause pill is a labelled button ("${(await b.evalJs<string>(PAUSE_LABEL))}"), aria-pressed=false while playing, 44 px, bottom-right of the hero`, (await b.evalJs<string>(PAUSE_LABEL)).length > 4 && (await b.evalJs<string>(PAUSE_PRESSED)) === "false" && (await b.evalJs<boolean>("(() => { const r = document.querySelector('#hero .l-pause').getBoundingClientRect(); const h = document.getElementById('hero').getBoundingClientRect(); return r.height >= 44 && r.bottom <= h.bottom && (document.dir === 'rtl' ? r.left < h.left + h.width / 2 : r.right > h.left + h.width / 2) && r.top > h.top + h.height / 2; })()")));
      await b.evalJs("document.querySelector('#hero .l-pause').click(), true");
      await sleep(300);
      check(`/${l}: paused: aria-pressed=true and the label says Play`, (await b.evalJs<string>(PAUSE_PRESSED)) === "true");
      const p0 = await b.evalJs<string>(TICKET_LABEL);
      check(`/${l}: Pause pauses the swing and the floats too`, (await b.evalJs<Endless>(ENDLESS_IN_HERO)).states === "paused", JSON.stringify(await b.evalJs<Endless>(ENDLESS_IN_HERO)));
      await sleep(6500);
      check(`/${l}: Pause stops the ticket`, (await b.evalJs<string>(TICKET_LABEL)) === p0);
      await b.evalJs("document.querySelector('#hero .l-pause').click(), true");
      await sleep(300);
      check(`/${l}: Play runs the swing and the floats again`, (await b.evalJs<Endless>(ENDLESS_IN_HERO)).states === "running");
      // The header's beat follows the same pause/play.
      const BEAT = "document.querySelector('.l-beat').getAnimations().map((a) => a.playState).join()";
      check(`/${l}: the header beat runs while playing`, (await b.evalJs<string>(BEAT)) === "running");
      // Smooth in-page scrolling (CSS only) with the anchored section clear of the sticky header.
      const SM = await b.evalJs<{ sb: string; mt: number; barBottom: number }>("({ sb: getComputedStyle(document.documentElement).scrollBehavior, mt: parseFloat(getComputedStyle(document.getElementById('contact')).scrollMarginTop), barBottom: document.querySelector('.l-bar').getBoundingClientRect().bottom })");
      check(`/${l}: smooth scrolling is on and #contact keeps a scroll margin below the header`, SM.sb === "smooth" && SM.mt >= SM.barBottom + 8, JSON.stringify(SM));
      await b.evalJs("document.querySelector('.l-hero .l-actions a[href=\"#contact\"]').click(), true");
      await sleep(60);
      const y1 = await b.evalJs<number>("scrollY");
      await sleep(1800);
      const y2 = await b.evalJs<number>("scrollY");
      const top = await b.evalJs<number>("document.getElementById('contact').getBoundingClientRect().top");
      check(`/${l}: the in-page link scrolls gradually and stops below the header`, y2 > 500 && y1 < y2 - 100 && top >= SM.barBottom && top <= SM.mt + 4, `y1=${y1} y2=${y2} top=${top}`);
      await b.evalJs("window.scrollTo({ top: 0, behavior: 'instant' }), true");

      // ---- Reduced transparency: solid. Reduced motion alone keeps the glass (owner, Dec 13). ----
      await b.media(false, true);
      await b.go(`/${l}`);
      check(`/${l}: reduced transparency -> glass off (solid), no backdrop blur on the ticket`, (await b.evalJs<string>(GLASS)) === "off" && (await b.evalJs<string>("getComputedStyle(document.querySelector('#hero .l-ticket')).backdropFilter")) === "none");

      // ---- Reduced motion: glass stays, ticket paused, Play starts it ----
      await b.media(true);
      await b.go(`/${l}`);
      check(`/${l}: reduced motion alone -> glass stays on, with a blurred ticket`, (await b.evalJs<string>(GLASS)) === "on" && (await b.evalJs<string>("getComputedStyle(document.querySelector('#hero .l-ticket')).backdropFilter")) !== "none");
      const r0 = await b.evalJs<string>(TICKET_LABEL);
      const playLabel = await b.evalJs<string>(PAUSE_LABEL);
      await sleep(6500);
      check(`/${l}: reduced motion -> the ticket starts paused and does not change`, (await b.evalJs<string>(TICKET_LABEL)) === r0 && playLabel.length > 3);
      check(`/${l}: reduced motion -> no swing and no float at all`, (await b.evalJs<Endless>(ENDLESS_IN_HERO)).n === 0);
      check(`/${l}: reduced motion -> the Copy swap is instant`, (await b.evalJs<string>("document.querySelector('.l-copy-t-done') ? getComputedStyle(document.querySelector('.l-copy-t-done')).transitionDuration : '0s'")) === "0s");
      check(`/${l}: reduced motion -> no smooth scrolling, no header beat`, (await b.evalJs<string>("getComputedStyle(document.documentElement).scrollBehavior")) === "auto" && (await b.evalJs<number>("document.querySelector('.l-beat').getAnimations().length")) === 0);
      if (l === "fr") {
        // Save-Data: everything starts paused (the ticket, the swing, the floats).
        await b.media(false);
        await b.saveData(true);
        await b.go(`/${l}`);
        const s0 = await b.evalJs<string>(TICKET_LABEL);
        const sd = await b.evalJs<Endless>(ENDLESS_IN_HERO);
        await sleep(4000);
        check(`/${l}: Save-Data -> the ticket, the swing and the floats start paused`, (await b.evalJs<string>(TICKET_LABEL)) === s0 && sd.n === 4 && sd.states === "paused", JSON.stringify(sd));
        await b.saveData(false);
        await b.media(true);
        await b.go(`/${l}`);
      }
      await b.evalJs("document.querySelector('#hero .l-pause').click(), true");
      await sleep(6500);
      check(`/${l}: reduced motion -> Play starts the ticket`, (await b.evalJs<string>(TICKET_LABEL)) !== r0 && (await b.evalJs<string>(PAUSE_LABEL)) !== playLabel);
      await b.media(false);

      // ---- Language menu by keyboard ----
      await b.evalJs("document.querySelector('.l-lang-trigger').focus(), true");
      await b.key("Enter");
      const opened = await b.evalJs<{ cur: string | null; lang: string; expanded: string | null; hidden: boolean }>(
        "({ cur: document.activeElement.getAttribute('aria-current'), lang: document.activeElement.lang, expanded: document.querySelector('.l-lang-trigger').getAttribute('aria-expanded'), hidden: document.querySelector('.l-lang-pop').hidden })",
      );
      check(`/${l}: language menu: Enter opens it with focus on the current language`, opened.cur === "true" && opened.lang === l && opened.expanded === "true" && !opened.hidden, JSON.stringify(opened));
      await b.key("Escape");
      const closed = await b.evalJs<{ onTrigger: boolean; hidden: boolean }>("({ onTrigger: document.activeElement.classList.contains('l-lang-trigger'), hidden: document.querySelector('.l-lang-pop').hidden })");
      check(`/${l}: language menu: Escape closes it and returns focus to the button`, closed.onTrigger && closed.hidden);

      // ---- Contact form: fills a message, opens WhatsApp (or the e-mail app); nothing is sent to the server ----
      await b.evalJs(`window.__opened = []; window.open = (u) => { window.__opened.push(String(u)); return null; }; true`);
      const formState = await b.evalJs<{ has: boolean; enabled: boolean; wa: boolean }>(
        "(() => { const f = document.querySelector('.l-cform'); const btn = f?.querySelector('button[type=submit]'); return { has: !!f, enabled: !!btn && !btn.disabled, wa: !!btn && /wa\\.me|WhatsApp|واتساب/.test(btn.textContent ?? '') }; })()",
      );
      if (formState.has) {
        const m = MSG(l);
        const hello = m.composeHello.replace("{org}", ORG);
        check(`/${l}: contact form: Send is enabled once the page script runs`, formState.enabled);
        const before = await b.evalJs<number>("performance.getEntriesByType('resource').length");
        const NEW_REQ = (from: number) => `performance.getEntriesByType('resource').slice(${from}).map((e) => e.initiatorType + ' ' + new URL(e.name).pathname)`;
        // Empty message -> an inline error (role alert, aria-invalid, focus in the field); WhatsApp does not open.
        await b.evalJs("document.querySelector('.l-cform button[type=submit]').click(), true");
        await sleep(200);
        const emptyState = await b.evalJs<{ opened: number; alert: string; invalid: string | null; focus: boolean }>(
          "({ opened: window.__opened.length, alert: document.querySelector('.l-cform [role=alert]')?.textContent ?? '', invalid: document.querySelector('.l-cform [name=message]').getAttribute('aria-invalid'), focus: document.activeElement === document.querySelector('.l-cform [name=message]') })",
        );
        check(`/${l}: empty message -> inline error in this language, field invalid and focused, nothing opened`, emptyState.opened === 0 && emptyState.alert === m.formMessageRequired && emptyState.invalid === "true" && emptyState.focus, JSON.stringify(emptyState));
        const SET = `((el, v) => { const p = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype; Object.getOwnPropertyDescriptor(p, 'value').set.call(el, v); el.dispatchEvent(new Event('input', { bubbles: true })); })`;
        await b.evalJs(`(() => { const f = document.querySelector('.l-cform'); const set = ${SET}; set(f.querySelector('[name=who]'), 'Salma, Café Zitoun'); set(f.querySelector('[name=message]'), '12 tables, orders on paper.'); return true; })()`);
        await sleep(200);
        check(`/${l}: the inline error goes away once a message is typed`, (await b.evalJs<number>("document.querySelectorAll('.l-cform [role=alert]').length")) === 0);
        // Enter in a field submits it (keyboard).
        await b.evalJs("document.querySelector('.l-cform [name=who]').focus(), true");
        await b.key("Enter");
        // Images may load meanwhile (focusing a field scrolls lazy photos into view); anything else would be a request
        // that could carry the fields (fetch, beacon, navigation...).
        const newReqs = (await b.evalJs<string[]>(NEW_REQ(before))).filter((r) => !r.startsWith("img "));
        const textOf = (u: string) => decodeURIComponent(u.split("?text=")[1] ?? "");
        if (formState.wa) {
          // Only the decoded message is compared or reported, never the URL (it holds the phone number).
          const opened = await b.evalJs<string[]>("window.__opened");
          const ok = opened.length === 1 && opened.every((u) => /^https:\/\/wa\.me\/\d+\?text=/.test(u));
          check(`/${l}: contact form opens wa.me once the message is written (Enter in the name field)`, ok, `${opened.length} opened`);
          const [t1] = opened.map(textOf);
          check(`/${l}: filled fields -> greeting, name and café, message, in this language`, (t1 ?? "").startsWith(`${hello}\n\n`) && ["Salma, Café Zitoun", "12 tables, orders on paper."].every((x) => t1.includes(x)) && !t1.includes(m.composeDefault), t1);
        }
        const mail = await b.evalJs<string>("document.querySelector('.l-email a[href^=\"mailto:\"]')?.getAttribute('href') ?? ''");
        if (mail) check(`/${l}: the e-mail link beside the form carries the same message`, decodeURIComponent(mail.split("&body=")[1] ?? "").includes("Salma") && decodeURIComponent(mail).includes("12 tables"));
        // E-mail address as visible text with a Copy button: "Copied" for 2 s, announced in a polite live region.
        const VIS = "[...document.querySelectorAll('.l-copy-txt > span')].find((s) => getComputedStyle(s).opacity === '1')?.textContent?.trim() ?? ''";
        const keyName = "\u2066Ctrl+C\u2069";
        const manualLabel = m.emailCopyManual.replace("{key}", keyName);
        const manualLive = m.emailCopyManualLive.replace("{key}", keyName);
        const copyLabel = await b.evalJs<string>(`document.querySelector('.l-copy') ? ${VIS} : ''`);
        const w0 = await b.evalJs<number>("document.querySelector('.l-copy').getBoundingClientRect().width");
        if (copyLabel) {
          check(`/${l}: the e-mail address is visible text, next to a Copy button`, (await b.evalJs<string>("document.querySelector('.l-email a[href^=\"mailto:\"]')?.textContent ?? ''")).includes("@") && copyLabel === m.emailCopy);
          await b.evalJs("document.querySelector('.l-email .l-copy').click(), true");
          await sleep(300);
          const copied = await b.evalJs<{ label: string; icon: string; w: number; live: string; role: string | null }>("({ label: [...document.querySelectorAll('.l-copy-txt > span')].find((s) => getComputedStyle(s).opacity === '1')?.textContent?.trim() ?? '', icon: getComputedStyle(document.querySelector('.l-copy-i-done')).opacity, w: document.querySelector('.l-copy').getBoundingClientRect().width, live: document.querySelector('.l-email [role=status]').textContent, role: document.querySelector('.l-email [role=status]').getAttribute('aria-live') })");
          check(`/${l}: Copy swaps to a check and "${m.emailCopied}" with no size change, and announces it (polite live region)`, copied.label === m.emailCopied && copied.icon === "1" && Math.abs(copied.w - w0) < 0.5 && copied.live === m.emailCopiedLive && copied.role === "polite", JSON.stringify(copied));
          await sleep(2000);
          check(`/${l}: "${m.emailCopied}" goes back to "${m.emailCopy}" after 2 s`, (await b.evalJs<string>(VIS)) === m.emailCopy && (await b.evalJs<number>("document.querySelector('.l-copy').getBoundingClientRect().width")) === w0);
          // Both copy routes refused (a page without clipboard permission): the address is selected in the page and the
          // button asks for Ctrl+C, same slot (no size change), same 2 s, polite live region.
          await b.evalJs("Object.defineProperty(navigator, 'clipboard', { value: { writeText: () => Promise.reject(new Error('refused')) }, configurable: true }), document.execCommand = () => false, window.getSelection().removeAllRanges(), true");
          await b.evalJs("document.querySelector('.l-email .l-copy').click(), true");
          await sleep(300);
          const manual = await b.evalJs<{ label: string; w: number; live: string; sel: string; addr: string }>("({ label: [...document.querySelectorAll('.l-copy-txt > span')].find((s) => getComputedStyle(s).opacity === '1')?.textContent?.trim() ?? '', w: document.querySelector('.l-copy').getBoundingClientRect().width, live: document.querySelector('.l-email [role=status]').textContent, sel: window.getSelection().toString(), addr: document.querySelector('.l-email a[href^=\"mailto:\"]').textContent })");
          check(`/${l}: when both copy routes fail the address is selected and the button reads "${manualLabel}" (no size change, announced)`, manual.label === manualLabel && manual.sel === manual.addr && manual.addr.includes("@") && Math.abs(manual.w - w0) < 0.5 && manual.live === manualLive, JSON.stringify({ ...manual, sel: manual.sel.length, addr: manual.addr.length }));
          await sleep(2000);
          check(`/${l}: "${manualLabel}" goes back to "${m.emailCopy}" after 2 s and the address stays selected`, (await b.evalJs<string>(VIS)) === m.emailCopy && (await b.evalJs<string>("window.getSelection().toString()")) === manual.addr);
        }
        check(`/${l}: sending makes no request to the site (images aside)`, newReqs.length === 0, newReqs.join("; "));
        check(`/${l}: the page did not navigate or put the fields in the URL`, (await b.evalJs<string>("location.pathname + location.search")) === `/${l}`);
      } else {
        check(`/${l}: no contact form (no WhatsApp and no e-mail in this build)`, true);
      }

      // ---- Copy fallback on an Apple device: the label says Cmd+C (platform check after hydration; Ctrl+C elsewhere) ----
      if (formState.has) {
        const m = MSG(l);
        await b.platform("MacIntel");
        await b.go(`/${l}`);
        const macLabel = m.emailCopyManual.replace("{key}", "\u2066\u2318C\u2069");
        await b.evalJs("Object.defineProperty(navigator, 'clipboard', { value: { writeText: () => Promise.reject(new Error('refused')) }, configurable: true }), document.execCommand = () => false, true");
        if (await b.evalJs<boolean>("!!document.querySelector('.l-email .l-copy')")) {
          await b.evalJs("document.querySelector('.l-email .l-copy').click(), true");
          await sleep(300);
          const mac = await b.evalJs<{ label: string; live: string }>("({ label: [...document.querySelectorAll('.l-copy-txt > span')].find((s) => getComputedStyle(s).opacity === '1')?.textContent?.trim() ?? '', live: document.querySelector('.l-email [role=status]').textContent })");
          check(`/${l}: on an Apple device the fallback says Cmd+C ("${macLabel}") and announces it`, mac.label === macLabel && mac.live === m.emailCopyManualLive.replace("{key}", "\u2066\u2318C\u2069"), JSON.stringify({ ...mac, seen: await b.evalJs<string>("navigator.platform + '|' + (navigator.userAgentData && navigator.userAgentData.platform)") }));
        }
        await b.platform(null);
        await b.go(`/${l}`);
      }

      // ---- Header and dock across widths ----
      check(`/${l}: staff sign-in goes to /${l}/sign-in`, (await b.evalJs<string>("document.querySelector('.l-staff').getAttribute('href')")) === `/${l}/sign-in`);
      for (const w of [360, 390, 1280]) {
        await b.viewport(w, w < 768 ? 800 : 860);
        await b.go(`/${l}`);
        const fit = await b.evalJs<{ page: number; bar: number; barClient: number; vw: number }>(
          "(() => { const bar = document.querySelector('.l-bar'); return { page: document.documentElement.scrollWidth, vw: innerWidth, bar: bar.scrollWidth, barClient: bar.clientWidth }; })()",
        );
        check(`/${l} @${w}: no horizontal overflow; the Pill bar fits`, fit.page <= fit.vw && fit.bar <= fit.barClient + 1, JSON.stringify(fit));
        const small = await b.evalJs<string[]>(
          "[...document.querySelectorAll('.l-top a, .l-top button')].filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && (r.width < 44 || r.height < 44); }).map((e) => e.className + ' ' + Math.round(e.getBoundingClientRect().width) + 'x' + Math.round(e.getBoundingClientRect().height))",
        );
        check(`/${l} @${w}: header targets are at least 44 px`, small.length === 0, small.join("; "));
        const wrapped = await b.evalJs<string[]>("[...document.querySelectorAll('.l-top a, .l-top button')].filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 50; }).map((e) => e.className + ' ' + Math.round(e.getBoundingClientRect().height))");
        check(`/${l} @${w}: no header control wraps onto two lines`, wrapped.length === 0, wrapped.join("; "));
        const centre = await b.evalJs<{ dx: number; gridCols: string; beat: string }>("(() => { const r = document.querySelector('.l-h-mid .l-clock').getBoundingClientRect(); return { dx: Math.abs((r.left + r.right) / 2 - innerWidth / 2), gridCols: getComputedStyle(document.querySelector('.l-bar')).display, beat: getComputedStyle(document.querySelector('.l-beat')).display }; })()");
        check(`/${l} @${w}: Tempo header: the clock is centred in the bar on desktop, the beat shows only on desktop`, centre.gridCols === "grid" && (w < 768 || centre.dx <= 12) && (w >= 768 ? centre.beat !== "none" : centre.beat === "none"), JSON.stringify(centre));
        check(`/${l} @${w}: over the hero, data-scrolled="0"`, (await b.evalJs<string>("document.getElementById('landing').dataset.scrolled")) === "0");
        await b.evalJs("window.scrollTo({ top: document.getElementById('hero').offsetHeight + 200, behavior: 'instant' }), true");
        await sleep(400);
        check(`/${l} @${w}: past the hero, data-scrolled="1"`, (await b.evalJs<string>("document.getElementById('landing').dataset.scrolled")) === "1");
        const dockShown = await b.evalJs<boolean>("getComputedStyle(document.querySelector('.l-dock')).display !== 'none'");
        check(`/${l} @${w}: phone dock ${w < 768 ? "shown" : "hidden"} past the hero`, dockShown === w < 768);
        if (w < 768) {
          await b.evalJs("document.getElementById('demo').scrollIntoView({ block: 'center', behavior: 'instant' }), true");
          await sleep(400);
          check(`/${l} @${w}: phone dock hidden while #demo is on screen`, !(await b.evalJs<boolean>("getComputedStyle(document.querySelector('.l-dock')).display !== 'none'")));
        }
      }
      await phoneMenu(b, l);
    }
  } finally {
    await b.close();
  }
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exitCode = failed === 0 ? 0 : 1;
}

main().catch((e) => {
  console.error("test-landing-browser crashed", e);
  process.exitCode = 1;
});
