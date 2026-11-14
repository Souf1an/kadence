import "dotenv/config";
import { prisma } from "../lib/prisma";

async function main() {
  const restaurant = await prisma.restaurant.upsert({
    where: { slug: "chez-fatima" },
    update: {},
    create: { name: "Chez Fatima", slug: "chez-fatima" },
  });
  console.log("Restaurant:", restaurant);
  console.log("Total restaurants:", await prisma.restaurant.count());
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());