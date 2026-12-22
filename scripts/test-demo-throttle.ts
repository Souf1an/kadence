// The demo WRITE hook (lib/staff.ts getStaffContextForWrite / getOwnerContextForWrite, lib/demo-write-gate.ts):
// authorization, then in DEMO restaurants only DEMO_RESTRICTED, the write throttle, the reset pre-check,
// then the action. THROWAWAY restaurants, demo configs and throttle keys, deleted in `finally` with proof.
//   npx tsx --env-file=.env scripts/test-demo-throttle.ts                     A, B, E, F, G (no server)
//   SQL_COUNTER_OUT=<new file> npx tsx scripts/with-server.ts --server-env "NODE_OPTIONS=--require ./scripts/sql-counter-preload.cjs" scripts/test-demo-throttle.ts
//                                                                              + C (HTTP throttle) and D (every rendered
//                                                                                action during a held reset)
// A. Source: every exported server action reaches a write hook and never the plain context directly; the
//    hook's order; the pre-check's key is the reset's key.
// B. Core throttle (test key prefix, small limits): per-client independence, the global ceiling, the
//    unknown bucket, the window reset, 20 simultaneous requests allow exactly the limit, no raw IP stored,
//    real restaurants issue no statement, DEMO_RESTRICTED before the throttle.
// C. HTTP: 60 per minute per client then RATE_LIMITED writing nothing (the bucket pre-filled to 57, then 4
//    toggles inside one window: one toggle takes seconds against the remote database, so 61 in a row would
//    span several windows); 20 simultaneous at 50 allow exactly 10; authorization before the throttle (a
//    non-member takes no token); real restaurants untouched.
// D. A reset held open (>= 20 s): every rendered mutating demo action returns DEMO_RESETTING (or
//    DEMO_RESTRICTED for the restricted ones) at once, the server opens no transaction and writes nothing
//    but the throttle token, and placeOrder returns DEMO_RESETTING; nothing pinned afterwards. No pooled
//    session ever waits on a lock (pg_stat_activity and pg_locks sampled every 250 ms on a second,
//    read-only connection; F shows the same sampler seeing a real wait), and no server statement
//    reaches 2.9 s (backstop).
// E. 200+ consecutive pre-checks during 5 resets: every reset still acquires its lock.
// F. The window: a check that ran just before the reset took its lock lets the write through to the
//    backstop: a gated write is bounded by the gate (DEMO_RESETTING within 3.5 s + 3 RTT), an ungated one
//    completes only after the reset commits.
// G. Key equality at runtime: while a reset is held, the pre-check sees exactly the reset's lock.
// pool-trace MUST stay the first import (it patches pg before lib/prisma.ts creates the pool).
import { als, newTrace, recordStatements } from "./pool-trace";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { Client } from "pg";
import { prisma } from "../lib/prisma";
import { hashClientIp } from "../lib/throttle";
import { DEMO_WRITE_LIMITS, demoResetRunning, demoWriteAllowed, demoWriteKeys, demoWriteRefusal } from "../lib/demo-write-gate";
import { demoPassword, withOverrides } from "../lib/demo-config";
import { resetDemo, type ResetResult } from "../lib/demo-seed";
import { placeOrder } from "../lib/place-order";
import { restock } from "../lib/inventory-core";
import { setAutoHideOutOfStock } from "../lib/recipes-core";
import { demoResettingCode, GATE_STATEMENT_TIMEOUT_MS } from "../lib/restaurant-lock";
import { scanDemoWrites } from "./demo-write-scan";
import { purgeTestData } from "./test-cleanup";
import { actionName, callAction, getPage, renderedActions, signIn } from "./action-form";
import { noteServerLog, describeError, noteEnvironment, reportFailure, reportSuiteError, startStep, suiteExitCode } from "./test-report";
import { PG_SESSION_OPTIONS } from "../lib/db-session";

