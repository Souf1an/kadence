// One command that runs every check and test suite, one at a time.
//   npm run verify                        everything (long: several heavy suites with 5 minute rests)
//   npm run verify -- --list              print the plan, run nothing
//   npm run verify -- --only smoke,tsc    only those steps (same rules; a server step needs a build)
// Rules:
// - Node 24, ports 3000 and 3100 free, and no variable of .env overridden in the shell (so a production
//   connection string left in the terminal can never receive the test suites).
// - Database health gate first (10 SELECT 1 on DATABASE_URL and on DIRECT_URL, 5 s each, median at most
//   300 ms): if it fails, nothing runs.
// - Before each HEAVY suite the gate again (on failure: wait 10 minutes, retry once, then stop), and a
//   5 minute rest after it (the free database slows down after heavy suites).
// - A connection-class failure (ENVIRONMENT) is retried once behind the gate; a second one stops the run.
// - Any other failure is recorded and the run continues (a failed build skips the server suites).
// - Full output of each step: verify-logs/<step>.log. One line per step is printed and saved to
//   verify-logs/summary.txt. Exit code: 0 all passed, 1 something failed, 2 stopped before the end.
// The suites create throwaway data and clean it up; test-demo resets the DEV demo restaurant, and
// test-session-cleanup deletes long-expired sessions (global by design). Nothing here migrates, seeds or
// deletes leftovers.
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { closeSync, copyFileSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { dirname, join } from "node:path";
import { parse } from "dotenv";
import { Client } from "pg";
import { DEMO_CONFIG } from "../lib/demo-config";
import { PG_SESSION_OPTIONS } from "../lib/db-session";

const ROOT = process.cwd();
const LOGS = "verify-logs";
const MINUTE = 60_000;
const STEP_TIMEOUT = 45 * MINUTE;
const GATE_MEDIAN_MS = 300;
const ENVIRONMENT_EXIT = 75; // scripts/test-report.ts

export type Step = {
  name: string;
  script?: string; // scripts/<script>.ts, for the coverage check
  args: string[]; // arguments of the node process
  env?: Record<string, string>;
  online?: boolean; // reaches the database or the network: may fail for the ENVIRONMENT
  harness?: boolean; // classifies its own connection failures (exit 75, scripts/test-report.ts)
  heavy?: boolean;
  server?: boolean; // needs the production build
  build?: boolean;
  counted?: boolean; // the server logs its statements to SQL_COUNTER_OUT
  judge?: (output: string) => string | null; // a reason to FAIL despite exit 0
  timeoutMinutes?: number; // this step's own limit instead of STEP_TIMEOUT
};
export type Attempt = { code: number; output: string; seconds: number };
export type Status = "PASS" | "FAIL" | "ENVIRONMENT" | "SKIPPED" | "NOT RUN";
export type Result = { name: string; status: Status; detail: string; seconds: number };
export type Deps = {
  exec: (step: Step) => Promise<Attempt>;
  gate: () => Promise<boolean>;
  sleep: (ms: number, why: string) => Promise<void>;
  keepFirstLog: (step: Step) => void;
  report: (result: Result) => void;
  note: (text: string) => void;
};

// ---- The plan -----------------------------------------------------------------------------------------
const mod = (path: string) => join(ROOT, "node_modules", path);
const TSX = mod("tsx/dist/cli.mjs");
const NPM = process.env.npm_execpath ?? join(dirname(process.execPath), "node_modules", "npm", "bin", "npm-cli.js");
const file = (script: string) => `scripts/${script}.ts`;
const cron = { CRON_SECRET: randomBytes(24).toString("base64url") }; // one random value per run, never printed

type Extra = Partial<Step> & { serverEnv?: string[] };
/** No database, no network. */
const offline = (script: string): Step => ({ name: script, script, args: [TSX, file(script)] });
/** A script against the database, without a server. */
const db = (script: string, extra: Extra = {}): Step => ({ name: script, script, args: [TSX, "--env-file=.env", file(script)], online: true, ...extra });
/** A script against a local production server (scripts/with-server.ts). */
function server(script: string, { serverEnv = [], ...extra }: Extra = {}): Step {
  const flags = serverEnv.flatMap((pair) => ["--server-env", pair]);
  return { name: script, script, args: [TSX, file("with-server"), ...flags, file(script)], online: true, server: true, ...extra };
}
const counted = (script: string, extra: Extra = {}) => server(script, { serverEnv: [`NODE_OPTIONS=--require ./scripts/sql-counter-preload.cjs`], counted: true, ...extra });
const npm = (name: string, args: string[], extra: Partial<Step> = {}): Step => ({ name, args: [NPM, ...args], ...extra });
const npmCheck = (script: string, extra: Partial<Step> = {}): Step => npm(script.replace(":", "-"), ["run", "-s", script], { script: script.replace(":", "-"), ...extra });

function leftoversFound(output: string): string | null {
  const found = [...output.matchAll(/^throwaway test (restaurants|users): ([1-9]\d*)/gm)].map((m) => `${m[2]} ${m[1]}`);
  if (!/^throwaway test restaurants: \d/m.test(output)) return "no leftover report in the output";
  return found.length ? `leftovers: ${found.join(", ")} (report only; --delete removes them)` : null;
}

export const PLAN: Step[] = [
  // Static
  { name: "tsc", args: [mod("typescript/bin/tsc"), "--noEmit", "-p", "."] },
  { name: "eslint", args: [mod("eslint/bin/eslint.js"), "."] },
  npmCheck("check:messages"),
  npmCheck("check:contrast"),
  npmCheck("check:styles"),
  npmCheck("check:links"),
  { name: "check-env", script: "check-env", args: [TSX, "--env-file=.env", file("check-env"), "--allow-local"] },
  npm("npm-audit", ["audit"], { online: true }),
  npm("npm-audit-prod", ["audit", "--omit=dev"], { online: true }),
  // Unit
  offline("test-pool-trace"),
  offline("test-order-announcer"),
  offline("test-refresh-throttle"),
  // Private kitchen channel: the token and the browser-side controller.
  offline("test-realtime-token"),
  offline("test-prod-scripts"),
  offline("test-live-channel"),
  // Sales motion step 2: dish keys, motion CSS rules, markup keys (no database, no browser).
  offline("test-stats-motion"),
  offline("test-stats-roll"),
  // Database, no server
  npmCheck("check:tz", { online: true }),
  db("test-format"),
  db("test-pool-disposal"),
  db("test-tx-idle"),
  db("test-tx-options"),
  db("test-password-core"),
  db("test-prisma-guard"),
  db("test-gate-timeout"),
  db("test-order-limits"),
  db("test-order-retry"),
  db("test-status-changed-at"),
  db("test-tables"),
  db("test-authz-matrix"),
  db("test-dish-photos"),
  db("test-prod-week1"),
  // Real Supabase Realtime (dev): needs the signing key imported there (about 4 minutes).
  db("test-realtime-private", { timeoutMinutes: 10 }),
  // Production build, then the server suites
  npm("build", ["run", "build"], { build: true, server: false }),
  server("test-theme"),
  server("test-action-post-guard"),
  server("test-menu-crud"),
  // No Blob credential on the server: zero Blob operations (the browser answers the photo URLs itself).
  server("test-photo-ui"),
  server("test-invitations"),
  server("test-member-removal"),
  server("test-member-removal-browser"),
  // Who gets a channel token, with the signing key and without it (no Supabase Realtime is contacted).
  server("test-realtime-route"),
  server("test-realtime-route", { name: "test-realtime-route-no-key", serverEnv: ["SUPABASE_JWT_PRIVATE_KEY="] }),
  // The kitchen board in headless Edge: live orders, refresh fallback, lost network, sleep (about 4 minutes each).
  server("test-realtime-browser", { timeoutMinutes: 14 }),
  server("test-realtime-browser", { name: "test-realtime-browser-no-key", serverEnv: ["SUPABASE_JWT_PRIVATE_KEY="], timeoutMinutes: 14 }),
  // The board through SIMULATED database failures (scripts/fault-preload.cjs in the test server only).
  server("test-board-recovery", { serverEnv: ["NODE_OPTIONS=--require ./scripts/fault-preload.cjs", "KADENCE_FAULT_FILE=.next/kadence-fault"], timeoutMinutes: 14 }),
  // Sign-in and invitation pages (auth slice 4): safeNext, labels/autocomplete, the generic error, the sign-in limit.
  server("test-auth-pages"),
  // Headless Edge on the built sign-in page: Show/Hide, loading, the countdown, solid glass, Arabic layout.
  server("test-auth-browser"),
  server("test-reorder"),
  server("test-options"),
  server("test-inventory"),
  server("test-stats"),
  // Headless Edge on the Sales page: nothing animates on first load, a range change moves things with transform/opacity only.
  server("test-stats-motion-browser"),
  server("test-stats-roll-browser"),
  // Sales range picker on a slowed network: instant pill, dim, last click wins, Back/Forward, keyboard, RTL, 390 px.
  server("test-stats-range-browser"),
  // Top dishes gliding to their new rank: no motion on load or unchanged order, mid-glide changes, reduced motion, RTL.
  server("test-stats-flip-browser"),
  // Both Sales charts: no vertical overflow or scrollbar (at rest and on every frame of a range change), 1920/1280/390 px, LTR and RTL.
  server("test-stats-overflow-browser"),
  // Dashboard links carry the language: one click = one request, no redirect; old addresses and QR URLs unchanged.
  server("test-nav-links-browser"),
  server("test-demo-freshen"),
  server("test-order-status"),
  server("test-customer-ui"),
  // Ordering and tracking with simulated network failures, headless Edge.
  server("test-order-resilience-browser"),
  server("test-rate-limit-cleanup", { env: cron }),
  server("test-session-cleanup", { env: cron }),
  counted("test-gate-statements"),
  counted("test-growth-caps", { harness: true }),
  // Heavy
  server("test-recipes", { heavy: true }),
  server("test-costs", { heavy: true }),
  server("test-demo", { heavy: true, harness: true, env: cron }), // also resets the dev demo restaurant
  server("test-demo-browser", { heavy: true, harness: true }),
  counted("test-demo-throttle", { heavy: true, harness: true }),
  // 75 minutes: full runs took 42 to over 45 minutes (Nov 30 and Dec 1, 2026).
  counted("test-reset-concurrency", { heavy: true, harness: true, timeoutMinutes: 75 }),
  // After the demo has been reset
  server("test-landing"),
  server("test-landing", { name: "test-landing-unavailable", serverEnv: ["DEMO_PASSWORD=short"] }),
  // Headless Edge on the built landing (glass, hero ticket, language menu, header widths, contact form). It never
  // signs in or writes; online only because the server it starts reads .env.
  server("test-landing-browser"),
  // Web Analytics: the allowlist and who imports it, then a browser on the normal build (nothing may load).
  offline("test-analytics"),
  server("test-analytics-browser"),
  // Privacy page and its links: 3 languages, phone widths, no analytics, basket and order tracking kept.
  server("test-privacy-browser"),
  server("probe-http", { env: { PROBE_EXPECT: "after" } }),
  server("probe-action-hang"),
  // No RESTAURANT_NAME: the demo's name is part of a translation string sent with every page (Landing's
  // demoKicker), so the "no board for an anonymous visitor" check would fail on that text.
  server("smoke", { env: { SLUG: DEMO_CONFIG.slug, TABLE_CODE: DEMO_CONFIG.table1Code } }),
  npmCheck("check:inventory", { online: true }),
  npmCheck("check:demo", { online: true }),
  npmCheck("check:db-size", { online: true }),
  db("find-test-leftovers", { name: "leftovers", judge: leftoversFound }),
];

// Files that look like suites and are not run, each for a reason. Any other unlisted one stops the run.
const NOT_SUITES: Record<string, string> = {
  "test-db": "creates a restaurant; not a test",
  "test-report": "shared helper",
  "test-cleanup": "shared helper",
  "test-ips": "shared helper",
  "browser-page": "shared helper",
  "fault-preload": "test-only preload for test-board-recovery",
  "make-realtime-key": "writes a key into an env file; not a test",
  "check-realtime-outside": "by hand only: what a stranger can reach (PROD-RUNBOOK); read-only",
  "test-waves": "shared helper",
  "test-blob-live": "by hand only: real dev Blob store operations (owner, Dec 7: spare the monthly quota)",
  "check-prod-week1": "by hand only: production first-week command (read-only; run against dev by test-prod-week1)",
  "check-photo-orphans": "by hand only (npm run check:photos): one Blob listing per run; production logs it daily",
};
export function unlisted(): string[] {
  const planned = new Set(PLAN.map((s) => s.script));
  return readdirSync(join(ROOT, "scripts"))
    .filter((f) => /^((test|check|probe)-[a-z0-9-]+|smoke|find-test-leftovers)\.ts$/.test(f))
    .map((f) => f.slice(0, -3))
    .filter((f) => !planned.has(f) && !NOT_SUITES[f]);
}

// ---- The rules (no process, database or clock of their own) --------------------------------------------
const CONNECTION = /Server has closed the connection|Can't reach database server|Connection terminated unexpectedly|\b(P1001|P1017|ECONNRESET|ETIMEDOUT|57P01)\b/;
const SUMMARY_LINE = /checks? passed|checks? failed|check\(s\) failed|passed, |vulnerabilit|^PASS |^FAIL /;

export function classify(step: Step, attempt: Attempt): { status: "PASS" | "FAIL" | "ENVIRONMENT"; detail: string } {
  const lines = attempt.output.split(/\r?\n/);
  const last = lines.filter((l) => SUMMARY_LINE.test(l)).pop()?.trim().slice(0, 90) ?? "";
  if (attempt.code === 0) {
    const reason = step.judge?.(attempt.output) ?? null;
    return reason ? { status: "FAIL", detail: reason } : { status: "PASS", detail: last };
  }
  const detail = `exit ${attempt.code}${last ? `: ${last}` : ""}`;
  const environment = step.harness ? attempt.code === ENVIRONMENT_EXIT : !!step.online && CONNECTION.test(attempt.output);
  return { status: environment ? "ENVIRONMENT" : "FAIL", detail };
}

export async function runPlan(steps: Step[], deps: Deps): Promise<{ results: Result[]; stopped: string | null }> {
  const results: Result[] = [];
  let stopped: string | null = null;
  let buildFailed = false;
  const add = (name: string, status: Status, detail: string, seconds = 0) => {
    const result = { name, status, detail, seconds };
    results.push(result);
    deps.report(result);
  };
  const gated = async () => {
    if (await deps.gate()) return true;
    deps.note("health gate failed: waiting 10 minutes for one retry");
    await deps.sleep(10 * MINUTE, "before the gate retry");
    return deps.gate();
  };
  for (const [i, step] of steps.entries()) {
    if (stopped) { add(step.name, "NOT RUN", "the run stopped"); continue; }
    if (step.server && buildFailed) { add(step.name, "SKIPPED", "the build failed"); continue; }
    if (step.heavy && !(await gated())) {
      stopped = `the health gate failed twice before ${step.name}`;
      add(step.name, "NOT RUN", stopped);
      continue;
    }
    let attempt = await deps.exec(step);
    let verdict = classify(step, attempt);
    let seconds = attempt.seconds;
    let retried = false;
    if (verdict.status === "ENVIRONMENT") {
      deps.note(`${step.name}: connection-class failure (${verdict.detail}); one retry behind the health gate`);
      if (step.heavy) await deps.sleep(5 * MINUTE, `rest before retrying ${step.name}`);
      if (!(await gated())) {
        stopped = `the health gate failed twice after a connection-class failure in ${step.name}`;
        add(step.name, "ENVIRONMENT", verdict.detail, seconds);
        continue;
      }
      deps.keepFirstLog(step);
      attempt = await deps.exec(step);
      verdict = classify(step, attempt);
      seconds += attempt.seconds;
      retried = true;
      if (verdict.status === "ENVIRONMENT") stopped = `a second connection-class failure in ${step.name}`;
    }
    add(step.name, verdict.status, `${verdict.detail}${retried ? " (after one retry)" : ""}`, seconds);
    if (step.build && verdict.status !== "PASS") buildFailed = true;
    if (step.heavy && !stopped && i < steps.length - 1) await deps.sleep(5 * MINUTE, `rest after ${step.name}`);
  }
  return { results, stopped };
}

// ---- The real process, database and clock ---------------------------------------------------------------
const median = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b); return Math.round((s[Math.floor((s.length - 1) / 2)] + s[Math.ceil((s.length - 1) / 2)]) / 2); };
const within = <T>(p: Promise<T>, ms: number) => Promise.race([p, new Promise<never>((_, reject) => setTimeout(() => reject(Object.assign(new Error("timeout"), { code: "TIMEOUT" })), ms).unref())]);

