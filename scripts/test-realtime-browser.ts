// The kitchen board in a real browser (the installed Edge, headless, temporary profile; only that process is
// stopped): new orders arrive live, without a live channel by the 30-second refresh, and after a lost network
// and a sleep; never a duplicate, never one missing.
//   npx tsx scripts/with-server.ts scripts/test-realtime-browser.ts                        private channel
//   npx tsx scripts/with-server.ts --server-env SUPABASE_JWT_PRIVATE_KEY= scripts/test-realtime-browser.ts
//                                                                                          public, as before
// RT_LONG=1: ONLY the long run (25 minutes, the server's normal 10-minute tokens): orders at about 1, 12 and 24
//   minutes, each placed 3 s after a 30-second refresh so the next one is 27 s away: only the ping can bring it.
//   With the fault preload (see test-board-recovery.ts for the two --server-env) the database also fails,
//   SIMULATED, for 60 s from minute 5.
// RT_NO_PING=1: the private channel is expected NOT to work (key not imported): only the refresh is checked.
// Without a key on a database that no longer sends the public ping, the same happens by itself.
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { prisma } from "../lib/prisma";
import { SIGNING_KEY_VARIABLE } from "../lib/realtime-token";
import { kitchenTopic } from "../lib/realtime-topic";
import { reportFailure, startStep } from "./test-report";
import { signIn } from "./action-form";
import { insertOrder, makeWorld } from "./realtime-fixture";

const EDGE = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const BASE = process.env.BASE_URL ?? "http://localhost:3100";
const ORIGIN = (process.env.BETTER_AUTH_URL ?? BASE).replace(/\/+$/, "");
const PORT = 9348;
const FAULT = ".next/kadence-fault"; // the path the server is given
const canFail = (process.env.WITH_SERVER_ENV_NAMES ?? "").split(",").includes("KADENCE_FAULT_FILE");
const noKey = (process.env.WITH_SERVER_ENV_NAMES ?? "").split(",").includes(SIGNING_KEY_VARIABLE);
// Also true without a key once the database has stopped sending the public ping (kitchen_ping_private_only).
let noPing = process.env.RT_NO_PING === "1";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

