// TEST TOOLING (never imported by the app): per-write tracing for scripts/test-reset-concurrency.ts.
// MUST be imported before anything that imports lib/prisma.ts: lib/prisma.ts calls
// attachDatabasePool(pool) (@vercel/functions), which copies pool.connect onto the instance when the pool
// is created, so a prototype patch installed later would never run. ES modules evaluate their imports in
// order, so `import "./pool-trace"` as the FIRST import patches pg before the pool exists.
//
// Every traced unit of work runs inside an AsyncLocalStorage context (`als.run(newTrace(owner), ...)`):
// a round's writes, the reset, the "wrote nothing" checks. The trace records:
//   - EACH pool checkout separately: request and grant time, whether it opened a new connection and how
//     long that took, and the pool's totalCount / idleCount / waitingCount at request and at grant
//     (promise and callback forms; pg-pool's own query() uses the callback form outside a transaction);
//   - each statement (start, duration, failed, data-changing), recorded by the test's query wrapper.
// A query Prisma merged across calls is credited to every trace that waited on it (traceMergedQueries).
// While `poolTimeline.on` is set, the pool's state is also sampled every 25 ms and at every request,
// grant and release, with the OWNER of every connection held at that moment (from the traces).
import { AsyncLocalStorage, AsyncResource } from "node:async_hooks";
import { Client, Pool } from "pg";

export type Stmt = { sql: string; at: number; ms: number; err: boolean; dml: boolean; lock?: boolean; code?: string };
export type PoolStat = { total: number; idle: number; waiting: number };
export type Checkout = { req: number; grant: number; newConn: boolean; newConnMs: number; atReq: PoolStat; atGrant: PoolStat };
export type Trace = {
  owner: string; t0: number; t0Date: number; checkoutMs: number; checkouts: number; newConnMs: number; newConns: number;
  done: boolean; stmts: Stmt[]; list: Checkout[]; pendingNew: { ms: number } | null;
  mergedMs: number; // time of merged queries this unit waited on, recorded in another unit's trace
};
export const als = new AsyncLocalStorage<Trace>();
export const newTrace = (owner = "write"): Trace => ({ owner, t0: performance.now(), t0Date: Date.now(), checkoutMs: 0, checkouts: 0, newConnMs: 0, newConns: 0, done: false, stmts: [], list: [], pendingNew: null, mergedMs: 0 });

type PgPool = { totalCount: number; idleCount: number; waitingCount: number; options: { max?: number }; on: (ev: string, f: (...a: unknown[]) => void) => void };
let thePool: PgPool | null = null;
const holders = new Map<object, string>(); // client -> owner of the checkout holding it
export const poolMax = () => thePool?.options.max ?? 10;
const stat = (): PoolStat => ({ total: thePool?.totalCount ?? -1, idle: thePool?.idleCount ?? -1, waiting: thePool?.waitingCount ?? -1 });
export type Sample = PoolStat & { t: number; owners: string[] };
export const poolTimeline = {
  on: false,
  samples: [] as Sample[],
  timer: null as ReturnType<typeof setInterval> | null,
  start() { this.samples = []; this.on = true; this.timer = setInterval(() => sample(), 25); sample(); },
  stop() { this.on = false; if (this.timer) clearInterval(this.timer); this.timer = null; },
};
function sample() {
  if (!poolTimeline.on || !thePool) return;
  poolTimeline.samples.push({ t: performance.now(), ...stat(), owners: [...holders.values()] });
}

const poolProto = Pool.prototype as unknown as { connect: (...a: unknown[]) => unknown };
const origPoolConnect = poolProto.connect;
poolProto.connect = function (this: PgPool, ...args: unknown[]) {
  if (!thePool) {
    thePool = this; // eslint-disable-line @typescript-eslint/no-this-alias -- test tooling: the app's pool, to read its counts
    this.on("release", (...a: unknown[]) => { holders.delete(a[1] as object); sample(); });
    this.on("remove", (...a: unknown[]) => { holders.delete(a[0] as object); sample(); });
  }
  const tr = als.getStore();
  const owner = tr && !tr.done ? tr.owner : "untraced";
  const req = performance.now();
  const atReq = stat();
  if (tr && !tr.done) tr.pendingNew = null;
  sample();
  const granted = (client: unknown) => {
    if (client && typeof client === "object") holders.set(client, owner);
    if (tr && !tr.done) {
      const grant = performance.now();
      const nc = tr.pendingNew;
      tr.list.push({ req, grant, newConn: !!nc, newConnMs: nc?.ms ?? 0, atReq, atGrant: stat() });
      tr.checkoutMs += grant - req;
      tr.checkouts++;
      tr.pendingNew = null;
    }
    sample();
  };
  const cb = args[0];
  if (typeof cb === "function") {
    // Bound to the REQUESTER's async context: pg-pool runs a queued checkout's callback from the
    // releaser's, so the statements issued inside it would be recorded in another unit's trace, or in
    // none (scripts/test-pool-trace.ts).
    args[0] = AsyncResource.bind((err: unknown, client: unknown, ...rest: unknown[]) => { granted(err ? null : client); (cb as (...x: unknown[]) => void)(err, client, ...rest); });
    return origPoolConnect.apply(this, args);
  }
  return (origPoolConnect.apply(this, args) as Promise<unknown>).then((c) => { granted(c); return c; }, (e) => { granted(null); throw e; });
};

