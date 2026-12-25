// Dish photos in the OWNER MENU EDITOR, in a real browser (owner, Dec 7: "never a broken image", with a
// test). Edge headless over its DevTools protocol, like test-demo-browser.ts (no dependency, temporary
// profile, only the processes this script started are killed), against a local production server:
//
//   npx tsx scripts/with-server.ts scripts/test-photo-ui.ts
//
// ZERO Vercel Blob operations in that form: photo URLs on https://photos.test/ are answered by the browser
// itself (DevTools Fetch interception: a fixture for .../ok*, a 404 for .../missing*), and the server has
// no Blob credential, so the upload ends at PHOTO_STORE_UNAVAILABLE AFTER the server's byte checks passed
// (a file the server refused would answer PHOTO_INVALID). BLOB_LIVE=1 instead saves to the real dev store
// and removes it again (about 3 operations).
//
// Checks:
//   A. Row thumbnails: no photo, a /public photo that 404s, an https photo that 404s, an http URL (refused
//      by the display rule) all show the tinted tile; a photo that loads shows the image; no <img> on the
//      page is left broken (complete with no pixels); no uncaught page error.
//   B. Upload in the browser: a JPEG carrying an EXIF/GPS segment is chosen through the real file input,
//      the square crop preview appears (and moves with an arrow key), "Save photo" sends it, and the
//      server's answer is shown (store unavailable here, or saved + removed in live mode).
//   C. Demo restaurant: the photo buttons are disabled and say "This action is disabled in the demo."
//   D. "Take a photo / Choose from gallery" (SIMULATED devices: user agent, touch and screen size; the file
//      chooser is intercepted, so no camera opens): Android phone and tablet get the menu, iPhone, iPad and
//      computers do not; both choices, cancel, replace, the same photo twice, typed details stay; fr/ar/en at
//      360 px in light and dark. PHOTO_SHOTS=<folder> also saves screenshots.
// Cleanup in `finally` (restaurants, users, throttle rows), with proof of zero leftovers.
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomBytes } from "node:crypto";
import { auth } from "../lib/auth";
import { prisma } from "../lib/prisma";
import { vercelBlobStore } from "../lib/blob-store";
import { validStoredPhotoUrl } from "../lib/dish-photo-rules";
import { signIn } from "./action-form";
import { testIp } from "./test-ips";
import { purgeTestData } from "./test-cleanup";

const EDGE = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const BASE = (process.env.BASE_URL ?? "").replace(/\/+$/, "");
const ORIGIN = (process.env.BETTER_AUTH_URL ?? BASE).replace(/\/+$/, "");
const PORT = 9343;
const LIVE = process.env.BLOB_LIVE === "1";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const en = JSON.parse(readFileSync("messages/en.json", "utf8")) as { Errors: Record<string, string>; MenuEditor: Record<string, string> };

