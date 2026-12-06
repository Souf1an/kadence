// Guard: prisma.$disconnect() must close lib/prisma.ts's pg pool, so a script exits on its own. This relies
// on PrismaPg's `disposeExternalPool: true`, an option present in @prisma/adapter-pg's source (7.10.1) but
// not in Prisma's docs; if an upgrade drops it, scripts would hang until pg's idle timeout (10 s).
//   npx tsx --env-file=.env scripts/test-pool-disposal.ts
// A child process runs one query through lib/prisma.ts, disconnects and must EXIT promptly. A control child
// builds the same pool WITHOUT disposeExternalPool: it must stay open noticeably longer, which proves this
// test can detect the regression. Read-only (SELECT 1).
import { spawn } from "node:child_process";
import { PG_SESSION_OPTIONS } from "../lib/db-session";

const MODE = process.argv[2];
const PROMPT_MS = 3_000; // lib/prisma.ts: the process must be gone this soon after $disconnect()
const CONTROL_MIN_MS = 5_000; // control: an undisposed pool keeps it alive about 10 s (pg idleTimeoutMillis)
const KILL_MS = 30_000;

async function child(control: boolean) {
  if (control) {
    const { Pool } = await import("pg");
    const { PrismaPg } = await import("@prisma/adapter-pg");
    const { PrismaClient } = await import("../app/generated/prisma/client");
    const pool = new Pool({ connectionString: process.env.DATABASE_URL, options: PG_SESSION_OPTIONS });
    const p = new PrismaClient({ adapter: new PrismaPg(pool) }); // no disposeExternalPool
    await p.$queryRaw`SELECT 1`;
    await p.$disconnect();
  } else {
    const { prisma } = await import("../lib/prisma");
    await prisma.$queryRaw`SELECT 1`;
    await prisma.$disconnect();
  }
  console.log(`DISCONNECTED ${Date.now()}`);
  // No process.exit: the process must end by itself once nothing keeps the event loop alive.
}

function runChild(mode: "app" | "control"): Promise<{ exitedAfterMs: number | null; killed: boolean }> {
  return new Promise((resolve) => {
    const p = spawn(process.execPath, [...process.execArgv, __filename, mode], { env: process.env, stdio: ["ignore", "pipe", "inherit"] });
    let disconnectedAt: number | null = null;
    let killed = false;
    p.stdout.on("data", (d: Buffer) => {
      const m = /DISCONNECTED (\d+)/.exec(String(d));
      if (m) disconnectedAt = Number(m[1]);
    });
    const timer = setTimeout(() => { killed = true; p.kill(); }, KILL_MS);
    p.on("exit", () => {
      clearTimeout(timer);
      resolve({ exitedAfterMs: disconnectedAt === null ? null : Date.now() - disconnectedAt, killed });
    });
  });
}

async function main() {
  let failures = 0;
  const check = (label: string, ok: boolean, detail = "") => {
    if (!ok) failures++;
    console.log(`${ok ? "PASS" : "FAIL"}  ${label}${!ok && detail ? `  (${detail})` : ""}`);
  };
  const app = await runChild("app");
  check(`lib/prisma.ts: the process exits by itself ${app.exitedAfterMs ?? "?"} ms after $disconnect() (limit ${PROMPT_MS} ms)`,
    !app.killed && app.exitedAfterMs !== null && app.exitedAfterMs <= PROMPT_MS, JSON.stringify(app));
  const control = await runChild("control");
  check(`control (same pool, no disposeExternalPool): stays open ${control.exitedAfterMs ?? "?"} ms after $disconnect() (at least ${CONTROL_MIN_MS} ms), so the guard can tell`,
    control.exitedAfterMs !== null && control.exitedAfterMs >= CONTROL_MIN_MS, JSON.stringify(control));
  console.log(`\n${2 - failures} of 2 checks passed.`);
  if (failures > 0) process.exit(1);
}

if (MODE === "app" || MODE === "control") {
  child(MODE === "control").catch((e) => { console.error("child failed", (e as Error).name); process.exit(1); });
} else {
  main();
}
