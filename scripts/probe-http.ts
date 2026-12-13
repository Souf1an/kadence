// HTTP probe of a local PRODUCTION server (pre-launch review, Nov 27, 2026). Read-only except for one
// throwaway restaurant + owner (slug probe-test-<hex>, email probe-owner-<hex>@example.invalid) used for
// the cookie and staff-page checks, removed in `finally` with proof of zero leftover rows.
//
//   npm run build
//   npx tsx scripts/with-server.ts scripts/probe-http.ts                 baseline: report headers
//   PROBE_EXPECT=after npx tsx scripts/with-server.ts scripts/probe-http.ts
//       after the security-headers commit: the headers are REQUIRED (missing -> FAIL)
//
// Sections: a) security headers per route; b) Better Auth allowlist variants (everything outside the
// allowlist must be 404 and create nothing); c) session cookie attributes; d) /api/demo-login Origin
// and Sec-Fetch-Site; e) Supabase Realtime: can an unauthenticated client SEND on a public channel
// (random topic, never a real restaurant); f) JavaScript referenced by each page's HTML (First Load JS).
// Never prints secrets, cookie values, IP addresses or contact details. Client IPs sent are from the
// documentation range 203.0.113.0/24 (RFC 5737).
import { randomBytes } from "node:crypto";
import { gzipSync } from "node:zlib";
import { createClient } from "@supabase/supabase-js";
import { prisma } from "../lib/prisma";
import { auth } from "../lib/auth";
import { generateTableCode } from "../lib/table-code";
import { purgeTestData, countLeft } from "./test-cleanup";
import { reportFailure, startStep } from "./test-report";

const BASE = process.env.BASE_URL;
const EXPECT_AFTER = process.env.PROBE_EXPECT === "after";
const ORIGIN = (process.env.BETTER_AUTH_URL ?? BASE ?? "").replace(/\/+$/, "");
const suffix = randomBytes(4).toString("hex");
const IP = "203.0.113.77";

