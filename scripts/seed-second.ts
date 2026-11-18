import "dotenv/config";
import { prisma } from "../lib/prisma";

async function main() {
  const r = await prisma.restaurant.upsert({
    where: { slug: "chez-ali" },
    update: {},
    create: { name: "Chez Ali", slug: "chez-ali" },
  });
  console.log("Restaurant:", r.slug);
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());