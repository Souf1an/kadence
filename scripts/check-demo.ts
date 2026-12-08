// Read-only check of the demo restaurant (safe against production: SELECT only). Exits non-zero
// on any problem. Run it after `npm run demo:seed` (or after the daily reset): before today's
// reset, "history ends today" fails by design.
//
//   npm run check:demo                       (dev database from .env)
//   production: same $env: pattern as the other production commands (DEPLOY.md)
import "dotenv/config";
import { prisma } from "../lib/prisma";
import { checkDemo } from "../lib/demo-check";

async function main() {
  const problems = await checkDemo();
  for (const p of problems) console.log(`FAIL  ${p}`);
  console.log(problems.length === 0 ? "PASS  demo restaurant, accounts, table 1, stock ledger, trigger, 30-day history, demo photos and size headroom (25 % under every demo cap) are as expected." : `FAIL  ${problems.length} problem(s).`);
  process.exitCode = problems.length === 0 ? 0 : 1;
}

main()
  .catch((e) => {
    const err = e as { name?: string; code?: string; message?: string };
    console.error("check-demo failed", { name: err?.name, code: err?.code });
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
