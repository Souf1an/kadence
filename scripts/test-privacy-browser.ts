// The privacy page (app/[locale]/privacy) and the links to it, over HTTP and in a real browser (headless Edge, DevTools
// protocol). Run against a local production server:
//
//   npx tsx scripts/with-server.ts scripts/test-privacy-browser.ts
//   PRIVACY_SHOTS=<folder> npx tsx scripts/with-server.ts scripts/test-privacy-browser.ts     (also saves screenshots)
//
// The basket and order checks use a THROWAWAY restaurant on the dev database, deleted in `finally`.
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PRIVACY, PRIVACY_UPDATED } from "../lib/privacy-content";
import { prisma } from "../lib/prisma";
import { purgeTestData } from "./test-cleanup";

const EDGE = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const BASE = process.env.BASE_URL ?? "http://localhost:3100";
const SHOTS = process.env.PRIVACY_SHOTS;
const PORT = 9353;
const LOCALES = ["fr", "ar", "en"] as const;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

let passed = 0;
let failed = 0;
function check(label: string, ok: boolean, detail = "") {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${detail && !ok ? `  (${detail})` : ""}`);
}

async function httpChecks() {
  const other = { fr: "en", ar: "fr", en: "ar" } as const;
  // The three languages have the same sections and blocks, and nothing empty.
  const shape = (l: (typeof LOCALES)[number]) =>
    JSON.stringify([PRIVACY[l].summary.length, PRIVACY[l].sections.map((s) => [s.id, s.blocks.map((b) => ("list" in b ? `list${b.list.length}` : "table" in b ? `table${b.table.rows.map((r) => r.length).join("")}` : Object.keys(b)[0]))])]);
  check("fr, ar and en have the same sections, lists and tables", shape("fr") === shape("en") && shape("fr") === shape("ar"));
  check("no empty text in any language", LOCALES.every((l) => !JSON.stringify(PRIVACY[l]).includes('""')));

  for (const l of LOCALES) {
    // A browser that asks for ANOTHER language: the address still wins, no redirect.
    const res = await fetch(`${BASE}/${l}/privacy`, { redirect: "manual", headers: { "accept-language": other[l] } });
    const html = await res.text();
    check(`/${l}/privacy: 200 without sign-in and without a redirect`, res.status === 200 && !res.headers.get("location"), String(res.status));
    check(`/${l}/privacy: prerendered at build`, existsSync(join(".next", "server", "app", l, "privacy.html")));
    const tag = /<html[^>]*>/.exec(html)?.[0] ?? "";
    check(`/${l}/privacy: lang and dir`, tag.includes(`lang="${l}"`) && tag.includes(`dir="${l === "ar" ? "rtl" : "ltr"}"`), tag);
    check(`/${l}/privacy: title and one h1`, html.includes(`<title>${PRIVACY[l].metaTitle}</title>`) && (html.match(/<h1[\s>]/g) ?? []).length === 1);
    const visible = html.replace(/<(script|style)\b[\s\S]*?<\/\1>/g, " ");
    check(`/${l}/privacy: no [À VALIDER], no missing translation`, !/VALIDER|MISSING_MESSAGE|>(Landing|Menu)\.\w+</.test(visible));
    check(`/${l}/privacy: the fixed update date`, visible.includes(`dateTime="${PRIVACY_UPDATED}"`) || visible.includes(`datetime="${PRIVACY_UPDATED}"`));
    const reference = PRIVACY[l].reference;
    check(`/${l}/privacy: ${l === "fr" ? "no translation notice" : "says the French version is the reference"}`, l === "fr" ? !reference : !!reference && visible.includes(reference));
    check(`/${l}/privacy: a link to each language of this page`, LOCALES.every((x) => new RegExp(`<a href="/${x}/privacy" lang="${x}"`).test(html)));
    check(`/${l}/privacy: no analytics script`, !/\/_vercel\/|vercel-scripts|vercel-insights/.test(html));

    const count = async (path: string) => ((await (await fetch(BASE + path)).text()).match(new RegExp(`href="/${l}/privacy"`, "g")) ?? []).length;
    check(`/${l}: landing footer and demo section link to it`, (await count(`/${l}`)) === 2);
    check(`/${l}/sign-in links to it`, (await count(`/${l}/sign-in`)) === 1);
    // The invitation page is rendered per request; its shell (with this link) is in the answer.
    check(`/${l}/invite/… links to it`, (await count(`/${l}/invite/${"a".repeat(43)}`)) >= 1);
  }
}

async function main() {
  await httpChecks();

  const suffix = randomBytes(4).toString("hex");
  const profile = mkdtempSync(join(tmpdir(), "kadence-privacy-"));
  let restaurantId = "";
  const edge = spawn(EDGE, ["--headless=new", "--disable-gpu", "--no-first-run", "--disable-extensions", "--hide-scrollbars", `--user-data-dir=${profile}`, `--remote-debugging-port=${PORT}`, "about:blank"], { stdio: "ignore" });
  try {
    const r = await prisma.restaurant.create({ data: { name: `Privacy ${suffix}`, slug: `privacy-test-${suffix}` } });
    restaurantId = r.id;
    const table = await prisma.diningTable.create({ data: { restaurantId, number: 2, code: randomBytes(8).toString("hex").slice(0, 12) } });
    const category = await prisma.category.create({ data: { restaurantId, name: "Mains" } });
    await prisma.menuItem.create({ data: { restaurantId, categoryId: category.id, name: "Soup", price: 3000 } });

    type Target = { id: string; type: string; url: string; webSocketDebuggerUrl: string };
    const targets = async () => ((await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()) as Target[]).filter((t) => t.type === "page");
    let first: Target | undefined;
    for (let i = 0; i < 40 && !first; i++) {
      await sleep(250);
      try {
        first = (await targets())[0];
      } catch {
        /* not up yet */
      }
    }
    if (!first) throw new Error("no DevTools endpoint");
    const ws = new WebSocket(first.webSocketDebuggerUrl);
    await new Promise((res) => ws.addEventListener("open", res));
    let id = 0;
    const insights: string[] = [];
    const errors: string[] = [];
    const pending = new Map<number, (m: { result?: unknown; error?: { message: string } }) => void>();
    ws.addEventListener("message", (e) => {
      const m = JSON.parse(String(e.data));
      if (m.id) return pending.get(m.id)?.(m);
      if (m.method === "Network.requestWillBeSent" && String(m.params.request.url).includes("/_vercel/")) insights.push(m.params.request.url);
      if (m.method === "Runtime.exceptionThrown") errors.push(String(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text).slice(0, 200));
    });
    const send = <T = unknown>(method: string, params: object = {}) =>
      new Promise<T>((res, rej) => {
        const i = ++id;
        pending.set(i, (m) => (m.error ? rej(new Error(`${method}: ${m.error.message}`)) : res(m.result as T)));
        ws.send(JSON.stringify({ id: i, method, params }));
      });
    const js = async <T = unknown>(expression: string) =>
      (await send<{ result: { value: T } }>("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true })).result.value;
    const until = async (expression: string, ms = 20_000) => {
      for (let t = 0; t < ms; t += 250) {
        try {
          if (await js<boolean>(expression)) return true;
        } catch {
          /* the document is being replaced */
        }
        await sleep(250);
      }
      return false;
    };
    const go = async (path: string) => {
      await send("Page.navigate", { url: BASE + path });
      await sleep(400);
      await until("document.readyState==='complete'");
      await js("document.fonts.ready.then(() => true)");
      await sleep(600);
    };
    const viewport = (width: number, height: number) => send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: width < 768 });
    const scheme = (value: "light" | "dark") => send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value }] });
    // A real mouse click (a script's .click() is not a user gesture for a new tab).
    const click = async (selector: string) => {
      await js(`document.querySelector(${JSON.stringify(selector)}).scrollIntoView({ block: "center", behavior: "instant" })`);
      await sleep(300);
      const p = await js<{ x: number; y: number }>(`(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
      for (const type of ["mousePressed", "mouseReleased"]) await send("Input.dispatchMouseEvent", { type, ...p, button: "left", clickCount: 1 });
    };
    // Clicks a link that opens a new tab; returns the new tab's path and closes it. The first tab stays where it was.
    const openedByClick = async (selector: string) => {
      const before = new Set((await targets()).map((t) => t.id));
      await click(selector);
      let opened: Target | undefined;
      for (let i = 0; i < 40 && !opened; i++) {
        await sleep(250);
        opened = (await targets()).find((t) => !before.has(t.id) && t.url.includes("/privacy"));
      }
      if (!opened) return "";
      await fetch(`http://127.0.0.1:${PORT}/json/close/${opened.id}`);
      await sleep(400);
      await send("Page.bringToFront");
      return new URL(opened.url).pathname;
    };

    await send("Page.enable");
    await send("Runtime.enable");
    await send("Network.enable");

    // ---- The page: widths, themes, no analytics ----
    if (SHOTS) mkdirSync(SHOTS, { recursive: true });
    for (const l of LOCALES) {
      for (const theme of ["light", "dark"] as const) {
        await scheme(theme);
        for (const [width, height, name] of [[1280, 900, "desktop"], [390, 844, "390"], [360, 780, "360"]] as const) {
          await viewport(width, height);
          await go(`/${l}/privacy`);
          const fit = await js<{ page: number; out: string[]; theme: string }>(`(() => { const w = document.documentElement.clientWidth;
            const out = [...document.querySelectorAll("main *, header .l-bar, header .l-bar *:not(.sr-only), footer *")].filter((e) => !e.closest("thead, .sr-only, .l-lang-pop, svg"))
              .filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && (r.left < -1 || r.right > w + 1); }).map((e) => e.tagName + "." + e.className).slice(0, 5);
            return { page: document.documentElement.scrollWidth - w, out, theme: document.documentElement.getAttribute("data-theme") }; })()`);
          check(`/${l}/privacy ${theme} ${width} px: no sideways scroll, nothing outside the screen`, fit.page <= 0 && fit.out.length === 0 && fit.theme === theme, JSON.stringify(fit));
          if (SHOTS && name !== "360") {
            const shot = await send<{ data: string }>("Page.captureScreenshot", { format: "png", captureBeyondViewport: true });
            writeFileSync(join(SHOTS, `privacy-${l}-${theme}-${name}.png`), Buffer.from(shot.data, "base64"));
          }
        }
      }
    }
    await scheme("light");
    await viewport(390, 844);
    await go("/fr/privacy");
    check("phone: a table row is a card with its column names", await js<boolean>(`(() => { const td = document.querySelector("main td"); return getComputedStyle(td).display === "block" && getComputedStyle(td, "::before").content.includes("Entreprise"); })()`));
    await click(".l-lang-trigger");
    await until(`!document.querySelector(".l-lang-pop").hidden`);
    await click('.l-lang-pop a[lang="ar"]');
    check("the language menu goes to the same page in the other language", await until(`location.pathname === "/ar/privacy" && document.documentElement.dir === "rtl"`));
    check("no analytics request from the privacy page", insights.length === 0, insights.join());
    check("no page error", errors.length === 0, errors.join(" | "));

    // ---- Screenshots of the places that link to the page (by eye) ----
    if (SHOTS) {
      for (const [name, path, selector] of [["landing-footer", "/fr", "footer a[href$='/privacy']"], ["landing-demo", "/fr", ".l-demo-privacy"], ["sign-in", "/fr/sign-in", ".a-legal"], ["invite", `/ar/invite/${"a".repeat(43)}`, ".a-legal"]] as const) {
        await go(path);
        await js(`document.querySelector(${JSON.stringify(selector)}).scrollIntoView({ block: "center", behavior: "instant" })`);
        await sleep(500);
        writeFileSync(join(SHOTS, `link-${name}-390.png`), Buffer.from((await send<{ data: string }>("Page.captureScreenshot", { format: "png" })).data, "base64"));
      }
    }

    // ---- Sign-in: the link opens a new tab, the typed e-mail stays ----
    await go("/en/sign-in");
    await js(`(() => { const i = document.querySelector('input[type="email"]'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(i, "typed@example.com"); i.dispatchEvent(new Event("input", { bubbles: true })); })()`);
    check("sign-in: the link opens the page in a new tab", (await openedByClick(".a-legal a")) === "/en/privacy");
    check("sign-in: what was typed is still there", (await js<string>(`document.querySelector('input[type="email"]').value`)) === "typed@example.com" && (await js<string>("location.pathname")) === "/en/sign-in");

    // ---- Customer menu: basket and order tracking survive ----
    for (const l of LOCALES) {
      await js("sessionStorage.clear()"); // the basket survives a reload: start each language empty
      await go(`/${l}/r/${r.slug}/t/${table.code}`);
      await until("!!document.querySelector('.cg-menu li')");
      await js("window.__same = 1");
      await js(`document.querySelector(".cg-act button").click()`);
      await until("!!document.querySelector('.cg-cartbar')");
      const basket = await js<string>(`document.querySelector(".cg-cartbar").textContent`);
      check(`/${l} menu: the link opens the page in a new tab`, (await openedByClick(".cg-legal a")) === `/${l}/privacy`);
      check(`/${l} menu: the basket is unchanged, the menu was never left`, (await js<number>("window.__same ?? 0")) === 1 && (await js<string>(`document.querySelector(".cg-cartbar")?.textContent ?? ""`)) === basket, basket);
      // The link is above the fixed basket bar when scrolled to the end.
      await js("window.scrollTo(0, document.documentElement.scrollHeight)");
      await sleep(300);
      if (SHOTS) writeFileSync(join(SHOTS, `link-menu-${l}-390.png`), Buffer.from((await send<{ data: string }>("Page.captureScreenshot", { format: "png" })).data, "base64"));
      check(`/${l} menu: the basket bar does not cover the link`, await js<boolean>(`document.querySelector(".cg-legal a").getBoundingClientRect().bottom <= document.querySelector(".cg-cartbar").getBoundingClientRect().top`));
    }

    await js("sessionStorage.clear()");
    await go(`/en/r/${r.slug}/t/${table.code}`);
    await js(`document.querySelector(".cg-act button").click()`);
    await until("!!document.querySelector('.cg-cartbar button')");
    await js(`document.querySelector(".cg-cartbar button").click()`);
    await until("!!document.querySelector('dialog[open] [data-place-order]')");
    await js(`document.querySelector("dialog[open] [data-place-order]").click()`);
    const tracking = "!!document.querySelector('[data-confirmation]')";
    check("order placed: the tracking screen shows", await until(`${tracking} && !document.querySelector('dialog[open]')`));
    check("tracking: the link opens the page in a new tab", (await openedByClick(".cg-legal a")) === "/en/privacy");
    check("tracking: still on screen", await js<boolean>(tracking));
    // A browser that ignores new tabs: the SAME tab opens the page, then Back.
    await js(`document.querySelector(".cg-legal a").removeAttribute("target")`);
    await click(".cg-legal a");
    check("same tab: the link opens the page in this tab", await until(`location.pathname === "/en/privacy"`));
    await js("history.back()");
    check("same tab, Back: the order tracking is intact", await until(`location.pathname.includes("/r/") && ${tracking}`));
    // Same tab with the BASKET (nothing sent yet).
    await js(`document.querySelector("[data-confirmation] > button:last-of-type")?.click()`);
    await js(`[...document.querySelectorAll("[data-confirmation] > button")].at(-1).click()`);
    await until("!document.querySelector('[data-confirmation]')");
    await until("!!document.querySelector('.cg-act button')");
    await js(`document.querySelector(".cg-act button").click()`);
    await until("!!document.querySelector('.cg-cartbar')");
    await js(`document.querySelector(".cg-legal a").removeAttribute("target")`);
    await click(".cg-legal a");
    await until(`location.pathname === "/en/privacy"`);
    await js("history.back()");
    await until(`location.pathname.includes("/r/")`);
    await sleep(1500);
    const kept = await js<boolean>(`!!document.querySelector(".cg-cartbar")`);
    check("same tab, Back: the basket is intact", kept);
    ws.close();
  } finally {
    edge.kill();
    if (restaurantId) {
      const left = await purgeTestData(prisma, { restaurantIds: [restaurantId] });
      check("throwaway restaurant deleted, nothing left", Object.values(left).every((n) => n === 0), JSON.stringify(left));
    }
    await prisma.$disconnect();
    await sleep(1500);
    try {
      rmSync(profile, { recursive: true, force: true });
    } catch {
      /* the profile is in the temp folder */
    }
  }
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}
main().catch((e) => {
  console.error("test-privacy-browser crashed", (e as Error).message);
  process.exit(1);
});
