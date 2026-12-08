// Builds the Café Atlas demo photos (owner, Dec 8) and LICENSES.txt from lib/demo-photos.ts.
//
// The originals (Pexels, downloaded by hand or by curl from images.pexels.com) sit OUTSIDE the repo,
// in ../kadence-handoff/demo-photos/<key>.jpg. Each one goes through the owner editor's own code,
// lib/photo-encode.ts, in headless Edge: decode, square crop, resize, re-encode (WebP), so EXIF and
// GPS are dropped exactly as for an upload. The server's byte check (lib/photo-bytes.ts sniffPhoto) then
// checks every output: WebP, square, 1200 / 400 px, under the upload size limits, no EXIF or XMP.
//
//   npx tsx scripts/demo-photos.ts [originals folder]
//
// Writes public/demo/dishes/<key>.webp and <key>-400.webp, and LICENSES.txt. No database access.
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import ts from "typescript";
import { DEMO_PHOTOS, DEMO_PHOTO_SIDE, DEMO_THUMB_SIDE } from "../lib/demo-photos";
import { sniffPhoto } from "../lib/photo-bytes";
import { PHOTO_LIMITS } from "../lib/dish-photo-rules";

const EDGE = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const PORT = 9344;
const SRC = process.argv[2] ?? "../kadence-handoff/demo-photos";
const OUT = "public/demo/dishes";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function browser() {
  const profile = mkdtempSync(join(tmpdir(), "kadence-demo-photos-"));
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
  ws.addEventListener("message", (e) => { const m = JSON.parse(String(e.data)); if (m.id) pending.get(m.id)?.(m); });
  const send = <T>(method: string, params: object = {}) => new Promise<T>((res, rej) => { const i = ++id; pending.set(i, (m) => (m.error ? rej(new Error(`${method}: ${m.error.message}`)) : res(m.result as T))); ws.send(JSON.stringify({ id: i, method, params })); });
  const evalJs = async <T = unknown>(expression: string) => {
    const r = await send<{ result: { value: T }; exceptionDetails?: { text: string; exception?: { description?: string } } }>("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(`page script: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`);
    return r.result?.value;
  };
  const close = () => { ws.close(); edge.kill(); try { rmSync(profile, { recursive: true, force: true }); } catch { /* Edge may still hold it */ } };
  return { evalJs, close };
}

// lib/photo-encode.ts as plain browser JavaScript: the same code the owner editor runs.
function encoderSource(): string {
  const js = ts.transpileModule(readFileSync("lib/photo-encode.ts", "utf8"), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText;
  if (/^\s*import\s/m.test(js)) throw new Error("lib/photo-encode.ts gained an import: this script must bundle it");
  return `window.__enc = (() => { ${js.replace(/^export\s+/gm, "")}; return { decodePhoto, centreCrop, clampCrop, encodePhoto }; })();`;
}

async function main() {
  mkdirSync(OUT, { recursive: true });
  const b = await browser();
  let failures = 0;
  try {
    await b.evalJs(encoderSource());
    for (const [key, photo] of Object.entries(DEMO_PHOTOS)) {
      const input = readFileSync(join(SRC, `${key}.jpg`)).toString("base64");
      const focus = JSON.stringify(photo.focus ?? null);
      const r = await b.evalJs<{ ext: string; full: string; thumb: string; w: number; h: number }>(`(async () => {
        const { decodePhoto, centreCrop, clampCrop, encodePhoto } = window.__enc;
        const bytes = Uint8Array.from(atob(${JSON.stringify(input)}), (c) => c.charCodeAt(0));
        const bitmap = await decodePhoto(new File([bytes], "${key}.jpg", { type: "image/jpeg" }));
        let crop = centreCrop(bitmap.width, bitmap.height);
        const focus = ${focus};
        if (focus) crop = clampCrop({ side: crop.side, x: focus.x * bitmap.width - crop.side / 2, y: focus.y * bitmap.height - crop.side / 2 }, bitmap.width, bitmap.height);
        const out = await encodePhoto(bitmap, crop);
        const b64 = async (blob) => { const a = new Uint8Array(await blob.arrayBuffer()); let s = ""; for (let i = 0; i < a.length; i += 0x8000) s += String.fromCharCode(...a.subarray(i, i + 0x8000)); return btoa(s); };
        return { ext: out.ext, full: await b64(out.full), thumb: await b64(out.thumb), w: bitmap.width, h: bitmap.height };
      })()`);
      const full = Buffer.from(r.full, "base64");
      const thumb = Buffer.from(r.thumb, "base64");
      const f = sniffPhoto(full);
      const t = sniffPhoto(thumb);
      const problems: string[] = [];
      if (r.ext !== "webp") problems.push(`encoded as ${r.ext}`);
      if (!f.ok || f.type !== "webp" || f.width !== DEMO_PHOTO_SIDE || f.height !== DEMO_PHOTO_SIDE) problems.push(`full: ${JSON.stringify(f)}`);
      if (!t.ok || t.type !== "webp" || t.width !== DEMO_THUMB_SIDE || t.height !== DEMO_THUMB_SIDE) problems.push(`thumb: ${JSON.stringify(t)}`);
      if (full.length > PHOTO_LIMITS.fullMaxBytes || thumb.length > PHOTO_LIMITS.thumbMaxBytes) problems.push(`too large: ${full.length} / ${thumb.length} bytes`);
      if (problems.length) {
        failures++;
        console.log(`FAIL  ${key}: ${problems.join("; ")}`);
        continue;
      }
      writeFileSync(join(OUT, `${key}.webp`), full);
      writeFileSync(join(OUT, `${key}-400.webp`), thumb);
      console.log(`PASS  ${key}: ${r.w}x${r.h} -> ${Math.round(full.length / 1024)} KB + ${Math.round(thumb.length / 1024)} KB`);
    }
  } finally {
    b.close();
  }
  writeFileSync("LICENSES.txt", licenses());
  console.log(failures ? `FAIL  ${failures} photo(s)` : `PASS  ${Object.keys(DEMO_PHOTOS).length} demo photos and LICENSES.txt written`);
  process.exitCode = failures ? 1 : 0;
}

export function licenses(): string {
  const lines = [
    "Third-party content shipped with Kadence",
    "",
    "Demo dish photos (public/demo/dishes/)",
    "Source: Pexels (https://www.pexels.com). Pexels License: free to use, attribution not required",
    "(https://www.pexels.com/license/). Cropped, resized and re-encoded by scripts/demo-photos.ts.",
    "",
  ];
  for (const [key, p] of Object.entries(DEMO_PHOTOS)) {
    lines.push(`${key}.webp, ${key}-400.webp`);
    lines.push(`  Source: Pexels`);
    lines.push(`  Photo page: ${p.page}`);
    lines.push(`  Photographer: ${p.photographer}`);
    lines.push("");
  }
  return lines.join("\n");
}

if (process.argv[1]?.replace(/\\/g, "/").endsWith("scripts/demo-photos.ts")) void main();
