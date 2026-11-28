// Probe for the no-JavaScript server-action hang (investigation, Nov 28, 2026). NOT part of any default
// suite; run it on purpose:
//
//   npx tsx scripts/with-server.ts scripts/probe-action-hang.ts              regression: scenarios a + b
//   PROBE_SCENARIO=c npx tsx scripts/with-server.ts scripts/probe-action-hang.ts   (any of a b c d e, e.g. "ab")
//
// The hang (measured on Next.js 16.4.5 with Cache Components; see HANDOFF): a no-JavaScript post of a
// useActionState form (it carries $ACTION_KEY) never gets a response (the action itself runs) when the
// route's SHARED fallback shell (cache key /<locale>/kitchen/[slug]/menu, one entry for EVERY restaurant)
// is stale: the previous action's revalidation expired the route's implicit tag and no GET of that route
// has re-rendered the shell since. So it crosses restaurants; JavaScript-path posts are not affected; the
// fix upstream is vercel/next.js#100740 (in 16.5 canaries, not in 16.4.6).
// WITH the guard in proxy.ts (lib/action-post-guard.ts) it exits 0: every no-JS post is refused with 405
// before Next's action handler, so nothing reaches the hanging path. To test the BUG itself (before ever
// removing the guard), run it in a throwaway copy WITHOUT the guard: it exits 1 while the bug exists.
// This probe "arms" the route through restaurant A (GET, keyed post #1, keyed post #2 left pending), then:
//   a  posts B's category form (another restaurant)            -> FAILS the probe if it hangs
//   b  posts to A's URL as a KITCHEN member and anonymously     -> FAILS if either hangs (they must be refused)
//   c  GETs A's URL anonymously, then posts A's form again       (does the GET clear it, does #2 finish?)
//   d  granularity: same URL other action, same route other locale, other route of A, B's URL
//   e  GETs B's URL (another restaurant), then posts A's form again (is the state shared?)
// Every request has a HARD client timeout (15 s; the pending #2: 90 s) and is reported as completed or
// abandoned. Throwaway data (two restaurants, three accounts, rows the actions create) is deleted in
// `finally` with proof of zero leftovers. Read-only apart from that throwaway data. Run each scenario on
// a fresh server (with-server starts one per run): an abandoned request leaves the route's state behind.
import { randomBytes } from "node:crypto";
import { auth } from "../lib/auth";
import { prisma } from "../lib/prisma";
import { generateTableCode } from "../lib/table-code";
import { callAction, signIn } from "./action-form";
import { purgeTestData } from "./test-cleanup";

const BASE = process.env.BASE_URL;
if (!BASE) { console.error("BASE_URL is not set: run through scripts/with-server.ts"); process.exit(1); }
const ORIGIN = (process.env.BETTER_AUTH_URL ?? BASE).replace(/\/+$/, "");
const SCENARIO = (process.env.PROBE_SCENARIO ?? "ab").toLowerCase();
const HARD_MS = 15_000;
const PENDING_MS = 90_000;
const suffix = randomBytes(4).toString("hex");
const T0 = Date.now();
const ts = () => `t+${((Date.now() - T0) / 1000).toFixed(1)}s`;

const decode = (s: string) => s.replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
type Form = { hidden: Record<string, string>; inputs: string[]; bound: unknown[] | null };
function forms(html: string): Form[] {
  const out: Form[] = [];
  for (const m of html.matchAll(/<form\b[^>]*>([\s\S]*?)<\/form>/g)) {
    const hidden: Record<string, string> = {};
    const inputs: string[] = [];
    for (const t of m[1].matchAll(/<(?:input|select|textarea)\b[^>]*>/g)) {
      const name = /name="([^"]+)"/.exec(t[0])?.[1];
      if (!name) continue;
      if (name.startsWith("$ACTION")) hidden[name] = decode(/value="([^"]*)"/.exec(t[0])?.[1] ?? "");
      else inputs.push(name);
    }
    if (!Object.keys(hidden).length) continue;
    const bk = Object.keys(hidden).find((k) => /^\$ACTION_\d+:1$/.test(k));
    let bound: unknown[] | null = null;
    try { bound = bk ? (JSON.parse(hidden[bk]) as unknown[]) : null; } catch { bound = null; }
    out.push({ hidden, inputs, bound });
  }
  return out;
}
const isCreate = (f: Form) => f.bound?.[1] === null && "$ACTION_KEY" in f.hidden;
const categoryCreate = (fs: Form[]) => fs.find((f) => isCreate(f) && f.inputs.includes("tr_en") && !f.inputs.includes("price"));
const dishCreate = (fs: Form[]) => fs.find((f) => isCreate(f) && f.inputs.includes("price"));
const tableAdd = (fs: Form[]) => fs.find((f) => "$ACTION_KEY" in f.hidden && f.inputs.includes("number"));

