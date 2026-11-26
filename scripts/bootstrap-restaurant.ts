// Creates a restaurant and makes an EXISTING user its OWNER. No demo data, no tables
// (the owner creates tables on the Tables page). Idempotent: re-running with the same
// input changes nothing; conflicting existing data stops the script without changes.
//
// WARNING: it writes to whatever database DATABASE_URL points at. Running it against
// production is deliberate: set the production DATABASE_URL in the shell for this one
// command (see DEPLOY.md), check the printed target host, then clear the variable.
//
//   RESTAURANT_NAME      required, display name (1-80 characters)
//   RESTAURANT_SLUG      required, URL slug: lowercase letters, digits, hyphens, 3-40 chars
//   RESTAURANT_CURRENCY  optional, 3-letter code, default MAD
//   OWNER_EMAIL          required, a user created first with scripts/create-staff.ts
//
// Run: npx tsx scripts/bootstrap-restaurant.ts   (with the variables set in the shell)
import { prisma } from "../lib/prisma";
import { DEMO_CONFIG, isDemoEmail } from "../lib/demo-config";

// Route segments and locale codes that must never become a restaurant slug.
const RESERVED = new Set([
  "api", "kitchen", "invite", "sign-in", "sign-up", "sign-out", "r", "t", "en", "fr", "ar",
  "admin", "www", "app", "new", "static", "public", "_next",
  DEMO_CONFIG.slug, // the demo restaurant is created only by scripts/seed-demo.ts (isDemo)
]);

function fail(message: string): never {
  console.error(`ERROR  ${message}`);
  process.exit(1);
}

function databaseHost(): string {
  try {
    return new URL(process.env.DATABASE_URL ?? "").hostname || "(unknown)";
  } catch {
    return "(DATABASE_URL is not a valid URL)";
  }
}

async function main() {
  const name = (process.env.RESTAURANT_NAME ?? "").trim();
  const slug = (process.env.RESTAURANT_SLUG ?? "").trim();
  const currency = (process.env.RESTAURANT_CURRENCY ?? "MAD").trim().toUpperCase();
  const ownerEmail = (process.env.OWNER_EMAIL ?? "").trim().toLowerCase();

  // ---- Validate input before touching the database ----------------------------------
  if (!process.env.DATABASE_URL) fail("DATABASE_URL is not set.");
  if (name.length < 1 || name.length > 80) fail("RESTAURANT_NAME must be 1 to 80 characters.");
  if (slug.length < 3 || slug.length > 40) fail("RESTAURANT_SLUG must be 3 to 40 characters.");
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) {
    fail("RESTAURANT_SLUG may contain only lowercase letters, digits and single hyphens (not at the start or end).");
  }
  if (RESERVED.has(slug)) fail(`RESTAURANT_SLUG "${slug}" is reserved.`);
  if (!/^[A-Z]{3}$/.test(currency)) fail("RESTAURANT_CURRENCY must be a 3-letter code such as MAD.");
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(ownerEmail)) fail("OWNER_EMAIL is not a valid email address.");
  // Demo accounts have PUBLIC credentials: never the owner of a real (non-demo) restaurant.
  if (isDemoEmail(ownerEmail)) fail("OWNER_EMAIL may not be an @demo.invalid address (demo accounts belong to the demo restaurant only).");

  console.log(`Target database host: ${databaseHost()}`);
  console.log(`Restaurant: "${name}" (slug ${slug}, currency ${currency}); owner: ${ownerEmail}\n`);

  // ---- The owner must already exist --------------------------------------------------
  const owner = await prisma.user.findUnique({ where: { email: ownerEmail }, select: { id: true } });
  if (!owner) fail(`No user with that email. Create it first with scripts/create-staff.ts.`);

  // ---- Idempotency: existing data must match exactly, or we stop ------------------------
  const existing = await prisma.restaurant.findUnique({
    where: { slug },
    select: { id: true, name: true, currency: true },
  });
  if (existing) {
    if (existing.name !== name || existing.currency !== currency) {
      fail(`A restaurant with slug "${slug}" already exists with a different name or currency. Nothing changed.`);
    }
    const membership = await prisma.membership.findUnique({
      where: { userId_restaurantId: { userId: owner.id, restaurantId: existing.id } },
      select: { role: true },
    });
    if (membership?.role === "OWNER") {
      console.log("Nothing to do: the restaurant exists and this user is already its OWNER.");
      return;
    }
    if (membership) {
      fail(`This user is already ${membership.role} at "${slug}". Change roles deliberately with scripts/add-member.ts. Nothing changed.`);
    }
    await prisma.membership.create({ data: { userId: owner.id, restaurantId: existing.id, role: "OWNER" } });
    console.log("The restaurant already existed; this user is now its OWNER.");
    return;
  }

  // ---- Create restaurant and owner membership together -----------------------------------
  await prisma.$transaction(async (tx) => {
    const restaurant = await tx.restaurant.create({ data: { name, slug, currency }, select: { id: true } });
    await tx.membership.create({ data: { userId: owner.id, restaurantId: restaurant.id, role: "OWNER" } });
  });
  console.log("Created the restaurant and made this user its OWNER. Next: sign in and add tables on the Tables page.");
}

main()
  .catch((error) => {
    console.error("ERROR  bootstrap failed:", error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
