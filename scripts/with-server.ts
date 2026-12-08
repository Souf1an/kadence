// Runs an HTTP test script against a local production server that THIS runner starts and
// always stops, so a stray `next start` never survives a run (Ctrl+C included).
//
//   npm run build                                    (first; this runner never builds)
//   npx tsx scripts/with-server.ts scripts/test-options.ts
//   npx tsx scripts/with-server.ts --server-env DEMO_PASSWORD=short scripts/test-landing.ts
//       (--server-env NAME=VALUE, repeatable: for the server process only; values never printed)
//
// - No real Blob store unless BLOB_LIVE=1: the Blob credentials are blanked for the server and the test.
// - Refuses to start if port 3000 (a dev server: ask before touching anything) or 3100 is in use.
// - Starts `next start -p 3100` as a direct child (no npx/shell layer), waits until it answers.
// - Runs the test with BASE_URL=http://localhost:3100 and --env-file=.env.
// - The server's output (stdout and stderr) goes to a temporary file, named to the test in SERVER_LOG
//   (scripts/test-report.ts reads it for connection-class codes), printed to stderr after the run and
//   deleted.
// - In `finally`, kills the server's whole process TREE (Windows: taskkill /T /F; elsewhere: the
//   process group), then verifies port 3100 is free again. Exit code: the test's, or 1 if the
//   server could not be started or the port is still in use afterwards.
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { closeSync, existsSync, mkdtempSync, openSync, readFileSync, rmSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

const PORT = 3100;
const DEV_PORT = 3000;
const BASE_URL = `http://localhost:${PORT}`;
const ROOT = process.cwd();

function inUse(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect({ port, host: "127.0.0.1" });
    socket.setTimeout(1000);
    socket.once("connect", () => { socket.destroy(); resolve(true); });
    socket.once("timeout", () => { socket.destroy(); resolve(false); });
    socket.once("error", () => resolve(false));
  });
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function waitFor(check: () => Promise<boolean>, timeoutMs: number) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (await check()) return true;
    await sleep(500);
  }
  return false;
}

function killTree(child: ChildProcess) {
  if (child.pid === undefined || child.exitCode !== null) return;
  if (process.platform === "win32") {
    spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore" });
  } else {
    try {
      process.kill(-child.pid, "SIGKILL"); // the whole group (spawned detached)
    } catch {
      child.kill("SIGKILL");
    }
  }
}

function run(cmd: string, args: string[], env: NodeJS.ProcessEnv): Promise<number> {
  return new Promise((resolve) => {
    const p = spawn(cmd, args, { stdio: "inherit", env });
    p.once("exit", (code) => resolve(code ?? 1));
    p.once("error", () => resolve(1));
  });
}