type Outcome = { label: string; status: number | null; headersMs: number | null; totalMs: number; bytes: number; abandoned: boolean };
const outcomes: Outcome[] = [];
const fmt = (o: Outcome) => `${o.label}: ${o.abandoned
  ? `ABANDONED after ${o.totalMs} ms (${o.headersMs === null ? "no response headers" : `headers ${o.status} after ${o.headersMs} ms, then the body stalled at ${o.bytes} bytes`})`
  : `${o.status} complete in ${o.totalMs} ms (headers after ${o.headersMs} ms, ${o.bytes} bytes)`}`;

async function request(label: string, path: string, opts: { method?: "GET" | "POST"; cookie?: string; fields?: Record<string, string>; timeoutMs?: number } = {}): Promise<Outcome> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), opts.timeoutMs ?? HARD_MS);
  const headers: Record<string, string> = { origin: new URL(BASE!).origin, "user-agent": "kadence-probe-action-hang" };
  if (opts.cookie) headers.cookie = opts.cookie;
  let body: FormData | undefined;
  if (opts.fields) { body = new FormData(); for (const [k, v] of Object.entries(opts.fields)) body.set(k, v); }
  const t = Date.now();
  const o: Outcome = { label, status: null, headersMs: null, totalMs: 0, bytes: 0, abandoned: false };
  try {
    const r = await fetch(`${BASE}${path}`, { method: opts.method ?? "GET", redirect: "manual", headers, body, signal: ctl.signal });
    o.status = r.status;
    o.headersMs = Date.now() - t;
    const reader = r.body?.getReader();
    if (reader) for (;;) { const { done, value } = await reader.read(); if (done) break; o.bytes += value.byteLength; }
  } catch {
    o.abandoned = true;
  } finally {
    clearTimeout(timer);
    o.totalMs = Date.now() - t;
  }
  outcomes.push(o);
  console.log(`[${ts()}] ${fmt(o)}`);
  return o;
}
const page = async (path: string, cookie?: string) => {
  const r = await fetch(`${BASE}${path}`, { redirect: "manual", headers: cookie ? { cookie } : {}, signal: AbortSignal.timeout(60_000) });
  return forms(await r.text());
};
const catFields = () => ({ name: `Probe ${randomBytes(3).toString("hex")}`, tr_en: "", tr_fr: "", tr_ar: "" });