let checks = 0;
let failures = 0;
function check(label: string, ok: boolean, detail = "") {
  checks++;
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${!ok && detail ? `  (${detail})` : ""}`);
}

const suffix = randomBytes(5).toString("hex");
const restaurantIds: string[] = [];
const userIds: string[] = [];

async function browser() {
  const profile = mkdtempSync(join(tmpdir(), "kadence-photo-"));
  const edge = spawn(EDGE, ["--headless=new", "--disable-gpu", "--no-first-run", "--disable-extensions", `--user-data-dir=${profile}`, `--remote-debugging-port=${PORT}`, "about:blank"], { stdio: "ignore" });
  let target: { webSocketDebuggerUrl: string } | undefined;
  for (let i = 0; i < 40 && !target; i++) {
    await sleep(250);
    try { target = ((await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()) as { type: string; webSocketDebuggerUrl: string }[]).find((t) => t.type === "page"); } catch { /* not up yet */ }
  }
  if (!target) throw new Error("no DevTools endpoint");
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((res) => ws.addEventListener("open", res));
  let id = 0;
  const pending = new Map<number, (m: { result?: unknown; error?: { message: string } }) => void>();
  const events: ((m: { method: string; params: Record<string, unknown> }) => void)[] = [];
  ws.addEventListener("message", (e) => { const m = JSON.parse(String(e.data)); if (m.id) pending.get(m.id)?.(m); else events.forEach((f) => f(m)); });
  const send = <T>(method: string, params: object = {}) => new Promise<T>((res, rej) => { const i = ++id; pending.set(i, (m) => (m.error ? rej(new Error(`${method}: ${m.error.message}`)) : res(m.result as T))); ws.send(JSON.stringify({ id: i, method, params })); });
  const evalJs = async <T = unknown>(expression: string) => {
    const r = await send<{ result: { value: T }; exceptionDetails?: { text: string } }>("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(`page script: ${r.exceptionDetails.text}`);
    return r.result?.value;
  };
  const pageErrors: string[] = [];
  const choosers: number[] = []; // the file inputs whose chooser opened (intercepted: no window appears)
  const fixture = readFileSync("scripts/fixtures/photos/thumb.webp").toString("base64");
  events.push((m) => {
    if (m.method === "Page.fileChooserOpened") choosers.push(Number(m.params.backendNodeId));
    if (m.method === "Runtime.exceptionThrown") pageErrors.push(String((m.params.exceptionDetails as { text?: string })?.text ?? "error"));
    if (m.method === "Fetch.requestPaused") {
      const url = String((m.params.request as { url: string }).url);
      const requestId = m.params.requestId;
      if (url.includes("/missing")) void send("Fetch.fulfillRequest", { requestId, responseCode: 404, body: "" }).catch(() => undefined);
      else void send("Fetch.fulfillRequest", { requestId, responseCode: 200, responseHeaders: [{ name: "Content-Type", value: "image/webp" }], body: fixture }).catch(() => undefined);
    }
  });
  await send("Page.enable"); await send("Runtime.enable"); await send("DOM.enable");
  await send("Fetch.enable", { patterns: [{ urlPattern: "https://photos.test/*", requestStage: "Request" }] });
  await send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
  const go = async (path: string) => {
    const loaded = new Promise<void>((res) => { const t = setTimeout(res, 30000); events.push((m) => { if (m.method === "Page.loadEventFired") { clearTimeout(t); res(); } }); });
    await send("Page.navigate", { url: BASE + path });
    await loaded;
    await sleep(1500); // hydration, then the image error handlers
  };
  /** Waits until `expression` is truthy (polls every 200 ms). */
  const waitFor = async (expression: string, ms = 20000) => {
    for (const end = Date.now() + ms; Date.now() < end; await sleep(200)) if (await evalJs<boolean>(expression)) return true;
    return false;
  };
  const close = async () => {
    try { ws.close(); } catch { /* */ }
    spawnSync("taskkill", ["/PID", String(edge.pid), "/T", "/F"], { stdio: "ignore" });
    await sleep(500);
    try { rmSync(profile, { recursive: true, force: true }); } catch { /* */ }
  };
  /** Runs `expression` as if the person had just tapped (a file chooser needs that). */
  const tap = async (expression: string) => {
    await send("Runtime.evaluate", { expression, userGesture: true });
    await sleep(300);
  };
  const key = async (name: string, code: number, text?: string) => {
    await send("Input.dispatchKeyEvent", { type: "keyDown", key: name, code: name, windowsVirtualKeyCode: code, ...(text ? { text } : {}) });
    await send("Input.dispatchKeyEvent", { type: "keyUp", key: name, code: name, windowsVirtualKeyCode: code });
    await sleep(300);
  };
  return { send, evalJs, go, waitFor, close, pageErrors, choosers, tap, key };
}

/** A fixture JPEG with an APP1 Exif segment holding fake GPS text inserted after SOI. */
function jpegWithExif(): string {
  const base = readFileSync("scripts/fixtures/photos/full.jpg");
  const payload = Buffer.from("Exif\0\0GPSLatitude 33.5731 N GPSLongitude 7.5898 W", "latin1");
  const seg = Buffer.concat([Buffer.from([0xff, 0xe1, (payload.length + 2) >> 8, (payload.length + 2) & 255]), payload]);
  const file = join(mkdtempSync(join(tmpdir(), "kadence-photo-in-")), "camera.jpg");
  writeFileSync(file, Buffer.concat([base.subarray(0, 2), seg, base.subarray(2)]));
  return file;
}

const DEVICES = {
  "Android phone": { ua: "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36", platform: "Linux armv8l", uaPlatform: "Android", w: 360, h: 740, touch: true, menu: true },
  "Android tablet asking for desktop sites": { ua: "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36", platform: "Linux armv8l", uaPlatform: "Linux", w: 1280, h: 800, touch: true, menu: true },
  iPhone: { ua: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1", platform: "iPhone", uaPlatform: "", w: 390, h: 844, touch: true, menu: false },
  "iPad asking for desktop sites": { ua: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15", platform: "MacIntel", uaPlatform: "macOS", w: 1024, h: 768, touch: true, menu: false },
  "Windows computer": { ua: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36", platform: "Win32", uaPlatform: "Windows", w: 1280, h: 900, touch: false, menu: false },
  "Linux computer": { ua: "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36", platform: "Linux x86_64", uaPlatform: "Linux", w: 1280, h: 900, touch: false, menu: false },
} as const;

type Browser = Awaited<ReturnType<typeof browser>>;

async function photoSource(b: Browser, r: { id: string; slug: string }, noneId: string, okId: string) {
  console.log("\n-- D. Take a photo / Choose from gallery --");
  const shots = process.env.PHOTO_SHOTS;
  if (shots) mkdirSync(shots, { recursive: true });
  await b.send("Page.setInterceptFileChooserDialog", { enabled: true });
  const device = async (name: keyof typeof DEVICES) => {
    const d = DEVICES[name];
    await b.send("Emulation.setUserAgentOverride", { userAgent: d.ua, platform: d.platform, userAgentMetadata: { platform: d.uaPlatform, platformVersion: "", architecture: "", model: "", mobile: name.includes("phone") || name === "iPhone" } });
    await b.send("Emulation.setTouchEmulationEnabled", d.touch ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
    await b.send("Emulation.setDeviceMetricsOverride", { width: d.w, height: d.h, deviceScaleFactor: 1, mobile: d.touch });
    return d;
  };
  const sec = (id: string) => `[data-dish-photo="${id}"]`;
  const open = (id: string) => b.evalJs(`(() => { const d = document.querySelector('[data-dish-row="${id}"] details'); d.open = true; d.querySelector('[data-dish-photo]').scrollIntoView({ block: 'center' }); return true; })()`);
  const press = (id: string, label: string) => b.tap(`[...document.querySelectorAll('${sec(id)} button')].find((x) => x.textContent.trim() === ${JSON.stringify(label)}).click()`);
  const menuOpen = (id: string) => b.evalJs<boolean>(`!!document.querySelector('${sec(id)} dialog[open]')`);
  const cropShown = (id: string) => b.waitFor(`!!document.querySelector('${sec(id)} canvas[role=img]')`);
  const cropGone = (id: string) => b.waitFor(`!document.querySelector('${sec(id)} canvas') && !document.querySelector('${sec(id)} dialog[open]')`);
  /** The chooser that opened since `before`: its input, and whether it asks for the camera. */
  const chooser = async (before: number) => {
    for (let i = 0; i < 25 && b.choosers.length === before; i++) await sleep(100);
    if (b.choosers.length !== before + 1) return { node: 0, capture: `(${b.choosers.length - before} choosers)` };
    const node = b.choosers[before];
    const { node: n } = await b.send<{ node: { attributes: string[] } }>("DOM.describeNode", { backendNodeId: node });
    const i = n.attributes.indexOf("capture");
    return { node, capture: i < 0 ? "" : n.attributes[i + 1] };
  };
  const give = (node: number, file: string) => b.send("DOM.setFileInputFiles", { files: [file], backendNodeId: node });
  const typed = { name: `Typed but not saved ${suffix}`, description: "Half written" };
  const typeDetails = (id: string) => b.evalJs(`(() => { const e = document.querySelector('[data-dish-row="${id}"] .menu-editor'); e.querySelector('input[name=name]').value = ${JSON.stringify(typed.name)}; e.querySelector('textarea[name=description]').value = ${JSON.stringify(typed.description)}; return true; })()`);
  const kept = (id: string) => b.evalJs<boolean>(`(() => { const e = document.querySelector('[data-dish-row="${id}"] .menu-editor'); return e.querySelector('input[name=name]').value === ${JSON.stringify(typed.name)} && e.querySelector('textarea[name=description]').value === ${JSON.stringify(typed.description)}; })()`);
  const wide = join(process.cwd(), "scripts/fixtures/photos/wide.webp");
  const m = en.MenuEditor;

  // Devices without the menu: one tap opens the file chooser, as before.
  for (const name of Object.keys(DEVICES) as (keyof typeof DEVICES)[]) {
    if (DEVICES[name].menu) continue;
    await device(name);
    await b.go(`/en/kitchen/${r.slug}/menu`);
    await open(noneId);
    const before = b.choosers.length;
    await press(noneId, m.photoAdd);
    const c = await chooser(before);
    const extra = await b.evalJs<number>(`document.querySelectorAll('${sec(noneId)} dialog, ${sec(noneId)} input[capture]').length`);
    check(`${name}: "Add photo" opens the file chooser directly, no menu, no camera input`, c.capture === "" && extra === 0, JSON.stringify({ capture: c.capture, extra }));
  }

  await device("Android tablet asking for desktop sites");
  await b.go(`/en/kitchen/${r.slug}/menu`);
  await open(noneId);
  let before = b.choosers.length;
  await press(noneId, m.photoAdd);
  check("Android tablet asking for desktop sites: the menu opens, no chooser yet", (await menuOpen(noneId)) && b.choosers.length === before);
  await press(noneId, m.photoCancel);

  await device("Android phone");
  await b.go(`/en/kitchen/${r.slug}/menu`);
  await open(noneId);
  await typeDetails(noneId);
  const opener = `[...document.querySelectorAll('${sec(noneId)} button')].find((x) => x.getAttribute('aria-haspopup') === 'dialog')`;
  const unchanged = async () => !(await menuOpen(noneId)) && (await kept(noneId)) && (await b.evalJs<boolean>(`!document.querySelector('${sec(noneId)} canvas') && !!document.querySelector('${sec(noneId)} [data-photo="tile"]') && !document.querySelector('${sec(noneId)} [role=alert]')`));
  before = b.choosers.length;
  await press(noneId, m.photoAdd);
  const shown = await b.evalJs<{ title: string; buttons: string[]; heights: number[]; inside: boolean; focus: string; labelled: boolean }>(`(() => {
    const d = document.querySelector('${sec(noneId)} dialog[open]'); const r = d.getBoundingClientRect(); const buttons = [...d.querySelectorAll('button')];
    return { title: d.querySelector('h2').textContent, buttons: buttons.map((x) => x.textContent.trim()), heights: buttons.map((x) => Math.round(x.getBoundingClientRect().height)),
      inside: r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight, focus: document.activeElement.textContent.trim(), labelled: d.getAttribute('aria-labelledby') === d.querySelector('h2').id };
  })()`);
  check("Android phone: 'Add photo' opens the menu and no chooser", b.choosers.length === before && shown.title === m.photoAdd);
  check("menu: Take a photo, Choose from gallery, Cancel", JSON.stringify(shown.buttons) === JSON.stringify([m.photoTake, m.photoGallery, m.photoCancel]), shown.buttons.join(" / "));
  check("menu: buttons at least 48 px high, inside the 360 px screen, focus inside, titled for screen readers", shown.heights.every((h) => h >= 48) && shown.inside && shown.focus === m.photoTake && shown.labelled, JSON.stringify(shown));
  await press(noneId, m.photoCancel);
  check("Cancel: no chooser, nothing changes, typed details stay", b.choosers.length === before && (await unchanged()));
  check("Cancel: focus returns to 'Add photo'", await b.evalJs<boolean>(`document.activeElement === ${opener}`));
  await b.evalJs(`${opener}.focus()`);
  await b.key("Enter", 13, "\r");
  check("keyboard: Enter on 'Add photo' opens the menu", await menuOpen(noneId));
  await b.key("Tab", 9);
  check("keyboard: Tab moves to 'Choose from gallery'", await b.evalJs<boolean>(`document.activeElement.textContent.trim() === ${JSON.stringify(m.photoGallery)}`));
  await b.key("Escape", 27);
  check("keyboard: Escape closes the menu, nothing changes", await unchanged());
  await press(noneId, m.photoAdd);
  await b.tap(`document.querySelector('${sec(noneId)} dialog').click()`);
  check("a tap outside the menu closes it, nothing changes", await unchanged());

  const take = async (id: string, label: string, opening = m.photoAdd) => {
    const from = b.choosers.length;
    await press(id, opening);
    await press(id, label);
    return chooser(from);
  };
  let c = await take(noneId, m.photoTake);
  check("Take a photo: one chooser, for the back camera (capture=environment), menu closed", c.capture === "environment" && !(await menuOpen(noneId)), c.capture);
  check("camera left without a photo: nothing changes, typed details stay", await unchanged());
  const jpeg = jpegWithExif();
  for (const [label, file, want] of [[m.photoTake, jpeg, "environment"], [m.photoGallery, wide, ""]] as const) {
    for (const time of ["first", "second"]) {
      c = await take(noneId, label);
      await give(c.node, file);
      check(`${label}, ${time} time with the same photo: the crop preview appears`, c.capture === want && (await cropShown(noneId)), c.capture);
      await press(noneId, m.photoCancel);
      check(`${label}, ${time} time: cancelling the crop keeps the tile and typed details`, (await cropGone(noneId)) && (await unchanged()));
    }
  }
  const bad = join(mkdtempSync(join(tmpdir(), "kadence-photo-in-")), "notes.jpg");
  writeFileSync(bad, "not an image at all");
  c = await take(noneId, m.photoGallery);
  await give(c.node, bad);
  await b.waitFor(`!!document.querySelector('${sec(noneId)} [role=alert]')`, 10000);
  check("a refused file: the input is emptied, so the same file can be picked again", await b.evalJs<boolean>(`[...document.querySelectorAll('${sec(noneId)} input[type=file]')].every((x) => x.value === '')`));

  const failsAtStore = async (id: string) => {
    await press(id, m.photoSave);
    return b.waitFor(`(document.querySelector('${sec(id)} [role=alert]')?.textContent ?? '') === ${JSON.stringify(en.Errors.PHOTO_STORE_UNAVAILABLE)}`, 30000);
  };
  if (!LIVE) {
    for (const [label, file] of [[m.photoTake, jpeg], [m.photoGallery, wide]] as const) {
      c = await take(noneId, label);
      await give(c.node, file);
      await cropShown(noneId);
      check(`${label}, save: same server checks, up to the missing store; typed details stay`, (await failsAtStore(noneId)) && (await kept(noneId)));
      await press(noneId, m.photoCancel);
    }
  }

  await open(okId);
  await typeDetails(okId);
  const oldUrl = (await prisma.menuItem.findUniqueOrThrow({ where: { id: okId } })).imageUrl;
  c = await take(okId, m.photoGallery, m.photoReplace);
  check("replace: 'Replace photo' opens the same menu", c.capture === "" && (await b.evalJs<boolean>(`document.querySelector('${sec(okId)} dialog h2').textContent === ${JSON.stringify(m.photoReplace)}`)), c.capture);
  check("replace, left without a photo: the current photo and typed details stay", (await kept(okId)) && (await b.evalJs<boolean>(`!!document.querySelector('${sec(okId)} img[data-photo]')`)));
  c = await take(okId, m.photoTake, m.photoReplace);
  await give(c.node, jpeg);
  check("replace with the camera: the crop preview appears", c.capture === "environment" && (await cropShown(okId)), c.capture);
  if (!LIVE) check("replace, save that fails: the current photo stays on the dish", (await failsAtStore(okId)) && (await prisma.menuItem.findUniqueOrThrow({ where: { id: okId } })).imageUrl === oldUrl);
  await press(okId, m.photoCancel);
  check("replace, cancel: the current photo and typed details stay", (await cropGone(okId)) && (await kept(okId)) && (await b.evalJs<boolean>(`!!document.querySelector('${sec(okId)} img[data-photo]')`)));

  for (const locale of ["fr", "ar", "en"] as const) {
    const words = (JSON.parse(readFileSync(`messages/${locale}.json`, "utf8")) as typeof en).MenuEditor;
    for (const scheme of ["light", "dark"]) {
      await b.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: scheme }] });
      await b.go(`/${locale}/kitchen/${r.slug}/menu`);
      await open(noneId);
      await press(noneId, words.photoAdd);
      const v = await b.evalJs<{ buttons: string[]; inside: boolean; fits: boolean; dir: string; bg: string }>(`(() => {
        const d = document.querySelector('${sec(noneId)} dialog[open]'); const r = d.getBoundingClientRect(); const buttons = [...d.querySelectorAll('button')];
        return { buttons: buttons.map((x) => x.textContent.trim()), inside: r.left >= 0 && r.right <= innerWidth && r.bottom <= innerHeight,
          fits: buttons.every((x) => x.scrollWidth <= x.clientWidth) && d.scrollWidth <= d.clientWidth, dir: getComputedStyle(d).direction, bg: getComputedStyle(d).backgroundColor };
      })()`);
      check(`360 px, ${locale}, ${scheme}: translated, fits, ${locale === "ar" ? "right to left" : "left to right"}`,
        JSON.stringify(v.buttons) === JSON.stringify([words.photoTake, words.photoGallery, words.photoCancel]) && v.inside && v.fits && v.dir === (locale === "ar" ? "rtl" : "ltr"), JSON.stringify(v));
      if (shots) {
        const { data } = await b.send<{ data: string }>("Page.captureScreenshot", { format: "png" });
        writeFileSync(join(shots, `menu-${locale}-${scheme}-360.png`), Buffer.from(data, "base64"));
      }
    }
  }
}

async function main() {
  if (!BASE) throw new Error("BASE_URL is not set: run through scripts/with-server.ts");
  const started = Date.now();
  // ---- setup: one restaurant with five dishes, one demo restaurant, one owner of both ----
  const r = await prisma.restaurant.create({ data: { name: `Photo UI ${suffix}`, slug: `photo-ui-${suffix}` } });
  const d = await prisma.restaurant.create({ data: { name: `Photo UI demo ${suffix}`, slug: `photo-ui-d-${suffix}`, isDemo: true } });
  restaurantIds.push(r.id, d.id);
  const email = `photo-ui-${suffix}@example.invalid`;
  const password = randomBytes(18).toString("base64url");
  const u = await auth.api.signUpEmail({ body: { name: `Photo UI ${suffix}`, email, password } });
  userIds.push(u.user.id);
  await prisma.membership.createMany({ data: [{ userId: u.user.id, restaurantId: r.id, role: "OWNER" }, { userId: u.user.id, restaurantId: d.id, role: "OWNER" }] });
  const cat = await prisma.category.create({ data: { name: "Mains", restaurantId: r.id } });
  const sized = (url: string) => ({ imageUrl: url, thumbUrl: url, imageWidth: 1200, imageHeight: 1200 });
  const dish = (name: string, photo: object = {}) => prisma.menuItem.create({ data: { name, price: 5000, restaurantId: r.id, categoryId: cat.id, ...photo }, select: { id: true } });
  const none = await dish("No photo");
  const local404 = await dish("Local 404", sized("/demo/dishes/zz-missing-test.webp"));
  const remote404 = await dish("Remote 404", sized("https://photos.test/missing-1.webp"));
  const ok = await dish("Loads", sized("https://photos.test/ok-1.webp"));
  const insecure = await dish("Plain http", sized("http://photos.test/ok-2.webp"));
  const dcat = await prisma.category.create({ data: { name: "Mains", restaurantId: d.id } });
  await prisma.menuItem.create({ data: { name: "Demo dish", price: 5000, restaurantId: d.id, categoryId: dcat.id } });

  const b = await browser();
  try {
    const cookie = await signIn(BASE, ORIGIN, email, password, testIp());
    for (const pair of cookie.split("; ")) {
      const eq = pair.indexOf("=");
      await b.send("Network.setCookie", { name: pair.slice(0, eq), value: pair.slice(eq + 1), url: BASE });
    }

    console.log("-- A. row thumbnails --");
    await b.go(`/en/kitchen/${r.slug}/menu`);
    const rowPhoto = (id: string) => b.evalJs<{ kind: string | null; nw: number }>(`(() => {
      const el = document.querySelector('[data-dish-row="${id}"] [data-photo]');
      return { kind: el ? el.getAttribute('data-photo') : null, nw: el && el.tagName === 'IMG' ? el.naturalWidth : 0 };
    })()`);
    await b.waitFor(`(() => { const el = document.querySelector('[data-dish-row="${ok.id}"] img[data-photo]'); return !!el && el.complete && el.naturalWidth > 0; })()`, 10000);
    for (const [label, row, want] of [
      ["no photo", none, "tile"],
      ["a /public photo that 404s", local404, "tile"],
      ["an https photo that 404s", remote404, "tile"],
      ["an http URL (refused by the display rule)", insecure, "tile"],
    ] as const) {
      const p = await rowPhoto(row.id);
      check(`row thumbnail, ${label}: the tinted tile`, p.kind === want, JSON.stringify(p));
    }
    const loaded = await rowPhoto(ok.id);
    check("row thumbnail, a photo that loads: the image, with pixels", loaded.kind === "img" && loaded.nw > 0, JSON.stringify(loaded));
    const broken = await b.evalJs<number>("[...document.images].filter((i) => i.complete && i.naturalWidth === 0).length");
    check("no broken <img> anywhere on the page", broken === 0, String(broken));

    console.log("\n-- B. upload in the browser --");
    await b.evalJs(`(() => { document.querySelector('[data-dish-row="${none.id}"] details').open = true; return true; })()`);
    const section = `[data-dish-photo="${none.id}"]`;
    check("the editor shows the tile and 'Add photo' for a dish without a photo", await b.evalJs<boolean>(`(() => {
      const s = document.querySelector('${section}');
      return !!s && !!s.querySelector('[data-photo="tile"]') && [...s.querySelectorAll('button')].some((x) => x.textContent.trim() === ${JSON.stringify(en.MenuEditor.photoAdd)} && !x.disabled);
    })()`));
    const choose = async (path: string) => {
      const { result } = await b.send<{ result: { objectId: string } }>("Runtime.evaluate", { expression: `document.querySelector('${section} input[type=file]')` });
      await b.send("DOM.setFileInputFiles", { files: [path], objectId: result.objectId });
      return b.waitFor(`!!document.querySelector('${section} canvas[role=img]')`);
    };
    const button = (label: string) => `[...document.querySelectorAll('${section} button')].find((x) => x.textContent.trim() === ${JSON.stringify(label)})`;
    // A landscape photo (1200x800): the square crop can move sideways.
    check("choosing a landscape photo shows the square crop preview", await choose(join(process.cwd(), "scripts/fixtures/photos/wide.webp")));
    const before = await b.evalJs<string>(`document.querySelector('${section} canvas').toDataURL()`);
    await b.evalJs(`document.querySelector('${section} canvas').focus()`);
    await b.send("Input.dispatchKeyEvent", { type: "keyDown", key: "ArrowRight", code: "ArrowRight", windowsVirtualKeyCode: 39 });
    await b.send("Input.dispatchKeyEvent", { type: "keyUp", key: "ArrowRight", code: "ArrowRight", windowsVirtualKeyCode: 39 });
    await sleep(300);
    const after = await b.evalJs<string>(`document.querySelector('${section} canvas').toDataURL()`);
    check("an arrow key moves the crop (the preview changes)", before !== after);
    await b.evalJs(`${button(en.MenuEditor.photoCancel)}.click()`);
    check("Cancel closes the crop and keeps the tile", await b.waitFor(`!document.querySelector('${section} canvas') && !!document.querySelector('${section} [data-photo="tile"]')`));
    // Files the browser cannot decode: a HEIC (the iPhone format; desktop Chromium/Edge cannot decode it)
    // and a text file named .jpg. A clear message, no crop, nothing sent (owner, Dec 8).
    for (const [label, name, bytes] of [
      ["a HEIC photo", "IMG_0001.HEIC", Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from("ftypheic    mif1heic", "latin1"), randomBytes(4096)])],
      ["a text file named .jpg", "notes.jpg", Buffer.from("not an image at all", "utf8")],
    ] as [string, string, Buffer][]) {
      const file = join(mkdtempSync(join(tmpdir(), "kadence-photo-in-")), name);
      writeFileSync(file, bytes);
      const { result } = await b.send<{ result: { objectId: string } }>("Runtime.evaluate", { expression: `document.querySelector('${section} input[type=file]')` });
      await b.send("DOM.setFileInputFiles", { files: [file], objectId: result.objectId });
      const shown = await b.waitFor(`(document.querySelector('${section} [role=alert]')?.textContent ?? '') === ${JSON.stringify(en.Errors.PHOTO_UNSUPPORTED)}`, 10000);
      const state = await b.evalJs<{ canvas: boolean; tile: boolean }>(`({ canvas: !!document.querySelector('${section} canvas'), tile: !!document.querySelector('${section} [data-photo="tile"]') })`);
      check(`${label}: "${en.Errors.PHOTO_UNSUPPORTED}", no crop, the tile stays`, shown && !state.canvas && state.tile, JSON.stringify(state));
    }
    check("unsupported files: no upload was attempted (no throttle token taken)", (await prisma.throttleBucket.count({ where: { key: { startsWith: `dish-photo:` , endsWith: r.id } } })) === 0);
    // A camera JPEG carrying EXIF/GPS: saved through the real button.
    check("choosing a camera JPEG (with EXIF/GPS) shows the square crop preview", await choose(jpegWithExif()));
    await b.evalJs(`[...document.querySelectorAll('${section} button')].find((x) => x.textContent.trim() === ${JSON.stringify(en.MenuEditor.photoSave)}).click()`);
    if (!LIVE) {
      const msg = en.Errors.PHOTO_STORE_UNAVAILABLE;
      const shown = await b.waitFor(`(document.querySelector('${section} [role=alert]')?.textContent ?? '') === ${JSON.stringify(msg)}`, 30000);
      const got = await b.evalJs<string>(`document.querySelector('${section} [role=alert]')?.textContent ?? '(none)'`);
      check("save: the server checked the browser's files and stopped at the missing store (PHOTO_STORE_UNAVAILABLE)", shown, got);
      check("save: nothing was written to the dish", (await prisma.menuItem.findUniqueOrThrow({ where: { id: none.id } })).imageUrl === null);
    } else {
      const saved = await b.waitFor(`(document.querySelector('${section} [role=status]')?.textContent ?? '') === ${JSON.stringify(en.MenuEditor.photoSaved)}`, 30000);
      const row = await prisma.menuItem.findUniqueOrThrow({ where: { id: none.id } });
      check("live save: 'Photo saved.' and the dish holds two store URLs", saved && !!row.imageUrl && validStoredPhotoUrl(row.imageUrl, r.id, none.id) && validStoredPhotoUrl(row.thumbUrl!, r.id, none.id));
      check("live save: square, at most 1200 px", row.imageWidth === row.imageHeight && (row.imageWidth ?? 0) <= 1200 && (row.imageWidth ?? 0) > 0);
      await b.waitFor(`[...document.querySelectorAll('${section} button')].some((x) => x.textContent.trim() === ${JSON.stringify(en.MenuEditor.photoRemove)})`);
      await b.evalJs(`[...document.querySelectorAll('${section} button')].find((x) => x.textContent.trim() === ${JSON.stringify(en.MenuEditor.photoRemove)}).click()`);
      const removed = await b.waitFor(`(document.querySelector('${section} [role=status]')?.textContent ?? '') === ${JSON.stringify(en.MenuEditor.photoRemoved)}`, 30000);
      const gone = await prisma.menuItem.findUniqueOrThrow({ where: { id: none.id } });
      const files = await vercelBlobStore.list(`dishes/${r.id}/`);
      check("live remove: 'Photo removed.', the columns are NULL and the store holds nothing for this restaurant", removed && gone.imageUrl === null && files.length === 0, String(files.length));
    }

    console.log("\n-- C. demo restaurant --");
    await b.go(`/en/kitchen/${d.slug}/menu`);
    await b.evalJs(`(() => { document.querySelectorAll('[data-dish-row] details').forEach((x) => (x.open = true)); return true; })()`);
    const demo = await b.evalJs<{ disabled: boolean; text: boolean }>(`(() => {
      const s = document.querySelector('[data-dish-photo]');
      const btn = s && [...s.querySelectorAll('button')].find((x) => x.textContent.trim() === ${JSON.stringify(en.MenuEditor.photoAdd)});
      return { disabled: !!btn && btn.disabled, text: !!s && s.textContent.includes(${JSON.stringify(en.Errors.DEMO_RESTRICTED)}) };
    })()`);
    check("demo: 'Add photo' is disabled and the editor says the action is disabled in the demo", demo.disabled && demo.text, JSON.stringify(demo));
    await photoSource(b, r, none.id, ok.id);
    check("no uncaught error in the pages", b.pageErrors.length === 0, b.pageErrors.join(" | "));
  } finally {
    await b.close();
    if (LIVE) {
      const left = await vercelBlobStore.list(`dishes/${r.id}/`).catch(() => []);
      if (left.length) await vercelBlobStore.del(left.map((f) => f.url)).catch(() => undefined);
    }
    const keys = [`dish-photo:h:${r.id}`, `dish-photo:d:${r.id}`];
    await prisma.throttleBucket.deleteMany({ where: { key: { in: keys } } });
    const left = await purgeTestData(prisma, { restaurantIds, userIds });
    const buckets = await prisma.throttleBucket.count({ where: { key: { in: keys } } });
    check("cleanup: zero leftover rows", Object.values(left).every((n) => n === 0) && buckets === 0, JSON.stringify({ ...left, buckets }));
    await prisma.$disconnect();
  }
  console.log(`\ntest-photo-ui${LIVE ? " (live)" : ""}: ${failures === 0 ? "PASS" : "FAIL"} ${checks - failures}/${checks} in ${((Date.now() - started) / 1000).toFixed(1)} s`);
  if (failures) process.exit(1);
}

main().catch(async (e) => {
  console.error("FAIL  unexpected error:", e instanceof Error ? `${e.name}: ${e.message}` : e);
  await prisma.$disconnect();
  process.exit(1);
});
