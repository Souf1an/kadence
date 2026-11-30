// The one-click demo flows in a REAL browser with JavaScript on, through the demo write hook (step 18):
// Edge headless driven over its DevTools protocol (no dependency; temporary profile; only the processes
// this script started are killed), against a local production server (scripts/with-server.ts) and the
// dev database's demo restaurant (slug "demo"). Two runs, each:
//   1. demo login as owner through the landing page's real button;
//   2. create a category and a dish through the real forms (JavaScript on: the action POSTs carry
//      next-action; the page shows the new rows without a reload);
//   3. an order for that new dish (placed as a customer), advanced on the kitchen board through its real
//      button. The new dish has no recipe, so starting it deducts no stock: the demo's ledger is untouched.
// Throwaway rows (unique name prefix), the run's order, the demo session and the test client's throttle
// row are deleted in `finally` with proof. Needs the installed Edge.
//   npx tsx scripts/with-server.ts scripts/test-demo-browser.ts
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomBytes } from "node:crypto";
import { prisma } from "../lib/prisma";
import { hashClientIp } from "../lib/throttle";
import { placeOrder } from "../lib/place-order";
import { DEMO_CONFIG } from "../lib/demo-config";
import { verifyInventory } from "../lib/inventory-integrity";
import { noteServerLog, reportSuiteError, suiteExitCode } from "./test-report";

const EDGE = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const BASE = process.env.BASE_URL!;
const PORT = 9341;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let checks = 0;
let fails = 0;
const check = (label: string, ok: boolean, detail = "") => { checks++; if (!ok) fails++; console.log(`${ok ? "PASS" : "FAIL"}  ${label}${!ok && detail ? `  (${detail})` : ""}`); noteServerLog(label); };
function edgePids(): number[] {
  const r = spawnSync("powershell", ["-NoProfile", "-Command",
    `Get-CimInstance Win32_Process -Filter "name='msedge.exe'" | Where-Object { $_.CommandLine -like '*kadence-edge-*' } | ForEach-Object { $_.ProcessId }`], { encoding: "utf8" });
  return r.stdout.split(/\s+/).filter(Boolean).map(Number);
}

