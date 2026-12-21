// First-week production check: ONE command, a short PASS/FAIL table. READ-ONLY (lib/prod-week1.ts:
// one READ ONLY transaction; the only Blob call is list). Prints no secret.
//   npm run check:prod-week1                 (dev database from .env, for a trial)
//   production: the $env: pattern of WEEK1-CHECKLIST.md (DOTENV_CONFIG_PATH to a missing file first).
// Optional: BLOB_READ_WRITE_TOKEN of the store whose photos the database references; without it the
// photo line says SKIP (Vercel has no read-only token, so it is never required).
import "dotenv/config";
import { prisma } from "../lib/prisma";
import { makeBlobLister, maskRef, projectRef, renderTable, runWeek1 } from "../lib/prod-week1";

async function main() {
  const ref = projectRef(process.env.DATABASE_URL);
  console.log(`project ${ref ? maskRef(ref) : "unknown"} (DATABASE_URL); Blob token ${process.env.BLOB_READ_WRITE_TOKEN ? "present" : "absent"}`);
  const token = process.env.BLOB_READ_WRITE_TOKEN?.trim() || null;
  const result = await runWeek1(prisma, token ? makeBlobLister(token) : null, token);
  console.log("(one read-only transaction: transaction_read_only = on)\n");
  console.log(renderTable(result.rows));
  if (result.problems.length) {
    console.log("\nstock ledger problems:");
    for (const p of result.problems.slice(0, 20)) console.log(`  ${p}`);
  }
  const failed = result.rows.filter((r) => r.status === "FAIL").length;
  const skipped = result.rows.filter((r) => r.status === "SKIP").length;
  console.log(`\n${failed ? `FAIL  ${failed} check(s) failed` : `PASS  all checks passed${skipped ? ` (${skipped} skipped)` : ""}`}`);
  process.exitCode = failed ? 1 : 0;
}

main()
  .catch((e) => {
    const code = (e as { code?: unknown }).code;
    console.error(`FAIL  could not run the check: name=${(e as Error).name} code=${typeof code === "string" ? code : "-"}`);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
