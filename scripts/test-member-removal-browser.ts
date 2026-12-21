// Team page "Remove" in a real browser (Gap 1): what the HTTP checks (test-member-removal.ts) cannot see.
// The installed Edge, headless, over its DevTools protocol (temporary profile; only the process this script
// started is stopped). Run against a local production server:
//
//   npx tsx scripts/with-server.ts scripts/test-member-removal-browser.ts
//
// - phone width (375 px) in English, French and Arabic: a Remove button on each KITCHEN/WAITER row and none on the
//   owner's row; the confirmation (name + email, Remove, Cancel) is hidden until the button is clicked, fits
//   the screen (no horizontal overflow), keeps its text left-to-right where it must (the email) and, in Arabic,
//   lays out right-to-left;
// - Cancel closes it and removes nobody; confirming removes the person: the row disappears and the database agrees;
// - a removed person's OPEN dashboard (a page that was loaded before the removal) goes to the sign-in page by
//   itself at its next refresh (the board refreshes every 30 s, so this waits up to 45 s once);
// - pending invitations: the button reads "Cancel invitation" (fr, ar too) and cancels it.
// Throwaway data: restaurant tmb-test-<hex>, users tmb-<who>-<hex>@example.invalid; cleanup in `finally`.
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomBytes } from "node:crypto";
import { prisma } from "../lib/prisma";
import { auth } from "../lib/auth";
import { removeMember } from "../lib/member-removal-core";
import { countLeft, purgeTestData } from "./test-cleanup";
import { signIn } from "./action-form";

const EDGE = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const BASE = process.env.BASE_URL ?? "http://localhost:3100";
const ORIGIN = (process.env.BETTER_AUTH_URL ?? BASE).replace(/\/+$/, "");
const PORT = 9347;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const suffix = randomBytes(4).toString("hex");
const mail = (who: string) => `tmb-${who}-${suffix}@example.invalid`;
const TEAM = (l: string) => JSON.parse(readFileSync(join(process.cwd(), "messages", `${l}.json`), "utf8")).Team as Record<string, string>;
let ipN = 120 + (randomBytes(1)[0] % 60);
const nextIp = () => `203.0.113.${ipN++}`; // documentation range (RFC 5737); one per sign-in (rate limiter)

