// Explicit interactive-transaction options for owner and staff actions, and the one extra log field for
// Prisma's transaction-limit error. Sibling of lib/tx-idle.ts (which bounds idle time BETWEEN statements).
//
// Why explicit: Prisma 7.10.1 applies maxWait 2000 ms and timeout 5000 ms when a transaction passes no
// options (node_modules/@prisma/client/runtime/client.js, `transactionOptions:{maxWait:...??2e3,
// timeout:...??5e3}`). Measured Nov 28, 2026 from the dev machine (about 85-95 ms per round trip): the
// menu transactions are 7 statements and took 0.6-2.0 s alone, but real-browser runs on the heavy demo
// menu page hit P2028 while page renders shared the 10-connection pool. The stock modules and the demo
// reset keep their own values (10 s / 10 s; 15 s / 120 s).

/** Owner and staff actions: wait up to 10 s for a connection, run up to 10 s. */
export const STAFF_TX_OPTIONS = { maxWait: 10_000, timeout: 10_000 } as const;

/**
 * Extra log field for Prisma P2028 ONLY: the "Transaction API error: ..." line of the message, which
 * says which limit was hit and the timing numbers (for example "...The timeout for this transaction was
 * 5000 ms, however 5012 ms passed..." or "...Unable to start a transaction in the given time."). The rest
 * of the message (an "Invalid `tx.x()` invocation" code frame) is never logged. Any other error: nothing.
 */
export function transactionLimitDetail(error: unknown): { detail?: string } {
  const e = error as { code?: unknown; message?: unknown } | null | undefined;
  if (!e || e.code !== "P2028") return {};
  const line = String(e.message ?? "")
    .split("\n")
    .map((l) => l.trim())
    .find((l) => l.startsWith("Transaction API error:"));
  return line ? { detail: line.slice(0, 300) } : {};
}
