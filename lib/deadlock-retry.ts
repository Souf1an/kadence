// Bounded retry for a whole transaction that lost a deadlock (SQLSTATE 40P01, Prisma P2034) and was
// rolled back by Postgres. Used by the demo reset (lib/demo-seed.ts) only. Any other error is NOT
// retried. Each attempt is a NEW transaction, so everything it takes (the reset's advisory lock and
// row locks) is taken again from scratch.

export type RetryOptions = {
  retries?: number; // extra attempts after the first (default 2)
  minDelayMs?: number; // backoff before a retry: random in [minDelayMs, maxDelayMs] (default 1-3 s)
  maxDelayMs?: number;
  sleep?: (ms: number) => Promise<void>; // injectable for tests
};

/** True for a deadlock: Prisma P2034 or SQLSTATE 40P01 (from the pg driver adapter or a raw pg error). */
export function isDeadlockError(error: unknown): boolean {
  const e = error as { code?: unknown; meta?: { driverAdapterError?: { cause?: { originalCode?: unknown; code?: unknown } } } } | null;
  const cause = e?.meta?.driverAdapterError?.cause;
  return e?.code === "P2034" || e?.code === "40P01" || cause?.originalCode === "40P01" || cause?.code === "40P01";
}

export async function withDeadlockRetry<T>(run: (attempt: number) => Promise<T>, options: RetryOptions = {}): Promise<{ value: T; retries: number }> {
  const retries = options.retries ?? 2;
  const min = options.minDelayMs ?? 1_000;
  const max = options.maxDelayMs ?? 3_000;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  for (let attempt = 0; ; attempt++) {
    try {
      return { value: await run(attempt), retries: attempt };
    } catch (error) {
      if (!isDeadlockError(error) || attempt >= retries) throw error;
      await sleep(min + Math.floor(Math.random() * (max - min + 1)));
    }
  }
}
