/* eslint-disable @typescript-eslint/no-require-imports */
// TEST ONLY: loaded into the test server with NODE_OPTIONS=--require by scripts/test-board-recovery.ts's
// run command. While the file named in KADENCE_FAULT_FILE exists, every database query of that process
// fails like a timeout. No app code knows about this; nothing loads it in production.
const { existsSync } = require("node:fs");
const { createRequire } = require("node:module");
const { join } = require("node:path");

const flag = process.env.KADENCE_FAULT_FILE;
if (flag) {
  const { Client } = createRequire(join(__dirname, "..", "package.json"))("pg");
  const query = Client.prototype.query;
  Client.prototype.query = function (...args) {
    if (!existsSync(flag)) return query.apply(this, args);
    const error = Object.assign(new Error("simulated database timeout"), { code: "ETIMEDOUT" });
    const callback = args.at(-1);
    if (typeof callback !== "function") return Promise.reject(error);
    process.nextTick(callback, error);
    return undefined;
  };
}

// Says in the server log when opening a database connection was slow (no address is printed).
if (flag) {
  const { Client } = createRequire(join(__dirname, "..", "package.json"))("pg");
  const connect = Client.prototype.connect;
  Client.prototype.connect = function (callback) {
    const started = Date.now();
    const report = (failed) => {
      const ms = Date.now() - started;
      if (ms > 1000 || failed) console.log(`slow-connect ${ms} ms${failed ? " FAILED" : ""} at ${new Date().toISOString().slice(14, 23)}${existsSync(flag) ? " (during the simulated failure)" : ""}`);
    };
    if (typeof callback === "function") {
      return connect.call(this, (error, ...rest) => {
        report(!!error);
        callback(error, ...rest);
      });
    }
    return connect.call(this).then(
      (value) => (report(false), value),
      (error) => {
        report(true);
        throw error;
      },
    );
  };
}
