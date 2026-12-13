// UI snapshots + automated visibility checks of every screen, for design audits and before/after comparisons.
// Same browser tooling as test-demo-browser.ts: the installed Edge, headless, driven over its DevTools protocol
// (temporary profile; only the processes this script started are killed). Run it against the LOCAL database
// and a local production server (build under the same wrapper first):
//
//   npx tsx scripts/with-localdb.ts -- npm run demo:seed
//   npx tsx scripts/with-localdb.ts -- npm run build
//   npx tsx scripts/with-localdb.ts -- npx tsx scripts/with-server.ts scripts/ui-snapshots.ts
//
// Options (env): UI_SNAPSHOTS_OUT (default C:\Users\soufi\Desktop\kadence-handoff\ui-audit\<YYYY-MM-DD>),
// UI_SNAPSHOTS_ONLY (comma list of screen ids, e.g. "landing-en,owner-menu").
//
// Screens: landing (en, ar), sign-in, the invitation states (throwaway restaurant, invitations and account), customer menu on demo table 1 (menu,
// options dialog, cart bar, cart, order confirmation), kitchen board (as kitchen), owner pages (board, stats, menu,
// a dish's options + recipe editors opened, inventory, tables, print sheet, team). Each in light and dark
// (prefers-color-scheme emulation, nothing stored), at phone 390x844 and desktop 1440x900, plus tablet
// 1024x768 for the board and the owner pages. Pages are captured full height (viewport stretched to the
// document, capped at MAX_H); dialog states are captured at the real viewport.
//
// Checks on every capture (scoped to the dialog / opened dish for those states):
//   - axe-core: color-contrast, button-name, link-name;
//   - own: each visible interactive element (link, button, input, select, textarea, summary, role=button/link,
//     tabindex>=0) measured on the screenshot's pixels: "surround" = the dominant colour of a 4 px ring around
//     the element; "vs surround" = the best contrast of any frequent colour inside the element (fill, border,
//     label, icon; for inputs only the 2 px edge band) against it; "label vs fill" = best contrast of a
//     frequent inner colour against the element's own fill, when it has a distinct fill. Under 3:1 on either
//     fails (WCAG 1.4.11). Also: zero-size, opacity 0, off-screen, cut by the viewport edge, clipped by a
//     container, or covered by another element at its centre (while keyboard-reachable).
// Board spread (review shots of the tempo states): the board as kitchen, waiter and owner, in en and ar, at tablet
// and phone, after re-stamping the demo's active orders into a fixed spread: in each column (New, Preparing,
// Ready) one order on tempo, one drifting, one off tempo, mid-band, re-stamped before every role x locale batch.
// LOCAL DATABASE ONLY (refused otherwise): it rewrites the status and times of the demo's active orders outside
// table 1 (re-seed to restore) and adds tracked extra orders when fewer than 9 exist (deleted in cleanup).
// UI_SNAPSHOTS_ONLY=board-spread runs just this group.
// Output: <screen>__<viewport>__<theme>.png, index.html (contact sheet), results.json, failures.md.
// Cleanup in `finally`: the run's orders, demo sessions, throttle rows and invitation, with proof.
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { inflateSync } from "node:zlib";
import { randomBytes } from "node:crypto";
import { createRequire } from "node:module";
import { prisma } from "../lib/prisma";
import { auth } from "../lib/auth";
import { hashClientIp } from "../lib/throttle";
import { hashToken } from "../lib/invite-token";
import { DEMO_CONFIG } from "../lib/demo-config";

const EDGE = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const BASE = process.env.BASE_URL ?? "http://localhost:3100";
const PORT = 9343;
const MAX_H = 9000;
const IP = "203.0.113.230";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const day = (() => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; })();
const OUT = process.env.UI_SNAPSHOTS_OUT ?? `C:\\Users\\soufi\\Desktop\\kadence-handoff\\ui-audit\\${day}`;
const ONLY = process.env.UI_SNAPSHOTS_ONLY ? new Set(process.env.UI_SNAPSHOTS_ONLY.split(",")) : null;
const AXE_SOURCE = readFileSync(createRequire(import.meta.url).resolve("axe-core/axe.min.js"), "utf8");

type Theme = "light" | "dark";
type Viewport = { id: "phone" | "tablet" | "desktop"; width: number; height: number; mobile: boolean };
const PHONE: Viewport = { id: "phone", width: 390, height: 844, mobile: true };
const TABLET: Viewport = { id: "tablet", width: 1024, height: 768, mobile: true };
const DESKTOP: Viewport = { id: "desktop", width: 1440, height: 900, mobile: false };
const THEMES: Theme[] = ["light", "dark"];
const slug = DEMO_CONFIG.slug;

// The screen list, in contact-sheet order (group, id, title).
const SCREENS: { group: string; id: string; title: string }[] = [
  { group: "Public", id: "landing-en", title: "Landing (en)" },
  { group: "Public", id: "landing-ar", title: "Landing (ar, RTL)" },
  { group: "Public", id: "sign-in", title: "Sign-in" },
  { group: "Public", id: "invite", title: "Invitation: valid, new account (the create form)" },
  { group: "Public", id: "invite-has-account", title: "Invitation: an account exists, signed out (sign in to join)" },
  { group: "Public", id: "invite-other", title: "Invitation: signed in as another account" },
  { group: "Public", id: "invite-expired", title: "Invitation: expired" },
  { group: "Public", id: "invite-used", title: "Invitation: already used" },
  { group: "Public", id: "invite-invalid", title: "Invitation: invalid link (cancelled, replaced or mistyped)" },
  { group: "Kitchen", id: "kitchen-board", title: "Kitchen board (as kitchen)" },
  { group: "Owner", id: "owner-board", title: "Kitchen board as owner (the owner's navigation)" },
  { group: "Owner", id: "owner-board-ar", title: "Kitchen board as owner, Arabic (the sidebar in RTL)" },
  { group: "Owner", id: "owner-stats", title: "Sales (default range, 7 days)" },
  { group: "Owner", id: "owner-stats-today", title: "Sales, today" },
  { group: "Owner", id: "owner-stats-ar", title: "Sales, today, Arabic" },
  { group: "Owner", id: "owner-stats-week-ar", title: "Sales, 7 days, Arabic (both charts, RTL page)" },
  { group: "Owner", id: "owner-menu", title: "Menu editor" },
  { group: "Owner", id: "owner-menu-dish", title: "Menu editor: a dish opened (options + recipe)" },
  { group: "Owner", id: "owner-inventory", title: "Inventory" },
  { group: "Owner", id: "owner-inventory-ar", title: "Stock, Arabic" },
  { group: "Owner", id: "owner-inventory-sheet", title: "Stock: the restock sheet (bottom sheet on a phone)" },
  { group: "Owner", id: "owner-tables", title: "Tables" },
  { group: "Owner", id: "owner-tables-print", title: "Tables: print sheet" },
  { group: "Owner", id: "owner-team", title: "Team" },
];
const SPREAD_ROLES = ["kitchen", "waiter", "owner"] as const;
const SPREAD_LOCALES = ["en", "ar"] as const;
const CUSTOMER_SCREENS = { "customer-menu": "Menu", "customer-menu-fold": "Menu, first screen", "customer-menu-nophoto": "Menu, first screen, backdrop photo not loaded (slow or failed)", "customer-detail": "Dish detail", "customer-options": "Dish options dialog", "customer-cart-bar": "Menu with one item in the cart", "customer-cart": "Cart dialog", "customer-confirmation": "Order confirmation" };
const CUSTOMER = Object.keys(CUSTOMER_SCREENS);
for (const [id, title] of Object.entries(CUSTOMER_SCREENS)) for (const sfx of ["", "-ar"]) SCREENS.push({ group: "Customer (demo table 1)", id: `${id}${sfx}`, title: `${title}${sfx ? " (ar)" : ""}` });
for (const r of SPREAD_ROLES) for (const l of SPREAD_LOCALES) SCREENS.push({ group: "Board spread (tempo states)", id: `board-spread-${r}-${l}`, title: `Board as ${r} (${l})` });
const want = (id: string) => !ONLY || ONLY.has(id) || (ONLY.has("board-spread") && id.startsWith("board-spread-"));

