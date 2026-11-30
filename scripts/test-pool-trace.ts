// Offline unit check of the test tracer (scripts/pool-trace.ts): no database, no network, no secrets.
//   npx tsx scripts/test-pool-trace.ts
// A pool of ONE connection and several units of work at once: all but the first must queue, and pg-pool
// runs a queued checkout's callback from the RELEASER's async context. Every statement must still be
// recorded in the trace of the unit that asked for the connection: not in the releaser's, and not lost
// when the releaser's trace is already done (which is how test-reset-concurrency closes its traces).
// pool-trace MUST stay the first import (it patches pg).
import { als, newTrace, recordStatements, type Trace } from "./pool-trace";
import { Client, Pool, type PoolClient, type PoolConfig } from "pg";

let checks = 0;
let failures = 0;
function check(label: string, ok: boolean, detail = "") {
  checks++;
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${!ok && detail ? `  (${detail})` : ""}`);
}

// No database: a statement answers after a moment (callback or promise form), a connection at once. The
// stand-in goes on the prototype BEFORE recordStatements(), so the recorder wraps it like the real one.
type Loose = (...a: unknown[]) => unknown;
(Client.prototype as unknown as { query: Loose }).query = (...args: unknown[]) => {
  const last = args[args.length - 1];
  if (typeof last === "function") { setTimeout(() => (last as Loose)(null, { rows: [] }), 5); return undefined; }
  return new Promise((r) => setTimeout(() => r({ rows: [] }), 5));
};
recordStatements();
class OfflineClient extends Client {}
Object.assign(OfflineClient.prototype, {
  connect(cb: Loose) { process.nextTick(cb); },
  end(cb?: Loose) { cb?.(); return Promise.resolve(); },
  ref() {}, // there is no socket for the pool to keep the process alive with
  unref() {},
});

const NAMES = ["A", "B", "C", "D"];
const own = (t: Trace) => t.stmts.map((s) => s.sql).join(" + ") || "nothing";
/** Runs one unit of work per name at once, each in its own trace; `close` marks it done afterwards. */
async function units(work: (name: string) => Promise<unknown>, close = false) {
  const traces = NAMES.map((n) => newTrace(n));
  await Promise.all(NAMES.map((n, i) => als.run(traces[i], () => work(n)).then(() => { if (close) traces[i].done = true; })));
  return traces;
}

async function main() {
  const pool = new Pool({ max: 1, Client: OfflineClient } as unknown as PoolConfig);
  const ownOnly = (traces: Trace[], expected: (n: string) => string) => traces.every((t, i) => own(t) === expected(NAMES[i]));
  const shown = (traces: Trace[]) => traces.map((t, i) => `${NAMES[i]}: ${own(t)}`).join("; ");

  // pool.query: how Prisma sends a statement outside a transaction (the callback form of connect inside).
  const q = await units((n) => pool.query(`SELECT '${n}'`));
  check("queued pool.query: each trace records exactly its own statement", ownOnly(q, (n) => `SELECT '${n}'`), shown(q));
  check("...and one checkout each", q.every((t) => t.list.length === 1), q.map((t) => t.list.length).join(","));
  const closed = await units((n) => pool.query(`SELECT '${n}'`), true);
  check("queued pool.query, each trace closed as soon as its work ends: no statement lost", ownOnly(closed, (n) => `SELECT '${n}'`), shown(closed));

  const seen: string[] = [];
  await units((n) => new Promise<void>((done, fail) => {
    pool.connect((err, client, release) => {
      seen.push(`${n}:${als.getStore()?.owner}`);
      if (err || !client) return fail(err);
      release();
      done();
    });
  }));
  check(`a queued connect(callback) runs in the requester's context (${seen.join(" ")})`, seen.join(" ") === NAMES.map((n) => `${n}:${n}`).join(" "));

  // The promise form: how an interactive transaction takes its connection.
  const tx = await units(async (n) => {
    const c: PoolClient = await pool.connect();
    try { await c.query(`BEGIN '${n}'`); await c.query(`COMMIT '${n}'`); } finally { c.release(); }
  });
  check("queued connect() promise: each trace records its own transaction", ownOnly(tx, (n) => `BEGIN '${n}' + COMMIT '${n}'`), shown(tx));
  await pool.end();
}

main()
  .catch((e) => { failures++; console.log(`FAIL  unexpected error: ${(e as Error).name}: ${(e as Error).message.slice(0, 200)}`); })
  .finally(() => {
    console.log(`\n${checks - failures} of ${checks} checks passed.`);
    process.exitCode = failures > 0 ? 1 : 0;
  });