// ---- Queries merged by Prisma ----------------------------------------------------------------------
// Prisma's data loader runs the findUnique calls of one tick that share a model, argument and selection
// SHAPE as ONE query, and dispatches every queued query from the async context of the tick's FIRST request.
// Untreated, the merged statement and its checkout land in one trace and every other caller's wait looks
// like time spent nowhere; a query of another shape can land in a foreign trace too.
type Loader = {
  request: (p: object) => Promise<unknown>;
  options: { singleLoader: (p: object) => Promise<unknown>; batchLoader: (ps: object[]) => Promise<unknown> };
};
const spent = (t: Trace) => t.checkoutMs + t.stmts.reduce((a, s) => a + s.ms, 0);
/** Moves what `from` recorded into `into`. */
function adopt(into: Trace, from: Trace) {
  into.stmts.push(...from.stmts.map((s) => ({ ...s, at: s.at + from.t0 - into.t0 })));
  into.list.push(...from.list);
  into.checkoutMs += from.checkoutMs;
  into.checkouts += from.checkouts;
  into.newConnMs += from.newConnMs;
  into.newConns += from.newConns;
}
/**
 * Opt-in, once per client: a merged query is recorded in the trace of its first traced caller, and its time
 * (checkouts + statements) is credited to every other trace that waited on it (`mergedMs`); a query that was
 * not merged is recorded in its own caller's trace. Uses Prisma internals (7.10.1:
 * client._requestHandler.dataloader) and throws when they are gone.
 */
export function traceMergedQueries(client: object) {
  const loader = (client as { _requestHandler?: { dataloader?: Loader } })._requestHandler?.dataloader;
  if (!loader?.request || !loader.options?.singleLoader || !loader.options.batchLoader) throw new Error("pool-trace: Prisma's data loader not found (changed by an upgrade?)");
  const callers = new WeakMap<object, Trace>();
  const { request } = loader;
  const { singleLoader, batchLoader } = loader.options;
  loader.request = (p) => {
    const tr = als.getStore();
    if (tr && !tr.done) callers.set(p, tr);
    return request.call(loader, p);
  };
  loader.options.singleLoader = (p) => {
    const tr = callers.get(p);
    return tr ? als.run(tr, () => singleLoader(p)) : als.exit(() => singleLoader(p));
  };
  loader.options.batchLoader = (ps) => {
    const waiting = ps.map((p) => callers.get(p));
    const first = waiting.find((t) => t && !t.done);
    if (!first) return als.exit(() => batchLoader(ps));
    const shared = newTrace(first.owner);
    // Settled before the loader answers any caller.
    return als.run(shared, () => batchLoader(ps)).finally(() => {
      shared.done = true;
      adopt(first, shared);
      for (const t of new Set(waiting)) if (t && t !== first && !t.done) t.mergedMs += spent(shared);
    });
  };
}

/**
 * Opt-in statement recorder (scripts/test-growth-caps.ts; test-reset-concurrency has its own, with extra
 * timing hooks): every statement issued inside a trace is recorded (start, duration, failed,
 * data-changing), promise and callback forms. Call once, before the first traced statement.
 */
let recording = false;
export function recordStatements() {
  if (recording) return;
  recording = true;
  const DML = /\bINSERT\s+INTO\b|\bUPDATE\s+"|\bDELETE\s+FROM\b/i;
  const orig = Client.prototype.query as unknown as (...a: unknown[]) => unknown;
  (Client.prototype as unknown as { query: (...a: unknown[]) => unknown }).query = function (this: unknown, ...args: unknown[]) {
    const tr = als.getStore();
    if (!tr || tr.done) return orig.apply(this, args);
    const c = args[0] as string | { text?: string };
    const full = String(typeof c === "string" ? c : c?.text ?? "").replace(/\s+/g, " ");
    const t0 = performance.now();
    const rec = (err: boolean) => { if (!tr.done) tr.stmts.push({ sql: full.slice(0, 120), at: t0 - tr.t0, ms: performance.now() - t0, err, dml: DML.test(full) }); };
    const last = args[args.length - 1];
    if (typeof last === "function") {
      args[args.length - 1] = (e: unknown, r: unknown) => { rec(!!e); (last as (a: unknown, b: unknown) => void)(e, r); };
      return orig.apply(this, args);
    }
    const r = orig.apply(this, args);
    if (r && typeof (r as Promise<unknown>).then === "function") (r as Promise<unknown>).then(() => rec(false), () => rec(true));
    return r;
  };
}

const clientProto = Client.prototype as unknown as { connect: (...a: unknown[]) => unknown };
const origClientConnect = clientProto.connect;
clientProto.connect = function (this: unknown, ...args: unknown[]) {
  const tr = als.getStore();
  if (tr && !tr.done && typeof args[0] === "function") {
    const s = performance.now();
    const cb = args[0] as (e: unknown) => void;
    args[0] = (e: unknown) => {
      const ms = performance.now() - s;
      tr.newConnMs += ms;
      tr.newConns++;
      tr.pendingNew = { ms };
      cb(e);
    };
  }
  return origClientConnect.apply(this, args);
};
