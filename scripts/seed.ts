import "dotenv/config";
import { prisma } from "../lib/prisma";
import { generateTableCode } from "../lib/table-code";

async function main() {
  const restaurant = await prisma.restaurant.upsert({
    where: { slug: "chez-fatima" },
    update: {},
    create: { name: "Chez Fatima", slug: "chez-fatima" },
  });

  await prisma.diningTable.upsert({
    where: { restaurantId_number: { restaurantId: restaurant.id, number: 5 } },
    update: {}, // never change an existing table's code (it would break its printed QR)
    create: { number: 5, restaurantId: restaurant.id, code: generateTableCode() },
  });

  const tajines = await prisma.category.upsert({
    where: { restaurantId_name: { restaurantId: restaurant.id, name: "Tajines" } },
    update: {},
    create: { name: "Tajines", sortOrder: 1, restaurantId: restaurant.id },
  });

  const items = [
    { name: "Chicken Tajine", price: 7000 },
    { name: "Lamb Tajine", price: 9500 },
  ];

  for (const item of items) {
    await prisma.menuItem.upsert({
      where: { restaurantId_name: { restaurantId: restaurant.id, name: item.name } },
      update: {},
      create: { ...item, restaurantId: restaurant.id, categoryId: tajines.id },
    });
  }

  console.log("Menu items:", await prisma.menuItem.count());
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());