// `--server-env NAME=VALUE` (repeatable) sets a variable for `next start` ONLY (the test process
// keeps its own environment). Next's .env loader never overrides a variable already present in the
// process environment, so the override wins over .env. The test is told only the NAMES, in
// WITH_SERVER_ENV_NAMES (comma-separated); values are never printed.
function parseArgs(argv: string[]) {
  const serverEnv: Record<string, string> = {};
  let script: string | undefined;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--server-env") {
      const pair = argv[++i] ?? "";
      const eq = pair.indexOf("=");
      if (eq <= 0 || !/^[A-Z_][A-Z0-9_]*$/.test(pair.slice(0, eq))) return { error: "--server-env needs NAME=VALUE" };
      serverEnv[pair.slice(0, eq)] = pair.slice(eq + 1);
    } else if (!script) {
      script = argv[i];
    } else {
      return { error: `unexpected argument ${argv[i]}` };
    }
  }
  return { script, serverEnv };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if ("error" in args) {
    console.error(`usage: npx tsx scripts/with-server.ts [--server-env NAME=VALUE ...] scripts/<test>.ts (${args.error})`);
    return 1;
  }
  const { script, serverEnv } = args;
  if (!script || !existsSync(script)) {
    console.error("usage: npx tsx scripts/with-server.ts [--server-env NAME=VALUE ...] scripts/<test>.ts");
    return 1;
  }
  const overrideNames = Object.keys(serverEnv);
  if (await inUse(DEV_PORT)) {
    console.error(`STOP  port ${DEV_PORT} is in use (a dev server?). Stop it yourself first; this runner does not touch it.`);
    return 1;
  }
  if (await inUse(PORT)) {
    console.error(`STOP  port ${PORT} is already in use; stop that process first.`);
    return 1;
  }
  if (!existsSync(join(ROOT, ".next", "BUILD_ID"))) {
    console.error("STOP  no production build (.next/BUILD_ID). Run `npm run build` first.");
    return 1;
  }
  console.log(`port ${DEV_PORT} free, port ${PORT} free before the run`);
  if (overrideNames.length > 0) console.log(`server-only environment overrides: ${overrideNames.join(", ")} (values not shown)`);

  // Empty, not deleted: neither Next's .env loader nor --env-file overrides a variable that is present.
  const testEnv: Record<string, string> = { KADENCE_TEST: "1" };
  if (process.env.BLOB_LIVE !== "1") {
    for (const name of ["BLOB_READ_WRITE_TOKEN", "BLOB_STORE_ID", "VERCEL_OIDC_TOKEN"]) testEnv[name] = serverEnv[name] = "";
  }
  console.log(process.env.BLOB_LIVE === "1" ? "BLOB_LIVE=1: the real Blob store is reachable" : "Blob credentials blanked (set BLOB_LIVE=1 for real operations)");

  const next = join(ROOT, "node_modules", "next", "dist", "bin", "next");
  // A file, not a pipe: the server's writes are there as soon as it answers, with no relay in between.
  const logDir = mkdtempSync(join(tmpdir(), "kadence-server-log-"));
  const serverLog = join(logDir, "server.log");
  const logFd = openSync(serverLog, "a");
  const server = spawn(process.execPath, [next, "start", "-p", String(PORT)], {
    cwd: ROOT,
    env: { ...process.env, ...testEnv, ...serverEnv },
    stdio: ["ignore", logFd, logFd],
    detached: process.platform !== "win32", // own process group, so the group can be killed
  });
  closeSync(logFd); // the child holds its own copy
  const stop = () => killTree(server);
  process.once("SIGINT", () => { stop(); process.exit(130); });
  process.once("SIGTERM", () => { stop(); process.exit(143); });

  let code = 1;
  try {
    const up = await waitFor(async () => {
      try {
        const res = await fetch(`${BASE_URL}/en`, { redirect: "manual" });
        return res.status > 0;
      } catch {
        return false;
      }
    }, 60_000);
    if (!up) {
      console.error("FAIL  the server did not answer within 60 s");
      return 1;
    }
    console.log(`server up on ${BASE_URL} (pid ${server.pid})`);
    const tsx = join(ROOT, "node_modules", "tsx", "dist", "cli.mjs");
    code = await run(process.execPath, [tsx, "--env-file=.env", script], {
      ...process.env,
      ...testEnv,
      BASE_URL,
      WITH_SERVER_ENV_NAMES: overrideNames.join(","),
      SERVER_LOG: serverLog,
    });
  } finally {
    stop();
    const free = await waitFor(async () => !(await inUse(PORT)), 15_000);
    if (free) {
      console.log(`server stopped; port ${PORT} free after the run`);
    } else {
      console.error(`FAIL  port ${PORT} is still in use after stopping the server`);
      code = 1;
    }
    try {
      const logged = readFileSync(serverLog, "utf8").trimEnd();
      if (logged) process.stderr.write(`\n== server output\n${logged}\n`);
      rmSync(logDir, { recursive: true, force: true });
    } catch { /* the log is diagnostic only */ }
  }
  return code;
}

main().then((code) => { process.exitCode = code; });
