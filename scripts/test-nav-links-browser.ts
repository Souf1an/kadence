// Dashboard links carry the language (Dec 19), in a real browser (headless Edge over DevTools) on throwaway data:
// one click = one page request, no redirect, the right item is current; old URLs without a language still work; the
// QR URLs stay exactly as printed (no language).
//   npx tsx scripts/with-server.ts scripts/test-nav-links-browser.ts
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { getAppUrl } from "../lib/app-url";
import { auth } from "../lib/auth";
import { prisma } from "../lib/prisma";
import { qrSvgPath, tableUrl } from "../lib/qr";
import { createSalesFixture, type SalesFixture } from "./sales-fixture";

const EDGE = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const BASE = process.env.BASE_URL ?? "http://localhost:3100";
const ORIGIN = (process.env.BETTER_AUTH_URL ?? BASE).replace(/\/+$/, "");
// one browser and one client address per language, side by side
const PORT = 9437;
const IPS = ["203.0.113.237", "203.0.113.238", "203.0.113.239"];
const LOCALES = ["en", "fr", "ar"] as const;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let passed = 0;
let failed = 0;
function check(label: string, ok: boolean, detail = "") {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${detail && !ok ? `  (${detail.slice(0, 500)})` : ""}`);
}

type Cookie = { name: string; value: string };
type Sent = { path: string; search: string; redirected: boolean; prefetch: boolean };
type Shared = { fx: SalesFixture; SLUG: string; code: string; kitchenEmail: string; kitchenPassword: string };

async function language(l: (typeof LOCALES)[number], index: number, { fx, SLUG, code, kitchenEmail, kitchenPassword }: Shared) {
  const port = PORT + index;
  const profile = mkdtempSync(join(tmpdir(), "kadence-nav-"));
  const edge = spawn(EDGE, ["--headless=new", "--disable-gpu", "--no-first-run", "--disable-extensions", "--hide-scrollbars", `--user-data-dir=${profile}`, `--remote-debugging-port=${port}`, "about:blank"], { stdio: "ignore" });
  type Target = { type: string; webSocketDebuggerUrl: string };
  let target: Target | undefined;
  for (let i = 0; i < 40 && !target; i++) {
    await sleep(250);
    try { target = ((await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()) as Target[]).find((t) => t.type === "page"); } catch { /* */ }
  }
  if (!target) throw new Error("no DevTools endpoint");
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r) => ws.addEventListener("open", r));
  let id = 0;
  const pending = new Map<number, (m: { result?: unknown; error?: { message: string } }) => void>();
  let sent: Sent[] = [];
  let loads = 0;
  const tracked = new Set<string>(); // page requests seen, so their redirect hops are counted too
  ws.addEventListener("message", (e) => {
    const m = JSON.parse(String(e.data));
    if (m.id) return void pending.get(m.id)?.(m);
    if (m.method === "Page.loadEventFired") loads++;
    if (m.method === "Fetch.requestPaused") {
      const p = m.params as { requestId: string; request: { headers: Record<string, string> } };
      const headers = Object.entries(p.request.headers).filter(([k]) => k.toLowerCase() !== "origin").map(([name, value]) => ({ name, value }));
      return void send("Fetch.continueRequest", { requestId: p.requestId, headers: [...headers, { name: "Origin", value: ORIGIN }] }).catch(() => undefined);
    }
    if (m.method !== "Network.requestWillBeSent") return;
    const { requestId, type, request, redirectResponse } = m.params as { requestId: string; type?: string; request: { url: string; headers: Record<string, string> }; redirectResponse?: unknown };
    const u = new URL(request.url);
    const has = (re: RegExp) => Object.keys(request.headers).some((k) => re.test(k));
    // page requests only: documents and the router's requests (not scripts, styles, images or API calls)
    if (u.origin !== BASE || u.pathname.startsWith("/_next") || u.pathname.startsWith("/api") || !(type === "Document" || has(/^rsc$/i) || tracked.has(requestId))) return;
    tracked.add(requestId);
    sent.push({ path: u.pathname, search: u.search, redirected: !!redirectResponse, prefetch: has(/^next-router-(segment-)?prefetch$/i) });
  });
  const send = <T>(method: string, params: object = {}) => new Promise<T>((res, rej) => { const i = ++id; pending.set(i, (m) => (m.error ? rej(new Error(`${method}: ${m.error.message}`)) : res(m.result as T))); ws.send(JSON.stringify({ id: i, method, params })); });
  const ev = async <T = unknown>(expression: string) => {
    const r = await send<{ result: { value: T }; exceptionDetails?: { text: string } }>("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(`page script: ${r.exceptionDetails.text} in ${expression.slice(0, 160)}`);
    return r.result?.value as T;
  };
  const waitFor = async (expression: string, ms = 20000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (await ev<boolean>(expression).catch(() => false)) return true;
      await sleep(100);
    }
    return false;
  };
  // hydrated: React has attached its props to the element
  const hydrated = (selector: string) => `[...document.querySelectorAll(${JSON.stringify(selector)})].some((e) => Object.keys(e).some((k) => k.startsWith('__reactProps')))`;
  const go = async (path: string) => {
    const n = loads;
    await send("Page.navigate", { url: BASE + path });
    for (let i = 0; i < 600 && loads === n; i++) await sleep(50);
  };
  const size = (width: number) => send("Emulation.setDeviceMetricsOverride", { width, height: 900, deviceScaleFactor: 1, mobile: width < 768 });
  const setCookies = async (cookies: Cookie[]) => {
    await send("Network.clearBrowserCookies");
    for (const c of cookies) await send("Network.setCookie", { name: c.name, value: c.value, url: BASE, path: "/" });
  };
  const unprefixed = (list: Sent[]) => list.filter((r) => !/^\/(en|fr|ar)(\/|$)/.test(r.path));

  await send("Page.enable"); await send("Runtime.enable"); await send("Network.enable");
  await send("Fetch.enable", { patterns: [{ urlPattern: "*/api/auth/*" }] });
  await send("Network.setExtraHTTPHeaders", { headers: { "x-forwarded-for": IPS[index] } });

  try {
    await setCookies(fx.cookies);
    const base = `/kitchen/${SLUG}`;
    const PATHS = { service: "", menu: "/menu", stock: "/inventory", tables: "/tables", team: "/team", sales: "/stats" };
    type Key = keyof typeof PATHS;
    const link = (scope: string, path: string) => `${scope}[href$=${JSON.stringify(base + path)}]`;

    // load `from`, click the one visible link `selector`, and report what the browser asked for
    const click = async (from: string, selector: string, to: string, open?: string) => {
      await go(from);
      if (!(await waitFor(hydrated(selector)))) return { found: false, sent: [] as Sent[], path: "" };
      await sleep(700);
      if (open) { await ev(`document.querySelector(${JSON.stringify(open)}).click(), true`); await sleep(200); }
      sent = [];
      await ev(`[...document.querySelectorAll(${JSON.stringify(selector)})].find((e) => e.getClientRects().length > 0).click(), true`);
      await waitFor(`location.pathname === ${JSON.stringify(to)}`);
      await sleep(1000);
      return { found: true, sent: [...sent], path: await ev<string>("location.pathname") };
    };
    const oneRequest = (label: string, r: { found: boolean; sent: Sent[]; path: string }, to: string) => {
      const pages = r.sent.filter((s) => !s.prefetch);
      const redirects = r.sent.filter((s) => s.redirected).length;
      check(`${label}: 1 page request, no redirect (${pages.length} request, ${redirects} redirects)`,
        r.found && r.path === to && pages.length === 1 && pages[0].path === to && redirects === 0 && unprefixed(r.sent).length === 0, JSON.stringify([r.path, r.sent.slice(0, 5)]));
    };
    // the current item(s) of a nav: hrefs with aria-current="page", language and restaurant removed
    const current = (scope: string) => ev<string[]>(`[...document.querySelectorAll(${JSON.stringify(`${scope} a[aria-current="page"]`)})].map((a) => a.getAttribute('href').split(${JSON.stringify(base)})[1])`);

      // ---- desktop: sidebar, its three card links, Tables <-> Print ----
      await size(1280);
      console.log(`\n== ${l}, 1280 px`);
      for (const k of Object.keys(PATHS) as Key[]) {
        const to = `/${l}${base}${PATHS[k]}`;
        const r = await click(`/${l}${base}${k === "menu" ? "/team" : "/menu"}`, link(".nav-side a", PATHS[k]), to);
        oneRequest(`${l} sidebar ${k}`, r, to);
        const cur = await current(".nav-side");
        check(`${l} sidebar ${k}: it alone is current`, cur.length === 1 && cur[0] === PATHS[k], JSON.stringify(cur));
      }
      const nav = await ev<string[]>("[...document.querySelectorAll('.nav-side a')].map((a) => a.getAttribute('href'))");
      check(`${l}: the owner's sidebar has the six links, in order, all with the language`,
        JSON.stringify(nav) === JSON.stringify(Object.values(PATHS).map((p) => `/${l}${base}${p}`)), JSON.stringify(nav));
      for (const [name, from, path] of [["Open board", "/menu", ""], ["Sales", "", "/stats"], ["Go to stock", "", "/inventory"]] as const) {
        const to = `/${l}${base}${path}`;
        oneRequest(`${l} card "${name}"`, await click(`/${l}${base}${from}`, link(".side-card a", path), to), to);
        const cur = await current(".nav-side");
        check(`${l} card "${name}": the sidebar follows`, cur.length === 1 && cur[0] === path, JSON.stringify(cur));
      }
      for (const [name, from, path] of [["Tables -> Print", "/tables", "/tables/print"], ["Print -> Tables", "/tables/print", "/tables"]] as const) {
        const to = `/${l}${base}${path}`;
        oneRequest(`${l} ${name}`, await click(`/${l}${base}${from}`, link("main a", path), to), to);
        const cur = await current(".nav-side");
        check(`${l} ${name}: Tables stays current`, cur.length === 1 && cur[0] === "/tables", JSON.stringify(cur));
      }

      // ---- phone: the tabs and the More sheet, Tables <-> Print ----
      await size(390);
      console.log(`== ${l}, 390 px`);
      for (const k of ["service", "menu", "stock", "sales", "tables", "team"] as const) {
        const to = `/${l}${base}${PATHS[k]}`;
        const more = k === "tables" || k === "team";
        const r = await click(`/${l}${base}${k === "menu" ? "/team" : "/menu"}`, link(".shell-tabs a", PATHS[k]), to, more ? ".nav-more summary" : undefined);
        oneRequest(`${l} phone ${more ? "More > " : "tab "}${k}`, r, to);
        const cur = await current(".shell-tabs");
        const moreMarked = await ev<boolean>("!!document.querySelector('.nav-more summary[data-current]')");
        check(`${l} phone ${k}: it alone is current${more ? ", and More is marked" : ""}`, cur.length === 1 && cur[0] === PATHS[k] && moreMarked === more, JSON.stringify([cur, moreMarked]));
      }
      for (const [name, from, path] of [["Tables -> Print", "/tables", "/tables/print"], ["Print -> Tables", "/tables/print", "/tables"]] as const) {
        const to = `/${l}${base}${path}`;
        oneRequest(`${l} phone ${name}`, await click(`/${l}${base}${from}`, link("main a", path), to), to);
      }

      // ---- the QR URLs: exactly what was printed before (no language), in the page and in the code itself ----
      await size(1280);
      const printed = tableUrl(getAppUrl().url, SLUG, code);
      const literal = `${getAppUrl().url}/r/${SLUG}/t/${code}`;
      await go(`/${l}${base}/tables/print`);
      await waitFor("!!document.querySelector('.qr-card path')");
      const card = await ev<{ d: string; text: string }>("({ d: document.querySelector('.qr-card path').getAttribute('d'), text: document.querySelector('.qr-card p.break-all').textContent })");
      await go(`/${l}${base}/tables`);
      await waitFor("!!document.querySelector('main li a[target=_blank]')");
      const open = await ev<string>("document.querySelector('main li a[target=_blank]').getAttribute('href')");
      check(`${l}: QR code, printed address and "open" link are <app>/r/<restaurant>/t/<code>, without a language`,
        printed === literal && card.text === literal && open === literal && card.d === qrSvgPath(literal).path, JSON.stringify([card.text, open]));

      // ---- server redirects: anonymous, after sign-in, after sign-out ----
      await setCookies([]);
      for (const p of ["", "/menu", "/inventory", "/tables", "/tables/print", "/team", "/stats"]) {
        sent = [];
        await go(`/${l}${base}${p}`);
        await waitFor(`location.pathname === '/${l}/sign-in'`);
        await sleep(300);
        check(`${l} signed out, ${p || "/"}: sent to /${l}/sign-in without passing by an address lacking the language`,
          (await ev<string>("location.pathname")) === `/${l}/sign-in` && unprefixed(sent).length === 0, JSON.stringify(sent.slice(0, 5)));
      }
      await go(`/${l}/sign-in`);
      await waitFor(hydrated("form.a-form"));
      await ev(`(() => { const set = (q, v) => { const i = document.querySelector(q); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, v); i.dispatchEvent(new Event('input', { bubbles: true })); }; set('#email', ${JSON.stringify(kitchenEmail)}); set('#password', ${JSON.stringify(kitchenPassword)}); return true; })()`);
      sent = [];
      await ev("document.querySelector('form.a-form button[type=submit]').click(), true");
      await waitFor(`location.pathname === '/${l}${base}'`);
      await sleep(1000);
      check(`${l} after sign-in: arrives on the restaurant's board, every address with the language`,
        (await ev<string>("location.pathname")) === `/${l}${base}` && unprefixed(sent).length === 0, JSON.stringify(sent.slice(0, 6)));
      const staffSees = await ev<number>(`document.querySelectorAll('.nav-side, .shell-tabs, .side-card').length`);
      check(`${l}: a KITCHEN member sees no navigation and no sidebar card, as before`, staffSees === 0, String(staffSees));
      await waitFor(hydrated(".shell-bar button"));
      await sleep(500);
      sent = [];
      await ev("[...document.querySelectorAll('.shell-bar button.btn-secondary.btn-sm')].at(-1).click(), true");
      await waitFor(`location.pathname === '/${l}/sign-in'`);
      await sleep(1000);
      const after = sent.filter((s) => !s.prefetch);
      check(`${l} sign-out: straight to /${l}/sign-in (${sent.filter((s) => s.redirected).length} redirects)`,
        (await ev<string>("location.pathname")) === `/${l}/sign-in` && unprefixed(sent).length === 0 && after.every((s) => !s.redirected), JSON.stringify(sent.slice(0, 5)));

      // ---- old addresses without a language still land on the right page, query kept ----
      const owner = fx.cookies.map((c) => `${c.name}=${c.value}`).join("; ");
      const bad: string[] = [];
      const old = ["/kitchen", base, `${base}/menu`, `${base}/inventory`, `${base}/tables`, `${base}/tables/print`, `${base}/team`, `${base}/stats?range=30d`, "/sign-in"];
      for (const p of old) {
        const r = await fetch(BASE + p, { redirect: "manual", headers: { cookie: `${owner}; NEXT_LOCALE=${l}` } });
        const to = new URL(r.headers.get("location") ?? "/", BASE);
        const landed = await fetch(to, { headers: { cookie: `${owner}; NEXT_LOCALE=${l}` } });
        const want = new URL(p, BASE);
        if (r.status !== 307 || to.pathname !== `/${l}${want.pathname}` || to.search !== want.search || landed.status !== 200) bad.push(`${p}: ${r.status} -> ${to.pathname}${to.search} (${landed.status})`);
      }
      check(`${l}: ${old.length} old addresses without a language still redirect to the same page (query kept) and open`, bad.length === 0, bad.join("; "));
      await setCookies(fx.cookies);
  } finally {
    try { await send("Browser.close"); } catch { /* */ }
    ws.close(); spawnSync("taskkill", ["/PID", String(edge.pid), "/T", "/F"], { stdio: "ignore" }); await sleep(800);
    try { rmSync(profile, { recursive: true, force: true }); } catch { /* */ }
  }
}

