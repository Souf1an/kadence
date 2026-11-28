// Tests of lib/action-post-guard.ts and the proxy guard (workaround for vercel/next.js#99756).
//   npx tsx scripts/test-action-post-guard.ts                       unit table only (no server, no database)
//   npx tsx scripts/with-server.ts scripts/test-action-post-guard.ts   also the HTTP part (needs a build)
// Unit: method x header present/absent/case x path category, the 405 response, matcher drift. HTTP:
// no-JS posts refused in < 100 ms with no writes, JavaScript-path actions still work, crafted posts with
// the header cannot hang, GET/HEAD/OPTIONS, demo-login and sign-in unchanged. Throwaway data, cleaned up.
import { readFileSync } from "node:fs";
import { actionPostRefusal, REFUSAL_TEXT, shouldRefuseActionPost } from "../lib/action-post-guard";

let checks = 0;
let failures = 0;
function check(label: string, ok: boolean, detail = "") {
  checks++;
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${!ok && detail ? `  (${detail})` : ""}`);
}

const PATHS: { label: string; path: string; page: boolean }[] = [
  { label: "locale-prefixed page", path: "/en/kitchen/demo/menu", page: true },
  { label: "locale-prefixed customer menu", path: "/fr/r/demo/t/ABCD1234", page: true },
  { label: "locale-prefixed invite page", path: "/ar/invite/sometoken", page: true },
  { label: "unprefixed page", path: "/kitchen/demo/menu", page: true },
  { label: "root", path: "/", page: true },
  { label: "/__nextjs dev internal", path: "/__nextjs_original-stack-frames", page: false },
  { label: "/api route", path: "/api/demo-login", page: false },
  { label: "/api/auth route", path: "/api/auth/sign-in/email", page: false },
  { label: "/_next asset", path: "/_next/static/chunks/main.js", page: false },
  { label: "/_vercel internal", path: "/_vercel/insights/script.js", page: false },
  { label: "/trpc (matcher-excluded)", path: "/trpc/x", page: false },
  { label: "dotted path (file)", path: "/favicon.ico", page: false },
  { label: "dotted path deeper", path: "/en/robots.txt", page: false },
];
const HEADERS: { label: string; make: () => Headers | Record<string, string> }[] = [
  { label: "no header", make: () => new Headers({ "content-type": "multipart/form-data; boundary=x" }) },
  { label: "next-action", make: () => new Headers({ "next-action": "abc" }) },
  { label: "Next-Action", make: () => new Headers({ "Next-Action": "abc" }) },
  { label: "NEXT-ACTION", make: () => new Headers({ "NEXT-ACTION": "abc" }) },
  { label: "empty next-action (Next still takes the fetch path)", make: () => new Headers({ "next-action": "" }) },
  { label: "plain object, Next-Action", make: () => ({ "Next-Action": "abc" }) },
  { label: "plain object, no header", make: () => ({ "content-type": "application/x-www-form-urlencoded" }) },
];
const METHODS = ["POST", "post", "GET", "HEAD", "OPTIONS", "PUT", "DELETE", "PATCH"];

async function main() {
for (const m of METHODS) {
  for (const p of PATHS) {
    for (const h of HEADERS) {
      const hasHeader = h.label !== "no header" && h.label !== "plain object, no header";
      const expected = m.toUpperCase() === "POST" && p.page && !hasHeader;
      const got = shouldRefuseActionPost(m, p.path, h.make());
      // Print only the interesting rows (every POST, plus one representative per other method).
      const quiet = m.toUpperCase() !== "POST" && !(p.label === "locale-prefixed page" && h.label === "no header");
      if (quiet) { checks++; if (got !== expected) { failures++; console.log(`FAIL  ${m} ${p.label} ${h.label}: expected ${expected}`); } continue; }
      check(`${m.padEnd(7)} ${p.label}, ${h.label} -> ${expected ? "REFUSE" : "pass"}`, got === expected, `got ${got}`);
    }
  }
}

const r = actionPostRefusal();
const body = await r.text();
check("refusal: 405, Allow 'GET, HEAD', Cache-Control no-store, text/plain, the exact body, no Location",
  r.status === 405 && r.headers.get("allow") === "GET, HEAD" && r.headers.get("cache-control") === "no-store" &&
  /^text\/plain/.test(r.headers.get("content-type") ?? "") && body === REFUSAL_TEXT && body === "JavaScript is required for this action." && !r.headers.has("location"));

// Drift guard: proxy.ts must keep this exact matcher and call the guard BEFORE next-intl.
const proxySrc = readFileSync("proxy.ts", "utf8");
check("proxy.ts matcher is unchanged ('/((?!api|trpc|_next|_vercel|.*\\\\..*).*)')", proxySrc.includes('matcher: "/((?!api|trpc|_next|_vercel|.*\\\\..*).*)"'));
const guardAt = proxySrc.indexOf("shouldRefuseActionPost(request.method");
const intlAt = proxySrc.indexOf("return intl(request)");
check("proxy.ts runs the guard before next-intl", guardAt > 0 && intlAt > guardAt);
check("no environment switch disables the guard", !/process\.env/.test(proxySrc) && !/process\.env/.test(readFileSync("lib/action-post-guard.ts", "utf8")));

if (process.env.BASE_URL) await httpChecks(process.env.BASE_URL);
else console.log("\n(BASE_URL not set: HTTP part skipped; run through scripts/with-server.ts for it)");

console.log(`\n${checks - failures} of ${checks} checks passed.`);
if (failures > 0) process.exit(1);
}

// ---- HTTP (production build through scripts/with-server.ts; throwaway data, cleaned up with proof) ----
type Res = { status: number | null; ms: number; headers: Headers | null; body: string; abandoned: boolean };
async function send(base: string, path: string, init: RequestInit & { timeoutMs?: number } = {}): Promise<Res> {
  const t = Date.now();
  try {
    const r = await fetch(`${base}${path}`, { redirect: "manual", ...init, signal: AbortSignal.timeout(init.timeoutMs ?? 15_000) });
    const body = await r.text();
    return { status: r.status, ms: Date.now() - t, headers: r.headers, body, abandoned: false };
  } catch {
    return { status: null, ms: Date.now() - t, headers: null, body: "", abandoned: true };
  }
}
const isRefusal = (r: Res) => r.status === 405 && r.body === REFUSAL_TEXT && r.headers?.get("allow") === "GET, HEAD" &&
  r.headers?.get("cache-control") === "no-store" && !r.headers?.has("location");

async function httpChecks(base: string) {
  const { randomBytes } = await import("node:crypto");
  const { prisma } = await import("../lib/prisma");
  const { auth } = await import("../lib/auth");
  const { generateTableCode } = await import("../lib/table-code");
  const { createInvitation } = await import("../lib/invitations-core");
  const { hashClientIp } = await import("../lib/throttle");
  const { purgeTestData } = await import("./test-cleanup");
  const { callAction, signIn } = await import("./action-form");
  const origin = new URL(base).origin;
  const ORIGIN = (process.env.BETTER_AUTH_URL ?? base).replace(/\/+$/, "");
  const suffix = randomBytes(4).toString("hex");
  const UA = `kadence-test-action-post-guard-${suffix}`;
  const DEMO_IP = "203.0.113.221";
  const restaurantIds: string[] = [];
  const userIds: string[] = [];
  console.log("\n== HTTP");
  try {
    const pw = randomBytes(18).toString("base64url");
    const email = `menu-owner-${suffix}@example.invalid`;
    const u = await auth.api.signUpEmail({ body: { name: "Guard", email, password: pw } });
    userIds.push(u.user.id);
    const r = await prisma.restaurant.create({ data: { name: `Guard ${suffix}`, slug: `menu-test-a-${suffix}`, isDemo: false } });
    restaurantIds.push(r.id);
    await prisma.membership.create({ data: { userId: u.user.id, restaurantId: r.id, role: "OWNER" } });
    const cat = await prisma.category.create({ data: { name: "Mains", restaurantId: r.id } });
    await prisma.menuItem.create({ data: { name: "Dish", price: 1000, restaurantId: r.id, categoryId: cat.id } });
    const table = await prisma.diningTable.create({ data: { restaurantId: r.id, number: 1, code: generateTableCode() } });
    const inv = await createInvitation({ id: r.id, isDemo: false }, u.user.id, `inv-new-${suffix}@example.invalid`, "KITCHEN");
    if (!inv.ok) throw new Error("invitation setup failed");

    // Sign-in still works (Better Auth posts to /api/auth, outside the matcher).
    const cookie = await signIn(base, ORIGIN, email, pw, "203.0.113.222");
    check("sign-in through /api/auth still works (a session cookie is returned)", /session_token=/.test(cookie));

    const menu = `/en/kitchen/${r.slug}/menu`;
    const invite = `/en/invite/${inv.token}`;
    const customer = `/en/r/${r.slug}/t/${table.code}`;
    // The menu page's real create-category form, as rendered (its hidden $ACTION fields and $ACTION_KEY).
    const html = await (await fetch(`${base}${menu}`, { headers: { cookie }, signal: AbortSignal.timeout(60_000) })).text();
    const formHtml = [...html.matchAll(/<form\b[^>]*>([\s\S]*?)<\/form>/g)].map((m) => m[1]).find((f) => /name="tr_en"/.test(f) && /\[&quot;[^&]+&quot;,null,null\]/.test(f));
    const hidden: Record<string, string> = {};
    const decode = (v: string) => v.replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
    for (const t of (formHtml ?? "").matchAll(/<input\b[^>]*>/g)) {
      const name = /name="([^"]+)"/.exec(t[0])?.[1];
      if (name?.startsWith("$ACTION")) hidden[name] = decode(/value="([^"]*)"/.exec(t[0])?.[1] ?? "");
    }
    const actionId = (JSON.parse(hidden[Object.keys(hidden).find((k) => /^\$ACTION_\d+:0$/.test(k)) ?? ""] ?? "{}") as { id?: string }).id;
    const bound = JSON.parse(hidden[Object.keys(hidden).find((k) => /^\$ACTION_\d+:1$/.test(k)) ?? ""] ?? "null") as unknown[] | null;
    check("setup: the menu page renders the create-category form with $ACTION_KEY and an action id", !!formHtml && "$ACTION_KEY" in hidden && !!actionId && Array.isArray(bound));

    const counts = async () => ({
      categories: await prisma.category.count({ where: { restaurantId: r.id } }),
      orders: await prisma.order.count({ where: { restaurantId: r.id } }),
      members: await prisma.membership.count({ where: { restaurantId: r.id } }),
      pendingInvites: await prisma.invitation.count({ where: { restaurantId: r.id, acceptedAt: null } }),
    });
    for (const p of [menu, invite, customer]) await send(base, p, { headers: { cookie } }); // warm-up GETs
    const before = await counts();

    // b) no-JavaScript posts are refused in under 100 ms and write nothing.
    const multipart = () => {
      const f = new FormData();
      for (const [k, v] of Object.entries(hidden)) f.set(k, v);
      f.set("name", `NoJS ${randomBytes(3).toString("hex")}`);
      for (const l of ["en", "fr", "ar"]) f.set(`tr_${l}`, "");
      return f;
    };
    for (const [label, p, withCookie] of [["menu route", menu, true], ["invite route", invite, true], ["customer menu route", customer, false]] as const) {
      const h: Record<string, string> = { origin, "user-agent": UA };
      if (withCookie) h.cookie = cookie;
      const m = await send(base, p, { method: "POST", headers: h, body: multipart() });
      check(`${label}: no-JS multipart post with $ACTION_KEY fields -> 405 refusal in ${m.ms} ms (< 100 ms)`, isRefusal(m) && m.ms < 100, `${m.status} ${m.ms} ms`);
      const e = await send(base, p, { method: "POST", headers: { ...h, "content-type": "application/x-www-form-urlencoded" }, body: "name=plain&number=5" });
      check(`${label}: plain urlencoded post -> 405 refusal in ${e.ms} ms (< 100 ms)`, isRefusal(e) && e.ms < 100, `${e.status} ${e.ms} ms`);
    }
    const unpref = await send(base, `/kitchen/${r.slug}/menu`, { method: "POST", headers: { origin, cookie }, body: multipart() });
    check("unprefixed page (/kitchen/...): no-JS post -> 405 (refused before the locale redirect)", isRefusal(unpref), String(unpref.status));
    const after = await counts();
    check("...and none of the refused posts wrote anything (categories, orders, members, pending invitation)", JSON.stringify(after) === JSON.stringify(before), `${JSON.stringify(before)} -> ${JSON.stringify(after)}`);

    // JS-style action posts (Next-Action header) still work, twice in a row with no GET between.
    for (const i of [1, 2]) {
      const c0 = (await counts()).categories;
      const js = await callAction({ base, path: menu, cookie, id: actionId!, bound: bound ?? [], fields: { name: `JS ${i} ${randomBytes(3).toString("hex")}`, tr_en: "", tr_fr: "", tr_ar: "" } });
      check(`JavaScript-path create-category #${i} (Next-Action header) -> 200 ok, one category written`, js.status === 200 && js.text.includes('"ok":true') && (await counts()).categories === c0 + 1, `${js.status}`);
    }

    // c) Next-Action header AND multipart no-JS form-state fields: the header sends Next down the FETCH path
    // (no form state, no HTML resume). The route's shell is stale now (the JS creates above revalidated it).
    for (const [label, value] of [["the real action id", actionId!], ["an empty value", ""], ["an unknown id", "00".repeat(21)]] as const) {
      for (const i of [1, 2, 3]) {
        const c0 = (await counts()).categories;
        const x = await send(base, menu, { method: "POST", headers: { origin, cookie, "next-action": value, accept: "text/x-component" }, body: multipart() });
        check(`crafted: Next-Action = ${label} + $ACTION_KEY multipart fields, #${i} -> completes (${x.status} in ${x.ms} ms), no hang`, !x.abandoned && x.ms < 15_000, `abandoned after ${x.ms} ms`);
        if (i === 3) console.log(`      (${label}: status ${x.status}, categories +${(await counts()).categories - c0}, content-type ${x.headers?.get("content-type")})`);
      }
    }
    const jsAfter = await callAction({ base, path: menu, cookie, id: actionId!, bound: bound ?? [], fields: { name: `JS after ${randomBytes(3).toString("hex")}`, tr_en: "", tr_fr: "", tr_ar: "" } });
    check("after the crafted posts, a JavaScript-path create still works", jsAfter.status === 200 && jsAfter.text.includes('"ok":true'));
    // The shell is STALE now (the JS creates revalidated it): exactly the state in which a no-JS post hung
    // before the guard. It must still be refused at once, twice in a row, with no write.
    for (const i of [1, 2]) {
      const c0 = (await counts()).categories;
      const s = await send(base, menu, { method: "POST", headers: { origin, cookie }, body: multipart() });
      check(`stale shell: no-JS post #${i} -> 405 refusal in ${s.ms} ms (< 100 ms), nothing written`, isRefusal(s) && s.ms < 100 && (await counts()).categories === c0, `${s.status} ${s.ms} ms`);
    }

    // GET, HEAD, OPTIONS unchanged (exact before/after comparison: scratch baseline in the report).
    const root = await send(base, "/", { headers: { "accept-language": "fr-FR,fr;q=0.9" } });
    check("GET / -> locale redirect (307 to /fr) as before", root.status === 307 && /\/fr$/.test(root.headers?.get("location") ?? ""), `${root.status} ${root.headers?.get("location")}`);
    const en = await send(base, "/en");
    check("GET /en -> 200", en.status === 200);
    const head = await send(base, "/en", { method: "HEAD" });
    check("HEAD /en -> 200 with no body", head.status === 200 && head.body === "");
    const opt = await send(base, "/en", { method: "OPTIONS" });
    check(`OPTIONS /en -> ${opt.status}, not the guard's refusal`, opt.status !== null && opt.body !== REFUSAL_TEXT);
    const getMenu = await send(base, menu, { headers: { cookie } });
    check("GET of the menu page as the owner -> 200", getMenu.status === 200);
    const internal = await send(base, "/__nextjs_original-stack-frames", { method: "POST", headers: { origin, "content-type": "application/json" }, body: "{}" });
    check(`POST /__nextjs_original-stack-frames -> ${internal.status}, not the guard's refusal`, internal.body !== REFUSAL_TEXT);

    // The landing page's demo-login form (a route handler under /api) still answers 303.
    const demo = await send(base, "/api/demo-login", { method: "POST", headers: { origin, "user-agent": UA, "x-forwarded-for": DEMO_IP, "content-type": "application/x-www-form-urlencoded" }, body: "role=owner&locale=en" });
    check(`POST /api/demo-login (the landing form) -> 303 (${demo.headers?.get("location")})`, demo.status === 303);
  } catch (error) {
    check(`HTTP part: unexpected error ${(error as Error).name}: ${String((error as Error).message).slice(0, 160)}`, false);
  } finally {
    await prisma.throttleBucket.deleteMany({ where: { key: `demo-login:ip:${hashClientIp(DEMO_IP)}` } });
    await prisma.session.deleteMany({ where: { userAgent: UA } });
    await purgeTestData(prisma, { restaurantIds, userIds });
    const left = {
      restaurants: await prisma.restaurant.count({ where: { id: { in: restaurantIds } } }),
      users: await prisma.user.count({ where: { id: { in: userIds } } }),
      demoSessions: await prisma.session.count({ where: { userAgent: UA } }),
      bucket: await prisma.throttleBucket.count({ where: { key: `demo-login:ip:${hashClientIp(DEMO_IP)}` } }),
    };
    check(`cleanup: zero rows left ${JSON.stringify(left)}`, Object.values(left).every((n) => n === 0));
    await prisma.$disconnect();
  }
}

main();