/** 10 sequential SELECT 1 on one URL. Prints timings and error codes only, never URLs or hosts. */
async function gateOne(name: string, url: string | undefined): Promise<{ ok: boolean; line: string }> {
  const times: number[] = [];
  let failure = url ? "" : "not set";
  const client = url ? new Client({ connectionString: url, options: PG_SESSION_OPTIONS, connectionTimeoutMillis: 5_000 }) : null;
  client?.on("error", () => {});
  try {
    if (client) {
      await within(client.connect(), 5_000);
      for (let i = 0; i < 10; i++) {
        const t = performance.now();
        await within(client.query("SELECT 1"), 5_000);
        times.push(performance.now() - t);
      }
    }
  } catch (e) {
    failure = String((e as { code?: string }).code ?? (e as Error).name);
  }
  client?.end().catch(() => {});
  const ok = !failure && times.length === 10 && median(times) <= GATE_MEDIAN_MS;
  return { ok, line: `gate ${ok ? "PASS" : "FAIL"} ${name}: ${times.length}/10${times.length ? `, median ${median(times)} ms` : ""}${failure ? `, ${failure}` : ""}` };
}

const portInUse = (port: number) => new Promise<boolean>((resolve) => {
  const socket = connect({ port, host: "127.0.0.1" });
  socket.setTimeout(1_000);
  socket.once("connect", () => { socket.destroy(); resolve(true); });
  socket.once("timeout", () => { socket.destroy(); resolve(false); });
  socket.once("error", () => resolve(false));
});

