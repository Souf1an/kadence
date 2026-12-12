// Sign-in page in a real browser (auth slice 4, Dec 12): what the HTTP checks (test-auth-pages.ts) cannot see.
// The installed Edge, headless, over its DevTools protocol (temporary profile; only the process this script started
// is stopped). Run against a local production server (the sign-in limit is on in production only):
//
//   npx tsx scripts/with-server.ts scripts/test-auth-browser.ts
//
// - Show/Hide: the password becomes text and back, aria-pressed and the button's name follow, the value is kept;
// - a wrong sign-in: the button shows the loading text and is aria-disabled while waiting (inputs stay focusable,
//   read-only), then one generic alert;
// - the limit: the 4th try in 10 s shows the warning and a countdown on the button that goes down each second, the
//   form does not send while it runs, and the button comes back after it;
// - reduced transparency (emulated): data-glass="off" and the card is solid (no backdrop-filter, opaque fill);
// - Arabic: dir=rtl, the email and password fields stay left-to-right, Show/Hide sits on the left, no horizontal
//   overflow at 360 px.
// Each run uses its own documentation-range address (x-forwarded-for); its rate-limit rows are deleted at the end.
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomBytes } from "node:crypto";
import { prisma } from "../lib/prisma";

const EDGE = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const BASE = process.env.BASE_URL ?? "http://localhost:3100";
const PORT = 9342;
const IP = `203.0.113.${200 + (randomBytes(1)[0] % 40)}`; // documentation range (RFC 5737)
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const MSG = (l: string) => JSON.parse(readFileSync(join(process.cwd(), "messages", `${l}.json`), "utf8")) as { SignIn: Record<string, string>; Auth: Record<string, string> };

