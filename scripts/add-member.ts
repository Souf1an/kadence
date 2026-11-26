import "dotenv/config";
import { prisma } from "../lib/prisma";
import { isDemoEmail } from "../lib/demo-config";

const ROLES = ["OWNER", "KITCHEN", "WAITER"] as const;

async function main() {
  const { STAFF_EMAIL: email, RESTAURANT_SLUG: slug, STAFF_ROLE: role } = process.env;
  if (!email || !slug || !role) {
    throw new Error("Set STAFF_EMAIL, RESTAURANT_SLUG and STAFF_ROLE.");
  }
  const validRole = ROLES.find((r) => r === role);
  if (!validRole) throw new Error(`STAFF_ROLE must be one of: ${ROLES.join(", ")}`);

  const user = await prisma.user.findUnique({ where: { email } });
  const restaurant = await prisma.restaurant.findUnique({ where: { slug } });
  if (!user || !restaurant) throw new Error("User or restaurant not found.");
  // Demo accounts have PUBLIC credentials: they may only ever belong to the demo restaurant.
  if (isDemoEmail(email) && !restaurant.isDemo) {
    throw new Error("Refusing: @demo.invalid accounts may only be members of the demo restaurant.");
  }

  await prisma.membership.upsert({
    where: { userId_restaurantId: { userId: user.id, restaurantId: restaurant.id } },
    update: { role: validRole },
    create: { userId: user.id, restaurantId: restaurant.id, role: validRole },
  });
  console.log(`${email} is now ${validRole} at ${slug}`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());