// Switches of single suites: a value left in the shell must not change what a full run does.
const SWITCHES = ["RC_FAMILIES", "RC_ROUNDS", "RC_TRIAL_A", "PROBE_SCENARIO", "PROBE_EXPECT", "AUTHZ_CRASH_AFTER_SETUP", "TEST_FORCE_FAILURE", "SQL_COUNTER_OUT", "BASE_URL", "SERVER_LOG", "WITH_SERVER_ENV_NAMES", "SLUG", "TABLE_CODE", "RESTAURANT_NAME", "RECIPE_PROBE", "CHECK_DB_SIZE_WARN_MB", "CHECK_DB_SIZE_FAIL_MB"];

let child: ChildProcess | null = null;
function killChild() {
  if (!child?.pid || child.exitCode !== null) return;
  if (process.platform === "win32") spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore" });
  else child.kill("SIGKILL");
}
const logOf = (step: Step) => join(LOGS, `${step.name}.log`);

function exec(step: Step): Promise<Attempt> {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const name of SWITCHES) delete env[name];
  Object.assign(env, step.env);
  if (step.counted) {
    env.SQL_COUNTER_OUT = join(ROOT, LOGS, `${step.name}.jsonl`);
    rmSync(env.SQL_COUNTER_OUT, { force: true });
  }
  const fd = openSync(logOf(step), "w");
  const started = Date.now();
  return new Promise((resolve) => {
    let timedOut = false;
    let settled = false;
    const limit = step.timeoutMinutes ? step.timeoutMinutes * MINUTE : STEP_TIMEOUT;
    const done = (code: number) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      closeSync(fd);
      child = null;
      const output = readFileSync(logOf(step), "utf8");
      resolve({ code: timedOut ? 124 : code, output: timedOut ? `${output}\nFAIL  stopped after ${limit / MINUTE} minutes` : output, seconds: Math.round((Date.now() - started) / 1000) });
    };
    const timer = setTimeout(() => { timedOut = true; killChild(); }, limit);
    child = spawn(process.execPath, step.args, { cwd: ROOT, env, stdio: ["ignore", fd, fd] });
    child.once("exit", (code) => done(code ?? 1));
    child.once("error", () => done(1));
  });
}

