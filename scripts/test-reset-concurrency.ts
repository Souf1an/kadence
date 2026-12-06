// Proof that the demo reset cannot deadlock with the other demo writes any more (the restaurant gate,
// lib/restaurant-lock.ts), plus the reset's bounded deadlock retry (lib/deadlock-retry.ts). THROWAWAY
// demo configs (resetDemo's config override), deleted in `finally` with proof of zero leftovers.
//   SQL_COUNTER_OUT=<new file> npx tsx scripts/with-server.ts --server-env "NODE_OPTIONS=--require ./scripts/sql-counter-preload.cjs" scripts/test-reset-concurrency.ts
//                                                                        (needs DEMO_PASSWORD; HTTP for family v,
//                                                                         the server's gate waits from the preload)
//   npx tsx --env-file=.env scripts/test-reset-concurrency.ts [--families iv,vi] [--rounds 3]
//                                                                        (family v's HTTP part skipped)
// For each family, 3 rounds: some writes start, the reset starts 100 ms later, the rest start while the
// reset holds the restaurant. Required per write: ok (or a declared domain refusal) or DEMO_RESETTING;
// a DEMO_RESETTING's gate statement waited 2.9 s .. 3 s + 3 RTT, issued no INSERT/UPDATE/DELETE and
// rolled back; every write's total is within waves x (3 s + 10 RTT) (+ 40 RTT + 2 s over HTTP), waves =
// ceil(writes / 10) for the 10-connection pool. Per round: 0 deadlocks (40P01 / P2034), the reset
// succeeds, the ledger verifies, no connection is left pinned. Against a held reset (section 1b) the
// gate's refusal is checked on state: one row-lock statement, SQLSTATE 55P03, nothing written.
// Every wait has a hard deadline (WAIT_MS; RESET_WAIT_MS for a reset) and every section deletes its own
// demo, also when it fails.
// pool-trace MUST stay the first import (it patches pg before lib/prisma.ts creates the pool).
import { als, newTrace, poolMax, poolTimeline, traceMergedQueries, type Checkout, type Trace } from "./pool-trace";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { Client } from "pg";
import { prisma } from "../lib/prisma";
import { resetDemo, type ResetResult } from "../lib/demo-seed";
import { demoPassword, withOverrides } from "../lib/demo-config";
import { demoResettingCode, GATE_LOCK_TIMEOUT_MS, GATE_STATEMENT_TIMEOUT_MS } from "../lib/restaurant-lock";
import { isDeadlockError, withDeadlockRetry } from "../lib/deadlock-retry";
import { advanceOrderAs } from "../lib/advance-order-core";
import { placeOrder } from "../lib/place-order";
import { addIngredient, archiveIngredient, recordWaste, restock, stocktake, updateIngredient } from "../lib/inventory-core";
import { addChoiceRecipeLine, addDishRecipeLine, removeChoiceRecipeLine, removeDishRecipeLine, setAutoHideOutOfStock, updateChoiceRecipeLine, updateDishRecipeLine } from "../lib/recipes-core";
import { addChoice, addGroup, deleteChoice, deleteGroup, moveChoice, setChoiceAvailability, updateChoice, updateGroup } from "../lib/menu-options-core";
import { addTable, addTables, deleteTable } from "../lib/tables-core";
import { moveCategoryIn, moveItemIn } from "../lib/menu-reorder";
import { verifyInventory } from "../lib/inventory-integrity";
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
const hex = () => randomBytes(4).toString("hex");
const key = () => randomBytes(16).toString("hex");
const slugs: string[] = [];
// The owner wrappers pass the owner's isDemo to the cores (lib/inventory-run.ts runAsOwner): these are demos.
const DEMO = { demo: true };
const userEmails: string[] = [];
const sleep = (ms: number) => new Promise<void>((x) => setTimeout(x, ms));
traceMergedQueries(prisma); // a query Prisma merges is credited to every call that waited on it

// Every wait has a hard deadline (owner, Nov 30 and Dec 1, 2026): a hang, or a database too slow to
// finish, fails and says what it was waiting for. WAIT_MS: a single call, query or cleanup step.
// RESET_WAIT_MS: a demo reset, the timeout of its transaction (lib/demo-seed.ts). The abandoned work is
// not cancelled: the section's `finally` releases and cleans up, the suite stops, and main() exits.
const WAIT_MS = 60_000;
const RESET_WAIT_MS = 120_000;
class WaitTimeout extends Error {
  constructor(what: string, ms: number) {
    super(`HARD TIMEOUT after ${ms / 1000} s waiting for ${what}`);
    this.name = "WaitTimeout";
  }
}
async function wait<T>(what: string | (() => string), work: PromiseLike<T>, ms = WAIT_MS): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([work, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new WaitTimeout(typeof what === "string" ? what : what(), ms)), ms); })]);
  } finally {
    clearTimeout(timer);
  }
}
const waitReset = <T>(what: string, work: PromiseLike<T>) => wait(what, work, RESET_WAIT_MS);
const BASE = process.env.BASE_URL;
let ipN = 10;
const nextIp = () => `203.0.113.${(ipN++ % 200) + 20}`;

// Every console.error during a round is captured, so a deadlock logged by an action wrapper is seen.
const logged: string[] = [];
const realError = console.error;
console.error = (...a: unknown[]) => { logged.push(a.map((x) => (typeof x === "string" ? x : JSON.stringify(x))).join(" ")); realError(...a); };

// `allow`: domain refusals this op may legitimately return besides ok and DEMO_RESETTING (for example a
// table number taken by a concurrent add). Anything else (a thrown or generic error) fails the round.
type Op = { label: string; run: () => Promise<unknown>; wrote?: () => Promise<boolean>; http?: boolean; ms?: number; allow?: string[]; ungated?: boolean; precheck?: boolean };
type Outcome = { label: string; code: string; ms: number; late: boolean; wrote?: boolean; http?: boolean; ungated?: boolean; t0: number; t1: number; trace?: Trace };

// Per-write trace: scripts/pool-trace.ts (imported FIRST, see there). The accounting of a write's time:
//   connection wait = its measured pool checkouts (waiting for a connection, opening a new one);
//   gate lock wait  = its gate statement (the last one, when a write retried its transaction);
//   other           = the summed durations of its other statements (a long one is a lock wait OUTSIDE
//                     the gate);
//   merged query    = the time of a query Prisma merged with another call's and recorded in that call's
//                     trace (pool-trace traceMergedQueries);
//   unexplained     = total - (connection wait + gate + other + merged query): the client's own work.
// HTTP writes run in the server: they are traced by scripts/sql-counter-preload.cjs (serverGateMatches).
const GATE_STMT = /FROM "Restaurant" WHERE "id" = \$1 FOR (KEY SHARE|NO KEY UPDATE)/;
const PRECHECK = /FROM pg_locks\b/; // the reset pre-check (lib/demo-write-gate.ts demoResetRunning)
const ROW_LOCK = /\bFOR\s+(UPDATE|NO KEY UPDATE|SHARE|KEY SHARE)\b/i; // any row-lock clause, anywhere
// A data-changing statement anywhere in its text (also `WITH ... UPDATE "X"`), never FOR [NO KEY] UPDATE.
const DML = /\bINSERT\s+INTO\b|\bUPDATE\s+"|\bDELETE\s+FROM\b/i;
type Split = { connMs: number; checkouts: number; newConnMs: number; newConns: number; gateMs: number; gates: number; gateErr: boolean; restMs: number; mergedMs: number; unexplainedMs: number; longestOther: number; longestSql: string; committedWrites: number };
function splitOf(o: Outcome): Split | null {
  const tr = o.trace;
  if (!tr) return null;
  const gates = tr.stmts.filter((s) => GATE_STMT.test(s.sql));
  const gate = gates[gates.length - 1];
  const others = tr.stmts.filter((s) => s !== gate);
  const restMs = others.reduce((a, s) => a + s.ms, 0);
  const gateMs = gate ? gate.ms : 0;
  // Data statements that were COMMITTED: inside a transaction that ended with COMMIT, or outside any
  // transaction (autocommit). A DEMO_RESETTING must have none.
  let committedWrites = 0;
  let inTx = false;
  let pending = 0;
  for (const s of [...tr.stmts].sort((a, b) => a.at - b.at)) {
    if (/^BEGIN/i.test(s.sql)) { inTx = true; pending = 0; continue; }
    if (/^COMMIT/i.test(s.sql)) { committedWrites += pending; inTx = false; pending = 0; continue; }
    if (/^ROLLBACK/i.test(s.sql)) { inTx = false; pending = 0; continue; }
    if (s.dml && !s.err) { if (inTx) pending++; else committedWrites++; }
  }
  return {
    connMs: tr.checkoutMs, checkouts: tr.checkouts, newConnMs: tr.newConnMs, newConns: tr.newConns, gateMs, gates: gates.length, gateErr: gate?.err ?? false,
    restMs, mergedMs: tr.mergedMs, unexplainedMs: o.ms - (tr.checkoutMs + gateMs + restMs + tr.mergedMs), longestOther: Math.max(0, ...others.map((s) => s.ms)),
    longestSql: [...others].sort((a, b) => b.ms - a.ms)[0]?.sql.slice(0, 40) ?? "", committedWrites: committedWrites + (inTx ? pending : 0),
  };
}
const r0f = (n: number) => Math.round(n);

// The server's statements (HTTP writes), from scripts/sql-counter-preload.cjs when SQL_COUNTER_OUT is set:
// one line per COMPLETED statement {c: connection, w: start ms, d: duration ms, e: failed, sql}. A server
// transaction proves an HTTP DEMO_RESETTING when it ROLLED BACK after a FAILED gate statement that waited
// in the allowed range and contained no INSERT/UPDATE/DELETE. Each HTTP DEMO_RESETTING must be matched
// one-to-one by such a transaction inside its own time window.
type ServerStmt = { c: number; w: number; d?: number; e?: boolean; sql: string };
// Since the throttle commit an HTTP DEMO_RESETTING may also come from the write hook's reset pre-check
// (lib/demo-write-gate.ts demoResetRunning): one pg_locks statement OUTSIDE any transaction, no gate. A
// window no failed-gate transaction matches is matched one-to-one by such a statement (`prechecks`).
function serverGateMatches(windows: { t0: number; t1: number }[], minMs: number, maxMs: number): { matched: number; gates: number[]; prechecks: number } | null {
  const out = process.env.SQL_COUNTER_OUT;
  if (!out) return null;
  let rows: ServerStmt[] = [];
  try { rows = readFileSync(out, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as ServerStmt); } catch { return null; }
  const lo = Math.min(...windows.map((w) => w.t0)), hi = Math.max(...windows.map((w) => w.t1));
  const byConn = new Map<number, ServerStmt[]>();
  for (const r of rows.filter((x) => x.w >= lo - 50 && x.w <= hi + 50).sort((a, b) => a.w - b.w)) byConn.set(r.c, [...(byConn.get(r.c) ?? []), r]);
  const txs: { start: number; end: number; gate: number }[] = [];
  const checks: number[] = []; // start times of pre-check statements outside any transaction
  for (const stmts of byConn.values()) {
    let cur: ServerStmt[] | null = null;
    for (const s of stmts) {
      if (/^BEGIN/i.test(s.sql)) { cur = [s]; continue; }
      if (!cur) { if (PRECHECK.test(s.sql) && !s.e) checks.push(s.w); continue; }
      cur.push(s);
      if (/^(COMMIT|ROLLBACK)/i.test(s.sql)) {
        const gate = cur.find((x) => /FROM "Restaurant" WHERE "id" = \$\? FOR (KEY SHARE|NO KEY UPDATE)/.test(x.sql));
        if (/^ROLLBACK/i.test(s.sql) && gate?.e && (gate.d ?? 0) >= minMs && (gate.d ?? 0) <= maxMs && !cur.some((x) => DML.test(x.sql))) txs.push({ start: cur[0].w, end: s.w, gate: gate.d ?? 0 });
        cur = null;
      }
    }
  }
  const used = new Set<number>();
  const usedChecks = new Set<number>();
  const gates: number[] = [];
  let matched = 0;
  let prechecks = 0;
  for (const w of [...windows].sort((a, b) => a.t1 - b.t1)) {
    const i = txs.findIndex((t, k) => !used.has(k) && t.start >= w.t0 - 50 && t.end <= w.t1 + 50);
    if (i >= 0) { used.add(i); matched++; gates.push(r0f(txs[i].gate)); continue; }
    const j = checks.findIndex((w0, k) => !usedChecks.has(k) && w0 >= w.t0 - 50 && w0 <= w.t1 + 50);
    if (j >= 0) { usedChecks.add(j); matched++; prechecks++; }
  }
  return { matched, gates, prechecks };
}