// Minutes in the step for on tempo / drifting / off tempo, each in the middle of its band (lib/tempo.ts) so a
// batch of captures (under a minute) cannot cross a threshold.
const SPREAD = { PENDING: [0.5, 4, 9], PREPARING: [5, 16, 26], READY: [0.5, 3, 7] } as const;
const SPREAD_STEPS = ["PENDING", "PREPARING", "READY"] as const;
const LOCAL_DB = (() => { try { return ["localhost", "127.0.0.1", "[::1]", "::1"].includes(new URL(process.env.DATABASE_URL ?? "").hostname); } catch { return false; } })();
const spreadExtra: string[] = []; // fixture orders this run created (deleted in cleanup)
async function stampSpread(rid: string, table1Id: string | undefined) {
  if (!LOCAL_DB) throw new Error("board spread refused: DATABASE_URL is not a local database");
  const notTable1 = table1Id ? { tableId: table1Id } : undefined;
  const active = await prisma.order.findMany({
    where: { restaurantId: rid, status: { in: [...SPREAD_STEPS] }, NOT: notTable1 },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }], select: { id: true },
  });
  const plan = SPREAD_STEPS.flatMap((step) => SPREAD[step].map((min) => ({ step, min })));
  while (active.length < plan.length) {
    const table = await prisma.diningTable.findFirstOrThrow({ where: { restaurantId: rid, NOT: table1Id ? { id: table1Id } : undefined }, orderBy: { number: "desc" }, select: { id: true } });
    const dish = await prisma.menuItem.findFirstOrThrow({ where: { restaurantId: rid }, orderBy: { id: "asc" }, select: { id: true, name: true, price: true } });
    const o = await prisma.order.create({ data: { restaurantId: rid, tableId: table.id, items: { create: [{ menuItemId: dish.id, name: dish.name, unitPrice: dish.price, quantity: 1 }] } }, select: { id: true } });
    spreadExtra.push(o.id); active.push(o);
  }
  // Orders beyond the nine are put on tempo, cycling through the columns.
  const now = Date.now();
  await prisma.$transaction(active.map((o, i) => {
    const { step, min } = plan[i] ?? { step: SPREAD_STEPS[i % 3], min: SPREAD[SPREAD_STEPS[i % 3]][0] };
    const at = new Date(now - min * 60_000);
    const createdAt = step === "PENDING" ? at : new Date(at.getTime() - (step === "PREPARING" ? 3 : 15) * 60_000);
    return prisma.order.update({ where: { id: o.id }, data: { status: step, statusChangedAt: step === "PENDING" ? null : at, createdAt } });
  }));
}

// ---- Minimal PNG decoder (Chromium output: 8-bit RGB or RGBA, not interlaced) ----
type Img = { w: number; h: number; px: Uint8Array }; // RGBA
function decodePng(buf: Buffer): Img {
  let p = 8, w = 0, h = 0, ct = 0;
  const idat: Buffer[] = [];
  while (p < buf.length) {
    const len = buf.readUInt32BE(p); const type = buf.toString("ascii", p + 4, p + 8); const data = buf.subarray(p + 8, p + 8 + len);
    if (type === "IHDR") { w = data.readUInt32BE(0); h = data.readUInt32BE(4); ct = data[9]; if (data[8] !== 8 || data[12] !== 0) throw new Error("unsupported PNG"); }
    else if (type === "IDAT") idat.push(data);
    else if (type === "IEND") break;
    p += 12 + len;
  }
  const bpp = ct === 6 ? 4 : ct === 2 ? 3 : 0;
  if (!bpp) throw new Error(`unsupported PNG colour type ${ct}`);
  const raw = inflateSync(Buffer.concat(idat)); const stride = w * bpp;
  const cur = new Uint8Array(stride); let prev = new Uint8Array(stride);
  const px = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)]; const row = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    for (let i = 0; i < stride; i++) {
      const a = i >= bpp ? cur[i - bpp] : 0, b = prev[i], c = i >= bpp ? prev[i - bpp] : 0;
      let v = row[i];
      if (f === 1) v += a; else if (f === 2) v += b; else if (f === 3) v += (a + b) >> 1;
      else if (f === 4) { const pp = a + b - c, pa = Math.abs(pp - a), pb = Math.abs(pp - b), pc = Math.abs(pp - c); v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      cur[i] = v & 255;
    }
    for (let x = 0; x < w; x++) { const o = (y * w + x) * 4; px[o] = cur[x * bpp]; px[o + 1] = cur[x * bpp + 1]; px[o + 2] = cur[x * bpp + 2]; px[o + 3] = 255; }
    prev = Uint8Array.from(cur);
  }
  return { w, h, px };
}
const lum = (c: number[]) => { const f = (v: number) => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]); };
const ratio = (a: number[], b: number[]) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
// Colour histogram of a set of pixels (5-bit buckets, each with its mean colour), most frequent first.
function histogram(img: Img, pick: (x: number, y: number) => boolean, x0: number, y0: number, x1: number, y1: number) {
  const m = new Map<number, { n: number; r: number; g: number; b: number }>(); let total = 0;
  for (let y = Math.max(0, y0); y < Math.min(img.h, y1); y++) for (let x = Math.max(0, x0); x < Math.min(img.w, x1); x++) {
    if (!pick(x, y)) continue;
    const o = (y * img.w + x) * 4, r = img.px[o], g = img.px[o + 1], b = img.px[o + 2];
    const k = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
    const e = m.get(k) ?? { n: 0, r: 0, g: 0, b: 0 }; e.n++; e.r += r; e.g += g; e.b += b; m.set(k, e); total++;
  }
  const list = [...m.values()].map((e) => ({ n: e.n, c: [e.r / e.n, e.g / e.n, e.b / e.n] })).sort((a, b) => b.n - a.n);
  return { total, list };
}
const hex = (c: number[]) => "#" + c.map((v) => Math.round(v).toString(16).padStart(2, "0")).join("");