let checks = 0;
let failures = 0;
function check(label: string, ok: boolean, detail = "") {
  checks++;
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${detail ? `  (${detail})` : ""}`);
}

async function browser() {
  const profile = mkdtempSync(join(tmpdir(), "kadence-rt-"));
  const edge = spawn(EDGE, ["--headless=new", "--disable-gpu", "--no-first-run", "--disable-extensions", `--user-data-dir=${profile}`, `--remote-debugging-port=${PORT}`, "about:blank"], { stdio: "ignore" });
  let target: { webSocketDebuggerUrl: string } | undefined;
  for (let i = 0; i < 40 && !target; i++) {
    await sleep(250);
    try {
      target = ((await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()) as { type: string; webSocketDebuggerUrl: string }[]).find((t) => t.type === "page");
    } catch { /* not up yet */ }
  }
  if (!target) {
    edge.kill();
    throw new Error("no DevTools endpoint");
  }
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((res) => ws.addEventListener("open", res));
  let id = 0;
  const pending = new Map<number, (m: { result?: unknown; error?: { message: string } }) => void>();
  const seen = { pings: 0, privateJoins: 0, tokenRequests: 0, documents: 0, socketsClosed: 0 };
  // When each ping arrived (and on which topic) and when each board refresh was asked for.
  const pingLog: { at: number; topic: string }[] = [];
  const refreshes: number[] = [];
  ws.addEventListener("message", (e) => {
    const m = JSON.parse(String(e.data));
    if (m.id) return pending.get(m.id)?.(m);
    const frame = m.params?.response;
    const text = frame ? (frame.opcode === 2 ? Buffer.from(frame.payloadData, "base64").toString("utf8") : String(frame.payloadData)) : "";
    if (m.method === "Network.webSocketFrameReceived" && text.includes("orders_changed")) {
      seen.pings++;
      pingLog.push({ at: Date.now(), topic: /realtime:kitchen:[A-Za-z0-9_-]+:orders/.exec(text)?.[0] ?? "?" });
    }
    if (m.method === "Network.webSocketClosed") seen.socketsClosed++;
    if (m.method === "Network.webSocketFrameSent" && text.includes("phx_join") && /"private":\s*true/.test(text)) seen.privateJoins++;
    if (m.method === "Network.requestWillBeSent") {
      if (m.params.request.url.endsWith("/api/realtime-token")) seen.tokenRequests++;
      if (m.params.type === "Document") seen.documents++;
      else if (m.params.request.url.includes("/kitchen/")) refreshes.push(Date.now()); // router.refresh()
    }
  });
  const send = <T>(method: string, params: object = {}) =>
    new Promise<T>((res, rej) => {
      const i = ++id;
      const t = setTimeout(() => rej(new Error(`${method}: no answer in 30 s`)), 30_000);
      pending.set(i, (m) => { clearTimeout(t); if (m.error) rej(new Error(`${method}: ${m.error.message}`)); else res(m.result as T); });
      ws.send(JSON.stringify({ id: i, method, params }));
    });
  await send("Page.enable");
  await send("Network.enable");
  const evalJs = async <T>(expression: string) => (await send<{ result: { value: T } }>("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true })).result.value;
  const offline = (value: boolean) => send("Network.emulateNetworkConditions", { offline: value, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
  const close = async () => {
    try { await send("Browser.close"); } catch { /* already gone */ }
    ws.close();
    edge.kill();
    await sleep(500);
    try { rmSync(profile, { recursive: true, force: true }); } catch { /* still locked: a temporary folder */ }
  };
  return { send, evalJs, offline, seen, pingLog, refreshes, close };
}

async function main() {
  const [fn] = await prisma.$queryRaw<{ publicPing: boolean }[]>`select prosrc ~ 'false' as "publicPing" from pg_proc where proname = 'notify_orders_changed'`;
  if (noKey && !fn?.publicPing) {
    noPing = true;
    console.log("INFO  this database sends the private ping only: without a key, only the 30 s refresh is checked");
  }
  const world = await makeWorld();
  let page: Awaited<ReturnType<typeof browser>> | null = null;
  const scenario = async () => {
    const { a, users } = world;
    page = await browser();
    const p = page;
    const cookie = await signIn(BASE, ORIGIN, users.kitchen.email, users.kitchen.password, "203.0.113.90");
    for (const pair of cookie.split("; ").filter(Boolean)) {
      const i = pair.indexOf("=");
      await p.send("Network.setCookie", { name: pair.slice(0, i), value: pair.slice(i + 1), url: BASE });
    }
    await p.send("Page.navigate", { url: `${BASE}/en/kitchen/${a.slug}` });

    let placed = 0;
    const order = async () => {
      await insertOrder(a);
      placed++;
    };
    const tickets = () => p.evalJs<number>("document.querySelectorAll('.board-col .ticket-head').length");
    // Seconds until the board shows every order placed so far; null after `limit` seconds.
    const appears = async (limit: number) => {
      const t0 = Date.now();
      while (Date.now() - t0 < limit * 1000) {
        if ((await tickets()) >= placed) return (Date.now() - t0) / 1000;
        await sleep(200);
      }
      return null;
    };
    const liveCheck = async (label: string) => {
      const pings = p.seen.pings;
      await order();
      const s = await appears(40);
      check(`${label}: the order appears`, s !== null, `${s?.toFixed(1)} s`);
      await sleep(1_000);
      if (!noPing) check(`${label}: it came with a live ping, within 8 s`, p.seen.pings > pings && s !== null && s < 8, `${p.seen.pings - pings} ping(s), ${s?.toFixed(1)} s`);
    };

    startStep("first load");
    for (let i = 0; i < 60 && !(await p.evalJs<boolean>("!!document.querySelector('.board')")); i++) await sleep(250);
    await sleep(6_000);
    if (noKey) check("no signing key: no private join and no token request (as before)", p.seen.privateJoins === 0 && p.seen.tokenRequests === 0, `${p.seen.privateJoins}, ${p.seen.tokenRequests}`);
    else check("signing key set: the board asks for a token and joins privately", p.seen.tokenRequests >= 1 && (noPing || p.seen.privateJoins >= 1), `${p.seen.tokenRequests} request(s), ${p.seen.privateJoins} join(s)`);

    if (process.env.RT_LONG === "1") {
      startStep("25 minutes");
      const loaded = Date.now();
      const stamp = (t: number) => `${((t - loaded) / 60_000).toFixed(1)} min`;
      const failFor60s = async () => {
        await sleep(Math.max(0, loaded + 5 * 60_000 - Date.now()));
        const [documents, before] = [p.seen.documents, await tickets()];
        const message = () => p.evalJs<boolean>("!!document.querySelector('[data-board-lost]')");
        writeFileSync(FAULT, "");
        console.log(`INFO  simulated failure ON at ${stamp(Date.now())}`);
        await sleep(45_000);
        check("minute 5, 45 s into the failure: the last orders stay, with the message, no page load", (await message()) && (await tickets()) === before && p.seen.documents === documents, `${await tickets()} of ${before} tickets`);
        await sleep(15_000);
        rmSync(FAULT, { force: true });
        const t0 = Date.now();
        while (Date.now() - t0 < 60_000 && (await message())) await sleep(500);
        check("after the failure: the message goes by itself", !(await message()), `${((Date.now() - t0) / 1000).toFixed(1)} s`);
      };
      for (const minute of [1, 12, 24]) {
        if (minute === 12 && canFail) await failFor60s();
        await sleep(Math.max(0, loaded + minute * 60_000 - 40_000 - Date.now()));
        // Wait for a refresh that no ping caused: that is the 30 s timer.
        let timerAt = 0;
        for (let i = 0; i < 400 && !timerAt; i++) {
          const last = p.refreshes.at(-1) ?? 0;
          if (Date.now() - last < 500 && !p.pingLog.some((x) => Math.abs(last - x.at) < 4_000)) timerAt = last;
          else await sleep(200);
        }
        check(`minute ${minute}: a 30 s timer refresh was seen first`, timerAt > 0);
        const onScreen = await p.evalJs<string>("document.querySelector('.board') ? 'board' : document.querySelector('[role=alert]') ? 'ERROR PAGE' : location.pathname");
        console.log(`INFO  minute ${minute}: on screen before the order: ${onScreen}`);
        await sleep(3_000);
        const [pings, t0] = [p.pingLog.length, Date.now()];
        await order();
        const shown = await appears(40);
        const ping = p.pingLog[pings];
        const refresh = ping && p.refreshes.find((r) => r >= ping.at);
        const sinceTimer = (t0 - timerAt) / 1000;
        console.log(`INFO  order at ${stamp(t0)}: ping ${ping ? `+${((ping.at - t0) / 1000).toFixed(2)} s on ${ping.topic === `realtime:${kitchenTopic(a.id)}` ? "this restaurant's topic" : ping.topic}` : "none"}, refresh ${refresh ? `+${((refresh - t0) / 1000).toFixed(2)} s` : "none"}, on screen +${shown?.toFixed(1)} s; last timer refresh ${sinceTimer.toFixed(1)} s earlier, next due ${(30 - sinceTimer).toFixed(1)} s later`);
        check(`minute ${minute}: live, not by the timer (ping on the private topic, on screen within 8 s, timer over 20 s away)`, !!ping && ping.topic === `realtime:${kitchenTopic(a.id)}` && shown !== null && shown < 8 && 30 - sinceTimer > 20);
      }
      await sleep(Math.max(0, loaded + 25 * 60_000 - Date.now()));
      check("25 minutes: tokens renewed twice or more, no page load, one private join", p.seen.tokenRequests >= 3 && p.seen.documents === 1, `${p.seen.tokenRequests} token requests, ${p.seen.documents} page load(s), ${p.seen.privateJoins} private join(s), ${p.seen.socketsClosed} socket(s) closed`);
      check("every order once", (await tickets()) === placed, `${await tickets()} of ${placed}`);
      return;
    }

    startStep("live");
    await liveCheck("open board");

    if (noPing) {
      startStep("no live channel");
      const pings = p.seen.pings;
      await order();
      const s = await appears(45);
      check("realtime refused: the order still appears by the 30 s refresh", s !== null && p.seen.pings === pings, `${s?.toFixed(1)} s`);
    } else {
      // Realtime down: only the private channel has a token to block. A reload with the token blocked is a
      // board that cannot open its channel.
      if (!noKey) {
        startStep("realtime down");
        await p.send("Network.setBlockedURLs", { urls: ["*/api/realtime-token*"] });
        await p.send("Page.reload");
        await sleep(6_000);
        const pings = p.seen.pings;
        await order();
        const s = await appears(45);
        check("token unreachable: the order still appears by the 30 s refresh", s !== null && p.seen.pings === pings, `${s?.toFixed(1)} s`);
        await p.send("Network.setBlockedURLs", { urls: [] });
        await sleep(35_000);
        await liveCheck("token reachable again, no reload");
      }

      startStep("lost network");
      const documents = p.seen.documents;
      await p.offline(true);
      await order();
      await sleep(40_000); // longer than one refresh
      if (!noKey) check("offline for 40 s: the board stays on screen (no page load)", (await p.evalJs<boolean>("!!document.querySelector('.board')")) && p.seen.documents === documents);
      await p.offline(false);
      const back = await appears(45);
      check("network back: the order missed meanwhile appears", back !== null, `${back?.toFixed(1)} s`);
      await sleep(8_000);
      await liveCheck("after the lost network");

      startStep("sleep");
      await p.evalJs("Object.defineProperty(document,'hidden',{configurable:true,get:()=>true}); document.dispatchEvent(new Event('visibilitychange')); true");
      await order();
      await sleep(65_000);
      await p.evalJs("delete document.hidden; document.dispatchEvent(new Event('visibilitychange')); true");
      const woke = await appears(10);
      check("hidden for 65 s, then shown: the order appears at once", woke !== null && woke < 8, `${woke?.toFixed(1)} s`);
      await sleep(8_000);
      await liveCheck("after the sleep");
    }
    await sleep(4_000);
    check("every order once: tickets on the board = orders placed", (await tickets()) === placed, `${await tickets()} of ${placed}`);
  };
  try {
    await scenario();
  } catch (error) {
    failures++;
    reportFailure("unexpected error", error);
  } finally {
    if (canFail) rmSync(FAULT, { force: true });
    await (page as Awaited<ReturnType<typeof browser>> | null)?.close(); // assigned inside scenario()
    const left = await world.cleanup();
    check("cleanup: zero rows left", left === 0, String(left));
    await prisma.$disconnect();
  }
  console.log(`\n${checks - failures}/${checks} checks passed (${noKey ? "public channel" : "private channel"}${noPing ? ", no live channel expected" : ""})`);
  process.exit(failures ? 1 : 0);
}
void main();
