// One-off backfill of Ingredient.avgCostMicro from existing costed restocks (step 16). Run it only
// deliberately (DEPLOY.md). Idempotent and read-then-write per ingredient: it locks the row
// (FOR UPDATE), replays that ingredient's movements in (createdAt, id) order with lib/cost-math.ts,
// and writes the average only if it differs. It NEVER invents values for old CONSUMPTION and WASTE
// rows (their valueCentimes stay NULL = unknown) and never touches Order.costComplete.
//
//   npx tsx --env-file=.env scripts/backfill-costs.ts [--dry-run] [--restaurant <slug>]
//
// Refuses to run unless DATABASE_URL and DIRECT_URL are both set and point at the SAME Supabase
// project (the pre-flight rule). Prints masked project refs, counts and ingredient names only.
import { prisma } from "../lib/prisma";
import { replay } from "../lib/cost-math";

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

async function main() {
  const args = process.argv.slice(2);
  const dryRun = args.includes("--dry-run");
  const slugIndex = args.indexOf("--restaurant");
  const slug = slugIndex >= 0 ? args[slugIndex + 1] : undefined;
  if (slugIndex >= 0 && !slug) throw new Error("--restaurant needs a slug");

  const a = projectRef(process.env.DATABASE_URL);
  const b = projectRef(process.env.DIRECT_URL);
  if (!a || !b || a !== b) {
    console.error(`STOP  pre-flight failed: DATABASE_URL ${a ? mask(a) : "unset"}, DIRECT_URL ${b ? mask(b) : "unset"} (both must be set and point at the same project)`);
    process.exitCode = 1;
    return;
  }
  console.log(`pre-flight OK: both URLs point at project ${mask(a)}${dryRun ? " (dry run: nothing is written)" : ""}${slug ? `, restaurant ${slug} only` : ""}`);

  const ingredients = await prisma.ingredient.findMany({
    where: slug ? { restaurant: { slug } } : {},
    orderBy: [{ restaurantId: "asc" }, { name: "asc" }],
    select: { id: true, restaurantId: true, name: true },
  });
  let changed = 0;
  let unchanged = 0;
  const names: string[] = [];
  for (const i of ingredients) {
    const result = await prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<{ avgCostMicro: bigint | null }[]>`
        SELECT "avgCostMicro" FROM "Ingredient" WHERE "id" = ${i.id} AND "restaurantId" = ${i.restaurantId} FOR UPDATE`;
      if (rows.length === 0) return "gone" as const;
      const movements = await tx.stockMovement.findMany({
        where: { ingredientId: i.id },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        select: { id: true, type: true, delta: true, costCentimes: true, valueCentimes: true, unitCostMicro: true },
      });
      const replayed = replay(movements).avg;
      if (replayed === rows[0].avgCostMicro) return "same" as const;
      if (!dryRun) await tx.ingredient.updateMany({ where: { id: i.id, restaurantId: i.restaurantId }, data: { avgCostMicro: replayed } });
      return "changed" as const;
    }, { maxWait: 10_000, timeout: 30_000 });
    if (result === "changed") {
      changed++;
      names.push(i.name);
    } else if (result === "same") {
      unchanged++;
    }
  }
  console.log(`ingredients checked: ${ingredients.length}; ${dryRun ? "would change" : "changed"}: ${changed}; already correct: ${unchanged}`);
  for (const n of names) console.log(`  ${dryRun ? "would set" : "set"} average: ${n}`);
}

main()
  .catch((e) => {
    const err = e as { name?: string; code?: string };
    console.error("backfill-costs failed", { name: err?.name, code: err?.code });
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
