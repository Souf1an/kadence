// Finds THROWAWAY test data left in the database by interrupted test runs, and (with --delete) removes
// exactly those rows with the shared robust cleanup (scripts/test-cleanup.ts).
//
//   npx tsx --env-file=.env scripts/find-test-leftovers.ts            report only (read-only)
//   npx tsx --env-file=.env scripts/find-test-leftovers.ts --delete   delete what it reported
//
// "Provably test data" = the slug or email matches the EXACT pattern a test script generates (random
// 8-hex suffix). Anything else that merely looks suspicious is listed as "unknown" and never deleted.
// Development database only: refuses to delete when NODE_ENV is production. Prints slugs and counts,
// never personal data (test emails are synthetic .invalid addresses).
import { prisma } from "../lib/prisma";
import { purgeTestData } from "./test-cleanup";

const H = "[0-9a-f]{8}";
export const TEST_SLUGS: RegExp[] = [
  new RegExp(`^(cost|inv|opt|rec|stats)-test-[a-z0-9]+-${H}$`), // test-costs, -inventory, -options, -recipes, -stats
  new RegExp(`^tt-test-(a|b|big)-${H}$`), // test-tables
  new RegExp(`^rl-test-((other|demo)-)?${H}$`), // test-order-limits
  new RegExp(`^demo-[tgnb]-${H}$`), // test-demo (throwaway demo, guard, normal, bootstrap)
  new RegExp(`^(p2028-test|demo-proof)-${H}$`), // one-off investigation scripts (Nov 27, 2026)
  new RegExp(`^authz-test-(a|b|d)-${H}$`), // test-authz-matrix (restaurants A, B and the demo one)
  new RegExp(`^probe-test-${H}$`), // probe-http
  new RegExp(`^menu-test-(a|b)-${H}$`), // test-menu-crud (test-invitations uses inv-test-*, matched above)
  new RegExp(`^guard-test-${H}$`), // test-prisma-guard
  new RegExp(`^tm-test-(a|b|d)-${H}$`), // test-member-removal
  new RegExp(`^tmb-test-${H}$`), // test-member-removal-browser
  new RegExp(`^pw-test-(a|b|d)-${H}$`), // test-password-core
  new RegExp(`^status-test-[12]-${H}$`), // test-order-status
  new RegExp(`^cust-test-${H}$`), // test-customer-ui
  new RegExp(`^retry-test-(demo-)?${H}$`), // test-order-retry, test-order-resilience-browser
  new RegExp(`^rt-test-(a|b)-${H}$`), // test-realtime-route, -private, -browser
];
export const TEST_EMAILS: RegExp[] = [
  new RegExp(`^(cost|inv|opt|rec|stats)-(owner|kitchen|waiter)-${H}@example\\.invalid$`),
  new RegExp(`^(demo-n-(owner|new)|invitee|p2028)-${H}@example\\.invalid$`),
  new RegExp(`^authz-owner-${H}@example\\.invalid$`), // test-authz-matrix
  new RegExp(`^probe-(owner-${H}|signup-${H}-[0-9]{1,2})@example\\.invalid$`), // probe-http
  new RegExp(`^sess-test-(a|b)-${H}@example\\.invalid$`), // test-session-cleanup
  new RegExp(`^inv-(ownerb|join|other|new|exists)-${H}@example\\.invalid$`), // test-invitations (owner, kitchen: matched above)
  new RegExp(`^menu-(owner|ownerb|kitchen)-${H}@example\\.invalid$`), // test-menu-crud
  new RegExp(`^tm-(owner2?|ownerb|kitchen|waiter|both|outsider|downer|dkitchen|racer|two[1-3]|k2|twin|spare|old-accepted)-${H}@example\\.invalid$`), // test-member-removal
  new RegExp(`^tmb-(owner|ana|sam|lea|invitee)-${H}@example\\.invalid$`), // test-member-removal-browser
  new RegExp(`^pw-(owner2?|ownerb|downer|k[0-9]{1,2})-${H}@example\\.invalid$`), // test-password-core
  new RegExp(`^rt-(owner|kitchen|waiter|ownerb|gone)-${H}@example\\.invalid$`), // test-realtime-*
  new RegExp(`^(o|k|w|og|kg|wg|acc|po|pk|pw)-${H}@demo\\.invalid$`),
];
const REAL_DEMO = ["owner@demo.invalid", "kitchen@demo.invalid", "waiter@demo.invalid"];

