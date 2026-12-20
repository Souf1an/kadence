// Vercel Web Analytics in a real browser (headless Edge, DevTools protocol), against a local production server:
//
//   normal build (expects nothing anywhere):   npx tsx scripts/with-server.ts scripts/test-analytics-browser.ts
//   Vercel production build:  VERCEL_ENV=production npm run build, then
//                             ANALYTICS_EXPECT=on npx tsx scripts/with-server.ts scripts/test-analytics-browser.ts
//
// /_vercel/insights/* exists only on Vercel and its real script stays silent in headless browsers, so requests to it
// are answered here: the script by a STUB that is harsher than the real one (it also sends the full URL after every
// in-app navigation), the collection calls by recording what would have left. What Vercel's own script adds is not
// tested here. One demo owner sign-in (dev database); its session row is deleted afterwards.
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { prisma } from "../lib/prisma";

const EDGE = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const BASE = process.env.BASE_URL ?? "http://localhost:3100";
const ON = process.env.ANALYTICS_EXPECT === "on";
const PORT = 9343;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

let passed = 0;
let failed = 0;
function check(label: string, ok: boolean, detail = "") {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${detail && !ok ? `  (${detail})` : ""}`);
}

const STUB = `(()=>{const s=document.currentScript;let before=(e)=>e;
const send=(route)=>{const e=before({type:"pageview",url:location.href});if(e===null||e===false)return;
const body={o:e?e.url:location.href,dp:route};if(document.referrer&&!document.referrer.includes(location.host))body.r=document.referrer;
fetch(s.dataset.viewEndpoint,{method:"POST",keepalive:true,body:JSON.stringify(body)})};
window.va=(c,p)=>{if(c==="beforeSend")before=p;if(c==="pageview")send(p&&p.route)};
(window.vaq||[]).forEach(([c,p])=>window.va(c,p));window.__vaStub=true;
const push=history.pushState.bind(history);history.pushState=(...a)=>{push(...a);send()};addEventListener("popstate",()=>send())})()`;

type Cdp = {
  result?: { value?: unknown };
  exceptionDetails?: { text: string; exception?: { description?: string } };
  userAgent?: string;
  cookies?: { name: string; domain: string; value: string }[];
};
type CdpMessage = { id?: number; result?: unknown; error?: { message: string }; method?: string; params?: { requestId?: string; request?: { url: string; postData?: string }; exceptionDetails?: { text: string; exception?: { description?: string } } } };

async function main() {
  const profile = mkdtempSync(join(tmpdir(), "kadence-analytics-"));
  const edge = spawn(EDGE, ["--headless=new", "--disable-gpu", "--no-first-run", "--disable-extensions", "--window-size=1280,900", `--user-data-dir=${profile}`, `--remote-debugging-port=${PORT}`, "about:blank"], { stdio: "ignore" });
  let token = "";
  try {
    let wsUrl = "";
    for (let i = 0; i < 40 && !wsUrl; i++) {
      await sleep(250);
      try {
        wsUrl = ((await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()) as { type: string; webSocketDebuggerUrl: string }[]).find((t) => t.type === "page")?.webSocketDebuggerUrl ?? "";
      } catch {
        /* not up yet */
      }
    }
    if (!wsUrl) throw new Error("no DevTools endpoint");
    const ws = new WebSocket(wsUrl);
    await new Promise((res) => ws.addEventListener("open", res));
    let id = 0;
    let blocked = false;
    const sent: { o: string; raw: string }[] = [];
    let insightRequests: string[] = [];
    const errors: string[] = [];
    const pending = new Map<number, (m: CdpMessage) => void>();
    const send = <T = Cdp>(method: string, params: object = {}) =>
      new Promise<T>((res, rej) => {
        const i = ++id;
        pending.set(i, (m) => (m.error ? rej(new Error(`${method}: ${m.error.message}`)) : res(m.result as T)));
        ws.send(JSON.stringify({ id: i, method, params }));
      });
    ws.addEventListener("message", (e) => {
      const m = JSON.parse(String(e.data)) as CdpMessage;
      if (m.id) return pending.get(m.id)?.(m);
      if (m.method === "Runtime.exceptionThrown") errors.push(String(m.params!.exceptionDetails!.exception?.description ?? m.params!.exceptionDetails!.text).slice(0, 200));
      if (m.method === "Network.requestWillBeSent" && m.params!.request!.url.includes("/_vercel/")) insightRequests.push(new URL(m.params!.request!.url).pathname);
      if (m.method !== "Fetch.requestPaused") return;
      const requestId = m.params!.requestId!;
      const request = m.params!.request!;
      const path = new URL(request.url).pathname;
      if (path.endsWith("/script.js")) {
        if (blocked) return void send("Fetch.failRequest", { requestId, errorReason: "BlockedByClient" });
        return void send("Fetch.fulfillRequest", { requestId, responseCode: 200, responseHeaders: [{ name: "content-type", value: "application/javascript" }], body: Buffer.from(STUB).toString("base64") });
      }
      const raw = String(request.postData ?? "");
      let o = `unreadable ${path}`;
      try {
        o = JSON.parse(raw).o;
      } catch {
        /* recorded as unreadable, which fails the checks */
      }
      sent.push({ o, raw });
      void send("Fetch.fulfillRequest", { requestId, responseCode: 200 });
    });
    await send("Page.enable");
    await send("Runtime.enable");
    await send("Network.enable");
    await send("Fetch.enable", { patterns: [{ urlPattern: "*/_vercel/*" }] });
    const ua = (await send("Browser.getVersion")).userAgent!.replace("Headless", "");
    await send("Network.setUserAgentOverride", { userAgent: ua, acceptLanguage: "en" });
    await send("Page.addScriptToEvaluateOnNewDocument", { source: "window.__cls=0;new PerformanceObserver((l)=>{for(const e of l.getEntries())if(!e.hadRecentInput)window.__cls+=e.value}).observe({type:'layout-shift',buffered:true})" });

    const js = async <T = unknown>(expression: string) => {
      const r = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
      if (r.exceptionDetails) throw new Error(`page script: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`);
      return r.result?.value as T;
    };
    const until = async (expression: string, ms = 20000) => {
      const end = Date.now() + ms;
      while (Date.now() < end) {
        try {
          if (await js(expression)) return true;
        } catch {
          /* the document is being replaced */
        }
        await sleep(200);
      }
      return false;
    };
    const reset = () => {
      sent.length = 0;
      insightRequests = [];
    };
    const go = async (path: string) => {
      reset();
      await send("Page.navigate", { url: BASE + path });
      await sleep(300);
      await until("document.readyState==='complete'");
      await sleep(1500);
    };
    const hasScript = () => js<boolean>(`!!document.querySelector('script[src*="/_vercel/"], script[src*="vercel-scripts"], script[src*="vercel-insights"]')`);
    const siteCookies = async () => (await send("Network.getAllCookies")).cookies!.filter((c) => c.domain === "localhost").map((c) => c.name);
    const shown = () => JSON.stringify(sent.map((s) => s.o));
    const layout = () => js<string>(`JSON.stringify(['h1','#demo','#contact','footer'].map((q)=>{const r=document.querySelector(q).getBoundingClientRect();return [Math.round(r.left),Math.round(r.top+scrollY),Math.round(r.width),Math.round(r.height)]}))`);

    console.log(`== expecting analytics ${ON ? "ON (Vercel production build)" : "OFF (local or preview build)"}`);
    const layouts: Record<string, string> = {};
    for (const l of ["fr", "en", "ar"]) {
      await go(`/${l}?utm_source=x&secret=1#contact`);
      if (ON) {
        check(`/${l}: the script is on the page`, await hasScript());
        check(`/${l}: one page view, without query or hash`, sent.length === 1 && sent[0].o === `${BASE}/${l}`, shown());
        check(`/${l}: nothing secret in the body`, sent.every((s) => !s.raw.includes("secret")));
        check(`/${l}: same-origin paths, history tracking left off`, await js(`(()=>{const s=document.querySelector('script[src="/_vercel/insights/script.js"]');return !!s&&s.dataset.viewEndpoint==='/_vercel/insights/view'&&!!s.dataset.disableAutoTrack})()`));
      } else {
        check(`/${l}: no script and no request`, !(await hasScript()) && insightRequests.length === 0 && sent.length === 0, insightRequests.join());
      }
      await go(`/${l}`);
      layouts[l] = await layout();
      const stored = await js<string[]>("[...Object.keys(localStorage), ...Object.keys(sessionStorage)]");
      check(`/${l}: nothing in localStorage or sessionStorage`, stored.length === 0, stored.join());
      const cookies = (await siteCookies()).filter((n) => n !== "NEXT_LOCALE"); // next-intl's language cookie
      check(`/${l}: no cookie added`, cookies.length === 0 && (await js<string>("document.cookie")).split(";").every((c) => !c.trim() || c.trim().startsWith("NEXT_LOCALE=")), cookies.join());
    }

    // Blocked script: same page.
    blocked = true;
    for (const l of ["fr", "en", "ar"]) {
      errors.length = 0;
      await go(`/${l}`);
      check(`/${l} with the script blocked: same layout`, (await layout()) === layouts[l], `${await layout()} != ${layouts[l]}`);
      check(`/${l} with the script blocked: no layout shift, no error`, (await js<number>("window.__cls")) < 0.001 && errors.length === 0, `${await js("window.__cls")} ${errors.join()}`);
    }
    blocked = false;
    errors.length = 0;

    // In-app navigation from the landing page: the script stays in the document, the filter must hold.
    await go("/en");
    await js("window.__marker=1");
    for (const path of ["/en/sign-in?next=secret#h", "/en/privacy", "/en/r/demo/t/demotable1", "/en/invite/" + "a".repeat(43)]) {
      reset();
      await js(`window.next.router.push(${JSON.stringify(path)})`);
      const arrived = await until(`location.pathname===${JSON.stringify(path.split(/[?#]/)[0])}`);
      await sleep(2000);
      const same = await js<boolean>("window.__marker===1");
      check(`in-app navigation to ${path.split(/[?#]/)[0].slice(0, 30)}: ${same ? "same document" : "full load"}, nothing sent`, arrived && sent.length === 0, `arrived ${arrived}, ${shown()}`);
      if (path.startsWith("/en/sign-in") && ON) check("that navigation really kept the script (same document)", same && (await js<boolean>("!!window.__vaStub")));
    }

    // The demo sign-in button on the landing page, then every signed-in page.
    await go("/en");
    reset();
    await js(`document.querySelector('form[action="/api/demo-login"] [value="owner"]').closest('form').requestSubmit(document.querySelector('form[action="/api/demo-login"] button[value="owner"]')??undefined)`);
    const inDemo = await until("location.pathname==='/en/kitchen/demo/stats'", 30000);
    await sleep(2500);
    check("landing → demo owner: signed in", inDemo, await js("location.pathname+location.search"));
    check("landing → demo owner: nothing sent, no script", sent.length === 0 && !(await hasScript()), shown());
    token = decodeURIComponent((await send("Network.getAllCookies")).cookies!.find((c) => c.name === "better-auth.session_token")?.value ?? "").split(".")[0];
    check("no cookie but the sign-in and language cookies", (await siteCookies()).every((n) => n === "better-auth.session_token" || n === "NEXT_LOCALE"), (await siteCookies()).join());

    const absent = [
      "/en/kitchen/demo", "/en/kitchen/demo/stats", "/en/kitchen/demo/menu", "/en/kitchen/demo/inventory", "/en/kitchen/demo/tables",
      "/en/kitchen/demo/tables/print", "/en/kitchen/demo/team", "/fr/kitchen/demo", "/ar/r/demo/t/demotable1", "/en/r/demo/t/demotable1",
      "/en/sign-in", "/en/invite/" + "a".repeat(43), "/en/no-such-page", "/fr/privacy", "/en/privacy", "/ar/privacy",
    ];
    for (const path of absent) {
      await go(path);
      const at = await js<string>("location.pathname");
      check(`${path.slice(0, 40)}: no script, no request`, at === path && !(await hasScript()) && insightRequests.length === 0 && sent.length === 0, `at ${at}; ${insightRequests.join()}`);
    }
    ws.close();
  } finally {
    edge.kill();
    if (token) {
      const gone = await prisma.session.deleteMany({ where: { token } });
      check("the demo session this run created is deleted", gone.count === 1, String(gone.count));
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
  console.error("test-analytics-browser crashed", (e as Error).message);
  process.exit(1);
});
