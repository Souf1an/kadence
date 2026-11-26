// Read-only integrity check of the stock ledger (safe to run against production: SELECT only).
// For every ingredient: onHand must equal SUM(delta) of its movements. Also: every movement must
// belong to the same restaurant as its ingredient, and every CONSUMPTION movement's order must
// belong to that restaurant too (inventory step 3). Costs (step 16): replaying every ingredient's
// movements in (createdAt, id) order with lib/cost-math.ts must reproduce the stored average
// cost, and every stored snapshot (valueCentimes, unitCostMicro) must equal the value at the
// average in force at its moment; valueCentimes must be NULL or >= 0. Prints restaurant slug, ingredient name and
// numbers only; exits non-zero on any mismatch. The rules live in lib/inventory-integrity.ts
// (shared with the demo seed, which runs them for the demo restaurant before committing).
//
//   npm run check:inventory                (dev database from .env)
//   production: same $env: pattern as the other production commands (DEPLOY.md)
import "dotenv/config";
import { prisma } from "../lib/prisma";
import { verifyInventory } from "../lib/inventory-integrity";

async function main() {
  const report = await verifyInventory(prisma);
  console.log(`Checked ${report.ingredients} ingredient(s), ${report.movements} movement(s).`);
  for (const p of report.problems) console.log(`MISMATCH  ${p}`);
  const bad = report.problems.length;
  console.log(bad === 0 ? "PASS  every onHand equals the sum of its movements, and every average and cost snapshot replays exactly." : `FAIL  ${bad} problem(s) found.`);
  await prisma.$disconnect();
  process.exitCode = bad === 0 ? 0 : 1;
}

main().catch(async (e) => {
  console.error("check-inventory failed:", e instanceof Error ? e.message : e);
  await prisma.$disconnect();
  process.exitCode = 1;
});
