// Team page "Remove" in a real browser (Gap 1): what the HTTP checks (test-member-removal.ts) cannot see.
// The installed Edge, headless, over its DevTools protocol (temporary profile; only the process this script
// started is stopped). Run against a local production server:
//
//   npx tsx scripts/with-server.ts scripts/test-member-removal-browser.ts
//
// - phone width (375 px) in English, French and Arabic, light and dark (screenshots in
//   kadence-handoff\\ui-audit\\team-remove): a Remove button on each KITCHEN/WAITER row and none on the owner's row;
//   hover and keyboard focus fill it (hover only where a mouse hovers; no transition under reduced motion);
// - Remove opens a modal dialog: title, the warning with the real name and email isolated, Cancel focused first,
//   focus kept inside (the page behind is inert), Esc / Cancel / a click outside close it without removing anyone
//   and give focus back to the Remove button, a click inside does not close it;
// - confirming: the red button says it is working and a double click sends ONE request; the row disappears and the
//   database agrees; a refusal (person already gone, owner no longer an owner) shows inside the dialog;
// - Cancel invitation uses the same dialog with its own message;
// - a removed person's OPEN dashboard (loaded before the removal) goes to the sign-in page by itself at its next
//   refresh (the board refreshes every 30 s, so this waits up to 45 s once).
// Throwaway data: restaurant tmb-test-<hex>, users tmb-<who>-<hex>@example.invalid; cleanup in `finally`.
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
const SHOTS = "C:/Users/soufi/Desktop/kadence-handoff/ui-audit/team-remove";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const suffix = randomBytes(4).toString("hex");
const mail = (who: string) => `tmb-${who}-${suffix}@example.invalid`;
type TeamMsgs = Record<string, string> & { removeErrors: Record<string, string> };
const TEAM = (l: string) => JSON.parse(readFileSync(join(process.cwd(), "messages", `${l}.json`), "utf8")).Team as TeamMsgs;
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
  const key = async (k: "Escape" | "Tab", shift = false) => {
    for (const type of ["keyDown", "keyUp"]) await send("Input.dispatchKeyEvent", { type, key: k, code: k, windowsVirtualKeyCode: k === "Tab" ? 9 : 27, modifiers: shift ? 8 : 0 });
  };
  const click = async (x: number, y: number) => {
    await send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
    await send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: 1 });
    await send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: 1 });
  };
  const hoverAt = (x: number, y: number) => send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
  const scheme = (value: "light" | "dark", reduce = false) => send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value }, { name: "prefers-reduced-motion", value: reduce ? "reduce" : "no-preference" }] });
  const shot = async (file: string) => {
    const r = await send<{ data: string }>("Page.captureScreenshot", { format: "png" });
    mkdirSync(SHOTS, { recursive: true });
    writeFileSync(join(SHOTS, file), Buffer.from(r.data, "base64"));
  };
  let posts = 0;
  events.push((m) => {
    const p = (m as unknown as { method: string; params?: { request?: { method: string; url: string } } });
    if (p.method === "Network.requestWillBeSent" && p.params?.request?.method === "POST" && p.params.request.url.includes("/team")) posts++;
  });
  const postCount = () => posts;
  return { evalJs, go, setCookies, until, viewport, close, key, click, hoverAt, scheme, shot, postCount };
}

type B = Awaited<ReturnType<typeof browser>>;

const LI = `[...document.querySelectorAll("main section:first-of-type ul > li")]`;
const liOf = (email: string) => `${LI}.find((x) => x.querySelector("bdi")?.textContent === ${JSON.stringify(email)})`;
const INVLI = `document.querySelectorAll("main section")[1].querySelector("ul > li")`;
const OVERFLOW = `document.documentElement.scrollWidth - document.documentElement.clientWidth`;
const FSI = "\u2068";
const PDI = "\u2069";

type Rect = { x: number; y: number; w: number; h: number };
const rectOf = (b: B, expr: string) => b.evalJs<Rect>(`(() => { const r = (${expr}).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height }; })()`);
const state = (b: B, li: string) => b.evalJs<{ open: boolean; active: string; inside: boolean }>(`(() => { const li = ${li}; const d = li.querySelector("dialog"); const a = document.activeElement;
  return { open: d.open, active: a === li.querySelector("button[aria-haspopup=dialog]") ? "opener" : d.contains(a) ? "dialog:" + a.textContent.trim() : a?.tagName ?? "none", inside: d.contains(a) }; })()`);