let passed = 0;
let failed = 0;
function check(label: string, ok: boolean, detail = "") {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${detail && !ok ? `  (${detail})` : ""}`);
}

async function browser() {
  const profile = mkdtempSync(join(tmpdir(), "kadence-tmb-"));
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
  // Sign the browser in with the cookies of a real sign-in (an empty cookie string = signed out).
  const setCookies = async (cookie: string) => {
    await send("Network.clearBrowserCookies");
    for (const pair of cookie.split("; ").filter(Boolean)) {
      const i = pair.indexOf("=");
      await send("Network.setCookie", { name: pair.slice(0, i), value: pair.slice(i + 1), url: BASE });
    }
  };
  const until = async (expression: string, ms = 8000) => {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) {
      if (await evalJs<boolean>(expression)) return true;
      await sleep(150);
    }
    return false;
  };
  const viewport = (width: number, height: number) => send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: width < 768 });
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
  return { evalJs, go, setCookies, until, viewport, close };
}

type RowInfo = { email: string; openBtn: boolean; openVisible: boolean; formVisible: boolean };
const ROWS = `[...document.querySelectorAll("main section:first-of-type ul > li")].map((li) => {
  const form = li.querySelector("form"); const open = li.querySelector("div.mt-3 > button[type=button]");
  const shown = (e) => !!e && !e.hidden && e.getClientRects().length > 0;
  return { email: li.querySelector("bdi")?.textContent ?? "", openBtn: !!open, openVisible: shown(open), formVisible: shown(form) }; })`;
const OVERFLOW = `document.documentElement.scrollWidth - document.documentElement.clientWidth`;
const clickIn = (email: string, selector: string) => `(() => { const li = [...document.querySelectorAll("main section:first-of-type ul > li")].find((x) => x.querySelector("bdi")?.textContent === ${JSON.stringify(email)}); const b = li?.querySelector(${JSON.stringify(selector)}); if (!b) return false; b.click(); return true; })()`;

async function main() {
  const ids = { restaurantIds: [] as string[], userIds: [] as string[] };
  let cleanupFailed = false;
  const b = await browser();
  try {
    const restaurant = await prisma.restaurant.create({ data: { name: `Tmb ${suffix}`, slug: `tmb-test-${suffix}`, isDemo: false } });
    ids.restaurantIds.push(restaurant.id);
    const mk = async (who: string, name: string, role: "OWNER" | "KITCHEN" | "WAITER") => {
      const password = randomBytes(18).toString("base64url");
      const r = await auth.api.signUpEmail({ body: { name, email: mail(who), password } });
      ids.userIds.push(r.user.id);
      const m = await prisma.membership.create({ data: { userId: r.user.id, restaurantId: restaurant.id, role } });
      return { id: r.user.id, email: mail(who), password, name, membershipId: m.id };
    };
    const owner = await mk("owner", "Omar Tmb", "OWNER");
    const ana = await mk("ana", "منى Mona", "KITCHEN");
    const sam = await mk("sam", "Sam Tmb", "WAITER");
    const lea = await mk("lea", "Léa Tmb", "WAITER");
    const inviteEmail = mail("invitee");
    const invite = await prisma.invitation.create({ data: { email: inviteEmail, role: "KITCHEN", tokenHash: `tmb-${suffix}`, expiresAt: new Date(Date.now() + 86_400_000), restaurantId: restaurant.id, invitedById: owner.id } });
    const ownerCookie = await signIn(BASE, ORIGIN, owner.email, owner.password, nextIp());
    const team = (l: string) => `/${l}/kitchen/${restaurant.slug}/team`;

    // ---- three languages at phone width
    for (const l of ["en", "fr", "ar"]) {
      const T = TEAM(l);
      await b.setCookies(ownerCookie);
      await b.viewport(375, 800);
      await b.go(team(l));
      const rows = await b.evalJs<RowInfo[]>(ROWS);
      const by = (e: string) => rows.find((r) => r.email === e);
      check(`${l}: one row per member (4)`, rows.length === 4, String(rows.length));
      check(`${l}: no Remove button on the owner's row`, by(owner.email)?.openBtn === false);
      check(`${l}: a visible Remove button on each of the 3 others, confirmation hidden`, [ana, sam, lea].every((u) => by(u.email)?.openVisible === true && by(u.email)?.formVisible === false));
      check(`${l}: the page does not scroll sideways`, (await b.evalJs<number>(OVERFLOW)) <= 0);
      await b.evalJs(clickIn(ana.email, "div.mt-3 > button[type=button]"));
      await sleep(250);
      const open = await b.evalJs<{ text: string; dir: string; overflow: number; fits: boolean; removeRight: number; cancelRight: number; btnLabels: string[]; mailOk: boolean; openHidden: boolean; others: boolean }>(`(() => {
        const li = [...document.querySelectorAll("main section:first-of-type ul > li")].find((x) => x.querySelector("bdi")?.textContent === ${JSON.stringify(ana.email)});
        const f = li.querySelector("form"); const p = f.querySelector("p"); const bs = [...f.querySelectorAll("button")]; const r = bs.map((x) => x.getBoundingClientRect());
        return { text: p.textContent, dir: getComputedStyle(p).direction, overflow: ${OVERFLOW}, fits: r.every((x) => x.left >= 0 && x.right <= innerWidth) && f.getBoundingClientRect().right <= innerWidth,
          removeRight: r[0].right, cancelRight: r[1].right, btnLabels: bs.map((x) => x.textContent.trim()), mailOk: p.textContent.includes(${JSON.stringify(ana.email)}) && p.textContent.includes(${JSON.stringify(ana.name)}),
          openHidden: li.querySelector("div.mt-3 > button[type=button]").getClientRects().length === 0,
          others: [...document.querySelectorAll("main section:first-of-type ul > li form")].filter((x) => x !== f).every((x) => x.getClientRects().length === 0) }; })()`);
      check(`${l}: the confirmation names the person (name and email) and shows Remove + Cancel`, open.mailOk && open.btnLabels[0] === T.remove && open.btnLabels[1] === T.removeCancel, JSON.stringify(open.btnLabels));
      check(`${l}: only this person's confirmation is open; the Remove button gives way to it`, open.openHidden && open.others);
      check(`${l}: confirmation fits the 375 px screen, no sideways scroll`, open.fits && open.overflow <= 0, `${open.overflow}`);
      if (l === "ar") {
        check("ar: the confirmation reads right-to-left, Remove sits on the right of Cancel", open.dir === "rtl" && open.removeRight > open.cancelRight, `${open.dir} ${open.removeRight} ${open.cancelRight}`);
      } else {
        check(`${l}: the confirmation reads left-to-right, Remove sits on the left of Cancel`, open.dir === "ltr" && open.removeRight < open.cancelRight);
      }
      // Cancel: closes, nobody removed
      await b.evalJs(clickIn(ana.email, "form button[type=button]"));
      await sleep(250);
      const closed = await b.evalJs<RowInfo[]>(ROWS);
      check(`${l}: Cancel closes the confirmation and removes nobody`, closed.every((r) => !r.formVisible) && closed.length === 4 && (await prisma.membership.count({ where: { id: ana.membershipId } })) === 1);
      // pending invitation: label
      const label = await b.evalJs<string>(`[...document.querySelectorAll("main section")][1].querySelector("button.btn-danger").textContent.trim()`);
      check(`${l}: the pending invitation's button reads "${T.revoke}"`, label === T.revoke, label);
    }

    // ---- confirm: Sam is removed, the row goes, the database agrees
    await b.setCookies(ownerCookie);
    await b.viewport(375, 800);
    await b.go(team("en"));
    await b.evalJs(clickIn(sam.email, "div.mt-3 > button[type=button]"));
    await sleep(200);
    await b.evalJs(clickIn(sam.email, "form button[type=submit]"));
    const gone = await b.until(`!document.body.innerText.includes(${JSON.stringify(sam.email)})`, 10000);
    check("confirming removes the row from the page", gone);
    check("...and the database: membership gone, account wiped, name kept", (await prisma.membership.count({ where: { id: sam.membershipId } })) === 0
      && (await prisma.user.findUnique({ where: { id: sam.id }, select: { name: true, email: true } }))?.email === `removed-${sam.id}@removed.invalid`
      && (await prisma.user.findUnique({ where: { id: sam.id }, select: { name: true } }))?.name === sam.name);
    check("...the other members are still listed", (await b.evalJs<RowInfo[]>(ROWS)).length === 3);
    // cancel the pending invitation
    await b.evalJs(`[...document.querySelectorAll("main section")][1].querySelector("button.btn-danger").click(), true`);
    check("the pending invitation can be cancelled from the page", await b.until(`!document.body.innerText.includes(${JSON.stringify(inviteEmail)})`, 10000) && (await prisma.invitation.count({ where: { id: invite.id } })) === 0);

    // ---- the removed person's open dashboard goes to sign-in at its next refresh
    const leaCookie = await signIn(BASE, ORIGIN, lea.email, lea.password, nextIp());
    await b.setCookies(leaCookie);
    await b.go(`/en/kitchen/${restaurant.slug}`);
    check("before: Léa's dashboard is open (on the board, not sign-in)", (await b.evalJs<string>("location.pathname")).endsWith(`/kitchen/${restaurant.slug}`));
    const removed = await removeMember(restaurant, owner.id, lea.membershipId);
    check("the owner removes Léa (core)", removed.ok);
    console.log("INFO  waiting up to 45 s for the board's own refresh...");
    const t0 = Date.now();
    const redirected = await b.until(`location.pathname.includes("/sign-in")`, 45000);
    check("Léa's OPEN dashboard goes to the sign-in page by itself, at its next refresh", redirected, await b.evalJs<string>("location.pathname"));
    console.log(`INFO  took ${Math.round((Date.now() - t0) / 1000)} s`);
  } finally {
    await b.close();
    try {
      await prisma.invitation.deleteMany({ where: { OR: [{ restaurantId: { in: ids.restaurantIds } }, { email: { endsWith: `-${suffix}@example.invalid` } }] } });
      await purgeTestData(prisma, ids);
      const left = await countLeft(prisma, ids.restaurantIds, ids.userIds);
      const leftInv = await prisma.invitation.count({ where: { restaurantId: { in: ids.restaurantIds } } });
      const total = Object.values(left).reduce((x, y) => x + y, 0) + leftInv;
      console.log(`cleanup ${total === 0 ? "OK" : "LEFTOVERS"} {"leftoverRows":${total}}`);
      if (total) cleanupFailed = true;
    } catch (error) {
      cleanupFailed = true;
      console.log(`FAIL  cleanup: ${error instanceof Error ? error.message : String(error)}`);
    }
    await prisma.$disconnect();
  }
  console.log(`${passed} passed, ${failed} failed`);
  if (failed || cleanupFailed) process.exit(1);
}

main().catch((e) => {
  console.error(`FAIL  ${e instanceof Error ? e.message : String(e)}`);
  process.exit(1);
});