async function main() {
  const del = process.argv.includes("--delete");
  if (del && process.env.NODE_ENV === "production") throw new Error("refusing to delete with NODE_ENV=production");

  const restaurants = await prisma.restaurant.findMany({ select: { id: true, slug: true, isDemo: true } });
  const testRestaurants = restaurants.filter((r) => TEST_SLUGS.some((re) => re.test(r.slug)) && r.slug !== "demo");
  const suspicious = restaurants.filter((r) => !testRestaurants.includes(r) && /test|probe|tmp|throwaway/i.test(r.slug));

  const users = await prisma.user.findMany({ where: { OR: [{ email: { endsWith: "@example.invalid" } }, { email: { endsWith: "@demo.invalid" } }] }, select: { id: true, email: true } });
  const testUsers = users.filter((u) => TEST_EMAILS.some((re) => re.test(u.email)) && !REAL_DEMO.includes(u.email));
  const unknownUsers = users.filter((u) => !testUsers.includes(u) && !REAL_DEMO.includes(u.email));

  const byPattern = new Map<string, number>();
  for (const r of testRestaurants) {
    const key = r.slug.replace(/-[0-9a-f]{8}$/, "-<hex>").replace(/-(a|b|w|d|big|other|perf|[a-z]+)-<hex>$/, "-*-<hex>");
    byPattern.set(key, (byPattern.get(key) ?? 0) + 1);
  }
  console.log(`throwaway test restaurants: ${testRestaurants.length}`, Object.fromEntries(byPattern));
  console.log(`throwaway test users: ${testUsers.length}`);
  console.log(`unknown restaurants with test-like slugs (NOT deleted): ${suspicious.length}${suspicious.length ? ` ${suspicious.map((r) => r.slug).join(", ")}` : ""}`);
  console.log(`unknown .invalid users not matching a test pattern (NOT deleted): ${unknownUsers.length}`);

  // Read-only: backends "idle in transaction" for more than 60 s (a stalled client holding locks; see
  // lib/tx-idle.ts). Pid, age and a SANITIZED query prefix only: literals replaced, 60 characters.
  const stuck = await prisma.$queryRaw<{ pid: number; age_s: number; q: string }[]>`
    SELECT pid, round(extract(epoch FROM now() - state_change))::int AS age_s, coalesce(query, '') AS q
    FROM pg_stat_activity
    WHERE datname = current_database() AND state = 'idle in transaction' AND state_change < now() - interval '60 seconds'
    ORDER BY state_change`;
  const sanitize = (q: string) =>
    q.replace(/\s+/g, " ").replace(/'(?:[^']|'')*'/g, "'?'").replace(/\$\d+/g, "$?").replace(/\b\d+\b/g, "?").trim().slice(0, 60);
  console.log(`backends idle in transaction for more than 60 s (NOT touched): ${stuck.length}`);
  for (const s of stuck) console.log(`  pid ${s.pid}, idle ${s.age_s} s, last statement: ${sanitize(s.q)}`);

  if (del && (testRestaurants.length || testUsers.length)) {
    const left = await purgeTestData(prisma, { restaurantIds: testRestaurants.map((r) => r.id), userIds: testUsers.map((u) => u.id) });
    console.log("deleted; rows left:", left);
  } else if (!del) {
    console.log("(report only; run with --delete to remove the throwaway rows listed above)");
  }
  await prisma.$disconnect();
}

main().catch(async (e) => {
  console.error("find-test-leftovers failed", { name: (e as Error).name, message: (e as Error).message.slice(0, 300) });
  process.exitCode = 1;
  await prisma.$disconnect();
});