// Section 1b (owner's decisions, Nov 28 and 30, 2026). The gate is proven by STATE, because no time limit
// separates a healthy gate (3000 ms + latency) from one that lost lock_timeout (3500 ms + latency):
//   gate path  exactly ONE row-lock statement, the gate, which waited >= 2.9 s and failed with SQLSTATE
//              55P03 (lock_timeout). A lost lock_timeout ends at statement_timeout (57014); a second wait is
//              a second statement. The two timeout constants are asserted as well. The calls here are
//              sequential, so there is one lock attempt per statement.
//   SLOW_MS    upper limit of the gate statement and of the whole call: an assertion checked after the call
//              returns. A call that never returns is cut by WAIT_MS.
//   pre-check, HTTP  time limits scaled from the BASELINE, a median of 5 `SELECT 1` at the start of the
//              section, capped (2500: a lock wait lasts >= 3000 ms; 15000: a wait for the reset itself).
const GATE_MIN_MS = 2_900;
const SLOW_MS = 15_000;
const limits1b = (baseline: number) => ({
  precheck: Math.min(2_500, 5 * baseline + 1_500),
  http: Math.min(15_000, 40 * baseline + 5_000),
});
/** "total 3500 ms (<= 15000, margin 11500)" */
const within = (name: string, ms: number, max: number) => `${name} ${ms} ms (<= ${max}, margin ${max - ms})`;
async function rtt(): Promise<number> {
  const t: number[] = [];
  for (let i = 0; i < 5; i++) { const s0 = performance.now(); await wait("a SELECT 1 round trip", prisma.$queryRaw`SELECT 1`); t.push(performance.now() - s0); }
  return Math.round(t.sort((a, b) => a - b)[2]);
}
// Statement-level recording per trace (this process only; production code untouched).
const origQuery = Client.prototype.query;
// While `watchCommit` is on, the wall-clock time at which the first COMMIT outside any write trace (the
// reset's own, the only one then) is SENT: a row lock cannot be released before that (family ix).
let watchCommit = false;
let commitSentAt = 0;
Client.prototype.query = function (this: Client, ...args: unknown[]) {
  const tr = als.getStore();
  const c = args[0] as string | { text?: string };
  const full = String(typeof c === "string" ? c : c?.text ?? "").replace(/\s+/g, " ");
  if (watchCommit && !tr && commitSentAt === 0 && /^COMMIT/i.test(full)) commitSentAt = Date.now();
  const t0 = performance.now();
  const record = tr && !tr.done;
  const sql = full.slice(0, 120);
  const rec = (error: unknown) => {
    if (tr && !tr.done) tr.stmts.push({ sql, at: t0 - tr.t0, ms: performance.now() - t0, err: !!error, dml: DML.test(full), lock: ROW_LOCK.test(full), code: (error as { code?: string } | null | undefined)?.code });
  };
  // pg-pool's own query() (Prisma's statements outside a transaction) uses the CALLBACK form: wrap it.
  const last = args[args.length - 1];
  if (record && typeof last === "function") {
    args[args.length - 1] = (err: unknown, res: unknown) => { rec(err); (last as (e: unknown, r: unknown) => void)(err, res); };
  }
  const r = (origQuery as (...a: unknown[]) => unknown).apply(this, args);
  if (record && typeof last !== "function" && r && typeof (r as Promise<unknown>).then === "function") (r as Promise<unknown>).then(() => rec(null), (e) => rec(e ?? true));
  return r;
} as typeof Client.prototype.query;

function newConfig() {
  const s = hex();
  const cfg = withOverrides({ slug: `demo-b-${s}`, name: `Reset conc ${s}`, table1Code: `t1${s}`, emails: { owner: `o-${s}@demo.invalid`, kitchen: `k-${s}@demo.invalid`, waiter: `w-${s}@demo.invalid` } });
  slugs.push(cfg.slug);
  userEmails.push(...Object.values(cfg.emails));
  return cfg;
}
async function seed(cfg: ReturnType<typeof newConfig>) {
  const r = await waitReset(`seeding the demo ${cfg.slug}`, resetDemo({ config: cfg }));
  if (r.status !== "done") throw new Error("seed failed");
  return r.restaurantId;
}
async function codeOf(op: Op, rid: string): Promise<string> {
  try {
    const r = await op.run();
    if (r && typeof r === "object" && "ok" in r) return (r as { ok: boolean; error?: string }).ok ? "ok" : String((r as { error?: string }).error);
    return r === undefined ? "ok" : String(r);
  } catch (e) {
    return (await demoResettingCode(e, rid)) ?? `threw ${describeError(e)}`;
  }
}
const pinned = async () => (await wait("the pinned-connections query", prisma.$queryRaw<{ n: number }[]>`
  SELECT count(*)::int AS n FROM pg_stat_activity
  WHERE datname = current_database() AND pid <> pg_backend_pid()
    AND ((state = 'idle in transaction' AND state_change < now() - interval '5 seconds')
      OR (state = 'active' AND wait_event_type = 'Lock' AND query_start < now() - interval '10 seconds'))`))[0].n;