let checks = 0;
let failures = 0;
function check(label: string, ok: boolean, detail = "") {
  checks++;
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${!ok && detail ? `  (${detail})` : ""}`);
  noteServerLog(label);
}
recordStatements();
const hex = () => randomBytes(4).toString("hex");
const BASE = process.env.BASE_URL;
const restaurantIds: string[] = [];
const userEmails: string[] = [];
const PREFIX = `throttle-test-${hex()}`; // core tests' keys
const ip = (n: number) => `203.0.113.${n}`;
const H = (addr?: string) => new Headers(addr ? { "x-forwarded-for": addr } : {});
const median = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b); return s.length ? Math.round(s[Math.floor(s.length / 2)]) : 0; };
async function rtt() { const t: number[] = []; for (let i = 0; i < 5; i++) { const s0 = performance.now(); await prisma.$queryRaw`SELECT 1`; t.push(performance.now() - s0); } return median(t); }

function newConfig() {
  const s = hex();
  const cfg = withOverrides({ slug: `demo-b-${s}`, name: `Throttle ${s}`, table1Code: `t1${s}`, emails: { owner: `o-${s}@demo.invalid`, kitchen: `k-${s}@demo.invalid`, waiter: `w-${s}@demo.invalid` } });
  userEmails.push(...Object.values(cfg.emails));
  return cfg;
}
async function seed(cfg: ReturnType<typeof newConfig>) {
  const r = await resetDemo({ config: cfg });
  if (r.status !== "done") throw new Error("seed failed");
  if (!restaurantIds.includes(r.restaurantId)) restaurantIds.push(r.restaurantId);
  return r.restaurantId;
}
/** A reset held open after its delete phase until release() (it holds its advisory lock and the row). */
function holdReset(cfg: ReturnType<typeof newConfig>) {
  let release!: () => void;
  const released = new Promise<void>((x) => { release = x; });
  let holding!: () => void;
  const isHolding = new Promise<void>((x) => { holding = x; });
  // idleSeconds: the production bound (60 s) would end a reset held while a slow database answers the ~30 actions of D
  // (a session ended by the server surfaces as a plain pg "not queryable" Error, no status); 110 s stays under the
  // 120 s transaction timeout, so the hold is bounded by the transaction, never by an idle kill during the hold.
  const done = resetDemo({ config: cfg, idleSeconds: 110, onPhase: async (p) => { if (p === "deleted") { holding(); await released; } } }).then((r) => r as unknown, (e) => { noteEnvironment(e); return { threw: describeError(e) } as unknown; });
  return { isHolding, release: () => release(), done };
}
const pinned = async () => (await prisma.$queryRaw<{ n: number }[]>`
  SELECT count(*)::int AS n FROM pg_stat_activity
  WHERE datname = current_database() AND pid <> pg_backend_pid()
    AND ((state = 'idle in transaction' AND state_change < now() - interval '5 seconds')
      OR (state = 'active' AND wait_event_type = 'Lock' AND query_start < now() - interval '10 seconds'))`)[0].n;

// ---- Lock-wait sampler (D; its positive control in F) ------------------------------------------------
// Every 250 ms, on its own read-only session (DIRECT_URL): the database's sessions that come through the
// transaction pooler, and which of them wait on a lock (wait_event_type = 'Lock' in pg_stat_activity, or a
// lock not granted in pg_locks). The app and these suites reach the database through that pooler, which
// reports every backend as application_name "Supavisor" (a client's own name is not passed on), so this
// covers every session that can execute this test's actions.
const POOLED_APP = "Supavisor";
async function lockSampler() {
  const client = new Client({ connectionString: process.env.DIRECT_URL, options: PG_SESSION_OPTIONS });
  let lost: unknown = null;
  client.on("error", (e) => { lost = e; });
  await client.connect();
  await client.query("SET default_transaction_read_only = on");
  const seen = { samples: 0, waiting: 0, pooledMax: 0, waits: [] as string[] };
  let stop = false;
  const loop = (async () => {
    while (!stop && !lost) {
      const t = Date.now();
      try {
        const r = await client.query<{ pooled: number; waits: string[] }>(
          `WITH s AS (SELECT pid, state, wait_event_type, wait_event FROM pg_stat_activity
                      WHERE datname = current_database() AND pid <> pg_backend_pid() AND application_name = $1)
           SELECT (SELECT count(*) FROM s)::int AS pooled,
             ARRAY(SELECT concat_ws(' ', s.state, s.wait_event_type, s.wait_event,
                     (SELECT string_agg(l.locktype || ' ' || l.mode, ', ') FROM pg_locks l WHERE l.pid = s.pid AND NOT l.granted))
                   FROM s WHERE s.wait_event_type = 'Lock' OR EXISTS (SELECT 1 FROM pg_locks l WHERE l.pid = s.pid AND NOT l.granted)) AS waits`,
          [POOLED_APP]);
        seen.samples++;
        seen.pooledMax = Math.max(seen.pooledMax, r.rows[0].pooled);
        if (r.rows[0].waits.length) { seen.waiting++; seen.waits.push(...r.rows[0].waits); }
      } catch (e) { lost = e; }
      await new Promise((x) => setTimeout(x, Math.max(0, 250 - (Date.now() - t))));
    }
  })();
  return async () => {
    stop = true;
    await loop;
    await client.end().catch(() => {});
    if (lost) noteEnvironment(lost);
    return seen;
  };
}

// ---- A. Source --------------------------------------------------------------------------------------
// Public by design (not staff or owner actions): the customer's order (it has its own pre-check, section
// D) and accepting or joining an invitation (demo restaurants never invite, lib/accept-invite.ts).
const PUBLIC = new Set(["lib/place-order.ts placeOrder", "lib/accept-invite.ts acceptInvite", "lib/accept-invite.ts joinInvite"]);
function source() {
  console.log("== A. Source: every mutating action passes the write hook");
  const HOOKS = new Set(["lib/staff.ts getStaffContextForWrite", "lib/staff.ts getOwnerContextForWrite"]);
  const PLAIN = ["lib/staff.ts getStaffContext", "lib/staff.ts getOwnerContext"];
  const scan = scanDemoWrites();
  let n = 0;
  for (const a of scan.actions) {
    if (PUBLIC.has(a.key)) continue;
    n++;
    const reach = a.reach(HOOKS);
    const hooked = [...HOOKS].some((h) => reach.has(h));
    const plain = PLAIN.filter((p) => reach.has(p));
    check(`${a.key}: reaches the write hook${plain.length ? `; ALSO the plain ${plain.join(", ")} outside the hook` : ""}`, hooked && plain.length === 0);
  }
  check(`${n} staff/owner actions checked (${scan.actions.length} server actions, ${PUBLIC.size} public by design)`, n >= 37, String(n));
  const gate = readFileSync("lib/demo-write-gate.ts", "utf8");
  const body = gate.slice(gate.indexOf("export async function demoWriteRefusal"));
  const order = ["if (!restaurant.isDemo) return null", "opts.demoRestricted", "demoWriteAllowed(headers)", "demoResetRunning(restaurant.slug)"].map((x) => body.indexOf(x));
  check(`hook order in demoWriteRefusal: real restaurants out first, then DEMO_RESTRICTED, the throttle token, the reset check (${order.join(" < ")})`, order.every((x, i) => x > 0 && (i === 0 || x > order[i - 1])));
  const staff = readFileSync("lib/staff.ts", "utf8");
  for (const fn of ["getStaffContextForWrite", "getOwnerContextForWrite"]) {
    const b = staff.slice(staff.indexOf(`export async function ${fn}`));
    const auth = b.indexOf("getStaffContext(slug)"), hook = b.indexOf("demoWriteRefusal(");
    check(`${fn}: authorization (getStaffContext) before the demo hook`, auth > 0 && hook > auth);
  }
  const seedSrc = readFileSync("lib/demo-seed.ts", "utf8");
  check("key equality (source): the reset takes pg_try_advisory_xact_lock(hashtext(demoResetLockKey(config.slug))) and the pre-check reads hashtext(demoResetLockKey(slug))",
    /pg_try_advisory_xact_lock\(hashtext\(\$\{demoResetLockKey\(config\.slug\)\}\)\)/.test(seedSrc) && /hashtext\(\$\{demoResetLockKey\(slug\)\}\)/.test(gate));
}

// ---- B. Core throttle --------------------------------------------------------------------------------
async function core() {
  console.log("\n== B. Core throttle (test keys, small limits)");
  check(`limits: per client ${DEMO_WRITE_LIMITS.client.limit}/${DEMO_WRITE_LIMITS.client.windowSeconds} s, unknown ${DEMO_WRITE_LIMITS.unknown.limit}/${DEMO_WRITE_LIMITS.unknown.windowSeconds} s, global ${DEMO_WRITE_LIMITS.global.limit}/${DEMO_WRITE_LIMITS.global.windowSeconds} s`,
    DEMO_WRITE_LIMITS.client.limit === 60 && DEMO_WRITE_LIMITS.unknown.limit === 30 && DEMO_WRITE_LIMITS.global.limit === 600 && [DEMO_WRITE_LIMITS.client, DEMO_WRITE_LIMITS.unknown, DEMO_WRITE_LIMITS.global].every((l) => l.windowSeconds === 60));
  const small = { client: { limit: 3, windowSeconds: 60 }, unknown: { limit: 2, windowSeconds: 60 }, global: { limit: 100, windowSeconds: 60 } };
  const a = [];
  for (let i = 0; i < 4; i++) a.push(await demoWriteAllowed(H(ip(10)), `${PREFIX}-c`, small));
  const b = await demoWriteAllowed(H(ip(11)), `${PREFIX}-c`, small);
  check(`per client: client A ${a.join("/")} (3 allowed, the 4th refused); client B still allowed: ${b}`, a.join() === "true,true,true,false" && b);
  const u = [];
  for (let i = 0; i < 3; i++) u.push(await demoWriteAllowed(H(), `${PREFIX}-c`, small));
  check(`unknown bucket (no trustworthy address): ${u.join("/")} (limit 2, shared)`, u.join() === "true,true,false");
  const g = { client: { limit: 100, windowSeconds: 60 }, unknown: { limit: 100, windowSeconds: 60 }, global: { limit: 5, windowSeconds: 60 } };
  const gl = [];
  for (let i = 0; i < 7; i++) gl.push(await demoWriteAllowed(H(ip(20 + i)), `${PREFIX}-g`, g));
  check(`global ceiling: 7 different clients -> ${gl.join("/")} (5 allowed)`, gl.join() === "true,true,true,true,true,false,false");
  const gk = `${PREFIX}-g:global`;
  const before = (await prisma.throttleBucket.findUnique({ where: { key: gk }, select: { count: true } }))?.count;
  const t = { client: { limit: 1, windowSeconds: 60 }, unknown: { limit: 1, windowSeconds: 60 }, global: { limit: 5, windowSeconds: 60 } };
  await demoWriteAllowed(H(ip(40)), `${PREFIX}-g`, t);
  const after1 = (await prisma.throttleBucket.findUnique({ where: { key: gk }, select: { count: true } }))?.count;
  await demoWriteAllowed(H(ip(40)), `${PREFIX}-g`, t); // refused by its client bucket
  const after2 = (await prisma.throttleBucket.findUnique({ where: { key: gk }, select: { count: true } }))?.count;
  check(`a throttled client never uses up the global budget (global count ${before} -> ${after1} -> ${after2})`, after2 === after1);
  // A 6 s window: the three first calls must land inside it (measured), the fourth after it.
  const w = { client: { limit: 2, windowSeconds: 6 }, unknown: { limit: 2, windowSeconds: 6 }, global: { limit: 100, windowSeconds: 6 } };
  const ws = Date.now();
  const w1 = [await demoWriteAllowed(H(ip(50)), `${PREFIX}-w`, w), await demoWriteAllowed(H(ip(50)), `${PREFIX}-w`, w), await demoWriteAllowed(H(ip(50)), `${PREFIX}-w`, w)];
  const inside = Date.now() - ws;
  await new Promise((x) => setTimeout(x, Math.max(0, 6_500 - (Date.now() - ws))));
  const w2 = await demoWriteAllowed(H(ip(50)), `${PREFIX}-w`, w);
  check(`window reset (6 s window, database clock): ${w1.join("/")} within ${inside} ms, then after the window ${w2}`, inside < 6_000 && w1.join() === "true,true,false" && w2);
  const s7 = { client: { limit: 7, windowSeconds: 60 }, unknown: { limit: 7, windowSeconds: 60 }, global: { limit: 1000, windowSeconds: 60 } };
  const burst = await Promise.all(Array.from({ length: 20 }, () => demoWriteAllowed(H(ip(60)), `${PREFIX}-s`, s7)));
  check(`20 simultaneous requests from one client, limit 7 -> exactly ${burst.filter(Boolean).length} allowed`, burst.filter(Boolean).length === 7);
  const keys = (await prisma.throttleBucket.findMany({ where: { key: { startsWith: PREFIX } }, select: { key: true } })).map((k) => k.key);
  const raw = [10, 11, 20, 40, 50, 60].map(ip);
  check(`no raw IP stored: ${keys.length} test keys, none contains a raw address; client keys are the HMAC (${demoWriteKeys(H(ip(10)), `${PREFIX}-c`).client.replace(PREFIX, "<prefix>")})`,
    keys.length > 0 && keys.every((k) => !raw.some((r) => k.includes(r))) && keys.includes(`${PREFIX}-c:ip:${hashClientIp(ip(10))}`));
  // Real restaurants: no statement at all; DEMO_RESTRICTED comes before the throttle (no token taken).
  const tr = newTrace("hook");
  const real = await als.run(tr, () => demoWriteRefusal({ slug: "x", isDemo: false }, H(ip(70))));
  tr.done = true;
  check(`a real restaurant: no refusal (${real}), ${tr.stmts.length} statements`, real === null && tr.stmts.length === 0);
  const tr2 = newTrace("hook");
  const restricted = await als.run(tr2, () => demoWriteRefusal({ slug: "x", isDemo: true }, H(ip(70)), { demoRestricted: true }));
  tr2.done = true;
  check(`a restricted demo action: ${restricted} with ${tr2.stmts.length} statements (before the throttle: no token taken)`, restricted === "DEMO_RESTRICTED" && tr2.stmts.length === 0);
}

// ---- C. HTTP throttle ---------------------------------------------------------------------------------
async function http(base: string) {
  console.log("\n== C. HTTP: the throttle through the real server actions");
  const ORIGIN = (process.env.BETTER_AUTH_URL ?? base).replace(/\/+$/, "");
  const cfg = newConfig();
  const rid = await seed(cfg);
  const cookie = await signIn(base, ORIGIN, cfg.emails.owner, demoPassword(), ip(200));
  const path = `/en/kitchen/${cfg.slug}/menu`;
  const acts = renderedActions((await getPage(base, path, cookie)).html);
  const avail = acts.find((x) => actionName(x.id) === "setAvailability")!; // by NAME: option buttons share the shape
  const dishId = String(avail.bound[1]);
  const reply = (t: string) => (/"ok":true/.test(t) ? "ok" : /"error":"([A-Z_]+)"/.exec(t)?.[1] ?? "?");
  const toggle = (addr: string, to: boolean) => callAction({ base, path, cookie, id: avail.id, bound: [cfg.slug, dishId, to], ip: addr }).then((r) => reply(r.text));
  const A = ip(201);
  const aKey = `demo-write:ip:${hashClientIp(A)}`;
  // The window starts on the database clock, like the throttle's own; read as text (microseconds).
  const bucket = async () => (await prisma.$queryRaw<{ count: number; w: string }[]>`SELECT "count", "windowStart"::text AS w FROM "ThrottleBucket" WHERE "key" = ${aKey}`)[0];
  await prisma.$executeRaw`INSERT INTO "ThrottleBucket" ("key", "count", "windowStart") VALUES (${aKey}, 57, now())`;
  const before = await bucket();
  const t0 = Date.now();
  const out: string[] = [];
  for (const to of [false, true, false, true]) out.push(await toggle(A, to));
  const took = Date.now() - t0;
  const after = await bucket();
  const state = (await prisma.menuItem.findUniqueOrThrow({ where: { id: dishId }, select: { isAvailable: true } })).isAvailable;
  check(`one client pre-filled to 57, then 4 toggles: ${out.join("/")}; the refused one wrote nothing (the dish keeps the 3rd toggle's value: ${state})`,
    out.join() === "ok,ok,ok,RATE_LIMITED" && state === false);
  check(`all 4 toggles fell in one window (${took} ms): windowStart ${before.w === after.w ? "identical" : "CHANGED"} before and after, count ${before.count} -> ${after.count}`,
    before.w === after.w && before.count === 57 && after.count === 61);
  const B = ip(202);
  await prisma.throttleBucket.create({ data: { key: `demo-write:ip:${hashClientIp(B)}`, count: 50, windowStart: new Date() } });
  const par = await Promise.all(Array.from({ length: 20 }, (_, i) => toggle(B, i % 2 === 0)));
  check(`a client at 50 of 60, 20 simultaneous actions -> exactly ${par.filter((x) => x === "ok").length} allowed, ${par.filter((x) => x === "RATE_LIMITED").length} RATE_LIMITED`,
    par.filter((x) => x === "ok").length === 10 && par.filter((x) => x === "RATE_LIMITED").length === 10, par.join(","));
  // Authorization first: a non-member of the demo takes no token.
  const outsiderEmail = `inv-waiter-${hex()}@example.invalid`;
  const pw = randomBytes(18).toString("base64url");
  const { auth } = await import("../lib/auth");
  await auth.api.signUpEmail({ body: { name: "Outsider", email: outsiderEmail, password: pw } });
  userEmails.push(outsiderEmail);
  const oc = await signIn(base, ORIGIN, outsiderEmail, pw, ip(203));
  const C = ip(204);
  const o = [];
  for (let i = 0; i < 3; i++) o.push(reply((await callAction({ base, path, cookie: oc, id: avail.id, bound: [cfg.slug, dishId, true], ip: C })).text));
  const cRow = await prisma.throttleBucket.findUnique({ where: { key: `demo-write:ip:${hashClientIp(C)}` } });
  check(`a non-member posting to a demo action: ${o.join("/")}, and no throttle token taken (bucket ${cRow ? `count ${cRow.count}` : "absent"})`, o.every((x) => x === "NOT_ALLOWED") && !cRow);
  // A real restaurant never passes through the throttle.
  const real = await prisma.restaurant.create({ data: { name: `Real ${hex()}`, slug: `inv-test-thr-${hex()}` }, select: { id: true, slug: true } });
  restaurantIds.push(real.id);
  await prisma.membership.create({ data: { userId: (await prisma.user.findUniqueOrThrow({ where: { email: outsiderEmail }, select: { id: true } })).id, restaurantId: real.id, role: "OWNER" } });
  const rc = await prisma.category.create({ data: { restaurantId: real.id, name: "Mains" }, select: { id: true } });
  await prisma.menuItem.create({ data: { restaurantId: real.id, categoryId: rc.id, name: "Bread", price: 1000 } });
  const rpath = `/en/kitchen/${real.slug}/menu`;
  const ra = renderedActions((await getPage(base, rpath, oc)).html).find((x) => actionName(x.id) === "setAvailability")!;
  const D = ip(205);
  const ro = [];
  for (let i = 0; i < 3; i++) ro.push(reply((await callAction({ base, path: rpath, cookie: oc, id: ra.id, bound: ra.bound, ip: D })).text));
  const dRow = await prisma.throttleBucket.findUnique({ where: { key: `demo-write:ip:${hashClientIp(D)}` } });
  check(`a real restaurant's owner: ${ro.join("/")}, no throttle row for that client (${dRow ? "PRESENT" : "absent"})`, ro.every((x) => x === "ok") && !dRow);
  const raw = [201, 202, 204, 205].map(ip);
  const anyRaw = await prisma.throttleBucket.count({ where: { OR: raw.map((r) => ({ key: { contains: r } })) } });
  check(`no raw IP stored by the HTTP path (${anyRaw} keys contain a test address)`, anyRaw === 0);
  void rid;
}