type El = { k: number; tag: string; text: string; x: number; y: number; w: number; h: number; disabled: boolean; field: boolean; problem: string | null };
type Measured = El & { surround?: string; fill?: string; vsSurround?: number; labelVsFill?: number | null };
// k-th highest contrast of the picked pixels against `ref`: robust to stray pixels, still catches thin strokes and
// small labels (k = 0.5% of the area, between 4 and 20 pixels).
function kthContrast(img: Img, pick: (x: number, y: number) => boolean, x0: number, y0: number, x1: number, y1: number, ref: number[]) {
  const vals: number[] = [];
  for (let y = Math.max(0, y0); y < Math.min(img.h, y1); y++) for (let x = Math.max(0, x0); x < Math.min(img.w, x1); x++) {
    if (!pick(x, y)) continue;
    const o = (y * img.w + x) * 4; vals.push(ratio([img.px[o], img.px[o + 1], img.px[o + 2]], ref));
  }
  if (!vals.length) return 1;
  vals.sort((a, b) => b - a);
  return vals[Math.min(vals.length - 1, Math.max(4, Math.min(20, Math.round(vals.length * 0.005))) - 1)];
}
function measure(img: Img, e: El): Measured {
  const x0 = Math.round(e.x), y0 = Math.round(e.y), x1 = Math.round(e.x + e.w), y1 = Math.round(e.y + e.h);
  const ring = histogram(img, (x, y) => x < x0 || x >= x1 || y < y0 || y >= y1, x0 - 4, y0 - 4, x1 + 4, y1 + 4);
  const inside = histogram(img, () => true, x0, y0, x1, y1);
  if (!ring.total || !inside.total) return e;
  const surround = ring.list[0].c, fill = inside.list[0].c;
  const all = () => true, band = (x: number, y: number) => x < x0 + 2 || x >= x1 - 2 || y < y0 + 2 || y >= y1 - 2;
  const vsSurround = kthContrast(img, e.field ? band : all, x0, y0, x1, y1, surround);
  const distinctFill = ratio(fill, surround) >= 1.1;
  const labelVsFill = !e.field && distinctFill ? kthContrast(img, all, x0, y0, x1, y1, fill) : null;
  return { ...e, surround: hex(surround), fill: hex(fill), vsSurround: +vsSurround.toFixed(2), labelVsFill: labelVsFill === null ? null : +labelVsFill.toFixed(2) };
}

// In-page: index interactive elements within `scope`, classify visibility. Runs with the final viewport.
const COLLECT = (scopeSel: string | null) => `(() => {
  const SEL = 'a[href], button, input:not([type=hidden]), select, textarea, summary, [role=button], [role=link], [tabindex]:not([tabindex="-1"])';
  const scope = ${scopeSel ? `document.querySelector(${JSON.stringify(scopeSel)})` : "document"} || document;
  const vw = document.documentElement.clientWidth, vh = window.innerHeight;
  const out = []; let k = 0;
  for (const el of scope.querySelectorAll(SEL)) {
    if (!el.checkVisibility({ checkVisibilityCSS: true })) continue;            // display/visibility/closed details: intentionally hidden
    if (el.closest('[aria-hidden="true"], [inert]')) continue;
    const r = el.getBoundingClientRect();
    let op = 1; for (let a = el; a; a = a.parentElement) op *= +getComputedStyle(a).opacity;
    const text = (el.getAttribute("aria-label") || el.innerText || el.value || el.placeholder || el.title || el.getAttribute("href") || "").replace(/\\s+/g, " ").trim().slice(0, 70);
    const disabled = !!(el.disabled || el.getAttribute("aria-disabled") === "true");
    const field = /^(INPUT|SELECT|TEXTAREA)$/.test(el.tagName) && !/^(submit|button|checkbox|radio|reset)$/.test(el.type);
    let problem = null;
    if (r.width < 2 || r.height < 2) {
      el.focus({ preventScroll: true }); const f = el.getBoundingClientRect(); el.blur();     // a skip link that appears on focus is fine
      if (f.width < 2 || f.height < 2) problem = "zero-size (" + Math.round(r.width) + "x" + Math.round(r.height) + ", also when focused)";
      else continue;
    }
    else if (op < 0.1) problem = "invisible (opacity " + op.toFixed(2) + ")";
    else if (r.bottom <= 0 || r.top >= vh) problem = "outside the capture";                // below the fold (dialog captures) or past MAX_H: not measured, not a failure
    else {
      let scroller = false;
      for (let a = el.parentElement; a && a !== document.body; a = a.parentElement) {
        const cs = getComputedStyle(a);
        if (/(auto|scroll)/.test(cs.overflowX + cs.overflowY)) {
          scroller = true;
          // A strip that fades its edges (data-more-*, 40 px): what lies under a fade is announced by it and is
          // not measured here. Without the cue it is measured, and fails, like anything else.
          const ar = a.getBoundingClientRect();
          if ((a.hasAttribute("data-more-right") && r.right > ar.right - 40) || (a.hasAttribute("data-more-left") && r.left < ar.left + 40)) problem = "outside the capture";
          break;
        }
        if (/(hidden|clip)/.test(cs.overflowX + cs.overflowY)) {
          const ar = a.getBoundingClientRect();
          if (r.right <= ar.left + 1 || r.left >= ar.right - 1 || r.bottom <= ar.top + 1 || r.top >= ar.bottom - 1) { problem = "clipped by container"; break; }
        }
      }
      if (!problem && !scroller && (r.right <= 0 || r.left >= vw)) problem = "off-screen (x " + Math.round(r.left) + ")";
      if (!problem && !scroller && (r.left < -1 || r.right > vw + 1)) problem = "cut by viewport edge (" + Math.round(r.left) + ".." + Math.round(r.right) + " of " + vw + ")";
      if (!problem) {
        const cx = Math.min(vw - 1, Math.max(0, r.left + r.width / 2)), cy = Math.min(vh - 1, Math.max(0, r.top + r.height / 2));
        const hit = document.elementFromPoint(cx, cy);
        if (hit && hit !== el && !el.contains(hit) && !hit.contains(el) && !(el.labels && [...el.labels].some((l) => l.contains(hit)))) {
          problem = "covered by <" + hit.tagName.toLowerCase() + (hit.className && typeof hit.className === "string" ? "." + hit.className.split(" ").slice(0, 2).join(".") : "") + ">";
        }
      }
    }
    el.setAttribute("data-uisnap", String(k));
    out.push({ k: k++, tag: el.tagName.toLowerCase() + (el.type && el.tagName !== "A" ? "[" + el.type + "]" : ""), text, x: r.left, y: r.top, w: r.width, h: r.height, disabled, field, problem });
  }
  return out;
})()`;

