// The customer screens in a real browser (headless Edge over DevTools). Exits non-zero on failure.
//
//   npx tsx scripts/with-localdb.ts -- npm run build
//   npx tsx scripts/with-localdb.ts -- npx tsx scripts/with-server.ts scripts/test-customer-ui.ts
//
// On a THROWAWAY restaurant (deleted in `finally`): photo or tinted tile (never a broken image), the order
// confirmation is its own screen, it follows the kitchen's status, it survives a reload, "Order more" goes
// back to the menu; glass by default, solid under reduced transparency, reduced motion and on a low-end device.
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { randomBytes } from "node:crypto";
import { prisma } from "../lib/prisma";
import { purgeTestData } from "./test-cleanup";

const EDGE = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const BASE = process.env.BASE_URL;
const PORT = 9351;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
let checks = 0;
function check(label: string, ok: boolean, detail = "") {
  checks++;
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${!ok && detail ? `  (${detail})` : ""}`);
}

function edgePids(profileName: string): number[] {
  const r = spawnSync("powershell", ["-NoProfile", "-Command",
    `Get-CimInstance Win32_Process -Filter "name='msedge.exe'" | Where-Object { $_.CommandLine -like '*${profileName}*' } | ForEach-Object { $_.ProcessId }`], { encoding: "utf8" });
  return r.stdout.split(/\s+/).filter(Boolean).map(Number);
}

async function main() {
  if (!BASE) throw new Error("run through scripts/with-server.ts");
  const suffix = randomBytes(4).toString("hex");
  const profile = mkdtempSync(join(tmpdir(), "kadence-cust-"));
  let restaurantId = "";
  const edge = spawn(EDGE, ["--headless=new", "--disable-gpu", "--no-first-run", "--disable-extensions", `--user-data-dir=${profile}`, `--remote-debugging-port=${PORT}`, "about:blank"], { stdio: "ignore" });
  try {
    const r = await prisma.restaurant.create({ data: { name: `Cust ${suffix}`, slug: `cust-test-${suffix}` } });
    restaurantId = r.id;
    const table = await prisma.diningTable.create({ data: { restaurantId, number: 4, code: randomBytes(8).toString("hex").slice(0, 12) } });
    const category = await prisma.category.create({ data: { restaurantId, name: "Mains" } });
    const dish = (name: string, photo: string | null) =>
      prisma.menuItem.create({ data: { restaurantId, categoryId: category.id, name, price: 5000, ...(photo ? { imageUrl: photo, thumbUrl: photo, imageWidth: 400, imageHeight: 400 } : {}) } });
    await dish("With photo", "/demo/dishes/mint-tea-400.webp");
    await dish("Broken photo", "/demo/dishes/does-not-exist.webp");
    await dish("No photo", null);

    let target: { webSocketDebuggerUrl: string } | undefined;
    for (let i = 0; i < 40 && !target; i++) {
      await sleep(250);
      try { target = ((await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()) as { type: string; webSocketDebuggerUrl: string }[]).find((t) => t.type === "page"); } catch {}
    }
    if (!target) throw new Error("no DevTools endpoint");
    const ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((res) => ws.addEventListener("open", res));
    let id = 0;
    const pending = new Map<number, (v: { result?: unknown }) => void>();
    const errors: string[] = [];
    ws.addEventListener("message", (e) => {
      const m = JSON.parse(String(e.data));
      if (m.id) pending.get(m.id)?.(m);
      else if (m.method === "Runtime.exceptionThrown") errors.push(m.params.exceptionDetails.text);
    });
    const send = (method: string, params: object = {}) => new Promise<{ result?: unknown }>((res) => { const i = ++id; pending.set(i, res); ws.send(JSON.stringify({ id: i, method, params })); });
    const js = async <T>(expression: string) => ((await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true })).result as { result: { value: T } }).result.value;
    const until = async (expression: string, ms = 20_000) => {
      for (let t = 0; t < ms; t += 250) { if (await js<boolean>(expression)) return true; await sleep(250); }
      return false;
    };
    const url = `${BASE}/en/r/${r.slug}/t/${table.code}`;
    const open = async () => { await send("Page.navigate", { url }); await sleep(600); await until("!!document.querySelector('.cg-menu li')"); await sleep(800); };
    const look = () => js<{ blur: string; alpha: boolean; photo: string }>(`(() => { const s = getComputedStyle(document.querySelector(".cg-head")); const p = document.querySelector(".cg-backdrop-photo");
      return { blur: s.backdropFilter, alpha: s.backgroundColor.includes("/") || s.backgroundColor.startsWith("rgba"), photo: p ? getComputedStyle(p).display : "absent" }; })()`);
    await send("Page.enable"); await send("Runtime.enable");
    await send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
    await send("Emulation.setHardwareConcurrencyOverride", { hardwareConcurrency: 8 });
    await open();

    const glass = await look();
    check("glass by default: blur, translucent panels, the photo backdrop", glass.blur.includes("blur") && glass.alpha && glass.photo !== "none", JSON.stringify(glass));
    await sleep(500);
    const kinds = await js<string[]>(`[...document.querySelectorAll(".cg-row")].map((li) => li.querySelector("[data-photo]").dataset.photo + ":" + li.querySelector(".cg-open").textContent)`);
    check("a photo shows; a broken or missing one is the tinted tile", kinds.sort().join() === "img:With photo,tile:Broken photo,tile:No photo", kinds.join());
    check("lazy photos with fixed width and height", await js<boolean>(`[...document.querySelectorAll(".cg-row img")].every((i) => i.loading === "lazy" && i.width === 64 && i.height === 64)`));

    await js(`(() => { document.querySelector(".cg-act button").click(); return true; })()`);
    await until("!!document.querySelector('.cg-cartbar button')");
    await js(`(() => { document.querySelector(".cg-cartbar button").click(); return true; })()`);
    await until("!!document.querySelector('dialog[open] [data-place-order]')");
    await js(`(() => { document.querySelector("dialog[open] [data-place-order]").click(); return true; })()`);
    check("placing the order opens the confirmation screen", await until("!!document.querySelector('[data-confirmation]') && !document.querySelector('dialog[open]')"));
    check("nothing is fixed over the confirmation (no toast, no cart bar)", await js<boolean>(`!document.querySelector(".cg-cartbar") && document.querySelector(".cg-menu").hidden`));
    const order = await prisma.order.findFirstOrThrow({ where: { restaurantId } });
    const shown = await js<string>("document.querySelector('[data-confirmation]').textContent");
    check("it shows the table, the order time and the items, and no order reference", shown.includes("Table 4") && /[0-9]{1,2}:[0-9]{2}/.test(shown) && shown.includes((await prisma.orderItem.findFirstOrThrow({ where: { orderId: order.id } })).name) && !shown.includes(order.id.slice(-6)) && !/reference/i.test(shown), shown.slice(0, 200));

    const current = `document.querySelector('[data-confirmation] [aria-current="step"]')?.textContent ?? ""`;
    const done = `document.querySelector('[data-confirmation] .cg-step[data-state="done"]')?.textContent ?? ""`;
    check("status: Received is done, no step claims to be in progress", (await js<string>(done)).includes("Received") && (await js<string>(current)) === "");
    await prisma.order.update({ where: { id: order.id }, data: { status: "PREPARING", statusChangedAt: new Date() } });
    check("the kitchen starts it: Preparing is current without a reload", await until(`(${current}).includes("Preparing")`, 25_000));
    await open().catch(() => undefined);
    await send("Page.reload"); await sleep(1500);
    check("a reload keeps the confirmation", await until("!!document.querySelector('[data-confirmation]')"));
    await js(`(() => { [...document.querySelectorAll("[data-confirmation] > button")].at(-1).click(); return true; })()`);
    check('"Order more" returns to the menu', await until("!document.querySelector('[data-confirmation]') && !document.querySelector('.cg-menu').hidden"));

    // The kitchen board's new-order beat (.ticket-beat, app/globals.css, shared by every page): an element
    // with the class animates normally and not at all under prefers-reduced-motion.
    const beat = () => js<string>(`(() => { const p = document.createElement("p"); p.className = "ticket-time ticket-beat"; document.body.append(p);
      const a = getComputedStyle(p); const r = a.animationName + " " + a.animationDuration + " " + a.animationIterationCount; p.remove(); return r; })()`);
    const beatOn = await beat();
    await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
    await sleep(300);
    const beatReduced = await beat();
    await send("Emulation.setEmulatedMedia", { features: [] });
    check("board beat: 1.6 s x 3 normally, no animation under prefers-reduced-motion", beatOn === "ticket-beat 1.6s 3" && beatReduced.startsWith("none "), `${beatOn} | ${beatReduced}`);

    for (const [name, value] of [["prefers-reduced-transparency", "reduce"], ["prefers-reduced-motion", "reduce"]]) {
      await send("Emulation.setEmulatedMedia", { features: [{ name, value }] });
      await sleep(400);
      const s = await look();
      check(`solid under ${name}`, s.blur === "none" && !s.alpha && s.photo === "none", JSON.stringify(s));
    }
    await send("Emulation.setEmulatedMedia", { features: [] });
    await send("Emulation.setHardwareConcurrencyOverride", { hardwareConcurrency: 4 });
    await open();
    const low = await look();
    check("solid on a low-end device (4 threads)", low.blur === "none" && !low.alpha && low.photo === "none", JSON.stringify(low));
    // Enough categories to overflow the bar; dishes tall enough that the page can scroll to the last one.
    for (const [i, name] of ["Starters and salads", "Tajines and couscous", "Grilled meats", "Fresh juices", "Desserts"].entries()) {
      const c = await prisma.category.create({ data: { restaurantId, name, sortOrder: i + 1 } });
      for (const n of [1, 2, 3]) await prisma.menuItem.create({ data: { restaurantId, categoryId: c.id, name: `${name} ${n}`, price: 4000 } });
    }
    await send("Emulation.setHardwareConcurrencyOverride", { hardwareConcurrency: 8 });
    await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "light" }] });
    await open();
    const strip = () => js<{ left: boolean; right: boolean; mask: string; lastIn: boolean; activeIn: boolean; active: string }>(`(() => {
      const bar = document.querySelector(".cg-cats-strip"), b = bar.getBoundingClientRect();
      const inside = (el) => { const r = el.getBoundingClientRect(); return r.left >= b.left - 1 && r.right <= b.right + 1; };
      const active = bar.querySelector('[aria-current="true"]');
      return { left: bar.hasAttribute("data-more-left"), right: bar.hasAttribute("data-more-right"), mask: getComputedStyle(bar).maskImage, lastIn: inside(bar.lastElementChild), activeIn: inside(active), active: active.textContent };
    })()`);
    const start = await strip();
    check("categories overflow: a fade on the far edge only", !start.left && start.right && !start.lastIn && start.mask.includes("gradient"), JSON.stringify(start));
    await js(`(() => { window.scrollTo(0, document.documentElement.scrollHeight); return true; })()`);
    await sleep(700);
    const end = await strip();
    check("at the bottom of the page the last category is active, scrolled into view, with the fade on the near edge", end.active === "Desserts" && end.activeIn && end.left && !end.right, JSON.stringify(end));
    await js(`(() => { window.scrollTo(0, 0); document.querySelector(".cg-open").click(); return true; })()`);
    await until("!!document.querySelector('dialog[open]')");
    const prices = await js<number>(`document.querySelector("dialog[open]").textContent.split("50.00").length - 1`);
    check("dish detail shows the price once", prices === 1, String(prices));
    await js(`(() => { document.querySelector("dialog[open]").close(); localStorage.clear(); return true; })()`);
    const icon = `document.querySelector(".theme-switch path").getAttribute("d")`;
    const light = await js<string>(icon);
    await js(`(() => { document.querySelector(".theme-switch").click(); return true; })()`);
    await sleep(300);
    const dark = await js<string>(icon);
    check("theme button: a moon on the light screen, a sun on the dark one", light.startsWith("M20 14.5") && dark.startsWith("M12 8a4"), `${light.slice(0, 8)} / ${dark.slice(0, 8)}`);
    check("no uncaught error in the pages", errors.length === 0, errors.slice(0, 2).join(" | "));
    ws.close();
  } finally {
    spawnSync("taskkill", ["/PID", String(edge.pid), "/T", "/F"], { stdio: "ignore" });
    // On Windows the spawned msedge.exe hands off to other processes and exits, so the tree kill above
    // can miss the browser. A browser left alive keeps port PORT, and the NEXT run then talks to it,
    // with this run's localStorage (the theme check failed every second run). Kill every msedge.exe
    // using this run's profile folder (as test-demo-browser's edgePids does).
    for (const pid of edgePids(basename(profile))) spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore" });
    await sleep(700);
    try { rmSync(profile, { recursive: true, force: true }); } catch {}
    if (restaurantId) await purgeTestData(prisma, { restaurantIds: [restaurantId] });
    check("cleanup: no test restaurant left", (await prisma.restaurant.count({ where: { id: restaurantId } })) === 0);
    await prisma.$disconnect();
  }
}

main()
  .catch((e) => { failures++; console.log(`FAIL  ${(e as Error).message}`); })
  .finally(() => {
    console.log(`\n${checks - failures} of ${checks} checks passed.`);
    if (failures) process.exit(1);
  });
