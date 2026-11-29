/* eslint-disable @typescript-eslint/no-require-imports -- a CommonJS preload loaded with node --require */
// TEST TOOLING (never loaded by the app): a Node preload that records every pg statement of the process
// it is loaded into, one JSON line per statement, to the file named by SQL_COUNTER_OUT. Loaded only
// through NODE_OPTIONS for the server started by scripts/with-server.ts (scripts/test-gate-statements.ts,
// scripts/test-reset-concurrency.ts). Records a normalized statement prefix (literals and parameters
// removed), a client number, the start time, the duration and whether it failed; never values or user
// data. A line is written when the statement completes (per connection, statements stay in order).
const fs = require("fs");
const path = require("path");
const OUT = process.env.SQL_COUNTER_OUT;
if (OUT) {
  const pg = require(path.join(process.cwd(), "node_modules", "pg"));
  const ids = new WeakMap();
  let next = 1;
  const norm = (t) => String(t ?? "").replace(/\s+/g, " ").replace(/'(?:[^']|'')*'/g, "'?'").replace(/\$\d+/g, "$?").trim().slice(0, 80);
  const orig = pg.Client.prototype.query;
  pg.Client.prototype.query = function (config, ...rest) {
    if (!ids.has(this)) ids.set(this, next++);
    const text = typeof config === "string" ? config : config && config.text;
    const line = { c: ids.get(this), w: Date.now(), sql: norm(text) };
    const write = (failed) => {
      try { fs.appendFileSync(OUT, JSON.stringify({ ...line, d: Date.now() - line.w, e: failed }) + "\n"); } catch { /* ignore */ }
    };
    // pg-pool's own query() (statements outside a transaction) uses the CALLBACK form: time it too.
    const last = rest[rest.length - 1];
    if (typeof last === "function") {
      rest[rest.length - 1] = (err, res) => { write(!!err); last(err, res); };
      return orig.call(this, config, ...rest);
    }
    const r = orig.call(this, config, ...rest);
    if (r && typeof r.then === "function") r.then(() => write(false), () => write(true));
    else write(false);
    return r;
  };
}