async function main() {
  let fx: SalesFixture | undefined;
  let restaurantId = "";
  const kitchenEmail = `stats-fx-k-${randomBytes(4).toString("hex")}@example.invalid`;
  const kitchenPassword = randomBytes(18).toString("base64url");
  try {
    fx = await createSalesFixture(BASE, IPS[0]);
    const SLUG = fx.slug;
    restaurantId = (await prisma.restaurant.findUniqueOrThrow({ where: { slug: SLUG }, select: { id: true } })).id;
    // one ingredient that is low, so the "Running low" card (and its link) shows; one KITCHEN member for the role checks
    await prisma.ingredient.create({ data: { restaurantId, name: "Flour", unitKind: "MASS", displayUnit: "KG", lowStockThreshold: BigInt(5_000_000), onHand: BigInt(0) } });
    const signUp = await auth.api.signUpEmail({ body: { name: "Nav Kitchen", email: kitchenEmail, password: kitchenPassword } });
    await prisma.membership.create({ data: { userId: signUp.user.id, restaurantId, role: "KITCHEN" } });
    const table = await prisma.diningTable.findFirstOrThrow({ where: { restaurantId }, select: { code: true } });
    const shared = { fx, SLUG, code: table.code, kitchenEmail, kitchenPassword };
    // each runs to its end even if another stops, so nothing is cleaned up under a running browser
    const runs = await Promise.allSettled(LOCALES.map((l, i) => language(l, i, shared)));
    runs.forEach((r, i) => { if (r.status === "rejected") check(`${LOCALES[i]}: the run finished`, false, String(r.reason)); });
  } finally {
    let extra = 0;
    if (restaurantId) {
      await prisma.ingredient.deleteMany({ where: { restaurantId } });
      await prisma.membership.deleteMany({ where: { restaurantId, role: "KITCHEN" } });
      await prisma.user.deleteMany({ where: { email: kitchenEmail } });
      extra = (await prisma.ingredient.count({ where: { restaurantId } })) + (await prisma.user.count({ where: { email: kitchenEmail } }));
    }
    for (const ip of IPS) await prisma.rateLimit.deleteMany({ where: { key: { startsWith: ip } } });
    const left = fx ? await fx.cleanup() : { restaurants: 0, orders: 0, users: 0, sessions: 0, rateLimitRows: 0 };
    check(`cleanup: zero rows left ${JSON.stringify(left)}`, extra === 0 && Object.values(left).every((n) => n === 0));
    await prisma.$disconnect();
  }
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
