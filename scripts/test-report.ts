// Failure reporting shared by the test scripts: which STEP was running, for how long, and the error's
// name, Prisma code (e.g. P2028 transaction/pool wait) and Postgres SQLSTATE (e.g. 40P01 deadlock,
// 40001 serialization failure, 23505 unique violation). Never prints secrets: connection strings are
// redacted from messages and only the first line (at most 200 characters) is shown.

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
