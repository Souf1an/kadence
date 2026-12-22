// The kitchen board through failures, in a real browser: it keeps the last orders with a clear message,
// retries by itself, shows missed orders when it recovers, and still sends a removed member to sign-in.
// The failure is SIMULATED in the test server only (scripts/fault-preload.cjs); no real outage.
//   npx tsx scripts/with-server.ts --server-env "NODE_OPTIONS=--require ./scripts/fault-preload.cjs" --server-env KADENCE_FAULT_FILE=.next/kadence-fault scripts/test-board-recovery.ts
import { rmSync, writeFileSync } from "node:fs";
import { prisma } from "../lib/prisma";
import { removeMember } from "../lib/member-removal-core";
import { reportFailure, startStep } from "./test-report";
import { signIn } from "./action-form";
import { openBrowser, sleep } from "./browser-page";
import { insertOrder, makeWorld } from "./realtime-fixture";

const BASE = process.env.BASE_URL ?? "http://localhost:3100";
const ORIGIN = (process.env.BETTER_AUTH_URL ?? BASE).replace(/\/+$/, "");
const FLAG = ".next/kadence-fault"; // the same path the server is given
const outage = (on: boolean) => (on ? writeFileSync(FLAG, "") : rmSync(FLAG, { force: true }));

let checks = 0;
let failures = 0;
function check(label: string, ok: boolean, detail = "") {
  checks++;
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${detail ? `  (${detail})` : ""}`);
}

async function main() {
  if (!(process.env.WITH_SERVER_ENV_NAMES ?? "").split(",").includes("KADENCE_FAULT_FILE")) {
    console.error("STOP  run with the command at the top of this file (the server needs the fault preload)");
    process.exit(1);
  }
  outage(false);
  const world = await makeWorld();
  let page: Awaited<ReturnType<typeof openBrowser>> | null = null;
  const scenario = async () => {
    const { a, users } = world;
    const p = await openBrowser(9349);
    page = p;
    let documents = 0;
    const trace: string[] = [];
    const note = (text: string) => trace.push(`${new Date().toISOString().slice(14, 23)} ${text}`);
    const ids = new Map<string, string>();
    const statusAsks: number[] = [];
    p.on((method, params) => {
      const event = params as unknown as { requestId: string; type: string; request: { url: string }; response?: { status: number }; errorText?: string };
      if (method === "Network.responseReceived" && ids.has(event.requestId)) note(`${ids.get(event.requestId)} -> ${event.response?.status}`);
      if (method === "Network.loadingFailed" && ids.has(event.requestId)) note(`${ids.get(event.requestId)} failed ${event.errorText}`);
      if (method !== "Network.requestWillBeSent") return;
      const request = event;
      const url = new URL(request.request.url);
      if (url.pathname.includes("/kitchen/") || url.pathname.startsWith("/api/")) {
        const name = request.type === "Document" ? "page load" : url.pathname.includes("/kitchen/") ? "refresh" : url.pathname.slice(5);
        ids.set(request.requestId, name);
        note(name);
      }
      if (request.type === "Document") documents++;
      if (request.request.url.endsWith("/api/board-status")) statusAsks.push(Date.now());
    });
    const signInAs = async (who: { email: string; password: string }, ip: string) => {
      await p.send("Network.clearBrowserCookies");
      const cookie = await signIn(BASE, ORIGIN, who.email, who.password, ip);
      for (const pair of cookie.split("; ").filter(Boolean)) {
        const i = pair.indexOf("=");
        await p.send("Network.setCookie", { name: pair.slice(0, i), value: pair.slice(i + 1), url: BASE });
      }
    };
    const tickets = () => p.evalJs<number>("document.querySelectorAll('.board-col .ticket-head').length");
    const state = () => p.evalJs<{ board: boolean; lost: string; failed: boolean; retry: boolean; path: string }>(
      "({ board: !!document.querySelector('.board'), lost: document.querySelector('[data-board-lost]')?.textContent ?? '', failed: !!document.querySelector('[data-board-failed]'), retry: !!document.querySelector('[data-board-failed] button, main [role=alert] button'), path: location.pathname })",
    );
    const until = async (limit: number, ok: () => Promise<boolean>) => {
      const t0 = Date.now();
      while (Date.now() - t0 < limit * 1000) {
        if (await ok()) return (Date.now() - t0) / 1000;
        await sleep(250);
      }
      await why();
      return null;
    };
    const why = async () => console.log(`INFO  now: ${JSON.stringify(await state())}, ${await tickets()} of ${placed} tickets\nINFO  ${trace.slice(-30).join("\nINFO  ")}`);
    const secs = (s: number | null) => (s === null ? "never" : `${s.toFixed(1)} s`);
    let placed = 0;
    const order = async () => {
      await insertOrder(a);
      placed++;
    };
    const open = async () => {
      await p.send("Page.navigate", { url: `${BASE}/en/kitchen/${a.slug}` });
    };
    // A fresh, healthy board that shows everything placed so far.
    const fresh = async () => {
      outage(false);
      await open();
      const s = await until(40, async () => (await state()).board && (await tickets()) === placed);
      if (s === null) throw new Error("the healthy board did not load");
      await sleep(4_000);
    };

    await signInAs(users.kitchen, "203.0.113.91");
    await order();

    startStep("one failed refresh");
    await fresh();
    const docs1 = documents;
    outage(true);
    await order(); // its ping asks for a refresh, which fails
    const shown1 = await until(40, async () => (await state()).lost !== "");
    const during = await state();
    check("the message appears", shown1 !== null, secs(shown1));
    check("the last orders stay on screen", during.board && (await tickets()) === placed - 1, `${await tickets()} tickets`);
    check("the message says when the board was last updated (HH:MM)", /\d{2}:\d{2}/.test(during.lost), during.lost);
    outage(false);
    const back1 = await until(45, async () => (await state()).lost === "" && (await tickets()) === placed);
    check("it recovers by itself: message gone, missed order shown, no page load", back1 !== null && documents === docs1, secs(back1));

    startStep("2 minutes of failures");
    await fresh();
    const docs2 = documents;
    const before = placed;
    outage(true);
    statusAsks.length = 0;
    let kept = true;
    for (let i = 0; i < 12; i++) {
      await sleep(10_000);
      if (i === 5) await order(); // an order placed during the failure
      const s = await state();
      const n = await tickets();
      if (!s.board || n !== before || (i >= 3 && s.lost === "")) {
        kept = false;
        console.log(`INFO  sample ${i + 1}: board ${s.board}, ${n} of ${before} tickets, message ${s.lost ? "shown" : "MISSING"}, first-load screen ${s.failed}, path ${s.path}`);
      }
    }
    check("for 2 minutes: the last orders stay on screen, and the message from the first failed refresh (at most 30 s) on", kept);
    const gaps = statusAsks.slice(1).map((t, i) => (t - statusAsks[i]) / 1000);
    check("it keeps retrying, never more than about 30 s apart", statusAsks.length >= 6 && Math.max(...gaps) < 36, `${statusAsks.length} asks, longest gap ${gaps.length ? Math.max(...gaps).toFixed(1) : "-"} s`);
    check("no reload loop: no page load", documents === docs2, String(documents - docs2));
    outage(false);
    const back2 = await until(45, async () => (await state()).lost === "" && (await tickets()) === placed);
    check("recovered: message gone, the order placed during the failure appears", back2 !== null, secs(back2));
    await sleep(8_000);
    await order();
    const live = await until(40, async () => (await tickets()) === placed);
    check("listening again: the next order appears live (under 8 s)", live !== null && live < 8, secs(live));

    startStep("lost network");
    await fresh();
    const docs3 = documents;
    await p.offline(true);
    const shown3 = await until(45, async () => (await state()).lost !== "");
    await order();
    const offlineState = await state();
    const offlineOk = shown3 !== null && offlineState.board && documents === docs3;
    check("network gone: the message appears and the board stays", offlineOk, `${secs(shown3)}, board ${offlineState.board}, ${documents - docs3} page load(s), at ${offlineState.path}`);
    if (!offlineOk) await why();
    await p.offline(false);
    const back3 = await until(15, async () => (await state()).lost === "" && (await tickets()) === placed);
    check("network back: recovers at once", back3 !== null, secs(back3));

    startStep("first load fails");
    outage(false);
    await p.send("Page.navigate", { url: "about:blank" });
    outage(true);
    await open();
    const shown4 = await until(30, async () => (await state()).failed);
    check("the first load fails: a retrying screen with a Try again button", shown4 !== null && (await state()).retry, secs(shown4));
    await sleep(8_000);
    outage(false);
    const back4 = await until(45, async () => (await state()).board && (await tickets()) === placed);
    check("it loads by itself, without a click", back4 !== null, secs(back4));

    startStep("failed action");
    await fresh();
    const column = () => p.evalJs<number>("document.querySelectorAll('[aria-labelledby=col-PENDING] .ticket-head').length");
    const pendingBefore = await column();
    const press = () => p.evalJs("document.querySelector('[aria-labelledby=col-PENDING] button.btn-primary')?.click(); true");
    const alertText = () => p.evalJs<string>("document.querySelector('[aria-labelledby=col-PENDING] [role=alert]')?.textContent ?? ''");
    const dbPending = () => prisma.order.count({ where: { restaurantId: a.id, status: "PENDING" } });
    const dbBefore = await dbPending();
    outage(true);
    await press();
    const said = await until(30, async () => (await alertText()) !== "");
    check("server failing: the action says it failed", said !== null, await alertText());
    check("and nothing looks done", (await column()) === pendingBefore && (await dbPending()) === dbBefore);
    outage(false);
    await fresh();
    await p.offline(true);
    await press();
    const said2 = await until(30, async () => (await alertText()) !== "");
    const stayed = said2 !== null && (await state()).board && (await column()) === pendingBefore;
    check("network gone: the action says it failed and the board stays", stayed, await alertText());
    await p.offline(false);

    startStep("removed member");
    await signInAs(users.gone, "203.0.113.92");
    await fresh();
    const membership = await prisma.membership.findFirstOrThrow({ where: { restaurantId: a.id, user: { email: users.gone.email } } });
    const owner = await prisma.membership.findFirstOrThrow({ where: { restaurantId: a.id, role: "OWNER" } });
    outage(true);
    await order();
    await until(40, async () => (await state()).lost !== "");
    const removed = await removeMember({ id: a.id, isDemo: false }, owner.userId, membership.id);
    if (!removed.ok) throw new Error(`removeMember: ${removed.error}`);
    outage(false);
    const gone = await until(45, async () => (await state()).path.endsWith("/sign-in"));
    check("removed during the failure: goes to sign-in", gone !== null, `${secs(gone)}, at ${(await state()).path}`);
    statusAsks.length = 0;
    await sleep(35_000);
    check("and stops asking (no endless retry)", statusAsks.length === 0 && (await state()).path.endsWith("/sign-in"), `${statusAsks.length} asks`);
  };
  try {
    await scenario();
  } catch (error) {
    failures++;
    reportFailure("unexpected error", error);
  } finally {
    outage(false);
    await (page as Awaited<ReturnType<typeof openBrowser>> | null)?.close(); // assigned inside scenario()
    const left = await world.cleanup();
    check("cleanup: zero rows left", left === 0, String(left));
    await prisma.$disconnect();
  }
  console.log(`\n${checks - failures}/${checks} checks passed`);
  process.exit(failures ? 1 : 0);
}
void main();