// ---- D. Every rendered mutating demo action during a held reset ---------------------------------------
type ServerStmt = { c: number; w: number; d?: number; e?: boolean; sql: string };
async function heldReset(base: string) {
  console.log("\n== D. The reset pre-check: every rendered demo action while a reset is held open (>= 20 s)");
  const ORIGIN = (process.env.BETTER_AUTH_URL ?? base).replace(/\/+$/, "");
  const cfg = newConfig();
  await seed(cfg);
  const cookie = await signIn(base, ORIGIN, cfg.emails.owner, demoPassword(), ip(210));
  const manifest = JSON.parse(readFileSync(".next/server/server-reference-manifest.json", "utf8")) as { node: Record<string, { filename: string; exportedName: string }> };
  const pages = ["", "/menu", "/inventory", "/tables", "/team"].map((p) => `/en/kitchen/${cfg.slug}${p}`);
  const found = new Map<string, { path: string; bound: unknown[]; name: string }>();
  for (const path of pages) {
    for (const a of renderedActions((await getPage(base, path, cookie)).html)) {
      const m = manifest.node[a.id];
      if (!m || found.has(a.id)) continue;
      found.set(a.id, { path, bound: a.bound, name: `${m.filename} ${m.exportedName}` });
    }
  }
  const table = await prisma.diningTable.findFirstOrThrow({ where: { restaurant: { slug: cfg.slug } }, select: { code: true } });
  const dish = await prisma.menuItem.findFirstOrThrow({ where: { restaurant: { slug: cfg.slug }, optionGroups: { none: {} } }, select: { id: true } });
  const ordersBefore = await prisma.order.count({ where: { restaurant: { slug: cfg.slug } } });
  const h = holdReset(cfg);
  await h.isHolding;
  const holdStart = Date.now();
  const stopSampler = await lockSampler();
  const RESTRICTED = new Set(["lib/tables.ts regenerateCodeAction", "lib/tables.ts deleteTableAction", "lib/invitations.ts createInvite", "lib/team-members.ts removeMember"]);
  const results: { name: string; code: string; ms: number }[] = [];
  for (const [id, a] of found) {
    const t0 = Date.now();
    const r = await callAction({ base, path: a.path, cookie, id, bound: a.bound, ip: ip(211) });
    const code = /"error":"([A-Z_]+)"/.exec(r.text)?.[1] ?? (/"ok":true/.test(r.text) ? "ok" : `http ${r.status}`);
    results.push({ name: a.name, code, ms: Date.now() - t0 });
  }
  const p0 = Date.now();
  const po = await placeOrder({ slug: cfg.slug, tableCode: table.code, items: [{ id: dish.id, quantity: 1 }] });
  const poMs = Date.now() - p0;
  const sawLock = await demoResetRunning(cfg.slug);
  const otherKey = await demoResetRunning(`${cfg.slug}-other`);
  const lastAt = Date.now();
  await new Promise((x) => setTimeout(x, Math.max(0, 20_000 - (Date.now() - holdStart))));
  const locks = await stopSampler(); // before the release: the whole hold, nothing after it
  h.release();
  const done = (await h.done) as ResetResult;
  for (const r of results) check(`${r.name}: ${r.code} in ${r.ms} ms`, r.code === (RESTRICTED.has(r.name) ? "DEMO_RESTRICTED" : "DEMO_RESETTING"));
  const hooked = scanDemoWrites().actions.filter((a) => !PUBLIC.has(a.key)).map((a) => a.key);
  const covered = new Set(results.map((r) => r.name));
  const missing = hooked.filter((k) => !covered.has(k));
  console.log(`      covered ${covered.size} of ${hooked.length} hooked actions (rendered on the demo's pages); not rendered there: ${missing.join(", ") || "none"}`);
  check(`placeOrder (customer) during the reset: ${po.ok ? "ok" : po.error} in ${poMs} ms, no order written`, !po.ok && po.error === "DEMO_RESETTING" && (await prisma.order.count({ where: { restaurant: { slug: cfg.slug } } })) <= ordersBefore);
  check(`G. key equality at runtime: during the held reset the pre-check sees the reset's lock (${sawLock}) and not another slug's (${otherKey})`, sawLock && !otherKey);
  const times = results.map((r) => r.ms);
  check(`the reset was held ${lastAt - holdStart} ms+ (>= 20 s total) and completed (${done.status ?? `the reset THREW: ${(done as unknown as { threw?: string }).threw ?? "no status and no error"}`}); answers: median ${median(times)} ms, max ${Math.max(...times)} ms`, done.status === "done" && Date.now() - holdStart >= 20_000);
  check(`no pooled session ever waited on a lock during the hold: ${locks.samples} samples, ${locks.waiting} with a lock wait, up to ${locks.pooledMax} pooled sessions in view`,
    locks.samples >= 40 && locks.pooledMax > 0 && locks.waiting === 0, [...new Set(locks.waits)].join(" | "));
  // The server's statements during the hold (the preload log): no transaction, no data written except the
  // throttle token, and as a backstop no statement near the gate's 3 s lock wait.
  const out = process.env.SQL_COUNTER_OUT;
  if (out) {
    const rows = readFileSync(out, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as ServerStmt).filter((x) => x.w >= holdStart && x.w <= lastAt);
    const begins = rows.filter((x) => /^BEGIN/i.test(x.sql)).length;
    const writes = rows.filter((x) => /\bINSERT\s+INTO\b|\bUPDATE\s+"|\bDELETE\s+FROM\b/i.test(x.sql) && !/"ThrottleBucket"/.test(x.sql));
    const longest = Math.max(0, ...rows.map((x) => x.d ?? 0));
    check(`the server during the hold: ${rows.length} statements, ${begins} BEGIN, ${writes.length} data writes besides the throttle token, longest statement ${longest} ms`, begins === 0 && writes.length === 0 && longest < 2_900, writes.map((x) => x.sql).join(" | "));
  } else check("the server statement log (SQL_COUNTER_OUT and the preload) is available", false, "run through with-server with the preload (see the header)");
  await new Promise((x) => setTimeout(x, 300));
  check(`nothing pinned afterwards (${await pinned()})`, (await pinned()) === 0);
}

// ---- E. 200+ consecutive pre-checks during 5 resets ------------------------------------------------------
async function probe() {
  console.log("\n== E. 200+ consecutive pre-checks during 5 resets");
  startStep("E");
  const cfg = newConfig();
  await seed(cfg);
  let stop = false;
  const reads: { running: boolean; ms: number }[] = [];
  const loop = (async () => { while (!stop) { const t = performance.now(); const running = await demoResetRunning(cfg.slug); reads.push({ running, ms: performance.now() - t }); } })();
  const statuses: string[] = [];
  for (let i = 0; i < 5; i++) { statuses.push((await resetDemo({ config: cfg })).status); await new Promise((x) => setTimeout(x, 300)); }
  while (reads.length < 200) await new Promise((x) => setTimeout(x, 50));
  stop = true;
  await loop;
  const seen = reads.filter((x) => x.running).length;
  check(`${reads.length} consecutive checks during 5 resets (${seen} saw a reset running; cost median ${median(reads.map((x) => x.ms))} ms): every reset acquired its lock (${statuses.join("/")})`,
    reads.length >= 200 && statuses.every((s) => s === "done") && seen > 0);
}

// ---- F. The window between the check and the reset's lock ----------------------------------------------
async function windowCase() {
  console.log("\n== F. The window: the check passed just before the reset took its lock");
  startStep("F");
  const cfg = newConfig();
  const rid = await seed(cfg);
  const ing = (await prisma.ingredient.findFirstOrThrow({ where: { restaurantId: rid, archivedAt: null }, select: { id: true } })).id;
  const owner = (await prisma.user.findUniqueOrThrow({ where: { email: cfg.emails.owner }, select: { id: true } })).id;
  const before = await demoWriteRefusal({ slug: cfg.slug, isDemo: true }, H(ip(220)));
  const h = holdReset(cfg);
  await h.isHolding;
  const rt = await rtt();
  // The writes run as if their check had just passed (they call the cores, behind the hook).
  const tr = newTrace("w:restock");
  const g0 = performance.now();
  let gated = "ok";
  try { await als.run(tr, () => restock(rid, ing, { quantity: "1", cost: "", note: "", idempotencyKey: randomBytes(16).toString("hex"), userId: owner }, )); } catch (e) { gated = (await demoResettingCode(e)) ?? `threw ${describeError(e)}`; }
  tr.done = true;
  const gMs = Math.round(performance.now() - g0);
  const lock = tr.stmts.find((s) => /FOR (KEY SHARE|NO KEY UPDATE)/.test(s.sql));
  const releaseAt = Date.now();
  const stopSampler = await lockSampler();
  let ungatedDone = 0;
  const ungated = setAutoHideOutOfStock(rid, true).then(() => { ungatedDone = Date.now(); });
  await new Promise((x) => setTimeout(x, 2_000));
  const stillWaiting = ungatedDone === 0;
  const locks = await stopSampler();
  const relAt = Date.now();
  h.release();
  await h.done;
  await ungated;
  check(`the check before the reset: ${before ?? "go ahead"}; a gated write (demo restock) then meets the gate: ${gated}, lock statement ${Math.round(lock?.ms ?? -1)} ms (2900 .. ${GATE_STATEMENT_TIMEOUT_MS + 3 * rt}), total ${gMs} ms`,
    before === null && gated === "DEMO_RESETTING" && (lock?.ms ?? 0) >= 2_900 && (lock?.ms ?? 0) <= GATE_STATEMENT_TIMEOUT_MS + 3 * rt);
  check(`an ungated write (setAutoHideOutOfStock) waits for the reset: still waiting after 2 s (${stillWaiting}), completed ${ungatedDone - relAt} ms after the release (after the reset's commit)`, stillWaiting && ungatedDone > relAt);
  void releaseAt;
  check(`positive control for D's sampler: it sees this real wait (${locks.waiting} of ${locks.samples} samples with a lock wait: ${[...new Set(locks.waits)].join(" | ") || "none"})`, locks.waiting > 0);
  await new Promise((x) => setTimeout(x, 300));
  check(`nothing pinned afterwards (${await pinned()})`, (await pinned()) === 0);
}

async function main() {
  try {
    source();
    await core();
    if (BASE) { await http(BASE); await heldReset(BASE); } else console.log("\n(BASE_URL not set: C and D skipped; run through scripts/with-server.ts with the preload)");
    await probe();
    await windowCase();
  } catch (error) {
    if (reportSuiteError(error)) failures++;
  } finally {
    try {
      await prisma.throttleBucket.deleteMany({ where: { key: { startsWith: PREFIX } } });
      for (const n of [10, 11, 20, 21, 22, 23, 24, 25, 26, 40, 50, 60, 70, 200, 201, 202, 203, 204, 205, 210, 211, 220]) await prisma.throttleBucket.deleteMany({ where: { key: `demo-write:ip:${hashClientIp(ip(n))}` } });
      const left = await purgeTestData(prisma, { restaurantIds, userEmails });
      const keysLeft = await prisma.throttleBucket.count({ where: { OR: [{ key: { startsWith: PREFIX } }, { key: { in: [200, 201, 202, 204, 205, 210, 211].map((n) => `demo-write:ip:${hashClientIp(ip(n))}`) } }] } });
      check(`cleanup: zero rows left ${JSON.stringify({ ...left, testThrottleKeys: keysLeft })}`, Object.values(left).every((v) => v === 0) && keysLeft === 0);
    } catch (error) {
      failures++;
      reportFailure("cleanup error", error);
    }
    await prisma.$disconnect();
  }
  console.log(`\n${checks - failures} of ${checks} checks passed.`);
  const code = suiteExitCode(failures);
  if (code) process.exit(code);
}

main();