const AXE_RUN = (scopeSel: string | null) => `(async () => {
  const ctx = ${scopeSel ? `document.querySelector(${JSON.stringify(scopeSel)}) || document` : "document"};
  const r = await axe.run(ctx, { runOnly: { type: "rule", values: ["color-contrast", "button-name", "link-name"] }, resultTypes: ["violations", "incomplete"] });
  const SEL = 'a[href], button, input:not([type=hidden]), select, textarea, summary, [role=button], [role=link], [tabindex]:not([tabindex="-1"])';
  const map = (kind) => (v) => v.nodes.map((n) => {
    let el = null; try { el = document.querySelector(n.target[0]); } catch {}
    const ia = el && el.closest(SEL);
    return { kind, rule: v.id, target: String(n.target[0]).slice(0, 120), text: ((el && (el.getAttribute("aria-label") || el.innerText)) || "").replace(/\\s+/g, " ").trim().slice(0, 70),
      k: ia && ia.hasAttribute("data-uisnap") ? +ia.getAttribute("data-uisnap") : null, ratio: n.any && n.any[0] && n.any[0].data && n.any[0].data.contrastRatio || null,
      fg: n.any && n.any[0] && n.any[0].data && n.any[0].data.fgColor || null, bg: n.any && n.any[0] && n.any[0].data && n.any[0].data.bgColor || null };
  });
  return [...r.violations.flatMap(map("violation")), ...r.incomplete.flatMap(map("incomplete"))];
})()`;

// Chart labels (Dec 12, owner: "10,000" was cut to "),000" on the production Sales page): every axis, value and
// day/hour label of a chart must be whole. A label is clipped when any clipping ancestor (overflow not visible; an
// SVG clips at its viewBox) cannot show all of it: a scroll box only reaches what is right of / below its start, so
// a label sticking out of its left or top edge is lost for good. Also a label that truncates its own text.
const CHART_LABELS = `(() => {
  const out = [];
  const labels = document.querySelectorAll("[data-chart-label], .sales-card svg text");
  labels.forEach((el) => {
    const r = el.getBoundingClientRect();
    if (r.width === 0 && r.height === 0) return;
    const text = (el.textContent || "").trim().slice(0, 24);
    const why = [];
    if (el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).overflow !== "visible") why.push("text truncated");
    for (let a = el.parentElement; a && a !== document.documentElement; a = a.parentElement) {
      const cs = getComputedStyle(a);
      const isSvg = a instanceof SVGSVGElement;
      if (!isSvg && cs.overflowX === "visible" && cs.overflowY === "visible") continue;
      const b = a.getBoundingClientRect();
      const left = b.left + a.clientLeft - (isSvg ? 0 : a.scrollLeft), top = b.top + a.clientTop - (isSvg ? 0 : a.scrollTop);
      const right = isSvg ? b.right : left + a.scrollWidth, bottom = isSvg ? b.bottom : top + a.scrollHeight;
      const cut = [r.left < left - 0.5 && "left", r.top < top - 0.5 && "top", r.right > right + 0.5 && "right", r.bottom > bottom + 0.5 && "bottom"].filter(Boolean);
      if (cut.length) { why.push("cut at the " + cut.join("+") + " of " + (isSvg ? "svg" : a.tagName.toLowerCase() + (a.className && typeof a.className === "string" ? "." + a.className.split(" ")[0] : ""))); break; }
    }
    if (why.length) out.push(text + ": " + why.join("; "));
  });
  // At tablet and desktop widths a chart must fit its card (sideways scrolling is the phone fallback only).
  if (innerWidth >= 768) document.querySelectorAll(".chart-scroll").forEach((s) => { if (s.scrollWidth > s.clientWidth + 1) out.push("chart scrolls sideways at " + innerWidth + " px (" + s.scrollWidth + " > " + s.clientWidth + ")"); });
  // Landing demo head (Dec 13): the desktop QR card rises beside the headline's last line; it must never meet the
  // headline's glyphs (line boxes, so a longer translation that reaches the far edge fails here).
  const qrCard = document.querySelector(".l-demo-head .l-qr-card"), head = document.querySelector("#demo-title");
  if (qrCard && head && qrCard.getClientRects().length) {
    const q = qrCard.getBoundingClientRect(), range = document.createRange(); range.selectNodeContents(head);
    for (const r of range.getClientRects()) if (r.width && r.left < q.right && r.right > q.left && r.top < q.bottom && r.bottom > q.top) { out.push("landing: the demo QR card overlaps the demo headline at " + innerWidth + " px"); break; }
  }
  return { count: labels.length, clipped: out };
})()`;

type AxeNode = { kind: string; rule: string; target: string; text: string; k: number | null; ratio: number | null; fg: string | null; bg: string | null };
type Shot = { screen: string; viewport: string; theme: Theme; file: string; url: string; width: number; height: number; truncated: boolean; hOverflow: number;
  elements: Measured[]; axe: AxeNode[]; fails: { k: number; reasons: string[] }[]; chartLabels: number; clippedLabels: string[] };
const shots: Shot[] = [];