let passed = 0;
let failed = 0;
function check(label: string, ok: boolean, detail = "") {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${detail && !ok ? `  (${detail})` : ""}`);
}

async function browser() {
  const profile = mkdtempSync(join(tmpdir(), "kadence-auth-"));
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
  await send("Network.enable");
  await send("Network.setExtraHTTPHeaders", { headers: { "x-forwarded-for": IP } });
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
  const media = (features: { name: string; value: string }[]) => send("Emulation.setEmulatedMedia", { features });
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
  return { evalJs, go, viewport, media, close };
}
type B = Awaited<ReturnType<typeof browser>>;

// Fill the form the way React sees typing, then submit.
const FILL = (email: string, password: string) => `(() => {
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
  const f = (id, v) => { const e = document.getElementById(id); set.call(e, v); e.dispatchEvent(new Event("input", { bubbles: true })); };
  f("email", ${JSON.stringify(email)}); f("password", ${JSON.stringify(password)}); return true; })()`;
const BUTTON = `document.querySelector("form.a-form button[type=submit]")`;
// Submit, and record every state the button goes through until the answer shows (or 8 s).
const SUBMIT_AND_WATCH = `new Promise((res) => {
  const btn = ${BUTTON}; const seen = [];
  const note = () => seen.push({ text: btn.textContent.trim(), dis: btn.getAttribute("aria-disabled"), ro: document.getElementById("email").readOnly });
  const mo = new MutationObserver(note); mo.observe(btn, { attributes: true, childList: true, subtree: true, characterData: true });
  document.querySelector("form.a-form").requestSubmit();
  const t0 = Date.now();
  // Done once the button has been busy and the answer is in (an earlier alert can still be on screen at the start).
  const tick = () => { const a = document.querySelector("form.a-form [role=alert]"); const busy = seen.some((s) => s.dis === "true");
    if ((busy && a && (btn.getAttribute("aria-disabled") !== "true" || a.classList.contains("a-alert-warning"))) || Date.now() - t0 > 8000) { mo.disconnect(); note(); res({ seen, alert: a ? { cls: a.className, text: a.textContent.trim() } : null }); } else setTimeout(tick, 50); };
  tick(); })`;

async function testToggle(b: B) {
  const M = MSG("en").Auth;
  await b.viewport(1280, 900);
  await b.go("/en/sign-in");
  await b.evalJs(FILL("someone@example.invalid", "tea at four"));
  const before = await b.evalJs<{ type: string; pressed: string | null; label: string | null }>(`(() => { const t = document.querySelector(".a-toggle"); return { type: document.getElementById("password").type, pressed: t.getAttribute("aria-pressed"), label: t.getAttribute("aria-label") }; })()`);
  await b.evalJs(`document.querySelector(".a-toggle").click(), true`);
  await sleep(150);
  const shown = await b.evalJs<{ type: string; pressed: string | null; label: string | null; value: string }>(`(() => { const t = document.querySelector(".a-toggle"); return { type: document.getElementById("password").type, pressed: t.getAttribute("aria-pressed"), label: t.getAttribute("aria-label"), value: document.getElementById("password").value }; })()`);
  await b.evalJs(`document.querySelector(".a-toggle").click(), true`);
  await sleep(150);
  const hidden = await b.evalJs<string>(`document.getElementById("password").type`);
  check("Show/Hide: hidden by default, aria-pressed=false, named 'show password'", before.type === "password" && before.pressed === "false" && before.label === M.showLabel, JSON.stringify(before));
  check("Show: the password is shown as text, aria-pressed=true, named 'hide password', value kept", shown.type === "text" && shown.pressed === "true" && shown.label === M.hideLabel && shown.value === "tea at four", JSON.stringify(shown));
  check("Hide: back to a password field", hidden === "password");
}

async function testWrongAndLimit(b: B) {
  const M = MSG("en").SignIn;
  await b.go("/en/sign-in");
  await b.evalJs(FILL(`nobody-${randomBytes(3).toString("hex")}@example.invalid`, "a wrong password 1"));
  const first = await b.evalJs<{ seen: { text: string; dis: string | null; ro: boolean }[]; alert: { cls: string; text: string } | null }>(SUBMIT_AND_WATCH);
  check("while signing in: the button reads the loading text and is aria-disabled, the fields are read-only (still focusable)",
    first.seen.some((s) => s.text === M.submitting && s.dis === "true" && s.ro), JSON.stringify(first.seen.slice(0, 3)));
  check("a wrong sign-in -> one generic alert", first.alert?.text === M.wrong && /a-alert-danger/.test(first.alert.cls) && (await b.evalJs<number>(`document.querySelectorAll("form.a-form [role=alert]").length`)) === 1, JSON.stringify(first.alert));
  check("...and the button is usable again", first.seen.at(-1)?.dis !== "true" && first.seen.at(-1)?.text === M.submit, JSON.stringify(first.seen.at(-1)));

  let last = first;
  for (let i = 0; i < 3 && !/a-alert-warning/.test(last.alert?.cls ?? ""); i++) last = await b.evalJs(SUBMIT_AND_WATCH);
  const prefix = M.retryIn.split("{")[0];
  const read = () => b.evalJs<{ text: string; dis: string | null }>(`(() => { const b = ${BUTTON}; return { text: b.textContent.trim(), dis: b.getAttribute("aria-disabled") }; })()`);
  const c1 = await read();
  const n1 = Number(/(\d+)/.exec(c1.text)?.[1]);
  check("the 4th try in 10 s -> the warning alert", last.alert?.text === M.limited && /a-alert-warning/.test(last.alert.cls), JSON.stringify(last.alert));
  check("...and the button shows the countdown, aria-disabled", c1.text.startsWith(prefix) && n1 >= 1 && n1 <= 10 && c1.dis === "true", JSON.stringify(c1));
  // Submitting during the countdown sends nothing.
  const sent = await b.evalJs<number>(`(() => { let n = 0; const f = window.fetch; window.fetch = (...a) => { n++; return f(...a); }; document.querySelector("form.a-form").requestSubmit(); return new Promise((r) => setTimeout(() => { window.fetch = f; r(n); }, 400)); })()`);
  check("...submitting during the countdown sends no request", sent === 0, `${sent} request(s)`);
  await sleep(1300);
  const c2 = await read();
  const n2 = Number(/(\d+)/.exec(c2.text)?.[1]);
  check("...the countdown goes down each second", n2 < n1, `${n1} -> ${n2}`);
  let back = c2;
  for (let i = 0; i < 24 && back.dis === "true"; i++) { await sleep(500); back = await read(); }
  check("...and the button comes back when it ends", back.text === M.submit && back.dis !== "true", JSON.stringify(back));
}

async function testSolid(b: B) {
  await b.media([{ name: "prefers-reduced-transparency", value: "reduce" }]);
  await b.go("/en/sign-in");
  const s = await b.evalJs<{ glass: string; filter: string; bg: string }>(`(() => { const c = getComputedStyle(document.querySelector(".a-card")); return { glass: document.getElementById("auth").dataset.glass, filter: c.backdropFilter, bg: c.backgroundColor }; })()`);
  const alpha = /rgba?\(([^)]+)\)/.exec(s.bg)?.[1].split(",").map((x) => x.trim());
  const opaque = Boolean(alpha) && (alpha!.length === 3 || Number(alpha![3]) === 1);
  check("reduced transparency: data-glass=off, the card has no backdrop-filter and an opaque fill", s.glass === "off" && (s.filter === "none" || s.filter === "") && opaque, JSON.stringify(s));
  await b.media([]);
}

async function testRtl(b: B) {
  await b.viewport(360, 780);
  await b.go("/ar/sign-in");
  const r = await b.evalJs<{ dir: string; emailDir: string; pwDir: string; toggleLeft: boolean; overflow: number }>(`(() => {
    const pw = document.getElementById("password"), t = document.querySelector(".a-toggle");
    const pr = pw.getBoundingClientRect(), tr = t.getBoundingClientRect();
    return { dir: document.documentElement.dir, emailDir: getComputedStyle(document.getElementById("email")).direction, pwDir: getComputedStyle(pw).direction,
      toggleLeft: tr.left + tr.width / 2 < pr.left + pr.width / 2, overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth }; })()`);
  check("Arabic: dir=rtl", r.dir === "rtl");
  check("Arabic: email and password are typed left-to-right", r.emailDir === "ltr" && r.pwDir === "ltr", JSON.stringify(r));
  check("Arabic: Show/Hide sits on the left of the password field", r.toggleLeft);
  check("Arabic: no horizontal overflow at 360 px", r.overflow <= 0, `${r.overflow}px`);
}

async function main() {
  const b = await browser();
  try {
    await testToggle(b);
    await testWrongAndLimit(b);
    await testSolid(b);
    await testRtl(b);
  } finally {
    await b.close();
    await prisma.rateLimit.deleteMany({ where: { key: { startsWith: `${IP}|` } } });
    const left = await prisma.rateLimit.count({ where: { key: { startsWith: `${IP}|` } } });
    console.log(`cleanup ${left === 0 ? "OK" : "LEFTOVERS"} {"rateLimitRows":${left}}`);
    if (left) failed++;
    await prisma.$disconnect();
  }
  console.log(`${passed} passed, ${failed} failed`);
  if (failed) process.exit(1);
}

main().catch((e) => {
  console.error(`FAIL  ${e instanceof Error ? e.message : String(e)}`);
  process.exit(1);
});
