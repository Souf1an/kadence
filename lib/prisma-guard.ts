// Guard against a Prisma transaction leak. Plain module (not "use server"), used by lib/prisma.ts.
//
// THE LEAK (prisma/orm#29762; reproduced here Nov 29, 2026 on 7.10.1): when an interactive transaction
// times out while a multi-statement call (a nested write) is running, the engine sends ROLLBACK but the
// call keeps sending its remaining statements to the same connection. They then commit on their own, or,
// once the pool has handed the connection to another request, run INSIDE that request's transaction and
// commit or roll back with it. Writes outside a transaction (implicit transactions) have no timeout.
//
// THE GUARD, two parts:
//   1. adapter: once COMMIT or ROLLBACK has been ISSUED on a transaction (the engine's own timeout
//      rollback included), every later statement on it is refused and never reaches the database;
//   2. client: in an interactive transaction the refusal is not shown to the caller. The callback is
//      treated as finished, so the engine tries to commit, finds the transaction expired and raises its
//      OWN P2028 (same message as always). Nothing can be committed: the engine refuses, and if it ever
//      did not, the refusal is thrown instead of reporting success.
// No statement is added and normal paths only pay one regular expression per transaction statement.
//
// UPSTREAM FIX: prisma/orm#30995, merged into v7 on Nov 13, 2026, in no published release as of 7.10.1.
// REMOVE this file (and its use in lib/prisma.ts) when upgrading to a 7.x release whose notes include
// #30995 AND the canary in scripts/test-prisma-guard.ts prints "upstream leak: absent".
import type { PrismaPg } from "@prisma/adapter-pg";

type Adapter = Awaited<ReturnType<PrismaPg["connect"]>>;
type Transaction = Awaited<ReturnType<Adapter["startTransaction"]>>;

/** A refused statement. P2028 like Prisma's own transaction errors, wherever it surfaces (batch included). */
export class TransactionEndedError extends Error {
  override name = "TransactionEndedError";
  code = "P2028";
  meta = { transactionEnded: true };
  constructor() {
    super("Transaction API error: a statement was refused because its transaction had already ended.");
  }
}
const isRefusal = (error: unknown) =>
  error instanceof TransactionEndedError ||
  (error as { meta?: { transactionEnded?: unknown } } | null | undefined)?.meta?.transactionEnded === true;

// Exactly COMMIT or ROLLBACK: "ROLLBACK TO SAVEPOINT ..." leaves the transaction open.
const ENDS_TRANSACTION = /^\s*(COMMIT|ROLLBACK)\s*;?\s*$/i;

function guardTransaction(tx: Transaction): Transaction {
  let ended = false;
  const queryRaw = tx.queryRaw.bind(tx);
  const executeRaw = tx.executeRaw.bind(tx);
  const commit = tx.commit.bind(tx);
  const rollback = tx.rollback.bind(tx);
  tx.queryRaw = (query) => {
    if (ended) return Promise.reject(new TransactionEndedError());
    if (ENDS_TRANSACTION.test(query.sql)) ended = true;
    return queryRaw(query);
  };
  tx.executeRaw = (query) => {
    if (ended) return Promise.reject(new TransactionEndedError());
    if (ENDS_TRANSACTION.test(query.sql)) ended = true;
    return executeRaw(query);
  };
  // The adapter's own commit()/rollback() hand the connection back to the pool.
  tx.commit = () => { ended = true; return commit(); };
  tx.rollback = () => { ended = true; return rollback(); };
  return tx;
}

/** Part 1. Wraps the transactions of this adapter factory; the pool and the adapter options are untouched. */
export function guardAdapter(factory: PrismaPg): PrismaPg {
  const connect = factory.connect.bind(factory);
  factory.connect = async () => {
    const adapter = await connect();
    const startTransaction = adapter.startTransaction.bind(adapter);
    adapter.startTransaction = async (...args) => guardTransaction(await startTransaction(...args));
    return adapter;
  };
  return factory;
}

type Run = (this: unknown, input: unknown, options?: unknown) => Promise<unknown>;

/** Part 2. Interactive transactions only; the batch form is passed through unchanged. */
export function guardClient<C extends object>(client: C): C {
  const target = client as unknown as { $transaction: Run };
  const original = target.$transaction;
  target.$transaction = async function (this: unknown, input: unknown, options?: unknown) {
    if (typeof input !== "function") return original.call(this, input, options);
    let refusal: unknown;
    const result = await original.call(this, async (tx: unknown) => {
      try {
        return await (input as (tx: unknown) => Promise<unknown>)(tx);
      } catch (error) {
        if (!isRefusal(error)) throw error;
        refusal = error; // fall through to the commit, which raises the engine's own P2028
        return undefined;
      }
    }, options);
    if (refusal) throw refusal; // only if a commit had been accepted: never report success
    return result;
  };
  return client;
}