async function browser() {
  const profile = mkdtempSync(join(tmpdir(), "kadence-snap-"));
  const edge = spawn(EDGE, ["--headless=new", "--disable-gpu", "--no-first-run", "--disable-extensions", "--hide-scrollbars", `--user-data-dir=${profile}`, `--remote-debugging-port=${PORT}`, "about:blank"], { stdio: "ignore" });
  let target: { webSocketDebuggerUrl: string } | undefined;
  for (let i = 0; i < 40 && !target; i++) {
    await sleep(250);
    try { target = ((await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()) as { type: string; webSocketDebuggerUrl: string }[]).find((t) => t.type === "page"); } catch { /* not up yet */ }
  }
  if (!target) throw new Error("no DevTools endpoint");
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((res) => ws.addEventListener("open", res));
  let id = 0;
  const pending = new Map<number, (v: { result?: unknown; error?: { message: string } }) => void>();
  const events: ((m: { method: string }) => void)[] = [];
  ws.addEventListener("message", (e) => { const m = JSON.parse(String(e.data)); if (m.id) pending.get(m.id)?.(m); else events.forEach((f) => f(m)); });
  const send = <T>(method: string, params: object = {}) => new Promise<T>((res, rej) => { const i = ++id; pending.set(i, (m) => (m.error ? rej(new Error(`${method}: ${m.error.message}`)) : res(m.result as T))); ws.send(JSON.stringify({ id: i, method, params })); });
  const loaded = () => new Promise<void>((res) => { const t = setTimeout(res, 30000); events.push((m) => { if (m.method === "Page.loadEventFired") { clearTimeout(t); res(); } }); });
  const evalJs = async <T = unknown>(expression: string) => {
    const r = await send<{ result: { value: T }; exceptionDetails?: { text: string; exception?: { description?: string } } }>("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(`page script: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`);
    return r.result?.value;
  };
  const settle = async () => { await evalJs("document.fonts.ready.then(() => true)"); await sleep(700); };
  const go = async (path: string) => { const l = loaded(); await send("Page.navigate", { url: BASE + path }); await l; await sleep(800); await settle(); };
  let vp: Viewport = DESKTOP;
  const setViewport = async (v: Viewport, height = v.height) => {
    vp = v;
    await send("Emulation.setDeviceMetricsOverride", { width: v.width, height, deviceScaleFactor: 1, mobile: v.mobile });
    await send("Emulation.setTouchEmulationEnabled", { enabled: v.mobile });
  };
  // After a theme switch, wait for the colour transitions to finish (Dec 12: axe once ran while the customer menu's
  // 120 ms colour transitions were mid-flight after dark -> light and read dark-theme ink on the light page,
  // 1.14:1; reproduced: 5 violations at ~100 ms, 0 from 350 ms on). The audit measures the settled page.
  const setTheme = async (t: Theme) => {
    await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: t }] });
    await sleep(350);
    for (let i = 0; i < 30 && (await evalJs<number>(`document.getAnimations().filter((a) => a instanceof CSSTransition && a.playState === "running").length`)) > 0; i++) await sleep(100);
  };
  await send("Page.enable"); await send("Runtime.enable"); await send("Network.enable");
  await send("Emulation.setFocusEmulationEnabled", { enabled: true }); // headless pages are unfocused: :focus would never match
  await send("Network.setExtraHTTPHeaders", { headers: { "x-forwarded-for": IP } });
  await send("Page.addScriptToEvaluateOnNewDocument", { source: "try{localStorage.removeItem('kadence-theme')}catch(e){}" });

  // One capture + checks. full: stretch the viewport to the document (pages); else the real viewport (dialogs).
  const capture = async (screen: string, theme: Theme, opts: { full?: boolean; scope?: string | null; clipToScope?: boolean } = {}) => {
    const full = opts.full ?? true, scope = opts.scope ?? null;
    const v = vp;
    const hOverflow = await evalJs<number>("Math.max(0, document.documentElement.scrollWidth - document.documentElement.clientWidth)");
    let height = v.height, truncated = false;
    if (full) {
      const docH = await evalJs<number>("Math.max(document.documentElement.scrollHeight, document.body.scrollHeight)");
      height = Math.min(MAX_H, Math.max(v.height, docH)); truncated = docH > MAX_H;
      await evalJs("window.scrollTo({ top: 0, behavior: 'instant' })");
      await setViewport(v, height); await sleep(500);
    }
    await evalJs("document.querySelectorAll('[data-uisnap]').forEach((e) => e.removeAttribute('data-uisnap'))");
    const els = await evalJs<El[]>(COLLECT(scope));
    const chart = await evalJs<{ count: number; clipped: string[] }>(CHART_LABELS);
    if (!(await evalJs<boolean>("typeof axe !== 'undefined'"))) await evalJs(AXE_SOURCE + ";true");
    const axeNodes = await evalJs<AxeNode[]>(AXE_RUN(scope));
    let clip: { x: number; y: number; width: number; height: number } | undefined;
    if (opts.clipToScope && scope) {
      const r = await evalJs<{ y: number; h: number }>(`(() => { const r = document.querySelector(${JSON.stringify(scope)}).getBoundingClientRect(); return { y: r.top, h: r.height }; })()`);
      clip = { x: 0, y: Math.max(0, r.y - 16), width: v.width, height: Math.min(height - Math.max(0, r.y - 16), r.h + 32) };
    }
    const { data } = await send<{ data: string }>("Page.captureScreenshot", { format: "png", ...(clip ? { clip: { ...clip, scale: 1 } } : {}) });
    const buf = Buffer.from(data, "base64");
    const file = `${screen}__${v.id}__${theme}.png`;
    writeFileSync(join(OUT, file), buf);
    const img = decodePng(buf);
    const off = clip ? { x: clip.x, y: clip.y } : { x: 0, y: 0 };
    const measured: Measured[] = els.map((e) => (e.problem ? e : measure(img, { ...e, x: e.x - off.x, y: e.y - off.y })));
    const fails: Shot["fails"] = [];
    for (const e of measured) {
      const reasons: string[] = [];
      if (e.problem === "outside the capture") continue;
      if (e.problem) reasons.push(e.problem);
      else if (!e.disabled) {
        if (e.vsSurround !== undefined && e.vsSurround < 3) reasons.push(`vs surround ${e.vsSurround}:1`);
        if (e.labelVsFill != null && e.labelVsFill < 3) reasons.push(`label vs fill ${e.labelVsFill}:1`);
      }
      for (const a of axeNodes.filter((n) => n.k === e.k && n.kind === "violation")) reasons.push(`axe ${a.rule}${a.ratio ? ` ${a.ratio}:1` : ""}`);
      if (reasons.length) fails.push({ k: e.k, reasons });
    }
    shots.push({ screen, viewport: v.id, theme, file, url: await evalJs<string>("location.pathname"), width: v.width, height: clip ? clip.height : height, truncated, hOverflow, elements: measured, axe: axeNodes, fails, chartLabels: chart.count, clippedLabels: chart.clipped });
    console.log(`shot ${file}: ${els.length} interactive, ${fails.length} failing, axe ${axeNodes.filter((n) => n.kind === "violation").length} violations${chart.count ? `, chart labels ${chart.count} (${chart.clipped.length} clipped)` : ""}`);
    for (const c of chart.clipped) console.log(`  CLIPPED  ${c}`);
    if (full) { await setViewport(v); await sleep(300); }
  };
  const close = async () => {
    try { ws.close(); } catch { /* */ }
    spawnSync("taskkill", ["/PID", String(edge.pid), "/T", "/F"], { stdio: "ignore" });
    await sleep(500);
    for (const pid of snapPids()) spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore" });
    await sleep(500);
    try { rmSync(profile, { recursive: true, force: true }); } catch { /* */ }
  };
  return { send, evalJs, go, setViewport, setTheme, capture, close, settle };
}
type B = Awaited<ReturnType<typeof browser>>;
function snapPids(): number[] {
  const r = spawnSync("powershell", ["-NoProfile", "-Command",
    `Get-CimInstance Win32_Process -Filter "name='msedge.exe'" | Where-Object { $_.CommandLine -like '*kadence-snap-*' } | ForEach-Object { $_.ProcessId }`], { encoding: "utf8" });
  return r.stdout.split(/\s+/).filter(Boolean).map(Number);
}

// A page in both themes at each viewport.
async function page(b: B, screen: string, path: string, viewports: Viewport[]) {
  if (!want(screen)) return;
  for (const v of viewports) {
    await b.setViewport(v); await b.setTheme("light"); await b.go(path);
    for (const t of THEMES) { await b.setTheme(t); await b.capture(screen, t); }
  }
}
async function demoLogin(b: B, role: "owner" | "kitchen" | "waiter") {
  await b.setViewport(DESKTOP); await b.go("/en");
  const nav = new Promise<void>((res) => setTimeout(res, 8000));
  await b.evalJs(`(() => { const f = [...document.querySelectorAll('form[action="/api/demo-login"]')].find((f) => f.querySelector('input[name=role][value=${role}]')); f.requestSubmit(); return true; })()`);
  await nav;
  const path = await b.evalJs<string>("location.pathname");
  if (!path.startsWith(`/en/kitchen/${slug}`)) throw new Error(`demo login as ${role} landed on ${path}`);
}