async function oneRun(run: number, demoId: string) {
  console.log(`\n== Run ${run}`);
  const IP = `203.0.113.${240 + run}`;
  const PREFIX = `Browser${randomBytes(3).toString("hex")}`;
  const profile = mkdtempSync(join(tmpdir(), "kadence-edge-"));
  const sessionTokens: string[] = [];
  const orderIds: string[] = [];
  const edge = spawn(EDGE, ["--headless=new", "--disable-gpu", "--no-first-run", "--disable-extensions", `--user-data-dir=${profile}`, `--remote-debugging-port=${PORT}`, "about:blank"], { stdio: "ignore" });
  try {
    let target: { webSocketDebuggerUrl: string } | undefined;
    for (let i = 0; i < 40 && !target; i++) {
      await sleep(250);
      try { target = ((await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()) as { type: string; webSocketDebuggerUrl: string }[]).find((t) => t.type === "page"); } catch { /* not up yet */ }
    }
    if (!target) throw new Error("no DevTools endpoint");
    const ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((res) => ws.addEventListener("open", res));
    let id = 0;
    const pending = new Map<number, (v: { result?: unknown }) => void>();
    const events: ((m: { method: string; params: Record<string, unknown> }) => void)[] = [];
    ws.addEventListener("message", (e) => { const m = JSON.parse(String(e.data)); if (m.id) pending.get(m.id)?.(m); else events.forEach((f) => f(m)); });
    const send = <T>(method: string, params: object = {}) => new Promise<T>((res) => { const i = ++id; pending.set(i, (m) => res(m.result as T)); ws.send(JSON.stringify({ id: i, method, params })); });
    const posts: { url: string; nextAction: boolean; status?: number; requestId: string }[] = [];
    events.push((m) => {
      if (m.method === "Network.requestWillBeSent") {
        const req = m.params.request as { url: string; method: string; headers: Record<string, string> };
        if (req.method !== "POST") return;
        const h = Object.fromEntries(Object.entries(req.headers).map(([k, v]) => [k.toLowerCase(), v]));
        posts.push({ url: new URL(req.url).pathname, nextAction: !!h["next-action"], requestId: String(m.params.requestId) });
      } else if (m.method === "Network.responseReceived") {
        const p = posts.find((x) => x.requestId === String(m.params.requestId));
        if (p && p.status === undefined) p.status = (m.params.response as { status: number }).status;
      }
    });
    const loaded = () => new Promise<void>((res) => { const t = setTimeout(res, 30000); events.push((m) => { if (m.method === "Page.loadEventFired") { clearTimeout(t); res(); } }); });
    const evalJs = async (expression: string) => (await send<{ result: { value: unknown } }>("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true })).result?.value;
    const go = async (url: string) => { const l = loaded(); await send("Page.navigate", { url }); await l; await sleep(2500); };
    await send("Page.enable");
    await send("Runtime.enable");
    await send("Network.enable");
    await send("DOM.enable");
    await send("Network.setExtraHTTPHeaders", { headers: { "x-forwarded-for": IP } }); // the throttle's client = a known test key
    const doc = async () => (await send<{ root: { nodeId: number } }>("DOM.getDocument", { depth: -1 })).root.nodeId;
    const qsa = async (sel: string) => (await send<{ nodeIds: number[] }>("DOM.querySelectorAll", { nodeId: await doc(), selector: sel })).nodeIds ?? [];
    const html = async (nodeId: number) => (await send<{ outerHTML: string }>("DOM.getOuterHTML", { nodeId })).outerHTML;
    const within = async (nodeId: number, sel: string) => (await send<{ nodeId: number }>("DOM.querySelector", { nodeId, selector: sel })).nodeId;
    const clickAt = async (x: number, y: number) => { for (const type of ["mousePressed", "mouseReleased"]) await send("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: 1 }); };
    const click = async (nodeId: number) => {
      if (!nodeId) throw new Error("click: element not found");
      await send("DOM.scrollIntoViewIfNeeded", { nodeId });
      const c = (await send<{ model: { content: number[] } }>("DOM.getBoxModel", { nodeId })).model.content;
      await clickAt((c[0] + c[4]) / 2, (c[1] + c[5]) / 2);
    };
    const typeInto = async (nodeId: number, text: string) => {
      await send("DOM.focus", { nodeId });
      await send("Input.dispatchKeyEvent", { type: "keyDown", key: "a", code: "KeyA", modifiers: 2 });
      await send("Input.dispatchKeyEvent", { type: "keyUp", key: "a", code: "KeyA", modifiers: 2 });
      await send("Input.insertText", { text });
    };
    const waitFor = async (fn: () => Promise<boolean>, ms: number) => { const end = Date.now() + ms; while (Date.now() < end) { if (await fn()) return true; await sleep(200); } return false; };
    const createForm = async (kind: "category" | "dish") => {
      for (const f of await qsa("form")) {
        const h = await html(f);
        if (!/\[&quot;demo&quot;,null,null\]/.test(h)) continue;
        if (kind === "category" && /name="tr_en"/.test(h) && !/name="price"/.test(h)) return f;
        if (kind === "dish" && /name="price"/.test(h)) return f;
      }
      return 0;
    };

    // 1) Demo login as owner through the real landing button.
    await go(`${BASE}/en`);
    const demoForms: number[] = [];
    for (const f of await qsa('form[action="/api/demo-login"]')) if (/value="owner"/.test(await html(f))) demoForms.push(f);
    const l1 = loaded();
    await click(await within(demoForms[0], "button"));
    await l1; await sleep(2500);
    const after = String(await evalJs("location.pathname"));
    check(`run ${run}: demo login through the real owner button -> ${after}`, after === "/en/kitchen/demo/stats");
    const cookies = (await send<{ cookies: { name: string; value: string }[] }>("Network.getCookies", { urls: [BASE] })).cookies;
    const tok = cookies.find((c) => c.name.endsWith("session_token"))?.value;
    if (tok) sessionTokens.push(decodeURIComponent(tok).split(".")[0]);

    // 2) Create a category and a dish through the real forms.
    await go(`${BASE}/en/kitchen/demo/menu`);
    const catName = `${PREFIX} category`;
    const cf = await createForm("category");
    await typeInto(await within(cf, 'input[name="name"]'), catName);
    await click(await within(cf, 'button[type="submit"], button:not([type])'));
    const catOk = await waitFor(async () => (await prisma.category.count({ where: { restaurantId: demoId, name: catName } })) === 1, 15_000)
      && await waitFor(async () => Boolean(await evalJs(`document.body.textContent.includes(${JSON.stringify(catName)})`)), 15_000);
    check(`run ${run}: category created through the real form and shown without a reload`, catOk);
    const dishName = `${PREFIX} dish`;
    let df = 0;
    for (const d of await qsa("details")) {
      const inner = await within(d, "form");
      if (!inner) continue;
      const fh = await html(inner);
      if (!(/name="price"/.test(fh) && /\[&quot;demo&quot;,null,null\]/.test(fh))) continue;
      const open = (await send<{ node: { attributes?: string[] } }>("DOM.describeNode", { nodeId: d })).node.attributes?.includes("open");
      if (!open) { await click(await within(d, "summary")); await sleep(400); }
      df = inner;
      break;
    }
    await typeInto(await within(df, 'input[name="name"]'), dishName);
    await typeInto(await within(df, 'input[name="price"]'), "12");
    await click(await within(df, 'button[type="submit"], button:not([type])'));
    const dishOk = await waitFor(async () => (await prisma.menuItem.count({ where: { restaurantId: demoId, name: dishName } })) === 1, 15_000)
      && await waitFor(async () => Boolean(await evalJs(`document.body.textContent.includes(${JSON.stringify(dishName)})`)), 15_000);
    check(`run ${run}: dish created through the real form and shown without a reload`, dishOk);

    // 3) A customer order for that dish, advanced on the board through its real button.
    const dish = await prisma.menuItem.findFirstOrThrow({ where: { restaurantId: demoId, name: dishName }, select: { id: true } });
    const placed = await placeOrder({ slug: "demo", tableCode: DEMO_CONFIG.table1Code, items: [{ id: dish.id, quantity: 1 }] });
    if (placed.ok) orderIds.push(placed.orderId);
    check(`run ${run}: an order for the new dish placed as a customer`, placed.ok, placed.ok ? "" : placed.error);
    await go(`${BASE}/en/kitchen/demo`);
    // The button inside the order card that lists the new dish (rect read through the DOM, then a real click).
    const rect = await evalJs(`(() => {
      const b = [...document.querySelectorAll("button")].find((x) => { const card = x.closest("li, article, section"); return card && card.textContent.includes(${JSON.stringify(dishName)}); });
      if (!b) return null; b.scrollIntoView({ block: "center" }); const r = b.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    })()`) as { x: number; y: number } | null;
    check(`run ${run}: the board shows the order's advance button`, !!rect);
    if (rect && placed.ok) {
      await clickAt(rect.x, rect.y);
      const moved = await waitFor(async () => (await prisma.order.findUnique({ where: { id: placed.orderId }, select: { status: true } }))?.status === "PREPARING", 15_000);
      check(`run ${run}: the order advanced to PREPARING through the real button`, moved);
    }
    const actionPosts = posts.filter((p) => p.url.startsWith("/en/kitchen/demo"));
    check(`run ${run}: ${actionPosts.length} action POSTs from the browser, every one with next-action and answered 200 (${actionPosts.map((p) => p.status).join(",")})`,
      actionPosts.length >= 3 && actionPosts.every((p) => p.nextAction && p.status === 200));
  } finally {
    spawnSync("taskkill", ["/PID", String(edge.pid), "/T", "/F"], { stdio: "ignore" });
    await sleep(500);
    for (const pid of edgePids()) spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore" });
    await sleep(500);
    check(`run ${run}: no Edge process from this run remains`, edgePids().length === 0);
    try { rmSync(profile, { recursive: true, force: true }); } catch { /* */ }
    await prisma.order.deleteMany({ where: { id: { in: orderIds } } });
    await prisma.menuItem.deleteMany({ where: { restaurantId: demoId, name: { startsWith: PREFIX } } });
    await prisma.category.deleteMany({ where: { restaurantId: demoId, name: { startsWith: PREFIX } } });
    if (sessionTokens.length) await prisma.session.deleteMany({ where: { token: { in: sessionTokens } } });
    await prisma.throttleBucket.deleteMany({ where: { key: { in: [`demo-login:ip:${hashClientIp(IP)}`, `demo-write:ip:${hashClientIp(IP)}`] } } });
    const left = {
      orders: await prisma.order.count({ where: { id: { in: orderIds } } }),
      rows: await prisma.menuItem.count({ where: { restaurantId: demoId, name: { startsWith: PREFIX } } }) + await prisma.category.count({ where: { restaurantId: demoId, name: { startsWith: PREFIX } } }),
      sessions: sessionTokens.length ? await prisma.session.count({ where: { token: { in: sessionTokens } } }) : 0,
      throttleRows: await prisma.throttleBucket.count({ where: { key: { in: [`demo-login:ip:${hashClientIp(IP)}`, `demo-write:ip:${hashClientIp(IP)}`] } } }),
    };
    check(`run ${run}: cleanup, zero rows left ${JSON.stringify(left)}`, Object.values(left).every((v) => v === 0));
  }
}

async function main() {
  try {
    const demo = await prisma.restaurant.findUniqueOrThrow({ where: { slug: "demo" }, select: { id: true } });
    for (const run of [1, 2]) await oneRun(run, demo.id);
    const rep = await verifyInventory(prisma, { restaurantId: demo.id });
    check("the demo's stock ledger still verifies (no stock was touched)", rep.problems.length === 0, rep.problems.slice(0, 2).join(" | "));
  } catch (e) {
    if (reportSuiteError(e)) fails++;
  } finally {
    await prisma.$disconnect();
  }
  console.log(`\n${checks - fails} of ${checks} checks passed.`);
  const code = suiteExitCode(fails);
  if (code) process.exit(code);
}
main();
