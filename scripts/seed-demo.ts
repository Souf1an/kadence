// Resets the demo restaurant now (same code as the daily cron, lib/demo-seed.ts). Prints counts
// and timings only, never the password.
//
//   npm run demo:seed                 (dev database from .env; needs DEMO_PASSWORD)
//   npm run demo:seed -- --dry-run    (reads only: what would be deleted and created)
//
// Refuses to run unless DATABASE_URL and DIRECT_URL are BOTH set and point at the same Supabase
// project (the pre-flight rule of the other data scripts). Production: DEPLOY.md.
import "dotenv/config";
import { prisma } from "../lib/prisma";
import { resetDemo } from "../lib/demo-seed";
import { DEMO_CONFIG, demoPassword } from "../lib/demo-config";
import { INGREDIENTS, MENU } from "../lib/demo-content";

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
  const dryRun = process.argv.includes("--dry-run");
  const a = projectRef(process.env.DATABASE_URL);
  const b = projectRef(process.env.DIRECT_URL);
  if (!a || !b || a !== b) {
    console.error(`STOP  pre-flight failed: DATABASE_URL ${a ? mask(a) : "unset"}, DIRECT_URL ${b ? mask(b) : "unset"} (both must be set and point at the same project)`);
    process.exitCode = 1;
    return;
  }
  console.log(`pre-flight OK: both URLs point at project ${mask(a)}${dryRun ? " (dry run: nothing is written)" : ""}`);
  demoPassword(); // fails clearly (naming DEMO_PASSWORD) before anything else

  const existing = await prisma.restaurant.findUnique({ where: { slug: DEMO_CONFIG.slug }, select: { id: true, isDemo: true } });
  if (existing && !existing.isDemo) {
    console.error(`STOP  a restaurant with slug "${DEMO_CONFIG.slug}" exists and is NOT a demo restaurant; nothing will be touched.`);
    process.exitCode = 1;
    return;
  }
  if (dryRun) {
    const rid = existing?.id;
    const count = async (n: Promise<number>) => (rid ? n : 0);
    console.log("would delete:", {
      restaurant: existing ? "kept (upserted)" : "none yet (created)",
      orders: await count(prisma.order.count({ where: { restaurantId: rid } })),
      movements: await count(prisma.stockMovement.count({ where: { restaurantId: rid } })),
      dishes: await count(prisma.menuItem.count({ where: { restaurantId: rid } })),
      ingredients: await count(prisma.ingredient.count({ where: { restaurantId: rid } })),
      tables: await count(prisma.diningTable.count({ where: { restaurantId: rid } })),
      demoUsers: await prisma.user.count({ where: { email: { in: Object.values(DEMO_CONFIG.emails) } } }),
    });
    console.log("would create:", {
      categories: MENU.length,
      dishes: MENU.reduce((s, c) => s + c.dishes.length, 0),
      ingredients: INGREDIENTS.length,
      tables: DEMO_CONFIG.tableCount,
      users: 3,
      history: "30 days ending today (Africa/Casablanca), about 25 to 60 orders a day",
    });
    return;
  }
  const result = await resetDemo();
  if (result.status === "already-running") {
    console.log("another reset is running right now; nothing done");
    return;
  }
  console.log("done:", JSON.stringify({ counts: result.counts, timings: result.timings }));
}

main()
  .catch((e) => {
    const err = e as { name?: string; code?: string; message?: string };
    // DemoGuardError and the DEMO_PASSWORD error carry safe messages; others: name and code only.
    const safe = err?.name === "DemoGuardError" || (err?.message ?? "").startsWith("DEMO_PASSWORD");
    console.error("seed-demo failed", safe ? err.message : { name: err?.name, code: err?.code });
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