const openDialog = async (b: B, li: string) => {
  await b.evalJs(`(${li}).querySelector("button[aria-haspopup=dialog]").click(), true`);
  await sleep(250);
};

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
    const zed = await mk("zed", "Zed Tmb", "WAITER");
    const ola = await mk("ola", "Ola Tmb", "KITCHEN");
    const inviteEmail = mail("invitee");
    const invite = await prisma.invitation.create({ data: { email: inviteEmail, role: "KITCHEN", tokenHash: `tmb-${suffix}`, expiresAt: new Date(Date.now() + 86_400_000), restaurantId: restaurant.id, invitedById: owner.id } });
    const ownerCookie = await signIn(BASE, ORIGIN, owner.email, owner.password, nextIp());
    const team = (l: string) => `/${l}/kitchen/${restaurant.slug}/team`;
    const stillThere = async (m: string) => (await prisma.membership.count({ where: { id: m } })) === 1;

    // ---- desktop: hover, keyboard focus, touch rule, reduced motion
    await b.setCookies(ownerCookie);
    await b.scheme("light");
    await b.viewport(1280, 900);
    await b.go(team("en"));
    const danger = `(() => { const p = document.createElement("i"); p.style.color = "var(--danger)"; document.body.append(p); const c = getComputedStyle(p).color; p.remove(); return c; })()`;
    const btnOf = (e: string) => `${liOf(e)}.querySelector("button[aria-haspopup=dialog]")`;
    const look = (e: string) => b.evalJs<{ bg: string; color: string; transform: string; dur: string }>(`(() => { const x = getComputedStyle(${btnOf(e)}); return { bg: x.backgroundColor, color: x.color, transform: x.transform, dur: x.transitionDuration }; })()`);
    const dangerColor = await b.evalJs<string>(danger);
    const rest = await look(ana.email);
    check("desktop: at rest the Remove button is the danger OUTLINE (not filled, no lift)", rest.bg !== dangerColor && rest.transform === "none", JSON.stringify(rest));
    await b.key("Tab"); // keyboard modality, so that :focus-visible applies to the focus below
    await b.evalJs(`${btnOf(ana.email)}.focus(), true`);
    await sleep(300);
    const foc = await look(ana.email);
    check("keyboard focus: the button fills with the danger colour and lifts 1 px", foc.bg === dangerColor && foc.transform !== "none", JSON.stringify(foc));
    await b.evalJs(`${btnOf(ana.email)}.blur(), true`);
    const r1 = await rectOf(b, btnOf(sam.email));
    await b.hoverAt(r1.x, r1.y);
    await sleep(300);
    const hov = await look(sam.email);
    check("mouse hover: the same fill and lift", hov.bg === dangerColor && hov.transform !== "none", JSON.stringify(hov));
    await b.hoverAt(5, 5);
    await sleep(300);
    check("moving away: back to the outline", (await look(sam.email)).bg !== dangerColor);
    const rule = await b.evalJs<{ hoverRulesOutsideMedia: number; hoverRulesInMedia: number }>(`(() => { let out = 0, inn = 0;
      const walk = (rules, inHover) => { for (const r of rules) { if (r.selectorText !== undefined) { if (/btn-(remove|danger-solid):hover/.test(r.selectorText)) { if (inHover) inn++; else out++; } }
        else if (r.cssRules) walk(r.cssRules, inHover || (r.media !== undefined && /hover:\\s*hover/.test(r.media.mediaText))); } };
      for (const sh of document.styleSheets) { try { walk(sh.cssRules, false); } catch {} } return { hoverRulesOutsideMedia: out, hoverRulesInMedia: inn }; })()`);
    check("hover rules exist only inside @media (hover: hover) (a touch screen never gets a stuck hover)", rule.hoverRulesInMedia >= 2 && rule.hoverRulesOutsideMedia === 0, JSON.stringify(rule));
    await b.scheme("light", true);
    await b.go(team("en"));
    const motion = await b.evalJs<{ trans: string; anim: string }>(`(() => { const x = getComputedStyle(${btnOf(ana.email)}); const d = getComputedStyle(${liOf(ana.email)}.querySelector("dialog")); return { trans: x.transitionDuration, anim: d.animationName }; })()`);
    check("reduced motion: no transition on the button, no animation on the dialog", /^0s(, 0s)*$/.test(motion.trans) && motion.anim === "none", JSON.stringify(motion));
    await b.scheme("light");

    // ---- three languages at phone width, light and dark
    for (const l of ["en", "fr", "ar"]) {
      const T = TEAM(l);
      await b.setCookies(ownerCookie);
      await b.viewport(375, 800);
      await b.go(team(l));
      const rows = await b.evalJs<{ email: string; open: boolean; dialogOpen: boolean }[]>(`${LI}.map((li) => ({ email: li.querySelector("bdi")?.textContent ?? "", open: !!li.querySelector("button[aria-haspopup=dialog]") && li.querySelector("button[aria-haspopup=dialog]").getClientRects().length > 0, dialogOpen: !!li.querySelector("dialog")?.open }))`);
      const by = (e: string) => rows.find((r) => r.email === e);
      check(`${l}: one row per member (6), no Remove on the owner's row`, rows.length === 6 && by(owner.email)?.open === false, String(rows.length));
      check(`${l}: a visible Remove button on each of the 5 others, every dialog closed`, [ana, sam, lea, zed, ola].every((u) => by(u.email)?.open === true) && rows.every((r) => !r.dialogOpen));
      check(`${l}: the page does not scroll sideways`, (await b.evalJs<number>(OVERFLOW)) <= 0);
      const li = liOf(ana.email);
      const expected = T.removeConfirm.replace("{name}", `${FSI}${ana.name}${PDI}`).replace("{email}", `${FSI}${ana.email}${PDI}`);

      for (const scheme of ["light", "dark"] as const) {
        await b.scheme(scheme);
        await sleep(200);
        await openDialog(b, li);
        const d = await b.evalJs<{ modal: boolean; title: string; msg: string; labelled: string; described: string; heading: string; buttons: string[]; active: string; overflow: number; fits: boolean; dir: string; cancelX: number; removeX: number; notify: string | null }>(`(() => {
          const d = ${li}.querySelector("dialog"); const t = document.getElementById(d.getAttribute("aria-labelledby")); const m = document.getElementById(d.getAttribute("aria-describedby"));
          const bs = [...d.querySelectorAll("button")]; const r = d.getBoundingClientRect(); const rb = bs.map((x) => x.getBoundingClientRect());
          return { modal: d.matches(":modal"), title: t.textContent, msg: m.textContent, labelled: d.getAttribute("aria-labelledby"), described: d.getAttribute("aria-describedby"), heading: t.tagName,
            buttons: bs.map((x) => x.textContent.trim()), active: document.activeElement.textContent.trim(), overflow: ${OVERFLOW}, fits: r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight,
            dir: getComputedStyle(d.querySelector("p")).direction, cancelX: rb[0].left, removeX: rb[1].left, notify: d.querySelector("[role=alert]")?.textContent ?? null }; })()`);
        if (scheme === "light") {
          check(`${l}: a MODAL dialog, labelled by its title (${T.removeTitle}) and described by the warning`, d.modal && d.title === T.removeTitle && d.heading === "H2" && Boolean(d.labelled) && Boolean(d.described), JSON.stringify(d));
          check(`${l}: the warning has the real name and email, each isolated (FSI...PDI), exactly as in the message`, d.msg === expected, JSON.stringify(d.msg));
          check(`${l}: two buttons: ${T.removeCancel} and the red ${T.remove}; focus starts on ${T.removeCancel}`, d.buttons[0] === T.removeCancel && d.buttons[1] === T.remove && d.active === T.removeCancel, JSON.stringify([d.buttons, d.active]));
          check(`${l}: fits the 375 px screen, no sideways scroll`, d.fits && d.overflow <= 0, JSON.stringify([d.fits, d.overflow]));
          if (l === "ar") check("ar: the dialog reads right-to-left: Cancel to the right of Remove", d.dir === "rtl" && d.cancelX > d.removeX, JSON.stringify([d.dir, d.cancelX, d.removeX]));
          else check(`${l}: the dialog reads left-to-right: Cancel to the left of Remove`, d.dir === "ltr" && d.cancelX < d.removeX, JSON.stringify([d.dir, d.cancelX, d.removeX]));
          // focus stays inside; the page behind is inert
          let inside = true;
          // Leaving a modal dialog with Tab goes to the browser's own UI (the page's activeElement is then the body);
          // what must never happen is focus landing on a control of the page behind it.
          const trail: string[] = [];
          for (let i = 0; i < 6; i++) { await b.key("Tab"); const st = await state(b, li); trail.push(st.active); inside &&= st.inside || st.active === "BODY"; }
          for (let i = 0; i < 3; i++) { await b.key("Tab", true); const st = await state(b, li); trail.push(st.active); inside &&= st.inside || st.active === "BODY"; }
          check(`${l}: Tab and Shift+Tab never move focus to the page behind the dialog`, inside, trail.join(" > "));
          const behind = await b.evalJs<boolean>(`(() => { const other = ${liOf(sam.email)}.querySelector("button[aria-haspopup=dialog]"); other.focus(); return document.activeElement === other; })()`);
          check(`${l}: the page behind cannot take focus (inert)`, !behind);
          await b.evalJs(`${li}.querySelector("dialog button").focus(), true`);
          // a click inside does not close it
          const rm = await rectOf(b, `${li}.querySelector("dialog .confirm-message")`);
          await b.click(rm.x, rm.y);
          await sleep(200);
          check(`${l}: a click inside the dialog does not close it`, (await state(b, li)).open);
        }
        await b.shot(`popup-${l}-${scheme}-375.png`);
        // Esc closes without removing anyone, focus goes back to the Remove button
        await b.key("Escape");
        await sleep(250);
        const afterEsc = await state(b, li);
        check(`${l}/${scheme}: Esc closes it, focus returns to the Remove button, nobody removed`, !afterEsc.open && afterEsc.active === "opener" && (await stillThere(ana.membershipId)), JSON.stringify(afterEsc));
      }
      await b.scheme("light");
      // outside click and the Cancel button
      await openDialog(b, li);
      await b.click(8, 8);
      await sleep(250);
      const afterOut = await state(b, li);
      check(`${l}: a click outside closes it, focus returns to the Remove button, nobody removed`, !afterOut.open && afterOut.active === "opener" && (await stillThere(ana.membershipId)), JSON.stringify(afterOut));
      await openDialog(b, li);
      const cb = await rectOf(b, `${li}.querySelector("dialog button")`);
      await b.click(cb.x, cb.y);
      await sleep(250);
      const afterCancel = await state(b, li);
      check(`${l}: ${T.removeCancel} closes it, focus returns to the Remove button, nobody removed`, !afterCancel.open && afterCancel.active === "opener" && (await stillThere(ana.membershipId)), JSON.stringify(afterCancel));
    }

    // ---- Cancel invitation: the same dialog, its own message
    await b.setCookies(ownerCookie);
    await b.viewport(375, 800);
    for (const l of ["en", "fr", "ar"]) {
      const T = TEAM(l);
      await b.go(team(l));
      await b.evalJs(`${INVLI}.querySelector("button[aria-haspopup=dialog]").click(), true`);
      await sleep(250);
      const v = await b.evalJs<{ open: boolean; title: string; msg: string; buttons: string[]; active: string; label: string }>(`(() => { const li = ${INVLI}; const d = li.querySelector("dialog");
        return { open: d.open, title: document.getElementById(d.getAttribute("aria-labelledby")).textContent, msg: document.getElementById(d.getAttribute("aria-describedby")).textContent,
          buttons: [...d.querySelectorAll("button")].map((x) => x.textContent.trim()), active: document.activeElement.textContent.trim(), label: li.querySelector("button[aria-haspopup=dialog]").textContent.trim() }; })()`);
      check(`${l}: Cancel invitation opens the dialog with its own message and ${T.revokeKeep} focused first`,
        v.open && v.title === T.revokeTitle && v.msg === T.revokeConfirm.replace("{email}", `${FSI}${inviteEmail}${PDI}`) && v.buttons[0] === T.revokeKeep && v.buttons[1] === T.revoke && v.active === T.revokeKeep && v.label === T.revoke, JSON.stringify(v));
      if (l === "en") await b.shot("popup-invite-en-light-375.png");
      await b.key("Escape");
      await sleep(250);
      check(`${l}: Esc closes it and the invitation is still there`, !(await b.evalJs<boolean>(`${INVLI}.querySelector("dialog").open`)) && (await prisma.invitation.count({ where: { id: invite.id } })) === 1);
    }

    // ---- refusals shown INSIDE the dialog
    await b.go(team("en"));
    const T = TEAM("en");
    const lz = liOf(zed.email);
    await openDialog(b, lz);
    const gone = await removeMember(restaurant, owner.id, zed.membershipId); // stale page: Zed is already gone
    check("setup: Zed removed behind the page's back", gone.ok);
    await b.evalJs(`${lz}.querySelector("button[type=submit]").click(), true`);
    const shown = await b.until(`!!${lz}.querySelector("dialog [role=alert]")`, 8000);
    const err = await b.evalJs<{ text: string; open: boolean; disabled: boolean }>(`(() => { const d = ${lz}.querySelector("dialog"); return { text: d.querySelector("[role=alert]")?.textContent ?? "", open: d.open, disabled: d.querySelector("button[type=submit]").disabled }; })()`);
    check("a person already removed: the dialog stays open and says so (not a silent failure)", shown && err.open && err.text === T.removeErrors.NOT_FOUND && !err.disabled, JSON.stringify(err));
    await b.key("Escape");
    await sleep(200);

    // ---- confirm: Sam is removed; a double click sends ONE request; the red button says it is working
    await b.go(team("en"));
    const ls = liOf(sam.email);
    await openDialog(b, ls);
    await b.evalJs(`window.__seen = []; const sb = ${ls}.querySelector("button[type=submit]"); new MutationObserver(() => window.__seen.push({ t: sb.textContent.trim(), dis: sb.disabled, busy: sb.getAttribute("aria-busy") })).observe(sb, { attributes: true, childList: true, subtree: true }); true`);
    const post0 = b.postCount();
    const sub = await rectOf(b, `${ls}.querySelector("button[type=submit]")`);
    await b.click(sub.x, sub.y);
    await b.click(sub.x, sub.y); // the second click of a double click
    const goneRow = await b.until(`!document.body.innerText.includes(${JSON.stringify(sam.email)})`, 12000);
    const seen = await b.evalJs<{ t: string; dis: boolean; busy: string | null }[]>("window.__seen");
    check("confirming: a double click sends ONE request", b.postCount() - post0 === 1, String(b.postCount() - post0));
    check(`confirming: the red button shows it is working (${T.removing}, disabled, aria-busy)`, seen.some((x) => x.t === T.removing && x.dis && x.busy === "true"), JSON.stringify(seen).slice(0, 200));
    check("the row disappears from the page", goneRow);
    check("...and the database: membership gone, account wiped, name kept",
      (await prisma.membership.count({ where: { id: sam.membershipId } })) === 0
      && (await prisma.user.findUnique({ where: { id: sam.id }, select: { email: true } }))?.email === `removed-${sam.id}@removed.invalid`
      && (await prisma.user.findUnique({ where: { id: sam.id }, select: { name: true } }))?.name === sam.name);
    // cancel the pending invitation through the dialog
    await b.evalJs(`${INVLI}.querySelector("button[aria-haspopup=dialog]").click(), true`);
    await sleep(250);
    await b.evalJs(`${INVLI}.querySelector("dialog button[type=submit]").click(), true`);
    check("Cancel invitation confirmed: it disappears and is deleted", await b.until(`!document.body.innerText.includes(${JSON.stringify(inviteEmail)})`, 10000) && (await prisma.invitation.count({ where: { id: invite.id } })) === 0);

    // ---- a permission refusal inside the dialog: the signed-in owner is no longer an owner
    await b.go(team("en"));
    const lo = liOf(ola.email);
    await openDialog(b, lo);
    await prisma.membership.update({ where: { id: owner.membershipId }, data: { role: "KITCHEN" } });
    await b.evalJs(`${lo}.querySelector("button[type=submit]").click(), true`);
    const denied = await b.until(`!!${lo}.querySelector("dialog [role=alert]")`, 8000);
    const deniedText = await b.evalJs<string>(`${lo}.querySelector("dialog [role=alert]")?.textContent ?? ""`);
    check("a permission refusal: shown inside the dialog, nobody removed", denied && deniedText === MSG_EN_ERRORS.NOT_ALLOWED && (await stillThere(ola.membershipId)), deniedText);
    await b.shot("popup-refused-en-light-375.png");
    await prisma.membership.update({ where: { id: owner.membershipId }, data: { role: "OWNER" } });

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

const MSG_EN_ERRORS = (JSON.parse(readFileSync(join(process.cwd(), "messages", "en.json"), "utf8")) as { Errors: Record<string, string> }).Errors;

main().catch((e) => {
  console.error(`FAIL  ${e instanceof Error ? e.message : String(e)}`);
  process.exit(1);
});
