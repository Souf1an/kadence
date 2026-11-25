// Runs an HTTP test script against a local production server that THIS runner starts and
// always stops, so a stray `next start` never survives a run (Ctrl+C included).
//
//   npm run build                                    (first; this runner never builds)
//   npx tsx scripts/with-server.ts scripts/test-options.ts
//
// - Refuses to start if port 3000 (a dev server: ask before touching anything) or 3100 is in use.
// - Starts `next start -p 3100` as a direct child (no npx/shell layer), waits until it answers.
// - Runs the test with BASE_URL=http://localhost:3100 and --env-file=.env.
// - In `finally`, kills the server's whole process TREE (Windows: taskkill /T /F; elsewhere: the
//   process group), then verifies port 3100 is free again. Exit code: the test's, or 1 if the
//   server could not be started or the port is still in use afterwards.
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { connect } from "node:net";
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

async function main() {
  const script = process.argv[2];
  if (!script || !existsSync(script)) {
    console.error("usage: npx tsx scripts/with-server.ts scripts/<test>.ts");
    return 1;
  }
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

  const next = join(ROOT, "node_modules", "next", "dist", "bin", "next");
  const server = spawn(process.execPath, [next, "start", "-p", String(PORT)], {
    cwd: ROOT,
    stdio: ["ignore", "ignore", "inherit"],
    detached: process.platform !== "win32", // own process group, so the group can be killed
  });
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
    code = await run(process.execPath, [tsx, "--env-file=.env", script], { ...process.env, BASE_URL });
  } finally {
    stop();
    const free = await waitFor(async () => !(await inUse(PORT)), 15_000);
    if (free) {
      console.log(`server stopped; port ${PORT} free after the run`);
    } else {
      console.error(`FAIL  port ${PORT} is still in use after stopping the server`);
      code = 1;
    }
  }
  return code;
}

main().then((code) => { process.exitCode = code; });