function stop(message: string): never {
  console.error(`STOP  ${message}`);
  process.exit(2);
}

async function main() {
  const args = process.argv.slice(2);
  const list = args.includes("--list");
  const onlyAt = args.indexOf("--only");
  const only = onlyAt >= 0 ? (args[onlyAt + 1] ?? "").split(",").map((x) => x.trim()).filter(Boolean) : null;
  const unknownArgs = args.filter((a, i) => a !== "--list" && a !== "--only" && !(onlyAt >= 0 && i === onlyAt + 1));
  if (unknownArgs.length || (only && !only.length)) stop("usage: npm run verify [-- --list | -- --only step,step]");
  const missing = unlisted();
  if (missing.length) stop(`not in the plan (add them to scripts/verify-all.ts): ${missing.join(", ")}`);
  const unknown = (only ?? []).filter((n) => !PLAN.some((s) => s.name === n));
  if (unknown.length) stop(`no such step: ${unknown.join(", ")} (see --list)`);
  const steps = only ? PLAN.filter((s) => only.includes(s.name)) : PLAN;
  if (list) {
    for (const s of steps) console.log(`${s.name}${s.heavy ? "  [heavy]" : ""}${s.server ? "  [server]" : ""}`);
    console.log(`${steps.length} steps`);
    return;
  }

  if (!process.versions.node.startsWith("24.")) stop(`Node 24 is required, this is ${process.versions.node}`);
  if (!existsSync(".env")) stop("no .env in the current directory (run from the repository root)");
  const dotenv = parse(readFileSync(".env"));
  const overridden = Object.keys(dotenv).filter((k) => process.env[k] !== undefined && process.env[k] !== dotenv[k]);
  if (overridden.length || process.env.DOTENV_CONFIG_PATH || process.env.NODE_ENV === "production") {
    stop(`the shell overrides .env (${[...overridden, ...(process.env.DOTENV_CONFIG_PATH ? ["DOTENV_CONFIG_PATH"] : []), ...(process.env.NODE_ENV === "production" ? ["NODE_ENV=production"] : [])].join(", ")}): open a new terminal`);
  }
  for (const port of [3000, 3100]) if (await portInUse(port)) stop(`port ${port} is in use: stop that process first (this script does not touch it)`);

  mkdirSync(LOGS, { recursive: true });
  for (const f of readdirSync(LOGS)) if (/\.(log|jsonl)$|^summary\.txt$/.test(f)) rmSync(join(LOGS, f), { force: true });
  const git = (...a: string[]) => spawnSync("git", a, { encoding: "utf8" }).stdout?.trim() ?? "";
  const started = Date.now();
  const lines = [`verify: ${new Date().toISOString()}, commit ${git("rev-parse", "--short", "HEAD")}${git("status", "--porcelain") ? " + uncommitted changes" : ""}, Node ${process.versions.node}, ${steps.length} of ${PLAN.length} steps`];
  const write = (line: string) => {
    console.log(line);
    lines.push(line);
    writeFileSync(join(LOGS, "summary.txt"), `${lines.join("\n")}\n`);
  };
  console.log(lines[0]);
  const gate = async () => {
    let ok = true;
    for (const name of ["DATABASE_URL", "DIRECT_URL"]) {
      const r = await gateOne(name, dotenv[name]);
      write(r.line);
      ok &&= r.ok;
    }
    return ok;
  };
  process.once("SIGINT", () => { killChild(); write("INTERRUPTED"); process.exit(130); });
  if (!(await gate())) { write("STOPPED: the health gate failed before the first step; nothing ran"); process.exit(2); }

  const { results, stopped } = await runPlan(steps, {
    exec,
    gate,
    sleep: (ms, why) => { write(`waiting ${ms / MINUTE} min: ${why}`); return new Promise((r) => setTimeout(r, ms)); },
    keepFirstLog: (step) => copyFileSync(logOf(step), join(LOGS, `${step.name}.first.log`)),
    report: (r) => write(`${r.name.padEnd(26)} ${r.status.padEnd(11)} ${String(r.seconds).padStart(5)}s  ${r.detail}`),
    note: write,
  });

  const count = (s: Status) => results.filter((r) => r.status === s).length;
  write("");
  write(`== ${count("PASS")} passed, ${count("FAIL")} failed, ${count("ENVIRONMENT")} environment, ${count("SKIPPED")} skipped, ${count("NOT RUN")} not run, of ${results.length} steps in ${Math.round((Date.now() - started) / MINUTE)} min`);
  const bad = results.filter((r) => r.status !== "PASS");
  if (bad.length) write(`== not passed: ${bad.map((r) => `${r.name} (${r.status})`).join(", ")}`);
  if (stopped) write(`== STOPPED: ${stopped}`);
  const code = stopped ? 2 : bad.length ? 1 : 0;
  write(`== exit ${code}; full output per step in ${LOGS}/`);
  process.exitCode = code;
}

if (process.argv[1]?.replace(/\\/g, "/").endsWith("scripts/verify-all.ts")) void main();
