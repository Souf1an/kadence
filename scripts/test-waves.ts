// Runs a burst of operations in WAVES of at most `size` simultaneous operations (default 10 = the pg
// pool's max in lib/prisma.ts). A wave starts only after EVERY operation of the previous wave has
// settled, so no transaction is still running when the next wave (or the test's next step, or its
// cleanup) starts.
//
// Why (P2028 investigation, HANDOFF): operations that lock the SAME row run one at a time while each
// holds a pooled connection. From a home connection (about 87 ms per round trip) the N-th of N
// simultaneous operations waits about (N - 10) x 0.4 s for a connection and can reach Prisma's 10 s
// maxWait. Each wave still races on the row lock, so interleave the operation kinds so that the FIRST
// wave contains every kind. Production (next to the database, 1-2 ms per round trip) is far from that.
//
// Nothing is swallowed: every result and every error is returned in input order, and every rejection
// is reported through test-report (step, elapsed time, error name, Prisma code, SQLSTATE) as it is
// collected. The caller decides whether a rejection fails its check (it always should).
import { describeError, reportFailure } from "./test-report";

export type WaveRun<T> = {
  /** One entry per operation, in input order. */
  settled: PromiseSettledResult<T>[];
  /** Fulfilled values, in input order (rejected operations are left out). */
  values: T[];
  /** Every rejection, in input order, with its index and a test-report description. */
  errors: { index: number; error: unknown; description: string }[];
  /** Wall-clock milliseconds of each wave and of the whole run. */
  waveMs: number[];
  totalMs: number;
};

export async function runInWaves<T>(operations: (() => Promise<T>)[], size = 10): Promise<WaveRun<T>> {
  if (!Number.isInteger(size) || size < 1) throw new Error("runInWaves: size must be a positive integer");
  const settled: PromiseSettledResult<T>[] = [];
  const waveMs: number[] = [];
  const t0 = Date.now();
  for (let i = 0; i < operations.length; i += size) {
    const w0 = Date.now();
    // Each operation is invoked inside the map, so a synchronous throw becomes a rejection too.
    settled.push(...(await Promise.allSettled(operations.slice(i, i + size).map(async (op) => op()))));
    waveMs.push(Date.now() - w0);
  }
  const errors: WaveRun<T>["errors"] = [];
  const values: T[] = [];
  settled.forEach((s, index) => {
    if (s.status === "fulfilled") values.push(s.value);
    else {
      reportFailure(`operation ${index + 1} of ${operations.length} (wave ${Math.floor(index / size) + 1})`, s.reason);
      errors.push({ index, error: s.reason, description: describeError(s.reason) });
    }
  });
  return { settled, values, errors, waveMs, totalMs: Date.now() - t0 };
}

/** Round-robin interleave: [a0, b0, c0, a1, b1, ...], so the first wave mixes every kind. */
export function interleave<T>(...kinds: T[][]): T[] {
  const out: T[] = [];
  const longest = Math.max(0, ...kinds.map((k) => k.length));
  for (let i = 0; i < longest; i++) for (const k of kinds) if (i < k.length) out.push(k[i]);
  return out;
}
