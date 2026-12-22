// Failure reporting shared by the test scripts: which STEP was running, for how long, and the error's
// name, Prisma code (e.g. P2028 transaction/pool wait) and Postgres SQLSTATE (e.g. 40P01 deadlock,
// 40001 serialization failure, 23505 unique violation). Never prints secrets: connection strings are
// redacted from messages and only the first line (at most 200 characters) is shown.
import { closeSync, fstatSync, openSync, readSync } from "node:fs";

let currentStep = "(start)";
let stepStartedAt = Date.now();

export function startStep(name: string) {
  currentStep = name;
  stepStartedAt = Date.now();
}

export function stepInfo(): string {
  return `step "${currentStep}", ${Date.now() - stepStartedAt} ms into it`;
}

type ErrorLike = {
  name?: string;
  code?: string;
  message?: string;
  meta?: { driverAdapterError?: { cause?: { originalCode?: string; code?: string; kind?: string } } };
  cause?: unknown;
};

export function describeError(error: unknown): string {
  const e = (error ?? {}) as ErrorLike;
  const prismaCode = typeof e.code === "string" && /^P\d{4}$/.test(e.code) ? e.code : null;
  const adapter = e.meta?.driverAdapterError?.cause;
  // SQLSTATE: from the pg driver adapter (Prisma 7), or a raw pg error's own code.
  const sqlState = adapter?.originalCode ?? adapter?.code ?? (!prismaCode && typeof e.code === "string" && /^[0-9A-Z]{5}$/.test(e.code) ? e.code : null);
  const firstLine = String(e.message ?? "")
    .replace(/postgres(ql)?:\/\/\S+/gi, "[redacted-url]")
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(-1)[0]
    ?.slice(0, 200);
  return [
    `name=${e.name ?? "Error"}`,
    `prisma=${prismaCode ?? "-"}`,
    `sqlstate=${sqlState ?? "-"}`,
    adapter?.kind ? `kind=${adapter.kind}` : null,
    firstLine ? `message="${firstLine}"` : null,
  ].filter(Boolean).join(" ");
}

export function reportFailure(kind: string, error: unknown) {
  console.error(`FAIL  ${kind} in ${stepInfo()}: ${describeError(error)}`);
}

// ---- Environment failures (the suites that run demo resets) -------------------------------------------
// A lost or refused connection (the network, the pooler, or a client stalled long enough for the
// idle-in-transaction limit, 25P03) is not a check result: it says nothing about the code under test. It is
// reported as ENVIRONMENT and the suite exits with ENVIRONMENT_EXIT. The runner then runs the database
// health gate and retries the suite ONCE; a second one means stop and report, never loop.
export const ENVIRONMENT_EXIT = 75;
const ENVIRONMENT_CODES = new Set(["P1017", "P1001", "25P03", "57P01", "ECONNRESET", "ETIMEDOUT"]);
const ENVIRONMENT_MESSAGES = /Server has closed the connection|Can't reach database server|Connection terminated unexpectedly|\bECONNRESET\b|\bETIMEDOUT\b/i;
const PG_SESSION_ENDED = "Client has encountered a connection error and is not queryable";
const environment: string[] = [];

/** The connection-class code of an error, or null for every other error. */
export function environmentCode(error: unknown): string | null {
  const e = (error ?? {}) as ErrorLike;
  const adapter = e.meta?.driverAdapterError?.cause;
  const found = [e.code, adapter?.originalCode, adapter?.code, (e.cause as { code?: string } | undefined)?.code]
    .find((c) => typeof c === "string" && ENVIRONMENT_CODES.has(c));
  if (found) return found;
  if (adapter?.kind === "ConnectionClosed" || adapter?.kind === "DatabaseNotReachable") return adapter.kind;
  // pg's own plain Error when the server ended the session (see scripts/test-tx-idle.ts): EXACT text, no code.
  if (e.message === PG_SESSION_ENDED && e.code === undefined) return "ConnectionClosed";
  // Last line only: Prisma messages quote the calling source above it.
  const last = String(e.message ?? "").trim().split("\n").pop() ?? "";
  return ENVIRONMENT_MESSAGES.test(last) ? "ConnectionClosed" : null;
}

/** Records and prints an environment failure; false (nothing recorded) for any other error. */
export function noteEnvironment(error: unknown): boolean {
  const code = environmentCode(error);
  if (!code) return false;
  environment.push(code);
  console.log(`ENVIRONMENT  ${code}: connection-class failure, not a check result, in ${stepInfo()}: ${describeError(error)}`);
  return true;
}

// An HTTP action whose server lost the database answers like any other failure: the code is only in
// the SERVER's output, which scripts/with-server.ts writes to the file named by SERVER_LOG.
const SERVER_CODES = /\b(P1017|P1001|ECONNRESET|ETIMEDOUT|57P01)\b/g;
let serverLogRead = 0;

/**
 * Reads what the server logged since the last call and records an environment failure for any
 * connection-class code in it. Suites call it after each check (`during` names the check);
 * suiteExitCode calls it once more at the end. Only whole lines are consumed unless `rest`.
 * Prints codes only, never log text. Does nothing without SERVER_LOG.
 */
export function noteServerLog(during = stepInfo(), rest = false): void {
  const file = process.env.SERVER_LOG;
  if (!file) return;
  let text = "";
  try {
    const fd = openSync(file, "r");
    try {
      const added = Buffer.alloc(Math.max(0, fstatSync(fd).size - serverLogRead));
      const got = added.subarray(0, readSync(fd, added, 0, added.length, serverLogRead));
      const used = rest ? got.length : got.lastIndexOf(10) + 1;
      text = got.toString("utf8", 0, used);
      serverLogRead += used;
    } finally {
      closeSync(fd);
    }
  } catch {
    return;
  }
  const codes = [...new Set(text.match(SERVER_CODES) ?? [])];
  if (!codes.length) return;
  environment.push(...codes);
  console.log(`ENVIRONMENT  ${codes.join("/")}: connection-class code logged by the server, not a check result, during: ${during.slice(0, 120)}`);
}

/** For the catch around a whole suite: true when the error counts as a check failure. */
export function reportSuiteError(error: unknown): boolean {
  if (noteEnvironment(error)) return false;
  reportFailure("unexpected error", error);
  return true;
}

/** The suite's exit code, after its summary line: ENVIRONMENT_EXIT when any environment failure was seen. */
export function suiteExitCode(failures: number): number {
  noteServerLog("the end of the suite", true);
  if (!environment.length) return failures > 0 ? 1 : 0;
  console.log(`ENVIRONMENT: ${environment.length} connection-class failure(s) (${[...new Set(environment)].join(", ")}); no verdict on the checks (${failures} also failed). Run the health gate and retry this suite ONCE.`);
  return ENVIRONMENT_EXIT;
}
