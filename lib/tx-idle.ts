// Bounds how long an interactive transaction may sit idle BETWEEN statements (pre-launch hardening).
//
// Why: Postgres' idle_in_transaction_session_timeout is 0 (off) on this project, so a client that
// stalls mid-transaction (network hang, frozen process) while its connection stays open keeps the
// transaction, its row locks and advisory locks forever; the pooler keeps the server connection open
// too. Reproduced Nov 28, 2026 on throwaway advisory keys: a stalled client held its lock for the
// whole 120-second observation window; with this setting at 10 s the server ended it after 11 s,
// through the transaction pooler (6543) AND the session pooler (5432). (A cleanly closed socket was
// already released within 1 s by the pooler.)
//
// How: set_config(..., true) is SET LOCAL: it lasts only until this transaction ends, so it never
// leaks to the next transaction on a pooled connection (Supabase's transaction-mode rule: run such
// settings inside the transaction that needs them). "Idle" is time between statements, not the
// transaction's total duration, and statement execution never counts. When the limit is hit, Postgres
// terminates that session; the transaction rolls back and Prisma reports an error.
// Prisma's own maxWait/timeout options are unchanged.
import type { Prisma } from "@/app/generated/prisma/client";

/** Stock, consumption and the other short owner/staff transactions. */
export const TX_IDLE_SECONDS = 30;
/** The demo reset (lib/demo-seed.ts): larger uploads between statements. */
export const DEMO_RESET_IDLE_SECONDS = 60;

/** Call as the FIRST statement of an interactive transaction. */
export async function boundIdleInTransaction(tx: Prisma.TransactionClient, seconds: number = TX_IDLE_SECONDS): Promise<void> {
  if (!Number.isInteger(seconds) || seconds < 1 || seconds > 600) throw new Error("idle-in-transaction limit must be 1..600 seconds");
  await tx.$queryRaw`SELECT set_config('idle_in_transaction_session_timeout', ${`${seconds}s`}, true)`;
}
