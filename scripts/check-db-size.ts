// Database size check (step 18), READ-ONLY: everything runs inside a READ ONLY transaction, so this
// script cannot write even by mistake.
//   npm run check:db-size                    (dev database from .env)
//   production: same $env: pattern as the other production commands (DEPLOY.md)
// Prints the project (masked ref, pre-flight style), the size of the current database
// (pg_database_size(current_database())), the sum over every database of the cluster (the query
// Supabase's docs use for "database size"), and the 10 largest tables (data + indexes + TOAST).
// Thresholds from the environment, in MB of the current database: CHECK_DB_SIZE_WARN_MB (default 250)
// prints WARN, CHECK_DB_SIZE_FAIL_MB (default 400) prints FAIL and exits non-zero.
// Why these numbers (DEPLOY.md, "Database size and read-only mode"): the Free plan's 500 MB is a billing
// quota (Fair Use, per organization, on the average daily size); read-only mode comes from DISK usage at
// 95% of the fixed 2 GB Free disk, and the disk also holds WAL and logs. Failing well below 500 MB leaves
// time to act before either.
import "dotenv/config";
import { prisma } from "../lib/prisma";

function projectRef(url: string | undefined): string | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    const user = decodeURIComponent(u.username);
    if (user.startsWith("postgres.")) return user.slice("postgres.".length);
    return u.hostname.split(".")[0] || null;
  } catch {
    return null;
  }
}
const mask = (ref: string) => `${ref.slice(0, 4)}… (${ref.length} chars)`;
const mb = (bytes: bigint | number) => Number(bytes) / (1024 * 1024);
const fmt = (bytes: bigint | number) => `${mb(bytes).toFixed(1)} MB`;
function threshold(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === "") return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) throw new RangeError(`${name} must be a positive number of MB`);
  return n;
}

async function main() {
  const warnMb = threshold("CHECK_DB_SIZE_WARN_MB", 250);
  const failMb = threshold("CHECK_DB_SIZE_FAIL_MB", 400);
  if (warnMb >= failMb) throw new RangeError("CHECK_DB_SIZE_WARN_MB must be below CHECK_DB_SIZE_FAIL_MB");
  const ref = projectRef(process.env.DATABASE_URL);
  console.log(`project ${ref ? mask(ref) : "unknown"} (DATABASE_URL); thresholds: warn ${warnMb} MB, fail ${failMb} MB`);

  const report = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SET TRANSACTION READ ONLY`;
    const [db] = await tx.$queryRaw<{ name: string; bytes: bigint; all: bigint }[]>`
      SELECT current_database() AS name, pg_database_size(current_database()) AS bytes,
             (SELECT sum(pg_database_size(datname)) FROM pg_database)::bigint AS "all"`;
    const tables = await tx.$queryRaw<{ name: string; total: bigint; data: bigint }[]>`
      SELECT n.nspname || '.' || c.relname AS name, pg_total_relation_size(c.oid) AS total, pg_relation_size(c.oid) AS data
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE c.relkind IN ('r', 'm', 'p') AND n.nspname NOT IN ('pg_catalog', 'information_schema') AND n.nspname NOT LIKE 'pg_toast%'
      ORDER BY pg_total_relation_size(c.oid) DESC
      LIMIT 10`;
    const [ro] = await tx.$queryRaw<{ ro: string }[]>`SELECT current_setting('transaction_read_only') AS ro`;
    return { db, tables, readOnly: ro.ro };
  }, { maxWait: 10_000, timeout: 20_000 });

  console.log(`(read-only transaction: transaction_read_only = ${report.readOnly})`);
  console.log(`current database: ${fmt(report.db.bytes)}; all databases of the cluster (Supabase's "database size" query): ${fmt(report.db.all)}`);
  console.log("10 largest tables (total = data + indexes + TOAST):");
  for (const t of report.tables) console.log(`  ${fmt(t.total).padStart(10)}  (data ${fmt(t.data)})  ${t.name}`);
  const size = mb(report.db.bytes);
  if (size >= failMb) {
    console.log(`FAIL  the database is ${size.toFixed(1)} MB (>= ${failMb} MB): reduce data now (DEPLOY.md runbook)`);
    process.exitCode = 1;
  } else if (size >= warnMb) {
    console.log(`WARN  the database is ${size.toFixed(1)} MB (>= ${warnMb} MB): look at the largest tables above`);
  } else {
    console.log(`PASS  the database is ${size.toFixed(1)} MB (< ${warnMb} MB)`);
  }
}

main()
  .catch((e) => {
    // A bad threshold: our own message. Anything else: name and code only, never the message (a Prisma
    // connection error's message names the database host).
    const code = (e as { code?: unknown }).code;
    console.error(e instanceof RangeError ? `FAIL  ${e.message}` : `FAIL  could not read the database size: name=${(e as Error).name} code=${typeof code === "string" ? code : "-"}`);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