// (d) per CHECKOUT (owner's rule, Nov 29, 2026): a checkout waits at most its own new-connection time +
// 1000 ms, OR it waited while the pool was SATURATED: from request to grant, totalCount = the pool max
// and idleCount = 0 (hand-off gaps of up to 150 ms between a release and the next grant tolerated), and
// every held connection belonged to this round's writes, the reset or the round's "wrote nothing" checks
// (owners from the traces, scripts/pool-trace.ts).
function checkoutVerdict(c: Checkout): { ok: boolean; wait: number; why: string } {
  const wait = c.grant - c.req;
  const own = (c.newConn ? c.newConnMs : 0) + 1_000;
  if (wait <= own) return { ok: true, wait, why: `within its own new-connection time + 1000 ms (${r0f(own)})` };
  const ss = poolTimeline.samples.filter((x) => x.t >= c.req && x.t <= c.grant);
  if (ss.length === 0) return { ok: false, wait, why: "no pool samples during the wait" };
  const max = poolMax();
  let longestGap = 0;
  let gapStart: number | null = null;
  const foreign = new Set<string>();
  for (const x of ss) {
    const sat = x.total === max && x.idle === 0;
    if (!sat) { if (gapStart === null) gapStart = x.t; longestGap = Math.max(longestGap, x.t - gapStart); }
    else gapStart = null;
    for (const o of x.owners) if (!(o.startsWith("w:") || o === "reset" || o === "check")) foreign.add(o);
  }
  if (gapStart !== null) longestGap = Math.max(longestGap, c.grant - gapStart);
  const satShare = ss.filter((x) => x.total === max && x.idle === 0).length / ss.length;
  const ok = longestGap <= 150 && foreign.size === 0;
  return { ok, wait, why: `pool saturated over the wait: ${Math.round(satShare * 100)}% of ${ss.length} samples at total ${max}/idle 0, longest non-saturated gap ${r0f(longestGap)} ms (<= 150), holders ${foreign.size ? `NOT all this round's: ${[...foreign].join(",")}` : "all this round's writes / reset / checks"}` };
}

// One round. `leadMs` < 0: the first half of the writes starts |leadMs| ms BEFORE the reset (the original
// design, -100); > 0: the reset starts first and the writes leadMs later (the overlap retries). The second
// half always starts 300 ms after the first. `sampler`: the read-only lock sampler of item 1c.
type RoundResult = { ok: boolean; met: number; deadlocks: number; outcomes: Outcome[]; r0: number };
async function round(family: string, n: number, cfg: ReturnType<typeof newConfig>, rid: string, ops: Op[], leadMs = -100, attempt = 1, sampler?: LockSampler): Promise<RoundResult> {
  logged.length = 0;
  const rttMs = await rtt();
  poolTimeline.start();
  const half = Math.ceil(ops.length / 2);
  const outcomes: Outcome[] = [];
  const start = (op: Op, late: boolean) => {
    const t = Date.now();
    const trace = op.http ? undefined : newTrace(`w:${op.label}`);
    const run = trace ? als.run(trace, () => codeOf(op, rid)) : codeOf(op, rid);
    return run.then(async (code) => {
      if (trace) trace.done = true;
      const t1 = Date.now();
      // Booleans (the reorder cores: moved or a no-op) are successful results.
      const norm = code === "true" || code === "false" ? "ok" : code;
      const o: Outcome = { label: op.label, code: norm, ms: t1 - t, late, http: op.http, ungated: op.ungated, t0: t, t1, trace };
      if (norm !== "ok" && norm !== "DEMO_RESETTING" && !(op.allow ?? []).includes(norm)) o.code = `UNEXPECTED ${norm}`;
      if (norm === "DEMO_RESETTING" && op.ungated) o.code = "UNEXPECTED DEMO_RESETTING from an ungated write";
      if (norm === "DEMO_RESETTING" && op.wrote) o.wrote = await als.run(newTrace("check"), () => op.wrote!());
      outcomes.push(o);
    });
  };
  let r0 = 0;
  const startReset = () => {
    r0 = Date.now();
    sampler?.start();
    return als.run(newTrace("reset"), () => resetDemo({ config: cfg })).then((r) => ({ r: r as unknown, ms: Date.now() - r0 }), (e) => { noteEnvironment(e); return { r: e as unknown, ms: Date.now() - r0 }; });
  };
  let first: Promise<void>[];
  let reset: Promise<{ r: unknown; ms: number }>;
  if (leadMs <= 0) {
    first = ops.slice(0, half).map((op) => start(op, false));
    await sleep(-leadMs);
    reset = startReset();
  } else {
    reset = startReset();
    await sleep(leadMs);
    first = ops.slice(0, half).map((op) => start(op, false));
  }
  await sleep(300);
  const second = ops.slice(half).map((op) => start(op, true));
  // The reset is awaited first: writes may wait for it, so their own deadline starts when it has finished.
  const writes = Promise.all([...first, ...second]);
  writes.catch(() => {}); // awaited below
  const { r, ms } = await waitReset(`${family} round ${n}: the reset to finish`, reset);
  await wait(() => `${family} round ${n}: the writes still pending after the reset: ${ops.filter((op) => !outcomes.some((o) => o.label === op.label)).map((op) => op.label).join(", ")}`, writes);
  await sampler?.stop();
  poolTimeline.stop();
  const res = r as ResetResult | Error;
  const resetOk = (res as ResetResult).status === "done" || (res as ResetResult).status === "already-running";
  const retries = (res as ResetResult).retries ?? -1;
  const deadlocks = [...outcomes.filter((o) => /40P01|P2034/.test(o.code)).map((o) => `${o.label}: ${o.code}`), ...logged.filter((l) => /40P01|P2034/.test(l)), ...(isDeadlockError(r) ? ["reset"] : [])];
  const resetting = outcomes.filter((o) => o.code === "DEMO_RESETTING");
  const unexpected = outcomes.filter((o) => o.code.startsWith("UNEXPECTED"));
  const resetEnd = r0 + ms;
  // Concurrent-round checks (owner's decision Nov 29, 2026): ACCOUNTING, not latency predictions. A fixed
  // total-time bound predicted from the idle round trip cannot hold under pool saturation, so per write:
  //  (a) ok / declared refusal / DEMO_RESETTING; a DEMO_RESETTING committed no data statement;
  //  (b) gate lock wait <= 3500 ms + 3 RTT (DEMO_RESETTING also >= 2.9 s): the gate's statement_timeout
  //      (lib/restaurant-lock.ts). lock_timeout alone allowed about 2 x 3 s (PostgreSQL: "The time limit
  //      applies separately to each lock acquisition attempt": a queued row-lock waiter can wait for the
  //      tuple lock and then for the holder's transaction);
  //  (c) no unexplained time: |total - (connection wait + gate + other statements + merged query)| <= 1000 ms;
  //  (d) per checkout: within its own new-connection time + 1000 ms, or waited while the pool was
  //      saturated by this round (checkoutVerdict); no checkout waits over 15 s;
  //  (e) ceiling: no gated write over 15 s; every DEMO_RESETTING answers well (>= 5 s) before the reset
  //      ends. Ungated writes (op.ungated) wait for the reset by design (family ix proves their shape).
  // (c) and (d) need the in-process trace: HTTP writes get (a) through the server log, (b) and (e).
  const gateMax = GATE_STATEMENT_TIMEOUT_MS + 3 * rttMs;
  const problems: string[] = [];
  const timingOnly: string[] = []; // (b) and (e): the timing checks the downgrade rule may relax
  const accounting: string[] = []; // (c) and (d): a failure here is a real defect
  const wroteSomething: string[] = [];
  const checkoutLines: string[] = [];
  let precheckRefusals = 0;
  for (const o of outcomes) {
    const s = o.trace ? splitOf(o) : null;
    if (o.code === "DEMO_RESETTING" && o.wrote === true) wroteSomething.push(`${o.label}: row found`);
    if (s && o.code === "DEMO_RESETTING" && s.committedWrites > 0) wroteSomething.push(`${o.label}: ${s.committedWrites} committed data statements`);
    if (s && s.gates > 0 && s.gateMs > gateMax) timingOnly.push(`(b) ${o.label} gate ${r0f(s.gateMs)} > ${gateMax}`);
    // A DEMO_RESETTING comes from a failed gate (>= 2.9 s) or, since the throttle commit, from the reset
    // pre-check: no gate, no transaction, the pg_locks statement in its trace.
    const byPrecheck = !!s && !!o.trace && s.gates === 0 && o.trace.stmts.some((x) => PRECHECK.test(x.sql)) && !o.trace.stmts.some((x) => /^BEGIN/i.test(x.sql));
    if (s && o.code === "DEMO_RESETTING" && byPrecheck) precheckRefusals++;
    if (s && o.code === "DEMO_RESETTING" && !byPrecheck && !(s.gateErr && s.gateMs >= 2_900)) problems.push(`${o.label}: DEMO_RESETTING without a failed gate >= 2.9 s and not from the pre-check (${r0f(s.gateMs)} ms)`);
    if (s && Math.abs(s.unexplainedMs) > 1_000) accounting.push(`(c) ${o.label}: ${r0f(s.unexplainedMs)} ms unexplained`);
    if (o.trace) for (const [k, c] of o.trace.list.entries()) {
      const v = checkoutVerdict(c);
      if (v.wait > 15_000) timingOnly.push(`(d) ${o.label} checkout ${k + 1}: waited ${r0f(v.wait)} ms > 15 s`);
      if (!v.ok) accounting.push(`(d) ${o.label} checkout ${k + 1}: ${v.why}`);
      if (v.wait > 1_000) checkoutLines.push(`      checkout ${o.label} #${k + 1}: waited ${r0f(v.wait)} ms (new connection ${c.newConn ? `${r0f(c.newConnMs)} ms` : "none"}; at request total ${c.atReq.total}/idle ${c.atReq.idle}/waiting ${c.atReq.waiting}, at grant ${c.atGrant.total}/${c.atGrant.idle}/${c.atGrant.waiting}) -> ${v.why}`);
    }
    if (!o.ungated && o.ms > 15_000) timingOnly.push(`(e) ${o.label}: ${o.ms} ms > 15 s`);
    if (o.code === "DEMO_RESETTING" && resetEnd - o.t1 < 5_000) timingOnly.push(`(e) ${o.label}: answered ${resetEnd - o.t1} ms before the reset ended`);
  }
  const httpResetting = resetting.filter((o) => o.http);
  let httpNote = "";
  if (httpResetting.length > 0) {
    const m = serverGateMatches(httpResetting, 2_900, gateMax);
    if (!m) problems.push(`${httpResetting.length} HTTP DEMO_RESETTING without the server statement log (SQL_COUNTER_OUT): not verifiable`);
    else if (m.matched < httpResetting.length) problems.push(`HTTP: only ${m.matched} of ${httpResetting.length} DEMO_RESETTING matched a rolled-back server transaction with a failed gate in range and no data statements, or a pre-check outside any transaction`);
    else httpNote = `; HTTP DEMO_RESETTING ${httpResetting.length}: ${m.gates.length} matched server gates ${m.gates.join("/") || "-"} ms, ${m.prechecks} matched a server pre-check`;
  }
  // Writes that actually MET the reset: DEMO_RESETTING, a gate wait >= 2.9 s, or (ungated) a write
  // statement that waited >= 2.9 s.
  const met = outcomes.filter((o) => {
    if (o.code === "DEMO_RESETTING") return true;
    const s = o.trace ? splitOf(o) : null;
    if (!s) return false;
    return s.gates > 0 ? s.gateMs >= 2_900 : !!o.ungated && s.longestOther >= 2_900;
  }).length;
  const rep = await wait(`${family} round ${n}: the ledger check`, verifyInventory(prisma, { restaurantId: rid }));
  const stuck = await pinned();
  const codes = new Map<string, number>();
  for (const o of outcomes) codes.set(o.code.slice(0, 40), (codes.get(o.code.slice(0, 40)) ?? 0) + 1);
  // The median duration of the round's non-gate statements (the load the writes saw).
  const lat = outcomes.flatMap((o) => (o.trace ? o.trace.stmts.filter((x) => !GATE_STMT.test(x.sql) && x.ms < 2_900).map((x) => x.ms) : [])).sort((a, b) => a - b);
  const medLat = lat.length ? r0f(lat[Math.floor(lat.length / 2)]) : 0;
  const base = deadlocks.length === 0 && resetOk && retries === 0 && rep.problems.length === 0 && wroteSomething.length === 0 && unexpected.length === 0 && problems.length === 0 && stuck === 0;
  // Downgrade rule (owner): a round that fails ONLY on (b)/(e) while the accounting (c)/(d) holds, with 0
  // deadlocks and no unexpected writes, is reported as DOWNGRADED (passes on (c), (d), (e)-ceiling only).
  const downgraded = base && accounting.length === 0 && timingOnly.length > 0;
  const ok = base && accounting.length === 0 && (timingOnly.length === 0 || downgraded);
  const lead = leadMs <= 0 ? `writes first by ${-leadMs} ms` : `reset first by ${leadMs} ms`;
  check(`${family} round ${n}${attempt > 1 ? ` attempt ${attempt}` : ""} (${lead}): ${ops.length} writes + reset (${ms} ms, retries ${retries}) -> deadlocks ${deadlocks.length}; ${[...codes].map(([k, v]) => `${k} x${v}`).join(", ")}; RTT ${rttMs} ms, median statement ${medLat} ms; met the reset ${met}; DEMO_RESETTING ${resetting.length} (in-process from the pre-check ${precheckRefusals}; gate waits ${resetting.filter((o) => !o.http && splitOf(o)!.gates > 0).map((o) => r0f(splitOf(o)!.gateMs)).join("/") || "-"} ms, allowed 2900..${gateMax}${httpNote}); wrote nothing: ${wroteSomething.length === 0 ? "yes" : "NO"}; accounting (c)(d) ${accounting.length === 0 ? "ok" : "FAILED"}; timing (b)(e) ${timingOnly.length === 0 ? "ok" : `DOWNGRADED: ${timingOnly.join("; ")}`}; ledger ${rep.problems.length === 0 ? "ok" : "BAD"}; pinned ${stuck}`,
    ok, [...deadlocks, ...unexpected.map((o) => `${o.label}: ${o.code}`), ...rep.problems.slice(0, 2), ...problems, ...accounting, ...timingOnly, ...wroteSomething, ...(resetOk ? [] : [describeError(r)])].join(" | "));
  if (accounting.length > 0) accountingDefects.push(`${family} round ${n} attempt ${attempt}: ${accounting.join("; ")}`);
  if (downgraded) downgrades.push(`${family} round ${n} attempt ${attempt}: ${timingOnly.join("; ")}`);
  // Every write: the accounting.
  for (const o of [...outcomes].sort((a, b) => b.ms - a.ms)) {
    const s = o.trace ? splitOf(o) : null;
    const acc = s
      ? `connection wait ${r0f(s.connMs)} (${s.checkouts} checkout${s.checkouts === 1 ? "" : "s"}, new connection ${s.newConns ? `${r0f(s.newConnMs)} ms` : "none"}) + gate ${r0f(s.gateMs)}${s.gates > 1 ? ` (${s.gates} gates)` : s.gates === 0 ? " (no gate)" : ""} + other ${r0f(s.restMs)} (longest ${r0f(s.longestOther)}: ${s.longestSql})${s.mergedMs ? ` + merged query ${r0f(s.mergedMs)}` : ""} + unexplained ${r0f(s.unexplainedMs)}`
      : "HTTP (server-side; checks a, b, e)";
    console.log(`      ${o.label.padEnd(24)} ${o.code.slice(0, 22).padEnd(22)} ${String(o.ms).padStart(6)} ms = ${acc}${o.ungated ? "; ungated" : ""}`);
  }
  for (const l of checkoutLines) console.log(l);
  const un = outcomes.flatMap((o) => (o.trace ? [splitOf(o)!.unexplainedMs] : [])).sort((a, b) => a - b);
  if (un.length) console.log(`      unexplained time (ms): min ${r0f(un[0])}, p5 ${r0f(un[Math.floor(un.length * 0.05)])}, median ${r0f(un[Math.floor(un.length / 2)])}, p95 ${r0f(un[Math.min(un.length - 1, Math.floor(un.length * 0.95))])}, max ${r0f(un[un.length - 1])}`);
  roundLog.push({ family, n, rtt: rttMs, writes: ops.length, medLat, met, resetting: resetting.length });
  return { ok, met, deadlocks: deadlocks.length, outcomes, r0 };
}
const accountingDefects: string[] = [];
const downgrades: string[] = [];
const roundLog: { family: string; n: number; rtt: number; writes: number; medLat: number; met: number; resetting: number }[] = [];

// A round meant to overlap with the reset: at least 3 writes must actually meet it. Otherwise it is
// re-run (up to 3 times) with the reset started earlier relative to the writes; never a vacuous pass.
const LEADS = [-100, 300, 600, 1_000];
async function overlapRound(family: string, n: number, cfg: ReturnType<typeof newConfig>, rid: string, build: (cfg: ReturnType<typeof newConfig>, rid: string) => Promise<Op[]>, sampler?: LockSampler) {
  let deadlocks = 0;
  for (let a = 0; a < LEADS.length; a++) {
    const res = await round(family, n, cfg, rid, await build(cfg, rid), LEADS[a], a + 1, sampler);
    deadlocks += res.deadlocks;
    if (sampler) sampler.report(res.outcomes, res.r0);
    if (res.met >= 3) { console.log(`      overlap ok: ${res.met} writes met the reset (>= 3)`); return deadlocks; }
    console.log(`      overlap too small: ${res.met} writes met the reset (< 3)${a < LEADS.length - 1 ? `; re-running with the reset started ${LEADS[a + 1]} ms before the writes` : ""}`);
  }
  check(`${family} round ${n}: TEST DEFECT, not a pass: fewer than 3 writes met the reset in ${LEADS.length} attempts`, false);
  return deadlocks;
}

// ---- 1c. Read-only lock sampler (a second, separate connection; test tooling) ------------------------
// Every 250 ms while a round runs: pg_stat_activity (state, wait event, a 60-character query prefix with
// literals and numbers replaced) for every session waiting on a Lock and for the sessions blocking them,
// plus pg_locks for the waiters (locks not granted, and tuple locks with their relation). Never values.
type Sample = { at: number; pid: number; state: string; wet: string | null; we: string | null; q: string; blockers: number[]; xs: number | null; locks: string | null };
class LockSampler {
  private client: Client | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private busy = false;
  samples: Sample[] = [];
  evidence: string[] = [];
  async open() { this.client = new Client({ connectionString: process.env.DATABASE_URL, options: PG_SESSION_OPTIONS }); await wait("the lock sampler to connect", this.client.connect()); }
  start() {
    this.samples = [];
    if (!this.client) return;
    this.timer = setInterval(() => { void this.tick(); }, 250);
  }
  private async tick() {
    if (this.busy || !this.client) return;
    this.busy = true;
    try {
      const at = Date.now();
      const r = await (origQuery as unknown as (this: Client, q: string) => Promise<unknown>).call(this.client, `
        WITH w AS (SELECT pid FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'),
             b AS (SELECT DISTINCT unnest(pg_blocking_pids(pid)) AS pid FROM w)
        SELECT a.pid, a.state, a.wait_event_type AS wet, a.wait_event AS we,
               left(regexp_replace(regexp_replace(a.query, '''[^'']*''', '?', 'g'), '[0-9]+', '?', 'g'), 60) AS q,
               pg_blocking_pids(a.pid) AS blockers,
               (extract(epoch FROM a.xact_start) * 1000)::float8 AS xs,
               (SELECT string_agg(l.locktype || ' ' || coalesce(l.relation::regclass::text, '-') || ' ' || l.mode || ' ' || CASE WHEN l.granted THEN 'granted' ELSE 'WAITING' END, ', ' ORDER BY l.locktype)
                  FROM pg_locks l WHERE l.pid = a.pid AND (NOT l.granted OR l.locktype = 'tuple')) AS locks
        FROM pg_stat_activity a
        WHERE a.pid IN (SELECT pid FROM w UNION SELECT pid FROM b)`) as unknown as { rows: Omit<Sample, "at">[] };
      for (const row of r.rows) this.samples.push({ at, ...row });
    } catch { /* a missed sample is fine */ } finally { this.busy = false; }
  }
  async stop() { if (this.timer) clearInterval(this.timer); this.timer = null; await wait("the last lock sample", (async () => { while (this.busy) await sleep(20); })()); }
  async close() { await this.stop(); await wait("the lock sampler to disconnect", this.client?.end() ?? Promise.resolve()); this.client = null; }
  /** Prints the condensed sample and records the evidence for the ungated writes that waited >= 2.9 s. */
  report(outcomes: Outcome[], r0: number) {
    const groups = new Map<string, { n: number; first: number; last: number }>();
    const byPid = new Map<number, Sample>();
    for (const s of this.samples) byPid.set(s.pid, s);
    for (const s of this.samples) {
      const isWaiter = s.wet === "Lock";
      const blocker = s.blockers[0] !== undefined ? byPid.get(s.blockers[0]) : undefined;
      const k = isWaiter
        ? `WAITER  ${s.state} ${s.wet}/${s.we}  q="${s.q}"  locks=[${s.locks ?? ""}]  blocked by pid of a transaction started ${blocker?.xs ? `${Math.round(blocker.xs - r0)} ms after the reset started` : "?"} (q="${blocker?.q ?? "?"}", ${blocker?.state ?? "?"})`
        : `BLOCKER ${s.state} ${s.wet ?? "-"}/${s.we ?? "-"}  q="${s.q}"  transaction started ${s.xs ? `${Math.round(s.xs - r0)} ms after the reset started` : "?"}`;
      const g = groups.get(k) ?? { n: 0, first: s.at - r0, last: s.at - r0 };
      g.n++; g.last = s.at - r0;
      groups.set(k, g);
    }
    console.log(`      lock sample: ${this.samples.length} rows`);
    for (const [k, g] of [...groups].sort((a, b) => a[1].first - b[1].first).slice(0, 14)) console.log(`        ${String(g.n).padStart(4)}x  +${g.first}..+${g.last} ms  ${k}`);
    // Evidence: each ungated write that waited >= 2.9 s was seen as a Lock waiter on its own statement,
    // holding or waiting for a tuple lock on "Restaurant", blocked by the reset's transaction.
    for (const o of outcomes.filter((x) => x.ungated && x.ms >= 2_900)) {
      const shape = /table/.test(o.label) ? /INSERT INTO "public"\."DiningTable"/ : /UPDATE "public"\."Restaurant"/;
      const hits = this.samples.filter((s) => s.wet === "Lock" && shape.test(s.q) && /tuple "Restaurant"/.test(s.locks ?? "")
        && s.blockers.some((b) => { const x = byPid.get(b); return !!x?.xs && x.xs >= r0 - 1_000 && x.xs <= r0 + 5_000; }));
      this.evidence.push(`${o.label} (${o.ms} ms): ${hits.length} samples as a Lock waiter (${[...new Set(hits.map((h) => h.we))].join("/")}) on a tuple lock of "Restaurant", blocked by the reset's transaction`);
      check(`1c evidence: ${o.label} waited ${o.ms} ms: seen ${hits.length} times waiting on a Lock (${[...new Set(hits.map((h) => h.we))].join("/") || "-"}) with a tuple lock on "Restaurant", blocked by the transaction that started with the reset`, hits.length > 0);
    }
  }
}

// ---- families ------------------------------------------------------------------------------------
async function staffOf(cfg: ReturnType<typeof newConfig>, rid: string) {
  const u = await wait("the demo owner lookup", prisma.user.findUniqueOrThrow({ where: { email: cfg.emails.owner }, select: { id: true } }));
  return { userId: u.id, kitchen: { status: "ok" as const, role: "KITCHEN", restaurant: { id: rid, isDemo: true }, user: { id: u.id } } };
}
async function pendingOrders(slug: string, rid: string, n: number) {
  const tables = await wait("the tables for pending orders", prisma.diningTable.findMany({ where: { restaurantId: rid }, orderBy: { number: "asc" }, select: { code: true } }));
  const dishes = await wait("the dishes for pending orders", prisma.menuItem.findMany({ where: { restaurantId: rid, recipeLines: { some: {} }, optionGroups: { none: {} } }, select: { id: true }, take: 4 }));
  for (let i = 0; i < n; i++) {
    const t = tables[1 + (i % (tables.length - 1))];
    await wait(`pending order ${i + 1} of ${n}`, placeOrder({ slug, tableCode: t.code, items: [{ id: dishes[i % dishes.length].id, quantity: 1 }] }));
  }
  return (await wait("the pending orders", prisma.order.findMany({ where: { restaurantId: rid, status: "PENDING" }, select: { id: true } }))).map((o) => o.id);
}

const FAMILIES: Record<string, (cfg: ReturnType<typeof newConfig>, rid: string) => Promise<Op[]>> = {
  "(i) order starts": async (cfg, rid) => {
    const { kitchen } = await staffOf(cfg, rid);
    const ids = (await pendingOrders(cfg.slug, rid, 12)).slice(0, 10);
    return ids.map((id, i) => ({ label: `start ${i}`, run: () => advanceOrderAs(kitchen, id, "PENDING") }));
  },
  "(ii) recipe lines": async (_cfg, rid) => {
    const ings = await wait("(ii) ingredients", prisma.ingredient.findMany({ where: { restaurantId: rid, archivedAt: null }, select: { id: true } }));
    const dishes = await wait("(ii) dishes", prisma.menuItem.findMany({ where: { restaurantId: rid }, select: { id: true, recipeLines: { select: { ingredientId: true } } }, take: 6 }));
    const choices = await wait("(ii) choices", prisma.optionChoice.findMany({ where: { group: { menuItem: { restaurantId: rid } } }, select: { id: true, recipeLines: { select: { ingredientId: true } } }, take: 4 }));
    const free = (used: { ingredientId: string }[]) => ings.find((g) => !used.some((u) => u.ingredientId === g.id))!.id;
    return [
      ...dishes.map((d, i) => ({ label: `dish line ${i}`, run: () => addDishRecipeLine(rid, d.id, { ingredientId: free(d.recipeLines), quantity: "1" }, DEMO) })),
      ...choices.map((c, i) => ({ label: `choice line ${i}`, run: () => addChoiceRecipeLine(rid, c.id, { ingredientId: free(c.recipeLines), quantity: "1" }, DEMO) })),
    ];
  },
  "(iii) option groups and choices": async (_cfg, rid) => {
    const dishes = await wait("(iii) dishes", prisma.menuItem.findMany({ where: { restaurantId: rid, optionGroups: { none: {} } }, select: { id: true }, take: 3 }));
    const groups = await wait("(iii) groups", prisma.optionGroup.findMany({ where: { menuItem: { restaurantId: rid } }, select: { id: true, name: true, required: true, choices: { select: { id: true, name: true } } }, take: 3 }));
    // A throwaway group to delete (its own choices), created before the round.
    const spare = dishes[2];
    await wait("(iii) the spare group", addGroup(rid, spare.id, { name: "Spare", required: false, firstChoice: { name: "Only", priceDelta: "" } }));
    const spareGroup = (await wait("(iii) the spare group lookup", prisma.optionGroup.findFirstOrThrow({ where: { menuItemId: spare.id }, select: { id: true } }))).id;
    const tag = hex();
    return [
      { label: "add group", run: () => addGroup(rid, dishes[0].id, { name: `G ${tag}`, required: false, firstChoice: { name: "A", priceDelta: "" } }, DEMO), wrote: async () => (await prisma.optionGroup.count({ where: { name: `G ${tag}` } })) > 0 },
      { label: "add group 2", run: () => addGroup(rid, dishes[1].id, { name: `H ${tag}`, required: false, firstChoice: { name: "A", priceDelta: "1" } }, DEMO), wrote: async () => (await prisma.optionGroup.count({ where: { name: `H ${tag}` } })) > 0 },
      ...groups.map((g, i) => ({ label: `update group ${i}`, run: () => updateGroup(rid, g.id, { name: g.name, required: g.required }, DEMO) })),
      ...groups.map((g, i) => ({ label: `add choice ${i}`, run: () => addChoice(rid, g.id, { name: `C${i} ${tag}`, priceDelta: "" }, DEMO), wrote: async () => (await prisma.optionChoice.count({ where: { name: `C${i} ${tag}` } })) > 0 })),
      ...groups.map((g, i) => ({ label: `update choice ${i}`, run: () => updateChoice(rid, g.choices[0].id, { name: g.choices[0].name, priceDelta: "2" }, DEMO) })),
      ...groups.map((g, i) => ({ label: `move choice ${i}`, run: () => moveChoice(rid, g.choices[g.choices.length - 1].id, "up", DEMO) })),
      { label: "delete choice", run: () => deleteChoice(rid, groups[0].choices[groups[0].choices.length - 1].id, DEMO) },
      { label: "delete group", run: () => deleteGroup(rid, spareGroup, DEMO) },
    ];
  },
  "(iv) restock, waste, stocktake, archive": async (cfg, rid) => {
    const { userId } = await staffOf(cfg, rid);
    const ings = (await wait("(iv) ingredients", prisma.ingredient.findMany({ where: { restaurantId: rid, archivedAt: null }, select: { id: true }, take: 6 }))).map((i) => i.id);
    const unused = await wait("(iv) the unused ingredient", addIngredient(rid, { name: `Unused ${hex()}`, displayUnit: "G", lowStockThreshold: "" }));
    const keyed = (label: string, f: (k: string) => Promise<unknown>) => { const k = key(); return { label, run: () => f(k), wrote: async () => (await prisma.stockMovement.count({ where: { idempotencyKey: k } })) > 0 }; };
    return [
      ...ings.map((id, i) => keyed(`restock ${i}`, (k) => restock(rid, id, { quantity: "2", cost: "3", note: "", idempotencyKey: k, userId }))),
      ...ings.slice(0, 4).map((id, i) => keyed(`waste ${i}`, (k) => recordWaste(rid, id, { quantity: "0.5", note: "", idempotencyKey: k, userId }))),
      ...ings.slice(2, 5).map((id, i) => keyed(`stocktake ${i}`, (k) => stocktake(rid, id, { counted: "100", note: "", idempotencyKey: k, userId }))),
      { label: "archive (in recipes)", run: () => archiveIngredient(rid, ings[0], DEMO), allow: ["INGREDIENT_IN_RECIPES"] },
      { label: "archive (unused)", run: () => archiveIngredient(rid, (unused as { id?: string }).id ?? "", DEMO) },
    ];
  },
  "(v) category and dish edits, deletes, reorders": async (cfg, rid) => {
    const cats = await wait("(v) categories", prisma.category.findMany({ where: { restaurantId: rid }, orderBy: [{ sortOrder: "asc" }, { name: "asc" }], select: { id: true, name: true } }));
    const dishes = await wait("(v) dishes", prisma.menuItem.findMany({ where: { restaurantId: rid }, orderBy: [{ sortOrder: "asc" }, { name: "asc" }], select: { id: true, name: true, price: true, categoryId: true }, take: 6 }));
    const core: Op[] = [
      { label: "move category", run: () => moveCategoryIn(rid, cats[1].id, "up", DEMO) },
      { label: "move dish", run: () => moveItemIn(rid, dishes[1].id, "up", DEMO) },
    ];
    if (!BASE) return core;
    const cookie = await wait("(v) the owner's sign-in", signIn(BASE, (process.env.BETTER_AUTH_URL ?? BASE).replace(/\/+$/, ""), cfg.emails.owner, demoPassword(), nextIp()));
    const path = `/en/kitchen/${cfg.slug}/menu`;
    const acts = renderedActions((await wait("(v) the menu page", getPage(BASE, path, cookie))).html);
    const catAct = acts.find((x) => x.fields.includes("tr_en") && !x.fields.includes("price"))!;
    const dishAct = acts.find((x) => x.fields.includes("price"))!;
    // The dish to delete is NOT one of the four edited in the same round (an edit of a deleted dish is P2025).
    const del = acts.find((x) => x.bound.length === 3 && x.bound[2] === null && x.fields.length === 0 && dishes.slice(4).some((d) => d.id === x.bound[1]) && x.label !== ""); // deleteItem: [slug, id, previous state]
    const reply = (t: string) => (/"ok":true/.test(t) ? "ok" : /"error":"([A-Z_]+)"/.exec(t)?.[1] ?? "?");
    const tag = hex();
    const http: Op[] = [
      ...cats.slice(0, 4).map((c, i) => ({ label: `saveCategory edit ${i}`, http: true, allow: ["NOT_FOUND"], run: async () => reply((await callAction({ base: BASE, path, cookie, id: catAct.id, bound: [cfg.slug, c.id, null], fields: { name: c.name, tr_en: `${c.name} ${tag}`, tr_fr: "", tr_ar: "" } })).text) })),
      { label: "saveCategory create", http: true, run: async () => reply((await callAction({ base: BASE, path, cookie, id: catAct.id, bound: [cfg.slug, null, null], fields: { name: `New ${tag}`, tr_en: "", tr_fr: "", tr_ar: "" } })).text), wrote: async () => (await prisma.category.count({ where: { name: `New ${tag}` } })) > 0 },
      ...dishes.slice(0, 4).map((d, i) => ({ label: `saveDish edit ${i}`, http: true, allow: ["NOT_FOUND"], run: async () => reply((await callAction({ base: BASE, path, cookie, id: dishAct.id, bound: [cfg.slug, d.id, null], fields: { name: d.name, price: String(d.price / 100 + 1), description: "", categoryId: d.categoryId, isAvailable: "on", recipeNotes: "", tr_name_en: "", tr_name_fr: "", tr_name_ar: "", tr_desc_en: "", tr_desc_fr: "", tr_desc_ar: "" } })).text) })),
      ...(del ? [{ label: "deleteItem", http: true, run: async () => { await callAction({ base: BASE, path, cookie, id: del.id, bound: del.bound }); return "ok"; } }] : []),
    ];
    return [...core, ...http];
  },
  "(vi) table adds and deletes": async (_cfg, rid) => {
    const t = await wait("(vi) table 8", prisma.diningTable.findFirstOrThrow({ where: { restaurantId: rid, number: 8 }, select: { id: true } }));
    return [
      { label: "add table 50", allow: ["NUMBER_TAKEN", "TABLE_LIMIT"], run: () => addTable(rid, 50, undefined, DEMO), wrote: async () => (await prisma.diningTable.count({ where: { restaurantId: rid, number: 50 } })) > 0 },
      { label: "add table 51", allow: ["NUMBER_TAKEN", "TABLE_LIMIT"], run: () => addTable(rid, 51, undefined, DEMO), wrote: async () => (await prisma.diningTable.count({ where: { restaurantId: rid, number: 51 } })) > 0 },
      { label: "add 2 tables", allow: ["NUMBER_TAKEN", "TABLE_LIMIT"], run: () => addTables(rid, 2, undefined, DEMO) },
      { label: "add 1 table", allow: ["NUMBER_TAKEN", "TABLE_LIMIT"], run: () => addTables(rid, 1, undefined, DEMO) },
      { label: "delete table (demo-restricted)", allow: ["DEMO_RESTRICTED"], run: () => deleteTable(rid, t.id) },
      { label: "add table 52", allow: ["NUMBER_TAKEN", "TABLE_LIMIT"], run: () => addTable(rid, 52, undefined, DEMO), wrote: async () => (await prisma.diningTable.count({ where: { restaurantId: rid, number: 52 } })) > 0 },
    ];
  },
  "(vii) auto-hide toggles": async (_cfg, rid) => Array.from({ length: 8 }, (_, i) => ({ label: `auto-hide ${i % 2 === 0}`, ungated: true, run: () => setAutoHideOutOfStock(rid, i % 2 === 0) })),
  "(viii) customer orders": async (cfg, rid) => {
    const tables = await wait("(viii) tables", prisma.diningTable.findMany({ where: { restaurantId: rid }, orderBy: { number: "asc" }, select: { code: true } }));
    const dishes = await wait("(viii) dishes", prisma.menuItem.findMany({ where: { restaurantId: rid, optionGroups: { none: {} } }, select: { id: true }, take: 4 }));
    // Gated in demo restaurants: during a reset -> DEMO_RESETTING within the bound, writing nothing.
    return Array.from({ length: 10 }, (_, i) => ({ label: `placeOrder ${i}`, run: () => placeOrder({ slug: cfg.slug, tableCode: tables[i % tables.length].code, items: [{ id: dishes[i % dishes.length].id, quantity: 1 }] }) }));
  },
};

// ---- 0. The retry wrapper ---------------------------------------------------------------------------
async function retryTests() {
  console.log("== 0. Bounded deadlock retry (lib/deadlock-retry.ts)");
  const deadlock = () => Object.assign(new Error("deadlock"), { code: "P2034" });
  const sleeps: number[] = [];
  const sleep = async (ms: number) => { sleeps.push(ms); };
  let calls = 0;
  const twice = await withDeadlockRetry(async () => { if (++calls <= 2) throw deadlock(); return "done"; }, { sleep });
  check("two deadlocks then success -> value returned, retries 2, 3 calls", twice.value === "done" && twice.retries === 2 && calls === 3);
  check("...each backoff between 1 and 3 s", sleeps.length === 2 && sleeps.every((ms) => ms >= 1_000 && ms <= 3_000), sleeps.join(","));
  calls = 0;
  let thrown: unknown = null;
  try { await withDeadlockRetry(async () => { calls++; throw deadlock(); }, { sleep }); } catch (e) { thrown = e; }
  check("three deadlocks -> gives up after 2 retries (3 calls) and throws the deadlock", calls === 3 && isDeadlockError(thrown));
  calls = 0;
  thrown = null;
  try { await withDeadlockRetry(async () => { calls++; throw Object.assign(new Error("other"), { code: "P2002" }); }, { sleep }); } catch (e) { thrown = e; }
  check("another error (P2002) -> no retry (1 call), thrown as is", calls === 1 && (thrown as { code?: string })?.code === "P2002");
  check("isDeadlockError: P2034, SQLSTATE 40P01 via the adapter; not P2028 or 55P03",
    isDeadlockError({ code: "P2034" }) && isDeadlockError({ meta: { driverAdapterError: { cause: { originalCode: "40P01" } } } }) && !isDeadlockError({ code: "P2028" }) && !isDeadlockError({ meta: { driverAdapterError: { cause: { originalCode: "55P03" } } } }));

  const cfg = newConfig();
  const rid = await seed(cfg);
  let advisoryHeld = false;
  const fast = async () => {};
  const one = await waitReset("0: the reset with one simulated deadlock", resetDemo({ config: cfg, simulateDeadlocks: 1, retrySleep: fast, onPhase: async (phase) => {
    if (phase !== "deleted") return;
    advisoryHeld = (await wait("0: the advisory lock query", prisma.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM pg_locks WHERE locktype = 'advisory' AND granted`))[0].n > 0;
  } }));
  check(`resetDemo with one simulated deadlock -> done, retries ${(one as { retries?: number }).retries}, the retry took the advisory lock again`, one.status === "done" && one.retries === 1 && advisoryHeld);
  thrown = null;
  try { await waitReset("0: the reset with three simulated deadlocks", resetDemo({ config: cfg, simulateDeadlocks: 3, retrySleep: fast })); } catch (e) { thrown = e; }
  check("resetDemo with three simulated deadlocks -> gives up after 2 retries, throws the deadlock", isDeadlockError(thrown), describeError(thrown));
  let phases = 0;
  thrown = null;
  try { await waitReset("0: the reset with a forced failure", resetDemo({ config: cfg, failBeforeCommit: true, retrySleep: fast, onPhase: async (p) => { if (p === "deleted") phases++; } })); } catch (e) { thrown = e; }
  check("resetDemo with a non-deadlock failure -> no retry (one attempt), thrown", phases === 1 && String((thrown as Error)?.message).includes("forced failure"), describeError(thrown));
  const rep = await wait("0: the ledger check", verifyInventory(prisma, { restaurantId: rid }));
  check("...the demo is intact after the failed resets (ledger verifies)", rep.problems.length === 0);
}

// ---- A reset HELD open (paused after its delete phase, still holding the Restaurant row FOR UPDATE) ------
// The release is in `finally`, so a failed or timed-out step never leaves it held; a hold that reaches
// WAIT_MS (the limit for the calls made while it is held) releases itself and fails the check.
type Held = { r: unknown; r0: number; end: number };
async function whileHeld(label: string, cfg: ReturnType<typeof newConfig>, body: (hold: { holdStart: number; release: () => void }) => Promise<void>): Promise<Held> {
  let release!: () => void;
  const released = new Promise<void>((x) => { release = x; });
  let holding!: () => void;
  const isHolding = new Promise<void>((x) => { holding = x; });
  let selfReleased = false;
  const r0 = Date.now();
  const finished: Promise<Held> = resetDemo({ config: cfg, onPhase: async (phase) => {
    if (phase !== "deleted") return;
    holding();
    const limit = setTimeout(() => { selfReleased = true; release(); }, WAIT_MS);
    await released;
    clearTimeout(limit);
  } }).then((r) => ({ r: r as unknown, r0, end: Date.now() }), (e) => { noteEnvironment(e); return { r: e as unknown, r0, end: Date.now() }; });
  let done: Held | null = null;
  try {
    await waitReset(`${label}: the reset to reach its held phase`, Promise.race([isHolding, finished.then((x) => { throw new Error(`${label}: the reset ended before its held phase: ${describeError(x.r)}`); })]));
    await body({ holdStart: Date.now(), release });
  } finally {
    release();
    // Never hides the body's own error: a reset that does not finish is reported here.
    done = await waitReset(`${label}: the released reset to finish`, finished).catch((error) => { failures++; reportFailure("held reset", error); return null; });
  }
  if (selfReleased) check(`${label}: the hold was released by the test, not by its ${WAIT_MS / 1000} s limit`, false);
  if (!done) throw new Error(`${label}: the released reset did not finish`);
  return done;
}

// ---- 1b. A held reset, one operation at a time ---------------------------------------------------
// Two holds, three direct calls each (the HTTP actions and the pg_locks reads in the second), so that a slow
// database does not outlive the reset's 120 s transaction while it is held. The targets of the second hold
// are looked up after the first reset replaced every row.
async function hold1b(n: number, cfg: ReturnType<typeof newConfig>, rid: string, calls: () => Promise<void>) {
  const label = `1b hold ${n}`;
  let answeredAt = 0;
  const done = await whileHeld(label, cfg, async ({ holdStart }) => {
    await calls();
    answeredAt = Date.now();
    // Keep the reset open for at least 20 s, so "the answer comes well before the reset ends" is measurable.
    await sleep(Math.max(0, 20_000 - (Date.now() - holdStart)));
  });
  check(`${label}: the held reset ran ${done.end - done.r0} ms (>= 20 s) and completed; every answer above arrived ${done.end - answeredAt} ms before it ended (well before: >= 5 s)`,
    (done.r as ResetResult).status === "done" && done.end - done.r0 >= 20_000 && done.end - answeredAt >= 5_000, describeError(done.r));
  const rep = await wait(`${label}: the ledger check`, verifyInventory(prisma, { restaurantId: rid }));
  check(`${label}: ledger verifies after the held reset; nothing pinned`, rep.problems.length === 0 && (await pinned()) === 0);
}

async function refusedCore(op: Op, rid: string, precheckMax: number) {
  const rttMs = await rtt();
  const trace = newTrace(`w:${op.label}`); // this call's own statements
  const t0 = Date.now();
  const code = await wait(`1b ${op.label}: the call to return`, als.run(trace, () => codeOf(op, rid)));
  const total = Date.now() - t0;
  await sleep(30);
  trace.done = true;
  const locks = trace.stmts.filter((x) => x.lock);
  const wrote = op.wrote ? await wait(`1b ${op.label}: the wrote-nothing check`, op.wrote()) : false;
  // Only an op with a pre-check may be refused without reaching the gate, and only with that statement
  // in its own trace; any row-lock statement means the gate path.
  if (op.precheck && locks.length === 0) {
    const seen = trace.stmts.filter((x) => PRECHECK.test(x.sql) && !x.err).length;
    check(`${op.label}: ${code}; path: PRE-CHECK (${seen} pre-check statement(s) of this call, no row-lock statement); ${within("total", total, precheckMax)}; RTT now ${rttMs} ms; wrote nothing`,
      code === "DEMO_RESETTING" && seen > 0 && total <= precheckMax && !wrote, `wrote ${wrote}`);
    return;
  }
  const gate = locks[0];
  const gateMs = Math.round(gate?.ms ?? -1);
  check(`${op.label}: ${code}; ${op.precheck ? "path: GATE; " : ""}${locks.length} row-lock statement (exactly 1, the gate), SQLSTATE ${gate?.code ?? "none"} (55P03); ${within(`gate (>= ${GATE_MIN_MS})`, gateMs, SLOW_MS)}; ${within("total", total, SLOW_MS)}; RTT now ${rttMs} ms; wrote nothing`,
    code === "DEMO_RESETTING" && locks.length === 1 && GATE_STMT.test(gate.sql) && gate.code === "55P03" && gateMs >= GATE_MIN_MS && gateMs <= SLOW_MS && total <= SLOW_MS && !wrote, `wrote ${wrote}`);
}

async function timingSection() {
  console.log("\n== 1b. A reset held open: the gate's refusal, checked on lock state and rows written");
  check(`gate timeouts: lock_timeout ${GATE_LOCK_TIMEOUT_MS} ms and statement_timeout ${GATE_STATEMENT_TIMEOUT_MS} ms (expected 3000 and 3500)`, GATE_LOCK_TIMEOUT_MS === 3_000 && GATE_STATEMENT_TIMEOUT_MS === 3_500);
  const baseline = await rtt();
  const max = limits1b(baseline);
  console.log(`      baseline ${baseline} ms (median of 5 SELECT 1); limits: gate ${GATE_MIN_MS}..${SLOW_MS}, core total ${SLOW_MS}, pre-check total ${max.precheck}, HTTP total ${max.http} ms`);
  const cfg = newConfig();
  const rid = await seed(cfg);
  const dishWithoutOptions = async () => (await wait("1b: a dish", prisma.menuItem.findFirstOrThrow({ where: { restaurantId: rid, optionGroups: { none: {} } }, select: { id: true } }))).id;
  const tag = hex();

  // Hold 1: an order start, a restock, a new option group.
  {
    const { userId, kitchen } = await staffOf(cfg, rid);
    const pending = (await pendingOrders(cfg.slug, rid, 2))[0];
    const ing = (await wait("1b: an ingredient", prisma.ingredient.findFirstOrThrow({ where: { restaurantId: rid, archivedAt: null }, select: { id: true } }))).id;
    const dish = await dishWithoutOptions();
    const key1 = key();
    const core: Op[] = [
      { label: "advanceOrderAs", run: () => advanceOrderAs(kitchen, pending, "PENDING"), wrote: async () => (await prisma.stockMovement.count({ where: { orderId: pending } })) > 0 },
      { label: "restock", run: () => restock(rid, ing, { quantity: "1", cost: "", note: "", idempotencyKey: key1, userId }), wrote: async () => (await prisma.stockMovement.count({ where: { idempotencyKey: key1 } })) > 0 },
      { label: "addGroup", run: () => addGroup(rid, dish, { name: `T ${tag}`, required: false, firstChoice: { name: "A", priceDelta: "" } }, DEMO), wrote: async () => (await prisma.optionGroup.count({ where: { name: `T ${tag}` } })) > 0 },
    ];
    await hold1b(1, cfg, rid, async () => { for (const op of core) await refusedCore(op, rid, max.precheck); });
  }

  // Hold 2: new tables, an archive, a customer order, the two HTTP actions, the pg_locks reads.
  const dish = await dishWithoutOptions();
  const table = await wait("1b: table 2", prisma.diningTable.findFirstOrThrow({ where: { restaurantId: rid, number: 2 }, select: { code: true } }));
  const unused = await wait("1b: the unused ingredient", addIngredient(rid, { name: `Timing ${hex()}`, displayUnit: "G", lowStockThreshold: "" }));
  const unusedId = (unused as { id?: string }).id ?? "";
  let cookie = "";
  let catAct: { id: string } | undefined;
  let dishRow: { id: string; name: string; categoryId: string } | undefined;
  let dishAct: { id: string } | undefined;
  if (BASE) {
    cookie = await wait("1b: the owner's sign-in", signIn(BASE, (process.env.BETTER_AUTH_URL ?? BASE).replace(/\/+$/, ""), cfg.emails.owner, demoPassword(), nextIp()));
    const acts = renderedActions((await wait("1b: the menu page", getPage(BASE, `/en/kitchen/${cfg.slug}/menu`, cookie))).html);
    catAct = acts.find((x) => x.fields.includes("tr_en") && !x.fields.includes("price"));
    dishAct = acts.find((x) => x.fields.includes("price"));
    dishRow = await wait("1b: a dish to edit", prisma.menuItem.findFirstOrThrow({ where: { restaurantId: rid }, select: { id: true, name: true, categoryId: true } }));
  }
  const ordersBefore = await wait("1b: the order count", prisma.order.count({ where: { restaurantId: rid } })); // committed snapshot, before the reset
  const core: Op[] = [
    { label: "addTables", run: () => addTables(rid, 1, undefined, DEMO), wrote: async () => (await prisma.diningTable.count({ where: { restaurantId: rid } })) !== 8 },
    { label: "archiveIngredient", run: () => archiveIngredient(rid, unusedId, DEMO), wrote: async () => (await prisma.ingredient.count({ where: { id: unusedId, archivedAt: { not: null } } })) > 0 },
    { label: "placeOrder (customer)", precheck: true, run: () => placeOrder({ slug: cfg.slug, tableCode: table.code, items: [{ id: dish, quantity: 1 }] }), wrote: async () => (await prisma.order.count({ where: { restaurantId: rid } })) !== ordersBefore },
  ];
  await hold1b(2, cfg, rid, async () => {
    for (const op of core) await refusedCore(op, rid, max.precheck);
    if (BASE && catAct && dishAct && dishRow) {
      const reply = (t: string) => (/"ok":true/.test(t) ? "ok" : /"error":"([A-Z_]+)"/.exec(t)?.[1] ?? "?");
      const path = `/en/kitchen/${cfg.slug}/menu`;
      const http: (Op & { name: string })[] = [
        { label: "saveCategory create (HTTP)", name: `Http ${tag}`, http: true, run: async () => reply((await callAction({ base: BASE, path, cookie, id: catAct!.id, bound: [cfg.slug, null, null], fields: { name: `Http ${tag}`, tr_en: "", tr_fr: "", tr_ar: "" } })).text), wrote: async () => (await prisma.category.count({ where: { name: `Http ${tag}` } })) > 0 },
        { label: "saveDish edit (HTTP)", name: "", http: true, run: async () => reply((await callAction({ base: BASE, path, cookie, id: dishAct!.id, bound: [cfg.slug, dishRow!.id, null], fields: { name: dishRow!.name, price: "99", description: "", categoryId: dishRow!.categoryId, isAvailable: "on", recipeNotes: "", tr_name_en: "", tr_name_fr: "", tr_name_ar: "", tr_desc_en: "", tr_desc_fr: "", tr_desc_ar: "" } })).text), wrote: async () => (await prisma.menuItem.count({ where: { id: dishRow!.id, price: 9900 } })) > 0 },
      ];
      for (const op of http) {
        const rttMs = await rtt();
        const t0 = Date.now();
        const code = await wait(`1b ${op.label}: the action to answer`, codeOf(op, rid));
        const total = Date.now() - t0;
        op.ms = total;
        const wrote = op.wrote ? await wait(`1b ${op.label}: the wrote-nothing check`, op.wrote()) : false;
        check(`${op.label}: ${code}; ${within("total", total, max.http)}; RTT now ${rttMs} ms; wrote nothing`, code === "DEMO_RESETTING" && total <= max.http && !wrote, `wrote ${wrote}`);
      }
    }
    // Item 3 (report only): a pg_locks read sees the running reset; its cost (median of 5).
    const probes: { running: boolean; ms: number }[] = [];
    for (let i = 0; i < 5; i++) probes.push(await wait("1b: a pg_locks read", resetRunningProbe(cfg.slug)));
    const probeMs = Math.round(probes.map((p) => p.ms).sort((a, b) => a - b)[2]);
    const probeRtt = await rtt();
    check(`item 3 probe: pg_locks (read by the app's role) shows the running reset's advisory lock: ${probes.every((p) => p.running)}; one read costs ${probeMs} ms (median of 5; RTT ${probeRtt} ms)`, probes.every((p) => p.running));
  });
  const after = await wait("1b: the pg_locks read after the commit", resetRunningProbe(cfg.slug));
  check(`item 3 probe: after the reset committed, pg_locks shows no reset lock (running ${after.running})`, after.running === false);
}

// ---- (ix) The UNGATED single-statement demo writes (allow-list of test-tx-options 1c) --------------
// Each runs while a reset is HELD open (paused after its delete phase, >= 20 s). Required per write: it
// issues exactly ONE data statement and no other lock request (no BEGIN, no FOR UPDATE / SHARE, no
// advisory lock); that statement was issued during the hold and completed only AFTER the reset's COMMIT
// was sent (a row lock cannot be released earlier); the result is never DEMO_RESETTING (no gate) and
// nothing threw (NOT_FOUND / ALREADY_MOVED when the reset deleted the target); 0 deadlocks; nothing pinned
// afterwards. Two holds, so that each hold uses at most 9 of the 10 pool connections (the reset holds one).
// The two action-only paths (setAvailability, deleteCategory) run over HTTP: their statements come from
// the server's statement log (scripts/sql-counter-preload.cjs).
type UngatedPath = { label: string; prep: (cfg: ReturnType<typeof newConfig>, rid: string, ctx: { cookie: string; acts: ReturnType<typeof renderedActions> }) => Promise<() => Promise<unknown>>; http?: RegExp };
const UNGATED_BATCHES: UngatedPath[][] = [[
  { label: "setAutoHideOutOfStock", prep: async (_c, rid) => () => setAutoHideOutOfStock(rid, true) },
  { label: "updateIngredient", prep: async (_c, rid) => {
    const ing = await wait("(ix) an ingredient", prisma.ingredient.findFirstOrThrow({ where: { restaurantId: rid, archivedAt: null }, select: { id: true, displayUnit: true } }));
    const name = `Renamed ${hex()}`;
    return () => updateIngredient(rid, ing.id, { name, displayUnit: ing.displayUnit, lowStockThreshold: "" });
  } },
  { label: "advanceOrderAs (non-start)", prep: async (cfg, rid) => {
    const { kitchen } = await staffOf(cfg, rid);
    const [id] = await pendingOrders(cfg.slug, rid, 1);
    const started = await wait("(ix) the order start before the hold", advanceOrderAs(kitchen, id, "PENDING")); // the gated start, before the hold
    if (!(started as { ok?: boolean }).ok) throw new Error("could not start the order");
    return () => advanceOrderAs(kitchen, id, "PREPARING");
  } },
], [
  { label: "setChoiceAvailability", prep: async (_c, rid) => {
    const ch = await prisma.optionChoice.findFirstOrThrow({ where: { group: { menuItem: { restaurantId: rid } } }, select: { id: true } });
    return () => setChoiceAvailability(rid, ch.id, false);
  } },
  { label: "updateDishRecipeLine", prep: async (_c, rid) => {
    const l = await prisma.recipeLine.findFirstOrThrow({ where: { menuItem: { restaurantId: rid } }, orderBy: { id: "asc" }, select: { id: true } });
    return () => updateDishRecipeLine(rid, l.id, { quantity: "3" });
  } },
  { label: "removeDishRecipeLine", prep: async (_c, rid) => {
    const l = await prisma.recipeLine.findFirstOrThrow({ where: { menuItem: { restaurantId: rid } }, orderBy: { id: "desc" }, select: { id: true } });
    return () => removeDishRecipeLine(rid, l.id);
  } },
  { label: "updateChoiceRecipeLine", prep: async (_c, rid) => { const id = await choiceLine(rid, 0); return () => updateChoiceRecipeLine(rid, id, { quantity: "2" }); } },
  { label: "removeChoiceRecipeLine", prep: async (_c, rid) => { const id = await choiceLine(rid, 1); return () => removeChoiceRecipeLine(rid, id); } },
  { label: "setAvailability (HTTP)", http: /^UPDATE "public"\."MenuItem"/, prep: async (cfg, _rid, ctx) => {
    const a = ctx.acts.find((x) => actionName(x.id) === "setAvailability")!; // by NAME: option buttons share the shape
    return async () => { const r = await callAction({ base: BASE!, path: `/en/kitchen/${cfg.slug}/menu`, cookie: ctx.cookie, id: a.id, bound: a.bound }); return (/"error":"([A-Z_]+)"/.exec(r.text)?.[1] ?? (/"ok":true/.test(r.text) ? "ok" : `http ${r.status}`)); };
  } },
  { label: "deleteCategory (HTTP)", http: /^DELETE FROM "public"\."Category"/, prep: async (cfg, rid, ctx) => {
    const empty = await prisma.category.findFirstOrThrow({ where: { restaurantId: rid, name: { startsWith: "Empty " } }, select: { id: true } });
    const a = ctx.acts.find((x) => x.bound.length === 3 && x.bound[1] === empty.id && x.bound[2] === null && x.fields.length === 0)!; // [slug, id, previous state] (useActionState); the rename form has fields
    return async () => { const r = await callAction({ base: BASE!, path: `/en/kitchen/${cfg.slug}/menu`, cookie: ctx.cookie, id: a.id, bound: a.bound }); return (/"error":"([A-Z_]+)"/.exec(r.text)?.[1] ?? (/"ok":true/.test(r.text) ? "ok" : `http ${r.status}`)); };
  } },
]];
// The n-th choice recipe line of the demo (created when the seed has fewer).
async function choiceLine(rid: string, n: number): Promise<string> {
  const lines = await wait("(ix) choice recipe lines", prisma.choiceRecipeLine.findMany({ where: { optionChoice: { group: { menuItem: { restaurantId: rid } } } }, orderBy: { id: "asc" }, select: { id: true } }));
  if (lines[n]) return lines[n].id;
  const choices = await prisma.optionChoice.findMany({ where: { group: { menuItem: { restaurantId: rid } } }, select: { id: true, recipeLines: { select: { ingredientId: true } } } });
  const ings = await prisma.ingredient.findMany({ where: { restaurantId: rid, archivedAt: null }, select: { id: true } });
  for (const c of choices) {
    const free = ings.find((g) => !c.recipeLines.some((l) => l.ingredientId === g.id));
    if (free) { await addChoiceRecipeLine(rid, c.id, { ingredientId: free.id, quantity: "1" }, DEMO); break; }
  }
  return choiceLine(rid, n);
}

async function ungatedSection() {
  console.log("\n== (ix) Ungated single-statement demo writes against a reset held open (>= 20 s)");
  const cfg = newConfig();
  const rid = await seed(cfg);
  for (const [bi, batch] of UNGATED_BATCHES.entries()) {
    const usable = batch.filter((p) => !p.http || BASE);
    if (usable.length < batch.length) console.log(`(hold ${bi + 1}: ${batch.length - usable.length} HTTP paths skipped without BASE_URL)`);
    // Prepare the targets on the current demo (the previous hold's reset replaced every row).
    let ctx = { cookie: "", acts: [] as ReturnType<typeof renderedActions> };
    if (usable.some((p) => p.http)) {
      await wait("(ix) the empty category", prisma.category.create({ data: { restaurantId: rid, name: `Empty ${hex()}` } }));
      const cookie = await wait("(ix) the owner's sign-in", signIn(BASE!, (process.env.BETTER_AUTH_URL ?? BASE!).replace(/\/+$/, ""), cfg.emails.owner, demoPassword(), nextIp()));
      ctx = { cookie, acts: renderedActions((await wait("(ix) the menu page", getPage(BASE!, `/en/kitchen/${cfg.slug}/menu`, cookie))).html) };
    }
    const runs: { p: UngatedPath; run: () => Promise<unknown> }[] = [];
    for (const p of usable) runs.push({ p, run: await wait(`(ix) preparing ${p.label}`, p.prep(cfg, rid, ctx)) });

    type Out = { p: UngatedPath; code: string; t0: number; t1: number; tr: Trace | undefined };
    let pending: Promise<Out>[] = [];
    let holdStart = 0;
    let releaseAt = 0;
    const { r } = await whileHeld(`(ix) hold ${bi + 1}`, cfg, async (hold) => {
      holdStart = hold.holdStart;
      logged.length = 0;
      pending = runs.map(({ p, run }) => {
        const t0 = Date.now();
        if (p.http) return run().then((code) => ({ p, code: String(code), t0, t1: Date.now(), tr: undefined as Trace | undefined }), (e) => ({ p, code: `threw ${describeError(e)}`, t0, t1: Date.now(), tr: undefined as Trace | undefined }));
        const tr = newTrace();
        return als.run(tr, () => codeOf({ label: p.label, run }, rid)).then((code) => { tr.done = true; return { p, code, t0, t1: Date.now(), tr: tr as Trace | undefined }; });
      });
      await sleep(Math.max(0, 20_000 - (Date.now() - holdStart)));
      commitSentAt = 0;
      watchCommit = true;
      releaseAt = Date.now();
      hold.release();
    });
    watchCommit = false;
    const outs = await wait(`(ix) hold ${bi + 1}: the held writes to finish after the reset`, Promise.all(pending));
    const heldMs = releaseAt - holdStart;
    check(`(ix) hold ${bi + 1}: the reset was held ${heldMs} ms (>= 20 s) and committed (COMMIT sent ${commitSentAt ? commitSentAt - releaseAt : "?"} ms after the release)`, (r as ResetResult).status === "done" && heldMs >= 20_000 && commitSentAt > 0, describeError(r));
    const LOCKISH = /^BEGIN|FOR\s+(UPDATE|NO KEY UPDATE|SHARE|KEY SHARE)|advisory/i;
    let serverRows: ServerStmt[] | null = null;
    if (outs.some((o) => o.p.http) && process.env.SQL_COUNTER_OUT) {
      try { serverRows = readFileSync(process.env.SQL_COUNTER_OUT, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as ServerStmt).filter((x) => x.w >= holdStart - 50); } catch { serverRows = null; }
    }
    for (const o of outs) {
      const codeOk = o.code !== "DEMO_RESETTING" && !o.code.startsWith("threw") && !/40P01|P2034/.test(o.code);
      if (o.tr) {
        const stmts = o.tr.stmts;
        const dml = stmts.filter((s) => s.dml);
        const lockish = stmts.filter((s) => LOCKISH.test(s.sql));
        const w = dml[0];
        const issued = w ? o.tr.t0Date + w.at : 0;
        const done = w ? issued + w.ms : 0;
        check(`(ix) ${o.p.label}: ${o.code}; ${stmts.length} statements, ${dml.length} data statement, ${lockish.length} lock/transaction statements; the write was issued ${w ? releaseAt - issued : "?"} ms before the release, waited ${w ? Math.round(w.ms) : "?"} ms and completed ${w ? Math.round(done - commitSentAt) : "?"} ms after the reset's COMMIT was sent`,
          codeOk && dml.length === 1 && lockish.length === 0 && issued > 0 && issued < releaseAt && done > commitSentAt, `${o.code} | ${stmts.map((s) => s.sql.slice(0, 50)).join(" | ")}`);
      } else {
        if (!serverRows) { check(`(ix) ${o.p.label}: server statement log available (SQL_COUNTER_OUT and the preload)`, false, "run through with-server with the preload, see the header"); continue; }
        // Since the throttle commit these actions pass the write hook (lib/staff.ts): its reset pre-check
        // answers DEMO_RESETTING at once while the reset holds its lock, so the single statement is never
        // issued (outside a reset the action completes as before; the core-level cases above keep the
        // "waits for the commit" proof of the statement itself).
        const mine = serverRows.filter((x) => o.p.http!.test(x.sql) && x.w >= o.t0 - 50 && x.w <= o.t1 + 50);
        check(`(ix) ${o.p.label}: ${o.code} in ${o.t1 - o.t0} ms during the held reset (the pre-check), ${mine.length} data statements in the server log`,
          o.code === "DEMO_RESETTING" && mine.length === 0 && o.t1 < releaseAt);
      }
    }
    if (serverRows) {
      const lockish = serverRows.filter((x) => x.w <= Math.max(...outs.map((o) => o.t1)) + 50 && LOCKISH.test(x.sql));
      check(`(ix) hold ${bi + 1}: the server issued no BEGIN / FOR ... / advisory statement during the hold (the HTTP paths take no other lock)`, lockish.length === 0, lockish.map((x) => x.sql).join(" | "));
    }
    await sleep(300);
    const dl = logged.filter((l) => /40P01|P2034/.test(l));
    const rep = await wait(`(ix) hold ${bi + 1}: the ledger check`, verifyInventory(prisma, { restaurantId: rid }));
    const coreOuts = outs.filter((o) => o.tr); // the cores bypass the hook: no gate, so never DEMO_RESETTING
    check(`(ix) hold ${bi + 1}: deadlocks ${dl.length}; the core-level ungated writes never DEMO_RESETTING (${coreOuts.filter((o) => o.code === "DEMO_RESETTING").length}); ledger ${rep.problems.length === 0 ? "ok" : "BAD"}; pinned afterwards ${await pinned()}`,
      dl.length === 0 && coreOuts.every((o) => o.code !== "DEMO_RESETTING") && rep.problems.length === 0 && (await pinned()) === 0, dl.join(" | "));
  }
}

// ---- Item 3 (REPORT ONLY): what a pg_locks pre-check would see and cost --------------------------------
// Reads (never acquires) the reset's advisory lock: lib/demo-seed.ts takes
// pg_try_advisory_xact_lock(hashtext('kadence:demo-reset:<slug>')); a bigint key is shown in pg_locks as
// classid = high 32 bits, objid = low 32 bits, objsubid = 1.
async function resetRunningProbe(slug: string): Promise<{ running: boolean; ms: number }> {
  const key = `kadence:demo-reset:${slug}`;
  const t0 = performance.now();
  const [row] = await prisma.$queryRaw<{ running: boolean }[]>`
    SELECT EXISTS (
      SELECT 1 FROM pg_locks
      WHERE locktype = 'advisory' AND granted AND mode = 'ExclusiveLock' AND objsubid = 1
        AND ((classid::bigint << 32) | objid::bigint) = hashtext(${key})::bigint
    ) AS running`;
  return { running: row.running, ms: performance.now() - t0 };
}

// Item 3 probe under load (REPORT ONLY): the pg_locks read in a tight loop, through the app's own client
// (lib/prisma.ts: the app's role, through the same pooler URL), while 5 resets start and finish one after
// another. Every reset must still acquire its advisory lock (status "done", never "already-running"):
// the read never takes the lock, so it can neither block nor be blocked by pg_try_advisory_xact_lock.
async function probeSection() {
  console.log("\n== Item 3 probe: pg_locks read in a tight loop while 5 resets start and finish (report only)");
  const cfg = newConfig();
  await seed(cfg);
  let stop = false;
  const reads: { running: boolean; ms: number }[] = [];
  const loop = (async () => { while (!stop) reads.push(await wait("the probe loop's pg_locks read", resetRunningProbe(cfg.slug))); })();
  loop.catch(() => {}); // awaited below
  const statuses: string[] = [];
  const durations: number[] = [];
  try {
    for (let i = 0; i < 5; i++) {
      const t = Date.now();
      const r = await waitReset(`item 3 probe: reset ${i + 1} of 5`, resetDemo({ config: cfg }));
      statuses.push(r.status);
      durations.push(Date.now() - t);
      await sleep(300);
    }
  } finally {
    stop = true;
  }
  await loop;
  const ms = reads.map((x) => x.ms).sort((a, b) => a - b);
  const q = (p: number) => Math.round(ms[Math.min(ms.length - 1, Math.floor(p * ms.length))]);
  const seen = reads.filter((x) => x.running).length;
  check(`item 3 probe: ${reads.length} reads during 5 resets (${durations.map((d) => `${d} ms`).join(", ")}): ${seen} saw the reset running, ${reads.length - seen} did not; read cost median ${q(0.5)} ms, p95 ${q(0.95)} ms, max ${q(1)} ms; every reset acquired its lock: ${statuses.join("/")}`,
    statuses.every((s) => s === "done") && seen > 0 && reads.length - seen > 0);
}

// Each section deletes its own demo and users, also when it fails; a failure stops the suite after that
// cleanup. A process killed from outside (verify's step timeout) runs no `finally`: then at most the current
// section's demo remains (scripts/find-test-leftovers.ts).
const ABORTED = Symbol("section failed");
async function cleanUp(name: string, own: string[], emails: string[]) {
  const where = { slug: { in: own } };
  const ids = (await wait(`${name}: the cleanup lookup`, prisma.restaurant.findMany({ where, select: { id: true } }))).map((x) => x.id);
  await wait(`${name}: the cleanup`, purgeTestData(prisma, { restaurantIds: ids, userEmails: emails }));
  return ids.length;
}
async function section(name: string, body: () => Promise<void>) {
  startStep(name);
  const from = { slugs: slugs.length, emails: userEmails.length };
  try {
    await body();
  } catch (error) {
    if (reportSuiteError(error)) failures++;
    throw ABORTED;
  } finally {
    const own = slugs.slice(from.slugs);
    if (own.length) {
      try {
        const n = await cleanUp(name, own, userEmails.slice(from.emails));
        console.log(`      cleanup of ${name}: ${n} restaurant(s) deleted, zero rows left`);
      } catch (error) {
        failures++;
        reportFailure(`cleanup error (${name})`, error);
      }
    }
  }
}

async function main() {
  // `--families iv,vi [--rounds 3]`: only those families' rounds (no retry tests, timing section or trial A).
  // The same through RC_FAMILIES / RC_ROUNDS (scripts/with-server.ts passes no extra arguments). "1b"
  // selects the timing section against a held reset.
  const fi = process.argv.indexOf("--families");
  const famArg = fi > 0 ? process.argv[fi + 1] : process.env.RC_FAMILIES;
  const only = famArg ? famArg.split(",").map((x) => `(${x.trim()})`) : null;
  const ri = process.argv.indexOf("--rounds");
  const rounds = ri > 0 ? Number(process.argv[ri + 1]) : Number(process.env.RC_ROUNDS ?? 3);
  try {
    if (!only) await section("0. deadlock retry", retryTests);
    if (!only || only.includes("(1b)")) await section("1b. held reset", timingSection);
    console.log(`\n== 1. A reset against each family of demo writes, ${rounds} rounds each${only ? ` (only ${only.join(" ")})` : ""}`);
    for (const [family, build] of Object.entries(FAMILIES)) {
      if (only && !only.some((p) => family.startsWith(`${p} `))) continue;
      if (family.startsWith("(v)") && !BASE) console.log(`(${family}: HTTP part skipped without BASE_URL; core reorders still run)`);
      await section(family, async () => {
        const cfg = newConfig();
        const rid = await seed(cfg);
        // 1c: the read-only lock sampler runs during round 1 of (vi) and (vii) (the ungated waits: since the
        // caps commit only (vii) has ungated writes; addTable is a capped, gated create).
        const sampled = family.startsWith("(vi)") || family.startsWith("(vii)");
        for (let n = 1; n <= rounds; n++) {
          let sampler: LockSampler | undefined;
          if (sampled && n === 1) { sampler = new LockSampler(); await sampler.open(); }
          try { await overlapRound(family, n, cfg, rid, build, sampler); } finally { await sampler?.close().catch((e) => reportFailure("lock sampler close", e)); }
        }
      });
    }
    if (!only || only.includes("(ix)")) await section("(ix) ungated writes", ungatedSection);
    if (!only || only.includes("(probe)")) await section("item 3 probe", probeSection);
    // RC_TRIAL_A=<n>: trial A n times also with a family filter (default: 5 times in the full run only).
    const trialRuns = process.env.RC_TRIAL_A ? Number(process.env.RC_TRIAL_A) : only ? 0 : 5;
    if (trialRuns > 0) {
      console.log(`\n== 2. Trial A again (a reset started 150 ms after 10 order starts), ${trialRuns} times`);
      await section("trial A", async () => {
        const cfg = newConfig();
        const rid = await seed(cfg);
        let total = 0;
        // Trial A keeps its original timing (the reset 150 ms AFTER the order starts: the shape that
        // deadlocked 3 of 3 before the gate); it is not an overlap round, so no overlap minimum.
        for (let n = 1; n <= trialRuns; n++) total += (await round("trial A", n, cfg, rid, await FAMILIES["(i) order starts"](cfg, rid), -150)).deadlocks;
        check(`trial A, ${trialRuns} runs: ${total} deadlocks in total (it deadlocked 3 of 3 before the gate)`, total === 0);
      });
    }
    // The connection-wait versus lock-wait split of every round, for the report (median RTT over the rounds).
    const rtts = roundLog.map((x) => x.rtt).sort((a, b) => a - b);
    if (rtts.length) console.log(`\n== Split summary: ${roundLog.length} rounds, median RTT ${rtts[Math.floor(rtts.length / 2)]} ms`);
    console.log(`== Downgraded rounds (failed only on timing (b)/(e), accounting held): ${downgrades.length ? `\n  ${downgrades.join("\n  ")}` : "none"}`);
    console.log(`== Accounting defects (c)/(d): ${accountingDefects.length ? `\n  ${accountingDefects.join("\n  ")}` : "none"}`);
  } catch (error) {
    if (error === ABORTED) console.log("(the remaining sections were skipped)");
    else if (reportSuiteError(error)) failures++;
  } finally {
    // A last sweep over everything this run created (each section already deleted its own).
    try {
      await cleanUp("final sweep", slugs, userEmails);
      const left = {
        restaurants: await wait("the final restaurant count", prisma.restaurant.count({ where: { slug: { in: slugs } } })),
        users: await wait("the final user count", prisma.user.count({ where: { email: { in: userEmails } } })),
      };
      check(`cleanup: zero rows left ${JSON.stringify(left)}`, left.restaurants === 0 && left.users === 0);
    } catch (error) {
      failures++;
      reportFailure("cleanup error", error);
    }
    await wait("the database disconnect", prisma.$disconnect()).catch((error) => { failures++; reportFailure("disconnect error", error); });
  }
  console.log(`\n${checks - failures} of ${checks} checks passed.`);
  const code = suiteExitCode(failures);
  if (code) process.exit(code);
}

main();