async function main() {
  mkdirSync(OUT, { recursive: true });
  const started = new Date();
  const demo = await prisma.restaurant.findUniqueOrThrow({ where: { slug }, select: { id: true } });
  const owner = await prisma.membership.findFirstOrThrow({ where: { restaurantId: demo.id, role: "OWNER" }, select: { userId: true } });
  // Invitation states (auth slice 4, Dec 12): a throwaway NON-demo restaurant (a demo restaurant's invitation shows
  // the demo state), real 43-character tokens (32 random bytes, as lib/invitations-core.ts; the old 24-byte token
  // was 32 characters, so the "invite" capture always showed the invalid page), a throwaway account for "has an
  // account" and "signed in as another account". All removed in cleanup.
  const snapTag = randomBytes(3).toString("hex");
  const inviteEmail = (who: string) => `ui-snap-${who}-${snapTag}@example.test`;
  const inviteRestaurant = await prisma.restaurant.create({ data: { name: "Dar Zitoun", slug: `ui-snap-auth-${snapTag}`, isDemo: false } });
  const otherPassword = randomBytes(18).toString("base64url");
  const otherUser = await auth.api.signUpEmail({ body: { name: "UI snap other", email: inviteEmail("other"), password: otherPassword } });
  const invite = async (who: string, extra: { expiresAt?: Date; acceptedAt?: Date } = {}) => {
    const token = randomBytes(32).toString("base64url");
    await prisma.invitation.create({ data: { restaurantId: inviteRestaurant.id, email: inviteEmail(who), role: "KITCHEN", tokenHash: hashToken(token), expiresAt: extra.expiresAt ?? new Date(Date.now() + 3.5 * 86_400_000), acceptedAt: extra.acceptedAt, invitedById: owner.userId } });
    return token;
  };
  const inviteToken = await invite("new");
  const inviteOtherToken = await invite("other");
  const inviteExpiredToken = await invite("late", { expiresAt: new Date(Date.now() - 3 * 86_400_000) });
  const inviteUsedToken = await invite("done", { acceptedAt: new Date(Date.now() - 2 * 86_400_000) });
  let failed = false;
  try {
    // 1) Public pages and the customer flow (no account).
    let b = await browser();
    try {
      await page(b, "landing-en", "/en", [PHONE, DESKTOP]);
      await page(b, "landing-ar", "/ar", [PHONE, DESKTOP]);
      await page(b, "sign-in", "/en/sign-in", [PHONE, DESKTOP]);
      await page(b, "invite", `/en/invite/${inviteToken}`, [PHONE, DESKTOP]);
      await page(b, "invite-has-account", `/en/invite/${inviteOtherToken}`, [PHONE, DESKTOP]);
      await page(b, "invite-expired", `/fr/invite/${inviteExpiredToken}`, [PHONE, DESKTOP]);
      await page(b, "invite-used", `/ar/invite/${inviteUsedToken}`, [PHONE, DESKTOP]);
      await page(b, "invite-invalid", `/en/invite/${randomBytes(32).toString("base64url")}`, [PHONE, DESKTOP]);
      if (CUSTOMER.some((id) => want(id) || want(`${id}-ar`))) {
        // The blurred backdrop photo not loaded yet (slow network) or failed: the photo is refused, so the menu
        // sits on the backdrop's base colour + wash (owner, Dec 12). Fresh load per theme, first screen.
        if (want("customer-menu-nophoto") || want("customer-menu-nophoto-ar")) {
          await b.send("Network.setBlockedURLs", { urls: ["*/demo/dishes/mint-tea-*"] });
          try {
            for (const [locale, sfx] of [["en", ""], ["ar", "-ar"]] as const) for (const v of [PHONE, DESKTOP]) for (const t of THEMES) {
              await b.setViewport(v); await b.setTheme(t);
              await b.go(`/${locale}/r/${slug}/t/${DEMO_CONFIG.table1Code}`);
              const photo = await b.evalJs<string>(`(() => { const p = document.querySelector(".cg-backdrop-photo"); const e = performance.getEntriesByType("resource").find((r) => r.name.includes("mint-tea")); return !p ? "none" : e && e.transferSize > 0 ? "loaded" : "not loaded"; })()`);
              if (photo !== "not loaded") throw new Error(`customer-menu-nophoto: the backdrop photo is "${photo}", expected not loaded`);
              await b.capture(`customer-menu-nophoto${sfx}`, t, { full: false });
            }
          } finally { await b.send("Network.setBlockedURLs", { urls: [] }); }
        }
        for (const [locale, sfx] of [["en", ""], ["ar", "-ar"]] as const) for (const v of [PHONE, DESKTOP]) {
          await b.setViewport(v); await b.setTheme("light");
          await b.evalJs("try{sessionStorage.clear()}catch(e){} true"); // a sent order would be restored
          await prisma.order.deleteMany({ where: { restaurantId: demo.id, table: { code: DEMO_CONFIG.table1Code }, createdAt: { gte: started } } }); // the per-table limit
          await b.go(`/${locale}/r/${slug}/t/${DEMO_CONFIG.table1Code}`);
          for (const t of THEMES) { await b.setTheme(t); await b.capture(`customer-menu${sfx}`, t); }
          for (const t of THEMES) { await b.setTheme(t); await b.capture(`customer-menu-fold${sfx}`, t, { full: false }); }
          // Dish detail (tap on a dish with a photo), then the options dialog of the first dish with options.
          for (const [id, find] of [
            ["customer-detail", `[...document.querySelectorAll("main li")].find((li) => li.querySelector('img[data-photo]') && li.querySelector('.cg-act button[aria-haspopup="dialog"]'))?.querySelector(".cg-open")`],
            ["customer-options", `document.querySelector('main li .cg-act button[aria-haspopup="dialog"]')`],
          ] as const) {
            if (!(await b.evalJs<boolean>(`(() => { const x = ${find}; if (!x) return false; x.click(); return true; })()`))) throw new Error(`${id}: no dish to open`);
            await sleep(900);
            for (let i = 0; i < 40 && !(await b.evalJs<boolean>(`[...document.querySelectorAll("dialog[open] img")].every((i) => i.complete)`)); i++) await sleep(250);
            for (const t of THEMES) { await b.setTheme(t); await b.capture(`${id}${sfx}`, t, { full: false, scope: "dialog[open]" }); }
            await b.evalJs(`document.querySelector("dialog[open]")?.close(); true`); await sleep(400);
          }
          // One simple dish into the cart (an "add" button that opens no dialog).
          await b.evalJs(`(() => { document.querySelector('main li .cg-act button:not([aria-haspopup])').click(); return true; })()`);
          await sleep(600);
          for (const t of THEMES) { await b.setTheme(t); await b.capture(`customer-cart-bar${sfx}`, t); }
          await b.evalJs(`(() => { document.querySelector(".cg-cartbar button").click(); return true; })()`);
          await sleep(700);
          for (const t of THEMES) { await b.setTheme(t); await b.capture(`customer-cart${sfx}`, t, { full: false, scope: "dialog[open]" }); }
          await b.evalJs(`(() => { document.querySelector("dialog[open] [data-place-order]").click(); return true; })()`);
          let ok = false;
          for (let i = 0; i < 40 && !ok; i++) { await sleep(250); ok = await b.evalJs<boolean>(`!!document.querySelector('[data-confirmation]') && !document.querySelector("dialog[open]")`); }
          if (!ok) throw new Error("no order confirmation shown");
          // As in the mockup frame: the kitchen has started it (the screen polls every 15 s).
          await prisma.order.updateMany({ where: { restaurantId: demo.id, table: { code: DEMO_CONFIG.table1Code }, createdAt: { gte: started } }, data: { status: "PREPARING", statusChangedAt: new Date() } });
          let cooking = false;
          for (let i = 0; i < 100 && !cooking; i++) { await sleep(250); cooking = await b.evalJs<boolean>(`!!document.querySelector('[data-confirmation] [aria-current="step"]')`); }
          if (!cooking) throw new Error("the confirmation never showed the order in preparation");
          await sleep(500);
          for (const t of THEMES) { await b.setTheme(t); await b.capture(`customer-confirmation${sfx}`, t); }
        }
      }
    } finally { await b.close(); }

    // 1b) An invitation opened while signed in as ANOTHER account (a throwaway, signed in through the sign-in form).
    if (want("invite-other")) {
      b = await browser();
      try {
        await b.setViewport(DESKTOP); await b.go("/en/sign-in");
        await b.evalJs(`(() => { const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
          const f = (id, v) => { const e = document.getElementById(id); set.call(e, v); e.dispatchEvent(new Event("input", { bubbles: true })); };
          f("email", ${JSON.stringify(inviteEmail("other"))}); f("password", ${JSON.stringify(otherPassword)}); document.querySelector("form").requestSubmit(); return true; })()`);
        let signedIn = false;
        for (let i = 0; i < 40 && !signedIn; i++) { await sleep(250); signedIn = (await b.evalJs<string>("location.pathname")).startsWith("/en/kitchen"); }
        if (!signedIn) throw new Error("invite-other: the throwaway account could not sign in");
        await page(b, "invite-other", `/en/invite/${inviteToken}`, [PHONE, DESKTOP]);
      } finally { await b.close(); }
    }

    // 2) Kitchen board as the kitchen account.
    if (want("kitchen-board")) {
      b = await browser();
      try { await demoLogin(b, "kitchen"); await page(b, "kitchen-board", `/en/kitchen/${slug}`, [PHONE, TABLET, DESKTOP]); } finally { await b.close(); }
    }

    // 3) Owner pages.
    const ownerScreens = ["owner-board", "owner-board-ar", "owner-stats", "owner-stats-today", "owner-stats-ar", "owner-stats-week-ar", "owner-menu", "owner-menu-dish", "owner-inventory", "owner-inventory-ar", "owner-inventory-sheet", "owner-tables", "owner-tables-print", "owner-team"];
    if (ownerScreens.some(want)) {
      b = await browser();
      try {
        await demoLogin(b, "owner");
        const all = [PHONE, TABLET, DESKTOP];
        await page(b, "owner-board", `/en/kitchen/${slug}`, all);
        await page(b, "owner-board-ar", `/ar/kitchen/${slug}`, all);
        await page(b, "owner-stats", `/en/kitchen/${slug}/stats`, all);
        await page(b, "owner-stats-today", `/en/kitchen/${slug}/stats?range=today`, all);
        await page(b, "owner-stats-ar", `/ar/kitchen/${slug}/stats?range=today`, all);
        await page(b, "owner-stats-week-ar", `/ar/kitchen/${slug}/stats`, all);
        await page(b, "owner-menu", `/en/kitchen/${slug}/menu`, all);
        if (want("owner-menu-dish")) {
          for (const v of all) {
            await b.setViewport(v); await b.setTheme("light"); await b.go(`/en/kitchen/${slug}/menu`);
            // The first dish with an option group and a recipe: open its editor and every nested editor.
            const found = await b.evalJs<boolean>(`(() => {
              const d = [...document.querySelectorAll("details")].find((d) => (d.querySelector(':scope > div > section[aria-labelledby^="options-"]')?.querySelectorAll("details").length ?? 0) >= 3 && /\\(([1-9]\\d*)\\)/.test(d.querySelector(':scope > div > details > summary')?.textContent || ""));
              if (!d) return false; d.setAttribute("data-uisnap-dish", ""); d.open = true; d.querySelectorAll("details").forEach((x) => (x.open = true)); return true; })()`);
            if (!found) throw new Error("no dish with options and a recipe in the demo menu");
            await sleep(500);
            for (const t of THEMES) { await b.setTheme(t); await b.capture("owner-menu-dish", t, { scope: "details[data-uisnap-dish]", clipToScope: true }); }
          }
        }
        await page(b, "owner-inventory", `/en/kitchen/${slug}/inventory`, all);
        await page(b, "owner-inventory-ar", `/ar/kitchen/${slug}/inventory`, all);
        if (want("owner-inventory-sheet")) {
          for (const v of all) {
            await b.setViewport(v); await b.setTheme("light"); await b.go(`/en/kitchen/${slug}/inventory`);
            // The first restock button (round +) opens its sheet (components/stock-sheet.tsx).
            await b.evalJs(`(() => { document.querySelector("[data-ingredient] .stock-row-actions button").click(); return true; })()`);
            await sleep(500);
            for (const t of THEMES) { await b.setTheme(t); await b.capture("owner-inventory-sheet", t, { full: false, scope: "dialog[open]" }); }
          }
        }
        await page(b, "owner-tables", `/en/kitchen/${slug}/tables`, all);
        await page(b, "owner-tables-print", `/en/kitchen/${slug}/tables/print`, all);
        await page(b, "owner-team", `/en/kitchen/${slug}/team`, all);
      } finally { await b.close(); }
    }
    // 4) Board spread: every role, en and ar, tablet and phone, light and dark.
    if (SCREENS.some((sc) => sc.id.startsWith("board-spread-") && want(sc.id))) {
      const table1 = await prisma.diningTable.findFirst({ where: { restaurantId: demo.id, code: DEMO_CONFIG.table1Code }, select: { id: true } });
      for (const role of SPREAD_ROLES) {
        if (!SPREAD_LOCALES.some((l) => want(`board-spread-${role}-${l}`))) continue;
        b = await browser();
        try {
          await demoLogin(b, role);
          for (const l of SPREAD_LOCALES) {
            if (!want(`board-spread-${role}-${l}`)) continue;
            await stampSpread(demo.id, table1?.id);
            await page(b, `board-spread-${role}-${l}`, `/${l}/kitchen/${slug}`, [TABLET, PHONE]);
          }
        } finally { await b.close(); }
      }
    }
  } catch (e) {
    failed = true;
    console.error(`FAIL  ${e instanceof Error ? e.message : String(e)}`);
  } finally {
    // Cleanup: the run's orders on table 1, demo sessions opened by this run, throttle rows, the invitation.
    const table = await prisma.diningTable.findFirst({ where: { restaurantId: demo.id, code: DEMO_CONFIG.table1Code }, select: { id: true } });
    const orderWhere = { restaurantId: demo.id, tableId: table?.id, createdAt: { gte: started } };
    await prisma.order.deleteMany({ where: orderWhere });
    const sessionWhere = { createdAt: { gte: started }, user: { memberships: { some: { restaurantId: demo.id } } } };
    await prisma.session.deleteMany({ where: sessionWhere });
    const keys = ["demo-login", "demo-write", "order-status"].map((p) => `${p}:ip:${hashClientIp(IP)}`).concat("order-status:global");
    await prisma.throttleBucket.deleteMany({ where: { key: { startsWith: "order-status:order:" } } });
    await prisma.throttleBucket.deleteMany({ where: { key: { in: keys } } });
    await prisma.invitation.deleteMany({ where: { restaurantId: inviteRestaurant.id } });
    await prisma.session.deleteMany({ where: { userId: otherUser.user.id } });
    await prisma.account.deleteMany({ where: { userId: otherUser.user.id } });
    await prisma.user.deleteMany({ where: { id: otherUser.user.id } });
    await prisma.restaurant.deleteMany({ where: { id: inviteRestaurant.id } });
    await prisma.rateLimit.deleteMany({ where: { key: { startsWith: IP } } });
    if (spreadExtra.length) await prisma.order.deleteMany({ where: { id: { in: spreadExtra } } });
    const left = {
      orders: await prisma.order.count({ where: orderWhere }),
      sessions: await prisma.session.count({ where: sessionWhere }),
      throttle: await prisma.throttleBucket.count({ where: { key: { in: keys } } }),
      invitation: await prisma.invitation.count({ where: { restaurantId: inviteRestaurant.id } }),
      inviteAccount: (await prisma.user.count({ where: { id: otherUser.user.id } })) + (await prisma.restaurant.count({ where: { id: inviteRestaurant.id } })),
      rateLimit: await prisma.rateLimit.count({ where: { key: { startsWith: IP } } }),
      spreadExtra: spreadExtra.length ? await prisma.order.count({ where: { id: { in: spreadExtra } } }) : 0,
      edge: snapPids().length,
    };
    console.log(`cleanup ${Object.values(left).every((n) => n === 0) ? "OK" : "LEFTOVERS"} ${JSON.stringify(left)}`);
    if (!Object.values(left).every((n) => n === 0)) failed = true;
    await prisma.$disconnect();
  }
  writeReports();
  const clipped = shots.reduce((n, s) => n + s.clippedLabels.length, 0);
  console.log(`${shots.length} screenshots, ${shots.reduce((n, s) => n + s.fails.length, 0)} failing interactive elements, ${clipped} clipped chart labels (of ${shots.reduce((n, s) => n + s.chartLabels, 0)}) -> ${OUT}`);
  if (clipped) failed = true;
  if (failed) process.exit(1);
}

