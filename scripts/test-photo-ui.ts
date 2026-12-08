// Dish photos in the OWNER MENU EDITOR, in a real browser (owner, Dec 7: "never a broken image", with a
// test). Edge headless over its DevTools protocol, like test-demo-browser.ts (no dependency, temporary
// profile, only the processes this script started are killed), against a local production server:
//
//   npx tsx scripts/with-server.ts --server-env BLOB_READ_WRITE_TOKEN= scripts/test-photo-ui.ts
//
// ZERO Vercel Blob operations in that form: photo URLs on https://photos.test/ are answered by the browser
// itself (DevTools Fetch interception: a fixture for .../ok*, a 404 for .../missing*), and the server has
// no Blob credential, so the upload ends at PHOTO_STORE_UNAVAILABLE AFTER the server's byte checks passed
// (a file the server refused would answer PHOTO_INVALID). PHOTO_UI_LIVE=1 with the dev token on the server
// (no --server-env) instead saves to the real dev store and removes it again (about 3 operations).
//
// Checks:
//   A. Row thumbnails: no photo, a /public photo that 404s, an https photo that 404s, an http URL (refused
//      by the display rule) all show the tinted tile; a photo that loads shows the image; no <img> on the
//      page is left broken (complete with no pixels); no uncaught page error.
//   B. Upload in the browser: a JPEG carrying an EXIF/GPS segment is chosen through the real file input,
//      the square crop preview appears (and moves with an arrow key), "Save photo" sends it, and the
//      server's answer is shown (store unavailable here, or saved + removed in live mode).
//   C. Demo restaurant: the photo buttons are disabled and say "This action is disabled in the demo."
// Cleanup in `finally` (restaurants, users, throttle rows), with proof of zero leftovers.
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
const LIVE = process.env.PHOTO_UI_LIVE === "1";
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
  const fixture = readFileSync("scripts/fixtures/photos/thumb.webp").toString("base64");
  events.push((m) => {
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
  return { send, evalJs, go, waitFor, close, pageErrors };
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