let checks = 0;
let failures = 0;
function check(label: string, ok: boolean, detail = "") {
  checks++;
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${!ok && detail ? `  (${detail})` : ""}`);
}
const info = (s: string) => console.log(`INFO  ${s}`);

const SECURITY_HEADERS = [
  "content-security-policy", "x-frame-options", "x-content-type-options", "referrer-policy",
  "permissions-policy", "strict-transport-security", "cross-origin-opener-policy", "cross-origin-resource-policy",
  "x-powered-by",
] as const;

async function req(path: string, init: RequestInit = {}) {
  return fetch(`${BASE}${path}`, { redirect: "manual", ...init, headers: { "x-forwarded-for": IP, ...(init.headers ?? {}) } });
}

// ---- a) headers --------------------------------------------------------------------------------
function expectHeaders(label: string, h: Headers, referrer: "strict-origin-when-cross-origin" | "no-referrer") {
  if (!EXPECT_AFTER) return;
  check(`${label}: X-Content-Type-Options nosniff`, h.get("x-content-type-options") === "nosniff", String(h.get("x-content-type-options")));
  check(`${label}: X-Frame-Options DENY`, h.get("x-frame-options") === "DENY", String(h.get("x-frame-options")));
  check(`${label}: CSP is exactly frame-ancestors 'none'`, h.get("content-security-policy") === "frame-ancestors 'none'", String(h.get("content-security-policy")));
  const pp = h.get("permissions-policy") ?? "";
  check(`${label}: Permissions-Policy denies camera, microphone, geolocation, payment, usb`,
    ["camera=()", "microphone=()", "geolocation=()", "payment=()", "usb=()"].every((d) => pp.includes(d)), pp);
  check(`${label}: Referrer-Policy ${referrer}`, h.get("referrer-policy") === referrer, String(h.get("referrer-policy")));
  check(`${label}: no X-Powered-By`, h.get("x-powered-by") === null, String(h.get("x-powered-by")));
}

function showHeaders(label: string, status: number, h: Headers) {
  const present = SECURITY_HEADERS.filter((n) => h.get(n) !== null).map((n) => `${n}: ${h.get(n)}`);
  const absent = SECURITY_HEADERS.filter((n) => h.get(n) === null);
  info(`${label} -> ${status}${h.get("location") ? ` (Location ${h.get("location")})` : ""}`);
  info(`   present: ${present.length ? present.join(" | ") : "(none)"}`);
  info(`   absent:  ${absent.join(", ") || "(none)"}`);
}

async function testHeaders(owner: Owner) {
  console.log("\n== a) Security headers");
  const landing = await req("/en");
  const html = await landing.text();
  const asset = /\/_next\/static\/[^"']+\.js/.exec(html)?.[0];
  const targets: [string, string, RequestInit, "strict-origin-when-cross-origin" | "no-referrer"][] = [
    ["/en (landing)", "/en", {}, "strict-origin-when-cross-origin"],
    ["/en/sign-in", "/en/sign-in", {}, "strict-origin-when-cross-origin"],
    ["/kitchen (proxy locale redirect)", "/kitchen", {}, "strict-origin-when-cross-origin"],
    ["/en/kitchen (staff page, anonymous)", "/en/kitchen", {}, "strict-origin-when-cross-origin"],
    [`/en/kitchen/<slug>/tables (anonymous)`, `/en/kitchen/${owner.slug}/tables`, {}, "strict-origin-when-cross-origin"],
    [`/en/kitchen/<slug>/tables/print (owner)`, `/en/kitchen/${owner.slug}/tables/print`, { headers: { cookie: owner.cookie } }, "strict-origin-when-cross-origin"],
    ["/en/invite/<bogus token>", `/en/invite/${"x".repeat(43)}`, {}, "no-referrer"],
    ["/en/r/<slug>/t/<code> (public table menu)", `/en/r/${owner.slug}/t/${owner.tableCode}`, {}, "no-referrer"],
    ["/r/<slug>/t/<code> (QR URL, before the locale redirect)", `/r/${owner.slug}/t/${owner.tableCode}`, {}, "no-referrer"],
    ["/api/keep-alive (no secret)", "/api/keep-alive", {}, "strict-origin-when-cross-origin"],
    ["/api/auth/get-session", "/api/auth/get-session", {}, "strict-origin-when-cross-origin"],
    ["/_next/static asset", asset ?? "/_next/static/missing.js", {}, "strict-origin-when-cross-origin"],
  ];
  check("found a /_next/static script in the landing HTML", Boolean(asset));
  for (const [label, path, init, referrer] of targets) {
    const r = await req(path, init);
    await r.arrayBuffer();
    showHeaders(label, r.status, r.headers);
    expectHeaders(label, r.headers, referrer);
  }
  check("/api/keep-alive without the secret -> 401", (await req("/api/keep-alive")).status === 401);

  // The pages still work with the headers (served-HTML level; the browser part is checked separately).
  check("landing HTML still carries the inline theme script (kadence-theme)", html.includes("kadence-theme"));
  // The landing's language menu (Dec 12): one link per language with lang and hreflang, the current one marked
  // aria-current="true" (attribute order not assumed; React writes hrefLang, HTML attribute names ignore case).
  const langLinks = [...html.matchAll(/<a\s[^>]*>/g)].map((m) => m[0]);
  const langLink = (l: string, current: boolean) => langLinks.some((t) => t.includes(`href="/${l}"`) && t.includes(`lang="${l}"`)
    && t.toLowerCase().includes(`hreflang="${l}"`) && t.includes('aria-current="true"') === current);
  check("landing HTML still has the language menu (links to /fr, /ar, /en with lang and hreflang; en aria-current)",
    langLink("fr", false) && langLink("ar", false) && langLink("en", true));
  check("landing HTML still has the three demo sign-in forms", (html.match(/action="\/api\/demo-login"/g) ?? []).length === 3);
  const print = await req(`/en/kitchen/${owner.slug}/tables/print`, { headers: { cookie: owner.cookie } });
  const printHtml = await print.text();
  check("QR print page renders for the owner with one QR per table", print.status === 200 && (printHtml.match(/role="img"/g) ?? []).length >= 1, String(print.status));
}

// ---- b) allowlist variants ---------------------------------------------------------------------
async function testAllowlist() {
  console.log("\n== b) Better Auth allowlist variants");
  const json = { "content-type": "application/json", origin: ORIGIN };
  const signupBody = (n: number) => JSON.stringify({ name: "Probe", email: `probe-signup-${suffix}-${n}@example.invalid`, password: randomBytes(12).toString("base64url") });
  const before = await prisma.user.count({ where: { email: { startsWith: `probe-signup-${suffix}` } } });
  let n = 0;
  const signUps: [string, string][] = [
    ["plain", "/api/auth/sign-up/email"],
    ["trailing slash", "/api/auth/sign-up/email/"],
    ["double slash inside", "/api/auth//sign-up/email"],
    ["double slash at start", "//api/auth/sign-up/email"],
    ["upper case", "/api/auth/SIGN-UP/EMAIL"],
    ["mixed case", "/api/auth/Sign-Up/Email"],
    ["encoded slash", "/api/auth/sign-up%2Femail"],
    ["encoded letter", "/api/auth/%73ign-up/email"],
    ["encoded hyphen", "/api/auth/sign%2Dup/email"],
    ["query string", "/api/auth/sign-up/email?callbackURL=/"],
    ["dot segment", "/api/auth/sign-in/../sign-up/email"],
    ["encoded dot segment", "/api/auth/sign-in/%2e%2e/sign-up/email"],
    ["semicolon", "/api/auth/sign-up/email;x"],
  ];
  for (const [trick, path] of signUps) {
    const body = signupBody(++n);
    const r = await req(path, { method: "POST", headers: json, body });
    await r.arrayBuffer();
    let final = r.status;
    const loc = r.headers.get("location");
    if (r.status === 307 || r.status === 308) {
      // Next.js normalizes the path with a method-preserving redirect: follow it once, as a client would.
      const f = await req(new URL(loc!, BASE).pathname + new URL(loc!, BASE).search, { method: "POST", headers: json, body });
      await f.arrayBuffer();
      final = f.status;
      info(`   ${path} -> ${r.status} to ${loc} -> ${final}`);
    }
    check(`POST sign-up, ${trick} (${path}) -> 404${loc ? " after the redirect" : ""}`, final === 404, `${r.status}${loc ? ` -> ${loc} -> ${final}` : ""}`);
  }
  const after = await prisma.user.count({ where: { email: { startsWith: `probe-signup-${suffix}` } } });
  check(`no user was created by ${signUps.length} sign-up attempts`, before === 0 && after === 0, `${before} -> ${after}`);

  const others: [string, string, RequestInit, (s: number) => boolean, string][] = [
    ["POST to get-session", "/api/auth/get-session", { method: "POST", headers: json, body: "{}" }, (s) => s === 404, "404"],
    ["GET sign-in/email", "/api/auth/sign-in/email", {}, (s) => s === 404, "404"],
    ["HEAD get-session", "/api/auth/get-session", { method: "HEAD" }, (s) => s === 404, "404"],
    ["OPTIONS sign-up/email", "/api/auth/sign-up/email", { method: "OPTIONS" }, (s) => s === 404 || s === 204 || s === 405, "404/204/405, nothing forwarded"],
    ["GET get-session, trailing slash", "/api/auth/get-session/", {}, (s) => s === 200 || s === 308 || s === 404, "allowlisted path"],
    ["GET get-session, upper case", "/api/auth/GET-SESSION", {}, (s) => s === 200 || s === 404, "200 or 404"],
    ["GET get-session, query string", "/api/auth/get-session?disableCookieCache=true", {}, (s) => s === 200, "200"],
    ["POST reset-password", "/api/auth/reset-password", { method: "POST", headers: json, body: "{}" }, (s) => s === 404, "404"],
    ["POST request-password-reset", "/api/auth/request-password-reset", { method: "POST", headers: json, body: "{}" }, (s) => s === 404, "404"],
    ["POST change-password", "/api/auth/change-password", { method: "POST", headers: json, body: "{}" }, (s) => s === 404, "404"],
    ["POST change-email", "/api/auth/change-email", { method: "POST", headers: json, body: "{}" }, (s) => s === 404, "404"],
    ["POST update-user", "/api/auth/update-user", { method: "POST", headers: json, body: "{}" }, (s) => s === 404, "404"],
    ["POST delete-user", "/api/auth/delete-user", { method: "POST", headers: json, body: "{}" }, (s) => s === 404, "404"],
    ["GET list-sessions", "/api/auth/list-sessions", {}, (s) => s === 404, "404"],
    ["POST revoke-sessions", "/api/auth/revoke-sessions", { method: "POST", headers: json, body: "{}" }, (s) => s === 404, "404"],
    ["GET ok", "/api/auth/ok", {}, (s) => s === 404, "404"],
    ["GET error", "/api/auth/error", {}, (s) => s === 404, "404"],
    ["POST sign-in/social", "/api/auth/sign-in/social", { method: "POST", headers: json, body: "{}" }, (s) => s === 404, "404"],
    ["GET verify-email", "/api/auth/verify-email?token=x", {}, (s) => s === 404, "404"],
  ];
  for (const [label, path, init, ok, want] of others) {
    const r = await req(path, init);
    await r.arrayBuffer();
    check(`${label} (${init.method ?? "GET"} ${path}) -> ${want}`, ok(r.status), `${r.status}${r.headers.get("location") ? ` -> ${r.headers.get("location")}` : ""}`);
    if (r.status !== 404) info(`   ${init.method ?? "GET"} ${path} -> ${r.status}${r.headers.get("allow") ? ` (Allow: ${r.headers.get("allow")})` : ""}${r.headers.get("location") ? ` (Location ${r.headers.get("location")})` : ""}`);
  }
}

// ---- c) cookies --------------------------------------------------------------------------------
type Owner = { slug: string; tableCode: string; cookie: string; userId: string; restaurantId: string };
const restaurantIds: string[] = [];
const userIds: string[] = [];

function parseSetCookie(raw: string) {
  const [pair, ...attrs] = raw.split(";").map((s) => s.trim());
  const name = pair.slice(0, pair.indexOf("="));
  const value = pair.slice(pair.indexOf("=") + 1);
  return { name, valueLength: value.length, attrs: attrs.map((a) => a.replace(/^(expires=).*/i, "$1<date>")) };
}

async function setupOwner(): Promise<Owner> {
  const email = `probe-owner-${suffix}@example.invalid`;
  const password = randomBytes(18).toString("base64url");
  const res = await auth.api.signUpEmail({ body: { name: "Probe Owner", email, password } });
  userIds.push(res.user.id);
  const r = await prisma.restaurant.create({ data: { name: `Probe ${suffix}`, slug: `probe-test-${suffix}` } });
  restaurantIds.push(r.id);
  await prisma.membership.create({ data: { userId: res.user.id, restaurantId: r.id, role: "OWNER" } });
  const category = await prisma.category.create({ data: { name: "Mains", restaurantId: r.id } });
  await prisma.menuItem.create({ data: { name: "Probe dish", price: 4500, restaurantId: r.id, categoryId: category.id } });
  const table = await prisma.diningTable.create({ data: { restaurantId: r.id, number: 1, code: generateTableCode() } });

  console.log("\n== c) Session cookie (sign-in over HTTP as a throwaway owner)");
  const signIn = await req("/api/auth/sign-in/email", {
    method: "POST",
    headers: { "content-type": "application/json", origin: ORIGIN },
    body: JSON.stringify({ email, password }),
  });
  await signIn.arrayBuffer();
  check("sign-in -> 200", signIn.status === 200, String(signIn.status));
  const raw = signIn.headers.getSetCookie();
  for (const c of raw) {
    const p = parseSetCookie(c);
    info(`Set-Cookie ${p.name} (value ${p.valueLength} chars): ${p.attrs.join("; ") || "(no attributes)"}`);
  }
  const session = raw.map(parseSetCookie).find((p) => /session_token$/.test(p.name));
  const has = (a: string) => session?.attrs.some((x) => x.toLowerCase().startsWith(a.toLowerCase())) ?? false;
  check("session cookie is HttpOnly", has("HttpOnly"));
  check("session cookie is SameSite=Lax", session?.attrs.some((x) => /^samesite=lax$/i.test(x)) ?? false);
  check("session cookie has Path=/", has("Path=/"));
  check("session cookie has Max-Age or Expires", has("Max-Age") || has("Expires"));
  info(`session cookie Secure over plain http here: ${has("Secure")} (name ${session?.name ?? "?"})`);
  const cookie = raw.map((c) => c.split(";")[0]).join("; ");
  const s = await req("/api/auth/get-session", { headers: { cookie } });
  const body = (await s.json().catch(() => null)) as { user?: { id?: string } } | null;
  check("get-session with the cookie -> the throwaway user", s.status === 200 && body?.user?.id === res.user.id);
  return { slug: r.slug, tableCode: table.code, cookie, userId: res.user.id, restaurantId: r.id };
}

async function testSignOut(owner: Owner) {
  // signUpEmail (in-process setup) created its own session too, so count the HTTP session going away.
  const sessionsBefore = await prisma.session.count({ where: { userId: owner.userId } });
  const out = await req("/api/auth/sign-out", { method: "POST", headers: { "content-type": "application/json", origin: ORIGIN, cookie: owner.cookie }, body: "{}" });
  await out.arrayBuffer();
  check("sign-out -> 200", out.status === 200, String(out.status));
  for (const c of out.headers.getSetCookie()) {
    const p = parseSetCookie(c);
    info(`sign-out Set-Cookie ${p.name}: ${p.attrs.join("; ")}`);
  }
  const s = await req("/api/auth/get-session", { headers: { cookie: owner.cookie } });
  const body = await s.json().catch(() => null);
  check("after sign-out the old cookie has no session", body === null);
  const sessionsAfter = await prisma.session.count({ where: { userId: owner.userId } });
  check("sign-out deleted exactly the HTTP session's row", sessionsAfter === sessionsBefore - 1, `${sessionsBefore} -> ${sessionsAfter}`);
}

// ---- d) demo-login ------------------------------------------------------------------------------
async function testDemoLogin() {
  console.log("\n== d) /api/demo-login Origin and Sec-Fetch-Site (invalid role: never signs anyone in)");
  const own = new URL(BASE!).origin;
  const form = () => new URLSearchParams({ role: "not-a-role", locale: "en" });
  const cases: [string, Record<string, string>, number][] = [
    ["no Origin", {}, 403],
    ["Origin null", { origin: "null" }, 403],
    ["foreign Origin", { origin: "https://attacker.example" }, 403],
    ["foreign Origin that ends with our host", { origin: `https://evil-${new URL(BASE!).host}` }, 403],
    ["garbage Origin", { origin: "::::" }, 403],
    ["our Origin + Sec-Fetch-Site cross-site", { origin: own, "sec-fetch-site": "cross-site" }, 403],
    ["our Origin + Sec-Fetch-Site same-site", { origin: own, "sec-fetch-site": "same-site" }, 303],
    ["our Origin + Sec-Fetch-Site same-origin", { origin: own, "sec-fetch-site": "same-origin" }, 303],
    ["our Origin, no Sec-Fetch-Site", { origin: own }, 303],
  ];
  for (const [label, headers, want] of cases) {
    const r = await req("/api/demo-login", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", ...headers }, body: form() });
    await r.arrayBuffer();
    const loc = r.headers.get("location") ?? "";
    check(`${label} -> ${want}${want === 303 ? " (back to the landing, not signed in)" : ""}`,
      r.status === want && (want !== 303 || (/\?demo=unavailable#demo$/.test(loc) && r.headers.getSetCookie().length === 0)), `${r.status} ${loc}`);
  }
  const get = await req("/api/demo-login");
  await get.arrayBuffer();
  check("GET /api/demo-login -> 405", get.status === 405, String(get.status));
}

// ---- e) realtime ---------------------------------------------------------------------------------
async function testRealtime() {
  console.log("\n== e) Supabase Realtime: unauthenticated SEND on a public channel (random topic)");
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  if (!url || !key) { check("Supabase URL and publishable key in the environment", false); return; }
  const topic = `kitchen:probe-${randomBytes(12).toString("hex")}:orders`; // never a real restaurant id
  const opts = { auth: { persistSession: false, autoRefreshToken: false } };
  const listener = createClient(url, key, opts);
  const sender = createClient(url, key, opts);
  const subscribed = (ch: ReturnType<typeof listener.channel>) =>
    new Promise<string>((resolve) => {
      const t = setTimeout(() => resolve("TIMED_OUT"), 10_000);
      ch.subscribe((status) => { if (status !== "CLOSED") { clearTimeout(t); resolve(status); } });
    });
  try {
    let received = 0;
    const lc = listener.channel(topic).on("broadcast", { event: "orders_changed" }, () => { received++; });
    const sc = sender.channel(topic);
    const [ls, ss] = await Promise.all([subscribed(lc), subscribed(sc)]);
    info(`listener subscribe status: ${ls}; sender subscribe status: ${ss} (publishable key only, no user token)`);
    const sent = await sc.send({ type: "broadcast", event: "orders_changed", payload: {} });
    info(`sender send() result: ${sent}`);
    const end = Date.now() + 5_000;
    while (received === 0 && Date.now() < end) await new Promise((r) => setTimeout(r, 100));
    info(`listener received ${received} orders_changed message(s) from the other client`);
    // A private channel on the same random topic: with no policies on realtime.messages it should be refused.
    const pc = listener.channel(`${topic}:private`, { config: { private: true } });
    info(`private channel subscribe status: ${await subscribed(pc)}`);
    // Reported, not asserted: this is the finding (F1).
    check("probe ran (both clients answered)", ls !== "TIMED_OUT" && ss !== "TIMED_OUT", `${ls}/${ss}`);
  } finally {
    await listener.removeAllChannels();
    await sender.removeAllChannels();
    listener.realtime.disconnect();
    sender.realtime.disconnect();
  }
}

// ---- f) First Load JS -----------------------------------------------------------------------------
async function testBundles(owner: Owner) {
  console.log("\n== f) JavaScript referenced by each page's HTML (raw / gzip, unique chunks per page)");
  const sizes = new Map<string, { raw: number; gz: number }>();
  const sizeOf = async (src: string) => {
    if (!sizes.has(src)) {
      const buf = Buffer.from(await (await req(src)).arrayBuffer());
      sizes.set(src, { raw: buf.length, gz: gzipSync(buf).length });
    }
    return sizes.get(src)!;
  };
  const pages: [string, string, boolean][] = [
    ["landing /en", "/en", false],
    ["sign-in", "/en/sign-in", false],
    ["public table menu", `/en/r/${owner.slug}/t/${owner.tableCode}`, false],
    ["invite (bogus token)", `/en/invite/${"x".repeat(43)}`, false],
    ["board", `/en/kitchen/${owner.slug}`, true],
    ["menu editor", `/en/kitchen/${owner.slug}/menu`, true],
    ["inventory", `/en/kitchen/${owner.slug}/inventory`, true],
    ["stats", `/en/kitchen/${owner.slug}/stats`, true],
    ["tables", `/en/kitchen/${owner.slug}/tables`, true],
    ["QR print", `/en/kitchen/${owner.slug}/tables/print`, true],
    ["team", `/en/kitchen/${owner.slug}/team`, true],
  ];
  for (const [label, path, staff] of pages) {
    const r = await req(path, staff ? { headers: { cookie: owner.cookie } } : {});
    const html = await r.text();
    const srcs = [...new Set([...html.matchAll(/\/_next\/static\/[^"'\\\s]+\.js/g)].map((m) => m[0]))];
    let raw = 0;
    let gz = 0;
    for (const s of srcs) { const z = await sizeOf(s); raw += z.raw; gz += z.gz; }
    info(`${label.padEnd(20)} ${String(r.status).padEnd(4)} ${String(srcs.length).padStart(2)} chunks  ${(raw / 1024).toFixed(0).padStart(4)} KB raw  ${(gz / 1024).toFixed(0).padStart(4)} KB gzip  (HTML ${(html.length / 1024).toFixed(0)} KB)`);
  }
}

async function main() {
  let cleanupFailed = false;
  try {
    if (!BASE) throw new Error("BASE_URL not set: run through scripts/with-server.ts");
    console.log(EXPECT_AFTER ? "Mode: AFTER (security headers required)" : "Mode: BASELINE (headers reported, not required)");
    startStep("setup + cookies");
    const owner = await setupOwner();
    startStep("headers");
    await testHeaders(owner);
    startStep("bundles");
    await testBundles(owner);
    startStep("allowlist");
    await testAllowlist();
    startStep("demo-login");
    await testDemoLogin();
    startStep("sign-out");
    await testSignOut(owner);
    startStep("realtime");
    await testRealtime();
  } catch (error) {
    failures++;
    reportFailure("unexpected error", error);
  } finally {
    try {
      const signupUsers = await prisma.user.findMany({ where: { email: { startsWith: `probe-signup-${suffix}` } }, select: { id: true } });
      userIds.push(...signupUsers.map((u) => u.id));
      await purgeTestData(prisma, { restaurantIds, userIds });
      const left = await countLeft(prisma, restaurantIds, userIds);
      const total = Object.values(left).reduce((a, b) => a + b, 0);
      console.log(`\nCleanup: ${restaurantIds.length} restaurant, ${userIds.length} user(s); leftover rows ${total} ${JSON.stringify(left)}`);
      if (total !== 0) cleanupFailed = true;
    } catch (error) {
      cleanupFailed = true;
      reportFailure("cleanup error", error);
    }
    await prisma.$disconnect();
  }
  console.log(`\n${checks - failures} of ${checks} checks passed${cleanupFailed ? "; CLEANUP FAILED" : ""}.`);
  process.exit(failures > 0 || cleanupFailed ? 1 : 0);
}

main();