function esc(s: string) { return s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!); }
function writeReports() {
  writeFileSync(join(OUT, "results.json"), JSON.stringify({ base: BASE, date: new Date().toISOString(), shots }, null, 1));
  // failures.md: every failing interactive element, per capture.
  const rows: string[] = ["# Failing interactive elements", "", `${shots.reduce((n, s) => n + s.fails.length, 0)} failures in ${shots.length} captures. Ratios: "vs surround" = best contrast of the control's own colours against the dominant colour around it (pixels); "label vs fill" = label/icon against the control's fill; axe ratios are text contrast (needs 4.5:1, or 3:1 for large text).`, "",
    "| page | viewport | theme | element | size | text | measured | reasons |", "|---|---|---|---|---|---|---|---|"];
  for (const s of shots) for (const f of s.fails) {
    const e = s.elements.find((x) => x.k === f.k)!;
    rows.push(`| ${s.screen} | ${s.viewport} | ${s.theme} | ${e.tag}${e.disabled ? " (disabled)" : ""} | ${Math.round(e.w)}x${Math.round(e.h)} | ${e.text.replace(/\|/g, "/") || "(no text)"} | ${e.vsSurround ?? "-"} / ${e.labelVsFill ?? "-"} (fill ${e.fill ?? "-"} on ${e.surround ?? "-"}) | ${f.reasons.join("; ")} |`);
  }
  rows.push("", "## Clipped chart labels", "", "| page | viewport | theme | label: why |", "|---|---|---|---|");
  for (const s of shots) for (const c of s.clippedLabels) rows.push(`| ${s.screen} | ${s.viewport} | ${s.theme} | ${c.replace(/\|/g, "/")} |`);
  rows.push("", "## axe color-contrast on non-interactive text", "", "| page | viewport | theme | text | ratio | fg / bg |", "|---|---|---|---|---|---|");
  for (const s of shots) for (const a of s.axe.filter((n) => n.kind === "violation" && n.k === null)) rows.push(`| ${s.screen} | ${s.viewport} | ${s.theme} | ${a.text.replace(/\|/g, "/")} | ${a.ratio ?? "-"} | ${a.fg ?? "-"} / ${a.bg ?? "-"} |`);
  rows.push("", "## axe incomplete (could not decide, e.g. text over gradients or translucent layers)", "", "| page | viewport | theme | rule | count |", "|---|---|---|---|---|");
  for (const s of shots) { const inc = s.axe.filter((n) => n.kind === "incomplete"); if (inc.length) rows.push(`| ${s.screen} | ${s.viewport} | ${s.theme} | ${[...new Set(inc.map((n) => n.rule))].join(", ")} | ${inc.length} |`); }
  writeFileSync(join(OUT, "failures.md"), rows.join("\n") + "\n");
  // index.html: contact sheet grouped by screen.
  const groups = [...new Set(SCREENS.map((s) => s.group))];
  const order = ["phone", "tablet", "desktop"];
  let body = "";
  for (const g of groups) {
    body += `<h2>${esc(g)}</h2>`;
    for (const sc of SCREENS.filter((s) => s.group === g)) {
      const list = shots.filter((s) => s.screen === sc.id).sort((a, b) => order.indexOf(a.viewport) - order.indexOf(b.viewport) || a.theme.localeCompare(b.theme));
      if (!list.length) continue;
      body += `<section><h3>${esc(sc.title)} <code>${esc(sc.id)}</code></h3><div class="row">` + list.map((s) =>
        `<figure><a href="${s.file}"><img loading="lazy" src="${s.file}" style="width:${s.viewport === "phone" ? 195 : s.viewport === "tablet" ? 256 : 360}px"></a><figcaption><b>${s.viewport}</b> ${s.width}w · ${s.theme}${s.truncated ? " · cut" : ""}<br>${s.fails.length ? `<span class="bad">${s.fails.length} failing</span>` : "0 failing"}${s.hOverflow ? ` · <span class="bad">h-overflow ${s.hOverflow}px</span>` : ""}<br><small>${esc(s.file)}</small></figcaption></figure>`).join("") + `</div></section>`;
    }
  }
  writeFileSync(join(OUT, "index.html"), `<!doctype html><meta charset="utf-8"><title>Kadence UI snapshots ${day}</title>
<style>body{font:14px system-ui,sans-serif;margin:24px;background:#f4f4f4;color:#111}h2{margin-top:40px;border-bottom:2px solid #333}section{margin:16px 0 28px}.row{display:flex;gap:14px;align-items:flex-start;overflow-x:auto;padding-bottom:8px}figure{margin:0;background:#fff;padding:6px;border:1px solid #ccc}figure img{display:block;max-height:640px;object-fit:cover;object-position:top}figcaption{font-size:12px;margin-top:4px}.bad{color:#b00020;font-weight:600}code{font-size:12px;color:#555}</style>
<h1>Kadence UI snapshots</h1><p>${day} · ${shots.length} captures · ${shots.reduce((n, s) => n + s.fails.length, 0)} failing interactive elements (<a href="failures.md">failures.md</a>, <a href="results.json">results.json</a>). Click a thumbnail for the full image; thumbnails are cropped at the top.</p>${body}`);
}

main();