async function main() {
  const restaurantIds: string[] = [];
  const userIds: string[] = [];
  let failed = false;
  const fail = (why: string) => { failed = true; console.log(`FAIL  ${why}`); };
  try {
    // ---- throwaway setup: restaurants A and B, owner of each, a KITCHEN member of A -------------------
    const pw = randomBytes(18).toString("base64url");
    const mk = async (email: string) => { const u = await auth.api.signUpEmail({ body: { name: "Probe", email, password: pw } }); userIds.push(u.user.id); return u.user.id; };
    const ownerA = await mk(`menu-owner-${suffix}@example.invalid`);
    const ownerB = await mk(`menu-ownerb-${suffix}@example.invalid`);
    const kitchenA = await mk(`menu-kitchen-${suffix}@example.invalid`);
    const A = await prisma.restaurant.create({ data: { name: `Probe A ${suffix}`, slug: `menu-test-a-${suffix}` } });
    restaurantIds.push(A.id);
    const B = await prisma.restaurant.create({ data: { name: `Probe B ${suffix}`, slug: `menu-test-b-${suffix}` } });
    restaurantIds.push(B.id);
    await prisma.membership.createMany({ data: [
      { userId: ownerA, restaurantId: A.id, role: "OWNER" },
      { userId: ownerB, restaurantId: B.id, role: "OWNER" },
      { userId: kitchenA, restaurantId: A.id, role: "KITCHEN" },
    ] });
    const mainsA = await prisma.category.create({ data: { name: "Mains", restaurantId: A.id } });
    await prisma.category.create({ data: { name: "Mains", restaurantId: B.id } });
    await prisma.diningTable.create({ data: { restaurantId: A.id, number: 1, code: generateTableCode() } });
    const cookieA = await signIn(BASE!, ORIGIN, `menu-owner-${suffix}@example.invalid`, pw, "203.0.113.211");
    const cookieB = await signIn(BASE!, ORIGIN, `menu-ownerb-${suffix}@example.invalid`, pw, "203.0.113.212");
    const cookieK = await signIn(BASE!, ORIGIN, `menu-kitchen-${suffix}@example.invalid`, pw, "203.0.113.213");
    const pathA = `/en/kitchen/${A.slug}/menu`;
    const pathB = `/en/kitchen/${B.slug}/menu`;

    // Every form this run needs is read BEFORE A is armed (a GET of a URL resets that URL's state).
    const fA = await page(pathA, cookieA);
    const catA = categoryCreate(fA);
    const dishA = dishCreate(fA);
    const catB = categoryCreate(await page(pathB, cookieB));
    const catAfr = SCENARIO.includes("d") ? categoryCreate(await page(`/fr/kitchen/${A.slug}/menu`, cookieA)) : undefined;
    const tabA = SCENARIO.includes("d") ? tableAdd(await page(`/en/kitchen/${A.slug}/tables`, cookieA)) : undefined;
    if (!catA || !catB) throw new Error("category-create form not found on the menu page");
    console.log(`[${ts()}] scenario "${SCENARIO}"; forms found: A category ${!!catA}, A dish ${!!dishA}, B category ${!!catB}${SCENARIO.includes("d") ? `, A /fr category ${!!catAfr}, A tables ${!!tabA}` : ""}`);

    // ---- arm A: keyed post #1 (expected to complete), keyed post #2 left pending ------------------------
    const first = await request("A owner, keyed post #1 after a GET", pathA, { method: "POST", cookie: cookieA, fields: { ...catA.hidden, ...catFields() } });
    if (first.abandoned) fail("A's FIRST keyed post (right after a GET) hung; the probe's premise no longer holds");
    const pending = request("A owner, keyed post #2 with no GET in between (left pending)", pathA, { method: "POST", cookie: cookieA, fields: { ...catA.hidden, ...catFields() }, timeoutMs: PENDING_MS });
    await new Promise((r) => setTimeout(r, 4_000)); // #2's action has run; its response is now pending
    const createdA = await prisma.category.count({ where: { restaurantId: A.id } });
    console.log(`[${ts()}] A now has ${createdA} categories (the setup's 1 + one per keyed post that ran)`);

    if (SCENARIO.includes("a")) {
      console.log(`\n== (a) another restaurant while A is hung`);
      const before = await prisma.category.count({ where: { restaurantId: B.id } });
      const b1 = await request("B owner, keyed post to B's menu URL (B: GET then post)", pathB, { method: "POST", cookie: cookieB, fields: { ...catB.hidden, ...catFields() } });
      console.log(`[${ts()}] B categories +${(await prisma.category.count({ where: { restaurantId: B.id } })) - before}`);
      if (b1.abandoned) fail("a post to a DIFFERENT restaurant's route hung while A's route was hung (cross-tenant)");
      // What a browser WITH JavaScript sends (Next-Action header, encodeReply body): must not hang.
      const id = (JSON.parse(catB.hidden[Object.keys(catB.hidden).find((k) => /^\$ACTION_\d+:0$/.test(k))!]) as { id: string }).id;
      const t = Date.now();
      let js = "abandoned";
      try {
        const r = await callAction({ base: BASE!, path: pathB, cookie: cookieB, id, bound: catB.bound ?? [], fields: catFields() });
        js = `${r.status} complete in ${Date.now() - t} ms${r.text.includes('"ok":true') ? " (ok)" : ""}`;
      } catch { js = `ABANDONED after ${Date.now() - t} ms`; }
      console.log(`[${ts()}] B owner, JavaScript-path post (Next-Action) to B's URL: ${js}`);
      if (js.startsWith("ABANDONED")) fail("a JavaScript-path action post hung while A's route was hung");
    }
    if (SCENARIO.includes("e")) {
      console.log(`\n== (e) a GET of B's URL (another restaurant) while A is hung`);
      await request("B owner, GET of B's menu URL", pathB, { cookie: cookieB });
      await request("A owner, keyed post to A's URL after B's GET (old form fields)", pathA, { method: "POST", cookie: cookieA, fields: { ...catA.hidden, ...catFields() } });
    }
    if (SCENARIO.includes("b")) {
      console.log(`\n== (b) other callers on A's URL while it is hung`);
      const before = await prisma.category.count({ where: { restaurantId: A.id } });
      const k = await request("A KITCHEN member, keyed post to A's URL", pathA, { method: "POST", cookie: cookieK, fields: { ...catA.hidden, ...catFields() } });
      const an = await request("anonymous, keyed post to A's URL", pathA, { method: "POST", fields: { ...catA.hidden, ...catFields() } });
      const wrote = (await prisma.category.count({ where: { restaurantId: A.id } })) - before;
      console.log(`[${ts()}] A categories written by the kitchen member and the anonymous caller: ${wrote}`);
      if (wrote !== 0) fail("a kitchen member or an anonymous caller created a category");
      if (k.abandoned) fail("the kitchen member's post to A's URL hung (it must be refused promptly)");
      if (an.abandoned) fail("the anonymous post to A's URL hung (it must be refused promptly)");
    }
    if (SCENARIO.includes("c")) {
      console.log(`\n== (c) an anonymous GET of A's URL while it is hung`);
      const g = await request("anonymous GET of A's URL", pathA);
      void g;
      await new Promise((r) => setTimeout(r, 2_000));
      console.log(`[${ts()}] pending post #2 settled after the GET? ${outcomes.some((o) => o.label.startsWith("A owner, keyed post #2")) ? "yes" : "no (still pending)"}`);
      await request("A owner, keyed post after the anonymous GET (old form fields)", pathA, { method: "POST", cookie: cookieA, fields: { ...catA.hidden, ...catFields() } });
    }
    if (SCENARIO.includes("d")) {
      console.log(`\n== (d) granularity while A's /en menu URL is hung`);
      if (dishA) await request("A owner, keyed DISH-create post, same URL (/en menu)", pathA, { method: "POST", cookie: cookieA, fields: { ...dishA.hidden, name: `Dish ${randomBytes(3).toString("hex")}`, price: "10", description: "", categoryId: mainsA.id, isAvailable: "on", recipeNotes: "", tr_en: "", tr_fr: "", tr_ar: "" } });
      if (catAfr) await request("A owner, keyed category post, same route other locale (/fr menu)", `/fr/kitchen/${A.slug}/menu`, { method: "POST", cookie: cookieA, fields: { ...catAfr.hidden, ...catFields() } });
      if (tabA) await request("A owner, keyed table post, OTHER route of A (/en tables)", `/en/kitchen/${A.slug}/tables`, { method: "POST", cookie: cookieA, fields: { ...tabA.hidden, number: String(100 + Math.floor(Math.random() * 800)) } });
      await request("B owner, keyed post to B's menu URL", pathB, { method: "POST", cookie: cookieB, fields: { ...catB.hidden, ...catFields() } });
      await request("B owner, keyed post #2 to B's URL (no GET in between)", pathB, { method: "POST", cookie: cookieB, fields: { ...catB.hidden, ...catFields() } });
    }
    await pending;
  } catch (error) {
    failed = true;
    console.log(`FAIL  unexpected error ${(error as Error).name}: ${String((error as Error).message).slice(0, 200)}`);
  } finally {
    try {
      await purgeTestData(prisma, { restaurantIds, userIds });
      const left = {
        restaurants: await prisma.restaurant.count({ where: { id: { in: restaurantIds } } }),
        users: await prisma.user.count({ where: { id: { in: userIds } } }),
        sessions: await prisma.session.count({ where: { userId: { in: userIds } } }),
      };
      console.log(`\ncleanup: rows left ${JSON.stringify(left)}`);
      if (Object.values(left).some((n) => n !== 0)) failed = true;
    } catch (error) {
      failed = true;
      console.log(`FAIL  cleanup ${(error as Error).name}`);
    }
    await prisma.$disconnect();
  }
  const abandoned = outcomes.filter((o) => o.abandoned);
  console.log(`\n${outcomes.length} requests, ${abandoned.length} abandoned: ${abandoned.map((o) => o.label).join("; ") || "none"}`);
  console.log(failed ? "PROBE FAILED" : "probe passed (no hang outside the armed URL)");
  process.exit(failed ? 1 : 0);
}

main();
